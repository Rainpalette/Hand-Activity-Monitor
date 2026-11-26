/**
 * Phone detection worker — deliberately a hand-written classic worker in public/, kept out
 * of the bundle.
 *
 * Why not a bundled module worker (both learned the hard way):
 *   1. A module worker has no importScripts, so MediaPipe loads the wasm glue as an ES
 *      module and emscripten's ModuleFactory never reaches the global scope
 *      -> "ModuleFactory not set."
 *   2. Vite's dev server does not bundle classic workers, so the import statements go
 *      straight to the browser -> "Cannot use import statement outside a module".
 * Living in public/ and loading the IIFE bundle via importScripts behaves identically in
 * dev and in a production build.
 *
 * Two more deliberate choices:
 *   - **CPU delegate**: the GPU delegate produces garbage with the int8 quantized model
 *     (clear sample photos only yielded "bird 17%"), while int8+CPU is the most accurate
 *     combination for phones (cell phone 61-75% on those samples).
 *   - The score threshold is set very low (0.15) and the real filtering happens on the main
 *     thread, so it stays tunable at runtime.
 */
/* global Vision, importScripts */

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite';

let detector = null;

self.onmessage = async (event) => {
  const msg = event.data;

  if (msg.type === 'init') {
    try {
      importScripts(msg.bundleUrl);
      const fileset = await Vision.FilesetResolver.forVisionTasks(msg.wasmBase);
      detector = await Vision.ObjectDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' },
        runningMode: 'VIDEO',
        scoreThreshold: 0.15,
        maxResults: 10,
      });
      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({ type: 'error', message: (err && err.message) || String(err) });
    }
    return;
  }

  if (msg.type === 'detect') {
    if (!detector) {
      msg.bitmap.close();
      self.postMessage({ type: 'result', detections: [] });
      return;
    }
    try {
      const result = detector.detectForVideo(msg.bitmap, msg.timestamp);
      const detections = [];
      for (const d of result.detections) {
        const bb = d.boundingBox;
        if (!bb) continue;
        const c = d.categories[0];
        detections.push({
          label: ((c && c.categoryName) || '').toLowerCase().trim(),
          score: (c && c.score) || 0,
          box: { x: bb.originX, y: bb.originY, w: bb.width, h: bb.height },
        });
      }
      detections.sort((a, b) => b.score - a.score);
      self.postMessage({ type: 'result', detections });
    } catch (err) {
      self.postMessage({ type: 'error', message: (err && err.message) || String(err) });
    } finally {
      msg.bitmap.close();
    }
  }
};
