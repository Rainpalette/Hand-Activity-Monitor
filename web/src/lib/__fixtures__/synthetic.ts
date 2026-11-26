/**
 * Synthetic hand data: deterministic random numbers driving a few scenarios, so tests reproduce.
 *
 * These scenarios all map to real problems hit during development — jitter drowning small
 * motions, a few badly estimated landmarks, whole-hand travel vs finger bending. The parameter
 * values come from measurements; changing them invalidates the conclusions the tests encode.
 */
import { HandLandmarkFilter, defaultOneEuro } from '../oneEuro';
import type { Point } from '../geometry';

export const FRAME_W = 960;
export const FRAME_H = 540;
export const DT = 1 / 30;

/** Linear congruential generator: the same seed always yields the same sequence. */
export function makeRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export interface Scenario {
  /** Landmark jitter amplitude in normalized coordinates (detector noise). */
  jitter?: number;
  /** Whole-hand translation per frame (normalized). */
  driftPerFrame?: number;
  /** These landmarks oscillate back and forth. */
  osc?: { points: number[]; amp: number; hz: number };
  /** These landmarks are "badly estimated": they jump a long way every frame. */
  bad?: number[];
}

/** The 21 landmarks at frame i / time t, in normalized coordinates. */
export function handAt(i: number, t: number, sc: Scenario, rnd: () => number): Point[] {
  const jitter = sc.jitter ?? 0.004;
  const jit = () => (rnd() - 0.5) * 2 * jitter;
  return Array.from({ length: 21 }, (_, k) => {
    let dx = (sc.driftPerFrame ?? 0) * i;
    let dy = 0;
    if (sc.osc && sc.osc.points.includes(k)) {
      dx += sc.osc.amp * Math.sin(2 * Math.PI * sc.osc.hz * t);
      dy += sc.osc.amp * 0.5 * Math.cos(2 * Math.PI * sc.osc.hz * t);
    }
    if (sc.bad?.includes(k)) {
      dx += (rnd() - 0.5) * 0.12;
      dy += (rnd() - 0.5) * 0.12;
    }
    return { x: 0.4 + (k % 5) * 0.03 + dx + jit(), y: 0.4 + Math.floor(k / 5) * 0.03 + dy + jit() };
  });
}

export const toPixels = (pts: Point[]): Point[] =>
  pts.map((p) => ({ x: p.x * FRAME_W, y: p.y * FRAME_H }));

/**
 * Run a sequence through the real pipeline: normalized coordinates -> optional One Euro
 * filtering -> pixels. Returns the pixel landmarks per frame for each test to feed onward.
 */
export function framesOf(sc: Scenario, frames = 150, useFilter = true, seed = 42): Point[][] {
  const rnd = makeRng(seed);
  const filter = new HandLandmarkFilter();
  const out: Point[][] = [];
  let t = 0;
  for (let i = 0; i < frames; i += 1) {
    t += DT;
    const norm = handAt(i, t, sc, rnd);
    out.push(toPixels(useFilter ? filter.apply('Right', norm, t, defaultOneEuro) : norm));
  }
  return out;
}

/** Mean of the last N frames — only the settled reading is meaningful. */
export const settled = (values: number[], tail = 30) => {
  const slice = values.slice(-tail);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
};

/** The standard scenarios. */
export const SCENARIOS = {
  still: {} as Scenario,
  waving: { driftPerFrame: 0.004 } as Scenario,
  typing: { osc: { points: [3, 4, 7, 8, 11, 12, 15, 16, 19, 20], amp: 0.008, hz: 5 } } as Scenario,
  scrolling: { osc: { points: [2, 3, 4], amp: 0.006, hz: 2 } } as Scenario,
  oneBadPoint: { bad: [8] } as Scenario,
  threeBadPoints: { bad: [3, 7, 15] } as Scenario,
};
