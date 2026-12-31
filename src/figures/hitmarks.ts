/**
 * The shots that struck a unit, in box replay: the mark each one left on it,
 * like battle damage, from the moment of the hit for as long as the unit is
 * there (or a set time, then fading). Each mark lies on the figure's surface
 * at the point the data gives, turned to the surface, sized by the shell's
 * calibre where the data says, and looks like what the hit did:
 *
 *   hole     it got through (penetration, critical, killing shot): a dark
 *            hole in a scorched ring
 *   splash   it did not (non-penetration): a bright splash of bare metal
 *   gouge    it did not, and struck at a glancing angle (more than 70
 *            degrees off the surface's normal): a long gouge along the shot,
 *            most likely a ricochet - the data does not tell one apart
 *   bullet   the data does not say what it did (aircraft, ships; in a War
 *            Thunder client replay every unit's hits but the recording
 *            player's own): a bullet or cannon hole
 *   scorch   an explosive round (HE, HEAT, HESH; War Thunder's `ammoType`),
 *            whatever it did: a dark soot star round a lighter centre,
 *            blackened in the middle where it got through
 *
 * A mark lies on the surface of the figure the unit is drawn as, and only
 * there: none while the unit is a box, a symbol or a stand-in for its model
 * on its way (the marks go onto the model, and are drawn from the frame the
 * model is), none whose surface faces away from the eye (no hint in the air),
 * none without a figure to lie on. It is drawn in the surface's plane, a
 * little nearer the eye along the line of sight (a depth offset, not a lift
 * off the surface). A data point far off every surface of the figure (another
 * model, or the point off) goes to the nearest surface as a plain grey dot,
 * approximate; so does a person's hit of which the data names the part alone
 * (Counter-Strike's hitgroups): in the part's middle, on the side the shot
 * came from, and its card says so. A mark on a gun is raised with the gun, one on a person's arm
 * or leg goes with it (`limbMarks.ts`), whether the built walk or the game's
 * own clips move them. A person's marks are on the body they are drawn as,
 * whatever they hold.
 *
 * A thin ring round each in the hit analysis' outcome colour
 * (`vehicle/scene.ts`), so this view and the Vehicles tab agree; the killing
 * shot's larger. Optionally a floating marker above the fresh hits as well,
 * facing the eye.
 *
 * Where it hit: the point the data gives in the unit's frame (forward, up,
 * right; metres), put onto the figure by a worker (`snap.ts`,
 * `markWorker.ts`) where the shot's line through it first meets the figure
 * (else its nearest surface): on the turret as it stood at the hit, the mark
 * turns with the turret after. The ground units' points are first brought
 * to the figures' scale, found from the battle's own shots (`fitScale`).
 *
 * Built on the CPU into the scene's triangles (both backends draw them), for
 * the hits in the time window only, at most `MAX_MARKS` a frame, newest
 * first; nothing is allocated per frame. The marks are worked out a few
 * milliseconds a frame (`hitMarksStep`) and put onto the figures in a
 * worker, so no frame waits for either. The marks drawn are kept (`drawn`)
 * for the pointer to find one and say whose it was.
 */

import { followSessionPacks } from './packModels';
import type { VertexBuffer } from '../race/geometry';
import type { Dataset } from '../state/types';
import { drain, explosiveAmmo, hitsFull, hitsOfSteps, hitsReady, OUTCOMES, type HitSet, type VehicleHit } from '../vehicle/hits';
import { localFromWorld, placeOf, placesOf, placesSteps, type HitPlaces } from '../vehicle/places';
import type { Vec3 } from '../race/geometry';
import { figureOfVehicle, OUTCOME_COLOURS, templateOfFigure } from '../vehicle/scene';
import { hitPartName, hitPartSide, namesOf, packUnitOf, platesHere } from '../vehicle/plates';
import { turretOf, type TurretBox } from './turret';
import { fitScale, gunJoints, reachOf, snapToFigure, SNAP_STRIDE, type GunJoint } from './snap';
import { aimSoon, aimSteps, type AimNow } from './aim';
import { markTurrets, mountsSoon, type GunNow, type MarkTurrets } from './mounts';
import { matchIndexSteps } from './match';
import { packGameOf } from './figurepack';
import { bodyOf, FireBody } from '../data/fires';
import { forgetJoints, limbTriangles, moveWithLimb, onLimb, partMiddle, standingHeight, trianglesFor, type Limbs, type LimbTriangles } from './limbMarks';
import { CATALOG } from './catalog';
import { splitHeld } from './heldName';
import type { FirePose } from './fires';

/** Marks drawn a frame at most in a browser: the nearest units' first, the newest of each first; the app draws all of them. */
export const MAX_MARKS = 1500;
/** A floating marker's radius on the figure, m, and its least on screen, px. */
export const MARK_M = 0.16;
export const MARK_MIN_PX = 3.5;
/** A mark on the surface: its hole's least radius on screen, px. */
export const DECAL_MIN_PX = 1.2;
/** Marks a frame may draw more than the last, from the frame they are ready, and a tenth of those on top. */
const RAMP = 100;
/** How far from a unit's own point its marks may lie, m: a bomber's wing, a battleship's bow. */
const REACH = 30;
const SHIP_REACH = 200;
/** Below this many pixels a mark's hole is not drawn. */
const FAR_PX = 0.2;
/** Seconds a floating marker stays over a fresh hit. */
export const FLOAT_S = 10;
/** The killing shot's mark, times an ordinary one. */
const KILL_SIZE = 1.4;
/** Seconds a fresh floating marker is drawn larger, to catch the eye. */
const POP_S = 0.3;
/** The share of its time a mark spends fading out at the end. */
const FADE = 0.3;
/** Outcomes up to this index in `OUTCOMES` got through (kill .. damage): an explosive round's blast has a hole. */
const HOLE_OUTCOMES = OUTCOMES.indexOf('damage');
/** A shot this far off the surface's normal or more glances off (cosine of 70 degrees). */
const GLANCING = 0.34;
/**
 * A data point farther than this from every surface of the figure does not fit it (another model, or the point off):
 * its mark is put on the nearest surface and drawn as approximate - at least this many metres, or this share of the
 * figure's box diagonal.
 */
export const APPROX_M = 0.25;
export const APPROX_SHARE = 0.06;
/**
 * A mark lies on the surface, drawn a little nearer the eye along the line of sight so the surface does not hide it (a
 * depth offset, not a lift off the surface: it stays where it is on screen from every side): this share of its radius,
 * or this many pixels, whichever is more; each layer over the one under it, a fifth of that again.
 */
export const DEPTH_SHARE = 0.1;
export const DEPTH_PX = 1.5;

/** What a mark looks like (see the top). */
export const Look = { Hole: 0, Splash: 1, Gouge: 2, Bullet: 3, Scorch: 4 } as const;
export type Look = (typeof Look)[keyof typeof Look];

export interface HitMarks {
  count: number;
  /** Sorted by time. */
  time: Float64Array;
  /** The unit hit: its track. */
  person: Int32Array;
  /** The round it was in (`Dataset.sessionId`), -1 for none. */
  session: Int32Array;
  /** The point (forward, up, right; m): on the hull, or on the turret as it stands at rest once snapped. */
  local: Float32Array;
  /** The surface's normal there, same frame; NaN until put onto the figure. */
  normal: Float32Array;
  /** The way the shot travelled, same frame (unit); NaN where not known. */
  dir: Float32Array;
  /** The shell's calibre, mm; NaN where not known. */
  calibre: Float32Array;
  /** Index into `OUTCOMES`. */
  outcome: Uint8Array;
  /** 1: an explosive round (`explosiveAmmo`). */
  explosive: Uint8Array;
  /** 1: the killing shot. */
  kill: Uint8Array;
  body: Uint8Array;
  /** What the mark looks like (`Look`), set once it is on the figure. */
  look: Uint8Array;
  /** On the turret: its pivot's x and z and its rest yaw; NaN for a point on the hull. */
  turret: Float32Array;
  /** The turret's yaw at the hit, radians; NaN where there is none. */
  yawHit: Float32Array;
  /** The hit, an index into `hitsOf(d).hits`. */
  hit: Int32Array;
  /** The unit's row at the hit, -1 for none found. */
  row: Int32Array;
  /** The vehicle hit, an index into `vehicles`. */
  vehicle: Int32Array;
  /**
   * Per vehicle hit: the figure its marks are put on, its marks, whether they are on the figure yet and whether that
   * was asked for. `lost`: there was no figure to put them on (they are not drawn: a mark never hangs in the air);
   * `guns` the figure's guns (`gunJoints`); `resolved` once the figure is the one the unit is drawn as at its hits
   * (`MarkView.kindOfRow`); `person`: a person, one entry each - people of one name are drawn as many figures - whose
   * marks go on the body they are drawn as, asked for once they are seen, with the triangles they lie on (`limbs`); `gen` counts the times it was put onto another figure (an answer for an older one is dropped).
   */
  vehicles: { figure: string; marks: number[]; done: boolean; asked: boolean; reach?: number; lost?: boolean; guns?: (GunJoint | null)[]; resolved?: boolean; gen?: number; keys?: Int32Array; person?: boolean; limbs?: LimbTriangles | null }[];
  /** The points and shots' ways as the data gave them (x y z, then dx dy dz, per mark): to put them onto another figure. */
  raw?: Float32Array;
  /** The figure's joint each mark's surface moves with (1-based, 0 none): a gun's marks are raised with it. */
  joint?: Uint8Array;
  /** 1 where the data's point lay far off every surface of the figure: put on the nearest, drawn as approximate; 2 where the data names the part alone (`partOnly`). */
  approx?: Uint8Array;
  /**
   * On a figure whose turrets turn on their own (a ship, `mounts.ts`): the turret part the mark is on (k + 1 for
   * `turretParts`' k-th; 0 none). It turns with that turret's own rows, from where the turret stands as built.
   */
  part?: Uint8Array;
  /** The part each hit is known to have struck (`HitPart` in `snap.ts`: any, hull, turret); a game's part names map onto these. */
  on?: Uint8Array;
  /** The units hit, and each one's marks in time order (`marks` from `start[i]` to `start[i + 1]`). */
  persons: Int32Array;
  /** A person's marks: which of its vehicle's each is (`vehicles[].limbs`). */
  slot?: Int32Array;
  start: Int32Array;
  marks: Int32Array;
  /** Per unit hit: its marks' largest hole (m), to leave a unit out whose marks would all be below a pixel. */
  largest: Float32Array;
  /** The ground units' points times this are in the figures' metres (`fitScale`); NaN until found, and whether that was asked for. */
  scale: number;
  scaleAsked: boolean;
}

