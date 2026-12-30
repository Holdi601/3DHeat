import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { actionBounds, actionBoundsSteps, cachedActionBounds, computeActionBounds, EVENT_COLUMN, kthSmallest } from './actionFrame';
import type { Dataset } from '../state/types';
import { CANON } from '../data/canonical';

/** A fight of `n` rows round (cx, cz) in a square of `r`, plus `far` rows at an airfield 20 km away. */
function battle(n: number, far: number) {
  const px: number[] = [];
  const py: number[] = [];
  const pz: number[] = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < n; i++) {
    px.push(1000 + (rnd() - 0.5) * 2000);
    py.push(rnd() * 20);
    pz.push(-500 + (rnd() - 0.5) * 2000);
  }
  for (let i = 0; i < far; i++) {
    px.push(21_000 + rnd() * 300);
    py.push(rnd() < 0.5 ? 3000 + rnd() * 2000 : 10);
    pz.push(15_000 + rnd() * 300);
  }
  const b = { minX: Math.min(...px), maxX: Math.max(...px), minY: Math.min(...py), maxY: Math.max(...py), minZ: Math.min(...pz), maxZ: Math.max(...pz) };
  return { px: Float32Array.from(px), py: Float32Array.from(py), pz: Float32Array.from(pz), b };
}

describe('the action box', () => {
  it('frames the fight, not the airfields kilometres away', () => {
    const { px, py, pz, b } = battle(20_000, 1_000);
    const box = computeActionBounds(px, py, pz, px.length, b);
    expect(box.maxX).toBeLessThan(3_000);
    expect(box.minX).toBeLessThan(100);
    expect(box.maxZ).toBeLessThan(1_000);
    // Its height is the fight's, not the aircraft's above the airfield.
    expect(box.maxY).toBeLessThan(100);
  });

  it('lets the fights decide where the data marks them', () => {
    // Most rows are positions at the airfield; the fights are on the ground far from it.
    const { px, py, pz, b } = battle(2_000, 30_000);
    const codes = new Uint32Array(px.length);
    for (let i = 0; i < 2_000; i++) codes[i] = 1;
    const positions = computeActionBounds(px, py, pz, px.length, b);
    expect(positions.minX).toBeGreaterThan(20_000);
    const fights = computeActionBounds(px, py, pz, px.length, b, { codes, fights: new Set([1]) });
    expect(fights.maxX).toBeLessThan(3_000);
  });

  it('keeps the full ground when the data is spread evenly over it', () => {
    const n = 10_000;
    const px = new Float32Array(n);
    const py = new Float32Array(n);
    const pz = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      px[i] = (i % 100) * 10;
      pz[i] = Math.floor(i / 100) * 10;
      py[i] = i === 0 ? 5000 : 1;
    }
    const b = { minX: 0, maxX: 990, minZ: 0, maxZ: 990, minY: 1, maxY: 5000 };
    const box = computeActionBounds(px, py, pz, n, b);
    expect(box.minX).toBe(0);
    expect(box.maxX).toBe(990);
    // A single row far above does not set the height.
    expect(box.maxY).toBeLessThan(20);
  });

  it('answers the bounds for nothing to go on', () => {
    const b = { minX: 0, maxX: 1, minZ: 0, maxZ: 1, minY: 0, maxY: 1 };
    expect(computeActionBounds(new Float32Array(0), new Float32Array(0), new Float32Array(0), 0, b)).toBe(b);
  });

  it('reads the canonical event column', () => {
    expect(EVENT_COLUMN).toBe(CANON.event);
  });
});

