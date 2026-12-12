/**
 * Shooting on the board while the plan plays: a figure with an attack arrow
 * in a step fires at where the arrow ends all through that step - a flash at
 * the muzzle, a tracer flying to the target, and an impact there (smoke too,
 * for a big gun) - and thrown utility flies its arc before it lands. Rifles
 * fire short bursts, cannons longer ones, a tank's main gun a round every
 * few seconds once its turret is on the target.
 *
 * Every shot's time and where it hits come from the plan and the moment
 * alone (the scatter from the arrow's id and the shot's number), so every
 * member of a shared board sees the same shots at the same time.
 */

import { VertexBuffer, type Rgb } from '../race/geometry';
import { CATALOG } from '../figures/catalog';
import { parseThrow, solveThrow } from './ballistics';
import { gamePreset } from './games';
import { attacksIn, throwArc, type BoardPose, type Plan, type PlanArrow, type Vec3 } from './plan';
import { stepStart, unitsPerMetre } from './timing';
import { eyeHeight } from './aimLock';

/** How a figure fires: seconds between rounds, rounds a burst, seconds between bursts, muzzle speed (m/s), and the sizes of its flash, impact and smoke (m). */
export interface Weapon {
  rof: number;
  burst: number;
  gap: number;
  speed: number;
  flash: number;
  impact: number;
  smoke: number;
  /** Seconds from the step's start to the first round (bringing the weapon to bear). */
  delay: number;
  /** A tracer's length, metres; how far rounds scatter round the aim point, metres. */
  tracer: number;
  spread: number;
}

export const SMALL_ARMS: Weapon = { rof: 0.1, burst: 3, gap: 0.6, speed: 850, flash: 0.35, impact: 0.5, smoke: 0, delay: 0.3, tracer: 4, spread: 0.6 };
export const CANNON: Weapon = { rof: 0.16, burst: 5, gap: 1.1, speed: 1050, flash: 0.9, impact: 1.6, smoke: 1.2, delay: 0.5, tracer: 9, spread: 1.5 };
export const MAIN_GUN: Weapon = { rof: 0, burst: 1, gap: 5, speed: 1600, flash: 2.2, impact: 4, smoke: 4, delay: 1.2, tracer: 14, spread: 1.2 };

const LIGHT_VEHICLE = /jeep|truck|mrap|apc|car|quad|buggy|bike/;

/** What a figure of a kind fires: people rifles, light vehicles and aircraft cannon, tanks, guns and ships big rounds. */
export function weaponFor(kind: string): Weapon {
  const e = CATALOG[kind];
  if (!e || e.domain === 'person') return SMALL_ARMS;
  if (e.domain === 'air' || e.domain === 'heli') return CANNON;
  if (e.domain === 'ground' && LIGHT_VEHICLE.test(`${e.cls} ${kind}`)) return CANNON;
  return MAIN_GUN;
}

/** Seconds from the step's start each round leaves the muzzle. */
export function shotTime(w: Weapon, j: number): number {
  const cycle = w.burst * w.rof + w.gap;
  return w.delay + Math.floor(j / w.burst) * cycle + (j % w.burst) * w.rof;
}

export type FireKind = 'flash' | 'tracer' | 'impact' | 'smoke' | 'shell';

/** One thing drawn at a moment: where, how big (plan units), and how far through its life (0..1); a tracer from `at` to `to`. */
export interface FireEffect {
  kind: FireKind;
  at: Vec3;
  to?: Vec3;
  size: number;
  k: number;
}

