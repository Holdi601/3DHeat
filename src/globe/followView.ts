/**
 * The Match tab's views of a followed unit, on the earth: behind it as it
 * turns (chase), out of its cockpit, from a place fixed to it, at a second
 * unit (padlock, target) and straight down. Orbit, the plain one, is the
 * globe's own camera round a point (`camera.ts`).
 *
 * The places and directions are worked out by the Match tab's own rig
 * (`render/followRig.ts`) in a flat frame at the unit - x east, y up, z south,
 * metres, the unit in the middle - and then turned with the ground there. What
 * the hand does to the globe's camera (heading, tilt, range) since the last
 * frame is what turns the rig.
 */

import { axesOf, FollowRig, type RigCamera, type RigMode, type Vec3 } from '../render/followRig';
import type { FollowMode } from '../state/replayStore';
import { cameraOf, MAX_TILT, type CameraFrame, type GlobeCamera } from './camera';
import { ecefToGeodetic, enuBasis, WGS84, type Vec3d } from './geodesy';

/** A unit as it is seen this frame: earth-centred metres, and its nose and up as directions there. */
export interface UnitPose {
  person: number;
  at: Vec3d;
  fwd: Vec3d;
  up: Vec3d;
  /** The pilot's or driver's eye above its middle, metres. */
  eyeUp: number;
}

/** How a unit is looked at (`FollowView.state`): metres, then radians. */
export type FollowLook = [range: number, turn: number, tilt: number, lookYaw: number, lookPitch: number, az: number, el: number, map: number];

/** The turn of a chase follows the unit's own within about this long, seconds (as in the Match tab). */
const TURN_S = 0.13;
/** How far down a chase looks when it starts, radians from straight down. */
const CHASE_TILT = Math.PI / 2 - 0.3;
/** The eye stays so high over the ground, metres. */
const OVER_GROUND = 1;

/** The views that place the eye themselves. */
export const isRig = (m: FollowMode): m is RigMode => m !== 'chase' && m !== 'orbit';
/** The views from inside: the unit itself is not drawn. */
export const inside = (m: FollowMode): boolean => m === 'cockpit' || m === 'padlock';
/** The views that need a second unit. */
export const atOther = (m: FollowMode): boolean => m === 'padlock' || m === 'target';

const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

export class FollowView {
  private readonly rig = new FollowRig();
  private readonly at = { x: 0, y: 0, z: 0, set: (x: number, y: number, z: number) => void Object.assign(this.at, { x, y, z }) };
  private readonly c: RigCamera = { position: this.at, yaw: 0, pitch: 0, roll: 0, moved: false };
  /** The camera as the last frame left it. */
  private kept: { heading: number; tilt: number } | null = null;
  private head: { person: number; to: number } | null = null;

  /** The view was let go, or another kind took over. */
  release(): void {
    this.rig.release();
    this.kept = null;
    this.head = null;
  }

  /**
   * How the unit is looked at, as numbers another globe can take (`take`):
   * range, turn (from the unit's nose in a chase, else from north), tilt, and
   * the rig's own: the look around in the cockpit, the place that turns with
   * the unit, the map's turn.
   */
  state(mode: FollowMode, cam: GlobeCamera): FollowLook {
    const { rig: r } = this;
    return [cam.range, mode === 'chase' && this.head ? wrap(cam.heading - this.head.to) : cam.heading, cam.tilt, r.lookYaw, r.lookPitch, r.az, r.el, r.turn];
  }

  /** Looks at the unit as `state` says, whatever the hand did here. */
  take(mode: FollowMode, cam: GlobeCamera, [range, turn, tilt, yaw, pitch, az, el, map]: FollowLook): GlobeCamera {
    if (isRig(mode)) {
      Object.assign(this.rig, { lookYaw: yaw, lookPitch: pitch, az, el, turn: map });
      this.kept = null;
      return { ...cam, range };
    }
    return { ...cam, range, tilt, heading: mode === 'chase' && this.head ? this.head.to + turn : turn };
  }

