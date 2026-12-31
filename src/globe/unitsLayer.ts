/**
 * The loaded recording on the globe, frame by frame: its clock, its figures
 * with their trails, the names, and the unit the camera goes along with. What
 * is where is worked out in `earthUnits.ts` and `trails.ts`; the settings are
 * `unitsStore.ts`.
 *
 * The clock is the globe's own, handed over from the main timeline when the
 * tab opens and back when it closes: the viewer under the globe would
 * otherwise draw the same match a second time. In a session that match is
 * everybody's: it plays on, and only this globe goes its own way.
 */

import { sliceFrame, sliceLeft, slicePending } from '../data/slices';
import { emptySample, MotionModel } from '../figures/motion';
import { Domain, isEffectDomain } from '../figures/symbolClass';
import { playedRange } from '../match/roundPlay';
import { warmReplay } from '../ui/replay/prefetch';
import { GlFigures } from '../render/webgl2/figures';
import type { Vec3 } from '../race/geometry';
import { advanceSpin } from '../render/spinClock';
import { axesOfTrack } from '../render/tactical';
import { useNearMiss } from '../state/nearMissStore';
import { useReplayStore } from '../state/replayStore';
import { useStore } from '../state/store';
import type { Dataset } from '../state/types';
import { geoFrame } from '../world/geoFrame';
import type { CameraFrame } from './camera';
import { EarthUnits, type HeightAt } from './earthUnits';
import { atOther, inside, type UnitPose } from './followView';
import { ecefToGeodetic, WGS84, type Vec3d } from './geodesy';
import { GameGround } from './gameGround';
import type { Gl } from './glCommon';
import { PIECE_BEGINS, TRAIL_STRIDE, Trails } from './trails';
import { UnitsGl } from './unitsGl';
import { unitsClock, unitsShown, useGlobeUnits, type Recording } from './unitsStore';

/** Work on the trails in one frame, ms. */
const TRAIL_MS = 3;
/** The same while nothing moves: no frame can be seen to be late. */
const RESTING_MS = 9;
/** Points of trails that go to the GPU in one frame, at most: 2.3 MB. */
const POINTS_A_FRAME = 1 << 16;
const LABELS = 40;

/** What the globe can show of the loaded data: units in time at places on the earth. */
export function recordingOf(d: Dataset | null, session: number): Recording | null {
  if (!d || !d.time || !d.personId || d.count < 2 || !d.personLabels.length) return null;
  const frame = geoFrame(d);
  if (!frame) return null;
  const [from, to] = playedRange(d, 'team', session);
  if (!(to > from)) return null;
  const b = d.bounds;
  let s = 90;
  let w = 180;
  let n = -90;
  let e = -180;
  for (const x of [b.minX, b.maxX]) {
    for (const z of [b.minZ, b.maxZ]) {
      const [la, lo] = frame.latLon(x, b.minY, z);
      if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
      s = Math.min(s, la);
      n = Math.max(n, la);
      w = Math.min(w, lo);
      e = Math.max(e, lo);
    }
  }
  return { name: d.name, from, to, matches: d.sessionLabels.length > 1 ? d.sessionLabels : [], box: [s, w, n, e] };
}

export interface UnitLabel {
  text: string;
  x: number;
  y: number;
  box: [number, number, number, number];
  colour: string;
  strong: boolean;
}

export class UnitsLayer {
  private readonly glUnits: UnitsGl;
  private readonly figures: GlFigures;
  private units: EarthUnits | null = null;
  private d: Dataset | null = null;
  private session = -2;
  private trails: Trails | null = null;
  private job: Generator<void, Trails, void> | null = null;
  private stopWarming: () => void = () => undefined;
  private groundJob: Generator<void, GameGround, void> | null = null;
  /** The runs of the trails on the GPU, and the stretch of time they cover. */
  private runs: Int32Array = new Int32Array(0);
  private covered: [number, number] = [NaN, NaN];
  /** Which units the charts' picks leave (by person), and the stretch of time picked there. */
  private only: { shown: Uint8Array | null; time: [number, number] | null } = { shown: null, time: null };
  /** Where the runs go on the GPU, and how many of their points are there. */
  private places: Int32Array = new Int32Array(1);
  private sent = 0;
  private settleUntil = 0;
  private flat: boolean | null = null;
  private tips = { data: new Float32Array(0), count: 0 };
  private get clock(): number {
    return unitsClock.time;
  }
  private set clock(t: number) {
    unitsClock.time = t;
  }
  private toldAt = 0;
  private lastStep = 0;
  private eye = [0, 0, 0];
  /** How long this frame may work on the trails, ms. */
  private share: () => number = () => 1;
  private readonly unsub: Array<() => void>;
  private readonly sample = emptySample();

