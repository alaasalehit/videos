import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, lt } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/index.js';
import { sessions, uploads, videos, views } from '../db/schema.js';
import type { Paths } from './paths.js';

const STALE_UPLOAD_MS = 24 * 3600_000;

/**
 * Housekeeping, run hourly:
 *  - delete videos stuck in "uploading" for over 24 h (abandoned uploads) and their files
 *  - delete upload files on disk that no longer have a DB row
 *  - prune expired sessions and view records older than 90 days
 */
export async function sweep(db: Db, paths: Paths, log: FastifyBaseLogger) {
  const cutoff = new Date(Date.now() - STALE_UPLOAD_MS);
  const stale = await db
    .select({ videoId: videos.id, uploadId: uploads.id })
    .from(videos)
    .innerJoin(uploads, eq(uploads.videoId, videos.id))
    .where(and(eq(videos.status, 'uploading'), lt(videos.createdAt, cutoff)));
  for (const s of stale) {
    await db.delete(videos).where(eq(videos.id, s.videoId));
    await rm(paths.uploadFile(s.uploadId), { force: true });
    await rm(paths.videoDir(s.videoId), { recursive: true, force: true });
  }
  if (stale.length) log.info({ count: stale.length }, 'removed abandoned uploads');

  const known = new Set(
    (await db.select({ id: uploads.id }).from(uploads)).map((u) => `${u.id}.bin`),
  );
  for (const f of await readdir(paths.uploadsDir).catch(() => [] as string[])) {
    const p = path.join(paths.uploadsDir, f);
    if (!known.has(f) && (await stat(p)).mtimeMs < Date.now() - 3600_000) {
      await rm(p, { force: true });
      log.info({ file: f }, 'removed orphan upload file');
    }
  }

  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  await db.delete(views).where(lt(views.createdAt, new Date(Date.now() - 90 * 86400_000)));
}

export function startSweeper(db: Db, paths: Paths, log: FastifyBaseLogger) {
  const run = () => sweep(db, paths, log).catch((err) => log.error({ err }, 'sweep failed'));
  const first = setTimeout(run, 30_000);
  const timer = setInterval(run, 3600_000);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
