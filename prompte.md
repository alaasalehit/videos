# Video Interview Recorder: Plan + Claude Code Prompt

## Part 1: The plan

### What we're building
A self-hosted web app at **https://video.alaasaleh.net** for recording short video-interview answers. It lets you:
- Record in the browser with live effects (background blur or replace, noise suppression, framing, colour adjustments)
- Choose the resolution, frame rate and quality
- Store videos in a compact format and stream them adaptively
- List and manage your videos (private / unlisted / public)
- Share a "view only" link with recruiters

### Architecture
```
Browser (React)                      Oracle Free server (Docker Compose)
───────────────                      ───────────────────────────────────
Camera/mic → MediaPipe segmentation  Cloudflare Tunnel → 127.0.0.1:8085
  → canvas compositing (bg, colours)        │
  → Web Audio (noise suppression, gain)   Caddy/Nginx (static + /api + /media)
  → MediaRecorder (WebM VP9/Opus)           │
  → chunked resumable upload ──────────►  API (Node.js + Fastify, TypeScript)
                                            │  ├─ PostgreSQL (metadata)
Viewer page ◄── HLS (hls.js) ◄──────────    │  └─ Redis + BullMQ (job queue)
  signed, expiring segment URLs             │
                                          Worker (ffmpeg): WebM → HLS (H.264/AAC)
                                            + thumbnail + poster
                                          Volume: /data/videos (HLS only, original deleted)
```

### Key decisions
| Topic | Decision | Why |
|---|---|---|
| Recording | MediaRecorder in WebM (VP9/Opus), falling back to MP4 (H.264) on Safari | Native, no plugins |
| Background effects | `@mediapipe/tasks-vision` ImageSegmenter on the client, composited on a canvas | Same approach as Meet and Teams, and it runs fully in the browser |
| Audio | getUserMedia `noiseSuppression`/`echoCancellation` plus a Web Audio gain/compressor | Clean voice with no server cost |
| Storage format | HLS (fMP4) with H.264 `-crf 28 -preset veryfast` plus AAC 96k, at one or two renditions (e.g. 720p and 480p) | Small files that play in every browser. The ARM Ampere CPU encodes `veryfast` quickly. AV1 would be smaller but far too slow on 4 cores |
| Space saving | Delete the original upload after a successful transcode; cap uploads at 1080p; keep answers short | A 2-minute answer at 720p comes to roughly 10–20 MB |
| "View only" | Signed, short-lived HLS URLs (HMAC token plus expiry), no download button, `controlsList="nodownload"`, right-click disabled, optional visible watermark (e.g. "Shared with <company>") | Note: **no web player can fully prevent copying.** Anyone can screen-record. These steps stop casual downloading and make leaks traceable |
| Sharing | Each video has a random unguessable slug, a visibility setting (private, unlisted or public), optional expiry and password, and a view counter | Recruiter-friendly links |
| Auth | One owner account (you): email and password with argon2, session cookie. Viewers need no account | Simple and secure |
| Hosting | Docker Compose on the Oracle Free ARM VM. The web container binds **127.0.0.1:8085**, and the existing Cloudflare Tunnel publishes it | No open ports, free TLS |

### Features (MVP first, then extras)
**MVP**
1. Login (single owner)
2. Recorder page: camera/mic pickers, resolution (480p/720p/1080p), frame rate (24/30), quality preset, countdown, max-duration timer, re-record, preview before upload
3. Effects: none / blur / image background (upload your own); brightness, contrast, saturation and warmth sliders; mirror toggle
4. Upload: chunked and resumable, with a progress bar
5. Processing queue: transcode to HLS, plus thumbnail and duration
6. My videos: grid with thumbnail, title, duration, status, visibility, created date, views; rename, delete, copy link
7. Public watch page `/v/:slug`: clean player, title, optional note; no download

