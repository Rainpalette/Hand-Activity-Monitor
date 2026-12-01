import { describe, expect, it } from 'vitest';
import {
  ActivityTracker,
  MotionMeter,
  STATUS,
  StateGate,
  activationThreshold,
  decideMoving,
  decideMovingDecomposed,
  defaultConfig,
  focusRatio,
  formatDuration,
  judge,
} from './activity';
import { DT, SCENARIOS, framesOf, settled } from './__fixtures__/synthetic';
import type { Point } from './geometry';

function runMeter(frames: Point[][], metric: 'percentile' | 'decomposed') {
  const meter = new MotionMeter(defaultConfig.smooth, defaultConfig.percentile, metric);
  meter.setThresholds(defaultConfig.thrTranslation, defaultConfig.thrArticulation);
  const values: number[] = [];
  let t = 0;
  for (const points of frames) {
    t += DT;
    meter.update([{ label: 'Right', points }], t);
    values.push(meter.value);
  }
  return settled(values);
}

describe('MotionMeter', () => {
  it('a percentile keeps a few bad landmarks from inflating the reading', () => {
    const still = runMeter(framesOf(SCENARIOS.still), 'percentile');
    const oneBad = runMeter(framesOf(SCENARIOS.oneBadPoint), 'percentile');
    const threeBad = runMeter(framesOf(SCENARIOS.threeBadPoints), 'percentile');
    // With a mean, three jumping landmarks produce a fake "moving" reading above 1.3
    expect(oneBad).toBeLessThan(still * 1.3);
    expect(threeBad).toBeLessThan(still * 1.3);
  });

  it('in decomposed mode an activation of 1.0 is the decision line', () => {
    const still = runMeter(framesOf(SCENARIOS.still), 'decomposed');
    const wave = runMeter(framesOf(SCENARIOS.waving), 'decomposed');
    expect(still).toBeLessThan(1);
    expect(wave).toBeGreaterThan(1);
  });

  it('takes the max across hands: one moving hand means moving', () => {
    const moving = framesOf(SCENARIOS.waving, 60);
    const stillFrames = framesOf(SCENARIOS.still, 60);
    const meter = new MotionMeter(0.75, 0.75, 'percentile');
    let t = 0;
    for (let i = 0; i < 60; i += 1) {
      t += DT;
      meter.update(
        [
          { label: 'Left', points: stillFrames[i]! },
          { label: 'Right', points: moving[i]! },
        ],
        t,
      );
    }
    const both = meter.value;
    const onlyStill = runMeter(stillFrames, 'percentile');
    expect(both).toBeGreaterThan(onlyStill * 3);
  });

  it('decays naturally when there is nothing to measure, instead of sticking', () => {
    const meter = new MotionMeter(0.5, 0.75, 'percentile');
    const frames = framesOf(SCENARIOS.waving, 60);
    let t = 0;
    for (const points of frames) {
      t += DT;
      meter.update([{ label: 'Right', points }], t);
    }
    const before = meter.value;
    for (let i = 0; i < 10; i += 1) {
      t += DT;
      meter.update([], t);
    }
    expect(meter.value).toBeLessThan(before * 0.1);
  });
});

describe('ActivityTracker', () => {
  it('keeps exact totals while the shares are exponentially weighted and normalized', () => {
    const tracker = new ActivityTracker(1, 0);
    for (let i = 0; i < 10; i += 1) tracker.add('active', 0.1);
    for (let i = 0; i < 10; i += 1) tracker.add('still', 0.1);

    expect(tracker.totals.active).toBeCloseTo(1, 6);
    expect(tracker.totals.still).toBeCloseTo(1, 6);

    const shares = tracker.shares();
    expect(shares.active + shares.still + shares.absent).toBeCloseTo(1, 6);
    // Half-life 1s and the last second was all 'still', so 'still' must weigh more
    expect(shares.still).toBeGreaterThan(shares.active);
  });

  it('a shorter half-life forgets the older state faster', () => {
    const quick = new ActivityTracker(0.5, 0);
    const slow = new ActivityTracker(5, 0);
    for (const tracker of [quick, slow]) {
      for (let i = 0; i < 20; i += 1) tracker.add('active', 0.1);
      for (let i = 0; i < 10; i += 1) tracker.add('still', 0.1);
    }
    expect(quick.shares().active).toBeLessThan(slow.shares().active);
  });

  it('resets everything to zero', () => {
    const tracker = new ActivityTracker(1, 0);
    tracker.add('active', 1);
    tracker.reset(10);
    expect(tracker.totals.active).toBe(0);
    expect(tracker.shares().active).toBe(0);
    expect(tracker.elapsed(12)).toBeCloseTo(2, 6);
  });
});

