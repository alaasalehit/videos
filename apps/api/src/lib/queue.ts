import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const TRANSCODE_QUEUE = 'transcode';

export interface TranscodeJob {
  videoId: string;
  uploadId: string;
}

export function createRedis(url: string) {
  return new Redis(url, { maxRetriesPerRequest: null });
}

export function createTranscodeQueue(connection: Redis) {
  return new Queue<TranscodeJob>(TRANSCODE_QUEUE, {
    connection,
    defaultJobOptions: {
      attempts: 3, // first try + 2 retries
      backoff: { type: 'exponential', delay: 10_000 },
      removeOnComplete: 100,
      removeOnFail: 500,
    },
  });
}