**Nice to have (later)**
- A teleprompter overlay for your notes while recording (very useful for interviews)
- Trimming start and end before saving (sent to ffmpeg as cut points)
- Link expiry and password
- A per-recipient link with a watermark (e.g. "For Tomorrow University")
- Basic analytics: views and watch time

### Rough timeline
- Day 1: scaffold, Docker, auth, DB, upload, ffmpeg worker, HLS playback
- Day 2: recorder UI, effects (MediaPipe), audio processing
- Day 3: video library, sharing and visibility, signed URLs, watch page, hardening, backups

---

## Part 2: The prompt for Claude Code

Paste everything below this line into Claude Code on your server, starting it from an empty folder such as `~/apps/video-recorder`.

---

You are building a production-ready, self-hosted **video-interview recorder** web app on this server. Work step by step, commit after each milestone, and run and verify everything yourself.

### Environment
- Server: Oracle Cloud Free Tier, **ARM64 (Ampere)**, Ubuntu, with Docker and Docker Compose installed. All images must support `linux/arm64`.
- Public access is through an **existing Cloudflare Tunnel**: `https://video.alaasaleh.net` → `http://127.0.0.1:8085`. Do NOT open firewall ports. Bind the app only to `127.0.0.1:8085`.
- Persistent data under `./data` (Postgres, Redis, videos).

### Tech stack
- **Monorepo** with pnpm workspaces: `apps/web` (React + Vite + TypeScript + Tailwind), `apps/api` (Node 22 + Fastify + TypeScript), `apps/worker` (Node + BullMQ + ffmpeg), `packages/shared` (types and zod schemas).
- **PostgreSQL 16** (Drizzle ORM with migrations) and **Redis 7** (BullMQ).
- **ffmpeg** in the worker image (Debian-based, arm64).
- **Caddy** (or Nginx) container on 127.0.0.1:8085. It serves the built web app, proxies `/api/*` to the API, and serves `/media/*` only through the API's signed-URL check (use auth_request / forward_auth, or have the API stream the files).
- Everything in `docker-compose.yml`, with healthchecks, `restart: unless-stopped`, and a `.env.example`.

### Features to implement

**1. Auth (single owner)**
- Seed the owner from env vars (`OWNER_EMAIL`, `OWNER_PASSWORD`), hashed with argon2.
- Login page; httpOnly, secure, SameSite=Lax session cookie; CSRF protection on mutations; rate-limited login.

**2. Recorder page (`/record`)**
- Device pickers for camera and microphone; live preview.
- Settings: resolution (640×480, 1280×720, 1920×1080), frame rate (24/30), quality (low/medium/high, mapped to MediaRecorder `videoBitsPerSecond`), mirror toggle.
- Video effects on the client, rendered to a `<canvas>` whose `captureStream()` is recorded:
  - Background: none / blur (adjustable strength) / custom image (upload, stored in IndexedDB), using `@mediapipe/tasks-vision` ImageSegmenter (selfie model, GPU delegate with CPU fallback). Smooth the mask edges.
  - Colour adjustments: brightness, contrast, saturation and warmth sliders (canvas filter or a small WebGL shader).
- Audio: request `noiseSuppression`, `echoCancellation`, `autoGainControl`; route through Web Audio with a gain slider and a DynamicsCompressor; show a live level meter.
- Recording: 3-second countdown, max-duration setting (default 3 minutes), pause/resume, stop, then a preview with **Re-record** or **Save**.
- Optional **teleprompter**: a scrolling text overlay visible only to me, never recorded (render it outside the recorded canvas).
- MediaRecorder: prefer `video/webm;codecs=vp9,opus`, then fall back to `vp8`, then `video/mp4` (Safari).

**3. Upload**
- Chunked, resumable upload (e.g. tus protocol via `@tus/server` + `tus-js-client`, or a custom 5 MB-chunk API) with a progress bar.
- Server-side validation: owner only, max size (env, default 500 MB), max duration checked with ffprobe.
- After upload, create a `video` row with status `processing` and enqueue a BullMQ job.

