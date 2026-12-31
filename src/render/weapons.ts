/**
 * Weapons, shots and hits in box replay, the way Tacview shows them: a
 * weapon in flight as its figure with a fading smoke trail, gunfire as tracer
 * streaks flying from the gun, an impact as a short burst, a hit as a flash
 * on the unit hit and a kill as an explosion where it died.
 *
 * What is drawn comes from the table's own rows:
 * - weapon tracks (things whose figure is a munition: kind missile, rocket,
 *   bomb, torpedo; ACMI's Weapon+Missile) - the figure is the figure layer's,
 *   the smoke behind it and the burst where its track ends are drawn here;
 * - ACMI bullets and shells (Projectile+Bullet, +Shell) as tracer streaks
 *   along their own tracks, explosions (Misc+Explosion) as fireballs;
 * - shot rows with a direction (CS2 `shot`, WoT `shot` and `tracer`, WoWs
 *   `shot` and `torpedo`) as tracers from where they were fired, out to the
 *   matching `impact` (by the `shot` column) or the weapon's range;
 * - `impact`, `explosion` and `flak` rows as bursts - but not an impact row that names a mark left on the
 *   level (`markKind`: Rainbow Six's bullet holes, scorch and breach marks, thousands a match, written at
 *   the round's start for those already there): those are marks, not explosions (2026-12-20, R6 replay
 *   full of orange clouds and grey balls in its rooms). Each once, however often the recording repeats it, and
 *   as big, as long and with the look its shell or gadget has (`data/blasts.ts`);
 * - hit rows on the unit hit (`hit*`, `struck`, `hurt`, `module_destroyed`)
 *   as a flash on it, and death rows as an explosion. Where the data names
 *   the attacker but has no shots (War Thunder), a short burst of tracers is
 *   drawn from the attacker to the victim, arriving at the hit - drawn DASHED,
 *   because the rounds are inferred from the hit, not read from the data;
 * - weapon releases with no flight of their own (War Thunder `launch` rows)
 *   as a bomb falling, or a rocket flying on, from the launcher's position
 *   and velocity - also inferred, drawn paler.
 *
 * Everything is at true size up close and kept to a few pixels at distance,
 * as the figures are.
 */

import { unitsPerMetreOf } from '../data/worldUnits';
import type { Frame3, VertexBuffer, Vec3 } from '../race/geometry';
import type { Dataset } from '../state/types';
import { CATALOG } from '../figures/catalog';
import { ofPeople } from '../data/people';
import { tacticalColumns } from '../figures/tactical';
import { expand, INSTANCE_STRIDE, MESH_STRIDE, newMesh, NO_PITCH, type FigureBatch, type FigureMesh, type InstanceBatches } from '../figures/instances';
import { dropsOf, unitOwners, type Drop } from '../data/drops';
import { personUnitGroups, UNIT_GROUPS } from '../data/unitGroups';
import { dropFigure } from '../figures/unitFigures';
import { TINT_TEAM } from '../figures/tint';
import { dataToWorld } from './pose';
import { emptySample, type MotionModel, type MotionSample } from '../figures/motion';
import { blastPixels, blastReader, type BlastLook } from '../data/blasts';
import { matchIds, SCOPE_ALL, SCOPE_NONE } from '../match/together';
import { markSlicePending, runSlice, sliceLeft, type SliceJob } from '../data/slices';
import { rowReader } from '../data/packed';
import { ShotRows } from './shotRows';
import { matchOfRow } from '../data/matchRows';

type Rgb = [number, number, number];

export interface WeaponView {
  /** Playhead, dataset seconds. */
  t: number;
  /** Session played back, -1 for all. */
  session: number;
  /** The camera, data space. */
  eye: Vec3;
  /** Data units one pixel covers at a point. */
  pixelSize: (x: number, y: number, z: number) => number;
  motion: MotionModel | null;
  /** A row's figure name, null for none. */
  kindOfRow: (row: number) => string | null;
  colorOfPerson: (person: number) => Rgb;
  /**
   * Where a segment from `a` along `dir` (unit) for `len` first meets the
   * level, as a distance along it; null when it does not, undefined when the
   * level cannot say yet (its index is still being built).
   */
  ground?: (a: Vec3, dir: Vec3, len: number) => number | null | undefined;
  /**
   * Where the balls (bursts, fireballs, smoke puffs) go as instances of one mesh (`ballMesh`), their
   * places relative to `origin`: 16 floats a ball to the renderer instead of 504 vertices. Absent: triangles.
   */
  balls?: { batches: InstanceBatches; origin: ArrayLike<number> } | null;
  /** A figure's mesh by its name, for what is dropped (`data/drops.ts`); absent: drawn as a dot. */
  figureMesh?: (kind: string) => FigureMesh | null;
  /** Whose events are drawn where matches play together: a match's index, or `SCOPE_ALL`, `SCOPE_NONE` (`match/together.ts`). */
  scope?: number;
  /** False: no shots, tracers and muzzle flashes; no explosions, bursts and clouds. Absent: drawn. */
  shots?: boolean;
  explosions?: boolean;
  /** Whether what a row says is drawn (the World map's charts leave some units out); absent: all of it. */
  rowShown?: (row: number) => boolean;
  /** Whether a unit is shown (teams and filters): one that is not has no hits either; absent: all are. */
  personShown?: (person: number) => boolean;
  /** Kinds switched off in the legend (`data/unitGroups.ts`): their drops are not drawn. */
  unitsHidden?: readonly string[];
}

/** The live boxes of this frame, with the figure each got ('' none, '~projectile', '~explosion'). */
export interface LiveBoxes {
  cubes: Float32Array;
  stride: number;
  count: number;
  rows: Int32Array;
  kinds: string[];
}

const SHOT = /^(shot|shots|tracer|fire|fired|weapon_fire|bullet|gunfire)$/i;
const TORPEDO_SHOT = /^torpedo$/i;
const IMPACT = /^(impact|impacts|explosion|explode|exploded|detonation|detonate|flak|splash|effect_start)$/i;
const MUZZLE = /^(gun_shot|gunshot|muzzle|muzzle_flash)$/i;
const HIT = /^(hit|hit_.*|struck|hurt|player_hurt|damaged|module_destroyed|hasbeenhitby)$/i;
const DEATH = /^(death|died|killed|destroyed|player_death|hasbeendestroyed)$/i;
const KILL = /^(kill|kills)$/i;
const LAUNCH = /^(launch|launched|release|released|drop|dropped|hasfired)$/i;
/** Whether an event label says something was hit, killed or died. */
export const isStruckLabel = (label: string): boolean => [HIT, DEATH, KILL].some((re) => re.test(label.trim()));
/** Weapons whose hits are not gunfire: no tracers to a hit by these. */
const EXPLOSIVE = /bomb|^de_sc|^sc_?\d|^sd_?\d|fab_?\d|an_?m\d|ofab|^m\d{2}_|rocket|^rs_?\d|^rp_|hvar|tiny_tim|torpedo|missile|aim_|^r_\d|ffar|^pc_|^ab_\d|^kh_/i;
const MS = 1;

/** Smoke white, tracer gold, the paler gold of inferred rounds, fire, dark smoke. */
const SMOKE: Rgb = [0.9, 0.9, 0.88];
/** A smoke screen's puff (`screen`): its colour, how many sides, and its height by its radius (15 across, 5 high in the game). */
const SCREEN: Rgb = [0.82, 0.84, 0.85];
const SCREEN_SIDES = 20;
const SCREEN_HEIGHT = 1 / 3;
const TRACER: Rgb = [1.0, 0.82, 0.32];
const TRACER_INFERRED: Rgb = [1.0, 0.86, 0.45];
export const FIRE: Rgb = [1.0, 0.55, 0.15];
export const FIRE_CORE: Rgb = [1.0, 0.9, 0.55];
/** A round inferred from a hit: its streak's colour, alpha, width (m) and fewest pixels; how many a hit, so far apart (s), and their speed (m/s) and reach (m). */
export const ROUND_LOOK = { col: TRACER_INFERRED, alpha: 0.95, width: 0.25, px: 2.5, rounds: 5, gap: 0.09, speed: 850, reach: 2000 };
/** A hit's flash: seconds, and its radius (m) and fewest pixels on a vehicle and on a person on foot. */
export const HIT_LOOK = { seconds: 0.7, vehicle: { r: 2.5, px: 7 }, person: { r: 0.35, px: 3 } };
/** A kill's explosion: radius (m) and seconds. */
export const KILL_LOOK = { r: 7, seconds: 3 };
/** A muzzle flash: its core's share of its size, and how thick the flame around it is. */
export const FLASH_CORE = 0.6;
export const FLASH_FLAME = 0.55;
/** The dust and smoke a blast leaves: light enough not to read as a hole in the level behind it (it was nearly black). */
export const DUST: Rgb = [0.5, 0.47, 0.43];
/** From this radius on a blast leaves dust, metres. */
export const DUST_FROM = 1;
/** A cloud's colour, and a flash's (`BlastLook`). */
export const CLOUDS: Partial<Record<BlastLook, Rgb>> = { smoke: [0.82, 0.82, 0.8], gas: [0.72, 0.78, 0.32] };
export const POPS: Partial<Record<BlastLook, Rgb>> = { spark: FIRE_CORE, stun: [1, 1, 1], emp: [0.45, 0.75, 1] };

