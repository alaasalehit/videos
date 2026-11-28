import { describe, expect, it } from 'vitest';
import { signMediaToken, verifyMediaToken } from './token.js';

const secret = 'x'.repeat(48);
const now = 1_800_000_000;
const claims = { videoId: 'vid_123', exp: now + 600, viewerId: 'viewerABC' };

describe('media tokens', () => {
  it('round-trips a valid token', () => {
    const t = signMediaToken(secret, claims);
    expect(verifyMediaToken(secret, t, { videoId: 'vid_123', nowSeconds: now })).toEqual({
      ok: true,
      claims,
    });
  });

  it('rejects expired tokens', () => {
    const t = signMediaToken(secret, claims);
    expect(verifyMediaToken(secret, t, { videoId: 'vid_123', nowSeconds: now + 601 })).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('rejects tokens for another video', () => {
    const t = signMediaToken(secret, claims);
    expect(verifyMediaToken(secret, t, { videoId: 'other', nowSeconds: now }).ok).toBe(false);
  });

  it('rejects a wrong secret', () => {
    const t = signMediaToken(secret, claims);
    const r = verifyMediaToken('y'.repeat(48), t, { videoId: 'vid_123', nowSeconds: now });
    expect(r).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('rejects tampered payloads', () => {
    const t = signMediaToken(secret, claims);
    const [, sig] = t.split('.');
    const forged = `${Buffer.from(`vid_123.${now + 99999}.viewerABC`).toString('base64url')}.${sig}`;
    expect(verifyMediaToken(secret, forged, { videoId: 'vid_123', nowSeconds: now }).ok).toBe(
      false,
    );
  });

  it('rejects malformed tokens', () => {
    for (const bad of ['', 'abc', 'a.b.c', '.']) {
      expect(verifyMediaToken(secret, bad, { videoId: 'vid_123', nowSeconds: now }).ok).toBe(false);
    }
  });

  it('refuses short secrets and unsafe claim characters', () => {
    expect(() => signMediaToken('short', claims)).toThrow();
    expect(() => signMediaToken(secret, { ...claims, viewerId: 'a.b' })).toThrow();
  });
});
