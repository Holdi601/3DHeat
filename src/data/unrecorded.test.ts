import { expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { sourceFiles } from '../../tools/source-files.mjs';

/**
 * Units whose places stop being recorded long before their rows do (dead or arrested for the rest of the round, out of
 * sight): every exported function that reads a whole recording, run on two of them. One that walks back or on over the
 * rows without a place at every row takes the square of them: following such a person stood the page still for twenty
 * seconds (`windowSlope`, 2026-12-31).
 */

/** Three units, `per` rows each at 120 a second, placed for the first fifth; `spoken`: only words said after it. */
const make = (per: number, spoken: boolean): Dataset => {
  const P = 3, n = per * P;
  const cat = (name: string, labels: string[], f: (r: number, k: number, p: number) => number) => ({ name, kind: 'category', categories: labels, data: Uint32Array.from({ length: n }, (_, r) => f(r, Math.floor(r / P), r % P)), min: 0, max: labels.length - 1 });
  const num = (name: string, f: (k: number, p: number) => number) => ({ name, kind: 'number', data: Float32Array.from({ length: n }, (_, r) => f(Math.floor(r / P), r % P)), min: 0, max: 100 });
  const dead = per / 5;
  const at = (k: number) => Math.min(k, dead);
  return {
    id: `z${per}-${spoken}`, name: 'z', count: n,
    px: Float32Array.from({ length: n }, (_, r) => at(Math.floor(r / P)) * 2 + (r % P) * 300), py: new Float32Array(n), pz: Float32Array.from({ length: n }, (_, r) => Math.sin(at(Math.floor(r / P)) / 500) * 1000),
    time: Float32Array.from({ length: n }, (_, r) => Math.floor(r / P) / 120), epochMs: null, lifetime: null, maxLifetimeGap: 0, personShared: null,
    yaw: Float32Array.from({ length: n }, (_, r) => (Math.floor(r / P) % 360)), pitch: null,
    personId: Uint32Array.from({ length: n }, (_, r) => r % P), teamId: Uint32Array.from({ length: n }, (_, r) => r % 2), personLabels: ['A', 'B', 'C'], teamLabels: ['1', '2'], sessionId: null, sessionLabels: [], sessionRows: null, sessionStart: null, sessionEnd: null,
    personTeam: Int32Array.from([0, 1, 0]), personSlot: null, teamSizes: null,
    attrs: [
      cat('event', ['position', 'shot', 'death', 'speech', 'hit'], (_, k, p) => (k === dead ? 2 : k > dead && spoken ? 3 : k % 997 === p ? 1 : k % 1499 === p ? 4 : 0)),
      cat('sample', ['position', 'held', 'event'], (_, k) => (k > dead ? 1 : k % 6 ? 1 : 0)),
      cat('target', ['', 'A', 'B', 'C'], (_, k, p) => (k % 1499 === p ? 1 + ((p + 1) % 3) : 0)),
      cat('weapon', ['', 'AK', 'M4'], (_, k) => (k > dead ? 0 : 1 + (Math.floor(k / 900) % 2))),
      cat('kind', ['suspect', 'officer'], (_, _k, p) => p % 2),
      num('health', (k) => (k >= dead ? 0 : 100)), num('speed', (k) => (k > dead ? NaN : 3)), num('ammo', (k) => (k > dead ? NaN : 30 - (Math.floor(k / 50) % 30))),
    ],
    warnings: [], bounds: { minX: 0, minY: 0, minZ: -1000, maxX: 20000, maxY: 0, maxZ: 1000 }, timeRange: [0, per / 120], timeSorted: true,
  } as unknown as Dataset;
};
const PER = 40_000;
/** Milliseconds: a walk in step with the rows takes well under 100; the square of them 5,000 and more. */
const LIMIT = 2500;

it('nothing that reads a recording walks the rows without a place again and again', async () => {
  const slow: string[] = [];
  // The same columns under a new dataset each time: what one function worked out and kept is not there for the next.
  const base = [make(PER, false), make(PER, true)];
  let ran = 0;
  for (const { rel, text } of sourceFiles()) {
    if (!/^(data|figures|render|match|damage|influence|person|teamwork|ui\/replay)\//.test(rel)) continue;
    const found = [...text.matchAll(/^export function(\*?) (\w+)\(\w+: Dataset(, (?:p|person|unit|who): number(?:, (?:session|s)(?:: number)?(?: = -1)?)?)?\)/gm)];
    if (!found.length) continue;
    const mod = (await import(/* @vite-ignore */ `../${rel}`)) as Record<string, (...a: unknown[]) => unknown>;
    for (const [, steps, name, more] of found) {
      for (const b of base) {
        const d = { ...b, attrs: b.attrs.map((a) => ({ ...a })) };
        const t0 = performance.now();
        const got = mod[name](d, ...(more ? [0, -1].slice(0, more.split(',').length - 1) : []));
        if (steps) for (const g = got as Generator; !g.next().done; );
        const ms = performance.now() - t0;
        ran++;
        if (ms > LIMIT) slow.push(`${rel} ${name}: ${Math.round(ms)} ms`);
      }
    }
  }
  expect(slow).toEqual([]);
  expect(ran).toBeGreaterThan(150);
});