export interface Shot {
  /** When it was fired. */
  t: number;
  row: number;
  o: Vec3;
  dir: Vec3;
  speed: number;
  range: number;
  /**
   * Where it struck, for a row written at the hit (War Thunder: at the shooter, with the hit point):
   * the round is flown from where the shooter was when it fired.
   */
  end?: Vec3;
  person?: number;
  /** A shell's arc: how high above the straight line it rises midway, data units (0: straight). */
  arc?: number;
  /** What fired it (`gunClassOf`): drawn by its class so main guns stand out. */
  gun?: GunClass;
}

/**
 * What fired a shot, by the row's gun, weapon or ammunition words: a ship's or a tank's main gun, its
 * secondary guns, anti-aircraft fire, a torpedo; '' when the data does not say.
 */
export type GunClass = 'main' | 'secondary' | 'aa' | 'torpedo' | '';
export function gunClassOf(word: string): GunClass {
  const w = word.trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (!w) return '';
  if (/torpedo/.test(w)) return 'torpedo';
  if (/\b(aa|aaa|anti.?air(craft)?|flak|air.?defen[cs]e)\b/.test(w)) return 'aa';
  if (/second|\batba\b|\bsec\b|tertiary/.test(w)) return 'secondary';
  if (/\b(main|primary|artillery|main.?battery)\b/.test(w)) return 'main';
  return '';
}

/** How each class's rounds are drawn: colour, width (m), least pixels, alpha, and whether the arc behind it shows. */
export const GUN_LOOK: Record<GunClass, { col: Rgb; width: number; px: number; alpha: number; trail: boolean }> = {
  main: { col: [1.0, 0.62, 0.18], width: 1.2, px: 4, alpha: 1, trail: true },
  secondary: { col: [1.0, 0.9, 0.6], width: 0.4, px: 2, alpha: 0.75, trail: false },
  aa: { col: [0.85, 0.9, 1.0], width: 0.2, px: 1.2, alpha: 0.45, trail: false },
  torpedo: { col: [0.6, 0.9, 1.0], width: 0.6, px: 3, alpha: 0.9, trail: false },
  '': { col: [1.0, 0.82, 0.32], width: 0.3, px: 3, alpha: 1, trail: false },
};
/** Gravity, m/s^2: a shell's arc from its flight time. */
const G = 9.81;

export interface Burst {
  t: number;
  row: number;
  /** What it looks like (default: a fireball). */
  look?: BlastLook;
  /** A gun's muzzle flash rather than a burst. */
  flash?: boolean;
  x: number;
  y: number;
  z: number;
  /** Radius at its largest, metres. */
  r: number;
  seconds: number;
}

/** A puff of a smoke screen, standing from `t` on for `seconds` (a World of Warships `smoke` row with its `smokeId`). */
export interface Cloud {
  t: number;
  row: number;
  x: number;
  y: number;
  z: number;
  /** Radius, world units. */
  r: number;
  seconds: number;
}

export interface Struck {
  t: number;
  row: number;
  victim: number;
  attacker: number;
  kill: boolean;
  gun: boolean;
  /** The one struck is a person on foot: a kill is no explosion, a hit a small flash (2026-12-20, R6 deaths as fireballs). */
  person: boolean;
}

interface Launch {
  t: number;
  row: number;
  launcher: number;
  kind: 'bomb' | 'rocket' | 'torpedo' | 'missile';
  /** Worked out on first need: release point and velocity, and how long it flies. */
  p0?: Vec3;
  v0?: Vec3;
  flight?: number;
  settled?: boolean;
}

export interface WeaponEnd {
  person: number;
  row: number;
  t: number;
  x: number;
  y: number;
  z: number;
  r: number;
}

interface Events {
  shots: ShotRows;
  bursts: Burst[];
  /** Smoke screens' puffs: apart from the bursts, which last seconds and are looked up by it. */
  clouds: Cloud[];
  struck: Struck[];
  launches: Launch[];
  ends: WeaponEnd[];
  longestShot: number;
  longestBurst: number;
  /** Each row's match (`matchIds`); null: one. */
  matches: ((row: number) => number) | null;
}

const cache = new WeakMap<Dataset, Events>();

/**
 * Where a dataset's shots, bursts and weapon ends go one by one instead of into lists (`gpuTracks/events.ts`: an
 * overlay of hundreds of matches has millions of them); its releases are left out then.
 */
export interface EventSink {
  shot(s: Shot): void;
  burst(b: Burst): void;
  end(w: WeaponEnd): void;
  struck(h: Struck): void;
}

function category(d: Dataset, re: RegExp): { ids: (row: number) => number; labels: string[] } | null {
  const a = d.attrs.find((c) => c.kind === 'category' && c.categories && re.test(c.name.trim()));
  return a ? { ids: rowReader(a), labels: a.categories! } : null;
}

function numeric(d: Dataset, re: RegExp): ((row: number) => number) | null {
  const a = d.attrs.find((c) => c.kind !== 'category' && re.test(c.name.trim()));
  return a ? rowReader(a) : null;
}

/** The unit vector a row's heading and pitch point along, null when the row has none. */
function directionOf(d: Dataset, row: number): Vec3 | null {
  if (!d.yaw) return null;
  const yaw = d.yaw[row];
  const pitch = d.pitch ? d.pitch[row] : 0;
  // A look vector of zeros comes out as exactly this (atan2(0, -0), atan2(0, 0)): no direction.
  if (Math.abs(yaw - Math.fround(Math.PI)) < 1e-7 && pitch === 0) return null;
  const c = Math.cos(pitch);
  return [Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c];
}

/** Persons by every name they go by: the track label, its name before " #", a player column's value. */
function* namesOf(d: Dataset): Generator<void, Map<string, number[]>, void> {
  const out = new Map<string, number[]>();
  const many = new Map<number[], Set<number>>();
  const add = (name: string, p: number) => {
    const k = name.trim().toLowerCase();
    if (!k) return;
    const list = out.get(k);
    if (!list) {
      out.set(k, [p]);
      return;
    }
    // Asked of a set once a name has many bearers: fifty thousand "Rifleman" looked through for each held a frame for seconds.
    if (list[list.length - 1] === p) return;
    let has = many.get(list);
    if (!has && list.length > 32) many.set(list, (has = new Set(list)));
    if (has ? has.has(p) : list.includes(p)) return;
    has?.add(p);
    list.push(p);
  };
  for (let p = 0; p < d.personLabels.length; p++) {
    if ((p & 4095) === 4095) yield;
    const l = d.personLabels[p];
    add(l, p);
    const cut = l.lastIndexOf(' #');
    if (cut > 0) add(l.slice(0, cut), p);
    // In an overlay a label ends with its match.
    const group = l.lastIndexOf(' · ');
    if (group > 0) add(l.slice(0, group), p);
  }
  const player = category(d, /^(player|name|pilot|unit|player.?name)$/i);
  if (player && d.personId) {
    const seen = new Uint8Array(d.personLabels.length);
    for (let r = 0; r < d.count; r++) {
      if ((r & ROWS_MASK) === ROWS_MASK) yield;
      const p = d.personId[r];
      if (seen[p]) continue;
      seen[p] = 1;
      add(player.labels[player.ids(r)] ?? '', p);
    }
  }
  return out;
}

/** Rows between the steps of the events' work (`eventsSteps`): about a millisecond. */
const ROWS_MASK = (1 << 15) - 1;
const jobs = new WeakMap<Dataset, SliceJob<Events>>();
const noEvents = (): Events => ({ shots: new ShotRows(), bursts: [], clouds: [], struck: [], launches: [], ends: [], longestShot: 0, longestBurst: 0, matches: null });

/**
 * A dataset's shots, bursts and hits, worked out once within the frames' share
 * of time (`data/slices.ts`); none meanwhile. Worked out whole in the first
 * frame that drew them, a battle's took a tenth of a second.
 */
