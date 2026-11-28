import { ApiError, api } from '../lib/api';

export interface UploadResult {
  videoId: string;
  slug: string;
}

interface Created {
  uploadId: string;
  videoId: string;
  chunkSize: number;
  offset: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function putChunk(uploadId: string, offset: number, chunk: Blob, csrf: string | null) {
  const res = await fetch(`/api/uploads/${uploadId}?offset=${offset}`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/offset+octet-stream',
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
    },
    body: chunk,
    credentials: 'same-origin',
  });
  const body = (await res.json().catch(() => null)) as { offset?: number; error?: string } | null;
  return { status: res.status, body };
}

/**
 * Chunked, resumable upload. On network errors it asks the server for its current
 * offset and continues from there (up to `maxRetries` consecutive failures).
 */
export async function uploadVideo(
  blob: Blob,
  opts: {
    title: string;
    trimStart?: number;
    trimEnd?: number;
    csrf: string | null;
    onProgress?: (fraction: number) => void;
    signal?: AbortSignal;
    maxRetries?: number;
  },
): Promise<UploadResult> {
  const mime = blob.type || 'video/webm';
  const created = await api<Created>('/api/uploads', {
    method: 'POST',
    json: {
      title: opts.title,
      size: blob.size,
      mime,
      ...(opts.trimStart != null ? { trimStart: opts.trimStart } : {}),
      ...(opts.trimEnd != null ? { trimEnd: opts.trimEnd } : {}),
    },
  });
  let offset = created.offset;
  let failures = 0;
  const maxRetries = opts.maxRetries ?? 8;

  while (offset < blob.size) {
    if (opts.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const chunk = blob.slice(offset, Math.min(blob.size, offset + created.chunkSize));
    try {
      const r = await putChunk(created.uploadId, offset, chunk, opts.csrf);
      if (r.status === 200 && typeof r.body?.offset === 'number') {
        offset = r.body.offset;
        failures = 0;
        opts.onProgress?.(offset / blob.size);
        continue;
      }
      if (r.status === 409 && typeof r.body?.offset === 'number') {
        offset = r.body.offset; // server has a different offset: resume from there
        continue;
      }
      if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) {
        throw new ApiError(r.status, r.body?.error ?? 'upload_failed', r.body);
      }
      throw new Error(`HTTP ${r.status}`);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (++failures > maxRetries) throw err;
      await sleep(Math.min(15_000, 500 * 2 ** failures));
      try {
        const s = await api<{ offset: number }>(`/api/uploads/${created.uploadId}`);
        offset = s.offset;
      } catch {
        /* keep the old offset and retry */
      }
    }
  }
  const done = await api<{ videoId: string; slug: string }>(
    `/api/uploads/${created.uploadId}/complete`,
    { method: 'POST' },
  );
  opts.onProgress?.(1);
  return done;
}
