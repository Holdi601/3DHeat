/**
 * The vehicle heatmap's scene: one vehicle's figure, large, with every hit
 * as a mark where it struck - a small disc on the surface, coloured by what
 * it did (or by weapon, shooter, match, the game's code), the killing shot
 * ringed - the heat the hits make on the surface under them, a penetration's
 * path from where the shell went in to where it ended, and the ways the
 * shots came in. Triangles and lines in the renderer's vertex layout (xyz,
 * rgba), like the race and board scenes, so both renderers draw it as they
 * draw those.
 *
 * The figure stands at the origin, x forward, y up, z right, its lowest
 * point on the ground grid (an aircraft too, so it can be walked round).
 */

import { paintPlates, type Plate, type PlateCount } from './plates';
import { lapColor, VertexBuffer, type Rgb, type Vec3 } from '../race/geometry';
import { CATALOG } from '../figures/catalog';
import { ownGameModel, ownGameModelNamed, packFigureLoaded, wholePackFigure } from '../figures/figurepack';
import { TemplateCache, type Template } from '../figures/kit';
import { figureFor, figureForClass } from '../figures/match';
import type { Outcome, VehicleHit, VehicleInfo } from './hits';
import { weaponOf } from './hits';
import { cutNearSteps } from './cutNear';
import { autoSaturation, heatMeshOf, heatMeshSteps, paintMeshSteps, rampOfLut, snapCell, snapSteps, splatSteps, whole, type HeatMesh, type Landed, type Ramp, type Steps } from './surface';
import { markSlicePending, runSlice } from '../data/slices';
import { personRegions, regionCentres, regionHeat, regionOf, REGIONS, type Region } from './regions';
import { meshFromTris, SwapMesh } from './gpuMeshes';
import type { UnitMiss } from '../nearmiss/unit';
import { MISS_LOOK, type MissShape } from '../nearmiss/look';

export type ColourBy = 'outcome' | 'none' | 'weapon' | 'shooter' | 'match' | 'code';

export interface VehicleLook {
  /** Gaussian radius on the surface, m; 0 picks one from the vehicle's size. */
  radius: number;
  /** Stops brighter (+) or darker (-) than the automatic exposure. */
  exposure: number;
  showPoints: boolean;
  showHeat: boolean;
  showArrows: boolean;
  colourBy: ColourBy;
  /** What the heat counts: hits (each one), or the damage each did ('damage': a hit whose damage is not known adds none). */
  heatBy?: 'hits' | 'damage';
}

/** The outcome colours: cool and bright, apart from the heat ramp's reds and yellows. */
export const OUTCOME_COLOURS: Record<Outcome, Rgb> = {
  kill: [1.0, 0.17, 0.84],
  module: [0.62, 0.42, 1.0],
  critical: [0.15, 0.55, 1.0],
  severe: [0.2, 0.85, 1.0],
  damage: [0.25, 0.95, 0.55],
  nodamage: [0.27, 0.31, 0.4],
  hit: [0.95, 0.95, 0.95],
};

/**
 * The figure a vehicle is drawn as: by its id and name, else by its kind, else a generic one of its domain. `game`: the
 * recording's game as the model packs tell it (`packGameOf`), so an id two games' packs both have is drawn as this
 * game's model.
 */
export function figureOfVehicle(v: Pick<VehicleInfo, 'id' | 'name' | 'kind'>, game: string | null = null): string {
  // A Dota 2 hero stands as a person: its hits have no point, the figure only says whose they are.
  if (v.id === 'soldier' || v.kind === 'person' || v.kind === 'hero') return 'soldier';
  // The recording's own game's model by its id, else by its name (an Arma 3 "Motorboat" is no other game's boat).
  const own = game ? (ownGameModel(game, v.id) ?? ownGameModelNamed(game, v.id) ?? (v.name ? ownGameModelNamed(game, v.name) : undefined)) : undefined;
  if (own && CATALOG[own]) return own;
  const types = v.kind ? [v.kind] : [];
  const f = figureFor([v.id, v.name, ...[v.id, v.name].map(bareName)].filter(Boolean), types);
  // A figure found by the name; one found only by the type is a class's, chosen below more closely.
  if (f && CATALOG[f] && f !== figureFor([], types)) return f;
  const k = v.kind.toLowerCase();
  // A ship's own class where there is a figure of it.
  for (const cls of ['battleship', 'cruiser', 'carrier', 'submarine', 'destroyer']) {
    if (k.includes(cls)) {
      const g = figureForClass(cls);
      if (g) return g;
    }
  }
  if (f && CATALOG[f]) return f;
  const generic = /heli/.test(k)
    ? 'transport-helicopter'
    : /aircraft|plane|fighter|bomber|attacker/.test(k)
      ? 'multirole-jet'
      : /ship|boat|destroyer|cruiser|frigate|battleship|carrier|submarine/.test(k)
        ? 'destroyer'
        : 'mbt';
  return figureForClass(generic) ?? figureForClass('mbt') ?? 'mbt';
}