function eventsOf(d: Dataset, units: number, kindOfRow: (row: number) => string | null): Events {
  const hit = cache.get(d);
  if (hit) return hit;
  if (sliceLeft() <= 0) {
    markSlicePending();
    return noEvents();
  }
  let g = jobs.get(d);
  if (!g) jobs.set(d, (g = eventsSteps(d, units, kindOfRow)));
  const r = runSlice(g);
  if (!r) {
    markSlicePending();
    return noEvents();
  }
  jobs.delete(d);
  cache.set(d, r.value);
  return r.value;
}

export function* eventsSteps(d: Dataset, units: number, kindOfRow: (row: number) => string | null, sink: EventSink | null = null): SliceJob<Events> {
  const e = noEvents();
  const time = d.time;
  const ev = category(d, /^events?$/i);
  if (!time || !d.personId) return e;
  const pid = d.personId;
  const matches = matchIds(d)?.ids ?? null;
  e.matches = matches;
  const labels = ev ? ev.labels.map((l) => l.trim()) : [];
  const isImpact = labels.map((l) => IMPACT.test(l));

  // Weapon tracks: where each ends, a burst.
  const persons = d.personLabels.length;
  const firstRow = new Int32Array(persons).fill(-1);
  const lastRow = new Int32Array(persons).fill(-1);
  const landed = new Uint8Array(persons);
  let impacts = 0;
  for (let r = 0; r < d.count; r++) {
    if ((r & ROWS_MASK) === ROWS_MASK) yield;
    const p = pid[r];
    if (firstRow[p] < 0) firstRow[p] = r;
    lastRow[p] = r;
    if (ev && isImpact[ev.ids(r)]) {
      landed[p] = 1;
      impacts++;
    }
  }
  const weaponPersons: number[] = [];
  for (let p = 0; p < persons; p++) {
    if (firstRow[p] < 0) continue;
    const kind = kindOfRow(firstRow[p]);
    const cls = kind ? CATALOG[kind] : null;
    if (cls && cls.domain === 'missile') weaponPersons.push(p);
  }
  const weaponTracks = weaponPersons.length;
  const weaponSet = new Set(weaponPersons);
  // Where the table says which weapons struck something (an `impact` on the weapon's own track), the others were only
  // taken away; and a torpedo or bomb that is a unit of a ship's has its impact on the ship's rows, or none.
  const saysLanded = weaponPersons.some((p) => landed[p]);
  const unitGroups = personUnitGroups(d);
  for (const p of weaponPersons) {
    if (saysLanded ? !landed[p] : impacts > 0 && unitGroups?.[p]) continue;
    const cls = CATALOG[kindOfRow(firstRow[p])!]!;
    const r = lastRow[p];
    const big = /bomb/i.test(cls.cls) ? 14 : /torpedo/i.test(cls.cls) ? 10 : 6;
    const end = { person: p, row: r, t: time[r], x: d.px[r], y: d.py[r], z: d.pz[r], r: big };
    if (sink) sink.end(end);
    else e.ends.push(end);
  }
  e.ends.sort((a, b) => a.t - b.t);
  if (!ev) return e;

  const isShot = labels.map((l) => SHOT.test(l) || TORPEDO_SHOT.test(l));
  const isMuzzle = labels.map((l) => MUZZLE.test(l));
  const target = [numeric(d, /^target.?x$/i), numeric(d, /^target.?y$/i), numeric(d, /^target.?z$/i)];
  // Where a shot is meant to land, on the row where it is fired (World of Warships' aim point, heat3d-wows 0.11).
  const aimTo = [numeric(d, /^to.?x$/i), numeric(d, /^to.?y$/i), numeric(d, /^to.?z$/i)];
  const flightCol = numeric(d, /^(flight.?time|time.?left|flight.?s)$/i);
  const isHit = labels.map((l) => HIT.test(l));
  const isDeath = labels.map((l) => DEATH.test(l));
  const isKill = labels.map((l) => KILL.test(l));
  const isLaunch = labels.map((l) => LAUNCH.test(l));
  const hasDeath = isDeath.some(Boolean);
  // WoWs writes each hit twice, at the victim (`hurt`) and the attacker (`damage`); only the victim's counts.
  const tracerIds = new Set<number>();
  const shotCol = numeric(d, /^shot$/i);
  const valueCol = numeric(d, /^(value|speed)$/i);
  const other = category(d, /^(other|attacker|killer|victim|target)$/i);
  const weapon = category(d, /^(weapon|ammo|ammunition)$/i);
  // What fired a shot, where the data says: a gun or weapon class, else the weapon, else the ammunition. World of
  // Warships names the gun only in `weapon` (its `ammoType` is AP, HE): the first that says a class is taken.
  const gunWords = [category(d, /^(gun|gun.?class|weapon.?class|weapon.?type|battery)$/i), weapon, category(d, /^ammo.?type$/i)];
  const gunClass = (r: number): GunClass => {
    for (const c of gunWords) {
      const g = c ? gunClassOf(c.labels[c.ids(r)] ?? '') : '';
      if (g) return g;
    }
    return '';
  };
  // Rows that say which gun fired, beside the shots themselves (World of Warships' `gunfire`): the flash at that gun's
  // muzzle (`figures/mounts.ts`), not a round of their own.
  const gunNo = numeric(d, /^gun.?id$/i);
  const isGunfire = labels.map((l) => /^gunfire$/i.test(l));
  const flashesOnly = !!gunNo && labels.some((l) => /^shots?$/i.test(l));
  // A mark left on the level (`markKind`): an impact row naming one is a mark, never a burst.
  const markKind = category(d, /^mark.?kind$/i);
  const markEmpty = markKind ? markKind.labels.map((l) => !l.trim()) : null;
  const names = other ? yield* namesOf(d) : null;
  // Whether a person is on foot: by its figure where the rows name one, else by a table of people (R6's operators,
  // VALORANT's agents: a life lost there is no vehicle on fire).
  const people = !!tacticalColumns(d) || ofPeople(d);
  const footOf = new Int8Array(persons).fill(-1);
  const onFoot = (p: number): boolean => {
    if (footOf[p] < 0) {
      const kind = firstRow[p] >= 0 ? kindOfRow(firstRow[p]) : null;
      const dom = kind ? CATALOG[kind]?.domain : undefined;
      footOf[p] = (dom ? dom === 'person' : people) ? 1 : 0;
    }
    return footOf[p] === 1;
  };

  // A shot's number within its own match: the matches of an overlay count theirs from the start again.
  const shotKey = (r: number): number => (shotCol ? shotCol(r) + (matches ? matches(r) * 2 ** 32 : 0) : NaN);

  // Impacts by shot id, for where a shot ends.
  const impactAt = new Map<number, Vec3>();
  const impactTime = new Map<number, number>();
  for (let r = 0; r < d.count; r++) {
    if ((r & ROWS_MASK) === ROWS_MASK) yield;
    const id = ev.ids(r);
    if (isImpact[id]) {
      const key = shotKey(r);
      if (Number.isFinite(key) && !impactAt.has(key)) {
        impactAt.set(key, [d.px[r], d.py[r], d.pz[r]]);
        impactTime.set(key, time[r]);
      }
    } else if (shotCol && /^tracer$/i.test(labels[id]) && Number.isFinite(shotCol(r))) tracerIds.add(shotKey(r));
  }

  /** The bearers of a name by match, worked out once a name: a thousand matches have a thousand "Medic". */
  const byMatch = new Map<number[], Map<number, number[]>>();
  const inMatch = (list: number[], at: number): number[] => {
    let m = byMatch.get(list);
    if (!m) {
      byMatch.set(list, (m = new Map()));
      for (const p of list) {
        if (firstRow[p] < 0) continue;
        const g = matches!(firstRow[p]);
        const l = m.get(g);
        if (l) l.push(p);
        else m.set(g, [p]);
      }
    }
    return m.get(matches!(at)) ?? list;
  };
  /** The other party's names as they are looked up, once a label. */
  const otherNames: (number[] | undefined | null)[] = [];
  /** The person a row names (its other party) in its own match, the one there at `t` where several bear it. */
  const who = (at: number, t: number): number => {
    const id = other!.ids(at);
    let list = otherNames[id];
    if (list === undefined) otherNames[id] = list = names!.get((other!.labels[id] ?? '').trim().toLowerCase()) ?? null;
    if (!list) return -1;
    // Two matches played together may both have a player of that name: the row's own match first.
    if (matches && list.length > 1) list = inMatch(list, at);
    if (list.length === 1) return list[0];
    let best = list[0];
    let bestGap = Infinity;
    for (const p of list) {
      // By its rows, not the motion model: the model may hold one match alone, the events are the whole load's.
      if (firstRow[p] < 0) continue;
      const gap = Math.max(0, time[firstRow[p]] - t, t - time[lastRow[p]]);
      if (gap < bestGap) {
        bestGap = gap;
        best = p;
      }
    }
    return best;
  };

  const addShot = (s: Shot) => void (sink ? sink.shot(s) : e.shots.add(s));
  const addBurst = (b: Burst) => {
    e.longestBurst = Math.max(e.longestBurst, b.seconds);
    if (sink) sink.burst(b);
    else e.bursts.push(b);
  };
  const blast = blastReader(d);
  // The bursts of the moment gone through: a recording may write one twice (War Thunder's server sends 45 of 100 so).
  let now = NaN;
  const nowRows: number[] = [];
  const again = (r: number): boolean => {
    if (time[r] !== now) {
      now = time[r];
      nowRows.length = 0;
    }
    for (const q of nowRows) if (d.px[q] === d.px[r] && d.py[q] === d.py[r] && d.pz[q] === d.pz[r] && ev.ids(q) === ev.ids(r) && (!matches || matches(q) === matches(r))) return true;
    nowRows.push(r);
    return false;
  };
  // Bombs and rockets the data also has as drops (`data/drops.ts`): each bursts where its drop comes down.
  const falls = (dropsOf(d) ?? []).filter((k) => k.group === 'bomb' || k.group === 'rocket' || k.group === 'depth_charge').map((k) => ({ t: k.t + k.fall, x: k.x, z: k.z })).sort((a, b) => a.t - b.t);
  const dropped = (r: number): boolean => {
    for (let i = falls.length ? lowerBound(falls, time[r] - 1) : 0; i < falls.length && falls[i].t <= time[r] + 1; i++) if (Math.hypot(falls[i].x - d.px[r], falls[i].z - d.pz[r]) < 60 * units) return true;
    return false;
  };
  // A smoke screen puff by puff, each for as long as it stood. Not for a thousand matches at once (`sink`).
  const isScreen = !sink && numeric(d, /^smoke.?id$/i) ? labels.map((l) => /^smoke$/i.test(l)) : null;
  const lasting = isScreen?.some(Boolean) ? numeric(d, /^seconds$/i) : null;
  let last: Struck | null = null;
  // Torpedoes that are units of their own (`data/unitTracks.ts`) run as their figures: their launch rows draw no streak.
  const torpedoUnits = !!unitGroups?.includes(1 + UNIT_GROUPS.indexOf('torpedo'));
  for (let r = 0; r < d.count; r++) {
    if ((r & ROWS_MASK) === ROWS_MASK) yield;
    const id = ev.ids(r);
    const t = time[r];
    if (lasting && isScreen![id]) {
      const radius = valueCol ? valueCol(r) : NaN;
      if (radius > 0 && lasting(r) > 0) e.clouds.push({ t, row: r, x: d.px[r], y: d.py[r], z: d.pz[r], r: radius, seconds: lasting(r) });
      continue;
    }
    if (isShot[id]) {
      if (torpedoUnits && TORPEDO_SHOT.test(labels[id])) continue;
      if (flashesOnly && isGunfire[id] && Number.isFinite(gunNo!(r))) continue;
      const sid = shotKey(r);
      // A WoT shot that has its tracer: the tracer is drawn.
      if (/^shot$/i.test(labels[id]) && Number.isFinite(sid) && tracerIds.has(sid)) continue;
      let end = Number.isFinite(sid) ? impactAt.get(sid) : undefined;
      // No impact tied to it: where it was aimed, where the row says.
      const toX = aimTo[0] ? aimTo[0](r) : NaN;
      let aimed = false;
      if (!end && Number.isFinite(toX) && aimTo[1] && aimTo[2]) {
        const w = dataToWorld({ x: toX, y: aimTo[1](r), z: aimTo[2](r) }, d.axes);
        end = [w.x, w.y, w.z];
        aimed = true;
      }
      const o: Vec3 = [d.px[r], d.py[r], d.pz[r]];
      let dir = directionOf(d, r);
      let range = 0;
      if (end) {
        const dx = end[0] - o[0];
        const dy = end[1] - o[1];
        const dz = end[2] - o[2];
        range = Math.hypot(dx, dy, dz);
        if (range > 1e-6) dir = [dx / range, dy / range, dz / range];
      }
      const kind = kindOfRow(r);
      const person = kind ? CATALOG[kind]?.domain === 'person' : false;
      const torpedo = TORPEDO_SHOT.test(labels[id]);
      const raw = valueCol ? valueCol(r) : NaN;
      const v = raw / units;
      // A speed where the row gives one (a WoT tracer's in data units a second; a WoWs shell's muzzle speed, m/s, when
      // that cannot be data units), else the weapon's kind.
      const ms = Number.isFinite(v) && v > 30 && v < 3000 ? v : Number.isFinite(raw) && raw > 30 && raw < 3000 ? raw : NaN;
      const speed = (Number.isFinite(ms) ? ms : torpedo ? 30 : person ? 2500 : 850) * units;
      // A row at the hit, with where it struck (in the table's own frame): fired range / speed before,
      // from where the shooter was then.
      const tx = target[0] ? target[0](r) : NaN;
      if (Number.isFinite(tx) && target[1] && target[2]) {
        const w = dataToWorld({ x: tx, y: target[1](r), z: target[2](r) }, d.axes);
        const len = Math.hypot(w.x - o[0], w.y - o[1], w.z - o[2]);
        if (len > 1e-3) {
          const sp = 850 * units;
          addShot({ t: t - len / sp, row: r, o, dir: [(w.x - o[0]) / len, (w.y - o[1]) / len, (w.z - o[2]) / len], speed: sp, range: len, end: [w.x, w.y, w.z], person: pid[r] });
          e.longestShot = Math.max(e.longestShot, len / sp);
          continue;
        }
      }
      if (!dir) continue;
      if (!range) range = (torpedo ? 3000 : person ? 60 : 1500) * units;
      // A person's gun is at the eye, not the feet.
      if (person) o[1] += 1.45 * units;
      const gun: GunClass = torpedo ? 'torpedo' : gunClass(r);
      // Where its impact says when it landed: flown in that time, on the arc gravity gives a shell that long in
      // the air (a torpedo runs flat). A ship's salvo at 15 km is 10 s up, its arc some 120 m high.
      const flightSaid = flightCol ? flightCol(r) : NaN;
      const landed = end && !aimed && Number.isFinite(sid) ? impactTime.get(sid) : Number.isFinite(flightSaid) && flightSaid > 0 ? t + flightSaid : undefined;
      let sp = speed;
      let arc = 0;
      // Fired at an aim point with no time of flight: as long as its speed takes, on that arc.
      const flightAt = landed !== undefined ? landed - t : aimed && range > 0 ? range / speed : NaN;
      if (Number.isFinite(flightAt) && flightAt > 0 && range > 0) {
        const flight = flightAt;
        sp = range / flight;
        if (!torpedo && flight > 1) arc = ((G * flight * flight) / 8) * units;
      }
      addShot({ t, row: r, o, dir, speed: sp, range, arc, gun });
      e.longestShot = Math.max(e.longestShot, range / sp);
    } else if (isMuzzle[id]) {
      if (!again(r)) addBurst({ t, row: r, x: d.px[r], y: d.py[r], z: d.pz[r], r: 1.2, seconds: 0.15, flash: true });
    } else if (isImpact[id]) {
      if (markKind && !markEmpty![markKind.ids(r)]) continue;
      // A weapon's own impact bursts where its track ends.
      if (saysLanded && landed[pid[r]] && weaponSet.has(pid[r])) continue;
      if (again(r)) continue;
      const b = blast(r, labels[id], onFoot(pid[r]));
      if (b && !dropped(r)) addBurst({ t, row: r, x: d.px[r], y: d.py[r], z: d.pz[r], ...b });
    } else if (isHit[id] || isDeath[id] || (!hasDeath && isKill[id])) {
      // At the victim, the attacker named; for a kill row at the killer, the other way round.
      const reversed = !hasDeath && isKill[id];
      const named = other ? who(r, t) : -1;
      const victim = reversed ? named : pid[r];
      const attacker = reversed ? pid[r] : named;
      if (victim < 0) continue;
      const w = weapon ? (weapon.labels[weapon.ids(r)] ?? '') : '';
      // The same hit written twice (War Thunder's severe and critical rows): one marker.
      if (last && last.t === t && last.victim === victim && last.kill === !isHit[id]) continue;
      last = { t, row: r, victim, attacker, kill: !isHit[id], gun: !EXPLOSIVE.test(w), person: onFoot(victim) };
      if (sink) sink.struck(last);
      else e.struck.push(last);
    } else if (!sink && isLaunch[id] && weaponTracks === 0) {
      const w = (weapon ? (weapon.labels[weapon.ids(r)] ?? '') : '').toLowerCase();
      const kind = /bomb/.test(w) ? 'bomb' : /rocket/.test(w) ? 'rocket' : /torpedo/.test(w) ? 'torpedo' : /missile/.test(w) ? 'missile' : null;
      if (kind) e.launches.push({ t, row: r, launcher: pid[r], kind });
    }
  }
  e.shots.done();
  return e;
}

