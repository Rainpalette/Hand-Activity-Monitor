/**
 * Phone detection: closes the biggest hole in "a moving hand means working" — scrolling a
 * phone moves your hand too.
 *
 * It runs MediaPipe's ObjectDetector with EfficientDet-Lite0 (the COCO 80 classes include
 * phones), then checks the box against the hand position, so only a phone actually **held**
 * counts; one lying on the desk does not.
 *
 * Two mistakes already paid for (measured — do not revert them):
 *   1. **The GPU delegate produces garbage with the int8 quantized model.** On clear photos
 *      of a hand holding a phone it only reported "bird 17%" / "bench 17%". Switching to the
 *      CPU delegate fixed it immediately (cell phone 61..75%).
 *   2. **CPU inference takes about 258ms**, and that is independent of input size (the model
 *      resizes to 320x320 internally, so downscaling first saves nothing). On the main thread
 *      that stalls a quarter of every second and the hand skeleton stutters — hence the
 *      worker; the main thread only pays for one createImageBitmap.
 */
import type { Point } from './geometry';

export interface WorkerDetection {
  label: string;
  score: number;
  box: { x: number; y: number; w: number; h: number };
}

type WorkerRequest =
  | { type: 'init'; wasmBase: string; bundleUrl: string }
  | { type: 'detect'; bitmap: ImageBitmap; timestamp: number };

type WorkerResponse =
  | { type: 'ready' }
  | { type: 'error'; message: string }
  | { type: 'result'; detections: WorkerDetection[] };

/**
 * The label is confirmed: the label map read straight out of the .tflite is the COCO 80, and
 * phones are "cell phone". Filtering happens here rather than via categoryAllowlist so that
 * when nothing matches we can still show **what was actually seen** — otherwise the failure
 * mode is a silent "detects nothing".
 */
const PHONE_LABELS = new Set(['cell phone', 'cell_phone', 'cellphone', 'mobile phone', 'phone']);

export const isPhoneLabel = (label: string) => PHONE_LABELS.has(label);

/** Minimum gap between detection requests (ms). The real pace is also throttled by the worker. */
export const PHONE_INTERVAL_MS = 500;

export type PhoneSighting = WorkerDetection;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The main-thread side of the worker: send frames, receive results, never block. */
export class PhoneDetectorClient {
  ready = false;
  error: string | null = null;

  /** A batch of detections arrived. */
  onResult: ((detections: WorkerDetection[]) => void) | null = null;
  /** ready/error changed; refresh the UI. */
  onStatus: (() => void) | null = null;

  private worker: Worker | null = null;
  private busy = false;

  /**
   * @param base the site base path (import.meta.env.BASE_URL)
   *
   * The worker itself is `public/phone-worker.js` — a hand-written classic worker, left out
   * of the bundle on purpose: a module worker has no importScripts (which MediaPipe needs to
   * load the wasm glue), and Vite's dev server does not bundle classic workers. Keeping it in
   * public/ behaves the same in dev and in a production build.
   */
  start(base: string) {
    if (this.worker) return;
    // Resolve against document.baseURI: under a sub-path deploy BASE_URL is '/<repo>/',
    // and using it as a bare relative path would resolve against the site root instead.
    const url = (path: string) => new URL(`${base}${path}`, document.baseURI).href;
    this.worker = new Worker(url('phone-worker.js'));
    this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      if (msg.type === 'ready') {
        this.ready = true;
        this.error = null;
        this.onStatus?.();
      } else if (msg.type === 'error') {
        this.busy = false;
        this.error = msg.message;
        this.onStatus?.();
      } else {
        this.busy = false;
        this.onResult?.(msg.detections);
      }
    };
    this.worker.onerror = (e) => {
      this.busy = false;
      this.error = e.message || 'worker failed to start';
      this.onStatus?.();
    };
    const init: WorkerRequest = {
      // Absolute URLs: a relative path gets picked up by Vite's import analysis, which appends
      // ?import to that emscripten .js and then fails to transform it (a 500 in dev).
      wasmBase: url('mediapipe/wasm'),
      bundleUrl: url('mediapipe/vision_bundle.js'),
      type: 'init',
    };
    this.worker.postMessage(init);
  }

  /** Skip if the previous frame is still running — natural throttling, slower machines just
   *  detect less often. */
  request(source: HTMLVideoElement, timestamp: number) {
    const worker = this.worker;
    if (!worker || !this.ready || this.busy) return;
    this.busy = true;
    createImageBitmap(source)
      .then((bitmap) => {
        const req: WorkerRequest = { type: 'detect', bitmap, timestamp };
        worker.postMessage(req, [bitmap]);
      })
      .catch(() => {
        this.busy = false;
      });
  }

  close() {
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
    this.busy = false;
    this.error = null;
  }
}

export function handBox(points: Point[]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Intersection over the *smaller* area: works whether the hand is bigger or smaller than the
 *  phone, unlike IoU which gets dragged down by the size difference. */
export function overlapRatio(a: Box, b: Box): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const smaller = Math.min(Math.abs(a.w * a.h), Math.abs(b.w * b.h));
  return smaller <= 0 ? 0 : inter / smaller;
}

const contains = (box: Box, p: Point, pad: number) =>
  p.x >= box.x - box.w * pad &&
  p.x <= box.x + box.w * (1 + pad) &&
  p.y >= box.y - box.h * pad &&
  p.y <= box.y + box.h * (1 + pad);

/** Is this hand holding this phone? */
export function isHeld(phone: Box, points: Point[]): boolean {
  if (points.length === 0) return false;
  if (overlapRatio(handBox(points), phone) >= 0.12) return true;
  // Fingers resting on the edge may only graze the box, so also check the palm centre.
  const palm = points[9] ?? points[0]!;
  return contains(phone, palm, 0.25);
}

/**
 * Temporal confirmation: flipping on a single detection would flicker.
 *
 * confirmSec defaults to 0.4 ~ one detection interval, i.e. **two detections in a row**
 * (~0.8s) before it counts as picked up. At 0.6 it would take a third detection at this
 * interval, so ~1.2s, which feels noticeably slow. Putting it down requires losing it for
 * releaseSec (1.5s) — the phone often hides the hand and a detection or two gets dropped.
 */
export class PhoneTracker {
  held = false;
  score = 0;
  box: Box | null = null;

  private firstSeen = 0;
  private lastSeen = -Infinity;

  update(sighting: PhoneSighting | null, now: number, confirmSec = 0.4, releaseSec = 1.5) {
    if (sighting) {
      if (now - this.lastSeen > releaseSec) this.firstSeen = now; // long gap, restart the clock
      this.lastSeen = now;
      this.score = sighting.score;
      this.box = sighting.box;
      if (!this.held && now - this.firstSeen >= confirmSec) this.held = true;
    } else if (this.held && now - this.lastSeen > releaseSec) {
      this.held = false;
      this.box = null;
      this.score = 0;
    }
    return this.held;
  }

  reset() {
    this.held = false;
    this.score = 0;
    this.box = null;
    this.firstSeen = 0;
    this.lastSeen = -Infinity;
  }
}
