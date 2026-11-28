import { describe, expect, it } from 'vitest';
import { planRenditions } from './transcode.js';

describe('planRenditions', () => {
  it('makes 720p + 480p for a 1080p source (no 1080p, never upscale)', () => {
    expect(planRenditions({ displayWidth: 1920, displayHeight: 1080 })).toEqual([
      { name: '720p', width: 1280, height: 720, maxrateK: 2500 },
      { name: '480p', width: 854, height: 480, maxrateK: 1200 },
    ]);
  });

  it('keeps a 480p source at its own size', () => {
    expect(planRenditions({ displayWidth: 640, displayHeight: 480 })).toEqual([
      { name: '480p', width: 640, height: 480, maxrateK: 1200 },
    ]);
  });

  it('uses the short side for portrait video', () => {
    const [top] = planRenditions({ displayWidth: 1080, displayHeight: 1920 });
    expect(top).toMatchObject({ name: '720p', width: 720, height: 1280 });
  });

  it('produces even dimensions', () => {
    for (const r of planRenditions({ displayWidth: 1279, displayHeight: 721 })) {
      expect(r.width % 2).toBe(0);
      expect(r.height % 2).toBe(0);
    }
  });
});
