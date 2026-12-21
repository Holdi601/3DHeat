/**
 * The breakable objects of a level: which of its vertices are whose.
 *
 * A level tool names each object the game can break (`structure:r6 Bank
 * @<world> breakable <entity>`), and a replay says which of them was struck,
 * where and when. The viewer draws a level as one mesh whose triangles a
 * simplification may replace at any time, but its vertices stay: so what is
 * kept is each object's vertices, and a triangle is the object's whose
 * vertices it uses (`render/levelDamage.ts`).
 */

export interface Breakables {
  /** The objects' ids as the file names them. */
  ids: string[];
  /** Three numbers a run, in vertex order: the object (an index into `ids`), its first vertex, the vertex after its last. */
  ranges: Uint32Array;
}

const NAME = / breakable (\d+)$/;

/** A part's breakable object by its name, or null. */
export function breakableId(partName: string): string | null {
  return NAME.exec(partName)?.[1] ?? null;
}

/**
 * The breakable objects' vertices, from the parts' names and the sets' runs
 * (`ModelLevel.partRuns`: part, end triangle). Null when no part is
 * breakable, when a set has no runs (it was simplified: its triangles are no
 * part's any more), or when two parts share vertices.
 */
export function breakableRanges(names: readonly string[], sets: readonly { indices: Uint32Array; runs: Uint32Array | null }[]): Breakables | null {
  const idOf = names.map(breakableId);
  if (!idOf.some((i) => i !== null)) return null;
  const ids: string[] = [];
  const at = new Map<string, number>();
  const runs: [number, number, number][] = [];
  for (const { indices, runs: r } of sets) {
    if (!r) {
      if (indices.length) return null;
      continue;
    }
    let from = 0;
    for (let k = 0; k < r.length; k += 2) {
      const end = r[k + 1] * 3;
      const id = idOf[r[k]];
      if (id !== null && end > from) {
        let lo = Infinity;
        let hi = -1;
        for (let i = from; i < end; i++) {
          const v = indices[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        let n = at.get(id);
        if (n === undefined) {
          at.set(id, (n = ids.length));
          ids.push(id);
        }
        runs.push([n, lo, hi + 1]);
      }
      from = end;
    }
  }
  runs.sort((a, b) => a[1] - b[1]);
  const out: number[] = [];
  let last = -1;
  for (const [n, lo, hi] of runs) {
    if (lo < last) return null;
    const p = out.length - 3;
    if (p >= 0 && out[p] === n && out[p + 2] === lo) out[p + 2] = hi;
    else out.push(n, lo, hi);
    last = hi;
  }
  return { ids, ranges: Uint32Array.from(out) };
}