/** A number 0..1 from a text and a count: the same on every machine. */
function scatter(id: string, j: number, salt: number): number {
  let h = 2166136261 ^ (j * 16777619) ^ salt;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const FLASH_S = 0.08;
const IMPACT_S = 0.35;
const SMOKE_S = 2.5;

/** The shots in flight, flashes, impacts and smoke of every figure firing at this moment of a step. */
export function fireEffects(plan: Plan, step: number, time: number, poses: Map<string, BoardPose>): FireEffect[] {
  const out: FireEffect[] = [];
  const attacks = attacksIn(plan, step);
  if (!attacks.size) return out;
  const tau = time - stepStart(plan, step);
  if (tau <= 0) return out;
  const upm = unitsPerMetre(plan);
  for (const [fid, a] of attacks) {
    const pose = poses.get(fid);
    const f = plan.figures.find((x) => x.id === fid);
    if (!pose || !f) continue;
    const w = weaponFor(f.kind);
    const target = a.points[a.points.length - 1];
    const muzzle = { x: pose.x, y: pose.y + eyeHeight(f.kind) * upm, z: pose.z };
    const dx = target.x - muzzle.x;
    const dy = target.y + 0.5 * upm - muzzle.y;
    const dz = target.z - muzzle.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 1e-6) continue;
    const dir = { x: dx / d, y: dy / d, z: dz / d };
    const flight = Math.max(0.05, d / upm / w.speed);
    const life = flight + (w.smoke > 0 ? SMOKE_S : IMPACT_S);
    const cycle = w.burst * w.rof + w.gap;
    // Only the rounds whose flash, flight, impact or smoke is still to be seen.
    const firstBurst = Math.max(0, Math.floor((tau - w.delay - life) / cycle));
    for (let j = firstBurst * w.burst; ; j++) {
      const t0 = shotTime(w, j);
      if (t0 > tau) break;
      const age = tau - t0;
      if (age > life) continue;
      const r = w.spread * upm * Math.sqrt(scatter(a.id, j, 1));
      const ang = scatter(a.id, j, 2) * Math.PI * 2;
      const hit = { x: target.x + Math.cos(ang) * r, y: target.y + 0.3 * upm * scatter(a.id, j, 3), z: target.z + Math.sin(ang) * r };
      const from = { x: muzzle.x + dir.x * 0.6 * upm, y: muzzle.y + dir.y * 0.6 * upm, z: muzzle.z + dir.z * 0.6 * upm };
      if (age < FLASH_S) out.push({ kind: 'flash', at: from, size: w.flash * upm, k: age / FLASH_S });
      if (age < flight) {
        const u = age / flight;
        const head = lerp(from, hit, u);
        const back = Math.min(1, (w.tracer * upm) / Math.max(1e-6, d));
        out.push({ kind: w === MAIN_GUN ? 'shell' : 'tracer', at: lerp(from, hit, Math.max(0, u - back)), to: head, size: w.flash * 0.25 * upm, k: u });
        continue;
      }
      const after = age - flight;
      if (after < IMPACT_S) out.push({ kind: 'impact', at: hit, size: w.impact * upm, k: after / IMPACT_S });
      if (w.smoke > 0 && after < SMOKE_S) out.push({ kind: 'smoke', at: hit, size: w.smoke * upm, k: after / SMOKE_S });
    }
  }
  return out;
}

const lerp = (a: Vec3, b: Vec3, u: number): Vec3 => ({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u });

const flights = new WeakMap<PlanArrow, { time: number; points: Vec3[] }>();

/** A throw's flight: its path (plan units) and seconds in the air, by its game's physics where it names its projectile. */
export function throwFlight(plan: Plan, a: PlanArrow): { time: number; points: Vec3[] } {
  const hit = flights.get(a);
  if (hit) return hit;
  const upm = unitsPerMetre(plan);
  const from = a.points[0];
  const to = a.points[a.points.length - 1];
  const spec = parseThrow(a.weapon);
  let out: { time: number; points: Vec3[] };
  if (spec) {
    const k = 1 / upm;
    const f = solveThrow(spec, { x: from.x * k, y: from.y * k, z: from.z * k }, { x: to.x * k, y: to.y * k, z: to.z * k });
    out = { time: Math.max(0.2, f.time), points: f.points.map((q) => ({ x: q.x * upm, y: q.y * upm, z: q.z * upm })) };
  } else {
    // No physics named: about a second in the air, over the game's usual arc.
    out = { time: 1, points: throwArc(from, to, gamePreset(plan.game).throwApex) };
  }
  flights.set(a, out);
  return out;
}

