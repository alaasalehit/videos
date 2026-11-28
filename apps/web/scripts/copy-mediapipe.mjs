// Self-host MediaPipe wasm + the selfie segmentation model under public/mediapipe (no CDN at runtime).
import { cp, mkdir, access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const pkgDir = path.dirname(require.resolve('@mediapipe/tasks-vision'));
const out = path.resolve('public/mediapipe');
await mkdir(path.join(out, 'wasm'), { recursive: true });
await cp(path.join(pkgDir, 'wasm'), path.join(out, 'wasm'), {
  recursive: true,
  // the main-thread loader only needs the SIMD and no-SIMD builds
  filter: (src) => !src.includes('wasm_module_internal'),
});

const model = path.join(out, 'selfie_segmenter.tflite');
try {
  await access(model);
} catch {
  const url =
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';
  const res = await fetch(url);
  if (!res.ok) throw new Error(`model download failed: ${res.status}`);
  const { writeFile } = await import('node:fs/promises');
  await writeFile(model, Buffer.from(await res.arrayBuffer()));
}
console.log('mediapipe assets ready in', out);
