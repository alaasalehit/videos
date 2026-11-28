import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, formatBytes, getCsrfToken } from '../lib/api';
import { AudioChain } from '../recorder/audio';
import { clearBackground, loadBackground, saveBackground } from '../recorder/bgStore';
import {
  Compositor,
  DEFAULT_EFFECTS,
  type BackgroundMode,
  type Effects,
} from '../recorder/compositor';
import { loadSegmenter } from '../recorder/segmenter';
import {
  DEFAULT_SETTINGS,
  RESOLUTIONS,
  bitrateFor,
  loadJSON,
  pickMimeType,
  saveJSON,
  type Quality,
  type RecorderSettings,
  type Resolution,
} from '../recorder/settings';
import Teleprompter, { DEFAULT_PROMPTER, type PrompterSettings } from '../recorder/Teleprompter';
import { uploadVideo } from '../recorder/upload';

type Phase = 'setup' | 'countdown' | 'recording' | 'paused' | 'review' | 'uploading';
type Tab = 'setup' | 'effects' | 'audio' | 'prompter';

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export default function Record() {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<RecorderSettings>(() =>
    loadJSON('rec.settings', DEFAULT_SETTINGS),
  );
  const [effects, setEffects] = useState<Effects>(() => loadJSON('rec.effects', DEFAULT_EFFECTS));
  const [prompter, setPrompter] = useState<PrompterSettings>(() =>
    loadJSON('rec.prompter', DEFAULT_PROMPTER),
  );
  const [tab, setTab] = useState<Tab>('setup');
  const [phase, setPhase] = useState<Phase>('setup');
  const [devices, setDevices] = useState<{ cams: MediaDeviceInfo[]; mics: MediaDeviceInfo[] }>({
    cams: [],
    mics: [],
  });
  const [error, setError] = useState<string | null>(null);
  const [segState, setSegState] = useState<'off' | 'loading' | 'ready' | 'error'>('off');
  const [actual, setActual] = useState<{ w: number; h: number; fps: number } | null>(null);
  const [level, setLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [countdown, setCountdown] = useState(0);
  const [recording, setRecording] = useState<{ blob: Blob; url: string; seconds: number } | null>(
    null,
  );
  const [title, setTitle] = useState('');
  const [trim, setTrim] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const [progress, setProgress] = useState(0);
  const [hasBgImage, setHasBgImage] = useState(false);
  const [renderFps, setRenderFps] = useState(0);

  const sourceVideo = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const reviewRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const compositorRef = useRef<Compositor | null>(null);
  const audioRef = useRef<AudioChain | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const clockRef = useRef<{ startedAt: number; accumulated: number }>({
    startedAt: 0,
    accumulated: 0,
  });
  const abortRef = useRef<AbortController | null>(null);
  const genRef = useRef(0);

  useEffect(() => saveJSON('rec.settings', settings), [settings]);
  useEffect(() => saveJSON('rec.prompter', prompter), [prompter]);
  useEffect(() => {
    saveJSON('rec.effects', effects);
    if (compositorRef.current) compositorRef.current.effects = effects;
  }, [effects]);
  useEffect(() => audioRef.current?.setGain(settings.gain), [settings.gain]);

  const busy = phase === 'countdown' || phase === 'recording' || phase === 'paused';

  // ---------- camera + mic ----------
  const stopStream = useCallback(() => {
    compositorRef.current?.stop();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    audioRef.current?.close();
    audioRef.current = null;
  }, []);

  const startStream = useCallback(async () => {
    const gen = ++genRef.current;
    setError(null);
    stopStream();
    const res = RESOLUTIONS[settings.resolution];
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          ...(settings.cameraId ? { deviceId: { exact: settings.cameraId } } : {}),
          width: { ideal: res.width },
          height: { ideal: res.height },
          frameRate: { ideal: settings.fps, max: settings.fps },
        },
        audio: {
          ...(settings.micId ? { deviceId: { exact: settings.micId } } : {}),
          noiseSuppression: true,
          echoCancellation: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (err) {
      if (gen !== genRef.current) return;
      const name = err instanceof DOMException ? err.name : '';
      setError(
        name === 'NotAllowedError'
          ? 'Camera or microphone access was blocked. Allow it in the browser address bar and try again.'
          : name === 'OverconstrainedError'
            ? 'The selected device does not support these settings. Pick another resolution or device.'
            : `Could not open camera/microphone: ${String(err)}`,
      );
      return;
    }
    if (gen !== genRef.current) {
      // a newer call superseded this one (e.g. settings changed while waiting for permission)
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    streamRef.current = stream;
    const vt = stream.getVideoTracks()[0]!;
    const s = vt.getSettings();
    const w = s.width ?? res.width;
    const h = s.height ?? res.height;
    setActual({ w, h, fps: Math.round(s.frameRate ?? settings.fps) });

    const all = await navigator.mediaDevices.enumerateDevices();
    setDevices({
      cams: all.filter((d) => d.kind === 'videoinput'),
      mics: all.filter((d) => d.kind === 'audioinput'),
    });

    const video = sourceVideo.current ?? document.createElement('video');
    sourceVideo.current = video;
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play().catch(() => {});

    let comp = compositorRef.current;
    if (!comp) {
      comp = new Compositor(video, w, h);
      compositorRef.current = comp;
      comp.output.className = 'block h-full w-full object-contain';
      stageRef.current?.prepend(comp.output);
    } else {
      comp.resize(w, h);
    }
    comp.effects = effects;
    comp.start();

    const audio = new AudioChain(stream);
    audio.setGain(settings.gain);
    audioRef.current = audio;
    // effects is read once at start; later changes flow through the effect above
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.cameraId, settings.micId, settings.resolution, settings.fps, stopStream]);

  // (re)open devices on mount and whenever device settings change (disabled while recording)
  useEffect(() => {
    void startStream();
  }, [startStream]);

  useEffect(() => () => stopStream(), [stopStream]);

  // the compositor canvas lives outside React; re-attach it when the stage remounts
  useEffect(() => {
    const c = compositorRef.current?.output;
    if (c && stageRef.current && c.parentElement !== stageRef.current) stageRef.current.prepend(c);
  });

  // ---------- segmentation ----------
  useEffect(() => {
    if (effects.background === 'none' || segState === 'ready' || segState === 'loading') return;
    setSegState('loading');
    loadSegmenter()
      .then((seg) => {
        if (compositorRef.current) compositorRef.current.segmenter = seg;
        setSegState('ready');
      })
      .catch((err) => {
        console.error(err);
        setSegState('error');
      });
  }, [effects.background, segState]);

  useEffect(() => {
    if (segState !== 'ready' || !compositorRef.current) return;
    void loadSegmenter().then((seg) => {
      if (compositorRef.current) compositorRef.current.segmenter = seg;
    });
  }, [segState, actual]);

  // ---------- background image ----------
  const applyBgBlob = useCallback(async (blob: Blob | null) => {
    const comp = compositorRef.current;
    if (!blob) {
      if (comp) comp.backgroundImage = null;
      setHasBgImage(false);
      return;
    }
    const bmp = await createImageBitmap(blob);
    if (comp) comp.backgroundImage = bmp;
    setHasBgImage(true);
  }, []);

  useEffect(() => {
    void loadBackground().then(applyBgBlob);
  }, [applyBgBlob, actual]);

  async function onBgFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/'))
      return setError('Choose an image file for the background.');
    if (file.size > 15 * 1024 * 1024) return setError('Background image must be under 15 MB.');
    await saveBackground(file);
    await applyBgBlob(file);
    setEffects((e) => ({ ...e, background: 'image' }));
  }

  // ---------- meters / clocks ----------
  useEffect(() => {
    let raf = 0;
    let lastUi = 0;
    const tick = (t: number) => {
      if (t - lastUi > 80) {
        lastUi = t;
        if (audioRef.current) setLevel(audioRef.current.level());
        if (compositorRef.current) setRenderFps(compositorRef.current.fps);
        const c = clockRef.current;
        if (recorderRef.current?.state === 'recording') {
          const secs = (c.accumulated + (performance.now() - c.startedAt)) / 1000;
          setElapsed(secs);
          if (secs >= settings.maxSeconds) stopRecording();
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [settings.maxSeconds]);

  // ---------- recording ----------
  async function beginCountdown() {
    if (!compositorRef.current || !streamRef.current) return;
    await audioRef.current?.resume();
    setPhase('countdown');
    for (let i = 3; i > 0; i--) {
      setCountdown(i);
      await new Promise((r) => setTimeout(r, 1000));
    }
    setCountdown(0);
    startRecording();
  }

  function startRecording() {
    const comp = compositorRef.current!;
    const mimeType = pickMimeType();
    if (!mimeType) {
      setError('This browser cannot record video (MediaRecorder unsupported).');
      setPhase('setup');
      return;
    }
    const canvasStream = comp.output.captureStream(settings.fps);
    const tracks = [...canvasStream.getVideoTracks()];
    const at = audioRef.current?.track;
    if (at) tracks.push(at);
    const rec = new MediaRecorder(new MediaStream(tracks), {
      mimeType,
      videoBitsPerSecond: bitrateFor(settings.resolution, settings.quality),
      audioBitsPerSecond: 128_000,
    });
    chunksRef.current = [];
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };
    rec.onstop = () => {
      canvasStream.getVideoTracks().forEach((t) => t.stop());
      const c = clockRef.current;
      const seconds = c.accumulated / 1000;
      const blob = new Blob(chunksRef.current, { type: mimeType.split(';')[0] });
      const url = URL.createObjectURL(blob);
      setRecording({ blob, url, seconds });
      setTrim({ start: 0, end: seconds });
      setPhase('review');
    };
    clockRef.current = { startedAt: performance.now(), accumulated: 0 };
    setElapsed(0);
    rec.start(1000);
    recorderRef.current = rec;
    setPhase('recording');
  }

  function pauseResume() {
    const rec = recorderRef.current;
    if (!rec) return;
    const c = clockRef.current;
    if (rec.state === 'recording') {
      rec.pause();
      c.accumulated += performance.now() - c.startedAt;
      setPhase('paused');
    } else if (rec.state === 'paused') {
      rec.resume();
      c.startedAt = performance.now();
      setPhase('recording');
    }
  }

  function stopRecording() {
    const rec = recorderRef.current;
    if (!rec || rec.state === 'inactive') return;
    const c = clockRef.current;
    if (rec.state === 'recording') c.accumulated += performance.now() - c.startedAt;
    rec.stop();
    recorderRef.current = null;
  }

  function reRecord() {
    if (recording) URL.revokeObjectURL(recording.url);
    setRecording(null);
    setProgress(0);
    setPhase('setup');
    setElapsed(0);
  }

  async function save() {
    if (!recording) return;
    setError(null);
    setPhase('uploading');
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const trimmed = trim.start > 0.05 || trim.end < recording.seconds - 0.05;
    try {
      await uploadVideo(recording.blob, {
        title: title.trim() || `Recording ${new Date().toLocaleString()}`,
        csrf: getCsrfToken(),
        onProgress: setProgress,
        signal: ctrl.signal,
        ...(trimmed ? { trimStart: trim.start, trimEnd: trim.end } : {}),
      });
      URL.revokeObjectURL(recording.url);
      navigate('/videos');
    } catch (err) {
      setError(
        err instanceof ApiError
          ? `Upload failed: ${err.code}`
          : err instanceof DOMException && err.name === 'AbortError'
            ? 'Upload cancelled.'
            : 'Upload failed: network problem. Your recording is still here; try Save again.',
      );
      setPhase('review');
    }
  }

  const left = settings.maxSeconds - elapsed;
  const set = <K extends keyof RecorderSettings>(k: K, v: RecorderSettings[K]) =>
    setSettings((s) => ({ ...s, [k]: v }));
  const fx = <K extends keyof Effects>(k: K, v: Effects[K]) =>
    setEffects((e) => ({ ...e, [k]: v }));

  // ---------- UI ----------
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <section className="space-y-3">
        {phase === 'review' || phase === 'uploading' ? (
          <div className="aspect-video overflow-hidden rounded-xl bg-black">
            <video
              ref={reviewRef}
              src={recording?.url}
              controls
              playsInline
              className="h-full w-full object-contain"
            />
          </div>
        ) : (
          <div
            ref={stageRef}
            className="relative aspect-video overflow-hidden rounded-xl bg-zinc-900"
            data-testid="stage"
          >
            {/* compositor canvas is inserted here; overlays below are not recorded */}
            {prompter.enabled && (
              <Teleprompter
                settings={prompter}
                running={phase === 'recording'}
                resetKey={phase === 'setup' ? 0 : 1}
              />
            )}
            {phase === 'countdown' && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/30 text-8xl font-bold text-white">
                {countdown}
              </div>
            )}
            {(phase === 'recording' || phase === 'paused') && (
              <div className="absolute top-3 left-3 flex items-center gap-2 rounded-full bg-black/60 px-3 py-1 text-sm font-medium text-white">
                <span
                  className={`h-2.5 w-2.5 rounded-full ${phase === 'recording' ? 'animate-pulse bg-red-500' : 'bg-yellow-400'}`}
                />
                {phase === 'paused' ? 'Paused' : 'REC'} {fmt(elapsed)}
                <span className="text-white/60">/ {fmt(settings.maxSeconds)}</span>
              </div>
            )}
            {(phase === 'recording' || phase === 'paused') && left <= 10 && (
              <div className="absolute top-3 right-3 rounded bg-red-600 px-2 py-1 text-sm font-semibold text-white">
                {Math.ceil(left)}s left
              </div>
            )}
            <div
              className="absolute bottom-3 left-3 h-24 w-2 overflow-hidden rounded-full bg-black/50"
              title="Mic level"
            >
              <div
                className={`absolute bottom-0 w-full transition-[height] duration-75 ${level > 0.9 ? 'bg-red-500' : level > 0.7 ? 'bg-yellow-400' : 'bg-emerald-400'}`}
                style={{ height: `${Math.round(level * 100)}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
            {error}
            {phase === 'setup' && (
              <button className="ml-3 underline" onClick={() => void startStream()}>
                Try again
              </button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {phase === 'setup' && (
            <button
              className="btn btn-primary"
              onClick={() => void beginCountdown()}
              disabled={!actual}
            >
              ● Start recording
            </button>
          )}
          {(phase === 'recording' || phase === 'paused') && (
            <>
              <button className="btn btn-secondary" onClick={pauseResume}>
                {phase === 'paused' ? 'Resume' : 'Pause'}
              </button>
              <button className="btn btn-danger" onClick={stopRecording}>
                ■ Stop
              </button>
            </>
          )}
          {phase === 'review' && recording && (
            <>
              <button className="btn btn-secondary" onClick={reRecord}>
                Re-record
              </button>
              <button className="btn btn-primary" onClick={() => void save()}>
                Save
              </button>
              <span className="text-sm text-zinc-500">
                {fmt(recording.seconds)} · {formatBytes(recording.blob.size)}
              </span>
            </>
          )}
          {phase === 'uploading' && (
            <div className="flex w-full items-center gap-3">
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                <div
                  className="h-full bg-rose-600 transition-[width]"
                  style={{ width: `${Math.round(progress * 100)}%` }}
                />
              </div>
              <span className="w-20 text-right text-sm tabular-nums">
                {Math.round(progress * 100)}%
              </span>
              <button className="btn btn-ghost" onClick={() => abortRef.current?.abort()}>
                Cancel
              </button>
            </div>
          )}
          {actual && phase !== 'review' && phase !== 'uploading' && (
            <span className="ml-auto text-xs text-zinc-500">
              {actual.w}×{actual.h} · camera {actual.fps} fps · render {renderFps} fps
            </span>
          )}
        </div>

        {(phase === 'review' || phase === 'uploading') && recording && (
          <div className="card space-y-4 p-4">
            <label className="block space-y-1">
              <span className="label">Title</span>
              <input
                className="input"
                placeholder="e.g. Tomorrow University: tell us about yourself"
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
                disabled={phase === 'uploading'}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              {(['start', 'end'] as const).map((k) => (
                <div key={k} className="space-y-1">
                  <span className="label">Trim {k}</span>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      className="input"
                      min={0}
                      max={recording.seconds}
                      step={0.1}
                      value={trim[k].toFixed(1)}
                      disabled={phase === 'uploading'}
                      onChange={(e) => {
                        const n = Math.min(recording.seconds, Math.max(0, Number(e.target.value)));
                        setTrim((t) => ({ ...t, [k]: n }));
                      }}
                    />
                    <button
                      className="btn btn-secondary whitespace-nowrap"
                      disabled={phase === 'uploading'}
                      onClick={() => {
                        const t = reviewRef.current?.currentTime ?? 0;
                        setTrim((s) => ({ ...s, [k]: Math.min(recording.seconds, t) }));
                      }}
                    >
                      Use current
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {trim.end <= trim.start && (
              <p className="text-sm text-red-600">Trim end must be after start.</p>
            )}
            <p className="text-xs text-zinc-500">
              Trimming is applied on the server while processing; the original recording is deleted
              afterwards.
            </p>
          </div>
        )}
      </section>

      <aside className="card h-fit">
        <div className="flex border-b border-zinc-200 dark:border-zinc-800">
          {(
            [
              ['setup', 'Setup'],
              ['effects', 'Effects'],
              ['audio', 'Audio'],
              ['prompter', 'Prompter'],
            ] as [Tab, string][]
          ).map(([k, l]) => (
            <button
              key={k}
              className={`flex-1 px-2 py-2.5 text-sm font-medium ${tab === k ? 'border-b-2 border-rose-600 text-rose-600' : 'text-zinc-500'}`}
              onClick={() => setTab(k)}
            >
              {l}
            </button>
          ))}
        </div>
        <div className="space-y-4 p-4">
          {tab === 'setup' && (
            <>
              <Field label="Camera">
                <select
                  className="input"
                  disabled={busy}
                  value={settings.cameraId}
                  onChange={(e) => set('cameraId', e.target.value)}
                >
                  <option value="">Default camera</option>
                  {devices.cams.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>
                      {d.label || `Camera ${i + 1}`}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Microphone">
                <select
                  className="input"
                  disabled={busy}
                  value={settings.micId}
                  onChange={(e) => set('micId', e.target.value)}
                >
                  <option value="">Default microphone</option>
                  {devices.mics.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>
                      {d.label || `Microphone ${i + 1}`}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Resolution">
                  <select
                    className="input"
                    disabled={busy}
                    value={settings.resolution}
                    onChange={(e) => set('resolution', e.target.value as Resolution)}
                  >
                    {(Object.keys(RESOLUTIONS) as Resolution[]).map((r) => (
                      <option key={r} value={r}>
                        {r} ({RESOLUTIONS[r].label})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Frame rate">
                  <select
                    className="input"
                    disabled={busy}
                    value={settings.fps}
                    onChange={(e) => set('fps', Number(e.target.value) as 24 | 30)}
                  >
                    <option value={24}>24 fps</option>
                    <option value={30}>30 fps</option>
                  </select>
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Quality">
                  <select
                    className="input"
                    disabled={busy}
                    value={settings.quality}
                    onChange={(e) => set('quality', e.target.value as Quality)}
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                </Field>
                <Field label="Max length">
                  <select
                    className="input"
                    disabled={busy}
                    value={settings.maxSeconds}
                    onChange={(e) => set('maxSeconds', Number(e.target.value))}
                  >
                    {[60, 90, 120, 180, 300, 600].map((s) => (
                      <option key={s} value={s}>
                        {fmt(s)}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <p className="text-xs text-zinc-500">
                Recording bitrate{' '}
                {(bitrateFor(settings.resolution, settings.quality) / 1e6).toFixed(1)} Mb/s. Videos
                are compressed to 720p/480p after upload. Keep this tab visible while recording.
              </p>
            </>
          )}

          {tab === 'effects' && (
            <>
              <Field label="Background">
                <div className="grid grid-cols-3 gap-2">
                  {(['none', 'blur', 'image'] as BackgroundMode[]).map((m) => (
                    <button
                      key={m}
                      className={`btn ${effects.background === m ? 'btn-primary' : 'btn-secondary'} capitalize`}
                      onClick={() => fx('background', m)}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </Field>
              {segState === 'loading' && (
                <p className="text-xs text-zinc-500">Loading background model…</p>
              )}
              {segState === 'error' && (
                <p className="text-xs text-red-600">
                  Background effects are not available in this browser.
                </p>
              )}
              {effects.background === 'blur' && (
                <Slider
                  label="Blur strength"
                  min={2}
                  max={30}
                  value={effects.blurPx}
                  onChange={(v) => fx('blurPx', v)}
                  unit="px"
                />
              )}
              {effects.background === 'image' && (
                <div className="space-y-2">
                  <input
                    type="file"
                    accept="image/*"
                    className="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-zinc-200 file:px-3 file:py-1.5 dark:file:bg-zinc-800"
                    onChange={(e) => void onBgFile(e.target.files?.[0])}
                  />
                  {hasBgImage ? (
                    <button
                      className="text-xs text-zinc-500 underline"
                      onClick={() => {
                        void clearBackground();
                        void applyBgBlob(null);
                      }}
                    >
                      Remove saved image
                    </button>
                  ) : (
                    <p className="text-xs text-zinc-500">
                      Upload an image (stored only in this browser). Until then, blur is used.
                    </p>
                  )}
                </div>
              )}
              <Slider
                label="Brightness"
                min={50}
                max={150}
                value={effects.brightness}
                onChange={(v) => fx('brightness', v)}
                unit="%"
              />
              <Slider
                label="Contrast"
                min={50}
                max={150}
                value={effects.contrast}
                onChange={(v) => fx('contrast', v)}
                unit="%"
              />
              <Slider
                label="Saturation"
                min={0}
                max={200}
                value={effects.saturation}
                onChange={(v) => fx('saturation', v)}
                unit="%"
              />
              <Slider
                label="Warmth"
                min={-50}
                max={50}
                value={effects.warmth}
                onChange={(v) => fx('warmth', v)}
              />
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={effects.mirror}
                  onChange={(e) => fx('mirror', e.target.checked)}
                />
                Mirror image (the recording is mirrored too)
              </label>
              <button
                className="btn btn-ghost w-full"
                onClick={() => setEffects({ ...DEFAULT_EFFECTS, background: effects.background })}
              >
                Reset adjustments
              </button>
            </>
          )}

          {tab === 'audio' && (
            <>
              <Slider
                label="Mic gain"
                min={0}
                max={300}
                value={Math.round(settings.gain * 100)}
                onChange={(v) => set('gain', v / 100)}
                unit="%"
              />
              <div className="space-y-1">
                <span className="label">Level</span>
                <div className="h-3 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  <div
                    className={`h-full transition-[width] duration-75 ${level > 0.9 ? 'bg-red-500' : level > 0.7 ? 'bg-yellow-400' : 'bg-emerald-500'}`}
                    style={{ width: `${Math.round(level * 100)}%` }}
                  />
                </div>
                <p className="text-xs text-zinc-500">
                  Speak normally: aim for the green-to-yellow range.
                </p>
              </div>
              <p className="text-xs text-zinc-500">
                Noise suppression, echo cancellation and auto gain are requested from the browser; a
                compressor evens out loud and quiet parts.
              </p>
            </>
          )}

          {tab === 'prompter' && (
            <>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={prompter.enabled}
                  onChange={(e) => setPrompter((p) => ({ ...p, enabled: e.target.checked }))}
                />
                Show teleprompter (never recorded)
              </label>
              <textarea
                className="input min-h-48 font-mono text-xs"
                placeholder="Paste your notes or script here…"
                value={prompter.text}
                onChange={(e) => setPrompter((p) => ({ ...p, text: e.target.value }))}
              />
              <Slider
                label="Scroll speed"
                min={0}
                max={100}
                value={prompter.speed}
                onChange={(v) => setPrompter((p) => ({ ...p, speed: v }))}
              />
              <Slider
                label="Text size"
                min={14}
                max={48}
                value={prompter.fontSize}
                onChange={(v) => setPrompter((p) => ({ ...p, fontSize: v }))}
                unit="px"
              />
              <p className="text-xs text-zinc-500">
                Scrolling starts when recording starts. Speed 0 = scroll manually.
              </p>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <span className="label">{label}</span>
      {children}
    </div>
  );
}

function Slider(props: {
  label: string;
  min: number;
  max: number;
  value: number;
  onChange(v: number): void;
  unit?: string;
}) {
  return (
    <label className="block space-y-1">
      <span className="flex justify-between">
        <span className="label">{props.label}</span>
        <span className="text-xs tabular-nums text-zinc-500">
          {props.value}
          {props.unit ?? ''}
        </span>
      </span>
      <input
        type="range"
        className="w-full accent-rose-600"
        min={props.min}
        max={props.max}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </label>
  );
}
