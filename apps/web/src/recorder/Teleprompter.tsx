import { useEffect, useRef } from 'react';

export interface PrompterSettings {
  enabled: boolean;
  text: string;
  speed: number; // 0..100
  fontSize: number;
}

export const DEFAULT_PROMPTER: PrompterSettings = {
  enabled: false,
  text: '',
  speed: 30,
  fontSize: 24,
};

/**
 * Scrolling notes overlay. It's a normal DOM element on top of the preview canvas,
 * so it is never part of the recorded stream.
 */
export default function Teleprompter({
  settings,
  running,
  resetKey,
}: {
  settings: PrompterSettings;
  running: boolean;
  resetKey: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = useRef(0);

  useEffect(() => {
    pos.current = 0;
    if (ref.current) ref.current.scrollTop = 0;
  }, [resetKey]);

  useEffect(() => {
    if (!running || settings.speed === 0) return;
    let raf = 0;
    let last = performance.now();
    const pxPerSec = settings.speed * 0.8;
    const step = (t: number) => {
      const el = ref.current;
      if (el) {
        // pick up manual scrolling by the user
        if (Math.abs(el.scrollTop - pos.current) > 2) pos.current = el.scrollTop;
        pos.current += ((t - last) / 1000) * pxPerSec;
        el.scrollTop = pos.current;
      }
      last = t;
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [running, settings.speed]);

  return (
    <div
      ref={ref}
      className="absolute inset-x-0 top-0 z-10 h-1/3 overflow-y-auto bg-gradient-to-b from-black/75 to-black/40 px-6 py-3 text-center leading-snug font-medium text-white"
      style={{ fontSize: settings.fontSize }}
    >
      {settings.text ? (
        <p className="whitespace-pre-wrap pb-[50%]">{settings.text}</p>
      ) : (
        <p className="text-white/60 text-sm">Add your notes in the Prompter tab.</p>
      )}
    </div>
  );
}