  constructor(
    gl: Gl,
    private readonly dirty: () => void,
  ) {
    this.glUnits = new UnitsGl(gl);
    this.figures = new GlFigures(gl, false, { skins: true, poses: true, logDepth: true });
    this.gl = gl;
    const main = useStore.getState();
    const u = useGlobeUnits.getState();
    // The match open in the other tabs goes on here, from the same moment.
    // Others of a shared session are here already: from their moment.
    const held = unitsClock.held();
    const count = main.dataset?.sessionLabels.length ?? 0;
    const session = count <= 1 ? -1 : held && u.session >= 0 && u.session < count ? u.session : Math.max(0, main.team.session);
    const recording = recordingOf(main.dataset, session);
    if (held) u.set({ recording, session, picked: null, target: null, follow: false, hover: null });
    else {
      const at = recording ? Math.max(recording.from, Math.min(recording.to, main.timeline.playhead)) : 0;
      this.clock = unitsClock.told = at;
      u.set({ recording, session, at, playing: !!recording && main.timeline.playing, picked: null, target: null, follow: false, hover: null, speed: Math.max(0.25, Math.min(60, main.timeline.speed || 1)) });
    }
    if (main.timeline.playing && !unitsClock.apart()) main.setPlaying(false);
    this.unsub = [
      useStore.subscribe((s, p) => {
        if (s.dataset === p.dataset) return;
        const one = s.dataset && s.dataset.sessionLabels.length > 1 ? Math.max(0, s.team.session) : -1;
        const r = recordingOf(s.dataset, one);
        // The same recording read again, or come late in a shared session: its clock stays.
        if (unitsClock.held()) return useGlobeUnits.getState().set({ recording: r, session: one, picked: null, target: null, follow: false, hover: null });
        this.clock = unitsClock.told = r?.from ?? 0;
        unitsClock.seeks++;
        useGlobeUnits.getState().set({ recording: r, session: one, at: this.clock, playing: false, picked: null, target: null, follow: false, hover: null });
      }),
      useGlobeUnits.subscribe((s, p) => {
        if (s.session !== p.session) {
          const r = recordingOf(useStore.getState().dataset, s.session);
          this.clock = unitsClock.told = r?.from ?? 0;
          unitsClock.seeks++;
          s.set({ recording: r, at: this.clock, picked: null, target: null, follow: false, hover: null });
          return;
        }
        if (s.hover !== p.hover && s.at === p.at && s.playing === p.playing) return;
        this.dirty();
      }),
    ];
  }
  private readonly gl: Gl;

  get shown(): boolean {
    return unitsShown(useGlobeUnits.getState());
  }

  /** Shows only some of the units, and of their ways only a stretch of time; null: all. */
  keep(shown: Uint8Array | null, time: [number, number] | null): void {
    const o = this.only;
    if (o.shown === shown && o.time?.[0] === time?.[0] && o.time?.[1] === time?.[1]) return;
    this.only = { shown, time };
    this.covered = [NaN, NaN];
    this.dirty();
  }

