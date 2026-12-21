/**
 * Figure meshes whose vertices live on the GPU only.
 *
 * A game model's builds are tens of megabytes of vertices, and a load of many matches draws hundreds of models: kept
 * on the page beside their copy on the GPU they were the most of what a page held (13.5M rows of 45 matches: 2 GB
 * within a minute of playing, and more with every model that came on screen). A page's arrays end at about 15.75 GB
 * whatever the machine has (`data/memory.ts` `MAX_TAB_ARRAY_BYTES`); past it nothing could be made any more, neither
 * a model nor a level's grid.
 *
 * So a mesh made in a worker (`again` set: its maker's way to give the vertices once more) lets go of them when a
 * renderer has it whole (`residency.ts` `uploaded`), and is asked for again should that copy go: another renderer, a
 * lost device, the figures' room on the card full (`meshBudget.ts` `gpuEvictions`).
 */

import type { FigureMesh } from './instances';

type Own = { -readonly [K in keyof FigureMesh]: FigureMesh[K] };
const NONE = new Float32Array(0);
/** When each mesh without vertices was last asked for again, ms. */
const asked = new WeakMap<FigureMesh, number>();
/** A mesh asked for and not here by then is asked for once more, ms. */
export const ASK_AGAIN_MS = 10_000;

const readers: ((m: FigureMesh) => void)[] = [];
/** `f` reads what it needs of a mesh's vertices just before they are let go. */
export function beforeLetGo(f: (m: FigureMesh) => void): void {
  readers.push(f);
}

/** Whether a mesh's vertices are on the page. */
export function hasVertices(m: FigureMesh): boolean {
  return m.data.length > 0 || m.count === 0;
}

/** Bytes of a mesh's vertices, on the page or not. */
export function meshBytes(m: FigureMesh): number {
  return m.data.byteLength || (m.bytes ?? 0);
}

/** A person's leg (the vertices' `GUN_AT` word of the first), as the pose words take it. */
export function legWord(m: FigureMesh): number {
  return m.leg ?? m.data[21];
}

/** Lets go of the vertices of a mesh whose maker can give them again; the page keeps every other mesh's. */
export function letGo(m: FigureMesh): void {
  if (!m.again || !m.data.length) return;
  for (const f of readers) f(m);
  const o = m as Own;
  o.bytes = m.data.byteLength;
  o.leg = m.data[21];
  o.data = NONE;
}

/** Asks for the vertices again (once in `ASK_AGAIN_MS`): the mesh is not drawn until they are here. */
export function askAgain(m: FigureMesh, now: number = performance.now()): void {
  if (hasVertices(m) || !m.again || now - (asked.get(m) ?? -Infinity) < ASK_AGAIN_MS) return;
  asked.set(m, now);
  m.again();
}

/** Whether a mesh's vertices were asked for again and have not come. */
export function wanted(m: FigureMesh): boolean {
  return asked.has(m) && !hasVertices(m);
}

/** The vertices of a mesh, given again by its maker; false when they are not this mesh's. */
export function giveAgain(m: FigureMesh, data: Float32Array, count: number): boolean {
  if (count !== m.count || data.byteLength !== (m.bytes ?? data.byteLength)) return false;
  (m as Own).data = data;
  asked.delete(m);
  return true;
}
