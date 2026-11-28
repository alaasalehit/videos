import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Media access tokens: base64url("<videoId>.<expUnixSeconds>.<viewerId>") + "." + base64url(HMAC-SHA256).
 * They bind a viewer session to one video for a short time.
 */
export interface MediaClaims {
  videoId: string;
  exp: number; // unix seconds
  viewerId: string;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

function mac(secret: string, payload: string): Buffer {
  return createHmac('sha256', secret).update(payload).digest();
}

export function signMediaToken(secret: string, claims: MediaClaims): string {
  if (secret.length < 32) throw new Error('secret too short');
  for (const part of [claims.videoId, claims.viewerId]) {
    if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error('invalid claim characters');
  }
  const payload = `${claims.videoId}.${Math.floor(claims.exp)}.${claims.viewerId}`;
  return `${b64u(payload)}.${b64u(mac(secret, payload))}`;
}

export type VerifyResult =
  | { ok: true; claims: MediaClaims }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'wrong_video' };

export function verifyMediaToken(
  secret: string,
  token: string,
  opts: { videoId: string; nowSeconds?: number },
): VerifyResult {
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  let payload: string;
  let sig: Buffer;
  try {
    payload = Buffer.from(parts[0], 'base64url').toString('utf8');
    sig = Buffer.from(parts[1], 'base64url');
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const expected = mac(secret, payload);
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) {
    return { ok: false, reason: 'bad_signature' };
  }
  const [videoId, expStr, viewerId] = payload.split('.');
  const exp = Number(expStr);
  if (!videoId || !viewerId || !Number.isFinite(exp)) return { ok: false, reason: 'malformed' };
  if (videoId !== opts.videoId) return { ok: false, reason: 'wrong_video' };
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (exp <= now) return { ok: false, reason: 'expired' };
  return { ok: true, claims: { videoId, exp, viewerId } };
}
