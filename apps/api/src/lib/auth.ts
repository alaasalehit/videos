import argon2 from 'argon2';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { sessions, users } from '../db/schema.js';
import { randomToken, sha256 } from './ids.js';

export const SESSION_COOKIE = 'vr_session';

const ARGON_OPTS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };

export const hashPassword = (pw: string) => argon2.hash(pw, ARGON_OPTS);
export async function verifyPassword(hash: string, pw: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, pw);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;
/** Burn the same time as a real check so login timing doesn't reveal whether an email exists. */
export async function verifyDummy(pw: string) {
  dummyHash ??= hashPassword('dummy-password-for-timing');
  await verifyPassword(await dummyHash, pw);
  return false;
}

/** Create the owner from env on first start; optionally reset the password. */
export async function seedOwner(db: Db, config: Config, log: { info: (m: string) => void }) {
  const email = config.OWNER_EMAIL?.toLowerCase();
  const password = config.OWNER_PASSWORD;
  const existing = await db.select().from(users).limit(2);
  if (existing.length === 0) {
    if (!email || !password) {
      throw new Error('No owner exists yet: set OWNER_EMAIL and OWNER_PASSWORD');
    }
    await db.insert(users).values({ email, passwordHash: await hashPassword(password) });
    log.info(`owner account created for ${email}`);
    return;
  }
  const owner = existing[0]!;
  if (config.OWNER_RESET_PASSWORD) {
    if (!password) throw new Error('OWNER_RESET_PASSWORD=true needs OWNER_PASSWORD');
    await db
      .update(users)
      .set({ passwordHash: await hashPassword(password), ...(email ? { email } : {}) })
      .where(eq(users.id, owner.id));
    await db.delete(sessions).where(eq(sessions.userId, owner.id));
    log.info('owner password reset; all sessions revoked. Set OWNER_RESET_PASSWORD=false again.');
  }
}

export interface SessionUser {
  id: string;
  email: string;
  sessionId: string;
  csrfToken: string;
}

export async function createSession(db: Db, userId: string, ttlDays: number) {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const expiresAt = new Date(Date.now() + ttlDays * 86400_000);
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  await db.insert(sessions).values({ id: sha256(token), userId, csrfToken, expiresAt });
  return { token, csrfToken, expiresAt };
}

export async function loadSession(db: Db, token: string | undefined): Promise<SessionUser | null> {
  if (!token || token.length > 100) return null;
  const id = sha256(token);
  const rows = await db
    .select({ id: users.id, email: users.email, csrfToken: sessions.csrfToken })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())))
    .limit(1);
  const r = rows[0];
  return r ? { ...r, sessionId: id } : null;
}

export function cookieOptions(config: Config, maxAgeSeconds?: number) {
  return {
    path: '/',
    httpOnly: true,
    secure: config.APP_ORIGIN.startsWith('https://'),
    sameSite: 'lax' as const,
    ...(maxAgeSeconds !== undefined ? { maxAge: maxAgeSeconds } : {}),
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

/** preHandler: owner only, with CSRF check on state-changing requests. */
export async function requireOwner(req: FastifyRequest, reply: FastifyReply) {
  if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const header = req.headers['x-csrf-token'];
    if (typeof header !== 'string' || header !== req.user.csrfToken) {
      return reply.code(403).send({ error: 'bad_csrf' });
    }
  }
}
