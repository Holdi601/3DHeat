/**
 * What a replay says changed in the level: a match container's `level`
 * member (`heat3d-level-changes`, docs/container.md). Per round, what was put
 * on the level - a reinforcement, a barricade, with its own place, turn and
 * size - and what was opened in it: a hole of a size in a named part of the
 * level or in something put there.
 *
 * Pure: read in a worker (`state/objectivesWorker.ts`), drawn by
 * `render/levelDamage.ts`.
 */

import type { CutHole } from '../render/meshCut';

export type FitKind = 'wall' | 'hatch' | 'barricade';

export interface LevelFit {
  id: number;
  what: FitKind;
  /** When it is in place, and when it was taken down (Infinity: it stood). */
  t: number;
  down: number;
  /** Its place and the directions of its width and height, in the viewer's axes. */
  p: [number, number, number];
  along: [number, number, number];
  up: [number, number, number];
  /** x0, y0, x1, y1 along those two, metres. */
  size: [number, number, number, number];
  player: string;
  /** Holes in it, in time order. */
  holes: LevelHole[];
}

export interface LevelHole extends CutHole {
  t: number;
}

export interface LevelRound {
  round: number;
  /** When it begins, match seconds; it lasts until the next one's start. */
  start: number;
  fits: LevelFit[];
  /** Holes by the part of the level they are in, each in time order. */
  parts: Map<string, LevelHole[]>;
  /** Parts somebody dropped through, and the hit from which they were open: a hatch has fallen there, anything else only has its holes. */
  falls: Map<string, number>;
  /** Every time something changes, ascending. */
  times: Float64Array;
}

export interface LevelChanges {
  match: string;
  rounds: LevelRound[];
}

const LEVEL_FORMAT = 'heat3d-level-changes';

/** Replay axes (metres, z up, right-handed) to the viewer's: a turn, as the table and its level are drawn (`data/frames.ts`). */
const axes = (v: ArrayLike<number>): [number, number, number] => [v[0], v[2], 0 - v[1]];

const nums = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length >= n && v.slice(0, n).every((x) => typeof x === 'number' && Number.isFinite(x));

/** A quaternion's (x, y, z, w) first and second axes. */
function turned(q: number[]): [number[], number[]] {
  const [x, y, z, w] = q;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
  ];
}

const KINDS: FitKind[] = ['wall', 'hatch', 'barricade'];

/**
 * The level's changes, or null when `j` is no such document. `match` is the
 * match's own document (`match` member), for when each round begins; without
 * it a round begins at its first change.
 */
export function parseLevelChanges(j: unknown, match: string, doc?: unknown): LevelChanges | null {
  const top = j as { format?: unknown; rounds?: unknown } | null;
  if (!top || typeof top !== 'object' || top.format !== LEVEL_FORMAT || !Array.isArray(top.rounds)) return null;
  const starts = new Map<number, number>();
  const said = (doc as { rounds?: unknown } | null | undefined)?.rounds;
  if (Array.isArray(said)) for (const r of said as { round?: unknown; starts_at?: unknown }[]) if (typeof r?.round === 'number' && typeof r.starts_at === 'number') starts.set(r.round, r.starts_at);
  const rounds: LevelRound[] = [];
  for (const r of top.rounds as { round?: unknown; changes?: unknown }[]) {
    if (!r || typeof r.round !== 'number' || !Array.isArray(r.changes)) continue;
    const fits = new Map<number, LevelFit>();
    const parts = new Map<string, LevelHole[]>();
    const falls = new Map<string, number>();
    const times: number[] = [];
    const list = r.changes as Record<string, unknown>[];
    for (const c of list) {
      if (c?.kind !== 'fit' || typeof c.t !== 'number' || typeof c.id !== 'number' || !KINDS.includes(c.what as FitKind)) continue;
      if (!nums(c.p, 3) || !nums(c.q, 4) || !nums(c.size, 4)) continue;
      const [a, b] = turned(c.q);
      const down = typeof c.down === 'number' ? c.down : Infinity;
      fits.set(c.id, { id: c.id, what: c.what as FitKind, t: c.t, down, p: axes(c.p), along: axes(a), up: axes(b), size: [c.size[0], c.size[1], c.size[2], c.size[3]], player: typeof c.player === 'string' ? c.player : '', holes: [] });
      times.push(c.t);
      if (down < Infinity) times.push(down);
    }
    for (const c of list) if (c?.kind === 'fall' && typeof c.t === 'number' && typeof c.part === 'string') falls.set(c.part, Math.min(c.t, falls.get(c.part) ?? Infinity));
    for (const c of list) {
      if (c?.kind !== 'hole' || typeof c.t !== 'number' || !nums(c.p, 3)) continue;
      const hole: LevelHole = { t: c.t, p: axes(c.p) };
      if (nums(c.box, 3) && Array.isArray(c.axes) && c.axes.length === 3 && c.axes.every((x) => nums(x, 3))) {
        hole.box = [c.box[0], c.box[1], c.box[2]];
        hole.axes = (c.axes as number[][]).map(axes);
      } else if (typeof c.r === 'number' && c.r > 0) hole.r = c.r;
      else continue;
      if (typeof c.part === 'string') {
        const at = parts.get(c.part);
        if (at) at.push(hole);
        else parts.set(c.part, [hole]);
      } else if (typeof c.fit === 'number' && fits.has(c.fit)) {
        const f = fits.get(c.fit)!;
        // A reinforced hatch is one plate: what opens it drops it.
        if (f.what === 'hatch') f.down = Math.min(f.down, c.t);
        else f.holes.push(hole);
      } else continue;
      times.push(c.t);
    }
    const byTime = (a: LevelHole, b: LevelHole) => a.t - b.t;
    for (const h of parts.values()) h.sort(byTime);
    for (const f of fits.values()) f.holes.sort(byTime);
    times.sort((a, b) => a - b);
    rounds.push({ round: r.round, start: starts.get(r.round) ?? times[0] ?? Infinity, fits: [...fits.values()], parts, falls, times: Float64Array.from(new Set(times)) });
  }
  rounds.sort((a, b) => a.start - b.start);
  return { match, rounds };
}

/** How many of a list in time order have happened by `t`. */
export function countBy(list: { readonly length: number; [i: number]: { t: number } }, t: number): number {
  let a = 0;
  let b = list.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (list[m].t <= t) a = m + 1;
    else b = m;
  }
  return a;
}

/** The round at `t`, or null before the first. */
export function roundAt(c: LevelChanges, t: number): LevelRound | null {
  let at: LevelRound | null = null;
  for (const r of c.rounds) {
    if (r.start > t) break;
    at = r;
  }
  return at;
}

/** What has changed by `t` in its round, for the panel: what stands, what was opened. */
export function changesBy(c: LevelChanges, t: number): { round: number; wall: number; hatch: number; barricade: number; down: number; holes: number; parts: number } | null {
  const r = roundAt(c, t);
  if (!r) return null;
  const out = { round: r.round, wall: 0, hatch: 0, barricade: 0, down: 0, holes: 0, parts: 0 };
  for (const f of r.fits) {
    if (f.t > t) continue;
    if (f.down <= t) out.down++;
    else out[f.what]++;
    out.holes += countBy(f.holes, t);
  }
  for (const h of r.parts.values()) {
    const n = countBy(h, t);
    out.holes += n;
    if (n) out.parts++;
  }
  return out;
}