export class WeaponLayer {
  private readonly s = emptySample();
  private readonly s2 = emptySample();
  /** Drawn last frame, for the stats line. */
  drawn = 0;

  build(d: Dataset, view: WeaponView, live: LiveBoxes, out: VertexBuffer): number {
    ballSink = view.balls ?? null;
    try {
      return this.buildAll(d, view, live, out);
    } finally {
      ballSink = null;
    }
  }

  private buildAll(d: Dataset, view: WeaponView, live: LiveBoxes, out: VertexBuffer): number {
    const units = unitsPerMetreOf(d);
    const e = eventsOf(d, units, view.kindOfRow);
    const t = view.t;
    const px = view.pixelSize;
    const showShots = view.shots !== false;
    const showBursts = view.explosions !== false;
    let n = 0;
    // Of the match played alone, and of the one whose effects are shown where several play together.
    const scope = view.scope ?? SCOPE_ALL;
    const matches = e.matches;
    const inSession = (row: number) => (view.session < 0 || !d.sessionId || d.sessionId[row] === view.session) && (scope === SCOPE_ALL || (matches ? matches(row) === scope : scope !== SCOPE_NONE)) && (!view.rowShown || view.rowShown(row));

    // Weapons in flight: smoke behind them; bullets and shells as streaks; explosions as fireballs.
    const m = view.motion;
    for (let i = 0; i < live.count; i++) {
      const kind = live.kinds[i];
      if (!kind) continue;
      const row = live.rows[i];
      if (row < 0 || !d.personId) continue;
      const p = d.personId[row];
      const c = i * live.stride;
      const at: Vec3 = [live.cubes[c], live.cubes[c + 1], live.cubes[c + 2]];
      // A weapon in flight is a unit and keeps its smoke, whosever it is; bullets and bursts go with the match shown.
      if ((kind === '~projectile' || kind === '~explosion') && !inSession(row)) continue;
      if (kind === '~projectile') {
        if (showShots && m && m.at(p, t - 0.05, view.session, this.s2)) {
          this.streak(out, [this.s2.x, this.s2.y, this.s2.z], at, view, TRACER, 0.95, 0.3 * units, 2);
          n++;
        }
        continue;
      }
      if (kind === '~explosion') {
        if (!showBursts) continue;
        const r = Math.max(5 * units, blastPixels(5) * px(at[0], at[1], at[2]));
        ball(out, at, r, FIRE, 0.6);
        n++;
        continue;
      }
      const cls = CATALOG[kind];
      if (!cls || cls.domain !== 'missile' || !m) continue;
      const bomb = /bomb/i.test(cls.cls);
      this.smoke(out, p, t, bomb ? 1.5 : 7, bomb ? 0.25 : 1, view, units);
      n++;
    }

    // Where weapon tracks ended: a burst.
    for (const w of e.ends) {
      if (w.t > t) break;
      const age = t - w.t;
      if (age > 2.5 || !inSession(w.row)) continue;
      this.explosion(out, [w.x, w.y, w.z], age, w.r, 2.5, view, units);
      n++;
    }

    // Shots: the round flies from the gun at its speed, out to its impact or range.
    const shots = e.shots;
    const span = e.longestShot + 0.1;
    for (let i = showShots ? shots.from(t - span) : shots.length; i < shots.length && shots.at(i) <= t; i++) {
      if (!inSession(shots.rowOf(i))) continue;
      let s = shots.get(i);
      if (s.end && s.person !== undefined && m && m.at(s.person, s.t, view.session, this.s)) {
        // From the gun where it fired, to where the round struck.
        const o: Vec3 = [this.s.x, this.s.y, this.s.z];
        const dx = s.end[0] - o[0], dy = s.end[1] - o[1], dz = s.end[2] - o[2];
        const len = Math.hypot(dx, dy, dz);
        if (len > 1e-3) s = { ...s, o, dir: [dx / len, dy / len, dz / len], range: len };
      }
      const age = t - s.t;
      const flown = age * s.speed;
      if (flown > s.range + s.speed * 0.05) continue;
      const look = GUN_LOOK[s.gun ?? ''];
      const len = Math.min(s.range, Math.max(30 * units, s.speed * 0.035));
      const head = Math.min(s.range, flown);
      const tail = Math.max(0, head - len);
      if (head <= tail) continue;
      const a = shotPoint(s, tail);
      const b = shotPoint(s, head);
      // A main gun's shell leaves its arc behind it, faint: a salvo reads as one, from the guns towards the target.
      if (look.trail && s.arc && tail > 0) {
        const steps = 12;
        let prev = shotPoint(s, 0);
        for (let k = 1; k <= steps; k++) {
          const at = shotPoint(s, (tail * k) / steps);
          this.streak(out, prev, at, view, look.col, 0.22 * look.alpha, 0.4 * look.width * units, 1);
          prev = at;
        }
      }
      this.streak(out, a, b, view, look.col, (flown > s.range ? 0.5 : 1) * look.alpha, look.width * units, look.px);
      n++;
    }

    for (let i = lowerBound(e.bursts, t - e.longestBurst); i < e.bursts.length && e.bursts[i].t <= t; i++) {
      const b = e.bursts[i];
      if (!inSession(b.row) || t - b.t > b.seconds) continue;
      if (b.flash) {
        if (!showShots) continue;
        const age = t - b.t;
        const r = Math.max(b.r * units, 3 * px(b.x, b.y, b.z));
        muzzleFlash((c, rr, col, a) => ball(out, c, rr, col, a), [b.x, b.y, b.z], r, 0.95 * (1 - age / b.seconds));
        n++;
        continue;
      }
      this.explosion(out, [b.x, b.y, b.z], t - b.t, b.r, b.seconds, view, units, b.look);
      n++;
    }

    if (showBursts)
      for (const c of e.clouds) {
        const age = t - c.t;
        if (age < 0 || age > c.seconds || !inSession(c.row)) continue;
        this.screen(out, c, 0.3 * Math.min(1, (age + 0.5) / 2, (c.seconds - age + 0.5) / 2));
        n++;
      }

    // Hits and kills, with inferred rounds from the attacker where the data has no shots of its own.
    const struck = e.struck;
    const inferRounds = shots.length === 0;
    for (let i = lowerBound(struck, t - 3); i < struck.length && struck[i].t <= t + 2.5; i++) {
      const h = struck[i];
      if (!m) break;
      if (!inSession(h.row) || (view.personShown && !view.personShown(h.victim))) continue;
      if (showShots && inferRounds && h.gun && h.attacker >= 0 && h.attacker !== h.victim && (!view.personShown || view.personShown(h.attacker))) n += this.inferredBurst(out, h, view, units);
      if (h.t > t) continue;
      const age = t - h.t;
      if (h.kill) {
        // A person's death is no explosion: their figure falls and the death's mark shows where (`deaths.ts`).
        if (h.person || age > KILL_LOOK.seconds) continue;
        // Where it died, not where its wreck went.
        if (!m.at(h.victim, h.t, view.session, this.s)) continue;
        this.explosion(out, [this.s.x, this.s.y, this.s.z], age, KILL_LOOK.r, KILL_LOOK.seconds, view, units);
        n++;
      } else {
        if (age > HIT_LOOK.seconds) continue;
        // On the unit hit, as it flies on.
        if (!m.at(h.victim, t, view.session, this.s)) continue;
        const at: Vec3 = [this.s.x, this.s.y, this.s.z];
        // A person on foot: a small flash at the body, not a vehicle's.
        const look = h.person ? HIT_LOOK.person : HIT_LOOK.vehicle;
        ball(out, at, Math.max(look.r * units, look.px * px(at[0], at[1], at[2])) * (0.6 + age), FIRE_CORE, 0.85 * (1 - age / HIT_LOOK.seconds));
        n++;
      }
    }

    // Releases with no flight in the data: a bomb falls, a rocket flies on, from the launcher's state.
    for (let i = lowerBound(e.launches, t - 60); i < e.launches.length && e.launches[i].t <= t; i++) {
      const l = e.launches[i];
      if (!m) break;
      if (!inSession(l.row) || !this.settle(l, view, units)) continue;
      const age = t - l.t;
      const flight = l.flight!;
      if (age > flight + 2.5) continue;
      if (age > flight) {
        const at = this.ballistic(l, flight, units);
        this.explosion(out, at, age - flight, l.kind === 'bomb' ? 14 : 6, 2.5, view, units);
        n++;
        continue;
      }
      const at = this.ballistic(l, age, units);
      const prev = this.ballistic(l, Math.max(0, age - (l.kind === 'bomb' ? 0.6 : 1.2)), units);
      // Drawn paler: inferred, not read.
      this.streak(out, prev, at, view, l.kind === 'bomb' ? [0.75, 0.75, 0.72] : SMOKE, 0.45, (l.kind === 'bomb' ? 0.35 : 0.8) * units, 2);
      const r = Math.max(0.4 * units, 3 * px(at[0], at[1], at[2]));
      ball(out, at, r, l.kind === 'bomb' ? [0.3, 0.3, 0.28] : FIRE_CORE, 0.8);
      n++;
    }
    // What aircraft and ships drop, where the data says where it comes down (`data/drops.ts`).
    const drops = dropsOf(d);
    if (drops && m) n += this.drawDrops(out, d, drops, view, units, inSession);
    this.drawn = n;
    return n;
  }