/**
 * A game's vehicle id without its nation and index: World of Tanks'
 * "usa:A83_T110E4" is the T110E4, World of Warships' "PASB018_Iowa_1944"
 * the Iowa 1944.
 */
export function bareName(id: string): string {
  return id
    .replace(/^[a-z]+:/i, '')
    .replace(/^[A-Z]{1,5}\d+[_-]/, '')
    .replace(/[_-]/g, ' ')
    .trim();
}

const templates = new TemplateCache();
/** The data was unloaded: the figures shown go, with the surfaces and the trees worked out on them. */
export function releaseTemplates(): void {
  templates.clear();
  zeros.clear();
}

/**
 * A figure's template, with its triangles where they are here: a pack figure's come from its worker for the vehicle
 * shown (`wholePackFigure`), and until then it has its size and joints only (`Template.bare`).
 */
export function templateOfFigure(name: string): Template | null {
  const e = CATALOG[name];
  const whole = wholePackFigure(name);
  if (whole) return whole;
  // On the page's thread a pack figure is asked of its source each time: it may have been let go and come back.
  if (whole === undefined && e && packFigureLoaded(name)) return e.build();
  return e ? templates.get(name, e.build) : null;
}

/** The figure's size: its longest side, m. */
export function sizeOf(t: { min: Vec3; max: Vec3 }): number {
  return Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2], 0.1);
}

/** The radius the heat spreads by when none is set: tight, so each hit reads as a spot - an eightieth of the vehicle, 3 cm to 1.5 m. */
export function autoRadius(size: number): number {
  return Math.max(0.03, Math.min(1.5, size * 0.0125));
}

/** A mark's radius: a hundred-and-tenth of the vehicle, 2 cm to 0.9 m. */
export function markRadius(size: number): number {
  return Math.max(0.02, Math.min(0.9, size * 0.009));
}

/** Whether a hit point is near enough the figure to be its (a stray point lies tens of metres off). */
export function onFigure(p: Vec3, t: { min: Vec3; max: Vec3 }): boolean {
  const pad = sizeOf(t) * 0.1;
  for (let k = 0; k < 3; k++) if (p[k] < t.min[k] - pad || p[k] > t.max[k] + pad) return false;
  return true;
}

/** A hit as drawn: where on the surface (figure frame, before the lift), the surface's normal there. */
export interface Mark {
  hit: VehicleHit;
  p: Vec3;
  n: Vec3 | null;
  /** Its own colour and size (times the usual), where the caller sets them (the hit analysis: by result, by calibre). */
  colour?: Rgb;
  scale?: number;
  /** Its radius drawn, m (the hit analysis's marks: the round's own calibre). */
  r?: number;
}

export interface HeatResult {
  mesh: HeatMesh;
  /** What the heat is on, a value a vertex: `mesh`, cut finer near the hits (`cutNear.ts`). */
  surface: HeatMesh;
  heat: Float32Array;
  /** The heat that fills the ramp, before the exposure. */
  auto: number;
  /** Hits drawn, hits left off (too far from the figure, or no point and no region). */
  drawn: number;
  off: number;
  /** The hits with a point, as placed on the surface. */
  marks: Mark[];
  /** For hits that name only a body region: hits per region, and where each region is. */
  regions: Map<Region, number> | null;
  centres: Map<Region, Vec3> | null;
}

/** The heat of `hits` on a figure's mesh: splatted where they struck, or by region for hits that only name one. */
export function heatOf(mesh: HeatMesh, hits: VehicleHit[], radius: number, tags: Uint8Array | null, byDamage = false): HeatResult {
  return whole(heatSteps(mesh, hits, radius, tags, byDamage));
}

/** Hits put onto the finer surface again, at most. */
const RESNAP_MOST = 5_000;

