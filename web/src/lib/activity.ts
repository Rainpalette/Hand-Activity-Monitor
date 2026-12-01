/**
 * The decision logic, with no React or DOM dependencies (easy to unit test and port).
 *
 * Two different time scales must stay separate, or the UI feels laggy:
 *   - "is a hand there" is a fact you know this frame -> takes effect immediately
 *     (only a small grace window to bridge detector dropouts)
 *   - "is this person actually working" needs a stretch of time -> exponentially
 *     weighted shares, so recent seconds count more
 *
 * There are two ways to compute motion strength; see MotionMetric.
 */
import { centroid, distance, palmSize, percentileSorted } from './geometry';
import { PALM_IDX, decompose } from './decompose';
import type { Decomposed } from './decompose';

export type { Point } from './geometry';
export { percentileSorted } from './geometry';

import type { Point } from './geometry';

export type HandState = 'active' | 'still' | 'absent';

export interface TrackedHand {
  /** MediaPipe's handedness label, used to match the same hand across frames. */
  label: string;
  /** 21 landmarks, in pixels. */
  points: Point[];
}

/**
 * - `percentile`: a percentile of the 21 per-frame landmark displacements / palm size / dt,
 *   in palm widths per second. Simple, but cannot separate small motions from detector jitter.
 * - `decomposed`: split into "hand travel" and "finger motion", each compared against its
 *   own threshold; the reported strength is how far past its threshold the stronger channel
 *   is (1.0 = exactly at the line). Far better margin on whole-hand motion, and immune to a
 *   single badly estimated landmark.
 */
export type MotionMetric = 'percentile' | 'decomposed';

export interface ActivityConfig {
  /** Which motion-strength algorithm to use. */
  metric: MotionMetric;
  /** Threshold for the percentile metric, in palm widths per second. */
  threshold: number;
  /** decomposed mode: threshold for hand travel. */
  thrTranslation: number;
  /** decomposed mode: threshold for finger motion. */
  thrArticulation: number;
  /**
   * Which percentile of the 21 displacements the percentile metric uses. 0.5 (median) is
   * the most outlier-resistant. Note that raising it does NOT fix "writing is not detected":
   * writing moves the landmarks about as much as detector jitter does, so every
   * magnitude-based metric measured the same ~1.2x separation regardless of percentile.
   */
  percentile: number;
  /**
   * Where the threshold sits between the still noise floor and the working level:
   *   threshold = noise + thresholdFactor * (work - noise)
   * Lower is more sensitive (the line hugs the noise floor, so small motions count, but
   * false positives get likelier). Calibration measures the environment; this number decides
   * how to use that measurement — which is why changing it needs no recalibration.
   *
   * Measured usable ceilings: **writing Chinese <= 0.35** (long pauses between strokes, any
   * higher and it stops tracking), **writing English <= 0.5** (many letters, the hand moves
   * constantly). The default 0.4 is tuned for the English case; drag it to 0.35 to cover Chinese.
   */
  thresholdFactor: number;
  /** Half-life (seconds) of the active share: smaller reacts faster but jumps more. */
  halfLifeSec: number;
  /** Exponential smoothing factor 0..1 for motion strength; higher is steadier but slower. */
  smooth: number;
  /** How long a hand may be missing before it counts as gone (seconds). Only bridges
   *  detector dropouts — do not set it large. */
  absentGrace: number;
  /** Minimum time a moving/still state must hold before it may flip (seconds). */
  minDwell: number;
  /** Whether to run the One Euro filter on the landmarks. */
  filter: boolean;
  /**
   * Which camera to use. 'user' is the front/selfie camera, 'environment' the rear one.
   * On a phone the rear camera is usually what you want for watching your own hands, and
   * it must not be mirrored — mirroring only makes sense for a camera pointed at you.
   */
  facing: 'user' | 'environment';
  /** Whether phone detection is on (costs roughly 13% of the frame budget; see phone.ts). */
  detectPhone: boolean;
  /** Score cutoff for phone detection. The model side is set very low (0.15); this is tunable live. */
  phoneMinScore: number;
  /** Require the phone to be held. Turn it off to only ask "is a phone in frame" — for debugging. */
  phoneRequireHeld: boolean;
}

/**
 * Hysteresis band: entering "moving" needs threshold x 1.15, leaving only needs to drop
 * below threshold x 0.85. A single threshold flaps endlessly near the line.
 */
export const HYSTERESIS = 0.15;

/**
 * Hands are matched to the previous frame by proximity, but a match that implies a speed
 * above this (palm widths per second) is rejected as a tracking glitch rather than reported
 * as motion. Real motion stays far below it: a fast wave is roughly 15.
 *
 * This catches the case proximity alone cannot — one hand leaving the frame while another
 * enters elsewhere on the same frame, which would otherwise be paired up and read as a
 * giant jump.
 */
