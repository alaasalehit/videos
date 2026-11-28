import { mkdir } from 'node:fs/promises';
import { buildApp } from './app.js';
import { seedOwner } from './lib/auth.js';
import { startSweeper } from './lib/sweeper.js';
import { loadConfig } from './config.js';
import { createDb, runMigrations } from './db/index.js';
import { makePaths } from './lib/paths.js';
import { createRedis, createTranscodeQueue } from './lib/queue.js';

async function main() {
  const config = loadConfig();
  await runMigrations(config.DATABASE_URL);
  const { db, client } = createDb(config.DATABASE_URL);
  const redis = createRedis(config.REDIS_URL);
  const queue = createTranscodeQueue(redis);
  const paths = makePaths(config.DATA_DIR);
  await mkdir(paths.uploadsDir, { recursive: true });

  const app = await buildApp({ config, db, redis, queue, paths });
  await seedOwner(db, config, app.log);
  const stopSweeper = startSweeper(db, paths, app.log);

  const shutdown = async () => {
    app.log.info('shutting down');
    stopSweeper();
    await app.close();
    await queue.close();
    redis.disconnect();
    await client.end({ timeout: 5 });
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  await app.listen({ host: '0.0.0.0', port: config.PORT });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
