/**
 * A tactics plan: figures placed on a level, arrows for how they move, thrown
 * utility, areas and notes, in steps (phases) that play one after another.
 *
 * A figure has a place in each step it was moved in, and keeps its last one
 * otherwise. An arrow drawn from a figure in a step is that figure's route in
 * the step: played back, the figure walks it, and where the arrow ends is
 * where the figure stands in the next step. A throw is an arc from the thrower
 * to where the utility lands, the utility's figure there.
 *
 * Plain data, saved as JSON (`.h3dplan.json`); nothing in it refers to the
 * renderer, so a plan opens in any later version that knows its `version`.
 */

import type { Mode } from './speeds';
import { groundAt, planTimings, poseOnRoute, stepDuration, stepStart, unitsPerMetre } from './timing';
import { channelAt } from './keyframes';
import { applyTaskMoves, readCodes, readTasks, type GoCode, type PlanTask } from './tasks';
import { readPlanMission, type PlanMission } from './missionLink';
import { bodySpan, fittingLegs, moverOf, poseAlong } from './groundPath';
import { bankFor, blendAngle, climbAt, ease, flies, turnAmount, turnPath, turnRadius, turnYaw } from './motionPath';
import { withAims } from './aimLock';
import { throwFlight } from './fire';
import { CATALOG } from '../figures/catalog';
import { FRAME_MARK, planGame } from '../data/frames';
import { turnedPlan } from '../data/keptPlaces';
import { readFog, readVis, type PlanFog } from './fog';
import { readDebrief, type PlanDebrief } from './debriefModel';

export type Vec3 = { x: number; y: number; z: number };

export interface PlanTeam {
  id: string;
  name: string;
  /** sRGB 0..1. */
  color: [number, number, number];
  /** A squad: the team (side) it belongs to, drawn in a shade of that team's colour (`teams.ts`). */
  parent?: string;
}

export interface PlanKey extends Vec3 {
  /** Heading, radians, as box yaw: 0 looks along -z, pi/2 along +x. */
  yaw: number;
  /** Nose up, and right side down, radians; absent is level. */
  pitch?: number;
  roll?: number;
}

/**
 * From a moment of playback on, where a figure's turret (and gun), eyes or
 * sensor point: kept on a point in the level however the figure moves and
 * turns, or (`at` null) back to their angle from the hull, as the keyframes
 * say (`aim.ts`). They turn there at their own speed, never in one jump.
 */
export interface AimLock {
  what: 'turret' | 'view' | 'sensor';
  /** Seconds from the plan's start. */
  t: number;
  at: Vec3 | null;
}

/** Where a figure is at a moment of playback, and where its turret, gun, eyes and sensor point (`keyframes.ts`). */
export interface BoardPose extends PlanKey {
  /** Turret yaw from the hull's forward, radians, right positive. */
  turret?: number;
  /** Gun elevation, radians, up positive. */
  gun?: number;
  /** Where it looks, and where its sensor points: yaw from the hull's forward (right positive) and pitch, radians. */
  view?: { yaw: number; pitch: number };
  sensor?: { yaw: number; pitch: number };
}

/**
 * A named layer of the board: a squad's routes, a plan, one of several
 * alternatives for the same figures. Hidden, what is on it is neither drawn
 * nor played; locked, it is drawn and played but cannot be picked or changed.
 * Later layers lie over earlier ones: where two shown layers both route a
 * figure in a step, the later one's route is the one it walks.
 */
export interface PlanLayer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
}

/** The layer everything is on that names none. */
export const BASE_LAYER = 'base';

export interface PlanFigure {
  id: string;
  /** A catalogue name (`figures/catalog.ts`). */
  kind: string;
  team: string;
  label: string;
  /** The layer it is on; absent: `BASE_LAYER`. */
  layer?: string;
  /** Keyframes over playback time (`keyframes.ts`): turret, gun, view and sensor direction. */
  tracks?: FigureTracks;
  /** Points its turret, eyes or sensor keep looking at from a moment on (`AimLock`), in time order. */
  aims?: AimLock[];
  /** Place per step index; a step without one keeps the last before it. */
  keys: Record<number, PlanKey>;
  /** First step the figure is on the board in. */
  from: number;
  /** Last step it is on the board in; absent: to the end. */
  to?: number;
  /** The speed profile it moves by (`speeds.ts`): a weapon held, a vehicle type; absent picks by its kind. */
  profile?: string;
  /** Its own speed per mode, metres a second, over the game's. */
  speeds?: Partial<Record<Mode, number>>;
  /** The sides that may see it (`fog.ts`); [] the mission maker only; absent everyone. */
  vis?: string[];
}

export type ArrowStyle = 'move' | 'attack' | 'look' | 'throw';

/** How an arrow looks: thickness and head size (1 is the usual), dashed or solid, and how solid it is drawn (0..1). */
export interface ArrowLook {
  width: number;
  head: number;
  dash: boolean;
  opacity: number;
}

