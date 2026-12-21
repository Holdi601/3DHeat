/**
 * Everyone's camera and pointer in the session, kept out of React: the
 * client writes it as frames arrive (ten a second at most), the overlay
 * reads it in its own animation frame, and nothing re-renders for it.
 */

import type { Engine } from '../render/engine';
import { useStore } from '../state/store';
import type { Pose } from './store';

type V3 = { x: number; y: number; z: number };

export interface PeerPresence {
  pose: Pose;
  /** What their pointer points at in the world. */
  cursor: V3 | null;
  /** When it last moved, `performance.now()` (a pointer left still fades out). */
  cursorMoved: number;
  tab: string;
  mode: string;
  /** When it arrived, `performance.now()`. */
  at: number;
  /** When the sender took it, by the server's clock (ms); 0 from an older sender. */
  sentAt?: number;
}

/** Presence by member id. */
export const presence = new Map<number, PeerPresence>();

/** Counts the changes to `presence`: the overlay redraws only when it or the camera moved. */
export const presenceClock = { v: 0 };

/** How far ahead a peer's camera is carried on along its last motion, ms (a frame or two late at most). */
const PREDICT_MS = 100;
/** How fast what is shown closes on where the peer's camera should be, ms (time constant). */
const SHOW_TAU_MS = 80;

/** A sender says where its camera is ten times a second at most: frames that arrive closer were held up on the way. */
const SEND_MS = 90;

interface Shown {
  /** The last frame received (its position) and the one before, with when they arrived. */
  last: V3;
  lastAt: number;
  prev: V3 | null;
  prevAt: number;
  /** What is shown now. */
  pos: V3;
  fwd: V3;
  t: number;
}
const shown = new Map<number, Shown>();

/** The server's clock as this viewer reads it (the client sets it): timed frames are placed on it. */
let serverNow: () => number = () => Date.now();
export function setPresenceClock(fn: () => number): void {
  serverNow = fn;
}

/** Timed frames kept a peer, for showing their camera a little in the past, between two of them. */
const TIMED_KEEP = 24;
/**
 * Shown this far in the past, ms: nearly now. Frames say when they were taken, so the motion between and past
 * them is known at the pace it had (not the pace the way delivered it): carried on past the newest along it,
 * what is shown stays where the peer is now - two members following the same unit stay together on screen.
 */
const TIMED_LAG_MS = 40;
/** Never shown further in the past than this, ms. */
const TIMED_MAX_MS = 700;
/** Carried on past the newest frame along its motion for at most this long, ms (a frame held up or sent again on the way). */
const TIMED_AHEAD_MS = 450;
/** What is shown follows the timed frames critically damped (no overshoot), this smooth, seconds. */
const DAMP_S = 0.1;

interface Timed {
  frames: { t: number; pos: V3; fwd: V3 }[];
  lastSent: number;
}
const timed = new Map<number, Timed>();

const lerp3 = (a: V3, b: V3, u: number): V3 => ({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u });
const dist3 = (a: V3, b: V3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const norm3 = (a: V3): V3 => {
  const n = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / n, y: a.y / n, z: a.z / n };
};

/**
 * A peer's camera from its timed frames, at (nearly) the server's now: between two frames when they are
 * here, else carried on along the newest two (their times are the sender's, so the speed is the one it had,
 * however unevenly they arrived). A jump (a cut, "look here") is taken where it happened.
 */
