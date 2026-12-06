/// <reference lib="webworker" />
/** A big ground's wireframe edges, built here rather than in a frame (`groundEdges.ts`). */
import { buildEdgeList } from './level';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<{ id: number; indices: Uint32Array }>) => {
  const edges = buildEdgeList(ev.data.indices);
  ctx.postMessage({ id: ev.data.id, edges }, [edges.buffer]);
};
