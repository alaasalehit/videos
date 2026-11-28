#!/usr/bin/env node
// Checks access rules and signed media URLs against the running stack, using the newest ready video.
import { readFile } from 'node:fs/promises';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8085';
const env = Object.fromEntries(
  (await readFile(new URL('../.env', import.meta.url), 'utf8'))
    .split('\n')
    .filter((l) => l.includes('=') && !l.startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`);
  if (!ok) failures++;
};

// owner session
let r = await fetch(BASE + '/api/auth/login', {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: BASE },
  body: JSON.stringify({ email: env.OWNER_EMAIL, password: env.OWNER_PASSWORD }),
});
const owner = {
  cookie: r.headers.get('set-cookie').split(';')[0],
  'x-csrf-token': (await r.json()).csrfToken,
  origin: BASE,
};
const patch = (id, body) =>
  fetch(`${BASE}/api/videos/${id}`, {
    method: 'PATCH',
    headers: { ...owner, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const list = await (await fetch(BASE + '/api/videos', { headers: owner })).json();
const v = list.items.find((i) => i.status === 'ready');
if (!v) throw new Error('no ready video; run upload-test.mjs first');

const anon = (path, init) => fetch(BASE + path, init);

await patch(v.id, { visibility: 'private', password: null, expiresAt: null });
check('private video hidden from viewers', (await anon(`/api/watch/${v.slug}`)).status === 404);
check(
  'owner can watch private video',
  (await fetch(`${BASE}/api/watch/${v.slug}`, { headers: owner })).status === 200,
);

await patch(v.id, { visibility: 'unlisted' });
r = await anon(`/api/watch/${v.slug}`);
const w = await r.json();
check('unlisted video visible with link', r.status === 200);
const viewerCookie = r.headers.get('set-cookie')?.split(';')[0];
check('viewer cookie set', !!viewerCookie?.startsWith('vr_viewer='));

r = await anon(w.playlistUrl);
const master = await r.text();
check('master playlist served', r.status === 200 && master.includes('#EXT-X-STREAM-INF'));
check('no-store on media', r.headers.get('cache-control') === 'private, no-store');
const variantLine = master.split('\n').find((l) => l && !l.startsWith('#'));
check('variant URIs carry the token', /\?t=/.test(variantLine));
r = await anon(`/media/${v.id}/${variantLine}`);
const variant = await r.text();
check('variant playlist served', r.status === 200);
check('EXT-X-MAP signed', /#EXT-X-MAP:URI="init[^"]*\?t=/.test(variant));
const segLine = variant.split('\n').find((l) => l && !l.startsWith('#'));
const dir = variantLine.split('/')[0];
r = await anon(`/media/${v.id}/${dir}/${segLine}`);
const seg = await r.arrayBuffer();
check('segment served', r.status === 200 && seg.byteLength > 1000, `${seg.byteLength} bytes`);
check('segment inline disposition', r.headers.get('content-disposition') === 'inline');

const t = new URL(BASE + w.playlistUrl).searchParams.get('t');
check('no token -> 403', (await anon(`/media/${v.id}/master.m3u8`)).status === 403);
const tampered = t.slice(0, -2) + (t.endsWith('AA') ? 'BB' : 'AA');
check(
  'tampered token -> 403',
  (await anon(`/media/${v.id}/master.m3u8?t=${tampered}`)).status === 403,
);
check(
  'token for another video -> 403',
  (await anon(`/media/00000000-0000-4000-8000-000000000000/master.m3u8?t=${t}`)).status === 403,
);
check(
  'path traversal rejected',
  (await anon(`/media/${v.id}/720p/..%2F..%2Fposter.jpg?t=${t}`)).status >= 400,
);

const before = (await (await fetch(`${BASE}/api/videos/${v.id}`, { headers: owner })).json())
  .viewCount;
await anon(`/api/watch/${v.slug}`, { headers: { cookie: viewerCookie } });
const after = (await (await fetch(`${BASE}/api/videos/${v.id}`, { headers: owner })).json())
  .viewCount;
check('repeat view within 30 min not counted', after === before, `views=${after}`);

await patch(v.id, { password: 'hunter2-secret' });
r = await anon(`/api/watch/${v.slug}`);
check('password required', r.status === 401);
r = await anon(`/api/watch/${v.slug}/unlock`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: BASE },
  body: JSON.stringify({ password: 'wrong' }),
});
check('wrong password rejected', r.status === 401);
r = await anon(`/api/watch/${v.slug}/unlock`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: BASE },
  body: JSON.stringify({ password: 'hunter2-secret' }),
});
const unlock = r.headers.get('set-cookie')?.split(';')[0];
check('right password unlocks', r.status === 200 && !!unlock);
check(
  'unlocked viewer can watch',
  (await anon(`/api/watch/${v.slug}`, { headers: { cookie: unlock } })).status === 200,
);

await patch(v.id, { password: null, expiresAt: new Date(Date.now() - 60_000).toISOString() });
check('expired link -> 410', (await anon(`/api/watch/${v.slug}`)).status === 410);
await patch(v.id, { expiresAt: null, visibility: 'unlisted' });

console.log(failures ? `\n${failures} check(s) failed` : '\nall media checks passed');
process.exit(failures ? 1 : 0);