export const MAX_TRACK_SPEED = 25;

/**
 * These default thresholds are only a **fallback**, not usable values.
 * Measured on real hardware (2026-11-26, a 15.6fps laptop webcam) the still noise floor
 * alone ranged 0.18..1.48 — higher than the earlier synthetic defaults (0.35 / 0.16), which
 * meant a motionless hand read as "moving". That is why the app now **refuses to judge
 * before calibration**; see STATUS.uncalibrated.
 */
export const defaultConfig: ActivityConfig = {
  metric: 'decomposed',
  threshold: 0.45,
  thrTranslation: 0.7,
  thrArticulation: 0.8,
  percentile: 0.75,
  thresholdFactor: 0.4,
  halfLifeSec: 1.0,
  smooth: 0.75,
  absentGrace: 0.3,
  minDwell: 0.5,
  filter: true,
  facing: 'user',
  detectPhone: true,
  phoneMinScore: 0.3,
  phoneRequireHeld: true,
};

/** The deciding threshold: in decomposed mode the strength is already normalized, so it is 1. */
export function activationThreshold(config: ActivityConfig) {
  return config.metric === 'decomposed' ? 1 : config.threshold;
}

export class MotionMeter {
  /**
   * Smoothed motion strength. In percentile mode this is palm widths per second and is the
   * value the decision uses. In decomposed mode it is an activation level (the larger of the
   * two normalized channels, 1 = exactly at threshold) and is **display only** — the decision
   * goes through decideMovingDecomposed, comparing each channel to its own threshold.
   * Reason: collapsing both channels into one scalar makes the still floor the max of the two,
   * dragging the clean channel down with the noisy one (measured: hand travel 25.9x -> 3.7x).
   */
  value = 0;
  /** This frame's raw value. */
  raw = 0;
  /** Smoothed per-channel readings for decomposed mode, in palm widths per second. */
  translation = 0;
  articulation = 0;
  rotation = 0;
  thumbShare = 0;

  /**
   * How many frames were discarded because the matched displacement was impossible.
   * Sitting above zero means hand tracking is breaking up (two hands too close, heavy
   * occlusion), not that the person is moving.
   */
  glitches = 0;

  private smooth: number;
  private percentile: number;
  private metric: MotionMetric;
  private thrT = 0.35;
  private thrA = 0.16;
  private prev: { points: Point[]; t: number; at: Point }[] = [];

  constructor(smooth: number, percentile = 0.75, metric: MotionMetric = 'decomposed') {
    this.smooth = smooth;
    this.percentile = percentile;
    this.metric = metric;
  }

  setSmooth(smooth: number) {
    this.smooth = smooth;
  }

  setPercentile(percentile: number) {
    this.percentile = percentile;
  }

  setMetric(metric: MotionMetric) {
    this.metric = metric;
  }

  setThresholds(translation: number, articulation: number) {
    this.thrT = Math.max(translation, 1e-6);
    this.thrA = Math.max(articulation, 1e-6);
  }

