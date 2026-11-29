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
    return null;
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
  for (const p of presence.values()) if (now - p.at < PREDICT_MS + 4 * SHOW_TAU_MS) return true;
  return false;
}

/** A cheap signature of this viewer's camera, to tell whether anything drawn over the view must move. */
export function cameraSig(engine: Engine): number[] {
  const p = engine.cameraPose();
  // The video's picture (Stage 8) places what is drawn over it by its own view: a new one counts too.
  const video = (engine as unknown as { videoView?: number }).videoView ?? 0;
  return [p.position.x, p.position.y, p.position.z, p.forward.x, p.forward.y, p.forward.z, engine.canvas.clientWidth, engine.canvas.clientHeight, useStore.getState().camera.fov, engine.camera.orthoHeight, video];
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
  const w = engine.canvas.clientWidth || 1;
  const h = engine.canvas.clientHeight || 1;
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

/** The world point under a canvas position: the level's surface, else the ground plane y = 0. */
export function pointUnder(engine: Engine, cssX: number, cssY: number): V3 | null {
  const ray = engine.boardRay(cssX, cssY);
  if (!ray) return null;
  const hit = engine.inspector.surfaceHit(ray);
  if (hit) return { x: hit.x, y: hit.y, z: hit.z };
  if (Math.abs(ray.dir.y) < 1e-6) return null;
  const t = -ray.origin.y / ray.dir.y;
  if (!(t > 0) || !Number.isFinite(t)) return null;
  return { x: ray.origin.x + ray.dir.x * t, y: 0, z: ray.origin.z + ray.dir.z * t };
}
