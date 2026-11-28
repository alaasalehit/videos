import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { canWatch, isListed, unlockInputSchema, type WatchDTO } from '@vr/shared';
import { signMediaToken, verifyMediaToken } from '@vr/shared/token';
import { videos, views, type VideoRow } from '../db/schema.js';
import { cookieOptions, verifyPassword } from '../lib/auth.js';
import { randomToken } from '../lib/ids.js';

const VIEWER_COOKIE = 'vr_viewer';
const UNLOCK_TTL_SECONDS = 12 * 3600;
const VIEW_DEDUPE_MS = 30 * 60_000;

const slugParams = z.object({ slug: z.string().regex(/^[A-Za-z0-9]{10,32}$/) });
const mediaParams = z.object({ videoId: z.string().uuid() });
const variantParams = mediaParams.extend({ variant: z.string().regex(/^\d{3,4}p$/) });
const segmentParams = variantParams.extend({
  file: z.string().regex(/^(init(_\d+)?\.mp4|seg_\d{3,6}\.m4s)$/),
});
const tokenQuery = z.object({ t: z.string().min(10).max(400) });

const unlockCookie = (videoId: string) => `vr_unlock_${videoId.replace(/-/g, '')}`;

export async function publicRoutes(app: FastifyInstance) {
  const { db, config, paths } = app.ctx;

  function viewerId(req: FastifyRequest, reply: FastifyReply): string {
    const existing = req.cookies[VIEWER_COOKIE];
    if (existing && /^[A-Za-z0-9_-]{16,64}$/.test(existing)) return existing;
    const id = randomToken(18);
    reply.setCookie(VIEWER_COOKIE, id, cookieOptions(config, 30 * 86400));
    return id;
  }

  function isUnlocked(req: FastifyRequest, videoId: string): boolean {
    const raw = req.cookies[unlockCookie(videoId)];
    if (!raw) return false;
    const r = req.unsignCookie(raw);
    return r.valid && r.value !== null && Number(r.value) > Date.now();
  }

  const isOwnerOf = (req: FastifyRequest, v: VideoRow) => !!req.user && req.user.id === v.ownerId;

  const mediaToken = (videoId: string, viewer: string) =>
    signMediaToken(config.MEDIA_SECRET, {
      videoId,
      viewerId: viewer,
      exp: Math.floor(Date.now() / 1000) + config.MEDIA_TOKEN_TTL_SECONDS,
    });

  async function countView(videoId: string, viewer: string) {
    const since = new Date(Date.now() - VIEW_DEDUPE_MS);
    const recent = await db
      .select({ id: views.id })
      .from(views)
      .where(
        and(eq(views.videoId, videoId), eq(views.viewerId, viewer), gt(views.createdAt, since)),
      )
      .limit(1);
    if (recent.length) return;
    await db.insert(views).values({ videoId, viewerId: viewer });
    await db
      .update(videos)
      .set({ viewCount: sql`${videos.viewCount} + 1` })
      .where(eq(videos.id, videoId));
  }

  // ---------- watch page API ----------

  app.get('/api/watch/:slug', async (req, reply) => {
    const { slug } = slugParams.parse(req.params);
    reply.header('cache-control', 'private, no-store').header('x-robots-tag', 'noindex');
    const [v] = await db.select().from(videos).where(eq(videos.slug, slug)).limit(1);
    if (!v) return reply.code(404).send({ error: 'not_found' });
    const owner = isOwnerOf(req, v);
    const decision = canWatch(
      {
        visibility: v.visibility,
        status: v.status,
        expiresAt: v.expiresAt,
        hasPassword: !!v.passwordHash,
      },
      { isOwner: owner, unlocked: isUnlocked(req, v.id), now: new Date() },
    );
    if (!decision.allow) {
      const code = { not_found: 404, expired: 410, password_required: 401, not_ready: 409 }[
        decision.reason
      ];
      return reply
        .code(code)
        .send({
          error: decision.reason,
          ...(decision.reason === 'password_required' ? { title: v.title } : {}),
        });
    }
    const viewer = viewerId(req, reply);
    if (!owner) await countView(v.id, viewer);
    const t = mediaToken(v.id, viewer);
    const dto: WatchDTO = {
      slug: v.slug,
      title: v.title,
      description: v.description,
      visibility: v.visibility,
      durationMs: v.durationMs,
      watermark: v.watermark,
      playlistUrl: `/media/${v.id}/master.m3u8?t=${t}`,
      posterUrl: `/media/${v.id}/poster.jpg?t=${t}`,
      noindex: v.visibility !== 'public',
    };
    return dto;
  });

  app.post(
    '/api/watch/:slug/unlock',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { slug } = slugParams.parse(req.params);
      const { password } = unlockInputSchema.parse(req.body);
      const [v] = await db.select().from(videos).where(eq(videos.slug, slug)).limit(1);
      if (!v || v.visibility === 'private' || !v.passwordHash) {
        return reply.code(404).send({ error: 'not_found' });
      }
      if (!(await verifyPassword(v.passwordHash, password))) {
        return reply.code(401).send({ error: 'wrong_password' });
      }
      reply.setCookie(unlockCookie(v.id), String(Date.now() + UNLOCK_TTL_SECONDS * 1000), {
        ...cookieOptions(config, UNLOCK_TTL_SECONDS),
        signed: true,
      });
      return { ok: true };
    },
  );

  app.get('/api/showcase', async (req, reply) => {
    if (!config.SHOWCASE_ENABLED) return reply.code(404).send({ error: 'disabled' });
    const now = new Date();
    const rows = await db
      .select()
      .from(videos)
      .where(
        and(
          eq(videos.visibility, 'public'),
          eq(videos.status, 'ready'),
          isNull(videos.passwordHash),
          or(isNull(videos.expiresAt), gt(videos.expiresAt, now)),
        ),
      )
      .orderBy(desc(videos.createdAt))
      .limit(50);
    const viewer = viewerId(req, reply);
    return {
      items: rows
        .filter((v) => isListed({ ...v, hasPassword: !!v.passwordHash }, now))
        .map((v) => ({
          slug: v.slug,
          title: v.title,
          description: v.description,
          durationMs: v.durationMs,
          posterUrl: `/media/${v.id}/poster.jpg?t=${mediaToken(v.id, viewer)}`,
        })),
    };
  });

  // ---------- signed media ----------

  function checkToken(req: FastifyRequest, reply: FastifyReply, videoId: string): string | null {
    const q = tokenQuery.safeParse(req.query);
    if (!q.success) {
      void reply.code(403).send({ error: 'missing_token' });
      return null;
    }
    const r = verifyMediaToken(config.MEDIA_SECRET, q.data.t, { videoId });
    if (!r.ok) {
      void reply.code(403).send({ error: `token_${r.reason}` });
      return null;
    }
    return q.data.t;
  }

  const mediaHeaders = (reply: FastifyReply, type: string) =>
    reply
      .header('content-type', type)
      .header('cache-control', 'private, no-store')
      .header('content-disposition', 'inline')
      .header('x-robots-tag', 'noindex')
      .header('cross-origin-resource-policy', 'same-origin');

  /** Append the token to every URI in a playlist (segment lines and EXT-X-MAP). */
  function signPlaylist(text: string, token: string): string {
    const q = `?t=${encodeURIComponent(token)}`;
    return text
      .split('\n')
      .map((line) => {
        const l = line.trim();
        if (!l) return line;
        if (l.startsWith('#'))
          return line.replace(/URI="([^"?]+)"/g, (_m, uri: string) => `URI="${uri}${q}"`);
        return `${l}${q}`;
      })
      .join('\n');
  }

  async function readyVideo(videoId: string) {
    const [v] = await db
      .select({ id: videos.id, status: videos.status })
      .from(videos)
      .where(eq(videos.id, videoId))
      .limit(1);
    return v?.status === 'ready' ? v : null;
  }

  async function sendPlaylist(reply: FastifyReply, file: string, token: string) {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      return reply.code(404).send({ error: 'not_found' });
    }
    return mediaHeaders(reply, 'application/vnd.apple.mpegurl').send(signPlaylist(text, token));
  }

  async function sendFile(reply: FastifyReply, file: string, type: string) {
    let size: number;
    try {
      size = (await stat(file)).size;
    } catch {
      return reply.code(404).send({ error: 'not_found' });
    }
    return mediaHeaders(reply, type).header('content-length', size).send(createReadStream(file));
  }

  const mediaOpts = { config: { rateLimit: { max: 1200, timeWindow: '1 minute' } } };

  app.get('/media/:videoId/master.m3u8', mediaOpts, async (req, reply) => {
    const { videoId } = mediaParams.parse(req.params);
    const token = checkToken(req, reply, videoId);
    if (!token) return reply;
    if (!(await readyVideo(videoId))) return reply.code(404).send({ error: 'not_found' });
    return sendPlaylist(reply, path.join(paths.videoDir(videoId), 'hls', 'master.m3u8'), token);
  });

  app.get('/media/:videoId/poster.jpg', mediaOpts, async (req, reply) => {
    const { videoId } = mediaParams.parse(req.params);
    if (!checkToken(req, reply, videoId)) return reply;
    return sendFile(reply, path.join(paths.videoDir(videoId), 'poster.jpg'), 'image/jpeg');
  });

  app.get('/media/:videoId/:variant/index.m3u8', mediaOpts, async (req, reply) => {
    const { videoId, variant } = variantParams.parse(req.params);
    const token = checkToken(req, reply, videoId);
    if (!token) return reply;
    if (!(await readyVideo(videoId))) return reply.code(404).send({ error: 'not_found' });
    return sendPlaylist(
      reply,
      path.join(paths.videoDir(videoId), 'hls', variant, 'index.m3u8'),
      token,
    );
  });

  app.get('/media/:videoId/:variant/:file', mediaOpts, async (req, reply) => {
    const { videoId, variant, file } = segmentParams.parse(req.params);
    if (!checkToken(req, reply, videoId)) return reply;
    const type = file.endsWith('.mp4') ? 'video/mp4' : 'video/iso.segment';
    return sendFile(reply, path.join(paths.videoDir(videoId), 'hls', variant, file), type);
  });
}