  /** The unit's heading, clockwise from north; NaN when it points straight up. */
  private static heading(u: UnitPose): number {
    const g = ecefToGeodetic(WGS84, u.at[0], u.at[1], u.at[2]);
    const { east: E, north: N } = enuBasis(g[0], g[1]);
    const e = E[0] * u.fwd[0] + E[1] * u.fwd[1] + E[2] * u.fwd[2];
    const n = N[0] * u.fwd[0] + N[1] * u.fwd[1] + N[2] * u.fwd[2];
    return Math.hypot(e, n) > 0.05 ? Math.atan2(e, n) : NaN;
  }

  /** Where a chase starts from: behind the unit. */
  behind(u: UnitPose, cam: GlobeCamera): { heading: number; tilt: number } {
    const now = FollowView.heading(u);
    return { heading: now === now ? cam.heading + wrap(now - cam.heading) : cam.heading, tilt: CHASE_TILT };
  }

  /** The camera of a chase: turned as much as the unit has turned. The first time behind it, a little above. */
  chase(u: UnitPose, cam: GlobeCamera, dt: number): GlobeCamera {
    const now = FollowView.heading(u);
    if (!(now === now)) return cam;
    if (this.head?.person !== u.person) {
      this.head = { person: u.person, to: now };
      return { ...cam, heading: now, tilt: CHASE_TILT };
    }
    const turn = wrap(now - this.head.to) * (1 - Math.exp(-dt / TURN_S));
    this.head.to += turn;
    return turn ? { ...cam, heading: cam.heading + turn } : cam;
  }

  /**
   * The frame of a view that places the eye itself, and the globe's camera to
   * go on from. `ground`: the ground's height somewhere, metres.
   */
  frame(mode: RigMode, u: UnitPose, other: Vec3d | null, cam: GlobeCamera, dt: number, reset: number, width: number, height: number, fovY: number, ground: (lat: number, lon: number) => number): { frame: CameraFrame; cam: GlobeCamera } {
    const g = ecefToGeodetic(WGS84, u.at[0], u.at[1], u.at[2]);
    const { east: E, north: N, up: U } = enuBasis(g[0], g[1]);
    const flat = (v: Vec3d): Vec3 => [E[0] * v[0] + E[1] * v[1] + E[2] * v[2], U[0] * v[0] + U[1] * v[1] + U[2] * v[2], -(N[0] * v[0] + N[1] * v[1] + N[2] * v[2])];
    const back = (v: Vec3): Vec3d => [0, 1, 2].map((k) => E[k] * v[0] + U[k] * v[1] - N[k] * v[2]) as Vec3d;
    const { c, kept } = this;
    if (kept) {
      c.yaw -= wrap(cam.heading - kept.heading);
      c.pitch += cam.tilt - kept.tilt;
    }
    this.rig.update(c, {
      mode,
      person: u.person,
      pos: [0, 0, 0],
      fwd: flat(u.fwd),
      up: flat(u.up),
      target: other && flat([other[0] - u.at[0], other[1] - u.at[1], other[2] - u.at[2]]),
      distance: cam.range,
      units: 1,
      eyeAhead: 0,
      eyeUp: u.eyeUp,
      reset,
      dt,
    });
    const { fwd, up } = axesOf(c.yaw, c.pitch, c.roll);
    const off = back([this.at.x, this.at.y, this.at.z]);
    const eye: Vec3d = [u.at[0] + off[0], u.at[1] + off[1], u.at[2] + off[2]];
    const e = ecefToGeodetic(WGS84, eye[0], eye[1], eye[2]);
    const under = ground(e[0], e[1]);
    const lift = under + OVER_GROUND - e[2];
    if (lift > 0) for (let k = 0; k < 3; k++) eye[k] += U[k] * lift;
    // Kept away from both ends, so a drag can turn it either way.
    const tilt = Math.max(0.1, Math.min(MAX_TILT - 0.1, Math.PI / 2 + c.pitch));
    const next: GlobeCamera = { ...cam, lat: g[0], lon: g[1], height: g[2], heading: -c.yaw, tilt };
    this.kept = { heading: next.heading, tilt };
    return { frame: cameraOf(WGS84, eye, u.at, back(fwd), back(up), cam.range, width, height, fovY, under), cam: next };
  }
}