/** `heatOf` in steps; `cold`: the marks only, no heat (nothing shows it). */
export function* heatSteps(mesh: HeatMesh, hits: VehicleHit[], radius: number, tags: Uint8Array | null, byDamage = false, cold = false): Steps<HeatResult> {
  const placed: Landed[] = [];
  const placedHits: VehicleHit[] = [];
  const counts = new Map<Region, number>();
  let off = 0;
  for (const h of hits) {
    if (h.local) {
      if (!onFigure(h.local, mesh)) {
        off++;
        continue;
      }
      const r = h.region && tags ? regionOf(h.region) : null;
      placed.push({ p: h.local, dir: h.dir, weight: byDamage ? Math.max(0, h.damage ?? 0) : 1, tag: r ? REGIONS.indexOf(r) : undefined });
      placedHits.push(h);
    } else if (h.region && tags) {
      const r = regionOf(h.region);
      if (r) counts.set(r, (counts.get(r) ?? 0) + (byDamage ? Math.max(0, h.damage ?? 0) : 1));
      else off++;
    } else off++;
  }
  const reach = Math.max(radius * 4, sizeOf(mesh) * 0.08);
  let splats = yield* snapSteps(mesh, placed, reach, tags);
  let surface = mesh;
  if (!cold && !tags && placed.length) {
    surface = yield* cutNearSteps(mesh, splats, radius);
    // A hit goes onto the nearest corner: closer now. Of many the few centimetres do not show.
    if (surface !== mesh && placed.length <= RESNAP_MOST) splats = yield* snapSteps(surface, placed, reach, null);
  }
  // A point too far from the figure to be put on it is no mark: the figure is not the game's model there, or the
  // point is not on the vehicle. It is counted off the figure.
  const marks: Mark[] = [];
  splats.forEach((s, i) => {
    if (s.n) marks.push({ hit: placedHits[i], p: s.p, n: s.n });
    else off++;
  });
  let heat: Float32Array;
  let regions: Map<Region, number> | null = null;
  let centres: Map<Region, Vec3> | null = null;
  if (counts.size && tags && !placed.length) {
    heat = regionHeat(tags, counts);
    regions = counts;
    centres = regionCentres(mesh, tags);
  } else {
    heat = cold ? ZERO(mesh.count) : yield* splatSteps(surface, splats, radius, snapCell(surface, reach));
  }
  yield;
  // Region heat fills the ramp at the most-hit region; splats at a high percentile.
  const auto = regions ? Math.max(1, ...regions.values()) : heat === ZERO(mesh.count) ? 1 : autoSaturation(heat, surface);
  return { mesh, surface, heat, auto, drawn: marks.length + [...counts.values()].reduce((a, b) => a + b, 0), off, marks, regions, centres };
}

/** The key a hit is coloured by. */
export function colourKey(h: VehicleHit, by: ColourBy): string {
  switch (by) {
    case 'weapon':
      return weaponOf(h) || '?';
    case 'shooter':
      return h.shooter || '?';
    case 'match':
      return h.match || '?';
    case 'code':
      return h.code || '?';
    default:
      return h.outcome;
  }
}

/** Colours for the marks and arrows, and the legend: outcomes their own, other keys the most frequent first. */
export function categoryColours(hits: VehicleHit[], by: ColourBy): { of: (h: VehicleHit) => Rgb; legend: [string, Rgb][] } {
  if (by === 'none') return { of: () => [0.95, 0.95, 0.95], legend: [] };
  if (by === 'outcome') {
    const seen = new Set(hits.map((h) => h.outcome));
    return { of: (h) => OUTCOME_COLOURS[h.outcome], legend: (Object.keys(OUTCOME_COLOURS) as Outcome[]).filter((o) => seen.has(o)).map((o) => [o, OUTCOME_COLOURS[o]]) };
  }
  const counts = new Map<string, number>();
  for (const h of hits) counts.set(colourKey(h, by), (counts.get(colourKey(h, by)) ?? 0) + 1);
  // The most frequent get their own colours; the rest share grey.
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k]) => k);
  const colours = new Map(top.map((k, i) => [k, lapColor(i, top.length)] as const));
  const grey: Rgb = [0.6, 0.6, 0.6];
  return { of: (h) => colours.get(colourKey(h, by)) ?? grey, legend: top.map((k) => [k, colours.get(k)!]) };
}

export interface VehicleFrame {
  tris: VertexBuffer;
  lines: VertexBuffer;
}