describe('the action box on the frame that frames a load', () => {
  it('picks a height as a sort would put it', () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
    for (const n of [1, 2, 3, 10, 1000, 25_001]) {
      for (const kind of ['random', 'few', 'sorted', 'reversed']) {
        const v = Float32Array.from({ length: n }, (_, i) => (kind === 'random' ? rnd() * 100 - 50 : kind === 'few' ? Math.floor(rnd() * 4) : kind === 'sorted' ? i : n - i));
        const sorted = v.slice().sort();
        for (const p of [0, 0.02, 0.5, 0.98, 1]) {
          const k = Math.floor(p * (n - 1));
          expect(kthSmallest(v.slice(), k), `${n} ${kind} ${p}`).toBe(sorted[k]);
        }
        // The second pick among what the first left from its place on, as the box takes its two heights.
        const a = v.slice();
        const lo = Math.floor(0.02 * (n - 1));
        const hi = Math.floor(0.98 * (n - 1));
        expect([kthSmallest(a, lo), kthSmallest(a, hi, lo)]).toEqual([sorted[lo], sorted[hi]]);
      }
    }
  });

  it('reads each position column once, at a stride, a few ten thousand rows of ten million', () => {
    // 250,000 rows read three times over at the stride (each a cache miss) were 30-50 ms of that frame.
    const n = 10_000_000;
    let reads = 0;
    const column = (f: (i: number) => number) =>
      new Proxy({ length: n } as ArrayLike<number>, { get: (t, k) => (k === 'length' ? n : typeof k === 'string' && /^\d+$/.test(k) ? (reads++, f(Number(k))) : Reflect.get(t, k)) });
    const px = column((i) => (i % 997) - 500);
    const py = column((i) => i % 13);
    const pz = column((i) => (i % 991) - 500);
    const box = computeActionBounds(px, py, pz, n, { minX: -500, minY: 0, minZ: -500, maxX: 500, maxY: 13, maxZ: 500 });
    expect(box.maxX).toBeGreaterThan(box.minX);
    expect(reads).toBeLessThanOrEqual(3 * 65_536 + 3);
  });
});

describe('the action box a few milliseconds a frame', () => {
  it('pauses after each slice of rows and comes to the box it gives in one go', () => {
    const n = 3_000_000;
    let reads = 0;
    const column = (f: (i: number) => number) =>
      new Proxy({ length: n } as ArrayLike<number>, { get: (t, k) => (k === 'length' ? n : typeof k === 'string' && /^\d+$/.test(k) ? (reads++, f(Number(k))) : Reflect.get(t, k)) });
    const px = column((i) => (i % 997) - 500);
    const py = column((i) => i % 13);
    const pz = column((i) => (i % 991) - 500);
    const b = { minX: -500, minY: 0, minZ: -500, maxX: 500, maxY: 13, maxZ: 500 };
    const steps = actionBoundsSteps(px, py, pz, n, b);
    let most = 0;
    let pauses = 0;
    let r;
    for (;;) {
      const before = reads;
      r = steps.next();
      most = Math.max(most, reads - before);
      if (r.done) break;
      pauses++;
    }
    expect(pauses).toBeGreaterThan(3);
    // A slice reads its rows' three columns once.
    expect(most).toBeLessThanOrEqual(3 * 8192);
    expect(r.value).toEqual(computeActionBounds(px, py, pz, n, b));
  });

  it('is framed by the engine a slice a frame, not read in one go on the frame a dataset arrives', () => {
    const engine = readFileSync(new URL('./engine.ts', import.meta.url), 'utf8');
    expect(engine).toContain('const fresh = !!s.dataset && !tileRows && !sameData(prevDataset, s.dataset);');
    expect(engine).toContain('s.dataset && (fresh || !cachedActionBounds(s.dataset)) ? { dataset: s.dataset, steps: actionBoundsJob(s.dataset), frame: fresh, stand } : null;');
    expect(engine).toContain('    this.stepFraming(s);');
    expect(engine).not.toContain('actionBounds(s.dataset)');
  });
});

describe('the action box of a dataset made anew over the same rows', () => {
  const rows = (n: number, f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i));
  const n = 200_000;
  const px = rows(n, (i) => (i % 997) - 500);
  const py = rows(n, (i) => i % 13);
  const pz = rows(n, (i) => (i % 991) - 500);
  const bounds = { minX: -500, minY: 0, minZ: -500, maxX: 500, maxY: 13, maxZ: 500 };
  const make = (y: Float32Array = py) => ({ px, py: y, pz, count: n, bounds, attrs: [] }) as unknown as Dataset;

  it('is known at once (its teams lined up anew, a team map switched): no read on its first frame', () => {
    const first = make();
    const box = actionBounds(first);
    expect(cachedActionBounds(make())).toEqual(box);
  });

  it('is worked out again where its heights are not the same rows (the ground fit)', () => {
    actionBounds(make());
    expect(cachedActionBounds(make(rows(n, (i) => 100 + (i % 7))))).toBeNull();
  });
});
