/// <reference lib="webworker" />
/** A big ground's wireframe edges, built here rather than in a frame (`groundEdges.ts`). */
import { buildEdgeList } from './level';
import type { ShapeJob } from './groundEdges';
import { trianglesInRange } from './levelSlabs';
import { weldedEdges } from './plantEdges';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

/** A slabbed level's ground, sent once and kept for each of its slabs' asks (`groundEdgesInRange`). */
let kept: { key: number; indices: Uint32Array } | null = null;

ctx.onmessage = (ev: MessageEvent<{ id: number; indices?: Uint32Array; key?: number; lo?: number; hi?: number; shapes?: ShapeJob[] }>) => {
  const d = ev.data;
  if (d.shapes) {
    const edges = d.shapes.map((s) => weldedEdges(s.vertices, s.indices, s.base, s.partOf));
    ctx.postMessage({ id: d.id, edges }, edges.map((e) => e.buffer));
    return;
  }
  let indices = d.indices;
  if (d.key !== undefined) {
    if (indices) kept = { key: d.key, indices };
    indices = kept && kept.key === d.key ? trianglesInRange(kept.indices, d.lo!, d.hi!) : new Uint32Array(0);
  }
  const edges = buildEdgeList(indices ?? new Uint32Array(0));
  ctx.postMessage({ id: d.id, edges }, [edges.buffer]);
};
