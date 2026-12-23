/**
 * Volleys of gunfire with their aim, spread and outcome, read from a recording's rows: the `salvo` rows a
 * converter writes (World of Warships: one per main-battery volley, `docs/aim-and-shells.md`), the `shot` rows
 * of that volley (each shell's place in the dispersion ellipse, `aimH`, `aimV`) and the `impact` rows that end
 * them (where each shell ended, and whether on a ship). One pass over the rows, in steps for the frame budget.
 *
 * Distances in the rows are the data's units; `unitMetres` turns them into the metres the game's ranges use, and
 * the target's length (`targetLength`, data units) gives them in ship lengths. Places are world places (the
 * load's axis mapping applied) for drawing.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { columnsPending, columnsRead } from '../data/columnWant';
import { sliceBudget, sliced, WAIT, type SliceJob } from '../data/slices';
import { dataToWorld } from '../render/pose';

export type Vec3 = [number, number, number];

export interface ShellEnd {
  /** World place where it ended. */
  at: Vec3;
  /** Ended on a ship (any hit type but water and land). */
  hit: boolean;
  /** On the volley's target. */
  onTarget: boolean;
}

export interface Volley {
  row: number;
  person: number;
  session: number;
  time: number;
  /** Aim point, world (on the water). */
  aim: Vec3;
  /** Line of fire, world, level, unit length; and its right hand. */
  fwd: [number, number];
  right: [number, number];
  shells: number;
  /** Metres (the game's). */
  distance: number;
  dispH: number;
  dispV: number;
  sigma: number;
  /** Radians below level. */
  fall: number;
  unitMetres: number;
  /** The ellipse on the water, world units: half-width across the line of fire, half-length along it. */
  ellipseSide: number;
  ellipseAlong: number;
  /** Metres the side-to-side aim may be off by (it is the volley's centre, an estimate). */
  aimSideError: number;
  close: boolean;
  target: string;
  targetPerson: number;
  /** hit, nearest, (+)ambiguous, none. */
  targetHow: string;
  alsoNear: string;
  /** Where the target was when the shells arrived, world, and its heading (data yaw) and length (data units). */
  targetAt: Vec3 | null;
  /** The target's bow at arrival, world, level, unit length. */
  targetFwd: [number, number] | null;
  targetLength: number;
  /** The target as the shells meet it (data units): its height over the water and beam, as the converter weighed hits. */
  targetHeight: number;
  targetBeam: number;
  /** Fired by the recording player. */
  own: boolean;
  /** Data units, + to the right / long: aim against where the target was; against where its course would have taken it; where it went against that course. */
  aimSide: number;
  aimRange: number;
  leadSide: number;
  leadRange: number;
  turnSide: number;
  turnRange: number;
  /** The course-and-speed extrapolation at arrival, world. */
  lead: Vec3 | null;
  /** The target's speed across the line of fire when the guns fired, data units a second, + to the right. */
  targetSideSpeed: number;
  turned: boolean;
  turnDegrees: number;
  speedChange: number;
  /** NaN where unknown (no end of any shell reached the recording client). */
  hits: number;
  hitsExpected: number;
  hitsBest: number;
  luckP: number;
  /** Where the hits sit among chance (the converter's beta-binomial): P(fewer), P(as many). NaN in older files. */
  luckBelow: number;
  luckAt: number;
  /** The beta-binomial's correlation used for this volley (by range); NaN in older files. */
  luckRho: number;
  /** False under 8 km: the hits there vary too much to tell luck apart (the converter's `luckJudged`). */
  luckJudged: boolean;
  spreadP: number;
  endsSeen: number;
  hitsOther: number;
  /** Flight seconds. */
  seconds: number;
  weapon: string;
  ammo: string;
  calibre: number;
  /** Each shell's offset in the ellipse (units of its half-axes): across the line of fire, and up (the vertical plane at the aim). */
  shellH: number[];
  shellV: number[];
  ends: ShellEnd[];
}

export interface VolleyLog {
  volleys: Volley[];
  /** Volleys by shooter (person index), in time order. */
  byPerson: Map<number, Volley[]>;
}

export const EMPTY_VOLLEYS: VolleyLog = { volleys: [], byPerson: new Map() };

type Num = (row: number) => number;
type Text = (row: number) => string;

function find(d: Dataset, name: string): AttributeColumn | null {
  const lower = name.toLowerCase();
  return d.attrs.find((c) => c.name.toLowerCase() === lower) ?? null;
}

function text(d: Dataset, name: string): Text {
  const a = find(d, name);
  if (!a) return () => '';
  if (a.kind === 'category' && a.categories) {
    const ids = a.data as Uint32Array;
    const cats = a.categories;
    return (r) => cats[ids[r]] ?? '';
  }
  const data = a.data as Float32Array;
  return (r) => (Number.isFinite(data[r]) ? String(data[r]) : '');
}

function num(d: Dataset, name: string): Num {
  const a = find(d, name);
  if (!a || a.kind === 'category') return () => NaN;
  const data = a.data as Float32Array;
  return (r) => data[r];
}