function empty(n: number): HitMarks {
  return {
    count: n,
    time: new Float64Array(n),
    person: new Int32Array(n),
    session: new Int32Array(n),
    local: new Float32Array(n * 3),
    normal: new Float32Array(n * 3).fill(NaN),
    dir: new Float32Array(n * 3).fill(NaN),
    calibre: new Float32Array(n).fill(NaN),
    outcome: new Uint8Array(n),
    explosive: new Uint8Array(n),
    kill: new Uint8Array(n),
    body: new Uint8Array(n),
    look: new Uint8Array(n),
    turret: new Float32Array(n * 3).fill(NaN),
    yawHit: new Float32Array(n).fill(NaN),
    hit: new Int32Array(n),
    row: new Int32Array(n),
    vehicle: new Int32Array(n),
    vehicles: [],
    raw: new Float32Array(n * 6).fill(NaN),
    joint: new Uint8Array(n),
    approx: new Uint8Array(n),
    part: new Uint8Array(n),
    persons: new Int32Array(0),
    start: new Int32Array(1),
    marks: new Int32Array(0),
    largest: new Float32Array(0),
    scale: NaN,
    scaleAsked: false,
  };
}

const NONE = empty(0);

/** The working out's steps so far: how many, the longest (ms) and which it was - for the frame time check. */
export const stepStats = { steps: 0, longest: 0, at: 0 };

/** A dataset's marks, and whether they were made from hits read with every hit column (`hitsFull`). */
const cache = new WeakMap<Dataset, { marks: HitMarks; full: boolean }>();
const jobs = new WeakMap<Dataset, Generator<void, HitMarks, void>>();

/** The hit marks of a dataset (`HitMarks`), worked out once: all at once (tests, tools). */
export function hitMarksOf(d: Dataset): HitMarks {
  return hitMarksStep(d, Infinity)!;
}

/**
 * The hit marks of a dataset once they are worked out, else null: each call
 * goes on with the work for about `budgetMs` (the hits, their places, the
 * marks: `marksSteps`), so a frame that asks is not held up by it.
 */
export function hitMarksStep(d: Dataset, budgetMs: number): HitMarks | null {
  const done = cache.get(d);
  // Made again once the hits' columns they were made without are here (the columns on demand).
  if (done && (done.full || !hitsReady(d))) return done.marks;
  let g = jobs.get(d);
  if (!g) {
    // The hits' columns still in the files: asked for, no marks until they are here.
    if (!hitsReady(d)) return done?.marks ?? null;
    g = marksSteps(d);
    jobs.set(d, g);
  }
  const end = performance.now() + budgetMs;
  for (;;) {
    const s0 = performance.now();
    const r = g.next();
    const ms = performance.now() - s0;
    stepStats.steps++;
    if (ms > stepStats.longest) {
      stepStats.longest = ms;
      stepStats.at = stepStats.steps;
    }
    if (r.done) {
      cache.set(d, { marks: r.value, full: hitsFull(d) });
      jobs.delete(d);
      // Every vehicle's marks put onto its figure in the worker now, before they are drawn.
      if (markWorker()) placeVehicles(r.value);
      return r.value;
    }
    if (performance.now() >= end) return null;
  }
}

/** The marks of a dataset in steps: every hit with a point whose unit's track is found. */
export function* marksSteps(d: Dataset): Generator<void, HitMarks, void> {
  const set = yield* hitsOfSteps(d);
  if (!set.hits.length) return NONE;
  const places = yield* placesSteps(d, set);
  yield;
  // The turrets' aim, worked out once for the dataset, in steps of its own.
  yield* aimSteps(d);
  yield;
  // The catalogue's names, for each vehicle's figure below.
  yield* matchIndexSteps();
  yield;
  return yield* marksFromSteps(d, set, places);
}

/** The marks of a hit set (`marksSteps` without the steps). */
export function marksFrom(d: Dataset, set: HitSet): HitMarks {
  return drain(marksFromSteps(d, set, placesOf(d, set)));
}

/** Whether a hit on a person has no point, only the part the data names. */
export const partOnly = (h: VehicleHit): boolean => h.kind === 'hit' && !h.local && h.vehicle === 'soldier' && !!partMiddle(h.region);

/** The way a shot came at the person at `row` from where its shooter stood, in the person's frame (unit); null not known. */
function wayFrom(d: Dataset, row: number, places: HitPlaces, h: VehicleHit): Vec3 | null {
  const from = placeOf(places, h, 'shooter');
  const at = from && localFromWorld(d, row, from[0], from[1], from[2]);
  const far = at ? Math.hypot(at[0], at[1], at[2]) : 0;
  return at && far > 0.5 ? [-at[0] / far, -at[1] / far, -at[2] / far] : null;
}

function* marksFromSteps(d: Dataset, set: HitSet, places: HitPlaces): Generator<void, HitMarks, void> {
  const keep: { h: VehicleHit; person: number; row: number }[] = [];
  let sorted = true;
  let step = 0;
  for (const h of set.hits) {
    if (++step % 4096 === 0) yield;
    if (h.kind !== 'hit' || !(h.local || partOnly(h))) continue;
    const row = places.rows[h.id * 2] ?? -1;
    const person = h.victimPerson >= 0 ? h.victimPerson : row >= 0 && d.personId ? d.personId[row] : -1;
    if (person < 0) continue;
    if (keep.length && keep[keep.length - 1].h.time > h.time) sorted = false;
    keep.push({ h, person, row: h.side === 'victim' ? h.row : row });
  }
  if (!keep.length) return NONE;
  // In time order already where the rows are (most data): a sort of many hits is too long for one step.
  if (!sorted) keep.sort((a, b) => a.h.time - b.h.time);
  yield;
  const aim = yield* aimSteps(d);
  // The struck units' aim worked out in steps first (`Aim` works each out when first asked, whole).
  if (aim) yield* aim.personsSteps(new Set(keep.filter((k) => k.row >= 0).map((k) => aim.whose(k.row))));
  const now: AimNow = { yaw: NaN, pitch: NaN };
  const out = empty(keep.length);
  const index = new Map<string, number>();
  const figures = new Map<string, string>();
  // The recording's game as the model packs tell it: a unit id two games' packs both have is drawn as this game's.
  const game = packGameOf(set.vehicles.keys());
  for (let k = 0; k < keep.length; k++) {
    if (k % 1024 === 1023) yield;
    const { h, person, row } = keep[k];
    out.time[k] = h.time;
    out.person[k] = person;
    out.session[k] = d.sessionId && h.row >= 0 && h.row < d.count ? d.sessionId[h.row] : -1;
    out.outcome[k] = OUTCOMES.indexOf(h.outcome);
    out.kill[k] = h.killingShot ? 1 : 0;
    out.hit[k] = h.id;
    out.row[k] = row;
    // A person is hit by a rifle's bullet where nothing says with what, not by a tank's shell.
    if (h.calibre !== null) out.calibre[k] = h.calibre;
    else if (h.vehicle === 'soldier' || set.vehicles.get(h.vehicle)?.kind === 'person') out.calibre[k] = PERSON_CALIBRE_MM;
    out.explosive[k] = explosiveAmmo(h.ammoType) ? 1 : 0;
    const info = set.vehicles.get(h.vehicle);
    out.body[k] = bodyOf(info?.kind || h.vehicle);
    out.look[k] = lookOf(OUTCOMES[out.outcome[k]], NaN, out.explosive[k] === 1);
    if (aim && row >= 0 && out.body[k] === FireBody.Ground) out.yawHit[k] = aim.at(row, h.time, now).yaw;
    let figure = figures.get(h.vehicle);
    if (figure === undefined) figures.set(h.vehicle, (figure = figureOfVehicle(info ?? { id: h.vehicle, name: '', kind: '' }, game)));
    const human = h.vehicle === 'soldier' || info?.kind === 'person' || CATALOG[figure]?.domain === 'person';
    const who = human ? `${h.vehicle}\u0001${person}` : h.vehicle;
    let v = index.get(who);
    if (v === undefined) {
      v = out.vehicles.length;
      index.set(who, v);
      out.vehicles.push({ figure, marks: [], done: false, asked: false, ...(human ? { person: true } : {}) });
      // Finding a vehicle's figure goes through the catalogue's names: a step of its own.
      yield;
    }
    out.vehicle[k] = v;
    out.vehicles[v].marks.push(k);
    // The part the hit names (a local model pack's hit part names, `vehicle/plates.ts`): on the turret or the hull.
    const unit = packUnitOf(out.vehicles[v].figure);
    const side = unit ? hitPartSide(hitPartName(h, namesOf(unit.game)), platesHere(out.vehicles[v].figure)) : 0;
    if (side) (out.on ??= new Uint8Array(keep.length))[k] = side;
    if (h.local) {
      out.local.set(h.local, k * 3);
      if (h.region) out.local[k * 3 + 1] = standingHeight(h.region, h.local[1]);
    } else {
      out.local.set(partMiddle(h.region)!, k * 3);
      out.approx![k] = 2;
    }
    const dir = h.dir ?? (h.local ? null : wayFrom(d, row, places, h));
    if (dir) out.dir.set(dir, k * 3);
    out.raw!.set(out.local.subarray(k * 3, k * 3 + 3), k * 6);
    out.raw!.set(out.dir.subarray(k * 3, k * 3 + 3), k * 6 + 3);
  }
  yield;
  yield* indexSteps(out);
  return out;
}

