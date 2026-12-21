/**
 * Which way round a game's files are.
 *
 * The viewer's world is right-handed with y up: east is +x, north is -z. A
 * few tools wrote their game's world into it with one axis the wrong way
 * round, table and level alike, so everything lay in its right place but in
 * mirror image: signs in mirror writing, a door on the left for one on the
 * right. The files are put right as they are read, a table and its level by
 * the same rule, so the two never come apart.
 *
 * A tool that writes its game's world the right way round says so with a
 * mark, `"frame": "right-handed"`: in a table's `heat3d` hints, in a level's
 * `asset.extras.heat3d`, in a layouts file. The mark alone decides, so
 * nothing is turned twice: what carries it is read as it is, what has none
 * and is of a game named here is turned. No other game is touched.
 */

import type { AxisMapping } from '../state/types';
import type { MappingHints } from './automap';

/** What a file says that is the right way round. */
export const FRAME_MARK = 'right-handed';

/** The games whose files without the mark are in mirror image. */
export type MirroredGame = 'r6' | 'forza' | 'arma-reforger';

const NAMES: Record<string, MirroredGame> = { r6: 'r6', r6siege: 'r6', rainbowsixsiege: 'r6', r6replay: 'r6', r6replayentities: 'r6', reforger: 'arma-reforger', armareforger: 'arma-reforger' };

/** The mirrored game a file names (a table's `kind` or `game`, a level's or a catalogue's game, what the level library notes, `r6siege:<world>:<map>`), or null. */
export function mirroredGame(name: unknown): MirroredGame | null {
  if (typeof name !== 'string') return null;
  const n = name.split(':')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
  // Every Forza by its own name: `forza-horizon-6`, `forza-motorsport`.
  return NAMES[n] ?? (n.startsWith('forza') ? 'forza' : null);
}

/** Reforger's islands, as its levels are named. */
const REFORGER_LEVEL = /^(?:Eden|Arland|Cain)(?![a-z])/;

/**
 * The mirrored game a mission plan is for, or null. The board has one Arma for both of its games: the mission it came
 * from says which, else the level it was drawn on.
 */
export function planGame(p: { game?: unknown; level?: unknown; mission?: unknown }): MirroredGame | null {
  const g = mirroredGame(p.game);
  if (g || p.game !== 'arma') return g;
  const m = p.mission as { format?: unknown; map?: unknown } | undefined;
  if (m?.format === 'reforger-layer' || String(m?.map ?? '').startsWith('Arma Reforger')) return 'arma-reforger';
  return !m && REFORGER_LEVEL.test(String(p.level ?? '')) ? 'arma-reforger' : null;
}

/** Whether something of this game and mark has to be turned. */
export function needsTurn(game: unknown, frame: unknown): boolean {
  return frame !== FRAME_MARK && mirroredGame(game) !== null;
}

/** A Rainbow Six level by its parts, for one from before the tool wrote the game into the file. */
const R6_PART = /^(?:ground|structure)\s*:\s*r6 /i;

/** What a level file says of itself, in its `asset.extras`: some tools in a `heat3d` of their own. */
export interface LevelSays {
  game?: unknown;
  frame?: unknown;
  /** A Forza course's version; the courses of other games name their game beside it. */
  course_format?: unknown;
  heat3d?: { game?: unknown; frame?: unknown };
}

/** The mirrored game a level file is of, by what it says, else by its parts' names; and whether it has to be turned. */
export function levelFrame(said: LevelSays | undefined, names: Iterable<string | undefined>, tool?: unknown): { game: MirroredGame | null; turn: boolean; says?: 'right' | 'scan' } {
  const own = said?.heat3d;
  const frame = own?.frame ?? said?.frame;
  const named = own?.game ?? said?.game;
  let game = mirroredGame(named);
  if (named === undefined && said?.course_format !== undefined) game = 'forza';
  if (named === undefined && !game) for (const n of names) if (n && R6_PART.test(n)) game = 'r6';
  // Without a game: the mark alone is enough, and a scan of ours may be laid out in a game's own world (`state/levelFit.ts`).
  const says = !game && frame === FRAME_MARK ? 'right' : !game && String(tool ?? '').startsWith('heat3d-capture') ? 'scan' : undefined;
  return { game, turn: game !== null && frame !== FRAME_MARK, ...(says ? { says } : {}) };
}

/** A Rainbow Six level by its file's name, as the maps tool writes it (`r6_Clubhouse`). */
const R6_FILE = /^r6_/i;

