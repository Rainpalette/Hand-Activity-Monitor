/**
 * Split one frame of hand motion into "the whole hand moved" and "the fingers moved".
 *
 * Why split: a single displacement-magnitude metric cannot tell writing apart from
 * detector jitter — they are the same order of magnitude (measured: every magnitude-based
 * metric separated them by only ~1.2x). The real discriminator is spatial coherence: jitter points in random
 * directions and cancels when you sum the vectors; real motion moves neighbouring
 * points the same way, so it adds up.
 *
 * How:
 *   1. Fit a 2D similarity transform (rotation + scale + translation) from the 6 palm
 *      landmarks, closed form.
 *   2. Centroid displacement -> translation (also absorbs mild camera shake).
 *   3. Warp the previous frame's finger points by that transform; the residual is
 *      articulation (finger motion with the whole-hand motion removed).
 *
 * The two channels have very different noise floors (measured while still:
 * translation 0.038, articulation 0.122), so **never take max() of the raw values** —
 * that lets the noisier channel drag the cleaner one down. Compare each against its
 * own threshold; see ActivityConfig.thrTranslation / thrArticulation.
 */
import { centroid, distance, palmSize } from './geometry';
import type { Point } from './geometry';

/** Palm landmarks: wrist + thumb CMC + the four finger MCPs. Assumed near-rigid. */
export const PALM_IDX = [0, 1, 5, 9, 13, 17] as const;

/** The landmarks of each finger (excluding the MCP joints). */
export const FINGER_GROUPS = [
  { name: 'thumb', idx: [2, 3, 4] },
  { name: 'index', idx: [6, 7, 8] },
  { name: 'middle', idx: [10, 11, 12] },
  { name: 'ring', idx: [14, 15, 16] },
  { name: 'pinky', idx: [18, 19, 20] },
] as const;

export interface Decomposed {
  /** Whole-hand translation speed (palm widths per second). */
  translation: number;
  /** Finger motion (palm widths per second), with rigid hand motion removed. */
  articulation: number;
  /** Rotation speed (degrees per second). */
  rotation: number;
  /** Per-finger articulation, in FINGER_GROUPS order. */
  fingers: number[];
  /** Thumb's share of all articulation, 0..1. Near 1 with low translation ~ phone scrolling. */
  thumbShare: number;
}

export function decompose(prev: Point[], cur: Point[], dt: number): Decomposed | null {
  if (prev.length !== cur.length || cur.length < 21 || dt <= 0) return null;

  const from = centroid(prev, PALM_IDX);
  const to = centroid(cur, PALM_IDX);

  // Closed form: s*cos(theta) = sum(a.b)/sum(|a|^2), s*sin(theta) = sum(a x b)/sum(|a|^2)
  let numCos = 0;
  let numSin = 0;
  let den = 0;
  for (const i of PALM_IDX) {
    const ax = prev[i]!.x - from.x;
    const ay = prev[i]!.y - from.y;
    const bx = cur[i]!.x - to.x;
    const by = cur[i]!.y - to.y;
    numCos += ax * bx + ay * by;
    numSin += ax * by - ay * bx;
    den += ax * ax + ay * ay;
  }
  if (den < 1e-6) return null; // palm collapsed to a point, the fit is meaningless

  const sc = numCos / den;
  const ss = numSin / den;
  const palm = palmSize(cur);

  const fingers = FINGER_GROUPS.map((g) => {
    const residuals = g.idx.map((i) => {
      const ax = prev[i]!.x - from.x;
      const ay = prev[i]!.y - from.y;
      // Where the previous point should land after the rigid transform
      return {
        x: cur[i]!.x - (to.x + sc * ax - ss * ay),
        y: cur[i]!.y - (to.y + ss * ax + sc * ay),
      };
    });

    // Drop the largest residual before summing: a finger only has 3 landmarks, so one
    // badly estimated point is enough to wreck the vector sum (measured: without this,
    // a single bad landmark produced a 7.4x false reading).
    residuals.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
    const keep = residuals.slice(0, residuals.length - 1);
    let rx = 0;
    let ry = 0;
    for (const r of keep) {
      rx += r.x;
      ry += r.y;
    }
    return Math.hypot(rx, ry) / keep.length / palm / dt;
  });

  const total = fingers.reduce((s, v) => s + v, 0);
  return {
    translation: distance(from, to) / palm / dt,
    // Any finger moving counts, so max() rather than a percentile: a single moving
    // finger (thumb scrolling a phone) would be drowned out by the other four.
    articulation: Math.max(...fingers),
    rotation: (Math.atan2(ss, sc) * 180) / Math.PI / dt,
    fingers,
    thumbShare: total > 1e-9 ? fingers[0]! / total : 0,
  };
}