/** The marks by the unit hit (`HitMarks.persons`, `start`, `marks`, `largest`), in time order within each. */
export function indexByUnit(m: HitMarks): void {
  drain(indexSteps(m));
}

/** `indexByUnit` in steps of a few thousand marks. */
function* indexSteps(m: HitMarks): Generator<void, void, void> {
  const slot = new Map<number, number>();
  for (let k = 0; k < m.count; k++) {
    if (k % 8192 === 8191) yield;
    if (!slot.has(m.person[k])) slot.set(m.person[k], slot.size);
  }
  m.persons = Int32Array.from(slot.keys());
  m.start = new Int32Array(slot.size + 1);
  m.largest = new Float32Array(slot.size);
  for (let k = 0; k < m.count; k++) {
    if (k % 8192 === 8191) yield;
    const i = slot.get(m.person[k])!;
    m.start[i + 1]++;
    m.largest[i] = Math.max(m.largest[i], holeRadius(m.calibre[k], m.body[k]) * (m.kill[k] ? KILL_SIZE : 1));
  }
  for (let i = 0; i < slot.size; i++) m.start[i + 1] += m.start[i];
  const fill = m.start.slice(0, slot.size);
  m.marks = new Int32Array(m.count);
  for (let k = 0; k < m.count; k++) {
    if (k % 8192 === 8191) yield;
    m.marks[fill[slot.get(m.person[k])!]++] = k;
  }
}

/**
 * What a mark looks like by what the hit did and how square the shot struck
 * (|cos| to the normal; NaN unknown); an explosive round's is its blast, whatever it did.
 */
export function lookOf(outcome: string | undefined, square: number, explosive = false): Look {
  if (explosive) return Look.Scorch;
  switch (outcome) {
    case 'kill':
    case 'module':
    case 'critical':
    case 'severe':
    case 'damage':
      return Look.Hole;
    case 'nodamage':
      return Number.isFinite(square) && square < GLANCING ? Look.Gouge : Look.Splash;
    default:
      return Look.Bullet;
  }
}

/**
 * The worker that puts the marks onto the figures (`markWorker.ts`): a
 * figure takes up to a hundred milliseconds to build, too long for a frame.
 * Without workers (tests, tools) it is done where it is asked for.
 */
let worker: Worker | null | undefined;
/** The requests out: by id, which marks they are for. */
const pending = new Map<number, { m: HitMarks; v: number; gen?: number }>();
let nextId = 1;

interface Placed {
  id: number;
  box: TurretBox | null;
  snapped: Float32Array | null;
  /** The figure's box's diagonal, m. */
  reach?: number;
  /** The answer to a scale's fit (`askScale`) instead. */
  scale?: number;
  /** The figure's guns (`gunJoints`). */
  guns?: (GunJoint | null)[];
  /** A person's: the triangles the marks lie on. */
  limbs?: LimbTriangles | null;
  /** Its turrets that turn on their own (`markTurrets`). */
  turrets?: MarkTurrets | null;
}

/** Every vehicle's marks put onto its figure, but the people's: theirs once they are seen (`HitMarkLayer.build`), on the body they are drawn as. */
function placeVehicles(m: HitMarks): void {
  for (let v = 0; v < m.vehicles.length; v++) if (!m.vehicles[v].person) placeOnFigure(m, v);
}

function markWorker(): Worker | null {
  if (worker === undefined) {
    try {
      worker = typeof Worker === 'undefined' ? null : new Worker(new URL('./markWorker.ts', import.meta.url), { type: 'module' });
      // A session's shared packs: marks go onto the same figures the units are drawn as.
      if (worker) followSessionPacks((msg) => worker?.postMessage(msg));
      worker?.addEventListener('message', (e: MessageEvent<Placed>) => {
        const job = pending.get(e.data.id);
        if (!job) return;
        pending.delete(e.data.id);
        if (e.data.scale !== undefined) {
          job.m.scale = e.data.scale;
          // Every vehicle's marks onto its figure now, at that scale.
          placeVehicles(job.m);
          return;
        }
        // Asked for a figure the vehicle has since left for another (`retarget`): that one's answer comes on its own.
        if ((job.m.vehicles[job.v].gen ?? 0) !== (job.gen ?? 0)) return;
        applyPlaced(job.m, job.v, e.data.box, e.data.snapped, e.data.reach, e.data.guns, e.data.turrets, e.data.limbs);
      });
    } catch {
      worker = null;
    }
  }
  return worker;
}

/** Ground hits a scale's fit looks at, at most, from the vehicles hit most. */
const FIT_HITS = 400;

