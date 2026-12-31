/**
 * The units of a loaded recording on the globe at one moment: where each is on
 * the earth, and its figure as instances the globe can draw.
 *
 * The figures are built by the same `FigureReplay` as in the Match tab, in the
 * recording's own coordinates (what is what, how it stands, turns, aims and
 * walks is all worked out there), and then carried over to the earth: every
 * instance's place goes through the recording's projection in double
 * precision, less the eye, and its directions turn with the ground under it.
 * They are drawn in a frame at the camera's target with y straight up, as the
 * figures' light and its people expect.
 */

import { CUBE_STRIDE, TrackCursor } from '../data/tracks';
import { endsSoon } from '../data/despawn';
import { unitsPerMetreOf } from '../data/worldUnits';
import { INSTANCE_STRIDE, type FigureBatch } from '../figures/instances';
import { MotionModel, MotionRefiner } from '../figures/motion';
import { STANCE_MARK } from '../figures/personRig';
import { FigureReplay } from '../figures/replay';
import { Domain, isEffectDomain } from '../figures/symbolClass';
import type { Dataset } from '../state/types';
import type { GeoFrame } from '../world/geoFrame';
import type { CameraFrame } from './camera';
import { EarthPlace } from './earthPlace';
import { EarthShots, GroundShift, type MarksLook } from './earthShots';
import { ecefToGeodetic, enuBasis, WGS84, type Vec3d } from './geodesy';
import { lowLift, type Floor, type GameGround } from './gameGround';
import { FLIES_HIGH, onGround, PERSON_NEAR, type TrailLook, VEHICLE_NEAR } from './trails';

export type HeightAt = (lat: number, lon: number) => number | null;

/** Numbers a dot: x y z from the eye (the drawing's frame), pixels across, r g b, alpha. */
export const DOT_STRIDE = 8;
/** How often a unit standing still looks at the ground under it again, ms: finer ground arrives while one looks. */
const GROUND_AGAIN_MS = 700;
/** An aircraft's middle is never lower over the ground than this, metres. */
const LEAST_UP = 1.5;

export interface UnitsView {
  /** Seconds of the recording. */
  time: number;
  /** The match shown, -1 for all. */
  session: number;
  camera: CameraFrame;
  /** Device pixels in a CSS pixel. */
  dpr: number;
  /** The ground's height; null: the ground is drawn flat. */
  heightAt: HeightAt | null;
  now: number;
  /** The smallest a figure is drawn, CSS pixels. */
  minPixels: number;
  /** Seconds one without further samples stays. */
  stale: number;
  /** Which units are shown (1), by person; null or left out: all. */
  shown?: Uint8Array | null;
  /** Shots, bursts and explosions too. */
  shots?: boolean;
  /** With the shots: the marks of the hits on the units; null: none. */
  marks?: MarksLook | null;
  /** With the shots: what they passed closely. */
  misses?: boolean;
  /** One who is not drawn: the view is out of its own cockpit. */
  except?: number;
}

const NOT_ASKED = 255;

export class EarthUnits {
  readonly figures = new FigureReplay();
  readonly shots = new EarthShots();
  private readonly shift: GroundShift;
  readonly place: EarthPlace;
  /** The game's ground under what flies low, once worked out. */
  game: GameGround | null = null;
  private readonly floor: Floor = { height: 0, share: 0 };
  /** Recording units in a metre. */
  readonly units: number;
  private readonly cursor: TrackCursor;
  private readonly motion = new MotionRefiner();
  private readonly soldiers: boolean;
  private readonly mid: Vec3d;
  private readonly reach: number;

  /** The units of the last build: person, row and place (earth-centred metres, three a unit). */
  count = 0;
  persons = new Int32Array(0);
  rows = new Int32Array(0);
  at = new Float64Array(0);
  /** Metres above the ground's own height zero, a unit. */
  heights = new Float32Array(0);
  /** Metres drawn above (below) where the recording has it, a unit. */
  lifts = new Float32Array(0);
  /** What stays without a figure, and far decoys: round dots. */
  dots = { data: new Float32Array(DOT_STRIDE * 64), count: 0 };
  /** The view and projection of what is drawn, from the eye. */
  readonly viewProj = new Float32Array(16);

  /** Per unit: the kind of thing it is (`domain`). */
  private readonly kinds: Uint8Array;

