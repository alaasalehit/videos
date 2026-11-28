#!/usr/bin/env node
// Upload a video file through the chunked API and wait until it is processed.
// Usage: node scripts/upload-test.mjs <file> [title]
// Reads OWNER_EMAIL / OWNER_PASSWORD from .env. BASE defaults to http://127.0.0.1:8085.
import { readFile, stat } from 'node:fs/promises';
import { open } from 'node:fs/promises';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8085';
const [file, title = 'Upload test'] = process.argv.slice(2);
if (!file) {
  console.error('usage: upload-test.mjs <file> [title]');
  process.exit(2);
}
const env = Object.fromEntries(
  (await readFile(new URL('../.env', import.meta.url), 'utf8'))
    .split('\n')
    .filter((l) => l.includes('=') && !l.startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);

let cookie = '';
let csrf = '';
async function call(path, init = {}) {
  const headers = {
    origin: BASE,
    cookie,
    ...(csrf ? { 'x-csrf-token': csrf } : {}),
    ...init.headers,
  };
  const res = await fetch(BASE + path, { ...init, headers });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}
const json = (o) => ({ body: JSON.stringify(o), headers: { 'content-type': 'application/json' } });

const login = await call('/api/auth/login', {
  method: 'POST',
  ...json({ email: env.OWNER_EMAIL, password: env.OWNER_PASSWORD }),
});
if (login.status !== 200) throw new Error(`login failed: ${login.status}`);
csrf = login.body.csrfToken;

const size = (await stat(file)).size;
const mime = file.endsWith('.mp4') ? 'video/mp4' : 'video/webm';
const created = await call('/api/uploads', { method: 'POST', ...json({ title, size, mime }) });
if (created.status !== 201) throw new Error(`create failed: ${JSON.stringify(created.body)}`);
const { uploadId, videoId, chunkSize } = created.body;
console.log('upload', uploadId, 'video', videoId, 'size', size);

const fh = await open(file);
let offset = 0;
// simulate an interrupted upload: send the first chunk twice to test the 409/resume path
let resumedOnce = false;
while (offset < size) {
  const buf = Buffer.alloc(Math.min(chunkSize, size - offset));
  await fh.read(buf, 0, buf.length, offset);
  const r = await call(`/api/uploads/${uploadId}?offset=${resumedOnce ? offset : 0}`, {
    method: 'PUT',
    body: buf,
    headers: { 'content-type': 'application/offset+octet-stream' },
  });
  if (r.status === 409) {
    console.log('resume: server is at offset', r.body.offset);
    offset = r.body.offset;
    resumedOnce = true;
    continue;
  }
  if (r.status !== 200) throw new Error(`chunk failed: ${r.status} ${JSON.stringify(r.body)}`);
  offset = r.body.offset;
  resumedOnce = true;
  process.stdout.write(`\r${Math.round((offset / size) * 100)}%`);
}
await fh.close();
console.log();

const done = await call(`/api/uploads/${uploadId}/complete`, { method: 'POST' });
console.log('complete ->', done.status, JSON.stringify(done.body));
if (done.status !== 200) process.exit(1);

const t0 = Date.now();
for (;;) {
  const v = await call(`/api/videos/${videoId}`);
  if (v.body.status === 'ready' || v.body.status === 'failed') {
    console.log(
      `${v.body.status} after ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      JSON.stringify(v.body, null, 2),
    );
    process.exit(v.body.status === 'ready' ? 0 : 1);
  }
  process.stdout.write(`\rprocessing ${v.body.progress ?? 0}%   `);
  await new Promise((r) => setTimeout(r, 1000));
}