  /** The units and trails of the data and match shown. */
  private take(d: Dataset, session: number): void {
    if (this.d === d && this.session === session && this.units) return;
    if (this.d !== d) {
      this.units?.dispose();
      this.figures.release();
      this.units = new EarthUnits(d, geoFrame(d)!);
      this.groundJob = null;
      // Its figures, aims, hits and fires made while the view rests: each made in the frame it is first drawn in holds that frame.
      const { figures } = this.units;
      this.stopWarming();
      this.stopWarming = warmReplay({ warmFigures: (x) => figures.warm(x), placesOnGpu: () => false }, d, session, []);
    }
    this.d = d;
    this.session = session;
    this.trails = null;
    this.tips.count = 0;
    this.job = null;
    this.runs = new Int32Array(0);
    this.covered = [NaN, NaN];
    this.places = new Int32Array(1);
    this.sent = 0;
    this.glUnits.noTrails();
  }

  /** The session's clock at this frame, read once for all of it: read twice, a unit and the camera on it are a moment apart. Null: none. */
  private sessionTime(now: number, speed: number): number | null {
    if (this.read.at !== now) {
      const t = unitsClock.session?.() ?? null;
      this.read = { at: now, t: t === null ? null : t + (Math.min(0, now - performance.now()) / 1000) * speed };
    }
    return this.read.t;
  }
  private read: { at: number; t: number | null } = { at: -1, t: null };

  /** Before drawing. True while more frames are needed. */
  step(f: CameraFrame, dpr: number, now: number, heightAt: HeightAt | null): boolean {
    const s = useGlobeUnits.getState();
    const d = useStore.getState().dataset;
    const dt = Math.min(0.1, Math.max(0, (now - this.lastStep) / 1000));
    this.lastStep = now;
    const still = !s.playing && this.eye.every((v, i) => v === f.eye[i]);
    this.eye = [f.eye[0], f.eye[1], f.eye[2]];
    if (!unitsShown(s) || !d || !geoFrame(d)) return false;
    this.take(d, s.session);
    // The frame's share of the big jobs (motion curves, indexes) begins here: the viewer's own frames rest.
    sliceFrame();
    this.share = () => (still ? RESTING_MS : Math.max(1, Math.min(TRAIL_MS, sliceLeft())));
    advanceSpin(dt, s.playing);
    const { from, to } = s.recording!;
    if (s.playing && dt > 0) {
      this.clock = Math.min(to, this.sessionTime(now, s.speed) ?? this.clock + dt * s.speed);
      const done = this.clock >= to;
      if (done || now - this.toldAt > 200) {
        this.toldAt = now;
        unitsClock.told = this.clock;
        s.set({ at: this.clock, playing: !done });
      }
    }
    this.clock = Math.max(from, Math.min(to, this.clock));
    this.figures.logC = 1 / Math.log2(f.far + 1);
    this.figures.pump();
    const main = useStore.getState();
    const { team } = main;
    const marks = team.hitMarks ? { seconds: team.hitMarkSeconds > 0 ? team.hitMarkSeconds : Infinity, float: team.hitMarkFloat, hide: team.hitMarkHide | 0, scale: team.hitMarkScale } : null;
    this.units!.build({ time: this.clock, session: s.session, camera: f, dpr, heightAt, now, minPixels: team.figurePixels, stale: main.timeline.defaultLifetime, shown: this.only.shown, shots: s.shots, misses: useNearMiss.getState().matchMarks, marks, except: s.follow && s.picked !== null && inside(useReplayStore.getState().followMode) ? s.picked : undefined });
    const more = this.gameGround(d) || this.trail(d, s, now, heightAt);
    return s.playing || more || this.units!.shots.pending || slicePending() || this.figures.uploading;
  }

  /** Where the game's ground is under low flights, made once per recording. True while it is worked out. */
  private gameGround(d: Dataset): boolean {
    const u = this.units!;
    if (u.game) return false;
    const model = MotionModel.of(d);
    if (!model) return !MotionModel.ready(d);
    this.groundJob ??= GameGround.make(model, u.place, (p) => u.domain(model.knots[model.start[p]]));
    const end = performance.now() + this.share();
    do {
      const r = this.groundJob.next();
      if (r.done) {
        u.game = r.value;
        this.groundJob = null;
        return true;
      }
    } while (performance.now() < end);
    return true;
  }

