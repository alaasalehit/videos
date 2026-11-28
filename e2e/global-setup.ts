import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const SAMPLE_DIR = path.resolve(here, '.artifacts', 'samples');
export const SAMPLE = path.join(SAMPLE_DIR, 'testsrc.webm');

/** Generate a short test clip with ffmpeg (from the app image, so the host needs no ffmpeg). */
export default function globalSetup() {
  if (existsSync(SAMPLE)) return;
  mkdirSync(SAMPLE_DIR, { recursive: true });
  const ffmpegArgs = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=30',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000',
    '-t',
    '6',
    '-c:v',
    'libvpx-vp9',
    '-deadline',
    'realtime',
    '-cpu-used',
    '8',
    '-b:v',
    '2M',
    '-c:a',
    'libopus',
  ];
  try {
    execFileSync('ffmpeg', [...ffmpegArgs, SAMPLE], { stdio: 'inherit' });
  } catch {
    execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '--user',
        `${process.getuid?.() ?? 1000}`,
        '--entrypoint',
        'ffmpeg',
        '-v',
        `${SAMPLE_DIR}:/out`,
        'video-recorder-app:latest',
        ...ffmpegArgs,
        '/out/testsrc.webm',
      ],
      { stdio: 'inherit' },
    );
  }
}