  /** Per drop of the dataset drawn last: where it is let go and where it ends. */
  private dropPaths = new WeakMap<Drop, { from: Vec3; to: Vec3 } | null>();
  private dropData: Dataset | null = null;
  /** Per owner person, the squadrons it sent out; and the squadrons' middle height, data units. */
  private squadrons = new Map<number, number[]>();
  private airHeight = NaN;

  /**
   * Each drop from where it was let go to where it comes down, as its figure at true size with a pale trail (and a
   * dot a few pixels big far off), then a burst there: a bomb and a rocket a fireball, a depth charge a column of
   * water, an aerial torpedo a splash (its run is the torpedo's own track). Never held: gone once its burst is.
   */
  private drawDrops(out: VertexBuffer, d: Dataset, drops: readonly Drop[], view: WeaponView, units: number, inSession: (row: number) => boolean): number {
    const t = view.t;
    const px = view.pixelSize;
    const hidden = view.unitsHidden ?? [];
    let n = 0;
    for (let i = lowerBound(drops, t - 30); i < drops.length && drops[i].t <= t; i++) {
      const k = drops[i];
      const age = t - k.t;
      if (age > k.fall + DROP_BURST) continue;
      if (hidden.includes(k.group)) continue;
      if (!inSession(k.row)) continue;
      const path = this.dropPath(d, k, view, units);
      if (!path) continue;
      const { from, to } = path;
      if (age > k.fall) {
        const a = age - k.fall;
        if (k.group === 'bomb' || k.group === 'rocket') this.explosion(out, to, a, k.group === 'bomb' ? 14 : 6, DROP_BURST, view, units);
        else {
          // Water thrown up: a white column for a depth charge, a small splash for a torpedo entering the water.
          const big = k.group === 'depth_charge' ? 8 : 3;
          const r = Math.max(big * units, 4 * px(to[0], to[1], to[2]));
          const up = Math.min(1, a / 0.4);
          ball(out, [to[0], to[1] + r * 0.6 * up, to[2]], r * (0.4 + 0.6 * up), WATER, 0.6 * (1 - a / DROP_BURST));
        }
        n++;
        continue;
      }
      const s = age / k.fall;
      const at = dropPoint(k, from, to, s);
      const dir = dropDir(k, from, to, s);
      const tail = dropPoint(k, from, to, Math.max(0, s - 0.35));
      this.streak(out, tail, at, view, k.group === 'rocket' ? SMOKE : [0.75, 0.75, 0.72], 0.4, (k.group === 'rocket' ? 0.8 : 0.3) * units, 1.5);
      const kind = dropFigure(k.group, k.air ? 'aircraft' : 'depth_charge', k.calibre);
      const mesh = kind && view.figureMesh ? view.figureMesh(kind) : null;
      const team: Rgb = view.colorOfPerson(k.owner);
      if (mesh) figure(out, mesh, frameAlong(at, dir), units, team, 1);
      // Far off a few pixels still, so a salvo reads.
      const pxAt = px(at[0], at[1], at[2]);
      if (!mesh || pxAt * 3 > 2 * units) ball(out, at, Math.max(0.4 * units, 1.5 * pxAt), k.group === 'rocket' ? FIRE_CORE : [0.3, 0.3, 0.28], 0.85);
      n++;
    }
    return n;
  }