function timedPose(id: number, p: PeerPresence, server: number): Pose | null {
  const sent = p.sentAt ?? 0;
  if (!(sent > 0)) {
    timed.delete(id);
    return null;
  }
  let s = timed.get(id);
  if (!s) {
    s = { frames: [], lastSent: 0 };
    timed.set(id, s);
  }
  if (sent !== s.lastSent) {
    if (sent < s.lastSent) s.frames = [];
    s.lastSent = sent;
    s.frames.push({ t: sent, pos: { ...p.pose.position }, fwd: { ...p.pose.forward } });
    if (s.frames.length > TIMED_KEEP) s.frames.shift();
  }
  const at = server - TIMED_LAG_MS;
  const f = s.frames;
  const cut = Math.max(50, Math.hypot(p.pose.position.x, p.pose.position.y, p.pose.position.z) * 0.05);
  let pos: V3;
  let fwd: V3;
  if (f.length === 1 || at <= f[0].t) {
    pos = f[0].pos;
    fwd = f[0].fwd;
  } else if (at >= f[f.length - 1].t) {
    const b = f[f.length - 1];
    const a = f[f.length - 2];
    const ahead = Math.min(TIMED_AHEAD_MS, at - b.t);
    const gap = b.t - a.t;
    const u = gap > 0 && dist3(a.pos, b.pos) < cut ? ahead / gap : 0;
    pos = lerp3(b.pos, { x: 2 * b.pos.x - a.pos.x, y: 2 * b.pos.y - a.pos.y, z: 2 * b.pos.z - a.pos.z }, Math.min(5, u));
    fwd = b.fwd;
  } else {
    let i = f.length - 1;
    while (i > 0 && f[i - 1].t > at) i--;
    const a = f[i - 1];
    const b = f[i];
    // After a still moment (no frames sent for a while), the move starts a frame before the first new frame.
    const from = b.t - a.t > 250 ? b.t - 100 : a.t;
    const u = b.t > from ? Math.max(0, (at - from) / (b.t - from)) : 1;
    if (dist3(a.pos, b.pos) >= cut) {
      pos = u < 1 ? a.pos : b.pos;
      fwd = u < 1 ? a.fwd : b.fwd;
    } else {
      pos = lerp3(a.pos, b.pos, u);
      fwd = norm3(lerp3(a.fwd, b.fwd, u));
    }
  }
  return { ...p.pose, position: pos, forward: fwd };
}

/** What is shown of a peer's timed camera: position and look, and how fast each moves. */
const damped = new Map<number, { pos: V3; vel: V3; fwd: V3; fvel: V3; t: number }>();

/** One step of a critically damped follow of `target` (Unity's SmoothDamp): smooth in speed, never past it. */
function damp(cur: V3, vel: V3, target: V3, dt: number): [V3, V3] {
  const omega = 2 / DAMP_S;
  const x = omega * dt;
  const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const one = (c: number, v: number, t: number): [number, number] => {
    const change = c - t;
    const temp = (v + omega * change) * dt;
    return [t + (change + temp) * e, (v - omega * temp) * e];
  };
  const [px, vx] = one(cur.x, vel.x, target.x);
  const [py, vy] = one(cur.y, vel.y, target.y);
  const [pz, vz] = one(cur.z, vel.z, target.z);
  return [
    { x: px, y: py, z: pz },
    { x: vx, y: vy, z: vz },
  ];
}

/** A timed pose as shown at `now`: followed critically damped, a jump (a cut) taken at once. */
function dampedPose(id: number, pose: Pose, now: number): Pose {
  const cut = Math.max(50, Math.hypot(pose.position.x, pose.position.y, pose.position.z) * 0.05);
  let d = damped.get(id);
  if (!d || dist3(d.pos, pose.position) > cut) {
    d = { pos: { ...pose.position }, vel: { x: 0, y: 0, z: 0 }, fwd: { ...pose.forward }, fvel: { x: 0, y: 0, z: 0 }, t: now };
    damped.set(id, d);
    return pose;
  }
  const dt = Math.min(0.25, Math.max(0, (now - d.t) / 1000));
  d.t = now;
  if (dt > 0) {
    [d.pos, d.vel] = damp(d.pos, d.vel, pose.position, dt);
    [d.fwd, d.fvel] = damp(d.fwd, d.fvel, pose.forward, dt);
  }
  return { ...pose, position: d.pos, forward: norm3(d.fwd) };
}

