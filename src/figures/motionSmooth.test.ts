import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { CUBE_STRIDE } from '../data/tracks';
import { retime, RETIME_LEAST } from '../data/retime';
import { MotionRefiner } from './motion';
import { FigureReplay } from './replay';
import { gpuTrackStore } from '../render/gpuTracks/store';
import { emptyPose, evaluateTrack } from '../render/gpuTracks/evaluate';

/**
 * Units move smoothly between their samples in Match replay, in every engine (World of Warships, 2026-12: every
 * ship moved in visible steps a few times a second and now and then flipped round in them).
 *
 * Three causes, each held here on synthetic data:
 * - Bunched stamps: a replay stamps a position packet when it arrived; the steps along the water stay even, the
 *   times come 0.30 s apart then 0.02 s. A curve through those times stops and sprints. `data/retime.ts` evens
 *   the times out from the neighbours' pace; the CPU curve and the GPU tracks (web and native) both use it.
 * - Not seen yet: a ship out of sight fires on the recording player; its first rows are its shots and where they
 *   struck, not where it is. It used to be drawn at those rows, jumping between its guns and its targets.
 * - Shared names (`native/crates/core/src/build.rs`, `data/builder.test.ts`) and fliers' noses (`shipJitter.test.ts`)
 *   are held by their own tests.
 */

const UNIT_M = 15;
const FPS = 60;
/** A frame's position change from the one before, minus the one before that, at most (m): the eye sees more as a step. */
const JERK_M = 0.25;
/** A frame's heading change at most, degrees (30 deg/s: a ship turns a few). */
const TURN_DEG = 0.5;

interface Row {
  p: number;
  t: number;
  x: number;
  z: number;
  yaw: number;
  ev: string;
}

/**
 * A ship at an even 2.6 units/s on a gentle turn, sampled every 0.14 s; every third sample stamped 0.10 s late
 * and the next 0.02 s late (bunched as they arrive). From `firstSeen` on it is seen; before that only its shots
 * (at its guns, off where it is) and their impacts (far off) are in the data.
 */
function ship(p: number, seconds: number, firstSeen = 0): Row[] {
  const rows: Row[] = [];
  let x = 100 * p, z = 0, h = 0.3 * p;
  const dt = 0.01;
  let k = 0;
  for (let s = 0, next = 0; s <= seconds; s += dt) {
    if (s >= next - 1e-9) {
      const late = k % 3 === 1 ? 0.1 : k % 3 === 2 ? 0.02 : 0;
      if (s >= firstSeen) rows.push({ p, t: s + late, x, z, yaw: h, ev: 'position' });
      else if (k % 7 === 0) {
        rows.push({ p, t: s + late, x: x + 0.2, z: z + 0.1, yaw: h, ev: 'shot' });
        rows.push({ p, t: s + late + 0.001, x: x + 300, z: z - 250, yaw: h, ev: 'impact' });
      }
      next += 0.14;
      k++;
    }
    h += (3 * Math.PI * dt) / 180;
    x += Math.sin(h) * 2.6 * dt;
    z -= Math.cos(h) * 2.6 * dt;
  }
  return rows;
}

function dataset(rows: Row[], persons: number): Dataset {
  rows.sort((a, b) => a.t - b.t || a.p - b.p);
  const n = rows.length;
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels };
  };
  return {
    id: `smooth-${n}`,
    name: 'ships',
    count: n,
    px: Float32Array.from(rows, (r) => r.x),
    py: new Float32Array(n),
    pz: Float32Array.from(rows, (r) => r.z),
    time: Float64Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: Array.from({ length: persons }, (_, p) => `s${p}`),
    personShared: null,
    personTeam: Uint16Array.from({ length: persons }, (_, p) => p % 2),
    personSlot: null,
    teamSizes: null,
    sessionId: null,
    lifetime: null,
    yaw: Float32Array.from(rows, (r) => r.yaw),
    pitch: new Float32Array(n),
    metresPerUnit: UNIT_M,
    bounds: { minX: -1e4, minY: -1, minZ: -1e4, maxX: 1e4, maxY: 1, maxZ: 1e4 },
    timeRange: [rows[0].t, rows[n - 1].t],
    attrs: [cat('event', rows.map((r) => r.ev)), cat('type', rows.map(() => 'cruiser'))],
  } as unknown as Dataset;
}

