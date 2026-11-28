import type { Visibility } from './schemas.js';

export interface AccessSubject {
  visibility: Visibility;
  status: string;
  expiresAt: Date | null;
  hasPassword: boolean;
}

export interface AccessContext {
  isOwner: boolean;
  /** true when the viewer has entered the correct password for this video */
  unlocked: boolean;
  now: Date;
}

export type AccessDecision =
  | { allow: true }
  | { allow: false; reason: 'not_found' | 'expired' | 'password_required' | 'not_ready' };

/**
 * Decide whether a viewer can watch a video.
 * - private: owner only (others get not_found so private videos are not revealed)
 * - unlisted/public: anyone with the link, subject to expiry and password
 * The owner can always watch their own ready videos.
 */
export function canWatch(v: AccessSubject, ctx: AccessContext): AccessDecision {
  if (ctx.isOwner) {
    return v.status === 'ready' ? { allow: true } : { allow: false, reason: 'not_ready' };
  }
  if (v.visibility === 'private') return { allow: false, reason: 'not_found' };
  if (v.status !== 'ready') return { allow: false, reason: 'not_found' };
  if (v.expiresAt && v.expiresAt.getTime() <= ctx.now.getTime()) {
    return { allow: false, reason: 'expired' };
  }
  if (v.hasPassword && !ctx.unlocked) return { allow: false, reason: 'password_required' };
  return { allow: true };
}

/** Whether the video may appear on the public showcase page. */
export function isListed(v: AccessSubject, now: Date): boolean {
  return (
    v.visibility === 'public' &&
    v.status === 'ready' &&
    !v.hasPassword &&
    (!v.expiresAt || v.expiresAt.getTime() > now.getTime())
  );
}