export const DEFAULT_LOOK: ArrowLook = { width: 1, head: 1, dash: false, opacity: 0.85 };

/** An arrow's look: its own over the board's over the usual. */
export function lookOf(plan: Plan, a: Pick<PlanArrow, 'look'>): ArrowLook {
  return { ...DEFAULT_LOOK, ...plan.arrowLook, ...a.look };
}

/** A look from a file or a peer: only its known fields, in range. */
export function readLook(x: unknown): Partial<ArrowLook> | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const o = x as Record<string, unknown>;
  const out: Partial<ArrowLook> = {};
  const n = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined);
  const w = n(o.width, 0.05, 10);
  const h = n(o.head, 0, 10);
  const op = n(o.opacity, 0.05, 1);
  if (w !== undefined) out.width = w;
  if (h !== undefined) out.head = h;
  if (op !== undefined) out.opacity = op;
  if (typeof o.dash === 'boolean') out.dash = o.dash;
  return Object.keys(out).length ? out : undefined;
}

export interface PlanArrow {
  id: string;
  step: number;
  team: string;
  style: ArrowStyle;
  points: Vec3[];
  /** The figure this arrow moves (a route), or throws from. */
  figure?: string;
  /** For a throw: the utility figure that lands at the end. */
  lands?: string;
  /** For a throw: the projectile and how it is thrown (`ballistics.ts`), which bound how far it reaches and its arc. */
  weapon?: string;
  /** A route's movement mode per segment (`speeds.ts`); `mode` for the segments without one. */
  modes?: Mode[];
  mode?: Mode;
  /** Seconds a route waits at each point. */
  pauses?: number[];
  /** When to be at each point, seconds from the step's start (null: as fast as its modes go); never faster than the figure's top speed. */
  at?: (number | null)[];
  layer?: string;
  /**
   * A ground route's way between each two of its points, on the level's
   * surface and round what is in the way (`groundPath.ts`), found by whoever
   * drew it so everyone drives the same; a leg whose ends no longer meet its
   * points (moved since) is found again, and meanwhile drawn straight on the ground.
   */
  legs?: Vec3[][];
  /** A straight line, not laid on the ground nor led round obstacles. */
  straight?: boolean;
  /** Its own look over the board's (`lookOf`). */
  look?: Partial<ArrowLook>;
  /** The group move it is part of (one id for all its routes) and the shape the group moved in (`formation.ts`). */
  group?: string;
  formation?: string;
  vis?: string[];
}

/** Where enemy contact is expected, and what says so: the briefing's words, a briefing picture, a marker, or the team. */
export interface ExpectedContact {
  source: 'briefing' | 'image' | 'marker' | 'team';
  /** The briefing's words it was read from. */
  quote?: string;
  /** Which briefing picture (its index in the mission's pictures). */
  image?: number;
  /** What is expected there, as the briefing says (an SA-6 site, armour). */
  threat?: string;
  /** The note that labels it on the board ("? SA-6"), taken away with it. */
  note?: string;
}

export interface PlanArea {
  id: string;
  step: number;
  team: string;
  centre: Vec3;
  radius: number;
  label: string;
  layer?: string;
  vis?: string[];
  /** An area where contact is expected (drawn as uncertain), not a known place. */
  expected?: ExpectedContact;
}

/** When a note shows: in its step, always (every step, and all through playback), or for a while of playback. */
export type NoteShow = 'step' | 'always' | 'timed';

export interface PlanNote {
  id: string;
  step: number;
  at: Vec3;
  text: string;
  layer?: string;
  /** sRGB 0..1; absent: white. */
  color?: [number, number, number];
  /** Text size, CSS pixels; absent: 13. */
  size?: number;
  /** Absent: 'step'. */
  show?: NoteShow;
  /** For 'timed': from `start` seconds of playback for `duration` seconds. */
  start?: number;
  duration?: number;
  vis?: string[];
}

/** A freehand stroke, a circle or a highlighter mark drawn on the level. */
export interface PlanDrawing {
  id: string;
  step: number;
  kind: 'stroke' | 'circle' | 'highlight';
  /** A stroke's or highlight's points; a circle's middle and a point on its edge. */
  points: Vec3[];
  color: [number, number, number];
  /** Line width, metres. */
  width: number;
  /** Shown in every step, not only its own. */
  always?: boolean;
  layer?: string;
  vis?: string[];
}

/** Keyframes of a figure, per channel: values at playback times (seconds from the plan's start), radians. */
export type TrackChannel = 'turret' | 'gun' | 'viewYaw' | 'viewPitch' | 'sensorYaw' | 'sensorPitch';
export const TRACK_CHANNELS: TrackChannel[] = ['turret', 'gun', 'viewYaw', 'viewPitch', 'sensorYaw', 'sensorPitch'];
export type FigureTracks = Partial<Record<TrackChannel, { t: number; v: number }[]>>;

