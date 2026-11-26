import { describe, expect, it } from 'vitest';
import { PhoneTracker, handBox, isHeld, isPhoneLabel, overlapRatio } from './phone';
import type { Point } from './geometry';

/** One hand: 21 landmarks spread over (300,200)-(420,340). */
const hand: Point[] = Array.from({ length: 21 }, (_, i) => ({
  x: 300 + (i % 5) * 30,
  y: 200 + Math.floor(i / 5) * 35,
}));

const inHand = { x: 330, y: 180, w: 90, h: 180 };
const onDesk = { x: 700, y: 400, w: 90, h: 180 };
const grazing = { x: 415, y: 330, w: 60, h: 120 };

describe('phone-to-hand association', () => {
  it('the bounding box covers every landmark', () => {
    const box = handBox(hand);
    expect(box).toEqual({ x: 300, y: 200, w: 120, h: 140 });
  });

  it('overlap uses intersection over the smaller area, not IoU', () => {
    expect(overlapRatio(inHand, inHand)).toBeCloseTo(1, 6);
    expect(overlapRatio(handBox(hand), onDesk)).toBe(0);
    expect(overlapRatio(handBox(hand), inHand)).toBeGreaterThan(0.5);
  });

  it('only counts a phone in hand, not one lying on the desk', () => {
    expect(isHeld(inHand, hand)).toBe(true);
    expect(isHeld(onDesk, hand)).toBe(false);
    expect(isHeld(grazing, hand)).toBe(false); // only grazes a corner
    expect(isHeld(inHand, [])).toBe(false);
  });

  it('only matches phone labels', () => {
    expect(isPhoneLabel('cell phone')).toBe(true);
    expect(isPhoneLabel('laptop')).toBe(false);
  });
});

describe('PhoneTracker temporal confirmation', () => {
  const sighting = { box: inHand, score: 0.8, label: 'cell phone' };
  const step = 0.4;

  it('needs two detections in a row before it counts as picked up', () => {
    const tracker = new PhoneTracker();
    expect(tracker.update(sighting, step)).toBe(false); // first
    expect(tracker.update(sighting, step * 2)).toBe(true); // second
    expect(tracker.score).toBeCloseTo(0.8, 6);
  });

  it('one missed detection does not release it — the hand often hides the phone', () => {
    const tracker = new PhoneTracker();
    tracker.update(sighting, 0.4);
    tracker.update(sighting, 0.8);
    expect(tracker.update(null, 1.2)).toBe(true);
    expect(tracker.update(sighting, 1.6)).toBe(true);
  });

  it('only counts as put down after 1.5s of nothing', () => {
    const tracker = new PhoneTracker();
    tracker.update(sighting, 0.4);
    tracker.update(sighting, 0.8);
    expect(tracker.update(null, 2.0)).toBe(true); // gone 1.2s, not yet
    expect(tracker.update(null, 2.4)).toBe(false); // gone 1.6s, released
    expect(tracker.box).toBeNull();
  });

  it('reset returns it to the initial state', () => {
    const tracker = new PhoneTracker();
    tracker.update(sighting, 0.4);
    tracker.update(sighting, 0.8);
    tracker.reset();
    expect(tracker.held).toBe(false);
    expect(tracker.update(sighting, 1.2)).toBe(false); // must confirm again
  });
});
