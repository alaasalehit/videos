import type { ImageSegmenter } from '@mediapipe/tasks-vision';

export type BackgroundMode = 'none' | 'blur' | 'image';

export interface Effects {
  background: BackgroundMode;
  blurPx: number; // background blur strength
  brightness: number; // 100 = unchanged
  contrast: number; // 100 = unchanged
  saturation: number; // 100 = unchanged
  warmth: number; // -50..50, 0 = unchanged
  mirror: boolean;
}

export const DEFAULT_EFFECTS: Effects = {
  background: 'none',
  blurPx: 12,
  brightness: 100,
  contrast: 100,
  saturation: 100,
  warmth: 0,
  mirror: true,
};

const MASK_W = 256;

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function ctx2d(c: HTMLCanvasElement) {
  const ctx = c.getContext('2d', { willReadFrequently: false });
  if (!ctx) throw new Error('2D canvas not available');
  return ctx;
}

/**
 * Renders camera frames to an output canvas with background segmentation and colour
 * adjustments. The output canvas is what gets recorded (canvas.captureStream()).
 */
export class Compositor {
  readonly output: HTMLCanvasElement;
  private out: CanvasRenderingContext2D;
  private small: HTMLCanvasElement; // downscaled frame fed to the segmenter
  private smallCtx: CanvasRenderingContext2D;
  private mask: HTMLCanvasElement;
  private maskCtx: CanvasRenderingContext2D;
  private maskData: ImageData;
  private prevMask: Float32Array | null = null;
  private person: HTMLCanvasElement;
  private personCtx: CanvasRenderingContext2D;
  private work: HTMLCanvasElement;
  private workCtx: CanvasRenderingContext2D;
  private running = false;
  private handle = 0;
  private lastTs = -1;
  private frames = 0;
  private fpsT0 = performance.now();
  fps = 0;

  effects: Effects = { ...DEFAULT_EFFECTS };
  segmenter: ImageSegmenter | null = null;
  backgroundImage: ImageBitmap | null = null;

  constructor(
    private video: HTMLVideoElement,
    width: number,
    height: number,
  ) {
    this.output = canvas(width, height);
    this.out = ctx2d(this.output);
    const mh = Math.round((MASK_W * height) / width);
    this.small = canvas(MASK_W, mh);
    this.smallCtx = ctx2d(this.small);
    this.mask = canvas(MASK_W, mh);
    this.maskCtx = ctx2d(this.mask);
    this.maskData = this.maskCtx.createImageData(MASK_W, mh);
    this.person = canvas(width, height);
    this.personCtx = ctx2d(this.person);
    this.work = canvas(width, height);
    this.workCtx = ctx2d(this.work);
  }

  resize(width: number, height: number) {
    for (const c of [this.output, this.person, this.work]) {
      c.width = width;
      c.height = height;
    }
    const mh = Math.round((MASK_W * height) / width);
    this.small.height = mh;
    this.mask.height = mh;
    this.maskData = this.maskCtx.createImageData(MASK_W, mh);
    this.prevMask = null;
  }