export interface Plan {
  version: 3;
  title: string;
  /** Which game's palette and teams the plan was made with (`games.ts`). */
  game: string;
  /** The level it was drawn on, by name, for reference when it is opened again. */
  level: string;
  /** Which way round its world is (`data/frames.ts`); absent in one kept before it was said. */
  frame?: string;
  teams: PlanTeam[];
  steps: { name: string; /** Seconds the step takes when played. */ seconds: number }[];
  /** At least one; `BASE_LAYER` first. */
  layers: PlanLayer[];
  figures: PlanFigure[];
  arrows: PlanArrow[];
  areas: PlanArea[];
  notes: PlanNote[];
  drawings: PlanDrawing[];
  /** What units do while they move or stand (`tasks.ts`): attack, patrol, overwatch a sector, hold until a trigger; on layers like routes. */
  tasks: PlanTask[];
  /** Go-codes the plan's holds wait for: a name, and when it is given. */
  codes: GoCode[];
  /** Who saved it last and when (ISO time), for telling files apart. */
  savedBy?: string;
  savedAt?: string;
  /** Figure size multiplier on the board: 1 is true size. */
  figureScale: number;
  /** Plan (level) units in a metre; absent: the game's usual (Source units for CS2, metres elsewhere). */
  unitsPerMetre?: number;
  /** False: steps play for their set seconds; otherwise a step lasts until its slowest route arrives. */
  realTime?: boolean;
  /** The mission file the plan was made from, and which figures are which of its units (`missionLink.ts`). */
  mission?: PlanMission;
  /** How the board's arrows look, over the usual (`lookOf`). */
  arrowLook?: Partial<ArrowLook>;
  /** Fog of war (`fog.ts`): what each side may see of the mission. */
  fog?: PlanFog;
  /** The round played to this plan, and how its units match the plan's (`debrief.ts`). */
  debrief?: PlanDebrief;
  /** How hard ground routes keep out of expected contact areas: what a metre in one costs over the usual (0 or absent: not at all). */
  avoidContact?: number;
}

export function emptyPlan(game: string, teams: PlanTeam[], level = ''): Plan {
  return { version: 3, title: '', game, level, frame: FRAME_MARK, teams, steps: [{ name: '1', seconds: 4 }], layers: [baseLayer()], figures: [], arrows: [], areas: [], notes: [], drawings: [], tasks: [], codes: [], figureScale: 1 };
}

export function baseLayer(): PlanLayer {
  return { id: BASE_LAYER, name: 'Base', visible: true, locked: false };
}

/** The layer of anything on the board. */
export const layerOf = (e: { layer?: string }): string => e.layer ?? BASE_LAYER;

/** Each layer by id, per plan. */
const layerIndex = new WeakMap<Plan, Map<string, { layer: PlanLayer; order: number }>>();
function layers(plan: Plan): Map<string, { layer: PlanLayer; order: number }> {
  let m = layerIndex.get(plan);
  if (!m) {
    m = new Map((plan.layers ?? []).map((l, order) => [l.id, { layer: l, order }]));
    layerIndex.set(plan, m);
  }
  return m;
}

/** Whether a thing's layer is shown (a layer the plan does not have is: nothing gets lost). */
export function shown(plan: Plan, e: { layer?: string }): boolean {
  return layers(plan).get(layerOf(e))?.layer.visible ?? true;
}

/** The plan's figures by id, built once per plan. */
export function figuresById(plan: Plan): Map<string, PlanFigure> {
  let m = figureIndex.get(plan);
  if (!m) figureIndex.set(plan, (m = new Map(plan.figures.map((f) => [f.id, f]))));
  return m;
}
const figureIndex = new WeakMap<Plan, Map<string, PlanFigure>>();

/**
 * Whether an arrow is shown: its own layer is, and the figure it belongs to
 * (whose route, throw or attack it is) is on a shown layer too - hiding a
 * layer hides its units with everything they do.
 */
export function arrowShown(plan: Plan, a: Pick<PlanArrow, 'layer' | 'figure'>): boolean {
  if (!shown(plan, a)) return false;
  const f = a.figure ? figuresById(plan).get(a.figure) : undefined;
  return !f || shown(plan, f);
}

/** Whether a thing can be picked and changed: shown, and its layer not locked. */
export function editable(plan: Plan, e: { layer?: string }): boolean {
  const l = layers(plan).get(layerOf(e))?.layer;
  return !l || (l.visible && !l.locked);
}

/** A layer's place in the stack (later is on top); one the plan has not got is under all. */
export function layerOrder(plan: Plan, id: string): number {
  return layers(plan).get(id)?.order ?? -1;
}