  /** The trails: made once, then the stretch of time shown kept on the GPU, and the ground's laid on the ground. */
  private trail(d: Dataset, s: ReturnType<typeof useGlobeUnits.getState>, now: number, heightAt: HeightAt | null): boolean {
    this.tips.count = 0;
    if (s.trail < 0) return false;
    if (!this.trails) {
      const model = MotionModel.of(d, s.session);
      if (!model) return true;
      const u = this.units!;
      this.job ??= Trails.make(model, u.place, s.session, (p) => u.trail(model, p), u.game);
      const end = performance.now() + this.share();
      do {
        const r = this.job.next();
        if (r.done) {
          this.trails = r.value;
          this.job = null;
          break;
        }
      } while (performance.now() < end);
      if (!this.trails) return true;
    }
    const t = this.trails;
    const [a, b] = this.span(s);
    const last = this.covered;
    const flat = heightAt === null;
    if (flat !== this.flat) {
      this.flat = flat;
      this.settleUntil = now + 4000;
    }
    const end = s.recording!.to;
    const long = s.trail > 0 && Math.min(last[1], end) - last[0] > 3 * (b - a) + 60 * s.speed;
    // Asked for in good time: long trails take some frames to go over, those before are drawn meanwhile.
    const early = last[1] < Infinity ? (last[1] - last[0] - (b - a)) * 0.25 : 0;
    if (!(a >= last[0] && b <= last[1] - early) || long) {
      // A stretch longer than what shows: played on, nothing goes to the GPU for a while.
      const ahead = s.trail === 0 ? 0 : Math.max(5 * s.speed, (b - a) * 0.25);
      this.covered = [a, s.trail === 0 || b + ahead >= end ? Infinity : b + ahead];
      this.runs = t.runs(this.covered[0], this.covered[1], this.only.shown);
      this.places = t.places(this.runs);
      this.sent = 0;
      t.moved.length = 0;
      this.glUnits.newTrails(this.places[this.places.length - 1]);
      this.settleUntil = now + 4000;
    }
    const all = this.places[this.places.length - 1];
    if (this.sent < all) {
      const to = Math.min(all, this.sent + POINTS_A_FRAME);
      this.glUnits.putTrails(this.sent, t.packed(this.runs, this.places, this.sent, to));
      this.sent = to;
      if (to === all) this.glUnits.showTrails(all);
    } else if (!all) this.glUnits.noTrails();
    // Finer ground keeps arriving after a stop; looked at for a while, then left alone.
    let settling = false;
    if (this.sent === all && (now < this.settleUntil || heightAt)) {
      if (t.settle(this.runs, heightAt, now < this.settleUntil ? 1 : 0.4)) {
        this.settleUntil = now + 4000;
        // It goes from run to run, so what it moved lies close together: one stretch, or two where it began again.
        const put = (from: number, to: number) => this.glUnits.putTrails(from, t.packed(this.runs, this.places, from, to), true);
        let [from, to] = [Infinity, 0];
        for (let i = 0; i < t.moved.length; i += 3) {
          const at = this.places[t.moved[i] / 2] - this.runs[t.moved[i]];
          if (at + t.moved[i + 1] < to) {
            put(from, to);
            from = Infinity;
          }
          from = Math.min(from, at + t.moved[i + 1]);
          to = at + t.moved[i + 2];
        }
        put(from, to);
        t.moved.length = 0;
      }
      settling = now < this.settleUntil;
    }
    this.point(t, a);
    return settling || this.sent < all;
  }

  private span(s: ReturnType<typeof useGlobeUnits.getState>): [number, number] {
    // A stretch picked in a chart: that part of every way, wherever the clock is.
    if (this.only.time) return [Math.max(s.recording!.from, this.only.time[0]), Math.min(s.recording!.to, this.only.time[1])];
    return [s.trail === 0 ? s.recording!.from : this.clock - s.trail, this.clock];
  }