/** The vehicles a scale's fit looks at (`fitScale`): the ground ones hit most, with their shots' points and ways. */
function fitRequest(m: HitMarks): { figure: string; pts: Float32Array; dir: Float32Array }[] {
  const order = m.vehicles
    .map((x, v) => ({ v, n: x.marks.filter((k) => m.body[k] === FireBody.Ground && Number.isFinite(m.dir[k * 3])).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n);
  const out: { figure: string; pts: Float32Array; dir: Float32Array }[] = [];
  let taken = 0;
  for (const { v } of order) {
    if (taken >= FIT_HITS) break;
    const list = m.vehicles[v].marks.filter((k) => m.body[k] === FireBody.Ground && Number.isFinite(m.dir[k * 3])).slice(0, FIT_HITS - taken);
    taken += list.length;
    out.push({ figure: m.vehicles[v].figure, pts: Float32Array.from(list.flatMap((k) => [m.local[k * 3], m.local[k * 3 + 1], m.local[k * 3 + 2]])), dir: Float32Array.from(list.flatMap((k) => [m.dir[k * 3], m.dir[k * 3 + 1], m.dir[k * 3 + 2]])) });
  }
  return out;
}

/** The points, turret yaws and shot ways of a vehicle's marks, for the snap. */
function request(m: HitMarks, v: number): { pts: Float32Array; yaw: Float32Array; dir: Float32Array; on: Uint8Array } {
  const list = m.vehicles[v].marks;
  const pts = new Float32Array(list.length * 3);
  const yaw = new Float32Array(list.length);
  const dir = new Float32Array(list.length * 3);
  const on = new Uint8Array(list.length);
  for (let i = 0; i < list.length; i++) {
    const k = list[i];
    for (let a = 0; a < 3; a++) {
      pts[i * 3 + a] = m.local[k * 3 + a];
      dir[i * 3 + a] = m.dir[k * 3 + a];
    }
    yaw[i] = m.yawHit[k];
    on[i] = m.on ? m.on[k] : 0;
  }
  return { pts, yaw, dir, on };
}

/**
 * Puts a vehicle's marks onto its figure: in the worker (true once they are
 * there), or here where there is none.
 */
export function placeOnFigure(m: HitMarks, v: number): boolean {
  const veh = m.vehicles[v];
  if (veh.done) return true;
  const w = markWorker();
  if (w) {
    // The scale first (the worker answers it before any vehicle), then each vehicle at it.
    if (!Number.isFinite(m.scale)) {
      if (!m.scaleAsked) {
        m.scaleAsked = true;
        const id = nextId++;
        pending.set(id, { m, v: -1 });
        w.postMessage({ id, fit: fitRequest(m) });
      }
      return false;
    }
    if (!veh.asked) {
      veh.asked = true;
      const id = nextId++;
      pending.set(id, { m, v, gen: veh.gen ?? 0 });
      const r = request(m, v);
      const scale = scaleOf(m, v);
      w.postMessage({ id, figure: veh.figure, ...r, scale, ...(veh.person ? { person: true } : {}) }, [r.pts.buffer, r.yaw.buffer, r.dir.buffer, r.on.buffer]);
    }
    return false;
  }
  if (!Number.isFinite(m.scale)) {
    const fit = fitRequest(m).flatMap((f) => {
      const t = templateOfFigure(f.figure);
      return t ? [{ t, pts: f.pts, dir: f.dir }] : [];
    });
    m.scale = fitScale(fit);
  }
  const t = templateOfFigure(veh.figure);
  const r = request(m, v);
  const snapped = t ? snapToFigure(t, r.pts, r.yaw, r.dir, scaleOf(m, v), r.on) : null;
  applyPlaced(m, v, t ? turretOf(t) : null, snapped, t ? reachOf(t) : undefined, t ? gunJoints(t) : undefined, t ? markTurrets(t) : null, veh.person && t && snapped ? limbTriangles(t, snapped) : null);
  return true;
}

/**
 * Puts a vehicle's marks onto another figure (the one its unit is drawn as): back to the points the data gave, asked
 * of the worker again; none drawn until they are on it.
 */
export function retarget(m: HitMarks, v: number, figure: string): void {
  const veh = m.vehicles[v];
  veh.figure = figure;
  veh.done = false;
  veh.asked = false;
  veh.lost = false;
  veh.guns = undefined;
  veh.reach = undefined;
  veh.keys = undefined;
  veh.limbs = undefined;
  veh.gen = (veh.gen ?? 0) + 1;
  for (const k of veh.marks) {
    if (m.raw) {
      m.local.set(m.raw.subarray(k * 6, k * 6 + 3), k * 3);
      m.dir.set(m.raw.subarray(k * 6 + 3, k * 6 + 6), k * 3);
    }
    m.normal.fill(NaN, k * 3, k * 3 + 3);
    m.turret.fill(NaN, k * 3, k * 3 + 3);
    if (m.joint) m.joint[k] = 0;
    if (m.part) m.part[k] = 0;
    if (m.approx && m.approx[k] === 1) m.approx[k] = 0;
  }
}

/**
 * The figure a vehicle's marks go on: the one its unit is drawn as at its first hit (`MarkView.kindOfRow`), where
 * that is known; once a vehicle.
 */
function resolveFigure(m: HitMarks, v: number, view: MarkView): void {
  const veh = m.vehicles[v];
  if (veh.resolved || !view.kindOfRow) return;
  veh.resolved = true;
  const row = m.row[veh.marks[0]];
  const want = row >= 0 ? view.kindOfRow(row) : null;
  if (want && want !== veh.figure) retarget(m, v, want);
}

/** The body a figure's name stands for: a person holding an item (`heldName`) is the person. */
export function bodyKind(kind: string): string {
  return splitHeld(kind)?.person ?? kind;
}

/** A person's marks go on the body they are drawn as now (`kind`): put onto it where they were on another. */
function onBody(m: HitMarks, v: number, kind: string | undefined): void {
  const veh = m.vehicles[v];
  if (!veh.person || !kind) return;
  veh.resolved = true;
  const want = bodyKind(kind);
  if (want !== veh.figure && CATALOG[want]?.domain === 'person') retarget(m, v, want);
}

/**
 * A point (`p`, figure frame, turret at rest) on a gun raised to `pitch` from its elevation as built, as the gun's
 * vertices are (`articulate` in instances.ts); `point` false: a direction (a normal, a shot's way).
 */
export function raiseWithGun(p: number[], g: GunJoint, pitch: number, point: boolean): void {
  const dx = Math.cos(g.rest), dz = Math.sin(g.rest);
  const tx = point ? g.pivot[0] : 0, ty = point ? g.pivot[1] : 0, tz = point ? g.pivot[2] : 0;
  const wx = p[0] - tx, wy = p[1] - ty, wz = p[2] - tz;
  const along = wx * dx + wz * dz;
  const sx = wx - dx * along, sz = wz - dz * along;
  const a = pitch - g.pitch;
  const c = Math.cos(a), s = Math.sin(a);
  const al = along * c - wy * s;
  p[0] = tx + dx * al + sx;
  p[1] = ty + along * s + wy * c;
  p[2] = tz + dz * al + sz;
}

/** The scale a vehicle's points take: the battle's for a ground unit's, else as they are. */
function scaleOf(m: HitMarks, v: number): number {
  const k = m.vehicles[v].marks[0];
  return k !== undefined && m.body[k] === FireBody.Ground && Number.isFinite(m.scale) ? m.scale : 1;
}

/** A vehicle's marks as snapped (`snapToFigure`): the point, the normal, the turret, the look. */
function applyPlaced(m: HitMarks, v: number, box: TurretBox | null, snapped: Float32Array | null, reach?: number, guns?: (GunJoint | null)[], own?: MarkTurrets | null, limbs?: LimbTriangles | null): void {
  const veh = m.vehicles[v];
  veh.done = true;
  veh.reach = reach;
  veh.guns = guns;
  veh.limbs = limbs;
  if (limbs) {
    const slot = (m.slot ??= new Int32Array(m.count));
    veh.marks.forEach((k, i) => (slot[k] = i));
  }
  // Several turrets that turn on their own (a ship): each mark on a turret goes with that turret (`part`).
  veh.keys = own?.keys;
  // No figure to put them on: not drawn (where the data says, they would hang in the air beside the unit).
  veh.lost = !snapped;
  // Farther than this from every surface (m): the data's point does not fit the figure; put on the nearest, approximate.
  const far = Math.max(APPROX_M, APPROX_SHARE * (reach ?? 0));
  veh.marks.forEach((k, i) => {
    const o = i * SNAP_STRIDE;
    if (!snapped || !Number.isFinite(snapped[o])) {
      // No surface to put it on: not drawn.
      m.normal.fill(NaN, k * 3, k * 3 + 3);
      return;
    }
    m.local.set(snapped.subarray(o, o + 3), k * 3);
    m.normal.set(snapped.subarray(o + 3, o + 6), k * 3);
    if (m.joint) m.joint[k] = guns?.[snapped[o + 7]] ? snapped[o + 7] : 0;
    if (m.approx && m.approx[k] !== 2) m.approx[k] = snapped[o + 8] > far ? 1 : 0;
    const jp = own ? (own.of[snapped[o + 7] - 1] ?? 0) : 0;
    if (jp > 0 && m.part) {
      // On one of a ship's turrets, as it stands as built: turned from there by that turret's own yaw.
      m.part[k] = jp;
      m.turret.set(own!.at.subarray((jp - 1) * 3, jp * 3), k * 3);
    } else if (snapped[o + 6] === 1 && box) {
      m.turret[k * 3] = box.px;
      m.turret[k * 3 + 1] = box.pz;
      m.turret[k * 3 + 2] = box.rest;
      // The way the shot went, into the turret's frame at rest too.
      const a = -(m.yawHit[k] - box.rest);
      const c = Math.cos(a), s = Math.sin(a);
      const dx = m.dir[k * 3], dz = m.dir[k * 3 + 2];
      m.dir[k * 3] = dx * c - dz * s;
      m.dir[k * 3 + 2] = dx * s + dz * c;
    }
    const sq = Math.abs(m.dir[k * 3] * snapped[o + 3] + m.dir[k * 3 + 1] * snapped[o + 4] + m.dir[k * 3 + 2] * snapped[o + 5]);
    m.look[k] = lookOf(OUTCOMES[m.outcome[k]], sq, m.explosive[k] === 1);
  });
}

/** The unit's pose for a mark, as the fires take it, and the row it is at now (for its turret). */
export interface MarkPose extends FirePose {
  row: number;
  /**
   * The figure the unit is drawn as this frame ('' as a box or a symbol), and whether it is that figure itself (false:
   * a stand-in while its model is on its way). Undefined: not known (tools), drawn as before. A unit's marks are drawn
   * only on the figure they were put on, once it is drawn.
   */
  kind?: string;
  real?: boolean;
  /** A person who moves, as drawn this frame: their marks go with their limbs (`limbMarks.ts`). */
  limbs?: Limbs;
}

export interface MarkView {
  t: number;
  /** Seconds a mark stays; Infinity: as long as the unit is there. */
  seconds: number;
  /** A floating marker over each hit of the last `FLOAT_S` seconds too. */
  float: boolean;
  /** The round shown, -1 all. */
  session: number;
  /** The outcomes not drawn, one bit per `OUTCOMES` index (figures/hitShow.ts); 0: every hit. */
  hide?: number;
  eye: ArrayLike<number>;
  pixelSize: (x: number, y: number, z: number) => number;
  /** Whether a unit there, `r` wide to every side, may be in the picture; not given: all are looked at. */
  inSight?: (x: number, y: number, z: number, r: number) => boolean;
  /** Data units in a metre. */
  units: number;
  /** This viewer's marks times their calibre (`TeamSettings.hitMarkScale`; 1: the calibre). */
  markScale: number;
  poseOf: (person: number, body: FireBody, out: MarkPose) => boolean;
  /** How the person `poseOf` was just asked about moves, where that is worked out for those in the picture alone (the GPU's crowds). */
  limbsOf?: () => Limbs | undefined;
  /** The dataset, for the turret's yaw now. */
  dataset: Dataset;
  /** The figure a unit is drawn as at a row (`FigureReplay.kindOf`): its marks are put on that one. */
  kindOfRow?: (row: number) => string | null;
}

/** The last index whose time is at or before `t`, -1 for none. */
export function lastAtOrBefore(time: Float64Array, n: number, t: number): number {
  let lo = 0, hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (time[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * The calibre a mark is drawn at where the data gives none, mm, by what was hit: a 20 mm cannon round on an
 * aircraft, a 75 mm tank gun round on a ground unit, a 127 mm (5 inch) shell on a ship. The tip says it was not known.
 */
export const FALLBACK_CALIBRE_MM: Record<FireBody, number> = { [FireBody.Ground]: 75, [FireBody.Air]: 20, [FireBody.Ship]: 127 };

/** The same for a person, mm. */
export const PERSON_CALIBRE_MM = 9;

/** The calibre a mark is drawn at, mm: the data's, else `FALLBACK_CALIBRE_MM`. */
export function markCalibre(calibre: number, body: number): number {
  return Number.isFinite(calibre) && calibre > 0 ? calibre : (FALLBACK_CALIBRE_MM[body as FireBody] ?? FALLBACK_CALIBRE_MM[FireBody.Ground]);
}

/** A mark's hole radius, m: half the calibre (`markCalibre`), the round's own width. */
export function holeRadius(calibre: number, body: number): number {
  return markCalibre(calibre, body) / 2000;
}

/** The least and most a viewer may scale the marks by (`TeamSettings.hitMarkScale`). */
export const MARK_SCALE_MIN = 0.25;
export const MARK_SCALE_MAX = 20;

/**
 * A mark's hole radius in world units: the calibre at the unit's true scale (`unitsPerMetre`), times this
 * viewer's own `markScale` (1: the calibre). Never by the figure's drawn size (the figure-size setting, the
 * least on-screen length, a model pack's figure or a stand-in): every member sees the same mark for the same data.
 */
export function markRadius(calibre: number, body: number, unitsPerMetre: number, markScale = 1): number {
  const k = Number.isFinite(markScale) && markScale > 0 ? Math.min(MARK_SCALE_MAX, Math.max(MARK_SCALE_MIN, markScale)) : 1;
  return holeRadius(calibre, body) * unitsPerMetre * k;
}

/** People whose marks a frame asks to be put onto their figures, at most. */
const ASKS = 16;

/** A disc's corners round, unit circle. */
const RING = Array.from({ length: 9 }, (_, i) => [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)]);
const OUTLINE: [number, number, number] = [0.03, 0.03, 0.05];
const WHITE: [number, number, number] = [1.6, 1.6, 1.6];
const BLACK: [number, number, number] = [0.02, 0.02, 0.02];
const SCORCH: [number, number, number] = [0.11, 0.09, 0.07];
const METAL: [number, number, number] = [0.85, 0.85, 0.8];
const DENT: [number, number, number] = [0.42, 0.42, 0.4];
const RIM: [number, number, number] = [0.55, 0.55, 0.53];
/** An explosive round's blast: soot, and the lighter, burnt-off centre. */
const SOOT: [number, number, number] = [0.05, 0.045, 0.04];
const ASH: [number, number, number] = [0.36, 0.32, 0.27];
/** An approximate mark's dot (`HitMarkLayer.approximate`). */
const APPROX_GREY: [number, number, number] = [0.62, 0.62, 0.6];
/** The soot star's corners: eight points out, eight in between, round the unit circle. */
const STAR = Array.from({ length: 17 }, (_, i) => {
  const a = (i * Math.PI) / 8;
  const r = i % 2 ? 0.45 : 1;
  return [Math.cos(a) * r, Math.sin(a) * r];
});

export class HitMarkLayer {
  private readonly pose: MarkPose = { x: 0, y: 0, z: 0, f: [1, 0, 0], u: [0, 1, 0], scale: 1, row: -1 };
  /** Per unit hit, this frame: the figure it is drawn as ('' none; undefined not known) and whether that is its own. */
  private kinds: (string | undefined)[] = [];
  private limbs: (Limbs | undefined)[] = [];
  private readonly pt = [0, 0, 0];
  private readonly nn = [0, 0, 0];
  private readonly dd = [0, 0, 0];
  private readonly aimNow: AimNow = { yaw: NaN, pitch: NaN };
  private readonly gunNow: GunNow = { yaw: NaN, pitch: NaN };
  /** The marks drawn last frame: where (data space) and which hit, for the pointer. */
  readonly drawn = { xyz: new Float32Array(256 * 3), hit: new Int32Array(256), radius: new Float32Array(256), count: 0 };
  /**
   * The marks of units in sight the last frame had no room for (`most`): at most so many, those on their far sides
   * counted too. 0 while they still come in over the first frames.
   */
  left = 0;
  /** People in sight last frame whose marks are not on their figure yet: another frame shows them. */
  waiting = 0;
  // The frame's scratch: the mark's centre and the two ways across it (on the surface, or facing the eye).
  private cx = 0;
  private cy = 0;
  private cz = 0;
  private bx = 1;
  private by = 0;
  private bz = 0;
  private ux = 0;
  private uy = 1;
  private uz = 0;
  /** Out of the surface (or towards the eye), unit: each layer of a mark a little nearer than the one under it. */
  private ex = 0;
  private ey = 0;
  private ez = 0;
  private out: VertexBuffer | null = null;
  /** The corners of the piece being written (`corners`), in the figures' double precision until they go into the buffer. */
  private readonly at = new Float64Array(18 * 3);

  /** Per unit hit, this frame: its pose (x y z, forward, up, scale, row, turret yaw and gun pitch now) and distance from the eye. */
  private poses = new Float64Array(0);
  private dist = new Float64Array(0);
  private order = new Int32Array(0);
  private readonly byDist = (i: number, j: number) => this.dist[i] - this.dist[j];
  /** The marks these frames drew from, and how many a frame may draw now (`RAMP` more each frame up to `most`). */
  private last: HitMarks | null = null;

  /** Forgets the marks drawn last (their data was unloaded). */
  release(): void {
    this.last = null;
    this.drawn.count = 0;
    this.left = 0;
    this.waiting = 0;
    forgetJoints();
    // The marks still asked of the worker: their answers are not waited for, and asked for again should their data come back.
    for (const { m, v } of pending.values()) {
      if (v < 0) m.scaleAsked = false;
      else m.vehicles[v].asked = false;
    }
    pending.clear();
  }
  private cap = 0;

  /** `most`: how many marks a frame draws at most (`MAX_MARKS` in a browser, all of them in the app). */
  constructor(private readonly most = Infinity) {}

  /**
   * Appends the marks of the hits in the window ending at `v.t` to `out`:
   * each unit hit posed once, those out of the picture or whose marks would
   * all be below a pixel left out, then the nearest units' marks first, the
   * newest of each first, up to `most` (`left`: how many had no room).
   * Returns how many were drawn.
   */
  build(m: HitMarks, v: MarkView, out: VertexBuffer): number {
    this.drawn.count = 0;
    this.left = 0;
    this.waiting = 0;
    if (!m.count) return 0;
    this.out = out;
    // Newly ready marks come in over a few frames, so the first frame with them is not the one that grows the buffers.
    if (m !== this.last) {
      this.last = m;
      this.cap = RAMP;
    } else this.cap = Math.min(this.most, Math.ceil(this.cap * 1.1) + RAMP);
    const cap = this.cap;
    const aim = aimSoon(v.dataset);
    const mounts = mountsSoon(v.dataset);
    const n = m.persons.length;
    if (this.dist.length < n) {
      this.poses = new Float64Array(n * 13);
      this.dist = new Float64Array(n);
      this.order = new Int32Array(n);
    }
    const p = this.pose;
    let shown = 0;
    let asks = ASKS;
    for (let i = 0; i < n; i++) {
      const first = m.marks[m.start[i]];
      if (m.time[first] > v.t) continue;
      const human = !!m.vehicles[m.vehicle[first]].person;
      if (!human) resolveFigure(m, m.vehicle[first], v);
      // Its marks not on its figure yet (the worker is at it): nothing to draw.
      if (!human && !m.vehicles[m.vehicle[first]].done && !placeOnFigure(m, m.vehicle[first])) continue;
      p.scale = 1;
      p.row = -1;
      p.kind = undefined;
      p.real = undefined;
      p.limbs = undefined;
      if (!v.poseOf(m.persons[i], m.body[first] as FireBody, p)) continue;
      // Drawn as a box or a symbol, or as a stand-in while its model is on its way: no figure surface to mark.
      if (p.kind !== undefined && (!p.kind || p.real === false)) continue;
      this.kinds[i] = p.kind;
      this.limbs[i] = p.limbs;
      // Out of the picture with everything on it.
      const wide = (m.body[first] === FireBody.Ship ? SHIP_REACH : REACH) * v.units * (p.scale > 0 ? p.scale : 1);
      if (v.inSight && !v.inSight(p.x, p.y, p.z, wide)) continue;
      const ps = v.pixelSize(p.x, p.y, p.z);
      // Every mark of it below a fifth of a pixel, and no floating marker wanted: nothing to see.
      if (!v.float && m.largest[i] * v.units * v.markScale < FAR_PX * ps) continue;
      if (human) {
        // On the body they are drawn as, asked for now that they are seen; a few a frame.
        const veh = m.vehicles[m.vehicle[first]];
        if (p.kind === undefined) resolveFigure(m, m.vehicle[first], v);
        else onBody(m, m.vehicle[first], p.kind);
        if (!veh.done && ((!veh.asked && asks-- <= 0) || !placeOnFigure(m, m.vehicle[first]))) {
          this.waiting++;
          continue;
        }
      }
      if (human && v.limbsOf) this.limbs[i] = v.limbsOf();
      const o = i * 13;
      const q = this.poses;
      q[o] = p.x;
      q[o + 1] = p.y;
      q[o + 2] = p.z;
      q[o + 3] = p.f[0];
      q[o + 4] = p.f[1];
      q[o + 5] = p.f[2];
      q[o + 6] = p.u[0];
      q[o + 7] = p.u[1];
      q[o + 8] = p.u[2];
      q[o + 9] = p.scale;
      q[o + 10] = p.row;
      const turned = aim && p.row >= 0 ? aim.at(p.row, v.t, this.aimNow) : null;
      q[o + 11] = turned ? turned.yaw : NaN;
      q[o + 12] = turned ? turned.pitch : NaN;
      this.dist[i] = Math.hypot(p.x - v.eye[0], p.y - v.eye[1], p.z - v.eye[2]);
      this.order[shown++] = i;
    }
    const order = this.order.subarray(0, shown);
    order.sort(this.byDist);
    const from = v.t - v.seconds;
    const whole = cap >= this.most;
    for (let j = 0; j < shown && (this.drawn.count < cap || whole); j++) {
      const i = order[j];
      const o = i * 13;
      p.x = this.poses[o];
      p.y = this.poses[o + 1];
      p.z = this.poses[o + 2];
      p.f[0] = this.poses[o + 3];
      p.f[1] = this.poses[o + 4];
      p.f[2] = this.poses[o + 5];
      p.u[0] = this.poses[o + 6];
      p.u[1] = this.poses[o + 7];
      p.u[2] = this.poses[o + 8];
      p.scale = this.poses[o + 9];
      p.row = this.poses[o + 10];
      const yawNow = this.poses[o + 11];
      const pitchNow = this.poses[o + 12];
      const kind = this.kinds[i];
      p.limbs = this.limbs[i];
      // Its marks newest first, back to the window's start.
      const a = m.start[i], b = m.start[i + 1];
      let lo = a, hi = b;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (m.time[m.marks[mid]] <= v.t) lo = mid + 1;
        else hi = mid;
      }
      for (let q = lo - 1; q >= a; q--) {
        const k = m.marks[q];
        if (m.time[k] < from) break;
        if (this.drawn.count >= cap) {
          // No room: counted, so the picture can say what is missing from it.
          if (whole) this.left++;
          else break;
          continue;
        }
        if (v.session >= 0 && m.session[k] >= 0 && m.session[k] !== v.session) continue;
        // An outcome the viewer took out ("Show hits that", figures/hitShow.ts): one bit test, before any work on it.
        if (v.hide && (v.hide >> m.outcome[k]) & 1) continue;
        // A mark is drawn once it is on the figure the unit is drawn as; until then not at all.
        const veh = m.vehicles[m.vehicle[k]];
        if (veh.person && kind !== undefined) onBody(m, m.vehicle[k], kind);
        else resolveFigure(m, m.vehicle[k], v);
        if (kind !== undefined && veh.figure !== (veh.person ? bodyKind(kind) : kind)) continue;
        const placed = (veh.done || placeOnFigure(m, m.vehicle[k])) && !veh.lost && Number.isFinite(m.normal[k * 3]);
        if (!placed) continue;
        // On one of a ship's turrets drawn by its own rows (`addTurretParts`): that turret's yaw and its guns' elevation now.
        const part = m.part ? m.part[k] : 0;
        const whose = part > 0 && mounts ? (m.row[k] >= 0 ? mounts.whose(m.row[k]) : m.persons[i]) : -1;
        const key = part > 0 && veh.keys && mounts && mounts.has(whose) && veh.keys.some((x) => x >= 0) ? veh.keys[part - 1] : undefined;
        if (key !== undefined) {
          const rest = m.turret[k * 3 + 2];
          const has = key >= 0 && mounts!.at(whose, key, v.t, this.gunNow);
          this.one(m, k, v, has && Number.isFinite(this.gunNow.yaw) ? rest + this.gunNow.yaw : rest, has ? this.gunNow.pitch : NaN);
        } else this.one(m, k, v, yawNow, pitchNow);
      }
    }
    return this.drawn.count;
  }

  /** One mark, on the unit posed in `this.pose`, its turret at `yawNow` and its gun at `pitchNow` (NaN: as built). */
  private one(m: HitMarks, k: number, v: MarkView, yawNow: number, pitchNow: number): void {
    const p = this.pose;
    const age = v.t - m.time[k];
    const float = v.float && age <= FLOAT_S;
    let a = m.local[k * 3];
    let b = m.local[k * 3 + 1];
    let c = m.local[k * 3 + 2];
    let na = m.normal[k * 3], nb = m.normal[k * 3 + 1], nc = m.normal[k * 3 + 2];
    let da = m.dir[k * 3], db = m.dir[k * 3 + 1], dc = m.dir[k * 3 + 2];
    // On a gun: raised with it first, as its vertices are, then carried round with the turret.
    const gun = m.joint && m.joint[k] ? m.vehicles[m.vehicle[k]].guns?.[m.joint[k]] : null;
    if (gun && Number.isFinite(pitchNow)) {
      const q = this.pt;
      q[0] = a; q[1] = b; q[2] = c;
      raiseWithGun(q, gun, pitchNow, true);
      a = q[0]; b = q[1]; c = q[2];
      q[0] = na; q[1] = nb; q[2] = nc;
      raiseWithGun(q, gun, pitchNow, false);
      na = q[0]; nb = q[1]; nc = q[2];
      if (Number.isFinite(da)) {
        q[0] = da; q[1] = db; q[2] = dc;
        raiseWithGun(q, gun, pitchNow, false);
        da = q[0]; db = q[1]; dc = q[2];
      }
    }
    const tx = m.turret[k * 3];
    if (Number.isFinite(tx) && Number.isFinite(yawNow)) {
      // Turned as the turret stands now: the point, the surface and the shot's way.
      const tz = m.turret[k * 3 + 1];
      const r = yawNow - m.turret[k * 3 + 2];
      const co = Math.cos(r), si = Math.sin(r);
      const rx = a - tx, rz = c - tz;
      a = tx + rx * co - rz * si;
      c = tz + rx * si + rz * co;
      const n0 = na, d0 = da;
      na = n0 * co - nc * si;
      nc = n0 * si + nc * co;
      da = d0 * co - dc * si;
      dc = d0 * si + dc * co;
    }
    if (p.limbs) {
      const w = trianglesFor(m.vehicles[m.vehicle[k]].limbs, p.limbs);
      const i = m.slot ? m.slot[k] : 0;
      // Not known where it is on them as they move: not drawn, rather than beside them.
      if (!w || !onLimb(w, i)) return;
      const { pt, nn, dd } = this;
      nn[0] = na; nn[1] = nb; nn[2] = nc;
      dd[0] = da; dd[1] = db; dd[2] = dc;
      moveWithLimb(w, i, p.limbs, nn, dd, pt);
      a = pt[0]; b = pt[1]; c = pt[2];
      na = nn[0]; nb = nn[1]; nc = nn[2];
      da = dd[0]; db = dd[1]; dc = dd[2];
    }
    const scale = v.units * (p.scale > 0 ? p.scale : 1);
    // Right = forward x up (`figures/kit.ts` poseFrame).
    const fx = p.f[0], fy = p.f[1], fz = p.f[2];
    const ux = p.u[0], uy = p.u[1], uz = p.u[2];
    const rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
    const x = p.x + (fx * a + ux * b + rx * c) * scale;
    const y = p.y + (fy * a + uy * b + ry * c) * scale;
    const z = p.z + (fz * a + uz * b + rz * c) * scale;
    const ps = v.pixelSize(x, y, z);
    const fadeFrom = v.seconds * (1 - FADE);
    const alpha = Number.isFinite(v.seconds) && age > fadeFrom ? Math.max(0, 1 - (age - fadeFrom) / (v.seconds * FADE)) : 1;
    if (alpha <= 0.02) return;
    const kill = m.kill[k] === 1;
    const col = OUTCOME_COLOURS[OUTCOMES[m.outcome[k]] ?? 'hit'];
    let shown = 0;
    this.cx = x;
    this.cy = y;
    this.cz = z;
    // Far off, where its hole would be a fraction of a pixel, a mark is left out: noise, and a cost for nothing.
    // Its size by the calibre at true scale, not by the figure's drawn size (`markRadius`).
    const size = v.units * v.markScale;
    const hole = markRadius(m.calibre[k], m.body[k], v.units, v.markScale) * (kill ? KILL_SIZE : 1);
    const nx = fx * na + ux * nb + rx * nc, ny = fy * na + uy * nb + ry * nc, nz = fz * na + uz * nb + rz * nc;
    let ex = v.eye[0] - x, ey = v.eye[1] - y, ez = v.eye[2] - z;
    const el = Math.hypot(ex, ey, ez) || 1;
    ex /= el;
    ey /= el;
    ez /= el;
    // Its surface turned away from the eye: the unit hides it, and nothing of it is drawn (no hint in the air).
    if (nx * ex + ny * ey + nz * ez <= 0) return;
    if (hole >= FAR_PX * ps) {
      const sx = fx * da + ux * db + rx * dc, sy = fy * da + uy * db + ry * dc, sz = fz * da + uz * db + rz * dc;
      // A point that does not fit the figure: a small plain mark on the nearest surface, no ring of an outcome.
      if (m.approx && m.approx[k]) shown = this.approximate(x, y, z, nx, ny, nz, ex, ey, ez, hole, ps, alpha);
      else shown = this.decal(m.look[k] as Look, x, y, z, nx, ny, nz, sx, sy, sz, ex, ey, ez, hole, ps, col, kill, alpha, m.outcome[k] <= HOLE_OUTCOMES);
    }
    if (float) shown = Math.max(shown, this.marker(x, y, z, v, size, ps, age, kill, col, alpha));
    if (shown <= 0) return;
    const i = this.drawn.count++;
    if (i >= this.drawn.hit.length) this.growDrawn();
    this.drawn.xyz[i * 3] = this.cx;
    this.drawn.xyz[i * 3 + 1] = this.cy;
    this.drawn.xyz[i * 3 + 2] = this.cz;
    this.drawn.hit[i] = m.hit[k];
    this.drawn.radius[i] = shown;
  }

  private growDrawn(): void {
    const n = this.drawn.hit.length * 2;
    const xyz = new Float32Array(n * 3);
    xyz.set(this.drawn.xyz);
    const hit = new Int32Array(n);
    hit.set(this.drawn.hit);
    const radius = new Float32Array(n);
    radius.set(this.drawn.radius);
    Object.assign(this.drawn, { xyz, hit, radius });
  }

  /**
   * A mark whose point does not fit the figure (`HitMarks.approx`): a small grey dot with a dark rim on the nearest
   * surface, in the surface's plane, no outcome ring - so it never reads as where the shot struck.
   */
  private approximate(x: number, y: number, z: number, nx: number, ny: number, nz: number, ex: number, ey: number, ez: number, hole: number, ps: number, alpha: number): number {
    const r = Math.max(hole * 0.6, DECAL_MIN_PX * ps);
    this.across(nx, ny, nz);
    this.ex = ex;
    this.ey = ey;
    this.ez = ez;
    const lift = Math.max(r * DEPTH_SHARE, ps * DEPTH_PX);
    this.cx = x + ex * lift;
    this.cy = y + ey * lift;
    this.cz = z + ez * lift;
    this.ellipse(r * 1.4, r * 1.4, 0, SOOT, 0.6 * alpha);
    this.ellipse(r, r, lift * 0.2, APPROX_GREY, 0.8 * alpha);
    return r * 1.4;
  }

  /** Two ways across a surface of normal n (level where it can be), into b and u. */
  private across(nx: number, ny: number, nz: number): void {
    let tx = -nz, tz = nx;
    let tl = Math.hypot(tx, tz);
    if (tl < 1e-4) {
      tx = 1;
      tz = 0;
      tl = 1;
    }
    this.bx = tx / tl;
    this.by = 0;
    this.bz = tz / tl;
    this.ux = ny * this.bz - nz * this.by;
    this.uy = nz * this.bx - nx * this.bz;
    this.uz = nx * this.by - ny * this.bx;
  }

  /**
   * The mark on the surface at x y z, normal n, the shot's way s (NaN: not
   * known): its look's layers, each a little off the surface, in the plane
   * across the normal (the gouge long along the shot). Returns its radius.
   */
  private decal(look: Look, x: number, y: number, z: number, nx: number, ny: number, nz: number, sx: number, sy: number, sz: number, ex: number, ey: number, ez: number, hole: number, ps: number, col: readonly number[], kill: boolean, alpha: number, through: boolean): number {
    const r = Math.max(hole, DECAL_MIN_PX * ps);
    // Across the surface: along the shot where it is known, else any way.
    let tx = sx - nx * (sx * nx + sy * ny + sz * nz), ty = sy - ny * (sx * nx + sy * ny + sz * nz), tz = sz - nz * (sx * nx + sy * ny + sz * nz);
    let tl = Math.hypot(tx, ty, tz);
    if (!(tl > 1e-4)) {
      // Level and across the normal, or forward where the normal is upright.
      tx = -nz;
      ty = 0;
      tz = nx;
      tl = Math.hypot(tx, tz);
      if (tl < 1e-4) {
        tx = 1;
        tz = 0;
        tl = 1;
      }
    }
    this.bx = tx / tl;
    this.by = ty / tl;
    this.bz = tz / tl;
    this.ux = ny * this.bz - nz * this.by;
    this.uy = nz * this.bx - nx * this.bz;
    this.uz = nx * this.by - ny * this.bx;
    // In the surface's plane, brought nearer the eye along the line of sight (`DEPTH_SHARE`, `DEPTH_PX`): on screen it
    // stays on the surface from every side, and the surface's own depth does not hide it.
    this.ex = ex;
    this.ey = ey;
    this.ez = ez;
    const lift = Math.max(r * DEPTH_SHARE, ps * DEPTH_PX);
    this.cx = x + ex * lift;
    this.cy = y + ey * lift;
    this.cz = z + ez * lift;
    const step = lift * 0.2;
    // Its hole under the least size a mark is drawn at: seven pixels across, ring and all. As plain discs over each
    // other, the outcome's under the rest, the same outline for a third of the triangles (thousands of these in sight
    // over a battlefield of many matches). While it fades, whole: discs would shine through each other.
    if (hole < DECAL_MIN_PX * ps && alpha >= 1) return this.small(look, r, step, col, kill, through);
    switch (look) {
      case Look.Hole:
        this.ellipse(r * 2.3, r * 2.3, 0, SCORCH, 0.8 * alpha);
        this.ellipse(r, r, step, BLACK, alpha);
        this.ring(r * 2.3, r * (kill ? 3.1 : 2.75), step, kill ? WHITE : col, alpha);
        if (kill) this.ring(r * 3.1, r * 3.6, step, col, alpha);
        return r * (kill ? 3.6 : 2.75);
      case Look.Splash:
        this.ellipse(r * 1.7, r * 1.7, 0, METAL, 0.9 * alpha);
        this.ellipse(r * 0.7, r * 0.7, step, DENT, alpha);
        this.ring(r * 1.7, r * 2.1, step, col, alpha);
        return r * 2.1;
      case Look.Gouge:
        this.ellipse(r * 3.5, r * 0.9, 0, METAL, 0.9 * alpha);
        this.ellipse(r * 2.8, r * 0.35, step, DENT, alpha);
        this.ring(r * 3.5, r * 4.0, step, col, alpha, r * 0.9, r * 1.3);
        return r * 4;
      case Look.Scorch:
        // The blast reaches well past the round's own width; a hole in the middle where it got through.
        this.star(r * 4, 0, SOOT, 0.85 * alpha);
        this.ellipse(r * 1.4, r * 1.4, step, ASH, 0.9 * alpha);
        if (through) this.ellipse(r * 0.6, r * 0.6, step * 2, BLACK, alpha);
        this.ring(r * 4, r * (kill ? 4.7 : 4.4), step, kill ? WHITE : col, alpha);
        if (kill) this.ring(r * 4.7, r * 5.2, step, col, alpha);
        return r * (kill ? 5.2 : 4.4);
      default:
        // Ringed like the others (in the plain hit's colour): a machine-gun round's hole is a pixel or two at play distance.
        this.ellipse(r * 1.5, r * 1.5, 0, RIM, 0.9 * alpha);
        this.ellipse(r, r, step, BLACK, alpha);
        this.ring(r * 1.5, r * 2.1, step, col, alpha);
        return r * 2.1;
    }
  }

  /** A mark drawn at its least size (`decal`). Returns its radius. */
  private small(look: Look, r: number, step: number, col: readonly number[], kill: boolean, through: boolean): number {
    let wide = r * 2.1;
    switch (look) {
      case Look.Hole:
        wide = r * (kill ? 3.6 : 2.75);
        this.ellipse(wide, wide, 0, col, 1);
        if (kill) this.ellipse(r * 3.1, r * 3.1, step, WHITE, 1);
        this.ellipse(r * 2.3, r * 2.3, step * 2, SCORCH, 0.95);
        this.diamond(r * 1.2, r * 1.2, step * 3, BLACK, 1);
        return wide;
      case Look.Splash:
        this.ellipse(wide, wide, 0, col, 1);
        this.ellipse(r * 1.7, r * 1.7, step, METAL, 0.95);
        this.diamond(r * 0.8, r * 0.8, step * 2, DENT, 1);
        return wide;
      case Look.Gouge:
        this.ellipse(r * 4, r * 1.3, 0, col, 1);
        this.ellipse(r * 3.5, r * 0.9, step, METAL, 0.95);
        this.diamond(r * 3.2, r * 0.4, step * 2, DENT, 1);
        return r * 4;
      case Look.Scorch:
        // The soot's points show what is under them, so the ring stays a ring.
        wide = r * (kill ? 5.2 : 4.4);
        this.star(r * 4, 0, SOOT, 0.85);
        this.diamond(r * 1.6, r * 1.6, step, through ? BLACK : ASH, 0.9);
        this.ring(r * 4, r * (kill ? 4.7 : 4.4), step, kill ? WHITE : col, 1);
        if (kill) this.ring(r * 4.7, wide, step, col, 1);
        return wide;
      default:
        this.ellipse(wide, wide, 0, col, 1);
        this.ellipse(r * 1.5, r * 1.5, step, RIM, 0.95);
        this.diamond(r * 1.2, r * 1.2, step * 2, BLACK, 1);
        return wide;
    }
  }

  /** The floating marker over a fresh hit, facing the eye and in front of the unit. Returns its radius. */
  private marker(x: number, y: number, z: number, v: MarkView, scale: number, ps: number, age: number, kill: boolean, col: readonly number[], alpha: number): number {
    let rad = Math.max(MARK_M * scale, MARK_MIN_PX * ps) * (kill ? KILL_SIZE : 1);
    if (age < POP_S) rad *= 1 + 0.8 * (1 - age / POP_S);
    alpha *= age > FLOAT_S * (1 - FADE) ? Math.max(0, 1 - (age - FLOAT_S * (1 - FADE)) / (FLOAT_S * FADE)) : 1;
    let dx = v.eye[0] - x, dy = v.eye[1] - y, dz = v.eye[2] - z;
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    // Right: level, across the line of sight; up: across both.
    const hl = Math.hypot(dx, dz);
    this.bx = hl > 1e-6 ? dz / hl : 1;
    this.by = 0;
    this.bz = hl > 1e-6 ? -dx / hl : 0;
    this.ux = dy * this.bz - dz * this.by;
    this.uy = dz * this.bx - dx * this.bz;
    this.uz = dx * this.by - dy * this.bx;
    this.ex = dx;
    this.ey = dy;
    this.ez = dz;
    // Brought out towards the eye by its size so the hull does not hide its own side's mark.
    this.cx = x + dx * rad;
    this.cy = y + dy * rad;
    this.cz = z + dz * rad;
    const step = rad * 0.08;
    this.ellipse(rad * 1.3, rad * 1.3, 0, OUTLINE, 0.8 * alpha);
    if (kill) {
      this.ellipse(rad * 1.15, rad * 1.15, step, WHITE, alpha);
      this.ellipse(rad * 0.8, rad * 0.8, step * 2, col, alpha);
    } else this.ellipse(rad, rad, step, col, alpha);
    return rad * 1.3;
  }

  /** An ellipse round the centre, `a` along b, `bb` along u, eight-sided, six triangles, `lift` off it. */
  private ellipse(a: number, bb: number, lift: number, col: readonly number[], alpha: number): void {
    this.fan(a, bb, lift, col, alpha, 1);
  }

  /** The same with four corners, two triangles: the middle of a small mark, a pixel or three wide. */
  private diamond(a: number, bb: number, lift: number, col: readonly number[], alpha: number): void {
    this.fan(a, bb, lift, col, alpha, 2);
  }

  /** Every `every`th corner of `RING` round the centre, as a fan from the first. */
  private fan(a: number, bb: number, lift: number, col: readonly number[], alpha: number, every: 1 | 2): void {
    this.corners(0, a, bb, lift);
    const n = 8 / every - 2;
    let o = this.out!.take(n * 3);
    for (let i = every; i < 8 - every; i += every) {
      o = this.put(o, 0, col, alpha);
      o = this.put(o, i, col, alpha);
      o = this.put(o, i + every, col, alpha);
    }
  }

  /** The nine corners of `RING`, `a` along b and `q` along u round the centre, `lift` off it, into `at` from corner `first`. */
  private corners(first: number, a: number, q: number, lift: number): void {
    const x = this.cx + this.ex * lift, y = this.cy + this.ey * lift, z = this.cz + this.ez * lift;
    const at = this.at;
    for (let i = 0, k = first * 3; i < 9; i++, k += 3) {
      const s = RING[i][0] * a, t = RING[i][1] * q;
      at[k] = x + this.bx * s + this.ux * t;
      at[k + 1] = y + this.by * s + this.uy * t;
      at[k + 2] = z + this.bz * s + this.uz * t;
    }
  }

  /** Corner `i` of `at` as a vertex at float `o` of the buffer; the float after it. */
  private put(o: number, i: number, col: readonly number[], alpha: number): number {
    const d = this.out!.data;
    const at = this.at;
    d[o] = at[i * 3];
    d[o + 1] = at[i * 3 + 1];
    d[o + 2] = at[i * 3 + 2];
    d[o + 3] = col[0];
    d[o + 4] = col[1];
    d[o + 5] = col[2];
    d[o + 6] = alpha;
    return o + 7;
  }

  /** The soot star round the centre, its points `a` out, sixteen triangles, `lift` off it. */
  private star(a: number, lift: number, col: readonly number[], alpha: number): void {
    const o = this.out!;
    const r = col[0], g = col[1], b = col[2];
    const x = this.cx + this.ex * lift, y = this.cy + this.ey * lift, z = this.cz + this.ez * lift;
    for (let i = 0; i < 16; i++) {
      const c0 = STAR[i], c1 = STAR[i + 1];
      o.vertex(x, y, z, r, g, b, alpha);
      o.vertex(x + (this.bx * c0[0] + this.ux * c0[1]) * a, y + (this.by * c0[0] + this.uy * c0[1]) * a, z + (this.bz * c0[0] + this.uz * c0[1]) * a, r, g, b, alpha);
      o.vertex(x + (this.bx * c1[0] + this.ux * c1[1]) * a, y + (this.by * c1[0] + this.uy * c1[1]) * a, z + (this.bz * c1[0] + this.uz * c1[1]) * a, r, g, b, alpha);
    }
  }

  /** A ring from `r0` to `r1` (along b; `q0` to `q1` along u, the same where not given), `lift` off the centre. */
  private ring(r0: number, r1: number, lift: number, col: readonly number[], alpha: number, q0 = r0, q1 = r1): void {
    this.corners(0, r0, q0, lift);
    this.corners(9, r1, q1, lift);
    let o = this.out!.take(48);
    for (let i = 0; i < 8; i++) {
      o = this.put(o, i, col, alpha);
      o = this.put(o, i + 9, col, alpha);
      o = this.put(o, i + 10, col, alpha);
      o = this.put(o, i, col, alpha);
      o = this.put(o, i + 10, col, alpha);
      o = this.put(o, i + 1, col, alpha);
    }
  }
}
