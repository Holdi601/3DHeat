import { describe, expect, it } from 'vitest';
import { PLACE_WGSL } from './shader';
import { firstTrailRoom, nextTolerance, nextTrailRoom, TrailRoom, trailPieces, trailPieceSeconds, TRAIL_PART, TRAIL_STEP_KEYS, TRAIL_TOLERANCE_PX, type TrailKey } from './trailWalk';

/** A track of `n` keys, `hz` a second, up to the playhead at 0. */
const track = (n: number, hz: number, at: (t: number) => [number, number, number], gaps: number[] = []) => ({
  keyAt: (j: number): TrailKey => {
    if (j < 0 || j >= n) throw new Error(`key ${j} of ${n}`);
    const t = (j - n + 1) / hz;
    return [...at(t), t];
  },
  gapAfter: (j: number) => gaps.includes(j),
  first: 0,
});
const dist = (p: TrailKey, a: TrailKey, b: TrailKey) => {
  const d = [0, 1, 2].map((i) => b[i] - a[i]);
  const l = d.reduce((s, v) => s + v * v, 0);
  const s = l ? Math.min(1, Math.max(0, [0, 1, 2].reduce((v, i) => v + (p[i] - a[i]) * d[i], 0) / l)) : 0;
  return Math.hypot(...[0, 1, 2].map((i) => p[i] - a[i] - d[i] * s));
};
/** The farthest any key of the window is off the drawn line, pixels of `px`. */
const farthest = (tr: ReturnType<typeof track>, n: number, w: number, pieces: [TrailKey, TrailKey][], px: number) => {
  let worst = 0;
  for (let j = 0; j < n; j++) {
    const p = tr.keyAt(j);
    if (p[3] < -w) continue;
    worst = Math.max(worst, Math.min(...pieces.filter(([a, b]) => p[3] <= a[3] + 1e-9 && p[3] >= b[3] - 1e-9).map(([a, b]) => dist(p, a, b))) / px);
  }
  return worst;
};

const paths: Record<string, (t: number) => [number, number, number]> = {
  'a tank in a straight line': (t) => [t * 10, 0, 0],
  'an aircraft in a hard turn': (t) => [400 * Math.cos(t / 2), 20 * t, 400 * Math.sin(t / 2)],
  'a tank round a street corner': (t) => (t < -4 ? [-(t + 4) * 9, 0, 0] : [0, 0, (t + 4) * 9]),
  'back the way it came': (t) => [Math.abs(t + 3) * 8, 0, 0],
  'a player strafing left and right': (t) => [0, 0, 1.5 * Math.asin(Math.sin(t * 8))],
};

describe('a trail back along its keys', () => {
  for (const [name, at] of Object.entries(paths))
    for (const [w, hz] of [[8, 23], [8, 1], [300, 16]] as const)
      it(`${name}: ${w} s at ${hz} samples a second is all there, no corner cut`, () => {
        const n = Math.ceil(w * hz * 1.5);
        const tr = track(n, hz, at);
        for (const px of [0.05, 0.5, 4]) {
          const pieces = trailPieces(tr, tr.keyAt(n - 1), n - 1, w, 0, () => px);
          // The whole length, one piece after the other.
          expect(Math.min(...pieces.map(([, b]) => b[3]))).toBeLessThanOrEqual(-w);
          for (let i = 1; i < pieces.length; i++) expect(pieces[i][0]).toEqual(pieces[i - 1][1]);
          // At five minutes of trail what turns back on the spot may lose the last metre of it.
          expect(farthest(tr, n, w, pieces, px)).toBeLessThan(Math.max(2 * TRAIL_TOLERANCE_PX, w > 125 ? 1.3 / px : 0));
          for (const [a, b] of pieces) expect(a[3] - b[3]).toBeLessThanOrEqual(Math.max(trailPieceSeconds(w), 1 / hz) + 1e-9);
        }
      });

  it('gives a turning aircraft close by more pieces than 48, and a straight one far off few', () => {
    const turn = track(400, 40, paths['an aircraft in a hard turn']);
    expect(trailPieces(turn, turn.keyAt(399), 399, 8, 0, () => 0.01).length).toBeGreaterThan(48);
    const line = track(400, 40, paths['a tank in a straight line']);
    expect(trailPieces(line, line.keyAt(399), 399, 8, 0, () => 1).length).toBeLessThan(30);
  });

  it('a parked tank whose samples wobble costs less than looking at every key, and draws nothing', () => {
    const tr = track(400, 16, (t) => [0.05 * Math.sin(t * 40), 0, 0]);
    const reads = { n: 0 };
    expect(trailPieces(tr, tr.keyAt(399), 399, 8, 1, () => 0.05, TRAIL_TOLERANCE_PX, reads)).toEqual([]);
    expect(reads.n).toBeLessThan(8 * 16 * 1.5);
  });

  it('ends at a gap in the samples and never goes over one', () => {
    const tr = track(200, 20, paths['a tank in a straight line'], [150]);
    const pieces = trailPieces(tr, tr.keyAt(199), 199, 8, 0, () => 100);
    expect(pieces[pieces.length - 1][1]).toEqual(tr.keyAt(151));
  });

  it('is the walk the place shader does', () => {
    expect(PLACE_WGSL).toContain('fn trailStep(');
    expect(PLACE_WGSL).toContain(`array<vec4<f32>, ${TRAIL_PART * 2}>`);
    expect(PLACE_WGSL).toContain(`min(s * 2u, ${TRAIL_STEP_KEYS}u)`);
    // No fixed number of pieces a unit.
    expect(PLACE_WGSL).not.toMatch(/segs >= /);
  });
});

describe('the room for the trails', () => {
  it('starts small, grows before it is full, and is given back', () => {
    const most = 4_000_000;
    const first = firstTrailRoom(4293, most);
    // 43 battles: 9 MB instead of 128.
    expect(first * 32).toBeLessThan(10e6);
    expect(nextTrailRoom(first, first * 0.5, first, most)).toBe(first);
    const more = nextTrailRoom(first, first * 2, first, most);
    expect(more).toBe(first * 3);
    expect(nextTrailRoom(more, first * 2, first, most)).toBe(more);
    expect(nextTrailRoom(3e6, 1000, first, most)).toBe(first);
    expect(nextTrailRoom(first, 1e9, first, most)).toBe(most);
  });
  it('a card without room keeps the buffer it has, and the trails get coarser instead of missing', () => {
    const r = new TrailRoom(1000, 4e6);
    const had = r.room;
    r.needed(had * 2);
    expect(r.want).toBe(had * 3);
    r.refused();
    expect(r.want).toBe(had);
    r.needed(had * 2);
    expect(r.want).toBe(had);
    expect(r.tolerance).toBeGreaterThan(TRAIL_TOLERANCE_PX);
    r.needed(100);
    expect(r.tolerance).toBe(TRAIL_TOLERANCE_PX);
  });
  it('where the biggest buffer is too small, trails get coarser until they fit, and finer again', () => {
    let tol = TRAIL_TOLERANCE_PX;
    // Twice the tolerance, two thirds of the pieces.
    const need = () => 12e6 * (2 / 3) ** Math.log2(tol / TRAIL_TOLERANCE_PX);
    for (let i = 0; i < 20; i++) tol = nextTolerance(tol, need(), 4e6);
    expect(need()).toBeLessThanOrEqual(4e6);
    const held = tol;
    expect(nextTolerance(tol, need(), 4e6)).toBe(held);
    for (let i = 0; i < 20; i++) tol = nextTolerance(tol, 1000, 4e6);
    expect(tol).toBe(TRAIL_TOLERANCE_PX);
  });
});
