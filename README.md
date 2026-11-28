# Video Interview Recorder

A self-hosted app for recording short video-interview answers in the browser, storing them as compact
adaptive-bitrate HLS, and sharing them with recruiters through view-only links.

- **Record** in the browser: camera and mic pickers, 480p/720p/1080p, 24/30 fps, quality presets,
  3-second countdown, max-length timer, pause/resume, preview with **Re-record** or **Save**, and trim.
- **Effects** that run fully on the client: background blur or a custom image (MediaPipe selfie
  segmentation, self-hosted, GPU with CPU fallback), brightness/contrast/saturation/warmth, mirror.
- **Audio**: browser noise suppression, echo cancellation and auto gain, plus a Web Audio gain and
  compressor with a live level meter.
- **Teleprompter** overlay that only you see; it is never recorded.
- **Upload**: chunked (5 MB) and resumable, with a progress bar.
- **Processing**: an ffmpeg worker turns the upload into H.264/AAC HLS (fMP4) at 720p + 480p (never
  upscaling), makes a thumbnail and poster, then **deletes the original**.
- **Library**: status and progress, visibility (private / unlisted / public), link expiry, password,
  watermark, view count, copy link, delete.
- **Watch page** `/v/:slug`: hls.js player (native HLS on Safari) with HMAC-signed, short-lived media
  URLs and no download button.

> **Honest note on "view only":** the watch page discourages downloading (no download button, signed
> URLs that expire after 10 minutes, `no-store` caching, right-click disabled, optional visible
> watermark). **No web player can prevent screen recording.** Anyone who can watch a video can capture
> it. The watermark makes a leaked copy traceable.

## Architecture

```
Browser (React)                         Docker Compose on the VM
camera/mic → MediaPipe → canvas  ──┐    Cloudflare Tunnel → 127.0.0.1:8085
Web Audio → MediaRecorder (WebM)   │      web    Caddy: SPA, security headers/CSP, proxies /api + /media
chunked upload ────────────────────┴──►   api    Fastify: auth, uploads, library, signed media
hls.js ◄── signed playlists/segments ◄──  worker BullMQ + ffmpeg: WebM → HLS 720p/480p + thumbnail
                                          postgres (metadata)   redis (job queue)
                                          ./data/videos  (HLS output only)
```

| Path | What |
|---|---|
| `apps/web` | React + Vite + Tailwind SPA (`/login`, `/record`, `/videos`, `/v/:slug`, `/`) |
| `apps/api` | Fastify API, Drizzle schema and migrations (`apps/api/drizzle`) |
| `apps/worker` | Transcoding worker |
| `packages/shared` | zod schemas, access rules, media-token signing, ffprobe helper |
| `docker/` | Dockerfile (one Node+ffmpeg image for api and worker, Caddy image for web), Caddyfile |
| `e2e/` | Playwright smoke tests |
| `scripts/` | `gen-env.sh`, `backup.sh`, smoke scripts |

## Setup

Requirements: Docker with Compose. All images are multi-arch and run on the Oracle ARM64 VM.

```bash
./scripts/gen-env.sh            # creates .env with random secrets (won't overwrite an existing one)
nano .env                       # set OWNER_EMAIL and note OWNER_PASSWORD
docker compose up -d --build
curl http://127.0.0.1:8085/api/health   # {"status":"ok",...}
```

The owner account is created on first start from `OWNER_EMAIL` / `OWNER_PASSWORD`.

### Cloudflare Tunnel

The app listens **only on `127.0.0.1:8085`**; there are no open ports. The tunnel on this server is
managed remotely (token mode), so add the hostname in the Cloudflare dashboard:

**Zero Trust → Networks → Tunnels → (your tunnel) → Public Hostname → Add**
- Subdomain `video`, domain `alaasaleh.net`
- Service `HTTP`, URL `localhost:8085`

Cloudflare then creates the DNS record. `APP_ORIGIN` in `.env` must match the public URL exactly
(`https://video.alaasaleh.net`), because state-changing requests from any other origin are rejected.
Rate limits use the `CF-Connecting-IP` header (`TRUST_CLOUDFLARE=true`).

