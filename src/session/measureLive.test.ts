import { beforeEach, describe, expect, it } from 'vitest';
import { clearLiveRulers, EVERY_MS, KEEP_MS, liveRulers, MAX_POINTS, measureLiveTick, receiveMeasureLive, rulerJson, rulerMetres, STALE_MS, useLiveRulers } from './measureLive';

const P = (x: number, z: number) => ({ x, y: 0, z });

describe('a ruler held up for everyone (user test 2026-12-12, S7)', () => {
  beforeEach(() => clearLiveRulers());

  it('goes out when it changes, a few times a second at most, now and then when it does not, and once when put away', () => {
    const sent: string[] = [];
    const send = (j: string) => sent.push(j);
    measureLiveTick(0, { points: [P(0, 0), P(3, 4)], u: 1 }, send);
    expect(sent.length).toBe(1);
    // Changed, but too soon.
    measureLiveTick(EVERY_MS - 1, { points: [P(0, 0), P(6, 8)], u: 1 }, send);
    expect(sent.length).toBe(1);
    measureLiveTick(EVERY_MS, { points: [P(0, 0), P(6, 8)], u: 1 }, send);
    expect(sent.length).toBe(2);
    // Unchanged: not again until KEEP_MS (inside the others' STALE_MS).
    measureLiveTick(EVERY_MS + 500, { points: [P(0, 0), P(6, 8)], u: 1 }, send);
    expect(sent.length).toBe(2);
    measureLiveTick(EVERY_MS + KEEP_MS, { points: [P(0, 0), P(6, 8)], u: 1 }, send);
    expect(sent.length).toBe(3);
    expect(KEEP_MS).toBeLessThan(STALE_MS / 2);
    // A point alone is no ruler yet; put away: one frame says so, then nothing.
    measureLiveTick(5000, null, send);
    measureLiveTick(5100, null, send);
    expect(sent.length).toBe(4);
    expect(JSON.parse(sent[3])).toEqual({ k: 'meas', e: 1 });
  });

  it('is compact: centimetres, a bounded number of points', () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ x: i * 1.234567, y: 0.000001, z: -i / 3 }));
    const j = JSON.parse(rulerJson({ points: many, u: 1 }));
    expect(j.p.length).toBe(MAX_POINTS * 3);
    expect(j.p[3]).toBe(1.23);
    // The last point is kept (the end of the ruler is where its length is read).
    expect(j.p.slice(-3)).toEqual([616.05, 0, -166.33]);
  });

  it("is shown from the others' frames with its length, in metres by its units, and dropped when put away or gone quiet", () => {
    expect(receiveMeasureLive(5, rulerJson({ points: [P(0, 0), P(30, 40)], u: 1 }), 0)).toBe(true);
    const [[from, r]] = liveRulers(10);
    expect(from).toBe(5);
    expect(rulerMetres(r)).toBe(50);
    // The board's ruler: two world units a metre.
    receiveMeasureLive(6, rulerJson({ points: [P(0, 0), P(0, 20)], u: 2 }), 0);
    expect(rulerMetres(useLiveRulers.getState().rulers.get(6)!)).toBe(10);
    receiveMeasureLive(5, JSON.stringify({ k: 'meas', e: 1 }), 100);
    expect(useLiveRulers.getState().rulers.has(5)).toBe(false);
    expect(liveRulers(STALE_MS + 1).length).toBe(0);
    // Not a ruler's frame: left for the others; a broken one: taken and dropped.
    expect(receiveMeasureLive(7, '{"k":"mdraw","p":[]}')).toBe(false);
    expect(receiveMeasureLive(7, '{"k":"meas","p":[1,2,"x",4,5,6]}')).toBe(true);
    expect(useLiveRulers.getState().rulers.has(7)).toBe(false);
  });
});