  /** Per unit: the place its ground was looked up at, that ground, and when. */
  private readonly ground: Float64Array;

  constructor(
    readonly d: Dataset,
    frame: GeoFrame,
  ) {
    this.units = unitsPerMetreOf(d);
    this.place = new EarthPlace(frame, this.units);
    this.shift = new GroundShift(this.units);
    this.cursor = new TrackCursor(d);
    this.soldiers = !this.figures.knowsTypes(d);
    this.kinds = new Uint8Array(Math.max(1, d.personLabels.length)).fill(NOT_ASKED);
    this.ground = new Float64Array(Math.max(1, d.personLabels.length) * 4).fill(NaN);
    const b = d.bounds;
    this.mid = b ? [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2] : [0, 0, 0];
    this.reach = b ? Math.max(b.maxX - b.minX, b.maxZ - b.minZ) + 50_000 * this.units : Infinity;
  }

  /** The kind of thing a row is (`figures/symbolClass.ts` Domain). */
  domain(row: number): number {
    // Asked several times a frame; `wordOf` keeps one a unit too, but wants the row's name first.
    const p = this.d.personId ? this.d.personId[row] : -1;
    if (p >= 0 && this.kinds[p] !== NOT_ASKED) return this.kinds[p];
    const k = (this.figures.wordOf(this.d, row, this.figures.kindOf(this.d, row)) >>> 16) & 15;
    if (p >= 0) this.kinds[p] = k;
    return k;
  }

  /** How a unit's trail looks; null for what has none (a building, a flare, a shell). */
  trail(model: MotionModel, person: number): TrailLook | null {
    const row = model.knots[model.start[person]];
    const dom = this.domain(row);
    if (dom === Domain.Static || dom === Domain.Marker || isEffectDomain(dom)) return null;
    return { colour: this.cursor.personColor(person), ground: stands(dom) ? nearOf(dom) : 0 };
  }

  colour(person: number): [number, number, number] {
    return this.cursor.personColor(person);
  }

  /** The recording's point the figures are built relative to: under the eye while it is near, else its middle. */
  private origin(f: CameraFrame): Vec3d {
    const g = ecefToGeodetic(WGS84, f.target[0], f.target[1], f.target[2]);
    const w = this.place.frame.world(g[0], g[1], g[2]);
    const near = Number.isFinite(w.x) && Number.isFinite(w.z) && Math.abs(w.x - this.mid[0]) < this.reach && Math.abs(w.z - this.mid[2]) < this.reach;
    return near ? [w.x, w.y, w.z] : this.mid;
  }

  /** Works out everything of a moment. */
  build(v: UnitsView): void {
    const { d, place, units } = this;
    const f = v.camera;
    this.last = v;
    this.cursor.setSession(v.session);
    this.cursor.update(v.time);
    const { shown } = v;
    const live = this.cursor.buildCubes(v.time, true, v.stale, (p) => p !== v.except && (!shown || shown[p] !== 0), endsSoon(d));
    const cubes = live.data;
    const rows = this.cursor.cubeRows;
    const model = this.motion.refine(d, cubes, CUBE_STRIDE, live.count, rows, v.time, v.session, (row) => this.figures.noseOn(d, row));
    const n = this.motion.count;
    const exact = this.motion.exact;
    if (!model) {
      // No curves yet: the boxes' own places.
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) exact[i * 3 + k] = cubes[i * CUBE_STRIDE + k];
    }
    if (this.persons.length < n) {
      const m = Math.max(64, n * 2);
      this.persons = new Int32Array(m);
      this.rows = new Int32Array(m);
      this.at = new Float64Array(m * 3);
      this.heights = new Float32Array(m);
      this.lifts = new Float32Array(m);
    }
    this.count = n;
    this.shift.reset();
    for (let i = 0; i < n; i++) {
      const row = rows[i];
      const p = row >= 0 && d.personId ? d.personId[row] : -1;
      this.persons[i] = p;
      this.rows[i] = row;
      const y = this.settle(p, row, exact[i * 3], exact[i * 3 + 1], exact[i * 3 + 2], v);
      const was = place.height(exact[i * 3 + 1]);
      this.lifts[i] = place.height(y) - was;
      if (v.shots && row >= 0 && stands(this.domain(row))) this.shift.add(exact[i * 3], exact[i * 3 + 2], was, this.lifts[i]);
      exact[i * 3 + 1] = y;
      cubes[i * CUBE_STRIDE + 1] = y;
      place.ecef(exact[i * 3], y, exact[i * 3 + 2], this.at, i * 3);
      this.heights[i] = place.height(y);
    }

