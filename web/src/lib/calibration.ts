/**
 * Guided calibration: a fixed threshold has nothing to do with your camera, lighting or
 * posture, so let the program measure it. First measure the noise floor while still, then
 * the level while actually working, and put the threshold between them.
 *
 * In decomposed mode there are two channels (hand travel / finger motion) whose noise floors
 * differ severalfold, so **each gets its own threshold** — they cannot share one.
 */
import { percentileSorted } from './geometry';
import type { MotionMetric } from './activity';

/** Duration of each phase, in seconds. */
export const PHASE_SECONDS = 6;
/** Lead-in per phase where nothing is sampled, letting the hand and the smoother settle. */
export const SETTLE_SECONDS = 1.5;

export type CalibrationPhase = 'off' | 'idle' | 'work' | 'done' | 'failed';

export type CalibrationQuality = 'good' | 'weak' | 'bad';

export type ChannelName = 'motion' | 'translation' | 'articulation';

export interface ChannelSamples {
  name: ChannelName;
  label: string;
  idle: number[];
  work: number[];
}

export interface ChannelStats {
  name: ChannelName;
  label: string;
  /** Still noise floor (90th percentile of the idle samples — better to overestimate). */
  noise: number;
  /** 99th percentile of the idle samples: a hard floor for the threshold, below which
   *  false positives are guaranteed. */
  noiseHigh: number;
  /** Working level (median of the work samples). */
  work: number;
  /** The resulting threshold. */
  threshold: number;
  /** Separation = work / noise. */
  separation: number;
}

export interface CalibrationResult {
  /** The metric and percentile in effect at calibration time — change them and the noise
   *  floor changes too, so the UI should suggest recalibrating. */
  metric: MotionMetric;
  percentile: number;
  channels: ChannelStats[];
  quality: CalibrationQuality;
  message: string;
  samples: { idle: number; work: number };
}

export interface CalibrationState {
  phase: CalibrationPhase;
  /** Seconds left in the current phase. */
  remain: number;
  /** No hand in frame, so the countdown is paused. */
  waiting: boolean;
  result: CalibrationResult | null;
}

export const idleCalibration: CalibrationState = {
  phase: 'off',
  remain: 0,
  waiting: false,
  result: null,
};

export const PHASE_PROMPT: Record<'idle' | 'work', { title: string; hint: string }> = {
  idle: { title: 'Rest your hand, hold still', hint: 'measuring the noise floor' },
  work: { title: 'Type or write as usual', hint: 'measuring your working level' },
};

export function percentile(values: number[], p: number): number {
  return percentileSorted([...values].sort((a, b) => a - b), p);
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Turn one channel's measurements into a threshold.
 *
 * `factor` picks where the line sits between noise and work; lower is more sensitive.
 * It never goes below 1.05x the 99th percentile of the idle samples — any lower is just
 * trading false positives for sensitivity.
 */
export function thresholdFrom(
  stats: Pick<ChannelStats, 'noise' | 'work'> & { noiseHigh?: number },
  factor: number,
): number {
  const gap = Math.max(stats.work - stats.noise, 0);
  const wanted = stats.noise + factor * gap;
  // Older records have no noiseHigh; fall back to 1.3x the noise floor.
  const floor = (stats.noiseHigh ?? stats.noise * 1.3) * 1.05;
  return round2(Math.min(Math.max(wanted, floor, 0.01), 5));
}

/** Whether the noise floor is already holding the threshold up (lowering factor does nothing). */
export function isClamped(
  stats: Pick<ChannelStats, 'noise' | 'work'> & { noiseHigh?: number },
  factor: number,
): boolean {
  const gap = Math.max(stats.work - stats.noise, 0);
  const floor = (stats.noiseHigh ?? stats.noise * 1.3) * 1.05;
  return stats.noise + factor * gap < floor;
}

function statsOf(ch: ChannelSamples, factor: number): ChannelStats {
  const noise = percentile(ch.idle, 0.9);
  const noiseHigh = percentile(ch.idle, 0.99);
  const work = percentile(ch.work, 0.5);
  const base = { noise: round2(noise), noiseHigh: round2(noiseHigh), work: round2(work) };
  return {
    name: ch.name,
    label: ch.label,
    ...base,
    threshold: thresholdFrom(base, factor),
    separation: work / Math.max(noise, 1e-3),
  };
}

export function computeCalibration(
  channels: ChannelSamples[],
  metric: MotionMetric,
  motionPercentile: number,
  fps = 30,
  thresholdFactor = 0.4,
): CalibrationResult {
  const stats = channels.map((c) => statsOf(c, thresholdFactor));
  const counts = {
    idle: Math.min(...channels.map((c) => c.idle.length)),
    work: Math.min(...channels.map((c) => c.work.length)),
  };
  const enough = counts.idle >= 20 && counts.work >= 20;
  // With several channels, the one that separates best decides pass/fail — one usable
  // channel is enough.
  const best = stats.reduce((a, b) => (b.separation > a.separation ? b : a));

  const detail = stats
    .map((s) => `${s.label} ${s.noise} -> ${s.work} (${s.separation.toFixed(1)}x)`)
    .join('; ');

  // Sanity check: no channel's "work" beats its "still" -> the hand moved during the still
  // phase (seen for real: noise 1.48 against work 0.33, a 0.23x separation, which is
  // physically impossible).
  const idleContaminated = stats.every((s) => s.work <= s.noise);
  const lowFps = fps > 0 && fps < 20;
  const fpsNote = lowFps
    ? ` (also, the frame rate was only ${fps.toFixed(0)}, so displacement estimates are coarser)`
    : '';

  let quality: CalibrationQuality;
  let message: string;
  if (!enough) {
    quality = 'bad';
    message = `Too few samples — keep your hand in frame for the whole calibration.${fpsNote}`;
  } else if (idleContaminated) {
    quality = 'bad';
    message =
      `The "hold still" phase was noisier than the "working" phase (${detail}) — ` +
      `most likely your hand moved during the still phase (reaching for a pen, say). ` +
      `Try again and keep it completely still for the first part.${fpsNote}`;
  } else if (best.separation < 1.5 || best.work - best.noise < 0.02) {
    quality = 'bad';
    message =
      `Still and working are nearly indistinguishable (${detail}). ` +
      `Usually the light is too dim or your hand is too far from the camera.${fpsNote}`;
  } else if (best.separation < 2.5) {
    quality = 'weak';
    message = `Separation is on the low side, so the verdict will wobble: ${detail}.${fpsNote}`;
  } else {
    quality = 'good';
    message = `${detail}. Mostly separated by "${best.label}".${fpsNote}`;
  }

  return { metric, percentile: motionPercentile, channels: stats, quality, message, samples: counts };
}