  /** Where a drop is let go and where it ends (null: nowhere to draw it from), worked out once a drop. */
  private dropPath(d: Dataset, k: Drop, view: WeaponView, units: number): { from: Vec3; to: Vec3 } | null {
    if (this.dropData !== d) {
      this.dropData = d;
      this.dropPaths = new WeakMap();
      this.squadrons.clear();
      const owners = unitOwners(d);
      const groups = personUnitGroups(d);
      const firstTorpedo = 1 + UNIT_GROUPS.indexOf('torpedo');
      const heights: number[] = [];
      const m = view.motion;
      for (let p = 0; p < owners.length; p++) {
        if (owners[p] < 0 || !groups || !groups[p] || groups[p] >= firstTorpedo) continue;
        let list = this.squadrons.get(owners[p]);
        if (!list) this.squadrons.set(owners[p], (list = []));
        list.push(p);
        if (m && m.start[p + 1] > m.start[p]) heights.push(d.py[m.knots[(m.start[p] + m.start[p + 1]) >> 1]]);
      }
      heights.sort((a, b) => a - b);
      this.airHeight = heights.length ? heights[heights.length >> 1] : NaN;
    }
    const hit = this.dropPaths.get(k);
    if (hit !== undefined) return hit;
    let from: Vec3 | null = null;
    // The owner's squadron nearest the place it comes down, where it was when it let go.
    const m = view.motion;
    let best = Infinity;
    for (const p of k.air ? (this.squadrons.get(k.owner) ?? []) : []) {
      if (!m || !m.at(p, k.t, -1, this.s, k.match)) continue;
      const dist = Math.hypot(this.s.x - k.x, this.s.z - k.z);
      if (dist < best) {
        best = dist;
        from = [this.s.x, this.s.y, this.s.z];
      }
    }
    const path = dropEnds(k, from, this.airHeight, units);
    this.dropPaths.set(k, path);
    return path;
  }

