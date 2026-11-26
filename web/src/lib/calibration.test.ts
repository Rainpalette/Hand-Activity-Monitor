import { describe, expect, it } from 'vitest';
import {
  computeCalibration,
  isClamped,
  percentile,
  thresholdFrom,
} from './calibration';
import type { ChannelSamples } from './calibration';

const fill = (n: number, v: number) => Array.from({ length: n }, () => v);
const channel = (
  name: ChannelSamples['name'],
  label: string,
  noise: number,
  work: number,
  n = 70,
): ChannelSamples => ({ name, label, idle: fill(n, noise), work: fill(n, work) });

// Real numbers from the successful calibration on 2026-11-26
const REAL = {
  translation: { noise: 0.16, noiseHigh: 0.19, work: 0.67 },
  articulation: { noise: 0.33, noiseHigh: 0.4, work: 1.82 },
};

describe('threshold position', () => {
  it('threshold = noise + k * (work - noise)', () => {
    expect(thresholdFrom(REAL.translation, 0.4)).toBeCloseTo(0.36, 2);
    expect(thresholdFrom(REAL.articulation, 0.4)).toBeCloseTo(0.93, 2);
    expect(thresholdFrom(REAL.translation, 0.15)).toBeCloseTo(0.24, 2);
  });

  it('a smaller k means a lower threshold (more sensitive)', () => {
    const high = thresholdFrom(REAL.articulation, 0.5);
    const low = thresholdFrom(REAL.articulation, 0.15);
    expect(low).toBeLessThan(high);
  });

  it('never drops below 1.05x the 99th percentile of idle samples', () => {
    const floor = REAL.translation.noiseHigh * 1.05;
    expect(thresholdFrom(REAL.translation, 0.01)).toBeCloseTo(floor, 2);
    expect(isClamped(REAL.translation, 0.01)).toBe(true);
    expect(isClamped(REAL.translation, 0.4)).toBe(false);
  });

  it('falls back to the noise floor when an older record has no noiseHigh', () => {
    const legacy = { noise: 0.16, work: 0.67 };
    expect(thresholdFrom(legacy, 0.4)).toBeGreaterThan(0.16);
    expect(Number.isFinite(thresholdFrom(legacy, 0))).toBe(true);
  });
});

describe('calibration verdicts', () => {
  it('reports good with per-channel thresholds when separation is wide', () => {
    const r = computeCalibration(
      [
        channel('translation', 'Hand travel', 0.16, 0.67),
        channel('articulation', 'Finger motion', 0.33, 1.82),
      ],
      'decomposed',
      0.75,
      30,
      0.4,
    );
    expect(r.quality).toBe('good');
    expect(r.channels).toHaveLength(2);
    expect(r.channels[0]!.threshold).toBeCloseTo(0.36, 2);
    expect(r.channels[1]!.threshold).toBeCloseTo(0.93, 2);
    expect(r.metric).toBe('decomposed');
    expect(r.message).toContain('Hand travel');
  });

  it('reports weak when separation is thin', () => {
    const r = computeCalibration([channel('motion', 'Motion', 0.2, 0.4)], 'percentile', 0.75, 30);
    expect(r.quality).toBe('weak');
  });

  it('reports bad and points at light or distance when nothing separates', () => {
    const r = computeCalibration([channel('motion', 'Motion', 0.39, 0.4)], 'percentile', 0.75, 30);
    expect(r.quality).toBe('bad');
    expect(r.message).toContain('indistinguishable');
  });

  it('catches a contaminated still phase (working quieter than still)', () => {
    // Hit for real: noise 1.48 against work 0.33, a 0.23x separation, physically impossible
    const r = computeCalibration(
      [
        channel('translation', 'Hand travel', 1.48, 0.33),
        channel('articulation', 'Finger motion', 1.0, 0.78),
      ],
      'decomposed',
      0.75,
      16,
      0.4,
    );
    expect(r.quality).toBe('bad');
    expect(r.message).toContain('hold still');
    expect(r.message).toContain('still phase');
  });

  it('fails outright when there are too few samples', () => {
    const r = computeCalibration([channel('motion', 'Motion', 0.1, 1, 5)], 'percentile', 0.75, 30);
    expect(r.quality).toBe('bad');
    expect(r.message).toContain('Too few samples');
  });

  it('notes a low frame rate in the verdict', () => {
    const low = computeCalibration([channel('motion', 'Motion', 0.16, 0.67)], 'percentile', 0.75, 16);
    const ok = computeCalibration([channel('motion', 'Motion', 0.16, 0.67)], 'percentile', 0.75, 30);
    expect(low.message).toContain('frame rate');
    expect(ok.message).not.toContain('frame rate');
  });
});

describe('percentile helper', () => {
  it('returns the percentile, and 0 for an empty array', () => {
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(percentile([5, 1, 3], 0)).toBe(1);
    expect(percentile([5, 1, 3], 1)).toBe(5);
    expect(percentile([], 0.5)).toBe(0);
  });
});
