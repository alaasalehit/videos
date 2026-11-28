import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { randomSlug, sha256 } from './ids.js';

describe('randomSlug', () => {
  it('is 12 URL-safe characters without look-alikes', () => {
    for (let i = 0; i < 200; i++) {
      const s = randomSlug();
      expect(s).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{12}$/);
    }
  });

  it('does not repeat', () => {
    const seen = new Set(Array.from({ length: 5000 }, () => randomSlug()));
    expect(seen.size).toBe(5000);
  });
});

describe('sha256', () => {
  it('hashes to hex', () => {
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('loadConfig', () => {
  const base = {
    DATABASE_URL: 'postgres://x',
    SESSION_SECRET: 's'.repeat(40),
    MEDIA_SECRET: 'm'.repeat(40),
  };

  it('applies defaults and parses lists', () => {
    const c = loadConfig({
      ...base,
      APP_ORIGIN: 'https://video.example.com/',
      EXTRA_ORIGINS: 'http://a:1, http://b:2/',
    });
    expect(c.APP_ORIGIN).toBe('https://video.example.com');
    expect(c.EXTRA_ORIGINS).toEqual(['http://a:1', 'http://b:2']);
    expect(c.MAX_UPLOAD_MB).toBe(500);
    expect(c.SHOWCASE_ENABLED).toBe(false);
  });

  it('rejects weak secrets', () => {
    expect(() => loadConfig({ ...base, MEDIA_SECRET: 'short' })).toThrow(/MEDIA_SECRET/);
  });
});
