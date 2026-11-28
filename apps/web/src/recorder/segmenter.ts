import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';

/** Wasm + model are self-hosted under /mediapipe (see scripts/copy-mediapipe.mjs). */
const WASM_BASE = '/mediapipe/wasm';
const MODEL = '/mediapipe/selfie_segmenter.tflite';

let loading: Promise<ImageSegmenter> | null = null;

async function create(delegate: 'GPU' | 'CPU') {
  const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
  return ImageSegmenter.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL, delegate },
    runningMode: 'VIDEO',
    outputCategoryMask: false,
    outputConfidenceMasks: true,
  });
}

/** Load once; try the GPU delegate first and fall back to CPU. */
export function loadSegmenter(): Promise<ImageSegmenter> {
  loading ??= create('GPU').catch((err) => {
    console.warn('GPU segmenter failed, falling back to CPU', err);
    return create('CPU');
  });
  loading.catch(() => {
    loading = null; // allow a retry later
  });
  return loading;
}
