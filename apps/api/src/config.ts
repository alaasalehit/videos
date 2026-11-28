import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  PORT: z.coerce.number().int().default(3000),
  APP_ORIGIN: z
    .string()
    .url()
    .default('http://127.0.0.1:8085')
    .transform((u) => u.replace(/\/+$/, '')),
  /** Extra origins allowed to POST (comma separated), e.g. http://127.0.0.1:8085 for local tests */
  EXTRA_ORIGINS: z
    .string()
    .default('')
    .transform((s) =>
      s
        .split(',')
        .map((o) => o.trim().replace(/\/+$/, ''))
        .filter(Boolean),
    ),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default('redis://redis:6379'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  MEDIA_SECRET: z.string().min(32, 'MEDIA_SECRET must be at least 32 characters'),
  OWNER_EMAIL: z.string().email().optional(),
  OWNER_PASSWORD: z.string().min(10).optional(),
  OWNER_RESET_PASSWORD: bool,
  DATA_DIR: z.string().default('/data/videos'),
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(500),
  MAX_DURATION_SECONDS: z.coerce.number().int().positive().default(600),
  MEDIA_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(14),
  SHOWCASE_ENABLED: bool,
  TRUST_CLOUDFLARE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  LOG_LEVEL: z.string().default('info'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = schema.safeParse(env);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${msg}`);
  }
  return r.data;
}
