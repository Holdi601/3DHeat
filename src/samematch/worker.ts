/// <reference lib="webworker" />
/** Recordings of one match found and laid together off the main thread (`find.ts`). */

import { findSame, joinLinks, type Cache, type Found } from './find';
import type { Link } from './links';

export type SameRequest = { id: number; op: 'find'; files: File[] } | { id: number; op: 'join'; files: File[]; links: Link[] };
export type JoinResult = Awaited<ReturnType<typeof joinLinks>>;
export type SameResponse = { id: number; progress: number } | { id: number; found: Found } | { id: number; result: JoinResult } | { id: number; error: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
/** The recordings just compared: asked to lay them together, they are not read again. */
let cache: Cache = new Map();
let latest = 0;

ctx.onmessage = async (e: MessageEvent<SameRequest>) => {
  const q = e.data;
  latest = q.id;
  const say = (r: SameResponse) => ctx.postMessage(r);
  try {
    if (q.op === 'find') {
      cache = new Map();
      say({ id: q.id, found: await findSame(q.files, cache, () => latest !== q.id) });
    } else {
      const result = await joinLinks(q.files, q.links, cache, (f) => say({ id: q.id, progress: f }));
      cache = new Map();
      say({ id: q.id, result });
    }
  } catch (err) {
    say({ id: q.id, error: err instanceof Error ? err.message : String(err) });
  }
};