  start() {
    if (this.running) return;
    this.running = true;
    let lastVideoTime = -1;
    const loop = () => {
      if (!this.running) return;
      // only re-render when the camera produced a new frame
      if (this.video.currentTime !== lastVideoTime) {
        lastVideoTime = this.video.currentTime;
        this.render();
      }
      this.handle = requestAnimationFrame(loop);
    };
    loop();
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.handle);
  }

  /** Update the small alpha mask from the segmenter (person = opaque). */
  private updateMask(): boolean {
    if (!this.segmenter) return false;
    const { width: w, height: h } = this.small;
    this.smallCtx.drawImage(this.video, 0, 0, w, h);
    let ts = performance.now();
    if (ts <= this.lastTs) ts = this.lastTs + 1;
    this.lastTs = ts;
    let ok = false;
    try {
      this.segmenter.segmentForVideo(this.small, ts, (result) => {
        const m = result.confidenceMasks?.[0];
        if (!m) return;
        const conf = m.getAsFloat32Array();
        const prev = this.prevMask && this.prevMask.length === conf.length ? this.prevMask : null;
        const next = new Float32Array(conf.length);
        const px = this.maskData.data;
        for (let i = 0; i < conf.length; i++) {
          // temporal smoothing reduces flicker at the edges
          const c = prev ? prev[i]! * 0.45 + conf[i]! * 0.55 : conf[i]!;
          next[i] = c;
          // soft threshold (smoothstep 0.35 -> 0.75)
          const t = Math.min(1, Math.max(0, (c - 0.35) / 0.4));
          px[i * 4 + 3] = Math.round(t * t * (3 - 2 * t) * 255);
        }
        this.prevMask = next;
        this.maskCtx.putImageData(this.maskData, 0, 0);
        ok = true;
      });
    } catch (err) {
      console.warn('segmentation failed', err);
    }
    return ok;
  }

  private drawCover(
    ctx: CanvasRenderingContext2D,
    img: CanvasImageSource & { width: number; height: number },
  ) {
    const { width: W, height: H } = ctx.canvas;
    const s = Math.max(W / img.width, H / img.height);
    const w = img.width * s;
    const h = img.height * s;
    ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
  }

  render() {
    const v = this.video;
    if (v.readyState < 2 || !v.videoWidth) return;
    const { width: W, height: H } = this.output;
    const e = this.effects;
    const wc = this.workCtx;

    const wantsSeg = e.background !== 'none' && !!this.segmenter;
    const masked = wantsSeg && this.updateMask();

    wc.save();
    wc.globalCompositeOperation = 'source-over';
    wc.filter = 'none';
    if (masked) {
      // background layer
      if (e.background === 'image' && this.backgroundImage) {
        this.drawCover(wc, this.backgroundImage);
      } else {
        wc.filter = `blur(${Math.max(1, e.blurPx)}px)`;
        // overdraw slightly so blurred edges don't show transparent borders
        const pad = e.blurPx * 2;
        wc.drawImage(v, -pad, -pad, W + pad * 2, H + pad * 2);
        wc.filter = 'none';
      }
      // person layer: frame masked by the (feathered) segmentation mask
      const pc = this.personCtx;
      pc.save();
      pc.globalCompositeOperation = 'source-over';
      pc.clearRect(0, 0, W, H);
      pc.drawImage(v, 0, 0, W, H);
      pc.globalCompositeOperation = 'destination-in';
      pc.filter = `blur(${Math.max(2, Math.round(W / 320))}px)`;
      pc.drawImage(this.mask, 0, 0, W, H);
      pc.restore();
      wc.drawImage(this.person, 0, 0);
    } else {
      wc.drawImage(v, 0, 0, W, H);
    }
    wc.restore();

    // final pass: mirror + colour adjustments
    const o = this.out;
    o.save();
    if (e.mirror) {
      o.translate(W, 0);
      o.scale(-1, 1);
    }
    o.filter = `brightness(${e.brightness}%) contrast(${e.contrast}%) saturate(${e.saturation}%)`;
    o.drawImage(this.work, 0, 0);
    o.restore();
    if (e.warmth !== 0) {
      o.save();
      o.globalCompositeOperation = 'soft-light';
      o.globalAlpha = Math.min(1, Math.abs(e.warmth) / 60);
      o.fillStyle = e.warmth > 0 ? 'rgb(255,140,40)' : 'rgb(60,140,255)';
      o.fillRect(0, 0, W, H);
      o.restore();
    }

    this.frames++;
    const now = performance.now();
    if (now - this.fpsT0 >= 1000) {
      this.fps = Math.round((this.frames * 1000) / (now - this.fpsT0));
      this.frames = 0;
      this.fpsT0 = now;
    }
  }
}
