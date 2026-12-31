import { describe, expect, it } from 'vitest';
import type { FollowMode } from '../state/replayStore';
import { cameraFrame, orbitBy, project, type CameraFrame, type GlobeCamera } from './camera';
import { FollowView, isRig, type UnitPose } from './followView';
import { ecefToGeodetic, enuBasis, geodeticToEcef, WGS84, type Vec3d } from './geodesy';

const LAT = 0.6;
const LON = 0.9;
const { east, north, up } = enuBasis(LAT, LON);
/** East, north and up metres as a direction on the earth. */
const enu = (e: number, n: number, u: number): Vec3d => [0, 1, 2].map((k) => east[k] * e + north[k] * n + up[k] * u) as Vec3d;
const dot = (a: Vec3d, b: Vec3d) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const W = 1600;
const H = 900;
const FOV = 0.8;

/** An aircraft `height` metres up, nose to `heading` (from north, clockwise), rolled by `roll` (right wing down). */
function plane(height: number, heading = 0, roll = 0, e = 0, n = 0): UnitPose {
  const o = geodeticToEcef(WGS84, LAT, LON, height);
  const d = enu(e, n, 0);
  const s = Math.sin(heading);
  const c = Math.cos(heading);
  return { person: 3, at: [o[0] + d[0], o[1] + d[1], o[2] + d[2]], fwd: enu(s, c, 0), up: enu(c * Math.sin(roll), -s * Math.sin(roll), Math.cos(roll)), eyeUp: 0.5 };
}
const start: GlobeCamera = { lat: LAT, lon: LON, height: 3000, range: 120, heading: 0, tilt: 1 };
const flatGround = () => 0;

/** `n` frames of a view; the last one's. */
function run(view: FollowView, mode: FollowMode, u: UnitPose, other: Vec3d | null, cam: GlobeCamera, n = 1, ground = flatGround): { frame: CameraFrame; cam: GlobeCamera } {
  if (!isRig(mode)) throw new Error('not a view of its own');
  let r = { frame: null as unknown as CameraFrame, cam };
  for (let i = 0; i < n; i++) r = view.frame(mode, u, other, r.cam, 1 / 60, 0, W, H, FOV, ground);
  return r;
}
const middle = (f: CameraFrame, p: Vec3d) => {
  const q = project(f, p);
  if (!q) throw new Error('behind the view');
  return Math.hypot(q.x - W / 2, q.y - H / 2);
};
const away = (f: CameraFrame, u: UnitPose) => Math.hypot(f.eye[0] - u.at[0], f.eye[1] - u.at[1], f.eye[2] - u.at[2]);

