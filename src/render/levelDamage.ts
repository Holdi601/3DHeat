/**
 * A replay's destruction in the level (`world/levelChanges.ts`): the parts of
 * the level that are struck in the match are taken out of its triangles once,
 * and drawn as small meshes beside it - world tiles (`world/tileSet.ts`), so
 * every renderer draws them with the level's own look and hides heat behind
 * them - each made again only when something in it changes. Scrubbing back is
 * the same as forward: what is drawn follows from the time alone.
 *
 * All the work is sliced: a frame spends `STEP_MS` at most, and nothing at
 * all while nothing changes.
 *
 * What was put on the level (a reinforced wall, a barricade) is drawn as
 * itself with the replay's figures (`drawFits`), solid and in its own colours.
 */

import type { InstanceBatches } from '../figures/instances';
import type { Bounds } from '../state/types';
import { countBy, roundAt, type LevelChanges, type LevelHole, type LevelRound } from '../world/levelChanges';
import type { WorldTile } from '../world/tileSet';
import { fitMesh } from './fitMesh';
import { structureDraw, type Level, type ModelLevel } from './level';
import { cutMesh, type CutMesh } from './meshCut';
import { weldedEdges } from './plantEdges';
import { hidePlants, placedParts } from './plantHides';
import { samePlantGeometry, type LevelPlants } from './plants';

/** Milliseconds a frame spends taking parts out and cutting holes. */
const STEP_MS = 3;
/** Triangles looked at between two looks at the clock. */
const SLICE = 1 << 17;
/** Struck parts are drawn together, this many triangles a mesh: few draws, and little to send when one changes. */
const TILE_TRIANGLES = 4000;

const NONE = new Uint32Array(0);
const NO_EDGES = new Float32Array(0);
/** A hole's outline. */
export const RIM_COLOUR: readonly [number, number, number] = [1, 0.78, 0.2];
/** How strongly a hole is outlined: faint, so the bullet holes of a round shot at one wall stay a hint, not a crust. */
export const RIM_ALPHA = 0.45;

/** A struck part as it is before anything happens to it. */
interface Part {
  id: string;
  ground: Float32Array;
  structure: CutMesh;
  /** A wall, a floor, a door, a hatch: its holes are what one shoots and walks through, and are outlined. */
  panel: boolean;
  /** A hatch in a floor: one lid, and what opens a doorway in a wall drops it whole. */
  lid: boolean;
  /** Whether it is drawn with holes now. */
  shown: boolean;
  /** The last cut made, and for how many holes of which round. */
  cut: { round: LevelRound; n: number; ground: CutMesh; structure: CutMesh } | null;
}

interface Tile {
  parts: Part[];
  /** What it was last made for: a count of holes a part; null when it must be made again. */
  key: string | null;
  tile: WorldTile;
}

/** A level with its struck parts taken out. */
interface Lift {
  /** What it was taken from, and for which match. */
  vertices: Float32Array;
  plants: LevelPlants | null;
  indices: Uint32Array;
  structureIndices: Uint32Array | undefined;
  changes: LevelChanges;
  sets: Pick<ModelLevel, 'indices' | 'structureIndices' | 'structureEdges' | 'structureGlass'>;
  /** The placed structures struck (`plantHides.ts`), 1-based places in their list; none: null. */
  hides: ReadonlySet<number> | null;
  tiles: Tile[];
  /** The changed level by the level it stands for (its look changes with every control). */
  level: { of: ModelLevel; drawn: ModelLevel } | null;
  /** The placed structures without the struck ones, by those they stand for. */
  placed: { of: LevelPlants; drawn: LevelPlants } | null;
}

/** Triangles' edges (6 floats a corner), three floats an end, each once. */
function edgesOfTris(tris: Float32Array): Float32Array {
  const e = weldedEdges(tris, countOf(tris.length / 6));
  const out = new Float32Array(e.length * 3);
  for (let i = 0; i < e.length; i++) out.set(tris.subarray(e[i] * 6, e[i] * 6 + 3), i * 3);
  return out;
}