/** The mirrored game a level is of by its name and its parts' names, where its file did not say (`ModelLevel.game`), or null. */
export function levelGame(name: string | undefined, partNames?: Iterable<string>): MirroredGame | null {
  if (name && R6_FILE.test(name)) return 'r6';
  for (const n of partNames ?? []) if (R6_PART.test(n)) return 'r6';
  return null;
}

/** The ground axis that lies along the world's z (north and south) is the one turned. */
function turnAxes(a: Partial<AxisMapping> | undefined): Partial<AxisMapping> {
  const flip = a?.up === 'z' ? 'flipY' : 'flipZ';
  return { ...a, [flip]: !a?.[flip] };
}

/** A table's hints with its axes the right way round: the one place every table's hints go through (`parseHints`). */
export function rightHints(h: MappingHints): MappingHints {
  if (!needsTurn(h.kind, h.frame) && !needsTurn(h.game, h.frame)) return h;
  // A Siege table's height is its z, also where an early one's hints do not say so.
  const up = (mirroredGame(h.kind) ?? mirroredGame(h.game)) === 'r6' ? ({ up: 'z' } as const) : {};
  return { ...h, frame: FRAME_MARK, axes: turnAxes({ ...up, ...h.axes }) };
}

/** The axes of a CSV of a Forza course's laps (`heat3d_capture laps`), which says nothing of itself but its columns; null for any other table. */
export function lapCsvAxes(columns: readonly string[]): (Partial<AxisMapping> & { game: string }) | null {
  return ['course', 'lap', 'car_class', 'lap_seconds', 'x', 'y', 'z'].every((c) => columns.includes(c)) ? { up: 'y', flipZ: true, game: 'forza' } : null;
}

/** A point, a direction or a triple of three numbers in the world, turned: its z the other way. */
export function turned<T extends readonly number[]>(p: T): T {
  const q = [...p];
  q[2] = 0 - q[2];
  return q as unknown as T;
}

/** A level's interleaved vertices (position, normal) and its triangles, turned in place: z the other way, and the winding with it. */
export function turnMesh(vertices: Float32Array, ...triangles: (Uint32Array | null | undefined)[]): void {
  for (let i = 0; i + 5 < vertices.length; i += 6) {
    vertices[i + 2] = 0 - vertices[i + 2];
    vertices[i + 5] = 0 - vertices[i + 5];
  }
  for (const t of triangles) {
    if (!t) continue;
    for (let i = 0; i + 2 < t.length; i += 3) {
      const b = t[i + 1];
      t[i + 1] = t[i + 2];
      t[i + 2] = b;
    }
  }
}

/**
 * Placements turned in place, for shapes turned themselves (`turnMesh`): each the upper three rows of a matrix, row by
 * row, `stride` floats apart. What crosses from z to the other axes changes its sign; a turn stays a turn.
 */
export function turnPlacements(rows: Float32Array, stride: number): void {
  for (let o = 0; o + 11 < rows.length; o += stride) for (const k of [2, 6, 8, 9, 11]) rows[o + k] = 0 - rows[o + k];
}

/** A box, turned. */
export function turnBounds<B extends { minZ: number; maxZ: number }>(b: B): B {
  return { ...b, minZ: 0 - b.maxZ, maxZ: 0 - b.minZ };
}

const PLACES = new Set(['position', 'points']);
const isTriple = (v: unknown): v is number[] => Array.isArray(v) && v.length >= 3 && v.every((x) => typeof x === 'number');

/** A layouts file's objectives, zones and spawns, turned: every place in them, and which way a box or a spawn faces. */
export function turnLayouts(doc: Record<string, unknown>): Record<string, unknown> {
  // A box's heading turns its own x axis towards z; a spawn's is counted from z towards x.
  const row = (heading: (h: number) => number) => (o: unknown): unknown => {
    if (!o || typeof o !== 'object') return o;
    const out: Record<string, unknown> = { ...(o as Record<string, unknown>) };
    for (const [k, v] of Object.entries(out)) {
      if (PLACES.has(k)) out[k] = isTriple(v) ? turned(v) : Array.isArray(v) ? v.map((q) => (isTriple(q) ? turned(q) : q)) : v;
      else if (k === 'heading' && typeof v === 'number') out[k] = heading(v);
    }
    return out;
  };
  const layouts = (doc.layouts as Record<string, unknown>[]).map((l) => {
    if (!l || typeof l !== 'object') return l;
    const out = { ...l };
    for (const k of ['objectives', 'zones']) if (Array.isArray(l[k])) out[k] = (l[k] as unknown[]).map(row((h) => 0 - h));
    if (Array.isArray(l.spawns)) out.spawns = l.spawns.map(row((h) => 180 - h));
    return out;
  });
  return { ...doc, layouts, frame: FRAME_MARK };
}