**4. Worker (transcoding for compact, streamable storage)**
- Use ffprobe to get duration, size and rotation.
- Transcode to **HLS with fMP4 segments**:
  - 720p: H.264 `-preset veryfast -crf 28 -profile:v high -pix_fmt yuv420p`, AAC 96 kb/s mono/stereo, 4-second segments, `-movflags +faststart` where relevant.
  - Also 480p if the source is ≥720p. Write a master playlist.
  - Never upscale; keep the aspect ratio.
- Generate `thumb.jpg` (at 1 second) and a small animated preview is optional.
- **Delete the original upload** after success (configurable via `KEEP_ORIGINALS=false`).
- Update the DB to `ready` with duration, size on disk and renditions; set `failed` with the error message otherwise. Retry twice.
- Limit concurrency to 1 so the small VM isn't overloaded; use `nice` for ffmpeg.

**5. Library (`/videos`)**
- Grid of my videos: thumbnail, title, duration, status badge, visibility, created date, view count.
- Actions: rename, edit description, change visibility (`private` | `unlisted` | `public`), set an optional link expiry date and optional password, copy share link, delete (removes files too).

**6. Public watch page (`/v/:slug`)**
- `slug` = 10+ character random, URL-safe ID (unguessable).
- Access rules: `private` → owner only; `unlisted` → anyone with the link; `public` → anyone (and listed on an optional `/` showcase page, off by default). Respect expiry and password (password form, then a short-lived cookie).
- Player: **hls.js** (native HLS on Safari), clean UI, title and description; no download button (`controlsList="nodownload noplaybackrate"`, `disablePictureInPicture`, `oncontextmenu` prevented).
- **Signed media URLs**: the API issues HMAC-signed tokens (video ID + expiry ~10 minutes + viewer session) appended to playlist and segment URLs. The media endpoint verifies the token before serving files. Playlists are rewritten on the fly so segment URLs carry the tokens. Send `Cache-Control: private, no-store` and `Content-Disposition: inline`.
- Optional visible watermark overlay text per share link (e.g. "Shared with Tomorrow University").
- Count a view once per viewer session per 30 minutes.
- Add `<meta name="robots" content="noindex">` for unlisted videos.
- Be honest in the UI and README: this discourages downloading but cannot prevent screen recording.

**7. Security & ops**
- Helmet-style security headers, strict CSP (allow the MediaPipe wasm/model; self-host the model files under `/public/mediapipe` instead of using a CDN), CORS locked to the app origin.
- Trust the Cloudflare proxy headers (`CF-Connecting-IP`) for rate limiting.
- Input validation with zod everywhere.
- Structured logs (pino).
- `scripts/backup.sh`: pg_dump + tar of `data/videos`, keeping the last 7.
- README: setup, env vars, the Cloudflare tunnel note, how to change the owner password, storage estimates.

### Quality bar
- TypeScript strict mode, ESLint + Prettier.
- Unit tests for token signing/verification and access rules; one end-to-end smoke test (Playwright) that logs in, uploads a sample clip (generate it with ffmpeg testsrc), waits for `ready`, and opens the watch page.
- After each milestone: `docker compose up -d --build`, check the healthchecks, then `curl http://127.0.0.1:8085/api/health`.

### Milestones (commit after each)
1. Monorepo scaffold, Docker Compose (arm64), DB schema + migrations, health endpoints
2. Auth + owner seeding
3. Resumable upload + worker transcoding to HLS + thumbnail
4. Signed-URL media serving + watch page with hls.js
5. Recorder page with settings, effects (MediaPipe), audio processing, teleprompter
6. Library management (rename, visibility, expiry, password, delete, copy link)
7. Hardening, tests, backup script, README

Start by showing me the planned folder structure and the DB schema, then proceed with milestone 1 without waiting for confirmation unless something is ambiguous.