  /** Rounds from the attacker that arrive on the victim at the hit: five, 90 ms apart, dashed. */
  private inferredBurst(out: VertexBuffer, h: Struck, view: WeaponView, units: number): number {
    const m = view.motion!;
    const speed = ROUND_LOOK.speed * units;
    const t = view.t;
    let n = 0;
    for (let k = 0; k < ROUND_LOOK.rounds; k++) {
      const arrive = h.t - k * ROUND_LOOK.gap;
      if (arrive < t - 0.05) continue;
      if (!m.at(h.attacker, arrive, view.session, this.s) || !m.at(h.victim, arrive, view.session, this.s2)) return n;
      const dx = this.s2.x - this.s.x;
      const dy = this.s2.y - this.s.y;
      const dz = this.s2.z - this.s.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > ROUND_LOOK.reach * units || dist < 1e-3) return n;
      const fired = arrive - dist / speed;
      if (t < fired) continue;
      // The gun is where the attacker was when it fired; the round goes to where the victim is when it arrives.
      if (!m.at(h.attacker, fired, view.session, this.s)) continue;
      const o: Vec3 = [this.s.x, this.s.y, this.s.z];
      const ex = this.s2.x - o[0];
      const ey = this.s2.y - o[1];
      const ez = this.s2.z - o[2];
      const len = Math.hypot(ex, ey, ez);
      const flown = Math.min(len, (t - fired) * speed);
      const streak = Math.min(len, 30 * units);
      const head = flown;
      const tail = Math.max(0, head - streak);
      const at = (s: number): Vec3 => [o[0] + (ex * s) / len, o[1] + (ey * s) / len, o[2] + (ez * s) / len];
      // Dashed: three pieces with gaps, the mark of rounds the data does not have.
      for (let j = 0; j < 3; j++) {
        const s0 = tail + ((head - tail) * j) / 3;
        const s1 = s0 + ((head - tail) / 3) * 0.55;
        this.streak(out, at(s0), at(s1), view, TRACER_INFERRED, ROUND_LOOK.alpha, ROUND_LOOK.width * units, ROUND_LOOK.px);
      }
      n++;
    }
    return n;
  }

  /** The launcher's position and velocity at release, and how long the weapon flies before it meets the ground. */
  private settle(l: Launch, view: WeaponView, units: number): boolean {
    if (l.settled) return true;
    const m = view.motion!;
    if (!l.p0) {
      if (!m.at(l.launcher, l.t, -1, this.s, matchOfRow(m.d, l.row))) {
        l.settled = true;
        l.flight = 0;
        return false;
      }
      const v: Vec3 = [this.s.vx, this.s.vy, this.s.vz];
      if (l.kind === 'rocket' || l.kind === 'missile') {
        // On along the launcher's nose, some 400 m/s faster.
        const sp = Math.hypot(v[0], v[1], v[2]) || 1;
        const k = (sp + 400 * units) / sp;
        v[0] *= k;
        v[1] *= k;
        v[2] *= k;
      }
      l.p0 = [this.s.x, this.s.y, this.s.z];
      l.v0 = v;
    }
    // Step along the path until it meets the level, the data's floor at the latest.
    const floor = view.motion ? (this.floor ??= floorOf(view.motion)) : -Infinity;
    const limit = l.kind === 'bomb' ? 90 : 8;
    // A second a step for a bomb (a ray cast each against the level), a quarter for a rocket.
    const dt = l.kind === 'bomb' ? 1 : 0.25;
    let prev = this.ballistic(l, 0, units);
    let known = true;
    for (let a = dt; a <= limit; a += dt) {
      const next = this.ballistic(l, a, units);
      const dir: Vec3 = [next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]];
      const len = Math.hypot(dir[0], dir[1], dir[2]);
      if (len > 0 && view.ground) {
        const hit = view.ground(prev, [dir[0] / len, dir[1] / len, dir[2] / len], len);
        if (hit === undefined) known = false;
        else if (hit !== null) {
          l.flight = a - dt + (dt * hit) / len;
          l.settled = known;
          return true;
        }
      }
      if (next[1] < floor) {
        l.flight = a;
        l.settled = known;
        return true;
      }
      prev = next;
    }
    l.flight = limit;
    l.settled = known;
    return true;
  }

  private floor: number | undefined;

  private ballistic(l: Launch, age: number, units: number): Vec3 {
    const g = l.kind === 'bomb' || l.kind === 'torpedo' ? 9.81 * units : 0;
    return [l.p0![0] + l.v0![0] * age, l.p0![1] + l.v0![1] * age - 0.5 * g * age * age, l.p0![2] + l.v0![2] * age];
  }

  /**
   * A burst `radius` metres big at `age` of its `seconds`, by its look (`data/blasts.ts`): a fireball with a bright
   * core and dust rising out of it, a short flash, a cloud, water thrown up. Never smaller than a few pixels, fewer
   * the smaller it is. The outermost ball first: each is blended over what is behind it and hides nothing.
   */
  private explosion(out: VertexBuffer, at: Vec3, age: number, radius: number, seconds: number, view: WeaponView, units: number, look: BlastLook = 'fire'): void {
    if (view.explosions === false || age < 0 || age > seconds) return;
    const r = Math.max(radius * units, blastPixels(radius) * view.pixelSize(at[0], at[1], at[2]));
    const s = age / seconds;
    const cloud = CLOUDS[look];
    const pop = POPS[look];
    if (cloud) return ball(out, at, r * (0.35 + 0.65 * Math.min(1, age / 0.6)), cloud, 0.5 * Math.min(1, 2 * (1 - s)));
    if (pop) return ball(out, at, r * (0.6 + 0.4 * s), pop, 0.9 * (1 - s));
    if (look === 'water') {
      const up = Math.min(1, age / 0.4);
      return ball(out, [at[0], at[1] + r * 0.6 * up, at[2]], r * (0.4 + 0.6 * up), WATER, 0.6 * (1 - s));
    }
    const grow = Math.min(1, age / Math.min(0.35, seconds / 3));
    if (radius >= DUST_FROM) ball(out, [at[0], at[1] + r * 0.5 * s, at[2]], r * (0.4 + 0.7 * s) * grow, DUST, 0.3 * (1 - s));
    const k = 1 - age / (seconds * 0.5);
    if (k <= 0) return;
    ball(out, at, r * (0.4 + 0.6 * grow), FIRE, 0.45 * k);
    ball(out, at, r * (0.25 + 0.35 * grow), FIRE_CORE, 0.85 * k);
  }

  /** A smoke screen's puff: a low dome of its radius, seen through, so that the ships in it stay in sight. */
  private screen(out: VertexBuffer, c: Cloud, alpha: number): void {
    const [r, g, b] = SCREEN;
    const rim = (k: number, i: number, y: number): Vec3 => {
      const a = (i / SCREEN_SIDES) * 2 * Math.PI;
      return [c.x + Math.cos(a) * c.r * k, c.y + y * c.r, c.z + Math.sin(a) * c.r * k];
    };
    const v = (p: Vec3) => out.vertex(p[0], p[1], p[2], r, g, b, alpha * MS);
    const top: Vec3 = [c.x, c.y + SCREEN_HEIGHT * c.r, c.z];
    for (let i = 0; i < SCREEN_SIDES; i++) {
      const [a0, a1, b0, b1] = [rim(1, i, 0), rim(1, i + 1, 0), rim(0.7, i, 0.7 * SCREEN_HEIGHT), rim(0.7, i + 1, 0.7 * SCREEN_HEIGHT)];
      for (const p of [a0, a1, b0, a1, b1, b0, b0, b1, top]) v(p);
    }
  }

  /** The smoke a weapon leaves: its curve over the last `seconds`, widening and fading with age. */
  private smoke(out: VertexBuffer, person: number, t: number, seconds: number, width: number, view: WeaponView, units: number): void {
    const m = view.motion!;
    const pts: number[] = [];
    m.trail(person, t - seconds, t, 0.08, this.s2, (s, ts, join) => {
      if (!join) pts.length = 0;
      pts.push(s.x, s.y, s.z, ts);
      return true;
    });
    if (pts.length < 8) return;
    for (let i = 4; i < pts.length; i += 4) {
      const age0 = t - pts[i - 1];
      const age1 = t - pts[i + 3];
      const a: Vec3 = [pts[i - 4], pts[i - 3], pts[i - 2]];
      const b: Vec3 = [pts[i], pts[i + 1], pts[i + 2]];
      const w0 = width * units * (1 + age0 * 0.8);
      const w1 = width * units * (1 + age1 * 0.8);
      const al0 = 0.7 * Math.max(0, 1 - age0 / seconds);
      const al1 = 0.7 * Math.max(0, 1 - age1 / seconds);
      this.quad(out, a, b, w0, w1, view, SMOKE, al0, al1, 1.5);
    }
  }

  private streak(out: VertexBuffer, a: Vec3, b: Vec3, view: WeaponView, col: Rgb, alpha: number, width: number, minPx: number): void {
    this.quad(out, a, b, width, width, view, col, alpha * 0.35, alpha, minPx);
  }

  /** A band from a to b facing the camera, `wa` and `wb` wide (at least `minPx` pixels). */
  private quad(out: VertexBuffer, a: Vec3, b: Vec3, wa: number, wb: number, view: WeaponView, col: Rgb, alA: number, alB: number, minPx: number): void {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const mx = (a[0] + b[0]) / 2 - view.eye[0];
    const my = (a[1] + b[1]) / 2 - view.eye[1];
    const mz = (a[2] + b[2]) / 2 - view.eye[2];
    let sx = dy * mz - dz * my;
    let sy = dz * mx - dx * mz;
    let sz = dx * my - dy * mx;
    const sl = Math.hypot(sx, sy, sz);
    if (sl < 1e-12) return;
    sx /= sl;
    sy /= sl;
    sz /= sl;
    const ha = Math.max(wa, minPx * view.pixelSize(a[0], a[1], a[2])) / 2;
    const hb = Math.max(wb, minPx * view.pixelSize(b[0], b[1], b[2])) / 2;
    const [r, g, bl] = col;
    const v = (x: number, y: number, z: number, al: number) => out.vertex(x, y, z, r, g, bl, al * MS);
    v(a[0] - sx * ha, a[1] - sy * ha, a[2] - sz * ha, alA);
    v(a[0] + sx * ha, a[1] + sy * ha, a[2] + sz * ha, alA);
    v(b[0] + sx * hb, b[1] + sy * hb, b[2] + sz * hb, alB);
    v(a[0] - sx * ha, a[1] - sy * ha, a[2] - sz * ha, alA);
    v(b[0] + sx * hb, b[1] + sy * hb, b[2] + sz * hb, alB);
    v(b[0] - sx * hb, b[1] - sy * hb, b[2] - sz * hb, alB);
  }
}