/** A plate's outline: the sides of its triangles no other of its triangles shares, as pairs of points. */
const outlines = new WeakMap<Plate, Float32Array>();
export function plateOutline(p: Plate): Float32Array {
  let o = outlines.get(p);
  if (o) return o;
  const t = p.tris;
  const key = (i: number) => `${Math.round(t[i] * 1e4)},${Math.round(t[i + 1] * 1e4)},${Math.round(t[i + 2] * 1e4)}`;
  const sides = new Map<string, [number, number, number]>();
  for (let k = 0; k + 8 < t.length; k += 9)
    for (let e = 0; e < 3; e++) {
      const a = k + e * 3, b = k + ((e + 1) % 3) * 3;
      const ka = key(a), kb = key(b);
      const id = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const had = sides.get(id);
      if (had) had[2]++;
      else sides.set(id, [a, b, 1]);
    }
  const out: number[] = [];
  for (const [a, b, n] of sides.values()) if (n === 1) out.push(t[a], t[a + 1], t[a + 2], t[b], t[b + 1], t[b + 2]);
  o = Float32Array.from(out);
  outlines.set(p, o);
  return o;
}

/** What the scene is built from. */
export interface VehicleInput {
  figure: string;
  hits: VehicleHit[];
  look: VehicleLook;
  lut: Uint8Array;
  /** Changes when the colour ramp does. */
  lutKey: number;
  selected: VehicleHit | null;
  /** The armour plates drawn in place of the figure's surface, each coloured by its hits (`plates.ts`); null: the figure. */
  plates?: { list: Plate[]; counts: PlateCount[]; picked: number; colours?: Float32Array | null } | null;
  /** The marks placed already (the hit analysis's, on the plates at rest): drawn as they are, no heat. */
  marks?: Mark[] | null;
  /** The marks are drawn elsewhere (the hit analysis's instances): only picked here. */
  marksDrawn?: boolean;
  /** The surface is drawn elsewhere (the hit analysis's heat): not painted here. */
  noSurface?: boolean;
  /**
   * Near misses round the unit (`nearmiss/unit.ts`), in the figure's frame before its lift: drawn in the air round
   * the figure as small heat-coloured blobs (on the ground for shots that landed short), never on its surface.
   */
  misses?: UnitMiss[] | null;
}

/**
 * The scene, rebuilt only in the parts that changed: the fine mesh once per
 * figure, the heat when the hits or the radius change, the colours when the
 * exposure or the ramp do, the marks and lines when the hits or what they
 * show do.
 */
export class VehicleScene {
  private readonly frame: VehicleFrame = { tris: new VertexBuffer(), lines: new VertexBuffer() };
  private readonly surface = new VertexBuffer();
  /** The painted surface as the GPU keeps it (`gpuMeshes.ts`): uploaded once a change, never a frame. */
  readonly surfaceMesh = new SwapMesh();
  private surfaceVersion = 0;
  private surfaceShown = -1;
  private readonly meshes = new Map<string, HeatMesh>();
  private readonly tags = new Map<string, Uint8Array | null>();
  private heatKey: unknown[] = [];
  private meshJob: { figure: string; steps: Steps<HeatMesh> } | null = null;
  /** The heat being worked out, a slice a frame: whole, it held one frame for a tenth of a second and more. */
  private heatJob: Steps<HeatResult> | null = null;
  private paintKey: unknown[] = [];
  /** The surface being painted, a slice a frame. */
  private paintJob: { mesh: HeatMesh; steps: Steps<Float32Array> } | null = null;
  private markKey: unknown[] = [];
  result: HeatResult | null = null;
  /** The figure's lift onto the grid. */
  lift = 0;

  mesh(figure: string): HeatMesh | null {
    const m = this.meshes.get(figure);
    if (m) return m;
    const t = templateOfFigure(figure);
    return t && this.keep(figure, heatMeshOf(t));
  }

  private keep(figure: string, m: HeatMesh): HeatMesh {
    this.meshes.set(figure, m);
    // The vehicles looked at last: each is ten megabytes.
    for (const k of this.meshes.keys()) if (this.meshes.size > 6) this.meshes.delete(k);
    this.tags.set(figure, CATALOG[figure]?.domain === 'person' ? personRegions(m) : null);
    return m;
  }

  /** `mesh` within the frame's share of time: null while it is made, or there is no such figure. */
  private meshSoon(figure: string): HeatMesh | null {
    const m = this.meshes.get(figure);
    if (m) return m;
    if (this.meshJob?.figure !== figure) {
      const t = templateOfFigure(figure);
      this.meshJob = t && { figure, steps: heatMeshSteps(t) };
    }
    if (!this.meshJob) return null;
    const made = runSlice(this.meshJob.steps);
    if (!made) {
      markSlicePending();
      return null;
    }
    this.meshJob = null;
    return this.keep(figure, made.value);
  }