  /** @param now seconds */
  update(hands: TrackedHand[], now: number): number {
    const scored: { strength: number; parts: Decomposed | null }[] = [];
    const current = hands.map((hand) => ({ hand, at: centroid(hand.points, PALM_IDX) }));

    /**
     * Match each hand to one from the previous frame by palm-centroid proximity.
     *
     * Identity used to key off MediaPipe's handedness label, which breaks exactly when two
     * hands are adjacent: the classifier flips Left/Right between frames (and side-on it
     * loses the thumb cue it relies on), so hand A's old position got differenced against
     * hand B's new one. That reads as the distance *between* the hands — measured at 17fps
     * with hands one palm apart, a noise floor of 9.7 palm widths per second while holding
     * still. Proximity cannot swap like that: a hand does not travel to where the other one
     * was within a single frame.
     *
     * Greedy over the sorted pairs is exact for the two-hand case and good enough beyond it.
     */
    const pairs: { pi: number; ci: number; d: number }[] = [];
    for (let pi = 0; pi < this.prev.length; pi += 1) {
      for (let ci = 0; ci < current.length; ci += 1) {
        pairs.push({ pi, ci, d: distance(this.prev[pi]!.at, current[ci]!.at) });
      }
    }
    pairs.sort((a, b) => a.d - b.d);
    const matchOf = new Array<number>(current.length).fill(-1);
    const takenPrev = new Set<number>();
    const takenCur = new Set<number>();
    for (const pair of pairs) {
      if (takenPrev.has(pair.pi) || takenCur.has(pair.ci)) continue;
      takenPrev.add(pair.pi);
      takenCur.add(pair.ci);
      matchOf[pair.ci] = pair.pi;
    }

    for (let ci = 0; ci < current.length; ci += 1) {
      const hand = current[ci]!.hand;
      const prev = matchOf[ci] >= 0 ? this.prev[matchOf[ci]!] : undefined;
      if (!prev || prev.points.length !== hand.points.length) continue;

      const dt = now - prev.t;
      if (dt <= 1e-3 || dt > 0.5) continue; // too long a gap, the displacement is not trustworthy

      // A match this fast is tracking breaking up, not a person moving
      if (distance(prev.at, current[ci]!.at) / palmSize(hand.points) / dt > MAX_TRACK_SPEED) {
        this.glitches += 1;
        continue;
      }

      if (this.metric === 'decomposed') {
        const parts = decompose(prev.points, hand.points, dt);
        if (!parts) continue;
        // Each channel against its own threshold, then take the larger ratio. Their noise
        // floors differ, so comparing raw values would let the noisier channel hold the
        // cleaner one back (measured: hand travel drops from 25.9x to 3.7x).
        const strength = Math.max(parts.translation / this.thrT, parts.articulation / this.thrA);
        scored.push({ strength, parts });
      } else {
        const deltas: number[] = [];
        for (let i = 0; i < hand.points.length; i += 1) {
          deltas.push(distance(hand.points[i]!, prev.points[i]!));
        }
        deltas.sort((a, b) => a - b);
        const displacement = percentileSorted(deltas, this.percentile);
        scored.push({ strength: displacement / palmSize(hand.points) / dt, parts: null });
      }
    }

    // Only hands seen this frame carry history forward; one that vanishes loses its past,
    // so it cannot be differenced against a stale position when it returns.
    this.prev = current.map((c) => ({ points: c.hand.points, t: now, at: c.at }));

    const s = this.smooth;
    if (scored.length) {
      // Max across hands: if any hand is moving, the person is moving.
      const best = scored.reduce((a, b) => (b.strength > a.strength ? b : a));
      this.raw = best.strength;
      this.value = s * this.value + (1 - s) * this.raw;
      if (best.parts) {
        this.translation = s * this.translation + (1 - s) * best.parts.translation;
        this.articulation = s * this.articulation + (1 - s) * best.parts.articulation;
        this.rotation = best.parts.rotation;
        this.thumbShare = best.parts.thumbShare;
      }
    } else {
      this.raw = 0;
      this.value *= s; // decay naturally when there is nothing to measure
      this.translation *= s;
      this.articulation *= s;
    }
    return this.raw;
  }

  reset() {
    this.prev = [];
    this.glitches = 0;
    this.value = 0;
    this.raw = 0;
    this.translation = 0;
    this.articulation = 0;
    this.rotation = 0;
    this.thumbShare = 0;
  }
}

export interface Shares {
  active: number;
  still: number;
  absent: number;
}

/**
 * Time share per state, exponentially weighted — recent seconds weigh more, older ones decay.
 *
 * Better than a fixed-length sliding window in two ways: it reacts faster (tunable half-life,
 * no waiting for a whole window to turn over), and there is no step change when an old sample
 * falls out of the window. Session totals are still summed exactly.
 */
export class ActivityTracker {
  /** Exact per-state session totals in seconds (never decayed). */
  totals: Record<HandState, number> = { active: 0, still: 0, absent: 0 };

  private weights: Record<HandState, number> = { active: 0, still: 0, absent: 0 };
  private halfLife: number;
  private startedAt: number;

  constructor(halfLifeSec: number, now: number) {
    this.halfLife = Math.max(halfLifeSec, 0.1);
    this.startedAt = now;
  }

  setHalfLife(halfLifeSec: number) {
    this.halfLife = Math.max(halfLifeSec, 0.1);
  }

  add(state: HandState, dt: number) {
    this.totals[state] += dt;
    const decay = Math.pow(0.5, dt / this.halfLife);
    this.weights.active *= decay;
    this.weights.still *= decay;
    this.weights.absent *= decay;
    this.weights[state] += dt;
  }

  shares(): Shares {
    const { active, still, absent } = this.weights;
    const total = active + still + absent;
    if (total <= 0) return { active: 0, still: 0, absent: 0 };
    return { active: active / total, still: still / total, absent: absent / total };
  }

  elapsed(now: number) {
    return Math.max(now - this.startedAt, 0);
  }

  reset(now: number) {
    this.weights = { active: 0, still: 0, absent: 0 };
    this.totals = { active: 0, still: 0, absent: 0 };
    this.startedAt = now;
  }
}

