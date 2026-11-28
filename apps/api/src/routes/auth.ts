import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { loginInputSchema } from '@vr/shared';
import { sessions, users } from '../db/schema.js';
import {
  SESSION_COOKIE,
  cookieOptions,
  createSession,
  requireOwner,
  verifyDummy,
  verifyPassword,
} from '../lib/auth.js';

export async function authRoutes(app: FastifyInstance) {
  const { db, config } = app.ctx;

  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const input = loginInputSchema.parse(req.body);
      const [user] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
      const ok = user
        ? await verifyPassword(user.passwordHash, input.password)
        : await verifyDummy(input.password);
      if (!user || !ok) {
        req.log.warn({ email: input.email }, 'failed login');
        return reply.code(401).send({ error: 'invalid_credentials' });
      }
      const s = await createSession(db, user.id, config.SESSION_TTL_DAYS);
      reply.setCookie(
        SESSION_COOKIE,
        s.token,
        cookieOptions(config, config.SESSION_TTL_DAYS * 86400),
      );
      return { user: { email: user.email }, csrfToken: s.csrfToken };
    },
  );

  app.post('/api/auth/logout', { preHandler: requireOwner }, async (req, reply) => {
    await db.delete(sessions).where(eq(sessions.id, req.user!.sessionId));
    reply.clearCookie(SESSION_COOKIE, cookieOptions(config));
    return { ok: true };
  });

  app.get('/api/auth/me', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    return { user: { email: req.user.email }, csrfToken: req.user.csrfToken };
  });
}
