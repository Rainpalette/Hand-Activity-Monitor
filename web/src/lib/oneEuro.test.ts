import { describe, expect, it } from 'vitest';
import { HandLandmarkFilter, OneEuroFilter, defaultOneEuro } from './oneEuro';
import { DT, SCENARIOS, framesOf, settled } from './__fixtures__/synthetic';
import { MotionMeter } from './activity';

/** Run a sequence with the percentile metric and return the settled motion strength. */
const strengthOf = (frames: ReturnType<typeof framesOf>) => {
  const meter = new MotionMeter(0.75, 0.75, 'percentile');
  const values: number[] = [];
  let t = 0;
  for (const points of frames) {
    t += DT;
    meter.update([{ label: 'Right', points }], t);
    values.push(meter.value);
  }
  return settled(values);
};

describe('One Euro filter', () => {
  it('opens up the gap between still and moving by an order of magnitude', () => {
    const stillRaw = strengthOf(framesOf(SCENARIOS.still, 150, false));
    const stillFiltered = strengthOf(framesOf(SCENARIOS.still, 150, true));
    const workRaw = strengthOf(framesOf(SCENARIOS.waving, 150, false));
    const workFiltered = strengthOf(framesOf(SCENARIOS.waving, 150, true));

    // Unfiltered, a motionless hand already reads around 1.1 — above any sane threshold,
    // i.e. "moving" forever. This was the root cause of the original "it doesn't work".
    expect(stillRaw).toBeGreaterThan(0.8);
    expect(stillFiltered).toBeLessThan(0.25);

    // Real motion loses some amplitude (~30% on this synthetic data), far less than the
    // noise that gets removed.
    expect(workFiltered).toBeGreaterThan(workRaw * 0.6);

    // The number that matters: separation goes from under 2x to over 6x.
    expect(workRaw / stillRaw).toBeLessThan(2);
    expect(workFiltered / stillFiltered).toBeGreaterThan(6);
  });

  it('resets after a long gap instead of differencing against stale state', () => {
    const filter = new HandLandmarkFilter();
    filter.apply('Right', [{ x: 0.5, y: 0.5 }], 1.0, defaultOneEuro);
    filter.apply('Right', [{ x: 0.51, y: 0.5 }], 1.0 + DT, defaultOneEuro);
    // Two seconds later: return the input as-is, do not blend with a 2s-old position.
    const after = filter.apply('Right', [{ x: 0.8, y: 0.5 }], 3.0, defaultOneEuro);
    expect(after[0]!.x).toBeCloseTo(0.8, 6);
  });

  it('tracks faster motion more closely (hard filtering only at low speed)', () => {
    const slow = new OneEuroFilter();
    const fast = new OneEuroFilter();
    let slowOut = 0;
    let fastOut = 0;
    for (let i = 0; i < 30; i += 1) {
      slowOut = slow.filter(i * 0.001, DT, defaultOneEuro);
      fastOut = fast.filter(i * 0.05, DT, defaultOneEuro);
    }
    // Follow ratio = output / input; the fast ramp should track more closely.
    expect(fastOut / (29 * 0.05)).toBeGreaterThan(slowOut / (29 * 0.001));
  });
});