  /** The last piece of each trail, up to where its unit is now. */
  private point(t: Trails, from: number): void {
    const u = this.units!;
    const S = TRAIL_STRIDE;
    if (this.only.time && !(this.clock >= this.only.time[0] && this.clock <= this.only.time[1])) return;
    if (this.tips.data.length < u.count * 2 * S) this.tips.data = new Float32Array(u.count * 3 * S);
    const out = this.tips.data;
    const words = new Uint32Array(out.buffer);
    const src = new Uint32Array(t.data.buffer);
    let n = 0;
    for (let i = 0; i < u.count; i++) {
      const p = u.persons[i];
      if (p < 0 || t.starts[p] === t.starts[p + 1]) continue;
      const k = t.pointAt(p, this.clock);
      if (k < 0 || !t.goesOn(p, k) || t.time(k + 1) < from) continue;
      const o = n * 2 * S;
      words.set(src.subarray(k * S, (k + 1) * S), o);
      const b = o + S;
      for (let c = 0; c < 3; c++) {
        out[b + c] = u.at[i * 3 + c];
        out[b + 3 + c] = u.at[i * 3 + c] - out[b + c];
      }
      out[b + 6] = this.clock;
      out[b + 7] = 0;
      words[b + 8] = (src[k * S + 8] & ~PIECE_BEGINS) >>> 0;
      n++;
    }
    this.tips.count = n;
  }

  draw(f: CameraFrame, dpr: number): void {
    const s = useGlobeUnits.getState();
    const u = this.units;
    if (!unitsShown(s) || !u) return;
    const gl = this.gl;
    const batches = u.batches();
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    this.figures.draw(batches, u.viewProj, [0, 0, 0], null, 1);
    if (s.trail >= 0) this.glUnits.drawTrails(f, this.span(s), this.tips, 2.4 * dpr);
    this.glUnits.drawShots(f, u.viewProj, u.shots.tris);
    this.figures.draw(batches, u.viewProj, [0, 0, 0], null, 2);
    this.glUnits.drawDots(f, u.viewProj, u.dots, dpr);
  }

  /** What is under a pixel (CSS pixels of the view, `k` device pixels each). True when a unit is. */
  hover(f: CameraFrame, x: number, y: number, k: number): boolean {
    const s = useGlobeUnits.getState();
    const u = this.units;
    const i = unitsShown(s) && u ? u.hit(f, x * k, y * k, 14 * k) : -1;
    if (i < 0 || this.behind(f, i)) {
      if (s.hover) s.set({ hover: null });
      return false;
    }
    s.set({ hover: { x, y, ...this.about(i) } });
    return true;
  }

  /** Whether the earth itself is in front of a unit. */
  private behind(f: CameraFrame, i: number): boolean {
    const at = this.units!.at;
    const e = f.eye;
    const sq = WGS84.a / WGS84.b;
    const d = [at[i * 3] - e[0], at[i * 3 + 1] - e[1], (at[i * 3 + 2] - e[2]) * sq];
    const ez = e[2] * sq;
    const dd = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
    const t = -(e[0] * d[0] + e[1] * d[1] + ez * d[2]) / dd;
    return t > 0 && t < 1 && (e[0] + d[0] * t) ** 2 + (e[1] + d[1] * t) ** 2 + (ez + d[2] * t) ** 2 < (WGS84.a - 4000) ** 2;
  }

  private about(i: number): { person: number; name: string; type: string; height: number; speed: number } {
    const u = this.units!;
    const person = u.persons[i];
    const row = u.rows[i];
    const name = (person >= 0 && u.d.personLabels[person]) || '';
    const type = row >= 0 ? u.figures.typeText(u.d, row).split('+').filter(Boolean).join(' · ') : '';
    const m = MotionModel.of(u.d, this.session);
    const v = this.sample;
    const known = !!m && person >= 0 && m.at(person, this.clock, this.session, v);
    return { person, name: name || type, type: type === name ? '' : type, height: u.heights[i], speed: known ? Math.hypot(v.vx, v.vy, v.vz) / u.units : NaN };
  }

  leave(): void {
    if (useGlobeUnits.getState().hover) useGlobeUnits.getState().set({ hover: null });
  }