describe('the views of a followed unit on the earth', () => {
  it('sits in the cockpit: at the eye, along the nose, the horizon rolling with the unit', () => {
    const u = plane(3000, 1, 0.5);
    const { frame } = run(new FollowView(), 'cockpit', u, null, start);
    expect(away(frame, u)).toBeCloseTo(0.5, 3);
    expect(dot(frame.forward, u.fwd)).toBeCloseTo(1, 6);
    expect(dot(frame.up, u.up)).toBeCloseTo(1, 6);
  });

  it('looks around in the cockpit as the hand drags', () => {
    const u = plane(3000);
    const view = new FollowView();
    const a = run(view, 'cockpit', u, null, start);
    // Turned by a right angle to the right in small pulls: out of the right window, east.
    let cam = a.cam;
    let f = a.frame;
    for (let i = 0; i < 30; i++) ({ cam, frame: f } = run(view, 'cockpit', u, null, orbitBy(cam, Math.PI / 60, 0)));
    expect(dot(f.forward, enu(1, 0, 0))).toBeCloseTo(1, 4);
  });

  it('looks up from the cockpit too, where the globe itself would not tilt', () => {
    const u = plane(3000);
    const view = new FollowView();
    let { cam, frame } = run(view, 'cockpit', u, null, start);
    for (let i = 0; i < 20; i++) ({ cam, frame } = run(view, 'cockpit', u, null, orbitBy(cam, 0, 0.05)));
    expect(Math.asin(dot(frame.forward, enu(0, 0, 1)))).toBeCloseTo(1, 2);
  });

  it('keeps the unit in the middle from a place that rolls with it', () => {
    const view = new FollowView();
    const level = plane(3000);
    const a = run(view, 'fixed', level, null, start);
    expect(middle(a.frame, level.at)).toBeLessThan(0.01);
    expect(away(a.frame, level)).toBeCloseTo(120, 3);
    // Rolled onto its right wing, the view turns with it: the unit's up is where it was in the picture.
    const rolled = plane(3000, 0, Math.PI / 2);
    const b = run(view, 'fixed', rolled, null, a.cam);
    expect(middle(b.frame, rolled.at)).toBeLessThan(0.01);
    expect(dot(b.frame.up, rolled.up)).toBeCloseTo(dot(a.frame.up, level.up), 4);
  });

  it('looks straight down with north at the top', () => {
    const u = plane(3000, 2);
    const { frame } = run(new FollowView(), 'satellite', u, null, { ...start, range: 3000 });
    expect(dot(frame.forward, enu(0, 0, -1))).toBeCloseTo(1, 6);
    expect(dot(frame.up, enu(0, 1, 0))).toBeCloseTo(1, 6);
    expect(away(frame, u)).toBeCloseTo(3000, 2);
  });

  it('keeps both units in the picture, one from behind the other', () => {
    const u = plane(3000);
    const other = plane(3000, 0, 0, 900, 1500).at;
    const { frame } = run(new FollowView(), 'target', u, other, start, 240);
    for (const p of [u.at, other]) {
      const q = project(frame, p)!;
      expect(q.x).toBeGreaterThan(0);
      expect(q.x).toBeLessThan(W);
      expect(q.y).toBeGreaterThan(0);
      expect(q.y).toBeLessThan(H);
    }
    expect(away(frame, u)).toBeLessThan(400);
  });

  it('keeps the eyes on the second unit from the cockpit', () => {
    const u = plane(3000);
    const other = plane(3000, 0, 0, 2000, 300).at;
    const { frame } = run(new FollowView(), 'padlock', u, other, start, 240);
    expect(away(frame, u)).toBeCloseTo(0.5, 2);
    const q = project(frame, other)!;
    expect(q.x).toBeGreaterThan(0);
    expect(q.x).toBeLessThan(W);
  });

  it('never puts the eye under the ground', () => {
    const u = plane(2);
    const view = new FollowView();
    let { cam, frame } = run(view, 'fixed', u, null, start, 1, () => 1);
    // Pulled down under the unit.
    for (let i = 0; i < 20; i++) {
      ({ cam, frame } = run(view, 'fixed', u, null, orbitBy(cam, 0, 0.05), 1, () => 1));
      expect(ecefToGeodetic(WGS84, frame.eye[0], frame.eye[1], frame.eye[2])[2]).toBeGreaterThan(1.99);
    }
  });

  it('goes along smoothly: a unit on its way leaves the picture still', () => {
    const view = new FollowView();
    let cam = start;
    for (let i = 0; i < 120; i++) {
      const u = plane(3000, 0.4, 0.2, i * 4, i * 9);
      const r = run(view, 'fixed', u, null, cam);
      cam = r.cam;
      expect(middle(r.frame, u.at)).toBeLessThan(0.01);
      expect(away(r.frame, u)).toBeCloseTo(120, 3);
    }
  });

  it('turns behind a unit as it turns, and leaves the hand its own turn', () => {
    const view = new FollowView();
    let cam = view.chase(plane(3000, 0), start, 1 / 60);
    expect(cam.heading).toBeCloseTo(0, 6);
    // Moved to its side by hand, then the unit turns right by a right angle.
    cam = { ...cam, heading: cam.heading + 0.7 };
    for (let i = 0; i < 120; i++) cam = view.chase(plane(3000, Math.PI / 2), cam, 1 / 60);
    expect(cam.heading).toBeCloseTo(0.7 + Math.PI / 2, 3);
    const f = cameraFrame(WGS84, cam, W, H, FOV);
    expect(middle(f, geodeticToEcef(WGS84, cam.lat, cam.lon, cam.height))).toBeLessThan(0.01);
  });

  it('a chase does not spin when the unit passes north or stands on its tail', () => {
    const view = new FollowView();
    let cam = view.chase(plane(3000, -0.05), start, 1 / 60);
    const before = cam.heading;
    for (let i = 0; i < 60; i++) cam = view.chase(plane(3000, 0.05), cam, 1 / 60);
    expect(cam.heading - before).toBeCloseTo(0.1, 2);
    const tail: UnitPose = { ...plane(3000), fwd: enu(0, 0, 1), up: enu(0, -1, 0) };
    expect(view.chase(tail, cam, 1 / 60)).toBe(cam);
  });
});