let counter = 0;
/** This viewer's own part of its ids: two people planning at the same moment never make the same one. */
const own = Math.random().toString(36).slice(2, 7).padEnd(5, '0');
/** An id unique among everyone in a session: time, a counter, and this viewer's own part. */
export function newId(prefix: string): string {
  counter = (counter + 1) % 1e6;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${own}`;
}

/** Where a figure stands at the start of `step`: its key there, or the last before it. */
export function keyAt(f: PlanFigure, step: number): PlanKey | null {
  let best = -1;
  for (const k of Object.keys(f.keys)) {
    const s = Number(k);
    if (s <= step && s > best) best = s;
  }
  return best >= 0 ? f.keys[best] : null;
}

/** Whether a figure is on the board during `step`. */
export function onBoard(f: PlanFigure, step: number): boolean {
  return step >= f.from && (f.to === undefined || step <= f.to);
}

/** A polyline's length and the point and heading a share `u` (0..1) along it. */
export function along(points: Vec3[], u: number): { p: Vec3; yaw: number; length: number } {
  const segs: number[] = [];
  let total = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const d = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y, points[i + 1].z - points[i].z);
    segs.push(d);
    total += d;
  }
  if (points.length === 0) return { p: { x: 0, y: 0, z: 0 }, yaw: 0, length: 0 };
  if (total <= 0) return { p: { ...points[0] }, yaw: 0, length: 0 };
  let want = Math.max(0, Math.min(1, u)) * total;
  for (let i = 0; i < segs.length; i++) {
    if (want <= segs[i] || i === segs.length - 1) {
      const a = points[i];
      const b = points[i + 1];
      const t = segs[i] > 0 ? Math.min(1, want / segs[i]) : 0;
      return { p: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }, yaw: Math.atan2(b.x - a.x, -(b.z - a.z)), length: total };
    }
    want -= segs[i];
  }
  return { p: { ...points[points.length - 1] }, yaw: 0, length: total };
}

/** The route a figure walks in a step: its move arrow there on the topmost shown layer, if it has one. */
export function routeOf(plan: Plan, figure: string, step: number): PlanArrow | undefined {
  return routesIn(plan, step).get(figure);
}

/**
 * Where every figure on the board is at a moment of playback: `step` and a
 * share `u` of it. A figure with a route walks it; one moved to a new key in
 * the next step without a route slides there in a straight line; the rest
 * stand.
 */
export function posesAt(plan: Plan, step: number, u: number): Map<string, BoardPose> {
  // The board's figures and labels ask for the same moment in a frame: the last answer is kept.
  const hit = lastPoses.get(plan);
  if (hit && hit.step === step && hit.u === u) return hit.poses;
  const out = new Map<string, BoardPose>();
  const routes = routesIn(plan, step);
  const length = stepDuration(plan, step);
  // The moment, in seconds from the plan's start: what the keyframes are read at.
  const time = stepStart(plan, step) + u * length;
  for (const f of plan.figures) {
    const pose = figurePose(plan, f, step, u, routes, length, time);
    if (pose) out.set(f.id, pose);
  }
  // Tasks that move a figure while they run (a patrol, a sweep, an orbit, following another).
  if (plan.tasks?.length) applyTaskMoves(plan, out, time);
  lastPoses.set(plan, { step, u, poses: out });
  return out;
}

/** Where a figure is at a moment of playback by its routes and keys alone (no task moves it), or null off the board. */
export function basePoseAt(plan: Plan, f: PlanFigure, time: number, noAim = false): BoardPose | null {
  const at = playbackAt(plan, time);
  return figurePose(plan, f, at.step, at.u, routesIn(plan, at.step), stepDuration(plan, at.step), time, noAim);
}

function figurePose(plan: Plan, f: PlanFigure, step: number, u: number, routes: Map<string, PlanArrow>, length: number, time: number, noAim = false): BoardPose | null {
  if (!onBoard(f, step) || !shown(plan, f)) return null;
  // Thrown utility is not there until it lands (while it plays; at a step's start it shows where it will).
  if (u > 0 && notLandedYet(plan, f, step, u * length)) return null;
  const here = keyAt(f, step);
  if (!here) return null;
  let pose: BoardPose = here;
  const route = routes.get(f.id);
  const next = f.keys[step + 1];
  const upm = unitsPerMetre(plan);
  if (route && route.points.length >= 2 && u > 0) {
    const timing = plan.realTime === false ? undefined : planTimings(plan).get(route.id);
    // A ground route drives its legs on the surface, tilting with it.
    const legs = fittingLegs(route);
    const span = legs ? bodySpan(f.kind, upm) : 0;
    let onGround = false;
    // How far along the whole route it is: what its heading is rounded by (`motionPath.ts`).
    let path = turnPath(route.points, legs, route);
    let s = 0;
    if (timing && timing.total > 0) {
      const r = poseOnRoute(route.points, timing, u * length, legs, span);
      onGround = r.leg;
      s = path.starts[r.seg] + r.f * ((path.starts[r.seg + 1] ?? path.total) - path.starts[r.seg]);
      pose = { ...r.p, yaw: r.yaw, pitch: r.pitch ?? here.pitch, roll: r.pitch !== undefined ? undefined : here.roll };
      if (pose.roll === undefined) delete pose.roll;
      if (pose.pitch === undefined) delete pose.pitch;
    } else if (legs && legs.every(Boolean)) {
      const line = (legs as Vec3[][]).flatMap((l, i) => (i ? l.slice(1) : l));
      const r = poseAlong(line, u, span);
      onGround = true;
      s = u * path.total;
      pose = { ...r.p, yaw: r.yaw, ...(span > 0 ? { pitch: r.pitch } : {}) };
    } else {
      const a = along(route.points, u);
      path = turnPath(route.points, null, route.points);
      s = u * path.total;
      pose = { ...a.p, yaw: a.yaw };
    }
    // The heading rounded round the corners, turning from the way it faced before it set off: never a jump.
    const radius = Math.min(turnRadius(f.kind) * upm, path.total / 2 || 1);
    const yaw = turnYaw(path, s, radius) ?? pose.yaw;
    pose.yaw = s < 2 * radius ? blendAngle(here.yaw, yaw, ease(s / (2 * radius))) : yaw;
    // Aircraft climb and dive with the line and bank into the turn.
    if (flies(f.kind)) {
      pose.pitch = climbAt(path, s, radius);
      const roll = bankFor(f.kind, turnAmount(path, s, radius));
      if (Math.abs(roll) > 1e-4) pose.roll = roll;
      else delete pose.roll;
    }
    // A ground route not (yet) led over the ground: the figure kept on the surface under its line all the same.
    if (!onGround && !route.straight) {
      const m = moverOf(f.kind);
      const y = m && m.kind !== 'ship' ? groundAt(pose.x, pose.y + 3 * upm, pose.z, 60 * upm) : null;
      if (y !== null) pose = { ...pose, y };
    }
  } else if (next && u > 0) {
    // Moved to a new place in the next step without a route: it turns to go there, slides, and turns to how it is set there.
    const dx = next.x - here.x;
    const dz = next.z - here.z;
    const moving = Math.hypot(dx, dz) > 1e-3;
    const way = moving ? Math.atan2(dx, -dz) : next.yaw;
    const yaw = moving ? (u < 0.5 ? blendAngle(here.yaw, way, ease(u / 0.2)) : blendAngle(way, next.yaw, ease((u - 0.8) / 0.2))) : blendAngle(here.yaw, next.yaw, ease(u));
    pose = { x: here.x + dx * u, y: here.y + (next.y - here.y) * u, z: here.z + dz * u, yaw };
  } else if (u > 0) {
    // Standing and shooting: a person turns to face what it fires at.
    const fire = attacksIn(plan, step).get(f.id);
    if (fire && CATALOG[f.kind]?.domain === 'person') {
      const to = fire.points[fire.points.length - 1];
      if (Math.hypot(to.x - here.x, to.z - here.z) > 1e-3) pose = { ...here, yaw: blendAngle(here.yaw, Math.atan2(to.x - here.x, -(to.z - here.z)), ease((u * length) / 0.4)) };
    }
  }
  if (f.tracks) {
    const tr = f.tracks;
    const turret = channelAt(tr, 'turret', time);
    const gun = channelAt(tr, 'gun', time);
    const vy = channelAt(tr, 'viewYaw', time);
    const vp = channelAt(tr, 'viewPitch', time);
    const sy = channelAt(tr, 'sensorYaw', time);
    const sp = channelAt(tr, 'sensorPitch', time);
    pose = {
      ...pose,
      ...(turret !== undefined ? { turret } : {}),
      ...(gun !== undefined ? { gun } : {}),
      ...(vy !== undefined || vp !== undefined ? { view: { yaw: vy ?? 0, pitch: vp ?? 0 } } : {}),
      ...(sy !== undefined || sp !== undefined ? { sensor: { yaw: sy ?? 0, pitch: sp ?? 0 } } : {}),
    };
  }
  // Turret, eyes and sensor kept on a point, or on what the figure shoots at (`aimLock.ts`).
  if (!noAim) pose = withAims(plan, f, pose, step, time);
  return pose;
}

/** Each figure's attack arrow in a step (what it shoots at then), on shown layers; built once per plan. */
export function attacksIn(plan: Plan, step: number): Map<string, PlanArrow> {
  let byStep = attackIndex.get(plan);
  if (!byStep) attackIndex.set(plan, (byStep = new Map()));
  let m = byStep.get(step);
  if (!m) {
    m = new Map();
    for (const a of plan.arrows) if (a.step === step && a.figure && a.style === 'attack' && a.points.length >= 2 && arrowShown(plan, a)) m.set(a.figure, a);
    byStep.set(step, m);
  }
  return m;
}
const attackIndex = new WeakMap<Plan, Map<number, Map<string, PlanArrow>>>();

/** The throw each landed utility figure came from, by the figure; built once per plan. */
export function throwsLanding(plan: Plan): Map<string, PlanArrow> {
  let m = landIndex.get(plan);
  if (!m) {
    m = new Map();
    for (const a of plan.arrows) if (a.style === 'throw' && a.lands && a.points.length >= 2) m.set(a.lands, a);
    landIndex.set(plan, m);
  }
  return m;
}
const landIndex = new WeakMap<Plan, Map<string, PlanArrow>>();

/** Whether a thrown thing is still in the air `t` seconds into the step it was thrown in. */
function notLandedYet(plan: Plan, f: PlanFigure, step: number, t: number): boolean {
  const a = throwsLanding(plan).get(f.id);
  return !!a && a.step === step && f.from === step && t < throwFlight(plan, a).time;
}

const lastPoses = new WeakMap<Plan, { step: number; u: number; poses: Map<string, BoardPose> }>();
const routeIndex = new WeakMap<Plan, Map<number, Map<string, PlanArrow>>>();

/**
 * Every figure's route in a step, by figure: built once per plan, so a
 * crowded plan is not searched per figure. Only shown layers' routes; where
 * two shown layers route the same figure, the upper layer's.
 */
export function routesIn(plan: Plan, step: number): Map<string, PlanArrow> {
  let byStep = routeIndex.get(plan);
  if (!byStep) routeIndex.set(plan, (byStep = new Map()));
  let m = byStep.get(step);
  if (!m) {
    m = new Map();
    for (const a of plan.arrows) {
      if (a.step !== step || !a.figure || a.style !== 'move' || !arrowShown(plan, a)) continue;
      const had = m.get(a.figure);
      if (!had || layerOrder(plan, layerOf(a)) > layerOrder(plan, layerOf(had))) m.set(a.figure, a);
    }
    byStep.set(step, m);
  }
  return m;
}

/** Figures routed on more than one shown layer in a step: which route plays is the upper layer's. */
export function routeConflicts(plan: Plan, step: number): string[] {
  const seen = new Map<string, number>();
  for (const a of plan.arrows) if (a.step === step && a.figure && a.style === 'move' && shown(plan, a)) seen.set(a.figure, (seen.get(a.figure) ?? 0) + 1);
  return [...seen].filter(([, n]) => n > 1).map(([f]) => f);
}

/** Total playback seconds, and the step and share at a playback time. */
export function playbackAt(plan: Plan, seconds: number): { step: number; u: number; total: number } {
  const lengths = plan.steps.map((_, i) => stepDuration(plan, i));
  const total = lengths.reduce((s, x) => s + x, 0);
  let t = Math.max(0, Math.min(total, seconds));
  for (let i = 0; i < plan.steps.length; i++) {
    const d = lengths[i];
    if (t <= d || i === plan.steps.length - 1) return { step: i, u: Math.min(1, t / d), total };
    t -= d;
  }
  return { step: 0, u: 0, total };
}

/** A parabola from `a` to `b` peaking `apex` above the higher end: a thrown grenade's path. */
export function throwArc(a: Vec3, b: Vec3, apex: number, segments = 24): Vec3[] {
  const top = Math.max(a.y, b.y) + apex;
  const out: Vec3[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    // A quadratic through a, the apex at the middle, and b.
    const base = a.y + (b.y - a.y) * t;
    const lift = 4 * t * (1 - t) * (top - (a.y + b.y) / 2);
    out.push({ x: a.x + (b.x - a.x) * t, y: base + lift, z: a.z + (b.z - a.z) * t });
  }
  return out;
}

/** Aim locks from a file or a peer: known kinds, finite times, in time order; undefined for none. */
export function readAims(x: unknown): AimLock[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const fin = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const out: AimLock[] = [];
  for (const a of x as Record<string, unknown>[]) {
    if (!a || typeof a !== 'object' || !fin(a.t) || !['turret', 'view', 'sensor'].includes(String(a.what))) continue;
    const at = a.at as Partial<Vec3> | null | undefined;
    const ok = at && fin(at.x) && fin(at.y) && fin(at.z);
    out.push({ what: a.what as AimLock['what'], t: Math.max(0, a.t as number), at: ok ? { x: at!.x!, y: at!.y!, z: at!.z! } : null });
  }
  out.sort((a, b) => a.t - b.t);
  return out.length ? out : undefined;
}

/** The newest plan file version this viewer writes; it reads it and every older one. */
export const PLAN_VERSION = 3;

/**
 * A plan read from JSON, checked: anything not a plan of a known version is
 * refused with the reason; a plan from a newer version is refused rather than
 * half read. A version 1 plan (before layers, drawings and keyframes) comes
 * in with everything on the base layer; a version 2 plan (before tasks and
 * go-codes) with none of either.
 */
export function readPlan(text: string): Plan {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error('not JSON');
  }
  const p = v as Partial<Omit<Plan, 'version'>> & { version?: unknown };
  if (!p || typeof p !== 'object') throw new Error('not a plan');
  if (p.version !== 1 && p.version !== 2 && p.version !== 3) throw new Error(`plan version ${String(p.version)} is not one this viewer reads`);
  const arr = (x: unknown) => (Array.isArray(x) ? x : []);
  const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
  const vec = (x: unknown): Vec3 => {
    const o = (x ?? {}) as Partial<Vec3>;
    return { x: num(o.x, 0), y: num(o.y, 0), z: num(o.z, 0) };
  };
  const rgb = (c: unknown, d: [number, number, number] = [0.6, 0.6, 0.6]): [number, number, number] =>
    Array.isArray(c) && c.length === 3 ? (c.map((x) => Math.max(0, Math.min(1, num(x, 0.5)))) as [number, number, number]) : d;
  const str = (x: unknown) => (typeof x === 'string' && x ? x : undefined);
  const teamList = arr(p.teams).map((t: PlanTeam) => ({ id: String(t.id), name: String(t.name ?? t.id), color: rgb(t.color), ...(str(t.parent) ? { parent: str(t.parent) } : {}) }));
  // A squad's team must be a team of the plan that is no squad itself.
  const tops = new Set(teamList.filter((t) => !t.parent).map((t) => t.id));
  const teams: PlanTeam[] = teamList.map((t) => (t.parent && !tops.has(t.parent) ? { id: t.id, name: t.name, color: t.color } : t));
  if (!teams.length) throw new Error('a plan needs at least one team');
  const steps = arr(p.steps).map((s: { name?: unknown; seconds?: unknown }, i) => ({ name: String(s.name ?? i + 1), seconds: num(s.seconds, 4) }));
  const layerList = arr(p.layers).map((l: PlanLayer) => ({ id: String(l.id), name: String(l.name ?? l.id), visible: l.visible !== false, locked: l.locked === true }));
  if (!layerList.some((l) => l.id === BASE_LAYER)) layerList.unshift(baseLayer());
  const ids = new Set(layerList.map((l) => l.id));
  // A thing on a layer the file does not list goes on the base layer.
  const layer = (x: { layer?: unknown }) => {
    const l = str(x.layer);
    return l && l !== BASE_LAYER && ids.has(l) ? { layer: l } : {};
  };
  const tracks = (x: unknown): FigureTracks | undefined => {
    if (!x || typeof x !== 'object') return undefined;
    const out: FigureTracks = {};
    for (const c of TRACK_CHANNELS) {
      const keys = arr((x as Record<string, unknown>)[c])
        .map((k: { t?: unknown; v?: unknown }) => ({ t: num(k.t, NaN), v: num(k.v, NaN) }))
        .filter((k) => Number.isFinite(k.t) && Number.isFinite(k.v))
        .sort((a, b) => a.t - b.t);
      if (keys.length) out[c] = keys;
    }
    return Object.keys(out).length ? out : undefined;
  };
  const out: Plan = {
    version: 3,
    title: String(p.title ?? ''),
    game: String(p.game ?? 'generic'),
    level: String(p.level ?? ''),
    teams,
    steps: steps.length ? steps : [{ name: '1', seconds: 4 }],
    layers: layerList,
    figures: arr(p.figures).map((f: PlanFigure) => {
      const tr = tracks(f.tracks);
      return {
        id: String(f.id),
        kind: String(f.kind),
        team: String(f.team),
        label: String(f.label ?? ''),
        from: num(f.from, 0),
        ...(f.to !== undefined ? { to: num(f.to, 0) } : {}),
        keys: Object.fromEntries(
          Object.entries(f.keys ?? {}).map(([k, key]) => {
            const pk = key as PlanKey;
            return [Number(k), { ...vec(key), yaw: num(pk.yaw, 0), ...(pk.pitch ? { pitch: num(pk.pitch, 0) } : {}), ...(pk.roll ? { roll: num(pk.roll, 0) } : {}) }];
          }),
        ),
        ...(typeof f.profile === 'string' ? { profile: f.profile } : {}),
        ...(f.speeds && typeof f.speeds === 'object' ? { speeds: Object.fromEntries(Object.entries(f.speeds).filter(([, v]) => typeof v === 'number' && v > 0)) } : {}),
        ...layer(f),
        ...(tr ? { tracks: tr } : {}),
        ...(readAims(f.aims) ? { aims: readAims(f.aims) } : {}),
      };
    }),
    arrows: arr(p.arrows).map((a: PlanArrow) => ({
      id: String(a.id),
      step: num(a.step, 0),
      team: String(a.team),
      style: (['move', 'attack', 'look', 'throw'] as const).includes(a.style) ? a.style : 'move',
      points: arr(a.points).map(vec),
      ...(a.figure ? { figure: String(a.figure) } : {}),
      ...(a.lands ? { lands: String(a.lands) } : {}),
      ...(Array.isArray(a.modes) ? { modes: a.modes.map(String) as Mode[] } : {}),
      ...(typeof a.mode === 'string' ? { mode: a.mode } : {}),
      ...(Array.isArray(a.pauses) ? { pauses: a.pauses.map((x) => Math.max(0, num(x, 0))) } : {}),
      ...(Array.isArray(a.at) ? { at: a.at.map((x) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null)) } : {}),
      ...(a.weapon ? { weapon: String(a.weapon) } : {}),
      ...(Array.isArray(a.legs) ? { legs: arr(a.legs).map((l) => arr(l).map(vec)) } : {}),
      ...(a.straight === true ? { straight: true } : {}),
      ...(readLook(a.look) ? { look: readLook(a.look) } : {}),
      ...(str(a.group) ? { group: str(a.group) } : {}),
      ...(str(a.formation) ? { formation: str(a.formation) } : {}),
      ...layer(a),
    })),
    areas: arr(p.areas).map((a: PlanArea) => ({ id: String(a.id), step: num(a.step, 0), team: String(a.team), centre: vec(a.centre), radius: num(a.radius, 5), label: String(a.label ?? ''), ...layer(a) })),
    notes: arr(p.notes).map((n: PlanNote) => ({
      id: String(n.id),
      step: num(n.step, 0),
      at: vec(n.at),
      text: String(n.text ?? ''),
      ...(n.color ? { color: rgb(n.color, [1, 1, 1]) } : {}),
      ...(typeof n.size === 'number' && n.size > 0 ? { size: Math.min(96, n.size) } : {}),
      ...(n.show === 'always' || n.show === 'timed' ? { show: n.show } : {}),
      ...(n.show === 'timed' ? { start: Math.max(0, num(n.start, 0)), duration: Math.max(0.1, num(n.duration, 5)) } : {}),
      ...layer(n),
    })),
    drawings: arr(p.drawings)
      .map((d: PlanDrawing) => ({
        id: String(d.id),
        step: num(d.step, 0),
        kind: (['stroke', 'circle', 'highlight'] as const).includes(d.kind) ? d.kind : 'stroke',
        points: arr(d.points).map(vec),
        color: rgb(d.color, [1, 0.85, 0.3]),
        width: Math.max(0.01, num(d.width, 0.5)),
        ...(d.always ? { always: true } : {}),
        ...layer(d),
      }))
      .filter((d) => d.points.length >= (d.kind === 'circle' ? 2 : 1)),
    tasks: readTasks(arr(p.tasks), layer),
    codes: readCodes(arr(p.codes)),
    figureScale: num(p.figureScale, 1),
    ...(typeof p.unitsPerMetre === 'number' && p.unitsPerMetre > 0 ? { unitsPerMetre: p.unitsPerMetre } : {}),
    ...(p.realTime === false ? { realTime: false } : {}),
    ...(readPlanMission(p.mission) ? { mission: readPlanMission(p.mission) } : {}),
    ...(readLook(p.arrowLook) ? { arrowLook: readLook(p.arrowLook) } : {}),
    ...(str(p.savedBy) ? { savedBy: str(p.savedBy) } : {}),
    ...(str(p.savedAt) ? { savedAt: str(p.savedAt) } : {}),
    ...(readFog(p.fog) ? { fog: readFog(p.fog) } : {}),
    ...(typeof p.avoidContact === 'number' && p.avoidContact > 0 ? { avoidContact: Math.min(20, p.avoidContact) } : {}),
    ...(readDebrief(p.debrief) ? { debrief: readDebrief(p.debrief) } : {}),
  };
  // Who may see what (`fog.ts`), and the expected contact areas, as the file has them.
  const raw = p as unknown as Record<string, unknown>;
  for (const coll of ['figures', 'arrows', 'areas', 'notes', 'drawings', 'tasks'] as const) {
    const byId = new Map(arr(raw[coll]).map((e: { id?: unknown }) => [String(e?.id), e as Record<string, unknown>]));
    for (const e of out[coll] as { id: string; vis?: string[] }[]) {
      const v = readVis(byId.get(e.id)?.vis);
      if (v) e.vis = v;
    }
  }
  const rawAreas = new Map(arr(raw.areas).map((e: { id?: unknown }) => [String(e?.id), e as Record<string, unknown>]));
  for (const a of out.areas) {
    const x = rawAreas.get(a.id)?.expected as Record<string, unknown> | undefined;
    if (x && typeof x === 'object' && ['briefing', 'image', 'marker', 'team'].includes(String(x.source))) {
      a.expected = {
        source: x.source as ExpectedContact['source'],
        ...(typeof x.quote === 'string' && x.quote ? { quote: x.quote.slice(0, 500) } : {}),
        ...(typeof x.image === 'number' && Number.isInteger(x.image) && x.image >= 0 ? { image: x.image } : {}),
        ...(typeof x.threat === 'string' && x.threat ? { threat: x.threat.slice(0, 80) } : {}),
        ...(typeof x.note === 'string' && x.note ? { note: x.note } : {}),
      };
    }
  }
  // Drawn on a level that was in mirror image then: put where it was meant.
  return p.frame !== FRAME_MARK && planGame(out) ? turnedPlan(out) : { ...out, frame: FRAME_MARK };
}
