import { describe, expect, it } from 'vitest';
import { decompose } from './decompose';
import { DT, SCENARIOS, framesOf, settled } from './__fixtures__/synthetic';
import type { Point } from './geometry';

/** Run a sequence and return the settled per-channel readings. */
function channels(frames: Point[][]) {
  const tr: number[] = [];
  const ar: number[] = [];
  const thumb: number[] = [];
  for (let i = 1; i < frames.length; i += 1) {
    const d = decompose(frames[i - 1]!, frames[i]!, DT);
    if (!d) continue;
    tr.push(d.translation);
    ar.push(d.articulation);
    thumb.push(d.thumbShare);
  }
  return { translation: settled(tr), articulation: settled(ar), thumbShare: settled(thumb) };
}

describe('hand travel / finger motion decomposition', () => {
  it('whole-hand travel lands in one channel, finger motion in the other', () => {
    const wave = channels(framesOf(SCENARIOS.waving));
    const typing = channels(framesOf(SCENARIOS.typing));

    // Waving: travel dwarfs articulation
    expect(wave.translation).toBeGreaterThan(0.5);
    expect(wave.translation).toBeGreaterThan(wave.articulation * 3);

    // Typing: the palm is still, so travel sits at the noise floor and the signal is all articulation
    expect(typing.translation).toBeLessThan(0.1);
    expect(typing.articulation).toBeGreaterThan(typing.translation * 3);
  });

  it('travel separates far better than articulation (hence no single merged scalar)', () => {
    const still = channels(framesOf(SCENARIOS.still));
    const wave = channels(framesOf(SCENARIOS.waving));
    const typing = channels(framesOf(SCENARIOS.typing));

    // The noise floors differ severalfold: merging into one scalar lets the noisier channel
    // drag down the cleaner one.
    expect(still.articulation).toBeGreaterThan(still.translation * 2);
    expect(wave.translation / still.translation).toBeGreaterThan(15);
    expect(typing.articulation / still.articulation).toBeLessThan(3);
  });

  it('a single badly estimated landmark does not fire (largest residual is dropped)', () => {
    const still = channels(framesOf(SCENARIOS.still));
    const oneBad = channels(framesOf(SCENARIOS.oneBadPoint));
    const threeBad = channels(framesOf(SCENARIOS.threeBadPoints));

    // Without the winsorizing step a single bad landmark produced a 7x+ false reading —
    // this test is the regression guard for that bug.
    expect(oneBad.articulation).toBeLessThan(still.articulation * 1.2);
    expect(threeBad.articulation).toBeLessThan(still.articulation * 1.5);
  });

  it('thumb share rises clearly when only the thumb moves', () => {
    const still = channels(framesOf(SCENARIOS.still));
    const scrolling = channels(framesOf(SCENARIOS.scrolling));
    expect(scrolling.thumbShare).toBeGreaterThan(still.thumbShare);
    expect(scrolling.articulation).toBeGreaterThan(still.articulation);
  });

  it('returns null on degenerate palm landmarks instead of garbage', () => {
    const flat: Point[] = Array.from({ length: 21 }, () => ({ x: 100, y: 100 }));
    expect(decompose(flat, flat, DT)).toBeNull();
    expect(decompose(flat, flat, 0)).toBeNull();
  });
});