/** Whether the dataset has volleys to show (a `salvo` event and the aim columns), asked without the work. */
export function hasVolleys(d: Dataset | null): boolean {
  if (!d || !find(d, 'ellipseSide') || !find(d, 'event')) return false;
  const ev = find(d, 'event');
  return !!ev?.categories?.includes('salvo');
}

/** The columns read: a load may leave them in the files until asked for (`columnWant.ts`). */
export const VOLLEY_COLUMNS: readonly string[] = [
  'volley', 'aimH', 'aimV', 'shells', 'aimDistance', 'dispH', 'dispV', 'sigma', 'fall', 'unitMetres', 'ellipseSide',
  'ellipseAlong', 'aimSideError', 'closeRange', 'targetYaw', 'targetLength', 'aimSide', 'aimRange', 'leadX', 'leadZ',
  'leadSide', 'leadRange', 'turnSide', 'turnRange', 'targetTurned', 'turnDegrees', 'speedChange', 'hits',
  'hitsExpected', 'hitsBest', 'luckP', 'luckBelow', 'luckAt', 'luckRho', 'luckJudged', 'spreadP', 'endsSeen', 'hitsOther', 'seconds', 'toX', 'toY', 'toZ', 'dirX',
  'dirZ', 'calibre', 'targetSideSpeed', 'targetHeight', 'targetBeam', 'own', 'salvoHit',
];

/** Hit types of an `impact` that ended off any ship (the converters' `reason`): water, land, a torpedo's end of run. */
const OFF_SHIP = new Set(['0', '8', '32', '34', '64', '72', '']);

const STEP_ROWS = 8192;
const cache = new WeakMap<Dataset, VolleyLog>();
const jobs = new WeakMap<Dataset, SliceJob<VolleyLog>>();

/** `volleySteps`, kept per dataset (for `useSoon`). */
export function* volleyLogSteps(d: Dataset): SliceJob<VolleyLog> {
  const had = cache.get(d);
  if (had) return had;
  if (sliceBudget.ms !== Infinity) while (columnsPending(VOLLEY_COLUMNS)) yield WAIT;
  const log = yield* volleySteps(d);
  cache.set(d, log);
  columnsRead(VOLLEY_COLUMNS);
  return log;
}

/** The volleys for drawing this frame: at once when read, else read within the frame's share and null meanwhile. */
export function volleysSoon(d: Dataset): VolleyLog | null {
  if (!hasVolleys(d)) return null;
  return sliced(cache, jobs, d, () => volleyLogSteps(d)) ?? null;
}