  /** The figure's box as drawn (lifted onto the grid). */
  bounds(figure: string): { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } | null {
    const m = templateOfFigure(figure);
    if (!m) return null;
    const lift = -m.min[1];
    return { minX: m.min[0], minY: 0, minZ: m.min[2], maxX: m.max[0], maxY: m.max[1] + lift, maxZ: m.max[2] };
  }

  /** The scene for `input`; the second value says whether anything was rebuilt. */
  build(input: VehicleInput): [VehicleFrame, boolean] {
    const mesh = this.meshSoon(input.figure);
    const { tris, lines } = this.frame;
    if (!mesh) {
      const changed = tris.count > 0 || lines.count > 0 || this.surfaceMesh.shown !== null;
      tris.reset();
      lines.reset();
      this.surfaceMesh.clear();
      this.surfaceShown = this.surfaceMesh.version;
      this.lift = -(templateOfFigure(input.figure)?.min[1] ?? 0);
      this.result = null;
      this.heatJob = null;
      this.paintJob = null;
      this.paintKey = [];
      this.heatKey = [];
      return [this.frame, changed];
    }
    const lift = -mesh.min[1];
    this.lift = lift;
    const radius = input.look.radius > 0 ? input.look.radius : autoRadius(sizeOf(mesh));
    let changed = false;
    const byDamage = input.look.heatBy === 'damage';
    // Plates carry their own colours, and heat switched off is not seen: the hits' marks alone then.
    const cold = !!input.plates || !input.look.showHeat;
    const hk = [mesh, input.hits, radius, input.marks, byDamage, cold];
    if (!same(hk, this.heatKey)) {
      this.heatKey = hk;
      if (input.marks) {
        this.heatJob = null;
        this.result = blank(mesh, input.marks);
        changed = true;
      } else {
        this.heatJob = heatSteps(mesh, input.hits, radius, this.tags.get(input.figure) ?? null, byDamage, cold);
        // The heat before stays while the new one is worked out, on its own vehicle only.
        if (this.result?.mesh !== mesh) {
          this.result = blank(mesh, NO_MARKS);
          changed = true;
        }
      }
    }
    if (this.heatJob) {
      const made = runSlice(this.heatJob);
      if (made) {
        this.heatJob = null;
        this.result = made.value;
        changed = true;
      } else markSlicePending();
    }
    const result = this.result!;
    const saturation = result.auto * Math.pow(2, -input.look.exposure);
    const pl = input.plates ?? null;
    // Plates are painted by their counts, whatever the heat.
    const pk = [mesh, pl ? null : result, pl ? 0 : saturation, input.lutKey, input.look.showHeat, pl?.list, pl?.counts, pl?.colours, !!input.noSurface];
    // A surface being painted is finished before the next: a slider dragged shows its way, not only its end.
    if (this.paintJob && (this.paintJob.mesh !== result.surface || pl || input.noSurface)) this.paintJob = null;
    if (!this.paintJob && !same(pk, this.paintKey)) {
      this.paintKey = pk;
      // A surface the hit analysis draws itself (its heat, `input.surface`) is not painted here.
      if (input.noSurface) this.surfaceMesh.clear();
      else if (pl) {
        this.surface.reset();
        paintPlates(pl.list, pl.counts, rampOfLut(input.lut), this.surface, lift, input.look.showHeat, pl.colours ?? null);
        // Onto the GPU once (the frames only draw it); the one before stays drawn until this one is there.
        const surface = this.surface;
        this.surfaceMesh.want(++this.surfaceVersion, () => ({ data: meshFromTris(surface.data, surface.count), count: surface.count }));
      } else {
        const heat = input.look.showHeat ? result.heat : ZERO(result.surface.count);
        this.paintJob = { mesh: result.surface, steps: paintMeshSteps(result.surface, heat, saturation, rampOfLut(input.lut), lift) };
      }
      this.markKey = [];
      changed = true;
    }
    if (this.paintJob) {
      const made = runSlice(this.paintJob.steps);
      if (made) {
        const { count } = this.paintJob.mesh;
        this.paintJob = null;
        this.surfaceMesh.want(++this.surfaceVersion, () => ({ data: made.value, count }));
        // The settings moved on meanwhile: once more, next frame.
        if (!same(pk, this.paintKey)) markSlicePending();
      } else markSlicePending();
    }
    const picked = pl ? pl.picked : -1;
    const mk = [result, input.look.showPoints, input.look.showArrows, input.look.colourBy, input.selected, input.marksDrawn ?? true, picked, pl?.list, input.misses, input.lutKey];
    if (!same(mk, this.markKey)) {
      this.markKey = mk;
      // The marks (the hit analysis draws its own as instances: `marksDrawn` false), the plate under the pointer outlined.
      tris.reset();
      lines.reset();
      if (input.marksDrawn !== false) drawMarks(tris, lines, result, input.look, mesh, lift, input.selected);
      if (input.misses?.length) drawMisses(tris, input.misses, mesh, lift);
      if (pl && picked >= 0 && picked < pl.list.length) {
        const o = plateOutline(pl.list[picked]);
        const white: Rgb = [1, 1, 1];
        for (let i = 0; i + 5 < o.length; i += 6) lines.line([o[i], o[i + 1] + lift, o[i + 2]], [o[i + 3], o[i + 4] + lift, o[i + 5]], white, 1);
      }
      changed = true;
    }
    if (this.surfaceMesh.version !== this.surfaceShown) {
      this.surfaceShown = this.surfaceMesh.version;
      changed = true;
    }
    return [this.frame, changed];
  }