/** A shot's point `along` data units of its range along its line, raised on its arc. */
export function shotPoint(s: { o: Vec3; dir: Vec3; range: number; arc?: number }, along: number): Vec3 {
  const f = s.range > 0 ? Math.min(1, Math.max(0, along / s.range)) : 0;
  const up = s.arc ? 4 * s.arc * f * (1 - f) : 0;
  return [s.o[0] + s.dir[0] * along, s.o[1] + s.dir[1] * along + up, s.o[2] + s.dir[2] * along];
}

/** The lowest point any track reaches: what a weapon with no level under it stops at. */
function floorOf(m: MotionModel): number {
  return m.d.bounds.minY;
}

function lowerBound<T extends { t: number }>(a: readonly T[], t: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** A ball of `r` around `c`, lit from above, the colour fading to `alpha`. */
const LAT = 7;
const LON = 12;
const UNIT: Vec3[] = [];
for (let i = 0; i <= LAT; i++) {
  const th = (Math.PI * i) / LAT;
  for (let j = 0; j <= LON; j++) {
    const ph = (2 * Math.PI * j) / LON;
    UNIT.push([Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)]);
  }
}
/** Where `ball` puts its balls while a frame's weapons are built (`WeaponView.balls`). */
let ballSink: WeaponView['balls'] = null;

let ballMeshMade: FigureMesh | null = null;
/** The ball mesh's own alpha, just under `SEE_THROUGH_BELOW`. */
const BALL_ALPHA = 0.99;

/** The alpha of a ball's instance: its front and back are both blended, and together cover as `alpha` says. */
export function ballAlpha(alpha: number): number {
  return 1 - Math.sqrt(1 - Math.min(1, Math.max(0, alpha)));
}

/** A muzzle flash of `r` at `c`: a white-hot core in an orange flame, given to `add` outermost first (both are blended). */
export function muzzleFlash(add: (c: Vec3, r: number, col: Rgb, alpha: number) => void, c: Vec3, r: number, alpha: number): void {
  add(c, r, FIRE, FLASH_FLAME * alpha);
  add(c, r * FLASH_CORE, FIRE_CORE, alpha);
}
/**
 * The ball as a figure mesh (`figures/instances.ts`): the unit sphere `ball` draws, lit from above as it
 * is, unlit by the figures' light and times the instance's colour (`TINT_TEAM`). Its alpha makes it a see-through part
 * (`SEE_THROUGH_BELOW`): drawn after everything solid, writing no depth. Drawn among the solid ones, a fading ball
 * hid the ship behind it and showed the background instead: ships with an atlas are drawn after it (2026-12-21).
 */
export function ballMesh(): FigureMesh {
  if (ballMeshMade) return ballMeshMade;
  const count = LAT * LON * 6;
  const data = new Float32Array(count * MESH_STRIDE);
  let o = 0;
  const v = (k: number) => {
    const u = UNIT[k];
    const light = 0.75 + 0.25 * u[1];
    data[o] = u[0];
    data[o + 1] = u[1];
    data[o + 2] = u[2];
    data[o + 3] = light;
    data[o + 4] = light;
    data[o + 5] = light;
    data[o + 6] = BALL_ALPHA;
    data[o + 11] = TINT_TEAM;
    o += MESH_STRIDE;
  };
  for (let i = 0; i < LAT; i++) {
    for (let j = 0; j < LON; j++) {
      const a = i * (LON + 1) + j;
      const b = a + LON + 1;
      v(a);
      v(b);
      v(a + 1);
      v(a + 1);
      v(b);
      v(b + 1);
    }
  }
  ballMeshMade = newMesh(data, count);
  return ballMeshMade;
}

const BALL_F: Vec3 = [1, 0, 0];
const BALL_R: Vec3 = [0, 0, 1];
const BALL_U: Vec3 = [0, 1, 0];

export function ball(out: VertexBuffer, c: Vec3, r: number, col: Rgb, alpha: number): void {
  if (alpha <= 0.01) return;
  if (ballSink) {
    const o = ballSink.origin;
    ballSink.batches.add(ballMesh(), { o: [c[0] - o[0], c[1] - o[1], c[2] - o[2]], f: BALL_F, r: BALL_R, u: BALL_U }, r, col, ballAlpha(alpha));
    return;
  }
  // Its front and its back are both blended here too (the triangles under `SEE_THROUGH_BELOW` write no depth).
  const each = ballAlpha(alpha);
  const v = (k: number) => {
    const u = UNIT[k];
    const light = 0.75 + 0.25 * u[1];
    out.vertex(c[0] + u[0] * r, c[1] + u[1] * r, c[2] + u[2] * r, Math.min(1, col[0] * light), Math.min(1, col[1] * light), Math.min(1, col[2] * light), each);
  };
  for (let i = 0; i < LAT; i++) {
    for (let j = 0; j < LON; j++) {
      const a = i * (LON + 1) + j;
      const b = a + LON + 1;
      v(a);
      v(b);
      v(a + 1);
      v(a + 1);
      v(b);
      v(b + 1);
    }
  }
}

/** Seconds a drop's burst lasts; how deep a ship's depth charge sinks, metres; how far its aircraft may be, metres. */
export const DROP_BURST = 2.5;
const DEPTH_CHARGE_SINK = 20;
const MAX_DROP_REACH = 4000;
export const WATER: Rgb = [0.85, 0.92, 1.0];

/**
 * A drop's place a share `s` (0..1) of its fall along: a rocket flies straight, a bomb (and a depth charge, an
 * aerial torpedo) keeps its way over the ground and falls ever faster, a ship's depth charge sinks.
 */
export function dropPoint(k: Pick<Drop, 'group' | 'air'>, from: Vec3, to: Vec3, s: number): Vec3 {
  const q = Math.min(1, Math.max(0, s));
  const fall = k.group === 'rocket' || !k.air ? q : q * q;
  return [from[0] + (to[0] - from[0]) * q, from[1] + (to[1] - from[1]) * fall, from[2] + (to[2] - from[2]) * q];
}

/**
 * Where a drop starts and ends: from `squadron`, where its owner's nearest squadron was as it let go (null: none
 * known; one too far off is not taken), else straight down from the squadrons' usual height (`airHeight`, NaN:
 * from as high as it falls in its time); a ship's depth charge sinks from where the data puts it.
 */
export function dropEnds(k: Drop, squadron: Vec3 | null, airHeight: number, units: number): { from: Vec3; to: Vec3 } {
  const at: Vec3 = [k.x, k.y, k.z];
  if (!k.air) return { from: at, to: [k.x, k.y - DEPTH_CHARGE_SINK * units, k.z] };
  if (squadron && Math.hypot(squadron[0] - k.x, squadron[2] - k.z) <= MAX_DROP_REACH * units) return { from: squadron, to: at };
  const h = Number.isFinite(airHeight) && airHeight > k.y ? airHeight - k.y : 0.5 * 9.81 * k.fall * k.fall * units;
  return { from: [k.x, k.y + h, k.z], to: at };
}

/** Which way a drop points a share `s` along (its velocity's direction). */
export function dropDir(k: Pick<Drop, 'group' | 'air'>, from: Vec3, to: Vec3, s: number): Vec3 {
  const q = Math.min(1, Math.max(0, s));
  const dy = k.group === 'rocket' || !k.air ? to[1] - from[1] : 2 * q * (to[1] - from[1]);
  const v: Vec3 = [to[0] - from[0], dy, to[2] - from[2]];
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, -1, 0];
}

/** A frame at `o` pointing along `f` (unit), its up as near the world's as it can be. */
function frameAlong(o: Vec3, f: Vec3): Frame3 {
  const up: Vec3 = Math.abs(f[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
  let r: Vec3 = [f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]];
  const rl = Math.hypot(r[0], r[1], r[2]) || 1;
  r = [r[0] / rl, r[1] / rl, r[2] / rl];
  const u: Vec3 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  return { o, f, r, u };
}

/** A figure's mesh placed at `fr`, `scale` data units a metre: an instance beside the balls, else its triangles. */
function figure(out: VertexBuffer, mesh: FigureMesh, fr: Frame3, scale: number, team: Rgb, alpha: number): void {
  if (ballSink) {
    const o = ballSink.origin;
    ballSink.batches.add(mesh, { ...fr, o: [fr.o[0] - o[0], fr.o[1] - o[1], fr.o[2] - o[2]] }, scale, team, alpha);
    return;
  }
  const b: FigureBatch = { mesh, data: new Float32Array(INSTANCE_STRIDE), count: 1 };
  b.data.set([fr.o[0], fr.o[1], fr.o[2], scale, fr.f[0], fr.f[1], fr.f[2], alpha, fr.u[0], fr.u[1], fr.u[2], 0, team[0], team[1], team[2], NO_PITCH]);
  expand(b, out);
}

export type { MotionSample };