/** Read whole, at once (tests, tools). */
export function volleysOf(d: Dataset): VolleyLog {
  const g = volleyLogSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

const fin = (v: number, or = NaN): number => (Number.isFinite(v) ? v : or);

export function* volleySteps(d: Dataset): SliceJob<VolleyLog> {
  if (!d.count || !hasVolleys(d)) return EMPTY_VOLLEYS;
  const event = text(d, 'event');
  const other = text(d, 'other');
  const also = text(d, 'alsoNear');
  const how = text(d, 'targetHow');
  const reason = text(d, 'reason');
  const weapon = text(d, 'weapon');
  const ammo = text(d, 'ammoType');
  const c: Record<string, Num> = {};
  for (const n of VOLLEY_COLUMNS) c[n] = num(d, n);
  const person = (r: number) => (d.personId ? d.personId[r] : 0);
  const session = (r: number) => (d.sessionId ? d.sessionId[r] : 0);
  const key = (s: number, p: number, v: number) => `${s}|${p}|${v}`;
  const world = (x: number, y: number, z: number): Vec3 => {
    const w = dataToWorld({ x, y, z }, d.axes);
    return [w.x, w.y, w.z];
  };
  const scale = d.axes?.scale || 1;
  const byLabel = new Map<string, number>();
  d.personLabels.forEach((l, i) => byLabel.set(l, i));

  const volleys: Volley[] = [];
  const byKey = new Map<string, Volley>();
  const shellsOf = new Map<string, { h: number[]; v: number[] }>();
  const endsOf = new Map<string, { at: Vec3; hit: boolean; other: string; mine: boolean }[]>();
  for (let r0 = 0; r0 < d.count; r0 += STEP_ROWS) {
    const end = Math.min(d.count, r0 + STEP_ROWS);
    for (let r = r0; r < end; r++) {
      const e = event(r);
      if (e !== 'salvo' && e !== 'shot' && e !== 'impact') continue;
      const vi = c.volley(r);
      if (!Number.isFinite(vi)) continue;
      const k = key(session(r), person(r), vi);
      if (e === 'shot') {
        let s = shellsOf.get(k);
        if (!s) shellsOf.set(k, (s = { h: [], v: [] }));
        s.h.push(fin(c.aimH(r), 0));
        s.v.push(fin(c.aimV(r), 0));
        continue;
      }
      if (e === 'impact') {
        let s = endsOf.get(k);
        if (!s) endsOf.set(k, (s = []));
        s.push({ at: [d.px[r], d.py[r], d.pz[r]], hit: !OFF_SHIP.has(reason(r)), other: other(r), mine: c.salvoHit(r) === 1 });
        continue;
      }
      // The line of fire in the world: its direction through the axis mapping (any scale or flip).
      const o = world(0, 0, 0);
      const f = world(fin(c.dirX(r), 0), 0, fin(c.dirZ(r), 1));
      let fx = f[0] - o[0];
      let fz = f[2] - o[2];
      const fl = Math.hypot(fx, fz) || 1;
      fx /= fl;
      fz /= fl;
      // Right hand in the world: data's right turned through the mapping (a flipped axis mirrors it).
      const rr = world(fin(c.dirZ(r), 1), 0, -fin(c.dirX(r), 0));
      let rx = rr[0] - o[0];
      let rz = rr[2] - o[2];
      const rl = Math.hypot(rx, rz) || 1;
      rx /= rl;
      rz /= rl;
      const tx = c.toX(r);
      const ty = c.targetYaw(r);
      let targetFwd: [number, number] | null = null;
      if (Number.isFinite(ty)) {
        const b = world(Math.sin(ty), 0, Math.cos(ty));
        const bl = Math.hypot(b[0] - o[0], b[2] - o[2]) || 1;
        targetFwd = [(b[0] - o[0]) / bl, (b[2] - o[2]) / bl];
      }
      const lx = c.leadX(r);
      const target = other(r);
      const v: Volley = {
        row: r,
        person: person(r),
        session: session(r),
        time: d.time ? d.time[r] : 0,
        aim: [d.px[r], d.py[r], d.pz[r]],
        fwd: [fx, fz],
        right: [rx, rz],
        shells: fin(c.shells(r), 0),
        distance: fin(c.aimDistance(r)),
        dispH: fin(c.dispH(r)),
        dispV: fin(c.dispV(r)),
        sigma: fin(c.sigma(r), 2),
        fall: fin(c.fall(r)),
        unitMetres: fin(c.unitMetres(r), 1),
        ellipseSide: fin(c.ellipseSide(r), 0) * scale,
        ellipseAlong: fin(c.ellipseAlong(r), 0) * scale,
        aimSideError: fin(c.aimSideError(r)),
        close: c.closeRange(r) === 1,
        target,
        targetPerson: target ? (byLabel.get(target) ?? -1) : -1,
        targetHow: how(r) || 'none',
        alsoNear: also(r),
        targetAt: Number.isFinite(tx) ? world(tx, 0, c.toZ(r)) : null,
        targetFwd,
        targetLength: fin(c.targetLength(r)),
        targetHeight: fin(c.targetHeight(r)),
        targetBeam: fin(c.targetBeam(r)),
        own: c.own(r) === 1,
        aimSide: fin(c.aimSide(r)),
        aimRange: fin(c.aimRange(r)),
        leadSide: fin(c.leadSide(r)),
        leadRange: fin(c.leadRange(r)),
        turnSide: fin(c.turnSide(r)),
        turnRange: fin(c.turnRange(r)),
        lead: Number.isFinite(lx) ? world(lx, 0, c.leadZ(r)) : null,
        targetSideSpeed: fin(c.targetSideSpeed(r)),
        turned: c.targetTurned(r) === 1,
        turnDegrees: fin(c.turnDegrees(r)),
        speedChange: fin(c.speedChange(r)),
        hits: fin(c.hits(r)),
        hitsExpected: fin(c.hitsExpected(r)),
        hitsBest: fin(c.hitsBest(r)),
        luckP: fin(c.luckP(r)),
        luckBelow: fin(c.luckBelow(r)),
        luckAt: fin(c.luckAt(r)),
        luckRho: fin(c.luckRho(r)),
        // Older files have no such column: judged as before.
        luckJudged: c.luckJudged(r) !== 0,
        spreadP: fin(c.spreadP(r)),
        endsSeen: fin(c.endsSeen(r), 0),
        hitsOther: fin(c.hitsOther(r), 0),
        seconds: fin(c.seconds(r)),
        weapon: weapon(r),
        ammo: ammo(r),
        calibre: fin(c.calibre(r)),
        shellH: [],
        shellV: [],
        ends: [],
      };
      volleys.push(v);
      byKey.set(k, v);
    }
    if (end < d.count) yield;
  }
  for (const [k, s] of shellsOf) {
    const v = byKey.get(k);
    if (v) {
      v.shellH = s.h;
      v.shellV = s.v;
    }
  }
  for (const [k, s] of endsOf) {
    const v = byKey.get(k);
    // On the target: as the converter counted it (`salvoHit`), else by the ship the row names.
    if (v) v.ends = s.map((x) => ({ at: x.at, hit: x.hit, onTarget: x.mine || (x.hit && !!v.target && x.other === v.target) }));
  }
  volleys.sort((a, b) => a.time - b.time);
  const byPerson = new Map<number, Volley[]>();
  for (const v of volleys) {
    let l = byPerson.get(v.person);
    if (!l) byPerson.set(v.person, (l = []));
    l.push(v);
  }
  return { volleys, byPerson };
}