Recommended in Cloudflare: leave caching on its defaults. Media responses send `Cache-Control: private,
no-store`, so Cloudflare won't cache them.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `APP_ORIGIN` | – | Public URL, used for origin checks and secure cookies |
| `EXTRA_ORIGINS` | empty | Extra allowed origins, comma-separated (e.g. `http://127.0.0.1:8085` for local tests) |
| `OWNER_EMAIL`, `OWNER_PASSWORD` | – | Owner account, seeded on first start |
| `OWNER_RESET_PASSWORD` | `false` | Set `true` once to apply a new `OWNER_PASSWORD` |
| `SESSION_SECRET`, `MEDIA_SECRET` | – | ≥32 chars each (`openssl rand -base64 48`) |
| `POSTGRES_PASSWORD` | – | Database password |
| `MAX_UPLOAD_MB` | 500 | Upload size limit |
| `MAX_DURATION_SECONDS` | 600 | Longest accepted video (checked with ffprobe) |
| `MEDIA_TOKEN_TTL_SECONDS` | 600 | Lifetime of signed media URLs (the player refreshes them automatically) |
| `SESSION_TTL_DAYS` | 14 | Owner login lifetime |
| `KEEP_ORIGINALS` | `false` | Keep uploaded originals after transcoding |
| `FFMPEG_NICE` | 10 | `nice` level for ffmpeg |
| `SHOWCASE_ENABLED` | `false` | List public videos on `/` |
| `TRUST_CLOUDFLARE` | `true` | Use `CF-Connecting-IP` for rate limiting |
| `LOG_LEVEL` | `info` | pino log level |

## Changing the owner password

```bash
# in .env: OWNER_PASSWORD=<new password>  and  OWNER_RESET_PASSWORD=true
docker compose up -d api
# then set OWNER_RESET_PASSWORD=false again (otherwise it is re-applied on every restart)
```

Resetting also signs out all existing sessions. Changing `OWNER_EMAIL` together with a reset updates
the login email.

## Storage estimates

Output is H.264 CRF 28 (`veryfast`) + AAC 96 kb/s, with a bitrate cap of 2.5 Mb/s at 720p and
1.2 Mb/s at 480p. Both renditions are stored. Originals are deleted after processing.

| Answer length | Typical size on disk (talking head, 720p + 480p) |
|---|---|
| 1 minute | ~5–12 MB |
| 2 minutes | ~10–25 MB |
| 5 minutes | ~25–60 MB |

Busy or noisy scenes use more; a blurred background usually uses less. The library header shows the
total. Transcoding runs one job at a time at about real-time speed or faster on the 2-core Ampere VM
(a 20 s 720p clip takes about 13 s).

## Backups

```bash
./scripts/backup.sh                       # → ./backups/vr-YYYYMMDD-HHMMSS/{db.dump,videos.tar}
BACKUP_DIR=/mnt/backup KEEP=14 ./scripts/backup.sh
```

Keeps the newest 7 by default. Daily cron:

```
30 3 * * * cd /home/ubuntu/projects/videos && ./scripts/backup.sh >> backups/backup.log 2>&1
```

Restore:

```bash
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < backups/<dir>/db.dump
sudo tar -C data -xf backups/<dir>/videos.tar
```

Copy backups off the server too (they live on the same disk otherwise).

## Development and tests

```bash
npx pnpm@10.34.9 install
npx pnpm@10.34.9 -r test        # unit tests: token signing, access rules, renditions, config
npx pnpm@10.34.9 lint
npx pnpm@10.34.9 -r typecheck
npx pnpm@10.34.9 e2e            # Playwright against the running stack (needs EXTRA_ORIGINS=http://127.0.0.1:8085)
node scripts/smoke-media.mjs    # access rules + signed URL checks against the running stack
```

The e2e suite generates a test clip with ffmpeg `testsrc2`, uploads it, waits until it is ready, opens
the watch page as an anonymous viewer and follows the signed URLs down to a segment. It also records
3 seconds from Chromium's fake camera with background blur on. Playwright's Chromium has no H.264
decoder, so the tests check that playlists and segments are delivered, not that frames decode; check
real playback in Chrome, Safari or Firefox.

For UI work: `npx pnpm@10.34.9 --filter @vr/web dev` (proxies `/api` and `/media` to the running stack;
run `copy-mediapipe` once first).

## Security summary

- Owner password: argon2id. Session: random 256-bit token, stored hashed, in an httpOnly,
  `Secure`, `SameSite=Lax` cookie.
- CSRF: per-session token in the `X-CSRF-Token` header on every mutation, plus an `Origin` check.
- Rate limits: 5 logins/min and 10 password attempts/min per client IP.
- Media: HMAC-SHA256 tokens bound to video, viewer session and expiry; playlists are rewritten so
  every segment URL carries the token. Private videos return 404 to anyone but the owner.
- Strict CSP (`script-src 'self' 'wasm-unsafe-eval'`); MediaPipe wasm and model are self-hosted under
  `/mediapipe`, with no CDN. HSTS, `nosniff`, `frame-ancestors 'none'`, and a Permissions-Policy that
  limits camera and mic to this origin.
- Watch pages send `X-Robots-Tag: noindex` and a robots meta tag.
- Housekeeping: abandoned uploads (>24 h), orphan files, expired sessions and old view records are
  cleaned up hourly.