describe('judge priority order', () => {
  const busy = { active: 0.9, still: 0.1, absent: 0 };

  it('no hand outranks everything', () => {
    expect(judge(busy, 10, 'absent', { phoneHeld: true, calibrated: false }).tone).toBe('absent');
  });

  it('on the phone outranks the active share, and needs no calibration', () => {
    expect(judge(busy, 10, 'active', { phoneHeld: true, calibrated: true }).tone).toBe('phone');
    expect(judge(busy, 10, 'active', { phoneHeld: true, calibrated: false }).tone).toBe('phone');
  });

  it('withholds a verdict until calibrated', () => {
    expect(judge(busy, 10, 'active', { calibrated: false }).tone).toBe('uncalibrated');
  });

  it('says it is still working it out while data is thin', () => {
    expect(judge(busy, 1, 'active', {}).tone).toBe('warmup');
    expect(judge({ active: 0.02, still: 0.02, absent: 0.96 }, 10, 'still', {}).tone).toBe('warmup');
  });

  it('splits the active share into three bands', () => {
    expect(judge({ active: 0.8, still: 0.2, absent: 0 }, 10, 'active', {})).toBe(STATUS.focused);
    expect(judge({ active: 0.3, still: 0.7, absent: 0 }, 10, 'active', {})).toBe(STATUS.partial);
    expect(judge({ active: 0.05, still: 0.95, absent: 0 }, 10, 'still', {})).toBe(STATUS.idle);
  });

  it('the active share only counts hand-visible time', () => {
    // Half the time had no hand, but all hand-visible time was moving -> counts as full
    expect(focusRatio({ active: 0.5, still: 0, absent: 0.5 })).toBeCloseTo(1, 6);
    expect(focusRatio({ active: 0, still: 0, absent: 1 })).toBe(0);
  });
});

describe('hysteresis and minimum dwell', () => {
  it('does not flap at the line, yet still switches on real motion', () => {
    const gate = new StateGate(0);
    let flips = 0;
    let prev = gate.state;
    let t = 0;
    // The reading oscillates +/-0.06 around the threshold for 5 seconds
    for (let i = 0; i < 150; i += 1) {
      t += DT;
      const value = 0.45 + (i % 2 ? 0.06 : -0.06);
      const want = decideMoving(value, 0.45, gate.state === 'active') ? 'active' : 'still';
      const state = gate.update(want, t, 0.5);
      if (state !== prev) {
        flips += 1;
        prev = state;
      }
    }
    // A bare threshold flips 149 times on this input
    expect(flips).toBe(0);

    // Held above the threshold, it switches as soon as the dwell time elapses
    const gate2 = new StateGate(0);
    let t2 = 0;
    let switchedAt = -1;
    for (let i = 0; i < 60; i += 1) {
      t2 += DT;
      const want = decideMoving(1.2, 0.45, gate2.state === 'active') ? 'active' : 'still';
      if (gate2.update(want, t2, 0.5) === 'active' && switchedAt < 0) switchedAt = t2;
    }
    expect(switchedAt).toBeGreaterThan(0.45);
    expect(switchedAt).toBeLessThan(0.7);
  });

  it('the entry line sits above the exit line', () => {
    expect(decideMoving(0.5, 0.45, false)).toBe(false); // 0.5 < 0.45 x 1.15
    expect(decideMoving(0.5, 0.45, true)).toBe(true); // 0.5 > 0.45 x 0.85
  });

  it('"no hand" bypasses the dwell gate and applies immediately', () => {
    const gate = new StateGate(0);
    gate.update('active', 1, 0.5);
    gate.update('active', 2, 0.5);
    expect(gate.update('absent', 2.01, 0.5)).toBe('absent'); // did not wait out 0.5s
    expect(gate.update('active', 2.02, 0.5)).toBe('active'); // and back again immediately
  });

  it('decomposed mode fires if either channel clears its own threshold', () => {
    const cfg = { thrTranslation: 0.35, thrArticulation: 0.85 };
    expect(decideMovingDecomposed(0.5, 0.1, cfg, false)).toBe(true); // travel only
    expect(decideMovingDecomposed(0.1, 1.2, cfg, false)).toBe(true); // fingers only
    expect(decideMovingDecomposed(0.1, 0.1, cfg, false)).toBe(false);
  });

  it('the decomposed decision line is always 1.0', () => {
    expect(activationThreshold({ ...defaultConfig, metric: 'decomposed' })).toBe(1);
    expect(activationThreshold({ ...defaultConfig, metric: 'percentile', threshold: 0.45 })).toBe(0.45);
  });
});