/**
 * A peer's camera as this viewer shows it, at `now`: their poses arrive ten times a second at most, a moving
 * camera (following a vehicle) jumped a tenth of a second's way each time. Carried on along its last motion
 * for a moment and eased onto that, it moves as smoothly as theirs did. A jump (a cut, a "look here") is taken
 * at once.
 */
export function shownPose(id: number, now = performance.now()): Pose | null {
  const p = presence.get(id);
  if (!p) {
    shown.delete(id);
    timed.delete(id);
    damped.delete(id);
    return null;
  }
  // Frames that say when they were taken: shown at their own pace (`timedPose`).
  const tp = timedPose(id, p, serverNow());
  if (tp) {
    shown.delete(id);
    return dampedPose(id, tp, now);
  }
  const pose = p.pose;
  let s = shown.get(id);
  if (!s) {
    s = { last: { ...pose.position }, lastAt: p.at, prev: null, prevAt: 0, pos: { ...pose.position }, fwd: { ...pose.forward }, t: now };
    shown.set(id, s);
  }
  if (p.at !== s.lastAt) {
    // A new frame: the one before it and this one give the motion.
    s.prev = s.last;
    s.prevAt = s.lastAt;
    s.last = { ...pose.position };
    s.lastAt = p.at;
  }
  const dt = Math.min(250, Math.max(0, now - s.t));
  s.t = now;
  let target = pose.position;
  // A cut: farther than 50 m, or a twentieth of the way from the middle of the world (big theatres).
  const cut = Math.max(50, Math.hypot(pose.position.x, pose.position.y, pose.position.z) * 0.05);
  const dist = (a: V3, b: V3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const gap = Math.max(SEND_MS, s.lastAt - s.prevAt);
  if (s.prev && gap < 600 && dist(s.prev, s.last) < cut) {
    const ahead = Math.min(PREDICT_MS, Math.max(0, now - s.lastAt));
    const k = ahead / gap;
    target = { x: target.x + (target.x - s.prev.x) * k, y: target.y + (target.y - s.prev.y) * k, z: target.z + (target.z - s.prev.z) * k };
  }
  const k = dist(target, s.pos) > cut ? 1 : 1 - Math.exp(-dt / SHOW_TAU_MS);
  s.pos = { x: s.pos.x + (target.x - s.pos.x) * k, y: s.pos.y + (target.y - s.pos.y) * k, z: s.pos.z + (target.z - s.pos.z) * k };
  const f = { x: s.fwd.x + (pose.forward.x - s.fwd.x) * k, y: s.fwd.y + (pose.forward.y - s.fwd.y) * k, z: s.fwd.z + (pose.forward.z - s.fwd.z) * k };
  const n = Math.hypot(f.x, f.y, f.z) || 1;
  s.fwd = { x: f.x / n, y: f.y / n, z: f.z / n };
  return { ...pose, position: s.pos, forward: s.fwd };
}

const cursors = new Map<number, { pos: V3; t: number }>();

/**
 * A peer's pointer as this viewer shows it: eased onto where it last pointed (its frames come ten a second at
 * most, so it stepped), at once when it leaps to something far off.
 */
export function shownCursor(id: number, now = performance.now()): V3 | null {
  const q = presence.get(id)?.cursor ?? null;
  if (!q) {
    cursors.delete(id);
    return null;
  }
  const s = cursors.get(id);
  if (!s) {
    cursors.set(id, { pos: { ...q }, t: now });
    return q;
  }
  const dt = Math.min(250, Math.max(0, now - s.t));
  s.t = now;
  const d = Math.hypot(q.x - s.pos.x, q.y - s.pos.y, q.z - s.pos.z);
  const k = d > Math.max(200, Math.hypot(q.x, q.y, q.z) * 0.2) ? 1 : 1 - Math.exp(-dt / SHOW_TAU_MS);
  s.pos = { x: s.pos.x + (q.x - s.pos.x) * k, y: s.pos.y + (q.y - s.pos.y) * k, z: s.pos.z + (q.z - s.pos.z) * k };
  return s.pos;
}

/** A glide of this viewer's camera under way (`glideTo`), or none. */
let glide: { from: Pose; to: Pose; t0: number; ms: number; id: number } | null = null;

/**
 * This viewer's camera taken to a pose over `ms` (eased in and out) rather than cut there: "look here", a
 * member's view to look at. Another glide or `applyPose` from elsewhere takes over.
 */
export function glideTo(engine: Engine, pose: Pose, ms = 700): void {
  const from = capturePose(engine);
  if (!!pose.ortho !== from.ortho) {
    applyPose(engine, pose);
    return;
  }
  const id = (glide?.id ?? 0) + 1;
  glide = { from, to: pose, t0: performance.now(), ms, id };
  const step = () => {
    if (!glide || glide.id !== id) return;
    const u = Math.min(1, (performance.now() - glide.t0) / glide.ms);
    const e = u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
    const l = (a: V3, b: V3): V3 => ({ x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e, z: a.z + (b.z - a.z) * e });
    if (pose.ortho && pose.orthoHeight > 0 && from.orthoHeight > 0) {
      engine.camera.orthoHeight = from.orthoHeight * (pose.orthoHeight / from.orthoHeight) ** e;
      engine.camera.moved = true;
    }
    engine.setCameraPose(l(from.position, pose.position), l(from.forward, pose.forward));
    if (u < 1) requestAnimationFrame(step);
    else glide = null;
  };
  requestAnimationFrame(step);
}

/** Whether a peer's camera is still being eased on (the overlay draws every frame meanwhile). */
export function presenceMoving(now = performance.now()): boolean {
  for (const p of presence.values()) if (now - p.at < PREDICT_MS + 4 * SHOW_TAU_MS + (p.sentAt ? TIMED_MAX_MS : 0)) return true;
  return false;
}

/** A cheap signature of this viewer's camera, to tell whether anything drawn over the view must move. */
export function cameraSig(engine: Engine): number[] {
  const p = engine.cameraPose();
  // The video's picture (Stage 8) places what is drawn over it by its own view: a new one counts too.
  const video = (engine as unknown as { videoView?: number }).videoView ?? 0;
  return [p.position.x, p.position.y, p.position.z, p.forward.x, p.forward.y, p.forward.z, ...engine.viewSize(), useStore.getState().camera.fov, engine.camera.orthoHeight, video];
}

export function sameSig(a: number[] | null, b: number[]): boolean {
  if (!a) return false;
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** This viewer's camera as a pose. */
export function capturePose(engine: Engine): Pose {
  const p = engine.cameraPose();
  const cam = useStore.getState().camera;
  const [cw, ch] = engine.viewSize();
  const w = cw || 1;
  const h = ch || 1;
  return {
    position: p.position,
    forward: p.forward,
    fov: cam.fov,
    aspect: Math.min(20, Math.max(0.05, w / h)),
    ortho: cam.projection === 'orthographic',
    orthoHeight: Math.max(0, engine.camera.orthoHeight || 0),
  };
}

/** Whether two poses differ enough to say so again. */
export function poseMoved(a: Pose | null, b: Pose): boolean {
  if (!a) return true;
  const d = Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z);
  const f = Math.hypot(a.forward.x - b.forward.x, a.forward.y - b.forward.y, a.forward.z - b.forward.z);
  const scale = Math.max(1, Math.hypot(b.position.x, b.position.y, b.position.z) * 1e-5);
  // A parallel view zooms by its height alone: the wheel there moves nothing else.
  const zoom = Math.abs(a.orthoHeight - b.orthoHeight) > 1e-3 * Math.max(1, b.orthoHeight);
  return d > 0.01 * scale || f > 1e-3 || a.fov !== b.fov || a.aspect !== b.aspect || a.ortho !== b.ortho || (b.ortho && zoom);
}

/** How quickly a follow takes this viewer's camera to the leader's, ms (the time constant of `followK`). */
export const FOLLOW_TAU_MS = 70;

/**
 * The part of the way to the leader's camera a follow's frame goes (`applyPose`'s `k`): smoothed by time, so a slow
 * frame catches up as far as a fast one would have, up to a second. A follow's first frame is one frame long, not
 * the time since the last follow ended: that took the camera to the leader in one step (to where the leader was, when
 * its newest place was still on its way over a slow line).
 */
export function followK(lastAt: number, now: number, fresh: boolean): number {
  const dt = lastAt > 0 && !fresh ? Math.min(1000, Math.max(0, now - lastAt)) : 16;
  return 1 - Math.exp(-dt / FOLLOW_TAU_MS);
}

/** Puts this viewer's camera where a pose is; `k` below 1 moves only that part of the way (following smoothly). */
export function applyPose(engine: Engine, pose: Pose, k = 1): void {
  // The projection and a parallel view's zoom go with the pose: following a
  // host in the isometric or top view is that view, at the host's size.
  const ortho = !!pose.ortho;
  if (ortho !== (engine.camera.projection === 'orthographic')) engine.setProjection(ortho ? 'orthographic' : 'perspective');
  if (ortho && pose.orthoHeight > 0 && Number.isFinite(pose.orthoHeight)) {
    const h = engine.camera.orthoHeight;
    // Eased by ratio, as a zoom is felt.
    const next = k >= 1 || !(h > 0) ? pose.orthoHeight : h * (pose.orthoHeight / h) ** k;
    if (next !== h) {
      engine.camera.orthoHeight = next;
      engine.camera.moved = true;
    }
  }
  if (k >= 1) {
    engine.setCameraPose(pose.position, pose.forward);
    return;
  }
  const cur = engine.cameraPose();
  // There already (within a centimetre and a thousandth of a radian): left as it is. A camera set again every
  // frame never comes to rest, and the heat's exposure, metered when it rests, would stay where it was (a follower's
  // heat then read brighter or darker than the host's).
  if (!poseMoved({ ...pose, position: cur.position, forward: cur.forward }, pose)) return;
  const lerp = (a: V3, b: V3): V3 => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k });
  engine.setCameraPose(lerp(cur.position, pose.position), lerp(cur.forward, pose.forward));
}

