/**
 * One Euro Filter — an adaptive low-pass filter designed for interactive input.
 *
 * The idea: the cutoff frequency follows the speed. When the hand is nearly still
 * (low speed) it filters hard, killing the detector's high-frequency jitter; when
 * the hand really moves (high speed) the cutoff opens up, so it barely adds lag.
 * A fixed low-pass has to choose: either it leaves jitter in, or it drags real motion.
 *
 * Reference: Casiez, Roussel, Vogel (CHI 2012)
 */
import type { Point } from './geometry';

export interface OneEuroParams {
  /** Minimum cutoff (Hz). Sets how hard it filters when still — lower is steadier but mushier. */
  minCutoff: number;
  /** How much speed raises the cutoff. Higher tracks the hand more closely. */
  beta: number;
  /** Cutoff (Hz) for the speed estimate itself. */
  dCutoff: number;
}

/** Applied to MediaPipe's normalized coordinates (0..1), so it is resolution independent. */
export const defaultOneEuro: OneEuroParams = {
  minCutoff: 1.0,
  beta: 4.0,
  dCutoff: 1.0,
};

/** A gap larger than this means tracking broke; reset the filter. */
const MAX_GAP = 0.5;

const alphaOf = (cutoff: number, dt: number) => {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
};

class LowPass {
  private y: number | null = null;

  filter(x: number, alpha: number) {
    this.y = this.y === null ? x : alpha * x + (1 - alpha) * this.y;
    return this.y;
  }

  reset() {
    this.y = null;
  }
}

export class OneEuroFilter {
  private value = new LowPass();
  private speed = new LowPass();
  private prev: number | null = null;

  filter(x: number, dt: number, p: OneEuroParams) {
    const derivative = this.prev === null ? 0 : (x - this.prev) / dt;
    this.prev = x;
    const smoothedSpeed = this.speed.filter(derivative, alphaOf(p.dCutoff, dt));
    const cutoff = p.minCutoff + p.beta * Math.abs(smoothedSpeed);
    return this.value.filter(x, alphaOf(cutoff, dt));
  }

  reset() {
    this.value.reset();
    this.speed.reset();
    this.prev = null;
  }
}

/** One independent filter per hand, per landmark, per axis (21 points x 2 axes). */
export class HandLandmarkFilter {
  private lanes = new Map<string, { x: OneEuroFilter; y: OneEuroFilter }[]>();
  private lastSeen = new Map<string, number>();

  /** @param now seconds */
  apply(label: string, points: Point[], now: number, params: OneEuroParams): Point[] {
    const prevTime = this.lastSeen.get(label);
    this.lastSeen.set(label, now);

    let lane = this.lanes.get(label);
    if (!lane || lane.length !== points.length) {
      lane = points.map(() => ({ x: new OneEuroFilter(), y: new OneEuroFilter() }));
      this.lanes.set(label, lane);
      return points; // no speed estimate on the first frame
    }

    const dt = prevTime === undefined ? MAX_GAP + 1 : now - prevTime;
    if (dt <= 1e-3 || dt > MAX_GAP) {
      lane.forEach((l) => {
        l.x.reset();
        l.y.reset();
      });
      return points;
    }

    return points.map((p, i) => ({
      x: lane![i]!.x.filter(p.x, dt, params),
      y: lane![i]!.y.filter(p.y, dt, params),
    }));
  }

  /** Drop hands that have been gone a while so their stale state is never reused. */
  prune(now: number) {
    for (const [label, t] of [...this.lastSeen]) {
      if (now - t > MAX_GAP) {
        this.lastSeen.delete(label);
        this.lanes.delete(label);
      }
    }
  }

  reset() {
    this.lanes.clear();
    this.lastSeen.clear();
  }
}
