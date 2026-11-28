import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import type { WatchDTO } from '@vr/shared';
import HlsPlayer from '../components/HlsPlayer';
import { ApiError, api, formatDuration } from '../lib/api';

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; video: WatchDTO }
  | { kind: 'password'; title?: string; error?: string }
  | { kind: 'error'; code: string };

function useNoindex(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, [on]);
}

export default function Watch() {
  const { slug = '' } = useParams();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const video = await api<WatchDTO>(`/api/watch/${encodeURIComponent(slug)}`);
      setState({ kind: 'ready', video });
      return video;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'password_required') {
        const title = (e.body as { title?: string } | null)?.title;
        setState({ kind: 'password', title });
      } else {
        setState({ kind: 'error', code: e instanceof ApiError ? e.code : 'network' });
      }
      return null;
    }
  }, [slug]);

  useEffect(() => {
    void load();
  }, [load]);

  const title =
    state.kind === 'ready'
      ? state.video.title
      : state.kind === 'password'
        ? state.title
        : undefined;
  useEffect(() => {
    document.title = title ? `${title} · Video` : 'Video';
  }, [title]);
  useNoindex(state.kind !== 'ready' || state.video.noindex);

  // Called by the player when media tokens expire (e.g. after a long pause).
  const refresh = useCallback(async () => {
    try {
      const v = await api<WatchDTO>(`/api/watch/${encodeURIComponent(slug)}`);
      return v.playlistUrl;
    } catch {
      return null;
    }
  }, [slug]);

  async function unlock(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/watch/${encodeURIComponent(slug)}/unlock`, {
        method: 'POST',
        json: { password },
      });
      await load();
    } catch (err) {
      setState((s) => ({
        kind: 'password',
        title: s.kind === 'password' ? s.title : undefined,
        error:
          err instanceof ApiError && err.status === 429
            ? 'Too many attempts. Please wait a minute.'
            : 'That password is not correct.',
      }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <div className="mx-auto max-w-4xl px-4 py-6 sm:py-10">
        {state.kind === 'loading' && <p className="text-zinc-400">Loading…</p>}

        {state.kind === 'error' && (
          <div className="py-24 text-center">
            <h1 className="text-2xl font-semibold">
              {state.code === 'expired' ? 'This link has expired' : 'Video not available'}
            </h1>
            <p className="mt-2 text-zinc-400">
              {state.code === 'expired'
                ? 'Ask the sender for a new link.'
                : state.code === 'not_ready'
                  ? 'This video is still being processed. Try again in a minute.'
                  : 'The link may be wrong, or the video is no longer shared.'}
            </p>
          </div>
        )}

        {state.kind === 'password' && (
          <form onSubmit={unlock} className="mx-auto max-w-sm space-y-4 py-20">
            <h1 className="text-xl font-semibold">{state.title ?? 'Protected video'}</h1>
            <p className="text-sm text-zinc-400">This video is password protected.</p>
            <input
              className="input bg-zinc-900 text-zinc-100"
              type="password"
              placeholder="Password"
              autoFocus
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {state.error && <p className="text-sm text-red-400">{state.error}</p>}
            <button className="btn btn-primary w-full" disabled={busy}>
              {busy ? 'Checking…' : 'Watch video'}
            </button>
          </form>
        )}

        {state.kind === 'ready' && (
          <article className="space-y-4">
            <HlsPlayer
              src={state.video.playlistUrl}
              poster={state.video.posterUrl}
              watermark={state.video.watermark}
              refreshSrc={refresh}
            />
            <header>
              <h1 className="text-xl font-semibold sm:text-2xl">{state.video.title}</h1>
              {state.video.durationMs != null && (
                <p className="text-sm text-zinc-400">{formatDuration(state.video.durationMs)}</p>
              )}
            </header>
            {state.video.description && (
              <p className="whitespace-pre-wrap text-zinc-300">{state.video.description}</p>
            )}
          </article>
        )}
      </div>
    </div>
  );
}
