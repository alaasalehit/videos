import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { ZodError } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import type { Paths } from './lib/paths.js';
import type { TranscodeJob } from './lib/queue.js';
import { healthRoutes } from './routes/health.js';

export interface AppContext {
  config: Config;
  db: Db;
  redis: Redis;
  queue: Queue<TranscodeJob>;
  paths: Paths;
}

declare module 'fastify' {
  interface FastifyInstance {
    ctx: AppContext;
  }
}

export function clientIp(req: FastifyRequest, trustCloudflare: boolean): string {
  const cf = req.headers['cf-connecting-ip'];
  if (trustCloudflare && typeof cf === 'string' && cf.length > 0 && cf.length < 64) return cf;
  return req.ip;
}

export async function buildApp(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: ctx.config.LOG_LEVEL,
      redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]'],
    },
    trustProxy: true, // Caddy sits in front; real client IP comes from CF-Connecting-IP
    bodyLimit: 1024 * 1024,
    disableRequestLogging: false,
  });
  app.decorate('ctx', ctx);

  await app.register(cookie, { secret: ctx.config.SESSION_SECRET });
  await app.register(helmet, {
    // CSP for the SPA is set by Caddy; API responses are JSON/media.
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
    keyGenerator: (req) => clientIp(req, ctx.config.TRUST_CLOUDFLARE),
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: 'invalid_input', issues: err.issues });
    }
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? 'internal_error' : err.message });
  });

  // CORS: the app is same-origin only. Reject cross-origin state-changing requests early.
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin !== ctx.config.APP_ORIGIN) {
      return reply.code(403).send({ error: 'bad_origin' });
    }
  });

  await app.register(healthRoutes);
  return app;
}
