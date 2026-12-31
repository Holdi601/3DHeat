/**
 * The ground's wireframe edges (`buildEdgeList`), off the main thread for a big
 * ground.
 *
 * Built when the ground wire is first shown, by the renderer, in the frame
 * that draws it: on a 47M-triangle theatre that was one 3.4 s frame. A small
 * ground (a world tile, a track) is still built at once - the worker's round
 * trip would only make its wire blink in a frame later.
 */

import { buildEdgeList } from './level';
import { trianglesInRange } from './levelSlabs';
import { edgesFrom } from './plantEdges';

/** Indices past which the edges are built in the worker (100k triangles: a few milliseconds here). */
const AT_ONCE_INDICES = 300_000;

let worker: Worker | null | undefined;
let nextId = 1;
type Edges = Uint32Array | Uint32Array[];
const waiting = new Map<number, { done: (e: Edges) => void; fail: () => void }>();

/** A placed shape's solid triangles, and its first corner in the shared vertex buffer. */
export interface ShapeJob {
  indices: Uint32Array;
  base: number;
}

function edgeWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = typeof Worker === 'undefined' ? null : new Worker(new URL('./edgeWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  if (worker) {
    worker.onmessage = (e: MessageEvent<{ id: number; edges: Edges }>) => {
      const w = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      w?.done(e.data.edges);
      letGo();
    };
    worker.onerror = () => {
      for (const w of waiting.values()) w.fail();
      waiting.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

/** The edges of `indices`: at once for a small set, else a promise of them from the worker. */
export function groundEdges(indices: Uint32Array): Uint32Array | Promise<Uint32Array> {
  const w = indices.length > AT_ONCE_INDICES ? edgeWorker() : null;
  if (!w) return buildEdgeList(indices);
  const id = nextId++;
  return new Promise((done, fail) => {
    waiting.set(id, { done: done as (e: Edges) => void, fail: () => fail(new Error('edge worker failed')) });
    // A copy: the renderer keeps drawing from the indices meanwhile.
    w.postMessage({ id, indices });
  });
}

/** The ground the worker keeps for `groundEdgesInRange`, by key. */
let keptGround: { indices: Uint32Array; key: number } | null = null;

/**
 * The edges of the triangles of `indices` with every corner in [lo, hi), numbered from `lo`: one slab's ground wire
 * (levelSlabs.ts). The whole ground goes to the worker once for all the slabs that ask, not a copy each.
 */
export function groundEdgesInRange(indices: Uint32Array, lo: number, hi: number): Promise<Uint32Array> {
  const w = edgeWorker();
  if (!w) return Promise.resolve(buildEdgeList(trianglesInRange(indices, lo, hi)));
  const id = nextId++;
  const send = keptGround?.indices !== indices;
  if (send) {
    keptGround = { indices, key: id };
    // The worker's copy is this one now.
    goes = false;
  }
  const key = keptGround!.key;
  return new Promise((done, fail) => {
    waiting.set(id, { done: done as (e: Edges) => void, fail: () => fail(new Error('edge worker failed')) });
    w.postMessage(send ? { id, indices, key, lo, hi } : { id, key, lo, hi });
  });
}

/**
 * The level drawn has this ground now (null for none): another level's is let go here, and with it the worker, whose
 * copy of it nothing else would free: at once, or when the edges still asked for are there.
 */
export function keepGroundOf(indices: Uint32Array | null): void {
  if (!keptGround || keptGround.indices === indices) return;
  keptGround = null;
  goes = true;
  letGo();
}

/** The worker holds a ground nothing draws any more. */
let goes = false;
function letGo(): void {
  if (!goes || waiting.size) return;
  goes = false;
  worker?.terminate();
  worker = undefined;
}

/** Placed shapes' edges (`plantEdges.ts`), one list a shape, built in the worker. */
export function shapeEdges(shapes: ShapeJob[]): Promise<Uint32Array[]> {
  const w = edgeWorker();
  if (!w) return Promise.resolve(shapes.map((s) => edgesFrom(s.indices, s.base)));
  const id = nextId++;
  return new Promise((done, fail) => {
    waiting.set(id, { done: done as (e: Edges) => void, fail: () => fail(new Error('edge worker failed')) });
    // The indices copied out first: a view of a shape's is posted with its whole buffer.
    w.postMessage({ id, shapes: shapes.map((s) => ({ ...s, indices: s.indices.slice() })) });
  });
}