/** The worst frame of a path at 60 fps: position jerk (m) and heading change (deg); `at` null where not drawn. */
function continuity(at: (t: number) => [number, number, number, number] | null, t0: number, t1: number): { jerk: number; turn: number; frames: number } {
  let jerk = 0, turn = 0, frames = 0;
  const h: [number, number, number, number][] = [];
  for (let t = t0; t < t1; t += 1 / FPS) {
    const c = at(t);
    if (!c) {
      h.length = 0;
      continue;
    }
    h.push(c);
    if (h.length > 3) h.shift();
    if (h.length < 2) continue;
    frames++;
    const a = h[h.length - 2], b = h[h.length - 1];
    let dy = b[3] - a[3];
    dy = ((((dy + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
    turn = Math.max(turn, Math.abs((dy * 180) / Math.PI));
    if (h.length === 3) jerk = Math.max(jerk, Math.hypot(...[0, 1, 2].map((i) => (h[2][i] - 2 * h[1][i] + h[0][i]) * UNIT_M)));
  }
  return { jerk, turn, frames };
}

function cpuPath(d: Dataset, p: number): (t: number) => [number, number, number, number] | null {
  const ref = new MotionRefiner();
  const fr = new FigureReplay();
  const cubes = new Float32Array(CUBE_STRIDE);
  const rows = new Int32Array(1);
  return (t) => {
    // The cursor's row: the person's last row at or before the playhead, whatever its event.
    let row = -1;
    for (let r = 0; r < d.count && d.time![r] <= t; r++) if (d.personId![r] === p) row = r;
    if (row < 0) return null;
    rows[0] = row;
    cubes.set([d.px[row], d.py[row], d.pz[row]]);
    cubes[6] = d.yaw![row];
    ref.refine(d, cubes, CUBE_STRIDE, 1, rows, t, -1, (r) => fr.noseOn(d, r));
    if (ref.count === 0) return null;
    return [ref.exact[0], ref.exact[1], ref.exact[2], cubes[6]];
  };
}

describe('smooth motion between samples', () => {
  it('evens out bunched stamps, keeps good and merely rounded ones, never moves the ends', () => {
    const rows = ship(0, 20);
    const d = dataset(rows, 1);
    const idx = Array.from({ length: d.count }, (_, i) => i);
    const out = new Float64Array(d.count);
    const moved = retime(idx, d.count, d.time!, d.px, d.py, d.pz, 1 / UNIT_M, out);
    // The 0.10 s late third of them; those 0.02 s late are under RETIME_LEAST of a step and keep their stamps.
    expect(moved).toBeGreaterThan(d.count / 4);
    // The true times are k * 0.14: every one within 25 ms now; the stamps were up to 100 ms off.
    let worst = 0, was = 0;
    // (Not the first and last two: a sample needs two neighbours each side, and the ends keep their own stamps.)
    for (let k = 2; k < d.count - 3; k++) {
      worst = Math.max(worst, Math.abs(out[k] - k * 0.14));
      was = Math.max(was, Math.abs(d.time![k] - k * 0.14));
    }
    expect(was).toBeGreaterThan(0.09);
    expect(worst).toBeLessThan(0.025);
    expect(out[0]).toBe(d.time![0]);
    expect(out[d.count - 1]).toBe(d.time![d.count - 1]);
    for (let k = 1; k < d.count; k++) expect(out[k]).toBeGreaterThan(out[k - 1]);
    // Stamps only rounded (a few per cent of a step), and a unit speeding up hard: their own times.
    const n = 60;
    const t = Float64Array.from({ length: n }, (_, k) => Math.round((k * 0.25 + 0.01 * Math.sin(k)) * 100) / 100);
    const x = Float32Array.from({ length: n }, (_, k) => 3 * k * 0.25);
    const zero = new Float32Array(n);
    const ids = Array.from({ length: n }, (_, i) => i);
    expect(retime(ids, n, t, x, zero, zero, 1, out)).toBe(0);
    expect(0.01 / 0.25).toBeLessThan(RETIME_LEAST);
    const fast = Float32Array.from({ length: n }, (_, k) => (k * 0.25) ** 3);
    expect(retime(ids, n, Float64Array.from(ids, (k) => k * 0.25), fast, zero, zero, 1, out)).toBe(0);
  });

  it('draws a ship with bunched stamps without steps or turns, on the CPU curve and the GPU tracks', () => {
    const d = dataset(ship(0, 30), 1);
    // The stamps alone: the ship's pace between them swings threefold.
    let lo = Infinity, hi = 0;
    for (let r = 1; r < d.count; r++) {
      const v = Math.hypot(d.px[r] - d.px[r - 1], d.pz[r] - d.pz[r - 1]) / (d.time![r] - d.time![r - 1]);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    expect(hi / lo).toBeGreaterThan(3);
    const cpu = continuity(cpuPath(d, 0), 1, 29);
    expect(cpu.frames).toBeGreaterThan(1500);
    expect(cpu.jerk, JSON.stringify(cpu)).toBeLessThan(JERK_M);
    expect(cpu.turn, JSON.stringify(cpu)).toBeLessThan(TURN_DEG);
    // The GPU tracks: the place shader's CPU twin (web WebGPU / WebGL2 and the native viewport run the same WGSL).
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const pose = emptyPose();
    const gpu = continuity((t) => (evaluateTrack(s, 0, t, 10, pose) ? [pose.x, pose.y, pose.z, Math.atan2(pose.f[0], -pose.f[2])] : null), 1, 29);
    expect(gpu.frames).toBeGreaterThan(1500);
    expect(gpu.jerk, JSON.stringify(gpu)).toBeLessThan(JERK_M);
    expect(gpu.turn, JSON.stringify(gpu)).toBeLessThan(TURN_DEG);
  });

  it('does not draw a ship at its shots and their impacts before it is first seen', () => {
    const d = dataset(ship(0, 20, 8), 1);
    const at = cpuPath(d, 0);
    // Its shots and impacts are in the data from the start: not drawn until its first position.
    expect(d.time![0]).toBeLessThan(1);
    for (const t of [1, 4, 7.9]) expect(at(t)).toBeNull();
    const seen = at(10)!;
    expect(seen).not.toBeNull();
    const c = continuity(at, 8.5, 19);
    expect(c.jerk, JSON.stringify(c)).toBeLessThan(JERK_M);
    // Where its position rows say, never at an impact 300 units off.
    expect(Math.abs(seen[0] - d.px[d.count - 1])).toBeLessThan(40);
  });
});

/**
 * A table with a row a frame and an update only every few of them says which rows repeat the last place (`sample`:
 * `held`, Ready or Not's). Drawn as places, everybody stood and jumped ten times a second, so nobody's legs walked.
 */
describe('rows that repeat the last place because no update came', () => {
  const HZ = 120;
  /** Walks along x at 1.5 m/s, stands from 6 to 9 s, walks on; an update every 80 to 110 ms, none while it stands. */
  const place = (t: number) => 1.5 * Math.min(t, 6) + 1.5 * Math.max(0, t - 9);
  function held(named: boolean): Dataset {
    const rows: (Row & { s: string })[] = [];
    let x = 0, due = 0;
    for (let i = 0; i <= 15 * HZ; i++) {
      const t = i / HZ;
      const news = t >= due && !(t > 6.1 && t < 9);
      if (news) {
        x = place(t);
        due = t + 0.08 + 0.03 * ((i * 7) % 3) / 2;
      }
      rows.push({ p: 0, t, x, z: 0, yaw: 0, ev: 'position', s: news ? 'position' : 'held' });
    }
    const d = dataset(rows, 1);
    d.metresPerUnit = 1;
    const labels = ['position', 'held'];
    if (named) d.attrs.push({ name: 'sample', kind: 'category', data: Uint32Array.from(rows, (r) => labels.indexOf(r.s)), min: 0, max: 1, categories: labels } as AttributeColumn);
    return d;
  }
  /** The slowest and the fastest frame between two times, m/s. */
  function speeds(d: Dataset, from: number, to: number): [number, number] {
    const at = cpuPath(d, 0);
    let lo = Infinity, hi = 0, last = at(from)![0];
    for (let t = from + 1 / FPS; t <= to; t += 1 / FPS) {
      const x = at(t)![0], v = (x - last) * FPS;
      last = x;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    return [lo, hi];
  }

  it('walks evenly between the updates', () => {
    const [lo, hi] = speeds(held(true), 1, 5);
    expect(lo).toBeGreaterThan(1.2);
    expect(hi).toBeLessThan(1.8);
  });

  it('the same rows without the word do stand and jump (what the test must notice)', () => {
    expect(speeds(held(false), 1, 5)[0]).toBeLessThan(0.3);
  });

  it('stands while it stands, and moves on from there', () => {
    const d = held(true);
    const [lo, hi] = speeds(d, 6.6, 8.6);
    expect(Math.max(Math.abs(lo), Math.abs(hi))).toBeLessThan(0.05);
    const at = cpuPath(d, 0);
    expect(at(8.8)![0]).toBeCloseTo(9, 1);
    expect(at(12)![0]).toBeCloseTo(place(12), 0);
  });
});
