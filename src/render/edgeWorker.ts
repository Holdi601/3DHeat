/// <reference lib="webworker" />
/** A big ground's wireframe edges, built here rather than in a frame (`groundEdges.ts`). */
import { buildEdgeList } from './level';
import { trianglesInRange } from './levelSlabs';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

/** A slabbed level's ground, sent once and kept for each of its slabs' asks (`groundEdgesInRange`). */
let kept: { key: number; indices: Uint32Array } | null = null;

ctx.onmessage = (ev: MessageEvent<{ id: number; indices?: Uint32Array; key?: number; lo?: number; hi?: number }>) => {
  const d = ev.data;
  let indices = d.indices;
  if (d.key !== undefined) {
    if (indices) kept = { key: d.key, indices };
    indices = kept && kept.key === d.key ? trianglesInRange(kept.indices, d.lo!, d.hi!) : new Uint32Array(0);
  }
  const edges = buildEdgeList(indices ?? new Uint32Array(0));
  ctx.postMessage({ id: d.id, edges }, [edges.buffer]);
};
