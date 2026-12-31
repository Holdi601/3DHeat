import { expect, it } from 'vitest';
import { rng } from './cqb/model';
import { clusters } from './story';

/** The rule as it reads: the point with the most others around it takes them out, the first of equals, and so on. */
function plain(items: [number, number][], near: number, min: number): number[][] {
  let left = items.map((_, i) => i);
  const out: number[][] = [];
  for (;;) {
    let best: number[] = [];
    for (const i of left) {
      const members = left.filter((j) => Math.hypot(items[i][0] - items[j][0], items[i][1] - items[j][1]) <= near);
      if (members.length > best.length) best = members;
    }
    if (!best.length || best.length < min) return out;
    out.push(best);
    left = left.filter((i) => !best.includes(i));
  }
}

it('finds the clusters the plain way finds, each point counted once', () => {
  const r = rng(3);
  for (let run = 0; run < 20; run++) {
    const points = Array.from({ length: 20 + run * 8 }, (): [number, number] => [Math.floor(r() * 40), Math.floor(r() * 40)]);
    if (run % 3 === 0) points[4] = [NaN, 3];
    const items = points.map((p, i) => ({ p, i }));
    for (const min of [1, 3]) expect(clusters(items, (t) => t.p, 5, min).map((c) => c.map((t) => t.i))).toEqual(plain(points, 5, min));
  }
});