  /**
   * The hit drawn nearest a point on the screen, within `px` pixels, or null:
   * `project` takes a world point to screen pixels (null behind the eye).
   */
  pick(project: (x: number, y: number, z: number) => [number, number] | null, at: [number, number], px = 14): VehicleHit | null {
    const r = this.result;
    if (!r) return null;
    let best: VehicleHit | null = null;
    let bestD = px;
    for (const m of r.marks) {
      const s = project(m.p[0], m.p[1] + this.lift, m.p[2]);
      if (!s) continue;
      const d = Math.hypot(s[0] - at[0], s[1] - at[1]);
      if (d < bestD) {
        bestD = d;
        best = m.hit;
      }
    }
    return best;
  }
}

/**
 * Near misses round the figure, each kind in its own shape and colour (`nearmiss/look.ts`): beside a diamond (an
 * octahedron: seen the same from every side), over a pyramid pointing up, under one pointing down, stopped by cover a
 * cube, and shots that landed short a ring flat on the ground. Hits are flat discs on the surface, so neither the
 * shape nor the colour of a miss can be taken for one. Each is sized by the figure (a hundred-and-tenth of it), the
 * crowded ones larger and less see-through, so where many passed still reads as heat.
 */
function drawMisses(tris: VertexBuffer, misses: readonly UnitMiss[], mesh: HeatMesh, lift: number): void {
  const r0 = markRadius(sizeOf(mesh)) * 1.4;
  const step = Math.max(1, Math.ceil(misses.length / 6000));
  for (let i = 0; i < misses.length; i += step) {
    const u = misses[i];
    const look = MISS_LOOK[u.ground ? 'short' : u.miss.kind] ?? MISS_LOOK.beside;
    const col: Rgb = [look.rgb[0], look.rgb[1], look.rgb[2]];
    const alpha = 0.6 + 0.35 * u.heat;
    const r = r0 * (0.7 + 0.8 * u.heat);
    const c: Vec3 = [u.p[0], u.p[1] + lift, u.p[2]];
    missShape(tris, look.shape, c, r, r0, col, alpha);
  }
}

