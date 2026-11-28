import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { VideoDTO, Visibility } from '@vr/shared';
import { ApiError, api, formatBytes, formatDuration, getCsrfToken } from '../lib/api';
import { uploadVideo } from '../recorder/upload';

type Video = VideoDTO & { progress?: number };

const VIS_STYLE: Record<Visibility, string> = {
  private: 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  unlisted: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300',
  public: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
};

const shareUrl = (v: Video) => `${window.location.origin}/v/${v.slug}`;

function StatusBadge({ v }: { v: Video }) {
  if (v.status === 'ready') return null;
  const style =
    v.status === 'failed'
      ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
      : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300';
  return (
    <span className={`badge ${style}`}>
      {v.status === 'processing' ? `Processing ${v.progress ?? 0}%` : v.status}
    </span>
  );
}

export default function Videos() {
  const [items, setItems] = useState<Video[] | null>(null);
  const [totalBytes, setTotalBytes] = useState(0);
  const [editing, setEditing] = useState<Video | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const r = await api<{ items: Video[]; totalBytes: number }>('/api/videos');
    setItems(r.items);
    setTotalBytes(r.totalBytes);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // poll while something is processing
  const pending = items?.some((v) => v.status === 'processing' || v.status === 'uploading');
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => void load(), 2500);
    return () => clearInterval(t);
  }, [pending, load]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  async function copyLink(v: Video) {
    try {
      await navigator.clipboard.writeText(shareUrl(v));
      setToast(
        v.visibility === 'private'
          ? 'Link copied. Note: the video is private, so only you can open it.'
          : 'Link copied',
      );
    } catch {
      window.prompt('Copy this link:', shareUrl(v));
    }
  }

  async function remove(v: Video) {
    if (!window.confirm(`Delete "${v.title}"? This removes the video files permanently.`)) return;
    await api(`/api/videos/${v.id}`, { method: 'DELETE' });
    setToast('Video deleted');
    await load();
  }

  async function quickVisibility(v: Video, visibility: Visibility) {
    await api(`/api/videos/${v.id}`, { method: 'PATCH', json: { visibility } });
    await load();
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setUploadPct(0);
    try {
      await uploadVideo(file, {
        title: file.name.replace(/\.[^.]+$/, '').slice(0, 200) || 'Uploaded video',
        csrf: getCsrfToken(),
        onProgress: setUploadPct,
      });
      setToast('Uploaded. Processing…');
    } catch (err) {
      setToast(`Upload failed: ${err instanceof ApiError ? err.code : 'network error'}`);
    } finally {
      setUploadPct(null);
      if (fileRef.current) fileRef.current.value = '';
      await load();
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-2xl font-semibold">My videos</h1>
          <p className="text-sm text-zinc-500">
            {items
              ? `${items.length} video${items.length === 1 ? '' : 's'} · ${formatBytes(totalBytes)} on disk`
              : ' '}
          </p>
        </div>
        <div className="ml-auto flex gap-2">
          <input
            ref={fileRef}
            type="file"
            accept="video/webm,video/mp4,video/quicktime"
            className="hidden"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
          <button
            className="btn btn-secondary"
            disabled={uploadPct !== null}
            onClick={() => fileRef.current?.click()}
          >
            {uploadPct !== null ? `Uploading ${Math.round(uploadPct * 100)}%` : 'Upload file'}
          </button>
          <Link to="/record" className="btn btn-primary">
            ● New recording
          </Link>
        </div>
      </div>

      {items?.length === 0 && (
        <div className="card p-10 text-center">
          <p className="text-lg font-medium">No videos yet</p>
          <p className="mt-1 text-sm text-zinc-500">Record your first answer: it takes a minute.</p>
          <Link to="/record" className="btn btn-primary mt-4">
            Start recording
          </Link>
        </div>
      )}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {items?.map((v) => (
          <article
            key={v.id}
            className="card flex flex-col overflow-hidden"
            data-testid="video-card"
          >
            <div className="relative aspect-video bg-zinc-200 dark:bg-zinc-800">
              {v.thumbnailUrl ? (
                <a href={`/v/${v.slug}`} target="_blank" rel="noreferrer">
                  <img
                    src={v.thumbnailUrl}
                    alt=""
                    className="h-full w-full object-cover"
                    loading="lazy"
                  />
                </a>
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-zinc-500">
                  {v.status === 'failed' ? 'Processing failed' : 'Processing…'}
                </div>
              )}
              {v.durationMs != null && (
                <span className="absolute right-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 text-xs text-white tabular-nums">
                  {formatDuration(v.durationMs)}
                </span>
              )}
              {v.status === 'processing' && (
                <div className="absolute inset-x-0 bottom-0 h-1 bg-black/20">
                  <div
                    className="h-full bg-rose-600 transition-[width]"
                    style={{ width: `${v.progress ?? 0}%` }}
                  />
                </div>
              )}
            </div>
            <div className="flex flex-1 flex-col gap-2 p-4">
              <div className="flex items-start gap-2">
                <h2 className="line-clamp-2 flex-1 font-medium" title={v.title}>
                  {v.title}
                </h2>
                <StatusBadge v={v} />
              </div>
              {v.error && <p className="text-xs text-red-600 dark:text-red-400">{v.error}</p>}
              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                <select
                  aria-label="Visibility"
                  className={`badge cursor-pointer border-0 ${VIS_STYLE[v.visibility]}`}
                  value={v.visibility}
                  onChange={(e) => void quickVisibility(v, e.target.value as Visibility)}
                >
                  <option value="private">Private</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="public">Public</option>
                </select>
                {v.hasPassword && <span title="Password protected">🔒 password</span>}
                {v.expiresAt && (
                  <span title={new Date(v.expiresAt).toLocaleString()}>
                    {new Date(v.expiresAt) < new Date()
                      ? 'expired'
                      : `until ${new Date(v.expiresAt).toLocaleDateString()}`}
                  </span>
                )}
              </div>
              <p className="text-xs text-zinc-500">
                {new Date(v.createdAt).toLocaleDateString()} · {v.viewCount} view
                {v.viewCount === 1 ? '' : 's'}
                {v.sizeBytes ? ` · ${formatBytes(v.sizeBytes)}` : ''}
              </p>
              <div className="mt-auto flex flex-wrap gap-1 pt-2">
                <button
                  className="btn btn-secondary px-3 py-1.5"
                  disabled={v.status !== 'ready'}
                  onClick={() => void copyLink(v)}
                >
                  Copy link
                </button>
                <button className="btn btn-ghost px-3 py-1.5" onClick={() => setEditing(v)}>
                  Edit
                </button>
                <button
                  className="btn btn-ghost ml-auto px-3 py-1.5 text-red-600"
                  onClick={() => void remove(v)}
                >
                  Delete
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>

      {editing && (
        <EditDialog
          video={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            setToast('Saved');
            await load();
          }}
        />
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-zinc-900 px-4 py-2 text-sm text-white shadow-lg dark:bg-white dark:text-zinc-900">
          {toast}
        </div>
      )}
    </div>
  );
}

function toLocalInput(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  const off = d.getTimezoneOffset() * 60_000;
  return new Date(d.getTime() - off).toISOString().slice(0, 16);
}

function EditDialog({
  video,
  onClose,
  onSaved,
}: {
  video: Video;
  onClose(): void;
  onSaved(): Promise<void>;
}) {
  const [title, setTitle] = useState(video.title);
  const [description, setDescription] = useState(video.description);
  const [visibility, setVisibility] = useState<Visibility>(video.visibility);
  const [expires, setExpires] = useState(toLocalInput(video.expiresAt));
  const [watermark, setWatermark] = useState(video.watermark ?? '');
  const [passwordMode, setPasswordMode] = useState<'keep' | 'set' | 'clear'>('keep');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/videos/${video.id}`, {
        method: 'PATCH',
        json: {
          title,
          description,
          visibility,
          watermark: watermark.trim() || null,
          expiresAt: expires ? new Date(expires).toISOString() : null,
          ...(passwordMode === 'set'
            ? { password }
            : passwordMode === 'clear'
              ? { password: null }
              : {}),
        },
      });
      await onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? `Could not save (${err.code})` : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4"
      onMouseDown={onClose}
    >
      <form
        onSubmit={submit}
        onMouseDown={(e) => e.stopPropagation()}
        className="card max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto p-6"
      >
        <h2 className="text-lg font-semibold">Edit video</h2>
        <label className="block space-y-1">
          <span className="label">Title</span>
          <input
            className="input"
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="block space-y-1">
          <span className="label">Description (shown on the watch page)</span>
          <textarea
            className="input min-h-24"
            maxLength={5000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <div className="space-y-1">
          <span className="label">Visibility</span>
          <div className="grid grid-cols-3 gap-2">
            {(['private', 'unlisted', 'public'] as Visibility[]).map((x) => (
              <button
                type="button"
                key={x}
                className={`btn capitalize ${visibility === x ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setVisibility(x)}
              >
                {x}
              </button>
            ))}
          </div>
          <p className="text-xs text-zinc-500">
            {visibility === 'private'
              ? 'Only you can watch it.'
              : visibility === 'unlisted'
                ? 'Anyone with the link can watch. Best for recruiters.'
                : 'Anyone with the link can watch, and it may appear on the public showcase page.'}
          </p>
        </div>
        <label className="block space-y-1">
          <span className="label">Link expires (optional)</span>
          <div className="flex gap-2">
            <input
              className="input"
              type="datetime-local"
              value={expires}
              onChange={(e) => setExpires(e.target.value)}
            />
            {expires && (
              <button type="button" className="btn btn-ghost" onClick={() => setExpires('')}>
                Clear
              </button>
            )}
          </div>
        </label>
        <div className="space-y-1">
          <span className="label">Password {video.hasPassword ? '(currently set)' : '(none)'}</span>
          <div className="flex flex-wrap gap-3 text-sm">
            {(
              ['keep', 'set', ...(video.hasPassword ? ['clear'] : [])] as (
                'keep' | 'set' | 'clear'
              )[]
            ).map((m) => (
              <label key={m} className="flex items-center gap-1">
                <input
                  type="radio"
                  checked={passwordMode === m}
                  onChange={() => setPasswordMode(m)}
                />
                {m === 'keep'
                  ? 'Keep'
                  : m === 'set'
                    ? video.hasPassword
                      ? 'Change'
                      : 'Set'
                    : 'Remove'}
              </label>
            ))}
          </div>
          {passwordMode === 'set' && (
            <input
              className="input"
              type="text"
              autoComplete="off"
              required
              minLength={4}
              maxLength={200}
              placeholder="Password viewers must enter"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
        </div>
        <label className="block space-y-1">
          <span className="label">Watermark (optional)</span>
          <input
            className="input"
            maxLength={120}
            placeholder='e.g. "Shared with Tomorrow University"'
            value={watermark}
            onChange={(e) => setWatermark(e.target.value)}
          />
          <span className="text-xs text-zinc-500">
            Shown over the player so a leaked copy can be traced.
          </span>
        </label>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
