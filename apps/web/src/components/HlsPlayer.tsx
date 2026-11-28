import { useEffect, useRef } from 'react';
import Hls from 'hls.js/light';

interface Props {
  src: string;
  poster?: string;
  watermark?: string | null;
  /** Called when media tokens have expired; should return a fresh playlist URL. */
  refreshSrc?: () => Promise<string | null>;
  autoPlay?: boolean;
}

/**
 * HLS player: hls.js where MSE is available, native HLS on Safari/iOS.
 * Download affordances are removed. This only discourages casual saving:
 * nothing in a browser can prevent screen recording.
 */
export default function HlsPlayer({ src, poster, watermark, refreshSrc, autoPlay }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const refreshRef = useRef(refreshSrc);
  refreshRef.current = refreshSrc;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let hls: Hls | null = null;
    let disposed = false;
    let refreshing = false;

    const recover = async () => {
      if (refreshing || !refreshRef.current) return;
      refreshing = true;
      const at = video.currentTime;
      const wasPlaying = !video.paused;
      const next = await refreshRef.current().catch(() => null);
      refreshing = false;
      if (!next || disposed) return;
      attach(next, at, wasPlaying);
    };

    const attach = (url: string, startAt = 0, play = false) => {
      hls?.destroy();
      hls = null;
      if (Hls.isSupported()) {
        hls = new Hls({ startPosition: startAt, capLevelToPlayerSize: true, maxBufferLength: 30 });
        hls.on(Hls.Events.ERROR, (_e, data) => {
          const status = (data.response as { code?: number } | undefined)?.code;
          if (status === 403) void recover();
          else if (data.fatal && data.type === Hls.ErrorTypes.MEDIA_ERROR) hls?.recoverMediaError();
          else if (data.fatal && data.type === Hls.ErrorTypes.NETWORK_ERROR) hls?.startLoad();
        });
        hls.loadSource(url);
        hls.attachMedia(video);
        if (play) void video.play().catch(() => {});
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = url;
        if (startAt) {
          video.addEventListener('loadedmetadata', () => (video.currentTime = startAt), {
            once: true,
          });
        }
        if (play) void video.play().catch(() => {});
      }
    };

    const onNativeError = () => {
      if (!Hls.isSupported()) void recover();
    };
    video.addEventListener('error', onNativeError);
    attach(src, 0, !!autoPlay);
    return () => {
      disposed = true;
      video.removeEventListener('error', onNativeError);
      hls?.destroy();
    };
  }, [src, autoPlay]);

  return (
    <div
      className="relative overflow-hidden rounded-xl bg-black select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      <video
        ref={videoRef}
        className="aspect-video w-full bg-black"
        poster={poster}
        controls
        playsInline
        preload="metadata"
        controlsList="nodownload noplaybackrate noremoteplayback"
        disablePictureInPicture
        disableRemotePlayback
        onContextMenu={(e) => e.preventDefault()}
      />
      {watermark && (
        <div className="pointer-events-none absolute inset-0 flex items-start justify-end p-3">
          <span className="rounded bg-black/40 px-2 py-1 text-xs font-medium text-white/80 sm:text-sm">
            {watermark}
          </span>
        </div>
      )}
    </div>
  );
}
