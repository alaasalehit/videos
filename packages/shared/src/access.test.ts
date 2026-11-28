import { describe, expect, it } from 'vitest';
import { canWatch, isListed, type AccessSubject } from './access.js';

const now = new Date('2026-01-01T00:00:00Z');
const base: AccessSubject = {
  visibility: 'unlisted',
  status: 'ready',
  expiresAt: null,
  hasPassword: false,
};
const viewer = { isOwner: false, unlocked: false, now };
const owner = { isOwner: true, unlocked: false, now };

describe('canWatch', () => {
  it('hides private videos from viewers but not the owner', () => {
    const v = { ...base, visibility: 'private' as const };
    expect(canWatch(v, viewer)).toEqual({ allow: false, reason: 'not_found' });
    expect(canWatch(v, owner)).toEqual({ allow: true });
  });

  it('allows unlisted and public videos to anyone with the link', () => {
    expect(canWatch(base, viewer).allow).toBe(true);
    expect(canWatch({ ...base, visibility: 'public' }, viewer).allow).toBe(true);
  });

  it('blocks videos that are not ready', () => {
    expect(canWatch({ ...base, status: 'processing' }, viewer)).toEqual({
      allow: false,
      reason: 'not_found',
    });
    expect(canWatch({ ...base, status: 'processing' }, owner)).toEqual({
      allow: false,
      reason: 'not_ready',
    });
  });

  it('respects expiry for viewers only', () => {
    const v = { ...base, expiresAt: new Date('2025-12-31T23:59:59Z') };
    expect(canWatch(v, viewer)).toEqual({ allow: false, reason: 'expired' });
    expect(canWatch(v, owner).allow).toBe(true);
    expect(canWatch({ ...base, expiresAt: new Date('2026-02-01') }, viewer).allow).toBe(true);
  });

  it('requires the password until unlocked', () => {
    const v = { ...base, hasPassword: true };
    expect(canWatch(v, viewer)).toEqual({ allow: false, reason: 'password_required' });
    expect(canWatch(v, { ...viewer, unlocked: true }).allow).toBe(true);
    expect(canWatch(v, owner).allow).toBe(true);
  });

  it('checks expiry before password', () => {
    const v = { ...base, hasPassword: true, expiresAt: new Date('2025-01-01') };
    expect(canWatch(v, viewer)).toEqual({ allow: false, reason: 'expired' });
  });
});

describe('isListed', () => {
  it('lists only public, ready, unexpired, passwordless videos', () => {
    expect(isListed({ ...base, visibility: 'public' }, now)).toBe(true);
    expect(isListed(base, now)).toBe(false);
    expect(isListed({ ...base, visibility: 'public', hasPassword: true }, now)).toBe(false);
    expect(isListed({ ...base, visibility: 'public', status: 'processing' }, now)).toBe(false);
    expect(
      isListed({ ...base, visibility: 'public', expiresAt: new Date('2025-01-01') }, now),
    ).toBe(false);
  });
});