describe('tracking two hands', () => {
  /** Our fixture hand is about 116px across, so 130px apart means "adjacent but separate". */
  const GAP = 130;
  /**
   * Step at the frame rate where this actually bit: 17fps. It matters. A label swap across
   * a 130px gap implies 19 palm widths per second there, which sits *below* MAX_TRACK_SPEED,
   * so the speed guard cannot save us and only correct matching can. At 30fps the same swap
   * implies 34, the guard catches it, and the test would prove nothing.
   */
  const SLOW_DT = 1 / 17;
  const shift = (pts: Point[], dx: number): Point[] => pts.map((p) => ({ x: p.x + dx, y: p.y + dy(0) }));
  const dy = (v: number) => v;

  const runPair = (
    frames: Point[][],
    labelsOf: (i: number) => [string, string],
    offsetOf: (i: number) => number = () => GAP,
  ) => {
    const meter = new MotionMeter(defaultConfig.smooth, defaultConfig.percentile, 'percentile');
    const values: number[] = [];
    let t = 0;
    frames.forEach((pts, i) => {
      t += SLOW_DT;
      const [la, lb] = labelsOf(i);
      meter.update(
        [
          { label: la, points: pts },
          { label: lb, points: shift(pts, offsetOf(i)) },
        ],
        t,
      );
      values.push(meter.value);
    });
    return { value: settled(values), glitches: meter.glitches };
  };

  const stillBaseline = () => {
    const meter = new MotionMeter(defaultConfig.smooth, defaultConfig.percentile, 'percentile');
    const values: number[] = [];
    let t = 0;
    for (const points of framesOf(SCENARIOS.still, 90)) {
      t += DT;
      meter.update([{ label: 'Right', points }], t);
      values.push(meter.value);
    }
    return settled(values);
  };

  it('swapping handedness labels does not read as motion', () => {
    // The bug this guards: identity used to key off MediaPipe's handedness label, which
    // flips between frames when two hands are adjacent. Hand A's old position then got
    // differenced against hand B's new one, reporting the gap *between* the hands as
    // movement — measured at 9.7 palm widths per second while the hands were holding still.
    const frames = framesOf(SCENARIOS.still, 90);
    const swapped = runPair(frames, (i) => (i % 2 ? ['Left', 'Right'] : ['Right', 'Left']));
    expect(swapped.value).toBeLessThan(stillBaseline() * 1.5);
    // Nothing was discarded: proximity matched them correctly, the speed guard never fired.
    expect(swapped.glitches).toBe(0);
  });

  it('two hands sharing one label are still tracked apart', () => {
    // Side-on, the classifier loses the thumb cue and can label both hands the same way.
    const frames = framesOf(SCENARIOS.still, 90);
    const sameLabel = runPair(frames, () => ['Right', 'Right']);
    expect(sameLabel.value).toBeLessThan(stillBaseline() * 1.5);
  });

  it('still reports motion when a hand actually moves', () => {
    const moving = runPair(framesOf(SCENARIOS.waving, 90), () => ['Right', 'Left']);
    expect(moving.value).toBeGreaterThan(stillBaseline() * 3);
  });

  it('discards an impossible jump instead of reporting it as motion', () => {
    // One hand leaving while another enters elsewhere would otherwise be paired up.
    const frames = framesOf(SCENARIOS.still, 10);
    const meter = new MotionMeter(defaultConfig.smooth, defaultConfig.percentile, 'percentile');
    meter.update([{ label: 'Right', points: frames[0]! }], DT);
    meter.update([{ label: 'Right', points: shift(frames[1]!, 5000) }], DT * 2);
    expect(meter.glitches).toBe(1);
    expect(meter.value).toBe(0); // nothing measurable was recorded
  });

  it('counts no glitches during ordinary two-hand use', () => {
    const ordinary = runPair(framesOf(SCENARIOS.typing, 90), () => ['Right', 'Left']);
    expect(ordinary.glitches).toBe(0);
  });
});

describe('formatDuration', () => {
  it('pads to mm:ss', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(65)).toBe('01:05');
    expect(formatDuration(-5)).toBe('00:00');
  });
});
