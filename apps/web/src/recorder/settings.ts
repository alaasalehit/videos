export type Resolution = '480p' | '720p' | '1080p';
export type Quality = 'low' | 'medium' | 'high';

export const RESOLUTIONS: Record<Resolution, { width: number; height: number; label: string }> = {
  '480p': { width: 640, height: 480, label: '640×480' },
  '720p': { width: 1280, height: 720, label: '1280×720' },
  '1080p': { width: 1920, height: 1080, label: '1920×1080' },
};

/** MediaRecorder videoBitsPerSecond by resolution and quality. */
const BITRATES: Record<Resolution, Record<Quality, number>> = {
  '480p': { low: 1_000_000, medium: 1_500_000, high: 2_500_000 },
  '720p': { low: 2_000_000, medium: 3_500_000, high: 5_000_000 },
  '1080p': { low: 4_000_000, medium: 6_000_000, high: 8_000_000 },
};
export const bitrateFor = (r: Resolution, q: Quality) => BITRATES[r][q];

export function pickMimeType(): string {
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
    'video/mp4;codecs=avc1,mp4a',
    'video/mp4',
  ];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
}

export interface RecorderSettings {
  cameraId: string;
  micId: string;
  resolution: Resolution;
  fps: 24 | 30;
  quality: Quality;
  maxSeconds: number;
  gain: number;
}

export const DEFAULT_SETTINGS: RecorderSettings = {
  cameraId: '',
  micId: '',
  resolution: '720p',
  fps: 30,
  quality: 'medium',
  maxSeconds: 180,
  gain: 1,
};

export function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...(JSON.parse(raw) as Partial<T>) } : fallback;
  } catch {
    return fallback;
  }
}

export function saveJSON(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage may be unavailable */
  }
}
