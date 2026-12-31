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
import { isEffectDomain } from '../figures/symbolClass';
import { playedRange } from '../match/roundPlay';
import { GlFigures } from '../render/webgl2/figures';
import { advanceSpin } from '../render/spinClock';
import { useSessionStore } from '../session/store';
import { useStore } from '../state/store';
import type { Dataset } from '../state/types';
import { geoFrame } from '../world/geoFrame';
import type { CameraFrame } from './camera';
import { EarthUnits, type HeightAt } from './earthUnits';
import { ecefToGeodetic, WGS84 } from './geodesy';
import type { Gl } from './glCommon';
import { PIECE_BEGINS, TRAIL_STRIDE, Trails } from './trails';
import { UnitsGl } from './unitsGl';
import { unitsShown, useGlobeUnits, type Recording } from './unitsStore';

/** Work on the trails in one frame, ms. */
const TRAIL_MS = 3;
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

const inSession = (): boolean => useSessionStore.getState().state !== 'off';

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
  /** The runs of the trails on the GPU, and the stretch of time they cover. */
  private runs: Int32Array = new Int32Array(0);
  private covered: [number, number] = [NaN, NaN];
  /** Which units the charts' picks leave (by person), and the stretch of time picked there. */
  private only: { shown: Uint8Array | null; time: [number, number] | null } = { shown: null, time: null };
  private packAgain = false;
  private packedAt = 0;
  private settleUntil = 0;
  private flat: boolean | null = null;
  private tips = { data: new Float32Array(0), count: 0 };
  private clock = 0;
  private told = 0;
  private toldAt = 0;
  private lastStep = 0;
  private readonly unsub: Array<() => void>;
  private readonly sample = emptySample();

  constructor(
    gl: Gl,
    private readonly dirty: () => void,
  ) {
    this.glUnits = new UnitsGl(gl);
    this.figures = new GlFigures(gl, false, { skins: true, logDepth: true });
    this.gl = gl;
    const main = useStore.getState();
    const u = useGlobeUnits.getState();
    // The match open in the other tabs goes on here, from the same moment.
    const session = main.dataset && main.dataset.sessionLabels.length > 1 ? Math.max(0, main.team.session) : -1;
    const recording = recordingOf(main.dataset, session);
    const at = recording ? Math.max(recording.from, Math.min(recording.to, main.timeline.playhead)) : 0;
    this.clock = this.told = at;
    u.set({ recording, session, at, playing: !!recording && main.timeline.playing, picked: null, follow: false, hover: null, speed: Math.max(0.25, Math.min(60, main.timeline.speed || 1)) });
    if (main.timeline.playing && !inSession()) main.setPlaying(false);
    this.unsub = [
      useStore.subscribe((s, p) => {
        if (s.dataset === p.dataset) return;
        const one = s.dataset && s.dataset.sessionLabels.length > 1 ? Math.max(0, s.team.session) : -1;
        const r = recordingOf(s.dataset, one);
        this.clock = this.told = r?.from ?? 0;
        useGlobeUnits.getState().set({ recording: r, session: one, at: this.clock, playing: false, picked: null, follow: false, hover: null });
      }),
      useGlobeUnits.subscribe((s, p) => {
        if (s.session !== p.session) {
          const r = recordingOf(useStore.getState().dataset, s.session);
          this.clock = this.told = r?.from ?? 0;
          s.set({ recording: r, at: this.clock, picked: null, follow: false, hover: null });
          return;
        }
        if (s.at !== this.told) this.clock = this.told = s.at;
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
    }
    this.d = d;
    this.session = session;
    this.trails = null;
    this.job = null;
    this.runs = new Int32Array(0);
    this.covered = [NaN, NaN];
    this.glUnits.setTrails(new Float32Array(0), 0);
  }

  /** Before drawing. True while more frames are needed. */
  step(f: CameraFrame, dpr: number, now: number, heightAt: HeightAt | null): boolean {
    const s = useGlobeUnits.getState();
    const d = useStore.getState().dataset;
    const dt = Math.min(0.1, Math.max(0, (now - this.lastStep) / 1000));
    this.lastStep = now;
    if (!unitsShown(s) || !d || !geoFrame(d)) return false;
    this.take(d, s.session);
    // The frame's share of the big jobs (motion curves, indexes) begins here: the viewer's own frames rest.
    sliceFrame();
    advanceSpin(dt, s.playing);
    const { from, to } = s.recording!;
    if (s.playing && dt > 0) {
      this.clock = Math.min(to, this.clock + dt * s.speed);
      const done = this.clock >= to;
      if (done || now - this.toldAt > 200) {
        this.toldAt = now;
        this.told = this.clock;
        s.set({ at: this.clock, playing: !done });
      }
    }
    this.clock = Math.max(from, Math.min(to, this.clock));
    this.figures.logC = 1 / Math.log2(f.far + 1);
    this.figures.pump();
    const main = useStore.getState();
    this.units!.build({ time: this.clock, session: s.session, camera: f, dpr, heightAt, now, minPixels: main.team.figurePixels, stale: main.timeline.defaultLifetime, shown: this.only.shown, shots: s.shots });
    const more = this.trail(d, s, now, heightAt);
    return s.playing || more || slicePending() || this.figures.uploading;
  }

  /** The trails: made once, then the stretch of time shown kept on the GPU, and the ground's laid on the ground. */
  private trail(d: Dataset, s: ReturnType<typeof useGlobeUnits.getState>, now: number, heightAt: HeightAt | null): boolean {
    this.tips.count = 0;
    if (s.trail < 0) return false;
    if (!this.trails) {
      const model = MotionModel.of(d, s.session);
      if (!model) return true;
      const u = this.units!;
      this.job ??= Trails.make(model, u.place, s.session, (p) => u.trail(model, p));
      const end = performance.now() + Math.max(1, Math.min(TRAIL_MS, sliceLeft()));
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
    if (!(a >= last[0] && b <= last[1]) || long) {
      // A stretch longer than what shows: played on, nothing goes to the GPU for a while.
      const ahead = s.trail === 0 ? 0 : Math.max(5 * s.speed, (b - a) * 0.25);
      this.covered = [a, s.trail === 0 || b + ahead >= end ? Infinity : b + ahead];
      this.runs = t.runs(this.covered[0], this.covered[1], this.only.shown);
      this.packAgain = true;
      this.packedAt = -Infinity;
      this.settleUntil = now + 4000;
    }
    // Finer ground keeps arriving after a stop; looked at for a while, then left alone.
    let settling = false;
    if (now < this.settleUntil || heightAt) {
      if (t.settle(this.runs, heightAt, now < this.settleUntil ? 1 : 0.4)) {
        this.packAgain = true;
        this.settleUntil = now + 4000;
      }
      settling = now < this.settleUntil;
    }
    if (this.packAgain && now - this.packedAt > 400) {
      this.packAgain = false;
      this.packedAt = now;
      const p = t.pack(this.runs);
      this.glUnits.setTrails(p.data, p.count);
    }
    this.point(t, a);
    return settling || this.packAgain;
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
    s.set(s.picked === p ? { picked: null, follow: false } : { picked: p, follow: s.follow });
    return true;
  }

  /** Where the unit followed is at this frame: latitude, longitude, height; null: none is. */
  followed(now: number): [number, number, number] | null {
    const s = useGlobeUnits.getState();
    const u = this.units;
    if (!unitsShown(s) || !u || !s.follow || s.picked === null || this.session !== s.session) return null;
    const m = MotionModel.of(u.d, s.session);
    if (!m) return null;
    // Where it will be when this frame is drawn, not where the last one had it: else the view trails a frame behind it.
    const t = s.playing ? Math.min(s.recording!.to, this.clock + Math.min(0.1, Math.max(0, (now - this.lastStep) / 1000)) * s.speed) : this.clock;
    if (!m.at(s.picked, t, s.session, this.sample)) return null;
    const { x, y, z } = this.sample;
    const p = [0, 0, 0];
    u.place.ecef(x, y, z, p);
    const g = ecefToGeodetic(WGS84, p[0], p[1], p[2]);
    const i = u.indexOf(s.picked);
    // As much over or under its own height as the last frame drew it: the ground under it changes slowly.
    return [g[0], g[1], g[2] + (i >= 0 ? u.lifts[i] : 0)];
  }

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
    return { units: u?.count ?? 0, figures: u?.figures.placed.length ?? 0, dots: u?.dots.count ?? 0, shots: u?.shots.count ?? 0, trailPoints: this.glUnits.trailPoints, tips: this.tips.count, clock: this.clock, trailBytes: this.trails?.bytes ?? 0 };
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

  named(label: string): number {
    return this.units?.d.personLabels.findIndex((l) => l.includes(label)) ?? -1;
  }

  get idle(): boolean {
    return !this.shown || (!this.figures.uploading && !this.job && !this.packAgain);
  }

  dispose(): void {
    for (const f of this.unsub) f();
    const s = useGlobeUnits.getState();
    // Back in the other tabs the match goes on from here.
    if (!inSession() && this.shown && this.d && this.d === useStore.getState().dataset) {
      const main = useStore.getState();
      if (this.session >= 0 && main.team.session >= 0 && main.team.session !== this.session) main.patchTeam({ session: this.session });
      main.seek(this.clock);
      if (s.playing) main.setPlaying(true);
    }
    s.set({ hover: null, playing: false, follow: false });
    this.units?.dispose();
    this.figures.dispose();
    this.glUnits.dispose();
  }
}
