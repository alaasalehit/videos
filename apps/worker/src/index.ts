import { rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { UnrecoverableError, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import postgres from 'postgres';
import { z } from 'zod';
import { probe } from '@vr/shared/probe';
import { dirSize, makeImages, transcodeToHls } from './transcode.js';

const env = z
  .object({
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().default('redis://redis:6379'),
    DATA_DIR: z.string().default('/data/videos'),
    KEEP_ORIGINALS: z.enum(['true', 'false']).default('false'),
    FFMPEG_NICE: z.coerce.number().int().min(0).max(19).default(10),
    LOG_LEVEL: z.string().default('info'),
  })
  .parse(process.env);

const log = pino({ level: env.LOG_LEVEL });
const HEARTBEAT = '/tmp/worker-heartbeat';
const sql = postgres(env.DATABASE_URL, { max: 3, onnotice: () => {} });

interface TranscodeJob {
  videoId: string;
  uploadId: string;
}

const uploadFile = (id: string) => path.join(env.DATA_DIR, '_uploads', `${id}.bin`);
const videoDir = (id: string) => path.join(env.DATA_DIR, 'v', id);

async function processJob(job: Job<TranscodeJob>) {
  const { videoId, uploadId } = job.data;
  const [video] = await sql<
    { id: string; trim_start_ms: number | null; trim_end_ms: number | null }[]
  >`
    select id, trim_start_ms, trim_end_ms from videos where id = ${videoId}`;
  if (!video) throw new UnrecoverableError('video row no longer exists');
  const input = uploadFile(uploadId);
  try {
    await stat(input);
  } catch {
    throw new UnrecoverableError('original upload is missing');
  }

  const t0 = Date.now();
  const info = await probe(input);
  log.info({ videoId, info }, 'probed');
  const dir = videoDir(videoId);
  const startSec = (video.trim_start_ms ?? 0) / 1000;
  const result = await transcodeToHls({
    input,
    outDir: path.join(dir, 'hls'),
    probe: info,
    trimStartSec: startSec,
    trimEndSec: video.trim_end_ms != null ? video.trim_end_ms / 1000 : null,
    nice: env.FFMPEG_NICE,
    onProgress: (f) => void job.updateProgress(Math.round(f * 100)).catch(() => {}),
  });
  await makeImages(input, dir, info, startSec, env.FFMPEG_NICE);
  const sizeBytes = await dirSize(dir);
  const top = result.renditions[0]!;

  const updated = await sql`
    update videos set
      status = 'ready', error = null,
      duration_ms = ${Math.round(result.durationSec * 1000)},
      width = ${top.width}, height = ${top.height},
      size_bytes = ${sizeBytes},
      renditions = ${sql.json(result.renditions as unknown as postgres.JSONValue)},
      updated_at = now()
    where id = ${videoId}`;
  if (updated.count === 0) {
    // The video was deleted while we were transcoding: clean up after ourselves.
    await rm(dir, { recursive: true, force: true });
    await rm(input, { force: true });
    log.info({ videoId }, 'video deleted during transcode; output discarded');
    return;
  }
  await job.updateProgress(100);

  if (env.KEEP_ORIGINALS !== 'true') await rm(input, { force: true });
  log.info(
    {
      videoId,
      seconds: (Date.now() - t0) / 1000,
      sizeBytes,
      renditions: result.renditions.map((r) => r.name),
    },
    'transcode complete',
  );
}

async function main() {
  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const worker = new Worker<TranscodeJob>('transcode', processJob, {
    connection,
    concurrency: 1, // the VM is small: one ffmpeg at a time
    lockDuration: 120_000,
  });

  worker.on('failed', async (job, err) => {
    if (!job) return;
    const final = job.attemptsMade >= (job.opts.attempts ?? 1) || err instanceof UnrecoverableError;
    log.error(
      { videoId: job.data.videoId, attempt: job.attemptsMade, final, err: err.message },
      'transcode failed',
    );
    if (final) {
      await sql`
        update videos set status = 'failed', error = ${err.message.slice(0, 1000)}, updated_at = now()
        where id = ${job.data.videoId}`.catch((e) => log.error(e));
      await rm(path.join(videoDir(job.data.videoId), 'hls'), { recursive: true, force: true });
    }
  });
  worker.on('error', (err) => log.error(err, 'worker error'));

  const beat = () => writeFile(HEARTBEAT, String(Date.now())).catch(() => {});
  await beat();
  setInterval(beat, 15_000).unref();
  log.info('worker started');

  const shutdown = async () => {
    log.info('shutting down');
    await worker.close();
    connection.disconnect();
    await sql.end({ timeout: 5 });
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  log.error(err);
  process.exit(1);
});
