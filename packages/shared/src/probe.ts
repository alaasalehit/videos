import { spawn } from 'node:child_process';

export interface ProbeResult {
  durationSec: number;
  width: number;
  height: number;
  /** display dimensions after applying rotation metadata */
  displayWidth: number;
  displayHeight: number;
  rotation: number;
  fps: number;
  hasAudio: boolean;
  audioChannels: number;
  videoCodec: string;
  formatName: string;
}

export function run(
  cmd: string,
  args: string[],
  opts: { timeoutMs?: number; onStdout?: (chunk: string) => void } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = opts.timeoutMs
      ? setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs)
      : undefined;
    child.stdout.on('data', (d: Buffer) => {
      const s = d.toString();
      if (opts.onStdout) opts.onStdout(s);
      else if (stdout.length < 4_000_000) stdout += s;
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-20_000);
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else {
        const tail = stderr.trim().split('\n').slice(-5).join('\n');
        reject(new Error(`${cmd} exited with ${code ?? signal}: ${tail}`));
      }
    });
  });
}

function parseRate(r: string | undefined): number {
  if (!r) return 0;
  const [n, d] = r.split('/').map(Number);
  if (!n || !d) return 0;
  return n / d;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  channels?: number;
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number }>;
}

/**
 * MediaRecorder WebM files usually carry no duration. Fall back to remuxing to
 * the null muxer (fast, no decoding) and reading the last timestamp.
 */
async function measureDuration(file: string): Promise<number> {
  const { stderr } = await run(
    'ffmpeg',
    ['-hide_banner', '-nostdin', '-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-'],
    { timeoutMs: 120_000 },
  );
  const matches = [...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  const last = matches.at(-1);
  if (!last) return 0;
  return Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
}

export async function probe(file: string): Promise<ProbeResult> {
  const { stdout } = await run(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
    { timeoutMs: 60_000 },
  );
  const data = JSON.parse(stdout) as {
    format?: { duration?: string; format_name?: string };
    streams?: FfprobeStream[];
  };
  const streams = data.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video');
  if (!v || !v.width || !v.height) throw new Error('No video stream found');
  const a = streams.find((s) => s.codec_type === 'audio');

  const rotRaw =
    v.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation ??
    Number(v.tags?.rotate ?? 0);
  const rotation = ((Math.round(rotRaw) % 360) + 360) % 360;
  const swap = rotation === 90 || rotation === 270;

  let durationSec = Number(data.format?.duration);
  if (!Number.isFinite(durationSec) || durationSec <= 0) durationSec = await measureDuration(file);

  // r_frame_rate is often 1000/1 for MediaRecorder WebM; prefer avg_frame_rate.
  let fps = parseRate(v.avg_frame_rate);
  if (!fps || fps > 120) fps = parseRate(v.r_frame_rate);
  if (!fps || fps > 120) fps = 30;

  return {
    durationSec,
    width: v.width,
    height: v.height,
    displayWidth: swap ? v.height : v.width,
    displayHeight: swap ? v.width : v.height,
    rotation,
    fps,
    hasAudio: Boolean(a),
    audioChannels: a?.channels ?? 0,
    videoCodec: v.codec_name ?? 'unknown',
    formatName: data.format?.format_name ?? 'unknown',
  };
}