  /** A click: picks the unit there, or lets the picked one go. True when it was for the units. */
  click(f: CameraFrame, x: number, y: number, k: number): boolean {
    const s = useGlobeUnits.getState();
    const u = this.units;
    const i = unitsShown(s) && u ? u.hit(f, x * k, y * k, 14 * k) : -1;
    const p = i >= 0 && !this.behind(f, i) ? u!.persons[i] : -1;
    if (p < 0) return false;
    // A view that looks at a second unit: the click says which.
    if (s.follow && s.picked !== null && p !== s.picked && atOther(useReplayStore.getState().followMode)) {
      s.set({ target: s.target === p ? null : p });
      return true;
    }
    s.set(s.picked === p ? { picked: null, target: null, follow: false } : { picked: p, follow: s.follow });
    return true;
  }

  /** The unit followed at this frame, and the one looked at with it (`FollowView`); null: none is. */
  followed(now: number): { unit: UnitPose; other: Vec3d | null } | null {
    const s = useGlobeUnits.getState();
    const u = this.units;
    if (!unitsShown(s) || !u || !s.follow || s.picked === null || this.session !== s.session) return null;
    const m = MotionModel.of(u.d, s.session);
    if (!m) return null;
    // Where it will be when this frame is drawn, not where the last one had it: else the view trails a frame behind it.
    const t = s.playing ? Math.min(s.recording!.to, this.sessionTime(now, s.speed) ?? this.clock + Math.min(0.1, Math.max(0, (now - this.lastStep) / 1000)) * s.speed) : this.clock;
    const unit = this.poseAt(u, m, s.picked, t, s.session);
    if (!unit) return null;
    const other = s.target === null || s.target === s.picked ? null : this.poseAt(u, m, s.target, t, s.session);
    return { unit, other: other && other.at };
  }

  /** A unit on the earth at a moment, on the ground as it is drawn, and which way it points. */
  private poseAt(u: EarthUnits, m: MotionModel, person: number, t: number, session: number): UnitPose | null {
    const v = this.sample;
    if (!m.at(person, t, session, v)) return null;
    const { x, z } = v;
    const row = m.knots[m.knotAt(person, t)];
    const y = u.drawnUp(person, row, x, v.y, z, t);
    const at: Vec3d = [0, 0, 0];
    u.place.ecef(x, y, z, at);
    let fwd: Vec3 | null = null;
    let up: Vec3 = [0, 1, 0];
    if (v.hasAttitude) ({ fwd, up } = axesOfTrack({ person, row, x, y, z, yaw: 0, q: v.q }));
    else {
      // The way it goes; standing, the way it last went.
      const l = Math.hypot(v.vx, v.vy, v.vz);
      if (l > 0.3 * u.units) this.went.set(person, [v.vx / l, v.vy / l, v.vz / l]);
      fwd = this.went.get(person) ?? [1, 0, 0];
      up = axesOfTrack({ person, row, x, y, z, yaw: Math.atan2(fwd[0], -fwd[2]), pitch: Math.asin(Math.max(-1, Math.min(1, fwd[1]))) }).up;
    }
    const D = u.place.directions(x, z);
    const turn = (a: Vec3): Vec3d => [0, 1, 2].map((k) => D[k] * a[0] + D[3 + k] * a[1] + D[6 + k] * a[2]) as Vec3d;
    return { person, at, fwd: turn(fwd), up: turn(up), eyeUp: u.domain(row) === Domain.Person ? 1.6 : 0.5 };
  }
  private readonly went = new Map<number, Vec3>();

