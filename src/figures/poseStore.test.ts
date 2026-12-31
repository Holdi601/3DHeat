import { describe, expect, it } from 'vitest';
import { POSE_ROW, POSE_WORDS, type PoseSet } from './clipFigure';
import { BROWSER_ROWS, POSE_ROW_BYTES, POSE_ROWS, PoseStore } from './poseStore';

const set = (rows: number): PoseSet => ({ joints: 3, clips: {}, rows, data: new Uint16Array(rows * POSE_ROW * POSE_WORDS) });
const ROW = POSE_ROW * POSE_WORDS * 2;

describe('pose store', () => {
  it('draws from a set only once all of it is written, a slice a frame', () => {
    const s = new PoseStore(16, () => null);
    const a = set(3);
    expect(s.baseOf(a)).toBe(-1);
    s.uploader(true);
    expect(s.baseOf(a)).toBe(-1);
    expect([...s.next(2 * ROW)].map((x) => [x.y, x.rows, x.data.length])).toEqual([[0, 2, 2 * POSE_ROW * POSE_WORDS]]);
    expect(s.baseOf(a)).toBe(-1);
    expect([...s.next(2 * ROW)].map((x) => [x.y, x.rows])).toEqual([[2, 1]]);
    expect(s.baseOf(a)).toBe(0);
    expect([...s.next()]).toEqual([]);
  });

  it('writes everything again for a new renderer', () => {
    const s = new PoseStore(16, () => null);
    s.uploader(true);
    const a = set(1);
    s.baseOf(a);
    [...s.next()];
    s.uploader(true);
    expect(s.baseOf(a)).toBe(-1);
    expect([...s.next()]).toHaveLength(1);
  });

  it('writes for the last of two renderers, and for the first again once that stops', () => {
    const s = new PoseStore(16);
    const a = set(1);
    const globe = {};
    s.uploader(true);
    s.baseOf(a);
    [...s.next()];
    expect(s.baseOf(a)).toBe(0);
    s.uploader(true, undefined, globe);
    expect([s.writes(), s.writes(globe)]).toEqual([false, true]);
    // Its texture has nothing yet.
    expect(s.baseOf(a)).toBe(-1);
    expect([...s.next()]).toHaveLength(1);
    // The main view's made anew under it: nothing changes for the globe.
    s.uploader(false);
    s.uploader(true);
    expect([s.writes(globe), s.baseOf(a)]).toEqual([true, 0]);
    s.uploader(false, undefined, globe);
    expect([s.writes(), s.baseOf(a)]).toEqual([true, -1]);
    expect([...s.next()]).toHaveLength(1);
    s.uploader(false);
    expect(s.baseOf(a)).toBe(-1);
  });

  it('never takes the place of a set that is drawn, but that of an idle one', () => {
    const s = new PoseStore(4, () => null);
    s.uploader(true);
    const [a, b, c] = [set(2), set(2), set(2)];
    s.baseOf(a);
    s.baseOf(b);
    [...s.next()];
    expect(s.baseOf(c)).toBe(-1);
    for (let i = 0; i < 700; i++) {
      s.baseOf(a);
      [...s.next()];
    }
    s.baseOf(c);
    [...s.next()];
    expect([s.baseOf(a), s.baseOf(c)]).toEqual([0, 2 * POSE_ROW]);
  });
});

describe('pose texture room', () => {
  const sets = (n: number, rows: number) => Array.from({ length: n }, () => set(rows));

  it('without a known room it keeps 1,024 rows: a set past them has no room and keeps its built movement', () => {
    expect(POSE_ROWS).toBe(1024);
    const s = new PoseStore(POSE_ROWS, () => null);
    s.uploader(true);
    const all = sets(6, 200);
    for (const a of all) s.baseOf(a);
    [...s.next(1e9)];
    // Five of 200 rows fit, the sixth does not.
    expect(all.filter((a) => s.baseOf(a) >= 0)).toHaveLength(5);
    expect(s.size).toBe(POSE_ROWS);
  });

  it('a browser grows it to 4,096 rows: the nine heaviest heroes of a match are all drawn from', () => {
    const s = new PoseStore();
    s.uploader(true, 16384);
    // Rows of each hero's set in the pack of 2026-12, the heaviest first.
    const heroes = [558, 490, 484, 426, 398, 397, 372, 365, 353].map(set);
    for (const a of heroes) s.baseOf(a);
    [...s.next(1e12)];
    expect(heroes.every((a) => s.baseOf(a) >= 0)).toBe(true);
    expect(s.size).toBe(BROWSER_ROWS);
    // The renderer made its texture anew without what it held: written again, drawn from once it is all there.
    s.resend();
    expect(s.baseOf(heroes[0])).toBe(-1);
    [...s.next(1e12)];
    expect(s.baseOf(heroes[0])).toBe(0);
  });

  it('the app grows it by the card\'s room: every one of 60 sets of 200 rows is drawn from', () => {
    const asked: number[] = [];
    const s = new PoseStore(POSE_ROWS, (mine) => (asked.push(mine), 1e9));
    s.uploader(true, 16384);
    const all = sets(60, 200);
    for (const a of all) s.baseOf(a);
    [...s.next(1e12)];
    expect(all.every((a) => s.baseOf(a) >= 0)).toBe(true);
    expect(s.size).toBe(16384);
    expect(s.bytes).toBe(16384 * POSE_ROW_BYTES);
    // Asked with what it holds then; within the card's room only.
    const tight = new PoseStore(POSE_ROWS, () => 3000 * POSE_ROW_BYTES);
    tight.uploader(true, 16384);
    for (const a of all) tight.baseOf(a);
    expect(tight.size).toBe(2048);
    // Never past the renderer's longest side.
    const side = new PoseStore(POSE_ROWS, () => 1e12);
    side.uploader(true, 4096);
    for (const a of all) side.baseOf(a);
    expect(side.size).toBe(4096);
    // A renderer that cannot grow (a browser's, after the viewport) starts over at its size.
    side.uploader(true);
    expect(side.size).toBe(POSE_ROWS);
    expect(all.some((a) => side.baseOf(a) >= 0)).toBe(false);
  });
});
