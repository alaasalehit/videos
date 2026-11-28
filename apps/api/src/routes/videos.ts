import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { updateVideoInputSchema, type VideoDTO } from '@vr/shared';
import { uploads, videos, type VideoRow } from '../db/schema.js';
import { hashPassword, requireOwner } from '../lib/auth.js';

const idParams = z.object({ id: z.string().uuid() });

export function toVideoDTO(
  v: VideoRow,
  extra: { progress?: number } = {},
): VideoDTO & { progress?: number } {
  return {
    id: v.id,
    slug: v.slug,
    title: v.title,
    description: v.description,
    status: v.status,
    visibility: v.visibility,
    error: v.error,
    durationMs: v.durationMs,
    width: v.width,
    height: v.height,
    sizeBytes: v.sizeBytes,
    renditions: v.renditions,
    expiresAt: v.expiresAt?.toISOString() ?? null,
    hasPassword: !!v.passwordHash,
    watermark: v.watermark,
    viewCount: v.viewCount,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
    thumbnailUrl:
      v.status === 'ready' ? `/api/videos/${v.id}/thumb?v=${v.updatedAt.getTime()}` : null,
    ...extra,
  };
}

export async function videoRoutes(app: FastifyInstance) {
  const { db, paths, queue } = app.ctx;
  app.addHook('preHandler', requireOwner);

  const findOwned = async (id: string, ownerId: string) => {
    const [v] = await db
      .select()
      .from(videos)
      .where(and(eq(videos.id, id), eq(videos.ownerId, ownerId)))
      .limit(1);
    return v;
  };

  const progressOf = async (v: VideoRow) => {
    if (v.status !== 'processing') return undefined;
    const job = await queue.getJob(v.id).catch(() => undefined);
    return typeof job?.progress === 'number' ? job.progress : 0;
  };

  app.get('/api/videos', async (req) => {
    const rows = await db
      .select()
      .from(videos)
      .where(eq(videos.ownerId, req.user!.id))
      .orderBy(desc(videos.createdAt));
    const items = await Promise.all(
      rows.map(async (v) => toVideoDTO(v, { progress: await progressOf(v) })),
    );
    const totalBytes = rows.reduce((s, v) => s + (v.sizeBytes ?? 0), 0);
    return { items, totalBytes };
  });

  app.get('/api/videos/:id', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const v = await findOwned(id, req.user!.id);
    if (!v) return reply.code(404).send({ error: 'not_found' });
    return toVideoDTO(v, { progress: await progressOf(v) });
  });

  app.patch('/api/videos/:id', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const input = updateVideoInputSchema.parse(req.body);
    const v = await findOwned(id, req.user!.id);
    if (!v) return reply.code(404).send({ error: 'not_found' });
    const set: Partial<typeof videos.$inferInsert> = { updatedAt: new Date() };
    if (input.title !== undefined) set.title = input.title;
    if (input.description !== undefined) set.description = input.description;
    if (input.visibility !== undefined) set.visibility = input.visibility;
    if (input.expiresAt !== undefined)
      set.expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (input.watermark !== undefined) set.watermark = input.watermark || null;
    if (input.password !== undefined) {
      set.passwordHash = input.password ? await hashPassword(input.password) : null;
    }
    const [updated] = await db.update(videos).set(set).where(eq(videos.id, id)).returning();
    return toVideoDTO(updated!);
  });

  app.delete('/api/videos/:id', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const v = await findOwned(id, req.user!.id);
    if (!v) return reply.code(404).send({ error: 'not_found' });
    const ups = await db.select({ id: uploads.id }).from(uploads).where(eq(uploads.videoId, id));
    const job = await queue.getJob(id).catch(() => undefined);
    await job?.remove().catch(() => {}); // fails harmlessly if the job is running right now
    await db.delete(videos).where(eq(videos.id, id));
    await rm(paths.videoDir(id), { recursive: true, force: true });
    await Promise.all(ups.map((u) => rm(paths.uploadFile(u.id), { force: true })));
    return { ok: true };
  });

  app.get('/api/videos/:id/thumb', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const v = await findOwned(id, req.user!.id);
    if (!v) return reply.code(404).send({ error: 'not_found' });
    const file = path.join(paths.videoDir(id), 'thumb.jpg');
    try {
      await stat(file);
    } catch {
      return reply.code(404).send({ error: 'not_found' });
    }
    return reply
      .header('content-type', 'image/jpeg')
      .header('cache-control', 'private, max-age=3600')
      .send(createReadStream(file));
  });
}