  /** The names to write, nearest first, none over another or over `taken`. */
  labels(f: CameraFrame, dpr: number, measure: (text: string, strong: boolean) => number, taken: ReadonlyArray<[number, number, number, number]>): UnitLabel[] {
    const s = useGlobeUnits.getState();
    const u = this.units;
    if (!unitsShown(s) || !u) return [];
    const near: Array<{ i: number; x: number; y: number; d: number; strong: boolean }> = [];
    for (let i = 0; i < u.count; i++) {
      const p = u.persons[i];
      const strong = p >= 0 && (p === s.picked || p === s.hover?.person);
      if ((!s.names && !strong) || p < 0 || !u.d.personLabels[p]) continue;
      // A shell in the air has no name worth a sign.
      if (!strong && u.rows[i] >= 0 && isEffectDomain(u.domain(u.rows[i]))) continue;
      const q = u.screen(f, i);
      if (!q || q.x < 0 || q.y < 0 || q.x > f.width || q.y > f.height) continue;
      near.push({ i, x: q.x / dpr, y: q.y / dpr, d: q.depth, strong });
    }
    near.sort((a, b) => Number(b.strong) - Number(a.strong) || a.d - b.d);
    const boxes = [...taken];
    const out: UnitLabel[] = [];
    for (const n of near) {
      if (out.length >= LABELS) break;
      if (this.behind(f, n.i)) continue;
      const name = u.d.personLabels[u.persons[n.i]];
      const text = name.length > 28 ? `${name.slice(0, 27)}…` : name;
      const w = measure(text, n.strong) + 6;
      const y = n.y - 16;
      const box: UnitLabel['box'] = [n.x - w / 2, y - 14, n.x + w / 2, y + 2];
      if (!n.strong && boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      boxes.push(box);
      // Towards white, so a dark side's names can be read over a dark sea.
      const c = u.colour(u.persons[n.i]).map((v) => Math.round((0.55 + 0.45 * v) * 255));
      out.push({ text, x: n.x, y, box, colour: `rgb(${c[0]},${c[1]},${c[2]})`, strong: n.strong });
    }
    return out;
  }

  /** What the last frame drew, for the probes. */
  get stats(): Record<string, number> {
    const u = this.units;
    return { units: u?.count ?? 0, figures: u?.figures.placed.length ?? 0, dots: u?.dots.count ?? 0, shots: u?.shots.count ?? 0, marks: u?.shots.marked ?? 0, trailPoints: this.glUnits.trailPoints, tips: this.tips.count, clock: this.clock, trailBytes: this.trails?.bytes ?? 0 };
  }

  /** A unit as drawn, for the probes: its place, and where it is on the screen as shares of it. */
  whereIs(person: number): [number, number, number] | null {
    const i = this.units?.indexOf(person) ?? -1;
    return i < 0 ? null : (ecefToGeodetic(WGS84, this.units!.at[i * 3], this.units!.at[i * 3 + 1], this.units!.at[i * 3 + 2]) as [number, number, number]);
  }

  onScreen(f: CameraFrame, person: number): { x: number; y: number } | null {
    const i = this.units?.indexOf(person) ?? -1;
    const s = i < 0 ? null : this.units!.screen(f, i);
    return s && { x: s.x / f.width, y: s.y / f.height };
  }

  /** Every unit of the last frame, for the probes. */
  every(): Array<{ person: number; name: string; domain: number; at: [number, number, number]; lift: number; speed: number }> {
    const u = this.units;
    if (!u) return [];
    return Array.from({ length: u.count }, (_, i) => {
      const about = this.about(i);
      return { person: about.person, name: about.name, domain: u.rows[i] >= 0 ? u.domain(u.rows[i]) : 0, at: this.whereIs(about.person) ?? [NaN, NaN, NaN], lift: u.lifts[i], speed: about.speed };
    });
  }

  named(label: string): number {
    return this.units?.d.personLabels.findIndex((l) => l.includes(label)) ?? -1;
  }

  get idle(): boolean {
    return !this.shown || (!this.figures.uploading && !this.job && !this.groundJob && this.sent >= this.places[this.places.length - 1]);
  }

  dispose(): void {
    for (const f of this.unsub) f();
    this.stopWarming();
    const s = useGlobeUnits.getState();
    // Back in the other tabs the match goes on from here.
    if (!unitsClock.apart() && this.shown && this.d && this.d === useStore.getState().dataset) {
      const main = useStore.getState();
      if (this.session >= 0 && main.team.session >= 0 && main.team.session !== this.session) main.patchTeam({ session: this.session });
      main.seek(this.clock);
      if (s.playing) main.setPlaying(true);
    }
    s.set({ hover: null, follow: false, ...(unitsClock.apart() ? {} : { playing: false }) });
    this.units?.dispose();
    this.figures.dispose();
    this.glUnits.dispose();
  }
}