/** One miss mark: `c` its middle, `r` its size, `r0` the figure's mark size (for the ring's lift). */
export function missShape(tris: VertexBuffer, shape: MissShape, c: Vec3, r: number, r0: number, col: Rgb, alpha: number): void {
  if (shape === 'ring') {
    // Flat on the ground, a hair above it so it is not lost in the grid; open in the middle (a disc is a hit).
    const y = c[1] + r0 * 0.05;
    const inner = r * 0.55;
    for (let k = 0; k < 12; k++) {
      const a0 = (k / 12) * Math.PI * 2;
      const a1 = ((k + 1) / 12) * Math.PI * 2;
      const o0: Vec3 = [c[0] + Math.cos(a0) * r, y, c[2] + Math.sin(a0) * r];
      const o1: Vec3 = [c[0] + Math.cos(a1) * r, y, c[2] + Math.sin(a1) * r];
      const i0: Vec3 = [c[0] + Math.cos(a0) * inner, y, c[2] + Math.sin(a0) * inner];
      const i1: Vec3 = [c[0] + Math.cos(a1) * inner, y, c[2] + Math.sin(a1) * inner];
      tris.triangle(i0, o0, o1, col, alpha);
      tris.triangle(i0, o1, i1, col, alpha);
    }
    return;
  }
  if (shape === 'cube') {
    const h = r * 0.75;
    const v = (x: number, y: number, z: number): Vec3 => [c[0] + x * h, c[1] + y * h, c[2] + z * h];
    const faces: [Vec3, Vec3, Vec3, Vec3][] = [
      [v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1)],
      [v(1, -1, -1), v(-1, -1, -1), v(-1, 1, -1), v(1, 1, -1)],
      [v(1, -1, 1), v(1, -1, -1), v(1, 1, -1), v(1, 1, 1)],
      [v(-1, -1, -1), v(-1, -1, 1), v(-1, 1, 1), v(-1, 1, -1)],
      [v(-1, 1, 1), v(1, 1, 1), v(1, 1, -1), v(-1, 1, -1)],
      [v(-1, -1, -1), v(1, -1, -1), v(1, -1, 1), v(-1, -1, 1)],
    ];
    for (const [a, b, d, e] of faces) {
      tris.triangle(a, b, d, col, alpha);
      tris.triangle(a, d, e, col, alpha);
    }
    return;
  }
  const px: Vec3 = [c[0] + r, c[1], c[2]], nx: Vec3 = [c[0] - r, c[1], c[2]];
  const pz: Vec3 = [c[0], c[1], c[2] + r], nz: Vec3 = [c[0], c[1], c[2] - r];
  const rim: [Vec3, Vec3][] = [[px, pz], [pz, nx], [nx, nz], [nz, px]];
  if (shape === 'up' || shape === 'down') {
    // A pyramid on a square base: its tip up (over) or down (under).
    const s = shape === 'up' ? 1 : -1;
    const base = (p: Vec3): Vec3 => [p[0], c[1] - s * r * 0.5, p[2]];
    const tip: Vec3 = [c[0], c[1] + s * r * 1.1, c[2]];
    const mid: Vec3 = [c[0], c[1] - s * r * 0.5, c[2]];
    for (const [a, b] of rim) {
      tris.triangle(tip, base(a), base(b), col, alpha);
      tris.triangle(mid, base(b), base(a), col, alpha);
    }
    return;
  }
  const py: Vec3 = [c[0], c[1] + r, c[2]], ny: Vec3 = [c[0], c[1] - r, c[2]];
  for (const [a, b] of rim) {
    tris.triangle(py, a, b, col, alpha);
    tris.triangle(ny, b, a, col, alpha);
  }
}

const NO_MARKS: Mark[] = [];
/** A surface without heat, with `marks` placed already. */
const blank = (mesh: HeatMesh, marks: Mark[]): HeatResult => ({ mesh, surface: mesh, heat: ZERO(mesh.count), auto: 1, drawn: marks.length, off: 0, marks, regions: null, centres: null });

const zeros = new Map<number, Float32Array>();
function ZERO(n: number): Float32Array {
  let z = zeros.get(n);
  if (!z) zeros.set(n, (z = new Float32Array(n)));
  return z;
}

function same(a: unknown[], b: unknown[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Two unit vectors across `n`. */
function across(n: Vec3): [Vec3, Vec3] {
  const t: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let a: Vec3 = [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]];
  const la = Math.hypot(...a) || 1;
  a = [a[0] / la, a[1] / la, a[2] / la];
  const b: Vec3 = [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]];
  return [a, b];
}

/**
 * Each hit as a disc on the surface, a dark rim round it so it reads over
 * the heat, sized by the damage it did where that is known; the killing
 * shot and the selected hit ringed; a penetration's path entry to exit; the
 * shots' ways in as arrows.
 */
