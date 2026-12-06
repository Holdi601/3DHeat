import { describe, expect, it } from 'vitest';
import { KeptPoints, MAX_KEPT, POINT_BYTES_PER_FRAME, RUN_FLOATS, colourRuns, samePoints, splitArray } from './keptArrays';

/** `n` vertices in bands of `band` vertices a colour, seven floats each; `shift` moves the points. */
function marks(n: number, band: number, colour = (b: number) => [b % 2, 0.5, 1 - (b % 2), 0.85], shift = 0): Float32Array {
  const d = new Float32Array(n * 7);
  for (let v = 0; v < n; v++) {
    d.set([v * 0.5 + shift, Math.sin(v), v % 13, ...colour(Math.floor(v / band))], v * 7);
  }
  return d;
}

describe('kept arrays', () => {
  it('splits an array into its points and colour runs, keyed by the points', () => {
    const a = marks(600, 60);
    const s = splitArray(a, 600)!;
    expect(s.xyz.length).toBe(1800);
    expect(s.runs.length / RUN_FLOATS).toBe(10);
    expect(s.runs[0]).toBe(60);
    // Other colours, the same points: the same key. Other points: another.
    const recoloured = marks(600, 60, (b) => [0.2, 0.3, b % 3, 0.3]);
    expect(splitArray(recoloured, 600)!.key).toBe(s.key);
    expect(splitArray(marks(600, 60, undefined, 1), 600)!.key).not.toBe(s.key);
    expect(samePoints(a, recoloured, 600)).toBe(true);
    expect(samePoints(a, marks(600, 60, undefined, 1), 600)).toBe(false);
    expect(Array.from(colourRuns(a, 600))).toEqual(Array.from(s.runs));
    // A colour a vertex: not worth splitting.
    expect(
      splitArray(
        marks(600, 1, (b) => [b / 600, 0, 0, 1]),
        600,
      ),
    ).toBeNull();
  });

  it('sends the points once, in slices, and the colours alone after', () => {
    const kept = new KeptPoints();
    kept.reset();
    // A battle's ground marks: ~1.6 M vertices, 45 MB whole.
    const n = 1_632_000;
    const ground = marks(n, 96);
    const s = splitArray(ground, n)!;
    kept.want(s, new Set([s.key]));
    let first = kept.take();
    expect(first.clear).toBe(true);
    let sent = 0;
    let frames = 0;
    for (let f = first; f.parts.length; f = kept.take(), frames++) {
      for (const p of f.parts) {
        expect(p.first).toBe(sent);
        sent += p.xyz.length / 3;
      }
      expect(f.parts.reduce((a, p) => a + p.xyz.byteLength, 0)).toBeLessThanOrEqual(POINT_BYTES_PER_FRAME);
      first = f;
    }
    expect(sent).toBe(n);
    expect(kept.complete(s.key)).toBe(true);
    // 19.6 MB of points over ~10 frames, never more than 2 MB in one.
    expect(frames).toBe(Math.ceil((n * 12) / POINT_BYTES_PER_FRAME));
    // The same battle in other colours (a seek into another battle, a zone's owner): only the runs go, a few KB.
    const runs = colourRuns(
      marks(n, 96, (b) => [0.9, 0.1, b % 2, 0.85]),
      n,
    );
    expect(runs.byteLength).toBeLessThan(n * 28 * 0.01);
    kept.want(s, new Set([s.key]));
    expect(kept.take().parts.length).toBe(0);
  });

  it('lets the oldest set not in use go, and says so', () => {
    const kept = new KeptPoints();
    const sets = Array.from({ length: MAX_KEPT + 2 }, (_, i) => splitArray(marks(100, 10, undefined, i), 100)!);
    for (const s of sets.slice(0, MAX_KEPT)) kept.want(s, new Set([s.key]));
    kept.take();
    // The first set still drawn: the second goes instead.
    kept.want(sets[MAX_KEPT], new Set([sets[MAX_KEPT].key, sets[0].key]));
    const t = kept.take();
    expect(t.drops).toEqual([[sets[1].lo, sets[1].hi]]);
    expect(kept.size).toBe(MAX_KEPT);
    expect(t.parts.map((p) => p.lo)).toEqual([sets[MAX_KEPT].lo]);
  });
});