export type StatusTone =
  | 'focused'
  | 'partial'
  | 'idle'
  | 'absent'
  | 'warmup'
  | 'uncalibrated'
  | 'phone';

export interface Status {
  tone: StatusTone;
  label: string;
  hint: string;
  color: string;
}

export const STATUS: Record<StatusTone, Status> = {
  focused: { tone: 'focused', label: 'Working', hint: 'hand keeps moving', color: '#4ade80' },
  partial: { tone: 'partial', label: 'On and off', hint: 'moves, then pauses', color: '#fbbf24' },
  idle: { tone: 'idle', label: 'Hand idle', hint: 'in frame but barely moving', color: '#f87171' },
  absent: { tone: 'absent', label: 'No hand', hint: 'no hand in frame', color: '#94a3b8' },
  warmup: { tone: 'warmup', label: 'Working it out…', hint: 'needs a bit more data', color: '#cbd5e1' },
  uncalibrated: {
    tone: 'uncalibrated',
    label: 'Calibrate first',
    hint: 'default thresholds are unreliable',
    color: '#60a5fa',
  },
  phone: { tone: 'phone', label: 'On the phone', hint: 'holding a phone', color: '#fb923c' },
};

/** Share of time spent moving, counting only the time a hand was actually visible. */
export function focusRatio(shares: Shares) {
  const seen = shares.active + shares.still;
  return seen <= 0 ? 0 : shares.active / seen;
}

export interface JudgeContext {
  /** Whether the current metric has been calibrated. Without calibration we report nothing —
   *  thresholds are environment specific, and judging off fallback defaults just produces
   *  wrong answers (learned the hard way). */
  calibrated?: boolean;
  /** A phone is being held. A moving hand is not the same as working — this was the biggest hole. */
  phoneHeld?: boolean;
  warmup?: number;
}

/**
 * @param live this frame's immediate state; when 'absent' it reports "no hand" right away
 *   instead of waiting for the shares to shift.
 *
 * Priority: no hand > on the phone > not calibrated > not enough data > the active share.
 * Phone detection does **not** depend on calibration (it looks at an object, not a motion
 * amount), which is why it ranks above the uncalibrated state.
 */
export function judge(
  shares: Shares,
  elapsed: number,
  live: HandState,
  context: JudgeContext = {},
): Status {
  const { calibrated = true, phoneHeld = false, warmup = 3 } = context;
  if (live === 'absent') return STATUS.absent;
  if (phoneHeld) return STATUS.phone;
  if (!calibrated) return STATUS.uncalibrated;
  if (elapsed < warmup) return STATUS.warmup;
  // The hand just came back; too little valid data to draw a conclusion yet.
  if (shares.active + shares.still < 0.1) return STATUS.warmup;

  const ratio = focusRatio(shares);
  if (ratio >= 0.5) return STATUS.focused;
  if (ratio >= 0.2) return STATUS.partial;
  return STATUS.idle;
}

/**
 * The decomposed-mode decision: each channel against **its own** threshold, moving if either
 * one is over.
 *
 * The two channels cannot be merged into one scalar first — that makes the still floor the
 * max of the two, so the low-noise channel (hand travel: 0.038 still vs 0.984 waving) gets
 * dragged down by the noisy one (finger motion: 0.122 still).
 */
export function decideMovingDecomposed(
  translation: number,
  articulation: number,
  config: Pick<ActivityConfig, 'thrTranslation' | 'thrArticulation'>,
  wasActive: boolean,
) {
  const k = wasActive ? 1 - HYSTERESIS : 1 + HYSTERESIS;
  return translation >= config.thrTranslation * k || articulation >= config.thrArticulation * k;
}

/** Instantaneous decision with hysteresis: a lower exit line while already active. */
export function decideMoving(value: number, threshold: number, wasActive: boolean) {
  const bound = threshold * (wasActive ? 1 - HYSTERESIS : 1 + HYSTERESIS);
  return value >= bound;
}

/**
 * Minimum dwell gate: a moving/still flip has to hold for minDwell seconds first.
 * "No hand" is exempt — that already waited out absentGrace, and delaying it further
 * is exactly what made the UI feel slow.
 */
export class StateGate {
  state: HandState = 'still';
  private since: number;

  constructor(now: number) {
    this.since = now;
  }

  update(desired: HandState, now: number, minDwell: number): HandState {
    const instant = desired === 'absent' || this.state === 'absent';
    if (desired !== this.state && (instant || now - this.since >= minDwell)) {
      this.state = desired;
      this.since = now;
    }
    return this.state;
  }

  reset(now: number) {
    this.state = 'still';
    this.since = now;
  }
}

export function formatDuration(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
