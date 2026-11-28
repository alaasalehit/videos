import { open, rm, stat } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { createUploadInputSchema } from '@vr/shared';
import { probe } from '@vr/shared/probe';
import { uploads, videos } from '../db/schema.js';
import { requireOwner } from '../lib/auth.js';
import { randomSlug } from '../lib/ids.js';

export const CHUNK_SIZE = 5 * 1024 * 1024;

const idParams = z.object({ id: z.string().uuid() });
const offsetQuery = z.object({ offset: z.coerce.number().int().min(0) });

/** Serialise chunk writes per upload (the client sends them one at a time, but be safe). */
const locks = new Map<string, Promise<unknown>>();
async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(key, next);
  try {
    return await next;
  } finally {
    if (locks.get(key) === next) locks.delete(key);
  }
}

async function fileSize(p: string): Promise<number> {
  try {
    return (await stat(p)).size;
  } catch {
    return -1;
  }
}

export async function uploadRoutes(app: FastifyInstance) {
  const { db, config, paths, queue } = app.ctx;
  const maxBytes = config.MAX_UPLOAD_MB * 1024 * 1024;

  app.addContentTypeParser(
    'application/offset+octet-stream',
    { parseAs: 'buffer', bodyLimit: CHUNK_SIZE + 1024 },
    (_req, body, done) => done(null, body),
  );

  app.addHook('preHandler', requireOwner);

  /** Start an upload: creates the video row (status "uploading") and an empty file. */
  app.post('/api/uploads', async (req, reply) => {
    const input = createUploadInputSchema.parse(req.body);
    if (input.size > maxBytes) {
      return reply.code(413).send({ error: `File is larger than ${config.MAX_UPLOAD_MB} MB` });
    }
    if (input.trimStart != null && input.trimEnd != null && input.trimEnd <= input.trimStart) {
      return reply.code(400).send({ error: 'trimEnd must be after trimStart' });
    }
    const result = await db.transaction(async (tx) => {
      const [video] = await tx
        .insert(videos)
        .values({
          slug: randomSlug(12),
          ownerId: req.user!.id,
          title: input.title,
          status: 'uploading',
          originalSizeBytes: input.size,
          trimStart: input.trimStart != null ? Math.round(input.trimStart * 1000) : null,
          trimEnd: input.trimEnd != null ? Math.round(input.trimEnd * 1000) : null,
        })
        .returning();
      const [upload] = await tx
        .insert(uploads)
        .values({ videoId: video!.id, mime: input.mime, totalBytes: input.size })
        .returning();
      return { video: video!, upload: upload! };
    });
    const fh = await open(paths.uploadFile(result.upload.id), 'w');
    await fh.close();
    return reply.code(201).send({
      uploadId: result.upload.id,
      videoId: result.video.id,
      chunkSize: CHUNK_SIZE,
      offset: 0,
    });
  });

  /** Resume: how many bytes the server already has. */
  app.get('/api/uploads/:id', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const [u] = await db.select().from(uploads).where(eq(uploads.id, id)).limit(1);
    if (!u) return reply.code(404).send({ error: 'not_found' });
    const size = await fileSize(paths.uploadFile(id));
    return {
      uploadId: id,
      offset: Math.max(0, size),
      total: u.totalBytes,
      completed: !!u.completedAt,
    };
  });

  /** Append one chunk at the given offset. Returns 409 with the real offset on mismatch. */
  app.put('/api/uploads/:id', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const { offset } = offsetQuery.parse(req.query);
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return reply.code(415).send({ error: 'send the chunk as application/offset+octet-stream' });
    }
    return withLock(id, async () => {
      const [u] = await db
        .select()
        .from(uploads)
        .where(and(eq(uploads.id, id), isNull(uploads.completedAt)))
        .limit(1);
      if (!u) return reply.code(404).send({ error: 'not_found' });
      const file = paths.uploadFile(id);
      const current = await fileSize(file);
      if (current < 0) return reply.code(410).send({ error: 'upload expired' });
      if (offset !== current)
        return reply.code(409).send({ error: 'offset_mismatch', offset: current });
      if (current + body.length > u.totalBytes) {
        return reply.code(413).send({ error: 'chunk exceeds declared size' });
      }
      const fh = await open(file, 'a');
      try {
        await fh.write(body);
      } finally {
        await fh.close();
      }
      const received = current + body.length;
      await db.update(uploads).set({ receivedBytes: received }).where(eq(uploads.id, id));
      return { offset: received, total: u.totalBytes };
    });
  });

  /** All bytes are in: validate with ffprobe, then queue the transcode. */
  app.post('/api/uploads/:id/complete', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    return withLock(id, async () => {
      const [u] = await db.select().from(uploads).where(eq(uploads.id, id)).limit(1);
      if (!u) return reply.code(404).send({ error: 'not_found' });
      if (u.completedAt) return reply.code(409).send({ error: 'already completed' });
      const file = paths.uploadFile(id);
      const size = await fileSize(file);
      if (size !== u.totalBytes) {
        return reply.code(409).send({ error: 'incomplete', offset: Math.max(0, size) });
      }

      const fail = async (msg: string) => {
        await rm(file, { force: true });
        await db
          .update(videos)
          .set({ status: 'failed', error: msg, updatedAt: new Date() })
          .where(eq(videos.id, u.videoId));
        await db.update(uploads).set({ completedAt: new Date() }).where(eq(uploads.id, id));
        return reply.code(422).send({ error: msg });
      };

      let info;
      try {
        info = await probe(file);
      } catch (err) {
        req.log.warn({ err }, 'ffprobe rejected upload');
        return fail('The file is not a readable video');
      }
      if (info.durationSec > config.MAX_DURATION_SECONDS + 1) {
        return fail(`Video is longer than ${Math.round(config.MAX_DURATION_SECONDS / 60)} minutes`);
      }
      if (Math.max(info.displayWidth, info.displayHeight) > 1920 * 1.05) {
        return fail('Video resolution above 1080p is not accepted');
      }

      await db.update(uploads).set({ completedAt: new Date() }).where(eq(uploads.id, id));
      const [video] = await db
        .update(videos)
        .set({
          status: 'processing',
          durationMs: Math.round(info.durationSec * 1000),
          updatedAt: new Date(),
        })
        .where(eq(videos.id, u.videoId))
        .returning();
      await queue.add('transcode', { videoId: u.videoId, uploadId: id }, { jobId: u.videoId });
      return { videoId: video!.id, slug: video!.slug, status: video!.status };
    });
  });
}