function joined(a: Float32Array, b: Float32Array): Float32Array {
  if (!a.length || !b.length) return a.length ? a : b;
  const out = new Float32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** Sorts numbers written end to end into one array a part. */
class Sorter {
  private readonly lists: number[][];
  constructor(n: number) {
    this.lists = Array.from({ length: n }, () => []);
  }
  corner(part: number, v: Float32Array, i: number, stride: number): void {
    const l = this.lists[part];
    const o = i * 6;
    for (let k = 0; k < stride; k++) l.push(v[o + k]);
  }
  take(part: number): Float32Array {
    return Float32Array.from(this.lists[part]);
  }
}

/**
 * The level's index sets without the parts struck in the match, which of its placed
 * structures are struck (`plants.ts`), and those parts' triangles and edges on their own. A step at a time (it walks every
 * triangle). Returns null when the level has none of them.
 */
export function* liftParts(level: ModelLevel, struck: ReadonlySet<string>): Generator<void, { sets: Lift['sets']; hides: Lift['hides']; parts: Part[] } | null, void> {
  const b = level.breakables ?? { ids: [], ranges: NONE };
  const p = level.plants;
  const slot = new Map<number, number>();
  const ids: string[] = [];
  b.ids.forEach((id, i) => {
    if (struck.has(id)) {
      slot.set(i, ids.length);
      ids.push(id);
    }
  });
  // The placed ones: an object may be baked and placed in one level, or in several placements.
  const placedSlot = new Map<number, number>();
  p?.breakables?.forEach((id, i) => {
    if (!struck.has(id)) return;
    let at = ids.indexOf(id);
    if (at < 0) at = ids.push(id) - 1;
    placedSlot.set(i + 1, at);
  });
  if (!ids.length || ids.length > 0xfffe) return null;
  // Each vertex's struck part, one more than its place in `ids`; 0 for the rest.
  const owner = new Uint16Array(level.vertices.length / 6);
  for (let k = 0; k < b.ranges.length; k += 3) {
    const s = slot.get(b.ranges[k]);
    if (s !== undefined) owner.fill(s + 1, b.ranges[k + 1], b.ranges[k + 2]);
  }
  yield;
  const v = level.vertices;
  function* sift(src: Uint32Array, corners: 2 | 3, into: Sorter, floats: 3 | 6, solid: number): Generator<void, { kept: Uint32Array; solid: number }, void> {
    const out = new Uint32Array(src.length);
    let n = 0;
    let atSolid = 0;
    let run = 0;
    const flush = (end: number) => {
      if (end > run) out.set(src.subarray(run, end), n);
      n += Math.max(0, end - run);
    };
    let left = SLICE;
    for (let i = 0; i + corners <= src.length; i += corners) {
      if (i === solid) {
        flush(i);
        run = i;
        atSolid = n;
      }
      const a = owner[src[i]];
      const c = owner[src[i + 1]];
      // A simplified triangle may borrow a corner of the part it touches: it is the part's most of its corners are.
      const p = corners === 2 ? a && c : a && (a === c || a === owner[src[i + 2]]) ? a : c && c === owner[src[i + 2]] ? c : 0;
      if (p) {
        flush(i);
        run = i + corners;
        for (let k = 0; k < corners; k++) into.corner(p - 1, v, src[i + k], floats);
      }
      if (--left === 0) {
        left = SLICE;
        yield;
      }
    }
    flush(src.length);
    return { kept: n === src.length ? src : out.subarray(0, n), solid: solid >= src.length ? n : atSolid };
  }
  const ground = new Sorter(ids.length);
  const structure = new Sorter(ids.length);
  const edges = new Sorter(ids.length);
  const g = yield* sift(level.indices, 3, ground, 6, Infinity);
  const src = level.structureIndices ?? NONE;
  const s = yield* sift(src, 3, structure, 6, src.length - (level.structureGlass ?? 0));
  const e = yield* sift(level.structureEdges ?? NONE, 2, edges, 3, Infinity);
  const placed = placedSlot.size ? yield* placedParts(p!, placedSlot, ids.length) : null;
  const parts: Part[] = [];
  for (let i = 0; i < ids.length; i++) {
    const p: Part = { id: ids[i], ground: ground.take(i), structure: { tris: structure.take(i), edges: edges.take(i) }, panel: false, lid: false, shown: false, cut: null };
    if (placed?.[i].length) {
      const tris = Float32Array.from(placed[i]);
      p.structure = { tris: joined(p.structure.tris, tris), edges: joined(p.structure.edges, edgesOfTris(tris)) };
    }
    if (p.ground.length || p.structure.tris.length) {
      const box = boundsOf([p]);
      p.panel = isPanel(box);
      p.lid = isHatch(box);
      parts.push(p);
    }
    if (i % 32 === 31) yield;
  }
  return {
    // A level with none of a set keeps having none: nothing of it goes up again.
    sets: { indices: g.kept, structureIndices: level.structureIndices && s.kept, structureEdges: level.structureEdges && e.kept, structureGlass: s.kept.length - s.solid },
    hides: placedSlot.size ? new Set(placedSlot.keys()) : null,
    parts,
  };
}

/** Parts near each other together, `TILE_TRIANGLES` at a time. */
function grouped(parts: Part[]): Part[][] {
  const at = (p: Part) => (p.structure.tris.length ? p.structure.tris : p.ground);
  const key = (p: Part) => {
    const a = at(p);
    return Math.floor(a[1] / 4) * 1e6 + Math.floor(a[0] / 8) * 1e3 + a[2] / 8;
  };
  const sorted = parts.map((p) => ({ p, k: key(p) })).sort((a, b) => a.k - b.k);
  const out: Part[][] = [];
  let n = Infinity;
  for (const { p } of sorted) {
    const t = (p.ground.length + p.structure.tris.length) / 18;
    if (n + t > TILE_TRIANGLES) {
      out.push([]);
      n = 0;
    }
    out[out.length - 1].push(p);
    n += t;
  }
  return out;
}

function countOf(n: number): Uint32Array {
  const out = new Uint32Array(n);
  for (let i = 0; i < n; i++) out[i] = i;
  return out;
}

function shifted(n: number, by: number): Uint32Array {
  const out = countOf(n);
  for (let i = 0; i < n; i++) out[i] += by;
  return out;
}

/** The box of whole parts: a tile's does not change with its holes. */
function boundsOf(parts: Part[]): Bounds {
  const b: Bounds = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  for (const p of parts)
    for (const a of [p.ground, p.structure.tris])
      for (let i = 0; i < a.length; i += 6) {
        if (a[i] < b.minX) b.minX = a[i];
        if (a[i] > b.maxX) b.maxX = a[i];
        if (a[i + 1] < b.minY) b.minY = a[i + 1];
        if (a[i + 1] > b.maxY) b.maxY = a[i + 1];
        if (a[i + 2] < b.minZ) b.minZ = a[i + 2];
        if (a[i + 2] > b.maxZ) b.maxZ = a[i + 2];
      }
  return b;
}

/** Thin one way, a metre or so the other two. */
function isPanel(b: Bounds): boolean {
  const d = [b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ].sort((x, y) => x - y);
  return d[0] < 0.45 && d[1] > 0.7;
}

/**
 * A hatch: lying, about two metres square (2.2), a lid's height (0.4). The level names no part of it so, and the
 * carpets and floor pieces of its size lie flatter (0.1 at most) or are not square.
 */
export function isHatch(b: Bounds): boolean {
  const [x, y, z] = [b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ];
  return y > 0.25 && y < 0.6 && Math.min(x, z) > 1.9 && Math.max(x, z) < 2.5;
}

/** Whether a hole is a charge's, a grenade's or a hammer's: of 13 hatches in 10 matches that took one, all but one were never hit again. */
export const dropsLid = (h: LevelHole): boolean => (h.box ? Math.max(h.box[0], h.box[1], h.box[2]) >= 0.2 : (h.r ?? 0) >= 0.5);

/** How many holes a part had when somebody dropped through it; Infinity for nobody. */
function fallenAt(round: LevelRound, id: string): number {
  const t = round.falls.get(id);
  return t === undefined ? Infinity : Math.max(1, countBy(round.parts.get(id)!, t));
}

const GONE: CutMesh = { tris: new Float32Array(0), edges: new Float32Array(0) };

/** The outlines of every panel's holes, as the engine's top lines (seven floats a vertex); null for none. */
function rimLines(tiles: readonly Tile[]): { data: Float32Array; count: number } | null {
  let n = 0;
  const lists: Float32Array[] = [];
  for (const t of tiles)
    for (const p of t.parts) {
      if (!p.panel || !p.shown || !p.cut) continue;
      for (const l of [p.cut.ground.rims, p.cut.structure.rims])
        if (l?.length) {
          lists.push(l);
          n += l.length / 3;
        }
    }
  if (!n) return null;
  const data = new Float32Array(n * 7);
  let o = 0;
  for (const l of lists)
    for (let i = 0; i < l.length; i += 3, o += 7) {
      data[o] = l[i];
      data[o + 1] = l[i + 1];
      data[o + 2] = l[i + 2];
      data[o + 3] = RIM_COLOUR[0];
      data[o + 4] = RIM_COLOUR[1];
      data[o + 5] = RIM_COLOUR[2];
      data[o + 6] = RIM_ALPHA;
    }
  return { data, count: n };
}

let nextTile = 1;

/** The parts of a tile as they are after `counts` holes each; their edges only when the level draws them (`wire`), they are half of it. */
function makeTile(parts: Part[], bounds: Bounds, round: LevelRound | null, counts: number[], wire: boolean): WorldTile {
  let gn = 0;
  let sn = 0;
  let en = 0;
  const made = parts.map((p, i) => {
    let shape: { ground: Float32Array; structure: CutMesh } = p;
    p.shown = counts[i] > 0 && !!round;
    if (counts[i] > 0 && round) {
      if (!p.cut || p.cut.round !== round || p.cut.n !== counts[i]) {
        const holes = round.parts.get(p.id)!;
        // On from the last cut when time went forward.
        const from = p.cut && p.cut.round === round && p.cut.n < counts[i] ? p.cut : null;
        const next: LevelHole[] = holes.slice(from ? from.n : 0, counts[i]);
        const open = p.lid && (counts[i] >= fallenAt(round, p.id) || holes.slice(0, counts[i]).some(dropsLid));
        const ground = from ? from.ground : { tris: p.ground, edges: NO_EDGES };
        const structure = from ? from.structure : p.structure;
        p.cut = open ? { round, n: counts[i], ground: GONE, structure: GONE } : { round, n: counts[i], ground: cutMesh(ground, next), structure: cutMesh(wire ? structure : { ...structure, edges: NO_EDGES }, next) };
      }
      shape = { ground: p.cut.ground.tris, structure: p.cut.structure };
    }
    gn += shape.ground.length / 6;
    sn += shape.structure.tris.length / 6;
    if (wire) en += shape.structure.edges.length / 3;
    return shape;
  });
  const vertices = new Float32Array((gn + sn + en) * 6);
  let o = 0;
  for (const m of made) {
    vertices.set(m.ground, o);
    o += m.ground.length;
  }
  for (const m of made) {
    vertices.set(m.structure.tris, o);
    o += m.structure.tris.length;
  }
  for (const m of wire ? made : []) {
    const e = m.structure.edges;
    for (let i = 0; i < e.length; i += 3, o += 6) {
      vertices[o] = e[i];
      vertices[o + 1] = e[i + 1];
      vertices[o + 2] = e[i + 2];
      vertices[o + 4] = 1;
    }
  }
  return {
    id: `damage:${nextTile++}`,
    vertices,
    colours: new Float32Array((vertices.length / 6) * 3).fill(1),
    uvs: null,
    image: null,
    indices: countOf(gn),
    structureIndices: shifted(sn, gn),
    structureEdges: shifted(en, gn + sn),
    waterIndices: NONE,
    bounds,
  };
}

/** `liftParts`, and the parts as tiles, whole, a tile a step; null when the level has none of them. */
function* liftTiles(level: ModelLevel, struck: ReadonlySet<string>, wire: boolean): Generator<void, Pick<Lift, 'sets' | 'hides' | 'tiles'> | null, void> {
  const lifted = yield* liftParts(level, struck);
  if (!lifted || !lifted.parts.length) return null;
  const tiles: Tile[] = [];
  for (const parts of grouped(lifted.parts)) {
    yield;
    const bounds = boundsOf(parts);
    tiles.push({ parts, key: '', tile: makeTile(parts, bounds, null, parts.map(() => 0), wire) });
  }
  return { sets: lifted.sets, hides: lifted.hides, tiles };
}

export class LevelDamage {
  /** Raised whenever `tiles` changes. */
  version = 0;
  private lift: Lift | null = null;
  private job: { level: ModelLevel; changes: LevelChanges; steps: ReturnType<typeof liftTiles> } | null = null;
  /** A level and match found to have nothing in common, not looked at again. */
  private none: Pick<Lift, 'vertices' | 'plants' | 'indices' | 'changes'> | null = null;
  /** Tiles replaced while the renderer was still sending others: each one's last drawn, until the new ones are there. */
  private old = new Map<Tile, WorldTile>();
  private list: WorldTile[] = [];
  private at: { round: LevelRound | null; n: number } | null = null;
  /** The parts' tiles are on the GPU: the level is drawn without them from then on, not before (walls would be gone for a moment). */
  private arrived = false;
  private sent = false;
  private lines: { data: Float32Array; count: number } | null = null;

  /** Whether the level draws its structures' edges. */
  private wire = false;

  /** The tiles to draw. */
  get tiles(): readonly WorldTile[] {
    return this.list;
  }

  /** The outlines of the holes open now, for the engine's top lines (the same array until one changes). */
  get rims(): { data: Float32Array; count: number } | null {
    return this.arrived ? this.lines : null;
  }

  /** Whether the struck parts are drawn on their own: their holes show. */
  get active(): boolean {
    return this.lift !== null;
  }

  /** The level to draw for `level`: with the struck parts taken out once that is done, until then itself. */
  drawn(level: Level | null): Level | null {
    const l = this.lift;
    if (!l || !this.arrived || !level || level.kind !== 'model' || level.indices !== l.indices || level.structureIndices !== l.structureIndices || level.vertices !== l.vertices || !samePlantGeometry(level.plants, l.plants)) return level;
    // Its runs would name the wrong parts: a click is named by the parts' boxes.
    if (l.level?.of !== level) l.level = { of: level, drawn: { ...level, ...l.sets, ...(l.hides && level.plants ? { plants: this.withoutStruck(l, level.plants) } : {}), partRuns: undefined } };
    return l.level.drawn;
  }

  /** The same answer for the same plants: a look changed writes nothing again. */
  private withoutStruck(l: Lift, plants: LevelPlants): LevelPlants {
    if (l.placed?.of !== plants) {
      // The same shapes and trees with other tile places: what is hidden of them stays the same object.
      const drawn = l.placed ? { ...plants, hidden: l.placed.drawn.hidden } : hidePlants(plants, l.hides!);
      l.placed = { of: plants, drawn };
    }
    return l.placed.drawn;
  }

  /**
   * Brings the picture to `changes` at `t` (null: before anything happened).
   * `busy`: the renderer is still sending geometry, so a new tile may take
   * frames to appear. Returns whether there is more to do.
   */
  update(level: Level | null, changes: LevelChanges | null, t: number | null, busy: boolean, now: () => number = () => performance.now()): boolean {
    const model = level?.kind === 'model' && (level.breakables || level.plants?.breakables?.length) ? level : null;
    const until = now() + STEP_MS;
    const wire = !!model && structureDraw(model).showWire;
    if (wire !== this.wire) {
      this.wire = wire;
      this.job = null;
      this.at = null;
      for (const x of this.lift?.tiles ?? []) {
        x.key = null;
        for (const p of x.parts) p.cut = null;
      }
    }
    if (this.old.size && !busy) {
      this.old.clear();
      this.publish();
    }
    const same = (l: Pick<Lift, 'vertices' | 'plants' | 'indices' | 'changes'> | null) =>
      !!l && !!model && l.indices === model.indices && l.vertices === model.vertices && samePlantGeometry(l.plants, model.plants) && l.changes === changes;
    if (!model || !changes) {
      this.drop();
      return false;
    }
    if (!same(this.lift) || this.lift!.structureIndices !== model.structureIndices) {
      if (same(this.none)) {
        this.drop();
        return false;
      }
      if (!this.job || this.job.changes !== changes || this.job.level.indices !== model.indices || this.job.level.vertices !== model.vertices || !samePlantGeometry(this.job.level.plants, model.plants) || this.job.level.structureIndices !== model.structureIndices) {
        // Another level: its triangles must not be drawn without the parts of the last.
        if (this.lift && (this.lift.indices !== model.indices || this.lift.vertices !== model.vertices || !samePlantGeometry(this.lift.plants, model.plants))) this.drop();
        const struck = new Set<string>();
        for (const r of changes.rounds) for (const id of r.parts.keys()) struck.add(id);
        this.job = { level: model, changes, steps: liftTiles(model, struck, this.wire) };
      }
      for (;;) {
        const r = this.job.steps.next();
        if (r.done) {
          this.job = null;
          this.drop();
          if (!r.value) {
            this.none = { vertices: model.vertices, plants: model.plants ?? null, indices: model.indices, changes };
            return false;
          }
          this.lift = {
            vertices: model.vertices,
            plants: model.plants ?? null,
            indices: model.indices,
            structureIndices: model.structureIndices,
            changes,
            sets: r.value.sets,
            hides: r.value.hides,
            tiles: r.value.tiles,
            level: null,
            placed: null,
          };
          this.publish();
          break;
        }
        if (now() >= until) return true;
      }
    }
    // Published last frame at the latest, so `busy` counts its tiles.
    if (!this.arrived && this.sent && !busy) {
      this.arrived = true;
      this.version++;
    }
    this.sent = true;
    return this.follow(t, busy, until, now) || !this.arrived;
  }

  /** Every tile as it is at `t`; false when all are. */
  private follow(t: number | null, busy: boolean, until: number, now: () => number): boolean {
    const l = this.lift!;
    const round = t === null ? null : roundAt(l.changes, t);
    let n = 0;
    if (round && t !== null) {
      let hi = round.times.length;
      while (n < hi) {
        const m = (n + hi) >> 1;
        if (round.times[m] <= t) n = m + 1;
        else hi = m;
      }
    }
    if (this.at && this.at.round === round && this.at.n === n) return false;
    let changed = false;
    let more = false;
    for (const tile of l.tiles) {
      const counts = tile.parts.map((p) => {
        const h = round?.parts.get(p.id);
        return h && t !== null ? countBy(h, t) : 0;
      });
      // Untouched is the same in every round.
      const key = counts.some((c) => c) ? `${round!.round}|${counts.join()}` : '';
      if (key === tile.key) continue;
      if (now() >= until) {
        more = true;
        break;
      }
      if (busy && !this.old.has(tile)) this.old.set(tile, tile.tile);
      tile.tile = makeTile(tile.parts, tile.tile.bounds, round, counts, this.wire);
      tile.key = key;
      changed = true;
    }
    if (changed) this.publish();
    if (!more) this.at = { round, n };
    return more || this.old.size > 0;
  }

  private publish(): void {
    this.list = this.lift ? [...this.lift.tiles.map((x) => x.tile), ...this.old.values()] : [];
    this.lines = this.lift ? rimLines(this.lift.tiles) : null;
    this.version++;
  }

  private drop(): void {
    this.at = null;
    this.old.clear();
    if (!this.lift) return;
    this.lift = null;
    this.arrived = false;
    this.sent = false;
    this.publish();
  }
}

/**
 * Whether the level's geometry is still being sent. Not whether anything is: with a game's unit models arriving for a
 * minute, holes and torn walls waited for the last of them.
 */
export function geometryBusy(renderer: object): boolean {
  const r = renderer as { geometryUploading?: boolean; uploadsPending?: boolean };
  return r.geometryUploading ?? r.uploadsPending ?? false;
}

/** What stands on the level at `t`, as instances of its panels; positions relative to `origin`, none that stands wholly over `under` (a level cut there, `openRoofs.ts`). Returns how many. */
export function drawFits(changes: LevelChanges, t: number, batches: InstanceBatches, origin?: ArrayLike<number>, scale = 1, under = Infinity): number {
  const round = roundAt(changes, t);
  if (!round) return 0;
  let n = 0;
  for (const f of round.fits) {
    if (f.t > t || f.down <= t) continue;
    const o = f.p;
    // Its lowest corner: a barricade's own origin is not always at its foot.
    if (o[1] + Math.min(f.along[1] * f.size[0], f.along[1] * f.size[2]) + Math.min(f.up[1] * f.size[1], f.up[1] * f.size[3]) > under) continue;
    const fr = { o: (origin ? [o[0] - origin[0], o[1] - origin[1], o[2] - origin[2]] : [...o]) as [number, number, number], f: f.along, u: f.up, r: cross(f.along, f.up) };
    batches.add(fitMesh(f, countBy(f.holes, t)), fr, scale, [1, 1, 1]);
    n++;
  }
  return n;
}

function cross(a: ArrayLike<number>, b: ArrayLike<number>): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