/** What the pointer points at in the world: the level, a unit, else the floor of the action (`Engine.pointAt`). */
export function pointerTarget(engine: Engine, cssX: number, cssY: number): V3 | null {
  const p = engine.pointAt(cssX, cssY);
  return p ? { x: p.x, y: p.y, z: p.z } : null;
}

/** The world point under a canvas position: the level's surface, else the floor of the action (`floorHit`). */
export function pointUnder(engine: Engine, cssX: number, cssY: number): V3 | null {
  const ray = engine.boardRay(cssX, cssY);
  if (!ray) return null;
  const hit = engine.inspector.surfaceHit(ray);
  if (hit) return { x: hit.x, y: hit.y, z: hit.z };
  return floorHit(ray, engine.floorY());
}

/**
 * Where a ray meets the floor of a recording shown without its level, as the shared pointer does (`Engine.pointAt`).
 * At zero, a stroke meant for a unit's feet landed 25 m over them, or nowhere from a camera under zero (a Squad
 * recording, 2026-12: the pen did nothing).
 */
export function floorHit(ray: { origin: V3; dir: V3 }, floor: number): V3 | null {
  if (Math.abs(ray.dir.y) < 1e-6) return null;
  const t = (floor - ray.origin.y) / ray.dir.y;
  if (!(t > 0) || !Number.isFinite(t)) return null;
  return { x: ray.origin.x + ray.dir.x * t, y: floor, z: ray.origin.z + ray.dir.z * t };
}