function drawMarks(tris: VertexBuffer, lines: VertexBuffer, result: HeatResult, look: VehicleLook, mesh: HeatMesh, lift: number, selected: VehicleHit | null): void {
  const size = sizeOf(mesh);
  const hits = result.marks.map((m) => m.hit);
  const colours = categoryColours(hits, look.colourBy);
  const r0 = markRadius(size);
  const len = size * 0.12;
  let maxDamage = 0;
  for (const h of hits) if (h.damage !== null && h.damage > maxDamage) maxDamage = h.damage;
  const step = Math.max(1, Math.ceil(result.marks.length / 1500));
  // Fewer sides a disc when there are many: a thousand and more read as dots anyway.
  const segs = result.marks.length > 1000 ? 6 : 10;
  // Killing shots are ringed while they stand out; among dozens the rings only cover each other.
  const fewKills = hits.filter((h) => h.killingShot).length <= 12;
  const rim: Rgb = [0.08, 0.08, 0.1];
  for (let i = 0; i < result.marks.length; i++) {
    const m = result.marks[i];
    const h = m.hit;
    const col = m.colour ?? colours.of(h);
    // Just off the surface, along its normal (or towards where the shot came from).
    const n: Vec3 = m.n ?? (h.dir ? [-h.dir[0], -h.dir[1], -h.dir[2]] : [0, 1, 0]);
    const c: Vec3 = [m.p[0] + n[0] * r0 * 0.15, m.p[1] + lift + n[1] * r0 * 0.15, m.p[2] + n[2] * r0 * 0.15];
    const [a, b] = across(n);
    const k = h.damage !== null && maxDamage > 0 ? 0.7 + 0.8 * Math.sqrt(h.damage / maxDamage) : 1;
    const r = r0 * k * (h.killingShot ? 1.4 : 1) * (m.scale ?? 1);
    if (look.showPoints) {
      for (let s = 0; s < segs; s++) {
        const t0 = (s / segs) * Math.PI * 2, t1 = ((s + 1) / segs) * Math.PI * 2;
        const p0: Vec3 = [c[0] + (a[0] * Math.cos(t0) + b[0] * Math.sin(t0)) * r, c[1] + (a[1] * Math.cos(t0) + b[1] * Math.sin(t0)) * r, c[2] + (a[2] * Math.cos(t0) + b[2] * Math.sin(t0)) * r];
        const p1: Vec3 = [c[0] + (a[0] * Math.cos(t1) + b[0] * Math.sin(t1)) * r, c[1] + (a[1] * Math.cos(t1) + b[1] * Math.sin(t1)) * r, c[2] + (a[2] * Math.cos(t1) + b[2] * Math.sin(t1)) * r];
        tris.triangle(c, p0, p1, col, 1);
        lines.line(p0, p1, rim, 0.9);
      }
      if ((h.killingShot && fewKills) || h === selected) {
        const rr = r * (h === selected ? 2.6 : 2);
        const ring: Rgb = h === selected ? [1, 1, 1] : OUTCOME_COLOURS.kill;
        for (let s = 0; s < 24; s++) {
          const t0 = (s / 24) * Math.PI * 2, t1 = ((s + 1) / 24) * Math.PI * 2;
          lines.line(
            [c[0] + (a[0] * Math.cos(t0) + b[0] * Math.sin(t0)) * rr, c[1] + (a[1] * Math.cos(t0) + b[1] * Math.sin(t0)) * rr, c[2] + (a[2] * Math.cos(t0) + b[2] * Math.sin(t0)) * rr],
            [c[0] + (a[0] * Math.cos(t1) + b[0] * Math.sin(t1)) * rr, c[1] + (a[1] * Math.cos(t1) + b[1] * Math.sin(t1)) * rr, c[2] + (a[2] * Math.cos(t1) + b[2] * Math.sin(t1)) * rr],
            ring,
            1,
          );
        }
      }
      // A shell's path through the vehicle, from where it went in to where it ended.
      if (h.exit) {
        const e: Vec3 = [h.exit[0], h.exit[1] + lift, h.exit[2]];
        lines.line(c, e, col, 0.95);
        lines.line([e[0] - r * 0.6, e[1], e[2]], [e[0] + r * 0.6, e[1], e[2]], col, 0.95);
        lines.line([e[0], e[1] - r * 0.6, e[2]], [e[0], e[1] + r * 0.6, e[2]], col, 0.95);
      }
    }
    if (look.showArrows && h.dir && i % step === 0) arrow(lines, c, h.dir, len, col);
  }
}

/** An arrow along `dir` ending at `p`: where the shot came in from. */
function arrow(lines: VertexBuffer, p: Vec3, dir: Vec3, len: number, col: Rgb): void {
  const a: Vec3 = [p[0] - dir[0] * len, p[1] - dir[1] * len, p[2] - dir[2] * len];
  lines.line(a, p, col, 0.75);
  // Two barbs, across the arrow in the plane with the up axis (or forward when the arrow is upright).
  const side: Vec3 = Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const cx = dir[1] * side[2] - dir[2] * side[1], cy = dir[2] * side[0] - dir[0] * side[2], cz = dir[0] * side[1] - dir[1] * side[0];
  const cl = Math.hypot(cx, cy, cz) || 1;
  const b = len * 0.18;
  for (const s of [-1, 1]) {
    lines.line(p, [p[0] - dir[0] * b + (cx / cl) * b * 0.5 * s, p[1] - dir[1] * b + (cy / cl) * b * 0.5 * s, p[2] - dir[2] * b + (cz / cl) * b * 0.5 * s], col, 0.75);
  }
}

export type { Ramp };
