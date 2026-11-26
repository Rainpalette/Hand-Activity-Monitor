// Copy MediaPipe's wasm runtime into public/ so it needs no CDN and works offline.
import { cp, mkdir, access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const dest = resolve(root, 'public/mediapipe/wasm');

try {
  await access(src);
} catch {
  console.error('[copy-wasm] @mediapipe/tasks-vision/wasm not found; run npm install first');
  process.exit(1);
}

await mkdir(dest, { recursive: true });
await cp(src, dest, { recursive: true });
console.log('[copy-wasm] ->', dest);

// The IIFE bundle is loaded by the classic worker via importScripts (see public/phone-worker.js)
const bundleSrc = resolve(root, 'node_modules/@mediapipe/tasks-vision/vision_bundle.js');
const bundleDest = resolve(root, 'public/mediapipe/vision_bundle.js');
await cp(bundleSrc, bundleDest);
console.log('[copy-wasm] ->', bundleDest);
