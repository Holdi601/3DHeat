import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The edge worker and its copy of a level's ground go with the level: a map switched to must not leave the last one's behind. */
interface Made { said: { id: number; indices?: Uint32Array; key?: number }[]; ended: boolean; onmessage?: (e: unknown) => void }
let made: Made[] = [];
let edges: typeof import('./groundEdges');
beforeEach(async () => {
  made = [];
  vi.stubGlobal('Worker', class {
    said: Made['said'] = [];
    ended = false;
    constructor() { made.push(this as never); }
    postMessage(m: Made['said'][number]) { this.said.push(m); }
    terminate() { this.ended = true; }
  });
  vi.resetModules();
  edges = await import('./groundEdges');
});
afterEach(() => vi.unstubAllGlobals());
const answer = (w: Made, k: number) => w.onmessage!({ data: { id: w.said[k].id, edges: new Uint32Array(2) } });

it('lets the ground of a level no longer drawn go, with the worker that has a copy', async () => {
  const [a, b] = [new Uint32Array(6), new Uint32Array(6)];
  const first = edges.groundEdgesInRange(a, 0, 3);
  void edges.groundEdgesInRange(a, 3, 6);
  expect(made[0].said.map((m) => !!m.indices)).toEqual([true, false]);
  // The same level drawn another way: kept.
  edges.keepGroundOf(a);
  answer(made[0], 0);
  await first;
  // Another level: once the edges still asked for are there.
  edges.keepGroundOf(b);
  expect(made[0].ended).toBe(false);
  answer(made[0], 1);
  expect(made[0].ended).toBe(true);
  // The next ground has a worker of its own, and is sent whole again.
  void edges.groundEdgesInRange(b, 0, 3);
  expect(made.length).toBe(2);
  expect(made[1].said[0].indices).toBe(b);
  answer(made[1], 0);
  edges.keepGroundOf(null);
  expect(made[1].ended).toBe(true);
});

it('keeps the worker for a ground asked for since', () => {
  const [a, b] = [new Uint32Array(6), new Uint32Array(6)];
  void edges.groundEdgesInRange(a, 0, 3);
  edges.keepGroundOf(b);
  void edges.groundEdgesInRange(b, 0, 3);
  answer(made[0], 0);
  answer(made[0], 1);
  expect(made[0].ended).toBe(false);
});
