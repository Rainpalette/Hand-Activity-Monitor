import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

/**
 * The wasm runtime is copied to public/mediapipe/wasm by scripts/copy-wasm.mjs, so it works
 * offline. Resolved against document.baseURI into an absolute URL so that deploying under a
 * sub-path (a GitHub Pages project site) also works.
 *
 * Deliberately computed lazily rather than at module scope: importing this module must not
 * touch the DOM, or embedding it in an app with server-side rendering throws on import.
 */
const wasmBase = () =>
  new URL(`${import.meta.env.BASE_URL}mediapipe/wasm`, document.baseURI).href;

const DEFAULT_MODEL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

/** Fully offline: drop the .task into public/models/ and set VITE_MODEL_URL=/models/hand_landmarker.task */
const MODEL_URL: string = import.meta.env.VITE_MODEL_URL || DEFAULT_MODEL;

/** The wasm runtime is resolved once and shared by the hand and object detectors. */
let filesetPromise: ReturnType<typeof FilesetResolver.forVisionTasks> | null = null;

export function visionFileset() {
  filesetPromise ??= FilesetResolver.forVisionTasks(wasmBase());
  return filesetPromise;
}

export async function createHandLandmarker(numHands = 2): Promise<HandLandmarker> {
  const fileset = await visionFileset();
  const options = {
    baseOptions: { modelAssetPath: MODEL_URL, delegate: 'GPU' as const },
    runningMode: 'VIDEO' as const,
    numHands,
    minHandDetectionConfidence: 0.6,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  };
  try {
    return await HandLandmarker.createFromOptions(fileset, options);
  } catch (err) {
    // Some machines have no usable WebGL; fall back to CPU.
    console.warn('[landmarker] GPU unavailable, falling back to CPU', err);
    return HandLandmarker.createFromOptions(fileset, {
      ...options,
      baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' as const },
    });
  }
}
