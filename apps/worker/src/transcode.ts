import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { run, type ProbeResult } from '@vr/shared/probe';
import type { Rendition } from '@vr/shared';

export interface RenditionPlan {
  name: string;
  width: number;
  height: number;
  maxrateK: number;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Pick renditions by the short side: 720p (+480p when the source is at least 720p).
 * Never upscale; keep the aspect ratio. Works for portrait video too.
 */
export function planRenditions(
  p: Pick<ProbeResult, 'displayWidth' | 'displayHeight'>,
): RenditionPlan[] {
  const w = p.displayWidth;
  const h = p.displayHeight;
  const short = Math.min(w, h);
  const targets = short >= 720 ? [720, 480] : [short];
  return targets.map((t) => {
    const scale = t / short;
    const width = even(w * scale);
    const height = even(h * scale);
    const name = `${Math.min(width, height)}p`;
    const maxrateK = t >= 720 ? 2500 : t >= 480 ? 1200 : 800;
    return { name, width, height, maxrateK };
  });
}

export interface TranscodeOptions {
  input: string;
  outDir: string;
  probe: ProbeResult;
  trimStartSec?: number | null;
  trimEndSec?: number | null;
  nice: number;
  onProgress?: (fraction: number) => void;
}

export interface TranscodeResult {
  renditions: Rendition[];
  durationSec: number;
  sizeBytes: number;
}

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? await dirSize(p) : (await stat(p)).size;
  }
  return total;
}

/** Peak bits/s over segments, from the variant playlist and the files on disk. */
async function measureBandwidth(variantDir: string): Promise<number> {
  const playlist = await readFile(path.join(variantDir, 'index.m3u8'), 'utf8');
  const lines = playlist.split('\n');
  let peak = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^#EXTINF:([\d.]+)/.exec(lines[i] ?? '');
    const seg = lines[i + 1]?.trim();
    if (m && seg) {
      const dur = Number(m[1]);
      const size = (await stat(path.join(variantDir, seg))).size;
      if (dur > 0.5) peak = Math.max(peak, (size * 8) / dur);
    }
  }
  return Math.max(Math.round(peak), 64_000);
}

export async function transcodeToHls(o: TranscodeOptions): Promise<TranscodeResult> {
  const plan = planRenditions(o.probe);
  const start = o.trimStartSec && o.trimStartSec > 0 ? o.trimStartSec : 0;
  const end =
    o.trimEndSec && o.trimEndSec > start
      ? Math.min(o.trimEndSec, o.probe.durationSec)
      : o.probe.durationSec;
  const durationSec = Math.max(0.1, end - start);
  const fps = Math.min(30, Math.max(15, Math.round(o.probe.fps)));
  const audio = o.probe.hasAudio;
  const channels = o.probe.audioChannels === 1 ? 1 : 2;

  await rm(o.outDir, { recursive: true, force: true });
  await mkdir(o.outDir, { recursive: true });

  const split =
    plan.length > 1 ? `split=${plan.length}${plan.map((_, i) => `[s${i}]`).join('')};` : '';
  const filters = plan
    .map(
      (r, i) =>
        `${plan.length > 1 ? `[s${i}]` : '[0:v]'}scale=${r.width}:${r.height}:flags=bicubic,setsar=1[v${i}]`,
    )
    .join(';');
  const filterComplex = plan.length > 1 ? `[0:v]${split}${filters}` : filters;

  const args: string[] = [
    '-n',
    String(o.nice),
    'ffmpeg',
    '-hide_banner',
    '-nostdin',
    '-y',
    '-loglevel',
    'error',
  ];
  if (start > 0) args.push('-ss', start.toFixed(3));
  args.push('-i', o.input, '-t', durationSec.toFixed(3));
  args.push('-filter_complex', filterComplex);
  plan.forEach((_, i) => {
    args.push('-map', `[v${i}]`);
    if (audio) args.push('-map', '0:a:0');
  });
  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '28',
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    '-fps_mode',
    'cfr',
    '-force_key_frames',
    'expr:gte(t,n_forced*4)',
    '-sc_threshold',
    '0',
  );
  plan.forEach((r, i) => {
    args.push(`-maxrate:v:${i}`, `${r.maxrateK}k`, `-bufsize:v:${i}`, `${r.maxrateK * 2}k`);
  });
  if (audio) args.push('-c:a', 'aac', '-b:a', '96k', '-ac', String(channels), '-ar', '48000');
  args.push(
    '-f',
    'hls',
    '-hls_time',
    '4',
    '-hls_playlist_type',
    'vod',
    '-hls_segment_type',
    'fmp4',
    '-hls_flags',
    'independent_segments',
    '-hls_fmp4_init_filename',
    'init.mp4',
    '-hls_segment_filename',
    path.join(o.outDir, '%v', 'seg_%03d.m4s'),
    '-var_stream_map',
    plan
      .map((r, i) => (audio ? `v:${i},a:${i},name:${r.name}` : `v:${i},name:${r.name}`))
      .join(' '),
    '-progress',
    'pipe:1',
    '-stats_period',
    '2',
    path.join(o.outDir, '%v', 'index.m3u8'),
  );

  await run('nice', args, {
    timeoutMs: Math.max(10 * 60_000, durationSec * 20_000),
    onStdout: (chunk) => {
      const m = /out_time_us=(\d+)/.exec(chunk) ?? /out_time_ms=(\d+)/.exec(chunk);
      if (m && o.onProgress) o.onProgress(Math.min(0.99, Number(m[1]) / 1e6 / durationSec));
    },
  });

  // Write our own master playlist with measured bandwidth (ffmpeg's is wrong for CRF output).
  const renditions: Rendition[] = [];
  for (const r of plan) {
    renditions.push({
      name: r.name,
      width: r.width,
      height: r.height,
      bandwidth: await measureBandwidth(path.join(o.outDir, r.name)),
    });
  }
  const codecs = audio ? 'avc1.640028,mp4a.40.2' : 'avc1.640028';
  const master = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    ...renditions.flatMap((r) => [
      `#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},RESOLUTION=${r.width}x${r.height},FRAME-RATE=${fps},CODECS="${codecs}"`,
      `${r.name}/index.m3u8`,
    ]),
    '',
  ].join('\n');
  await writeFile(path.join(o.outDir, 'master.m3u8.tmp'), master);
  await rename(path.join(o.outDir, 'master.m3u8.tmp'), path.join(o.outDir, 'master.m3u8'));

  return { renditions, durationSec, sizeBytes: await dirSize(o.outDir) };
}

export async function makeImages(
  input: string,
  dir: string,
  probe: ProbeResult,
  startSec: number,
  nice: number,
) {
  const at = Math.min(startSec + 1, startSec + probe.durationSec / 2);
  const frame = async (file: string, width: number) => {
    await run(
      'nice',
      [
        '-n',
        String(nice),
        'ffmpeg',
        '-hide_banner',
        '-nostdin',
        '-y',
        '-loglevel',
        'error',
        '-ss',
        at.toFixed(3),
        '-i',
        input,
        '-frames:v',
        '1',
        '-vf',
        `scale='min(${width},iw)':-2`,
        '-q:v',
        '4',
        path.join(dir, file),
      ],
      { timeoutMs: 60_000 },
    );
  };
  await frame('thumb.jpg', 480);
  await frame('poster.jpg', 1280);
}

export { dirSize };
