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

/** Indices past which the edges are built in the worker (100k triangles: a few milliseconds here). */
const AT_ONCE_INDICES = 300_000;

let worker: Worker | null | undefined;
let nextId = 1;
const waiting = new Map<number, { done: (e: Uint32Array) => void; fail: () => void }>();

function edgeWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = typeof Worker === 'undefined' ? null : new Worker(new URL('./edgeWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  if (worker) {
    worker.onmessage = (e: MessageEvent<{ id: number; edges: Uint32Array }>) => {
      const w = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      w?.done(e.data.edges);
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
    waiting.set(id, { done, fail: () => fail(new Error('edge worker failed')) });
    // A copy: the renderer keeps drawing from the indices meanwhile.
    w.postMessage({ id, indices });
  });
}