/** Thrown utility in the air at this moment of a step, and the burst where a grenade that bursts lands. */
export function throwEffects(plan: Plan, step: number, time: number): FireEffect[] {
  const out: FireEffect[] = [];
  const tau = time - stepStart(plan, step);
  if (tau <= 0) return out;
  const upm = unitsPerMetre(plan);
  for (const a of plan.arrows) {
    if (a.step !== step || a.style !== 'throw' || a.points.length < 2) continue;
    const fl = throwFlight(plan, a);
    if (tau < fl.time) {
      out.push({ kind: 'shell', at: pointAt(fl.points, tau / fl.time), size: 0.15 * upm, k: tau / fl.time });
      continue;
    }
    const kind = a.lands ? plan.figures.find((f) => f.id === a.lands)?.kind : undefined;
    const after = tau - fl.time;
    if (kind && /(^|-)he$|flash|frag|grenade/.test(kind) && after < IMPACT_S * 1.5) out.push({ kind: 'impact', at: fl.points[fl.points.length - 1], size: (kind.includes('flash') ? 2.5 : 4) * upm, k: after / (IMPACT_S * 1.5) });
  }
  return out;
}

function pointAt(pts: Vec3[], u: number): Vec3 {
  if (pts.length < 2) return pts[0] ?? { x: 0, y: 0, z: 0 };
  const x = Math.max(0, Math.min(1, u)) * (pts.length - 1);
  const i = Math.min(pts.length - 2, Math.floor(x));
  return lerp(pts[i], pts[i + 1], x - i);
}

/** Whether a plan has anything that moves on its own while it plays (shots, throws): the board is then drawn every frame of playback. */
export function hasFire(plan: Plan): boolean {
  let v = fireKnown.get(plan);
  if (v === undefined) fireKnown.set(plan, (v = plan.arrows.some((a) => (a.style === 'attack' && !!a.figure) || a.style === 'throw')));
  return v;
}
const fireKnown = new WeakMap<Plan, boolean>();

const FLASH: Rgb = [1, 0.88, 0.45];
const TRACER: Rgb = [1, 0.72, 0.28];
const IMPACT: Rgb = [1, 0.55, 0.18];
const SMOKE: Rgb = [0.5, 0.5, 0.5];

/** A star of three crossed squares round a point: seen from any side. */
function star(tris: VertexBuffer, p: Vec3, s: number, col: Rgb, alpha: number): void {
  const { x, y, z } = p;
  tris.quad([x - s, y, z], [x, y + s, z], [x + s, y, z], [x, y - s, z], col, alpha);
  tris.quad([x, y, z - s], [x, y + s, z], [x, y, z + s], [x, y - s, z], col, alpha);
  tris.quad([x - s, y, z], [x, y, z - s], [x + s, y, z], [x, y, z + s], col, alpha);
}

/** The effects as triangles and lines (`scene.ts` adds them to the board). */
export function drawFire(tris: VertexBuffer, lines: VertexBuffer, effects: FireEffect[]): void {
  for (const e of effects) {
    switch (e.kind) {
      case 'flash':
        star(tris, e.at, e.size * (0.6 + 0.4 * (1 - e.k)), FLASH, 0.95);
        break;
      case 'tracer':
        lines.line([e.at.x, e.at.y, e.at.z], [e.to!.x, e.to!.y, e.to!.z], TRACER, 1);
        break;
      case 'shell':
        if (e.to) lines.line([e.at.x, e.at.y, e.at.z], [e.to.x, e.to.y, e.to.z], TRACER, 1);
        star(tris, e.to ?? e.at, e.size, TRACER, 1);
        break;
      case 'impact':
        star(tris, e.at, e.size * (0.4 + 0.6 * e.k), IMPACT, 0.9 * (1 - e.k));
        break;
      case 'smoke':
        star(tris, { ...e.at, y: e.at.y + e.size * 0.6 * e.k }, e.size * (0.5 + e.k), SMOKE, 0.35 * (1 - e.k));
        break;
    }
  }
}
