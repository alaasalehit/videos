import { writeFile } from 'node:fs/promises';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { pino } from 'pino';

const log = pino({ level: process.env.LOG_LEVEL ?? 'info' });
const HEARTBEAT = '/tmp/worker-heartbeat';

async function main() {
  const connection = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379', {
    maxRetriesPerRequest: null,
  });
  const worker = new Worker(
    'transcode',
    async (job) => {
      log.info({ jobId: job.id }, 'job received (transcoder not implemented yet)');
    },
    { connection, concurrency: 1 },
  );
  const beat = () => writeFile(HEARTBEAT, String(Date.now())).catch(() => {});
  await beat();
  setInterval(beat, 15_000).unref();
  log.info('worker started');

  const shutdown = async () => {
    await worker.close();
    connection.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  log.error(err);
  process.exit(1);
});