    const eye = f.eye;
    const focal = f.pixelScale / v.dpr / units;
    const q = [0, 0, 0];
    let lx = NaN;
    let ly = NaN;
    let lz = NaN;
    let size = 0;
    // Recording units a pixel covers at a point; asked several times running for the same one.
    const pixelSize = (x: number, y: number, z: number): number => {
      if (x !== lx || y !== ly || z !== lz) {
        place.ecef(x, y, z, q);
        size = Math.hypot(q[0] - eye[0], q[1] - eye[1], q[2] - eye[2]) / focal;
        lx = x;
        ly = y;
        lz = z;
      }
      return size;
    };
    const origin = this.origin(f);
    this.figures.build(d, cubes, n, rows, {
      scale: units,
      unknown: this.soldiers ? 'soldier' : 'box',
      minPixels: v.minPixels,
      pixelSize,
      poses: model ? this.motion.poses : undefined,
      posed: model ? this.motion.posed : undefined,
      time: v.time,
      farMode: 0,
      exact,
      origin,
      session: v.session,
    });
    this.shots.clear();
    if (v.shots) {
      const live = { cubes, stride: CUBE_STRIDE, count: n, rows, kinds: this.figures.kindsDrawn };
      const view = { time: v.time, session: v.session, eye: this.eyeIn(f, origin), origin, pixelSize, motion: model, colour: (p: number) => this.cursor.personColor(p), shown };
      this.shots.build(d, this.figures, live, view);
      if (v.misses) this.shots.missed(d, view);
      this.shots.burn(d, this.figures, live, exact, units, view);
      if (v.marks) this.shots.mark(d, this.figures, units, v.marks, view);
      this.shiftBalls(origin);
    }
    this.carry(this.batches(), origin, f);
    this.carryTris(f.eye, origin);
    this.collectDots(f);
  }

  /** Everything drawn as instances: the figures, and the fireballs and smoke. */
  batches(): FigureBatch[] {
    return this.shots.balls.total ? [...this.figures.batches.list, ...this.shots.balls.list] : this.figures.batches.list;
  }

  /** The eye in the recording's coordinates; from where its projection knows nothing, straight above. */
  private eyeIn(f: CameraFrame, origin: Vec3d): Vec3d {
    const g = ecefToGeodetic(WGS84, f.eye[0], f.eye[1], f.eye[2]);
    const w = this.place.frame.world(g[0], g[1], g[2]);
    return Number.isFinite(w.x + w.y + w.z) ? [w.x, w.y, w.z] : [origin[0], this.place.up(g[2]), origin[2]];
  }

  /** The fireballs near the ground go with the units that stand there. */
  private shiftBalls(origin: Vec3d): void {
    const up = this.place.up(1) - this.place.up(0);
    for (const b of this.shots.balls.list)
      for (let i = 0; i < b.count; i++) {
        const o = i * INSTANCE_STRIDE;
        b.data[o + 1] += this.shift.at(origin[0] + b.data[o], origin[2] + b.data[o + 2], this.place.height(origin[1] + b.data[o + 1])) * up;
      }
  }

  /** The tracers' and trails' triangles from the recording's coordinates to the drawing's frame, from the eye. */
  private carryTris(eye: Vec3d, origin: Vec3d): void {
    const { recorded, near, tris } = this.shots;
    const { data, count } = tris;
    const up = this.place.up(1) - this.place.up(0);
    const q = [0, 0, 0];
    for (let i = 0, o = 0; i < count; i++, o += 7) {
      const k = i < near ? 0 : 1;
      const x = data[o] + origin[0] * k;
      const z = data[o + 2] + origin[2] * k;
      const y = data[o + 1] + origin[1] * k;
      this.place.ecef(x, i < recorded ? y + this.shift.at(x, z, this.place.height(y)) * up : y, z, q);
      this.toView(q, eye, data, o);
    }
  }

  /** The up coordinate a unit is drawn at, at a point of its way (the recording's coordinates), whether or not it was in the last build. */
  drawnUp(person: number, row: number, x: number, y: number, z: number, time: number): number {
    return this.last ? this.settle(person, row, x, y, z, { ...this.last, time }) : y;
  }
  private last: UnitsView | null = null;

  /** A unit's up coordinate as drawn: the ground's units on the globe's ground, nothing in the air under it. */
  private settle(p: number, row: number, x: number, y: number, z: number, v: UnitsView): number {
    if (p < 0 || row < 0) return y;
    const dom = this.domain(row);
    const stand = stands(dom);
    if (dom === Domain.Sea || dom === Domain.Sub) return y;
    const h = this.place.height(y);
    let g = 0;
    if (v.heightAt) {
      const o = p * 4;
      const c = this.ground;
      const moved = Math.abs(c[o] - x) + Math.abs(c[o + 1] - z);
      // Looked up again after a step, or after a while; NaN: never yet.
      if (!(moved < 0.1 * this.units && v.now < c[o + 3])) {
        // High over any ground: no need to know it.
        if (!stand && h > FLIES_HIGH) return y;
        const [lat, lon] = this.place.frame.latLon(x, y, z);
        const seen = v.heightAt(lat, lon);
        if (seen === null) return y;
        // Finer ground arriving under one that stands moves it over a few looks, not at once.
        const still = moved < 0.1 * this.units && Number.isFinite(c[o + 2]);
        c[o + 2] = still ? c[o + 2] + (seen - c[o + 2]) * 0.35 : seen;
        c[o] = x;
        c[o + 1] = z;
        c[o + 3] = v.now + (still && Math.abs(seen - c[o + 2]) > 0.02 ? 30 : GROUND_AGAIN_MS + (p % 16) * 20);
      }
      g = c[o + 2];
    }
    if (stand) return this.place.up(onGround(h, g, !v.heightAt, nearOf(dom)));
    let up = h;
    let least = LEAST_UP;
    if ((dom === Domain.Air || dom === Domain.Heli) && h < FLIES_HIGH && this.game?.under(p, v.time, x, z, this.floor)) {
      const f = this.floor;
      up += lowLift(h, f.height, g, f.share);
      // Some stand lower than most: as the recording has it.
      if (f.share === 1) least = Math.max(0.8, Math.min(least, h - f.height));
    }
    return this.place.up(Math.max(up, g + least));
  }

  /** Carries the figures' instances from the recording's coordinates (from `origin`) to the drawing's frame, from the eye. */
  private carry(batches: FigureBatch[], origin: Vec3d, f: CameraFrame): void {
    const g = ecefToGeodetic(WGS84, f.target[0], f.target[1], f.target[2]);
    const { east: E, north: N, up: U } = enuBasis(g[0], g[1]);
    // The drawing's axes: x east, y up, z south.
    const L = [E[0], E[1], E[2], U[0], U[1], U[2], -N[0], -N[1], -N[2]];
    this.basis = L;
    const R = f.rotation;
    const P = f.proj;
    const vp = this.viewProj;
    for (let c = 0; c < 3; c++) {
      const v = [0, 1, 2].map((k) => R[k] * L[c * 3] + R[4 + k] * L[c * 3 + 1] + R[8 + k] * L[c * 3 + 2]);
      for (let k = 0; k < 4; k++) vp[c * 4 + k] = P[k] * v[0] + P[4 + k] * v[1] + P[8 + k] * v[2];
    }
    for (let k = 0; k < 4; k++) vp[12 + k] = P[12 + k];

    const q = [0, 0, 0];
    for (const b of batches) {
      const a = b.data;
      for (let i = 0; i < b.count; i++) {
        const o = i * INSTANCE_STRIDE;
        const x = origin[0] + a[o];
        const z = origin[2] + a[o + 2];
        this.place.ecef(x, origin[1] + a[o + 1], z, q);
        this.toView(q, f.eye, a, o);
        a[o + 3] /= this.units;
        const D = this.place.directions(x, z);
        this.turn(D, a, o + 4);
        // A person's up is up, and its up axis's x holds how it stands (`personRig.ts`).
        if (!(a[o + 8] > STANCE_MARK - 0.5)) this.turn(D, a, o + 8);
      }
    }
  }

  private basis: number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

  /** An earth-centred point in the drawing's frame, from the eye. */
  private toView(q: ArrayLike<number>, eye: Vec3d, out: Float32Array, o: number): void {
    const L = this.basis;
    const x = q[0] - eye[0];
    const y = q[1] - eye[1];
    const z = q[2] - eye[2];
    out[o] = L[0] * x + L[1] * y + L[2] * z;
    out[o + 1] = L[3] * x + L[4] * y + L[5] * z;
    out[o + 2] = L[6] * x + L[7] * y + L[8] * z;
  }

  /** Turns a direction of the recording into the drawing's frame. */
  private turn(D: Float64Array, a: Float32Array, o: number): void {
    const L = this.basis;
    const x = D[0] * a[o] + D[3] * a[o + 1] + D[6] * a[o + 2];
    const y = D[1] * a[o] + D[4] * a[o + 1] + D[7] * a[o + 2];
    const z = D[2] * a[o] + D[5] * a[o + 1] + D[8] * a[o + 2];
    a[o] = L[0] * x + L[1] * y + L[2] * z;
    a[o + 1] = L[3] * x + L[4] * y + L[5] * z;
    a[o + 2] = L[6] * x + L[7] * y + L[8] * z;
  }

  private collectDots(f: CameraFrame): void {
    const { figures } = this;
    const n = figures.restCount + figures.glyphs.count;
    if (this.dots.data.length < n * DOT_STRIDE) this.dots.data = new Float32Array(n * 2 * DOT_STRIDE);
    const out = this.dots.data;
    const q = [0, 0, 0];
    let o = 0;
    const put = (x: number, y: number, z: number, px: number, r: number, g: number, b: number, alpha: number) => {
      this.place.ecef(x, y, z, q);
      this.toView(q, f.eye, out, o);
      out[o + 3] = px;
      out[o + 4] = Math.abs(r);
      out[o + 5] = Math.abs(g);
      out[o + 6] = Math.abs(b);
      out[o + 7] = alpha;
      o += DOT_STRIDE;
    };
    for (let i = 0; i < figures.restCount; i++) {
      const c = figures.rest.subarray(i * CUBE_STRIDE, (i + 1) * CUBE_STRIDE);
      put(c[0], c[1], c[2], 9, c[3], c[4], c[5], 1);
    }
    for (let i = 0; i < figures.glyphs.count; i++) {
      const c = figures.glyphs.data.subarray(i * 16, i * 16 + 16);
      put(c[0], c[1], c[2], Math.min(14, c[3] * 0.6), c[12], c[13], c[14], c[7]);
    }
    this.dots.count = n;
  }

  /** The unit nearest to a pixel (device pixels from the top left) at most `reach` off, -1 for none. */
  hit(f: CameraFrame, x: number, y: number, reach: number): number {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < this.count; i++) {
      const s = this.screen(f, i);
      if (!s) continue;
      const p = this.persons[i];
      // Anywhere on a figure drawn large counts.
      const long = ((this.figures.drawnLength.get(p) ?? 0) * (this.figures.drawnScale.get(p) ?? 1) * f.pixelScale) / s.depth;
      const off = Math.hypot(s.x - x, s.y - y) / Math.max(reach, long * 0.5);
      if (off < 1 && off < bestD) {
        bestD = off;
        best = i;
      }
    }
    return best;
  }

  /** Where a unit is on the screen, device pixels; null behind the eye. */
  screen(f: CameraFrame, i: number): { x: number; y: number; depth: number } | null {
    const dx = this.at[i * 3] - f.eye[0];
    const dy = this.at[i * 3 + 1] - f.eye[1];
    const dz = this.at[i * 3 + 2] - f.eye[2];
    const depth = f.forward[0] * dx + f.forward[1] * dy + f.forward[2] * dz;
    if (depth <= f.near) return null;
    return {
      x: f.width / 2 + ((f.right[0] * dx + f.right[1] * dy + f.right[2] * dz) / depth) * f.pixelScale,
      y: f.height / 2 - ((f.up[0] * dx + f.up[1] * dy + f.up[2] * dz) / depth) * f.pixelScale,
      depth,
    };
  }

  /** A unit's index in the last build, -1 when it is not there now. */
  indexOf(person: number): number {
    for (let i = 0; i < this.count; i++) if (this.persons[i] === person) return i;
    return -1;
  }

  dispose(): void {
    this.figures.release();
  }
}

const nearOf = (dom: number): number => (dom === Domain.Person ? PERSON_NEAR : VEHICLE_NEAR);

/** Whether a kind of thing stands on the ground. */
export const stands = (dom: number): boolean => dom === Domain.Ground || dom === Domain.Person || dom === Domain.Static;
