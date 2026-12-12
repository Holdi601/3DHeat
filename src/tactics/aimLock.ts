/**
 * Where a figure's turret (and gun), eyes and sensor point while the plan
 * plays, beyond their keyframes (`keyframes.ts`, an angle from the hull):
 *
 * - kept on a point of the level from a moment on (`AimLock`): as the figure
 *   drives and turns, the turret keeps turning to stay on it;
 * - back to their angle from the hull from a moment on (an `AimLock` with no
 *   point);
 * - on what the figure shoots at (its attack arrow, `fire.ts`) through the
 *   step it shoots in, when no lock of its own says otherwise.
 *
 * A change of aim is never a jump: the turret turns there at its speed (the
 * eyes faster, the sensor between). All from the plan and the moment alone,
 * so every member of a shared board sees the same.
 */

import { aimAt, channelAt, wrapAngle } from './keyframes';
import { attacksIn, basePoseAt, type AimLock, type BoardPose, type Plan, type PlanFigure, type Vec3 } from './plan';
import { stepStart, unitsPerMetre } from './timing';
import { ease } from './motionPath';
import { CATALOG } from '../figures/catalog';

/** How fast each turns, radians a second: a tank's turret about 40 degrees a second, eyes and sensors faster. */
export const AIM_RATE: Record<AimLock['what'], number> = { turret: 0.7, view: 4, sensor: 1.5 };

const CHANNELS: Record<AimLock['what'], ['turret' | 'viewYaw' | 'sensorYaw', 'gun' | 'viewPitch' | 'sensorPitch']> = {
  turret: ['turret', 'gun'],
  view: ['viewYaw', 'viewPitch'],
  sensor: ['sensorYaw', 'sensorPitch'],
};

type Dir = { yaw: number; pitch: number };

/** Height of a figure's turret or eyes over where it stands, metres. */
export function eyeHeight(kind: string): number {
  const d = CATALOG[kind]?.domain;
  return d === 'person' ? 1.5 : d === 'ground' ? 2.2 : d === 'sea' ? 8 : 0.5;
}

/** Its turret's, eyes' or sensor's angle from the hull by the keyframes alone. */
function hullAt(f: PlanFigure, what: AimLock['what'], time: number): Dir {
  const [y, p] = CHANNELS[what];
  return { yaw: channelAt(f.tracks, y, time) ?? 0, pitch: channelAt(f.tracks, p, time) ?? 0 };
}

/** What a pose has for a turret, eyes or sensor. */
function poseDir(pose: BoardPose, what: AimLock['what']): Dir | undefined {
  if (what === 'turret') return pose.turret !== undefined || pose.gun !== undefined ? { yaw: pose.turret ?? 0, pitch: pose.gun ?? 0 } : undefined;
  return what === 'view' ? pose.view : pose.sensor;
}

function withDir(pose: BoardPose, what: AimLock['what'], d: Dir): BoardPose {
  if (what === 'turret') return { ...pose, turret: d.yaw, gun: d.pitch };
  return what === 'view' ? { ...pose, view: d } : { ...pose, sensor: d };
}

/** The angles from a pose's hull to a point, from its turret or eyes. */
function towards(plan: Plan, f: PlanFigure, pose: BoardPose, to: Vec3): Dir {
  const eye = { x: pose.x, y: pose.y + eyeHeight(f.kind) * unitsPerMetre(plan), z: pose.z };
  return aimAt(eye, pose.yaw, to);
}

/** The lock in force for one of a figure's aims at a time: its own, else (the turret) on what it shoots at in this step. */
function lockAt(plan: Plan, f: PlanFigure, what: AimLock['what'], step: number, time: number): { from: number; at: Vec3 | null; before: Vec3 | null } | null {
  const own = (f.aims ?? []).filter((a) => a.what === what);
  let i = -1;
  for (let k = 0; k < own.length; k++) if (own[k].t <= time + 1e-9) i = k;
  const cur = i >= 0 ? own[i] : null;
  if (cur?.at) return { from: cur.t, at: cur.at, before: i > 0 ? own[i - 1].at : null };
  if (what === 'turret') {
    const fire = attacksIn(plan, step).get(f.id);
    const start = stepStart(plan, step);
    if (fire && (!cur || cur.t <= start)) return { from: start, at: fire.points[fire.points.length - 1], before: null };
  }
  if (cur) return { from: cur.t, at: null, before: i > 0 ? own[i - 1].at : null };
  return null;
}

/** A pose with its turret, eyes and sensor where their locks have them at this moment. */
export function withAims(plan: Plan, f: PlanFigure, pose: BoardPose, step: number, time: number): BoardPose {
  if (!f.aims?.length && !attacksIn(plan, step).has(f.id)) return pose;
  let out = pose;
  for (const what of ['turret', 'view', 'sensor'] as const) {
    const lock = lockAt(plan, f, what, step, time);
    if (!lock) continue;
    const target = lock.at ? towards(plan, f, pose, lock.at) : (poseDir(pose, what) ?? hullAt(f, what, time));
    const since = time - lock.from;
    const rate = AIM_RATE[what];
    // Long enough since the change that any turn is over: no need to know where it turned from.
    if (since >= Math.PI / rate + 0.3) {
      out = withDir(out, what, target);
      continue;
    }
    // Where it pointed when the lock began, and so how long the turn takes.
    const then = basePoseAt(plan, f, lock.from, true);
    const prev = then ? (lock.before ? towards(plan, f, then, lock.before) : hullAt(f, what, lock.from)) : target;
    const first = then ? (lock.at ? towards(plan, f, then, lock.at) : hullAt(f, what, lock.from)) : target;
    const dur = Math.max(0.25, Math.abs(wrapAngle(first.yaw - prev.yaw)) / rate);
    const k = ease(since / dur);
    out = withDir(out, what, { yaw: wrapAngle(prev.yaw + wrapAngle(target.yaw - prev.yaw) * k), pitch: prev.pitch + (target.pitch - prev.pitch) * k });
  }
  return out;
}

/** A figure's aim changes with one set at its time (one of the same kind there replaced), in time order. */
export function withAim(aims: AimLock[] | undefined, a: AimLock): AimLock[] {
  const out = (aims ?? []).filter((x) => !(x.what === a.what && Math.abs(x.t - a.t) <= 0.05));
  out.push({ what: a.what, t: Math.max(0, a.t), at: a.at ? { x: a.at.x, y: a.at.y, z: a.at.z } : null });
  return out.sort((x, y) => x.t - y.t);
}
