// Docker healthcheck: the worker writes a heartbeat file every 15 s.
import { statSync } from 'node:fs';

try {
  const age = Date.now() - statSync('/tmp/worker-heartbeat').mtimeMs;
  process.exit(age < 60_000 ? 0 : 1);
} catch {
  process.exit(1);
}
