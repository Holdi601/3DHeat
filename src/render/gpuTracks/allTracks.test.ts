import { describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { gpuTrackStore } from './store';
import { emptyPose, evaluateTrack } from './evaluate';
import { AllTracks, EXACT_PER_FRAME, MIN_PERIOD, type LiveTrack } from './allTracks';

/** `n` units walking circles at 16 Hz for `seconds`, each starting a little later than the one before. */
function walkers(n: number, seconds: number): Dataset {
  const hz = 16;
  const steps = seconds * hz;
  const count = n * steps;
  const px = new Float32Array(count);
  const py = new Float32Array(count);
  const pz = new Float32Array(count);
  const time = new Float32Array(count);
  const pid = new Uint32Array(count);
  let r = 0;
  for (let k = 0; k < steps; k++) {
    for (let p = 0; p < n; p++) {
      const t = k / hz + (p % 5) * 0.1;
      const a = t * 0.3 + p;
      px[r] = 2500 + Math.cos(a) * (200 + (p % 50) * 30);
      pz[r] = 2500 + Math.sin(a) * (200 + (p % 50) * 30);
      py[r] = (p % 3) * 128;
      time[r] = t;
      pid[r] = p;
      r++;
    }
  }
  return {
    id: 'w',
    name: 'w',
    count,
    px,
    py,
    pz,
    time,
    personId: pid,
    personLabels: Array.from({ length: n }, (_, p) => `u${p}`),
    personShared: null,
    personTeam: null,
    personSlot: null,
    teamSizes: null,
    sessionId: null,
    lifetime: null,
    yaw: null,
    pitch: null,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 5000, maxY: 400, maxZ: 5000 },
    timeRange: [0, seconds],
    attrs: [],
  } as unknown as Dataset;
}

describe('every unit on the CPU while the GPU places the figures', () => {
  /** Frames from `t0` at 60 a second until every unit has had its turn; the last frame's records. */
  function settle(all: AllTracks, s: ReturnType<typeof gpuTrackStore>, t0: number, frames = MIN_PERIOD): { out: LiveTrack[]; t: number } {
    let out: LiveTrack[] = [];
    let t = t0;
    for (let f = 0; f < frames; f++) {
      t = t0 + f / 60;
      out = [];
      all.collect(s!, t, 2, null, new Set(), out);
    }
    return { out, t };
  }

  it('places every unit within a few frames, on the compute pass\'s curve', () => {
    const d = walkers(60, 20);
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const all = new AllTracks();
    const pose = emptyPose();
    // Forward, a jump back, a jump forward, before some units start, after all ended.
    for (const t0 of [0.05, 1, 7.5, 2, 19.9, 0.12, 30]) {
      const { out, t } = settle(all, s, t0);
      const earlier = emptyPose();
      for (let i = 0; i < s.tracks; i++) {
        const now = evaluateTrack(s, i, t, 2, pose);
        const r = out.find((o) => o.person === s.personOf[i]);
        // A unit there for the whole period has had its turn while there: placed. (One that came or went within
        // it does so at its next turn.)
        if (now && evaluateTrack(s, i, t - MIN_PERIOD / 60, 2, earlier)) expect(r).toBeDefined();
        if (!now && !evaluateTrack(s, i, t - MIN_PERIOD / 60, 2, earlier)) expect(r).toBeUndefined();
        if (!now || !r) continue;
        // Along its velocity for at most MIN_PERIOD - 1 frames (an eighth of a second): off its curve by half its
        // acceleration times that squared - here up to 500 m/s on circles of 200 to 1,700 m (up to 45 g), a metre at
        // most; a car or a soldier, centimetres. A unit whose label is drawn is placed exactly (below).
        expect(Math.hypot(r.x - pose.x, r.y - pose.y, r.z - pose.z)).toBeLessThan(1.2);
      }
      expect(all.count).toBe(out.length);
    }
  });

  it('places a unit asked for exactly where the compute pass does', () => {
    const d = walkers(60, 20);
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const all = new AllTracks();
    const pose = emptyPose();
    settle(all, s, 3);
    for (let f = 0; f < 10; f++) {
      const t = 4 + f / 60;
      for (let i = 0; i < s.tracks; i += 7) all.exactly(s.personOf[i]);
      const out: LiveTrack[] = [];
      all.collect(s, t, 2, null, new Set(), out);
      for (let i = 0; i < s.tracks; i += 7) {
        expect(evaluateTrack(s, i, t, 2, pose)).toBe(true);
        const r = out.find((o) => o.person === s.personOf[i])!;
        expect([r.x, r.y, r.z]).toEqual([pose.x, pose.y, pose.z]);
      }
    }
  });

  it('after a jump has every unit of a mission in that very frame, none at its old place', () => {
    const d = walkers(60, 20);
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const all = new AllTracks();
    const pose = emptyPose();
    settle(all, s, 10);
    const out: LiveTrack[] = [];
    all.collect(s, 2, 2, null, new Set(), out);
    // (An eighth of them, before: a paused replay drew one frame after a seek, and most units had no label.)
    expect(out.length).toBe(60);
    expect(all.exact).toBe(out.length);
    for (const r of out) {
      expect(evaluateTrack(s, s.trackOf[r.person], 2, 2, pose)).toBe(true);
      expect([r.x, r.y, r.z]).toEqual([pose.x, pose.y, pose.z]);
    }
  });

  it('says until when a paused replay has to draw on, and then lets it rest', () => {
    const d = walkers(60, 20);
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const all = new AllTracks();
    const at = (t: number, visible: Uint32Array | null = null) => {
      const out: LiveTrack[] = [];
      all.collect(s, t, 2, visible, new Set(), out);
      return out.length;
    };
    expect(all.settled).toBe(false);
    // A seek: all at once.
    expect(at(5)).toBe(60);
    expect(all.settled).toBe(true);
    // Played on and paused: until each was looked at where the playhead stopped.
    at(5.02);
    expect(all.settled).toBe(false);
    for (let f = 1; f < MIN_PERIOD; f++) at(5.02);
    expect(all.settled).toBe(true);
    // Another team shown, or somebody asks again after a while: anew.
    const shown = new Uint32Array(2).fill(0xffffffff);
    at(5.02, shown);
    expect(all.settled).toBe(false);
    for (let f = 1; f < MIN_PERIOD; f++) at(5.02, shown);
    expect(all.settled).toBe(true);
    all.rest();
    expect(all.settled).toBe(false);
    // A moment with nobody there is settled too: no drawing on for nothing.
    at(500);
    expect(at(500)).toBe(0);
    expect(all.settled).toBe(true);
  });

  it('evaluates about EXACT_PER_FRAME units a frame, the rest along their velocity', () => {
    const d = walkers(5000, 3);
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const all = new AllTracks();
    const period = Math.max(MIN_PERIOD, Math.ceil(5000 / EXACT_PER_FRAME));
    const { out } = settle(all, s, 1, period);
    expect(out.length).toBe(5000);
    expect(all.exact).toBeLessThanOrEqual(Math.ceil(5000 / period));
    expect(all.exact).toBeLessThanOrEqual(EXACT_PER_FRAME);
  });

  it('leaves out hidden tracks and the units already placed', () => {
    const d = walkers(40, 5);
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const all = new AllTracks();
    const visible = new Uint32Array(2).fill(0xffffffff);
    // Track 3 hidden.
    visible[0] &= ~(1 << 3);
    let out: LiveTrack[] = [];
    for (let f = 0; f < MIN_PERIOD; f++) {
      out = [];
      all.collect(s, 2 + f / 60, 2, visible, new Set([s.personOf[5]]), out);
    }
    const persons = new Set(out.map((o) => o.person));
    expect(persons.has(s.personOf[3])).toBe(false);
    expect(persons.has(s.personOf[5])).toBe(false);
    expect(out.length).toBe(38);
  });

  it('keeps a unit held at its last key still between its turns', () => {
    const d = walkers(20, 5);
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const all = new AllTracks();
    // Just past every unit's last sample (5.34 s at the latest).
    const { out, t } = settle(all, s, 5.36, MIN_PERIOD);
    const pose = emptyPose();
    let held = 0;
    for (const r of out) {
      if (!evaluateTrack(s, s.trackOf[r.person], t, 2, pose)) continue;
      expect(pose.held).toBe(true);
      expect([r.x, r.y, r.z]).toEqual([pose.x, pose.y, pose.z]);
      held++;
    }
    expect(held).toBeGreaterThan(0);
  });

  it('keeps its records from frame to frame: no garbage a frame', () => {
    const d = walkers(30, 5);
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const all = new AllTracks();
    const { out: a } = settle(all, s, 1);
    const b: LiveTrack[] = [];
    all.collect(s, 1 + MIN_PERIOD / 60, 2, null, new Set(), b);
    expect(b.length).toBe(a.length);
    for (let k = 0; k < a.length; k++) expect(b[k]).toBe(a[k]);
  });

  // By hand: ALL_TRACKS_PERF=1 prints the milliseconds a frame at 3,000, 10,000 and 50,000 units.
  it.runIf(!!process.env.ALL_TRACKS_PERF)('milliseconds a frame by units', { timeout: 300_000 }, () => {
    for (const n of [3000, 10000, 50000]) {
      const d = walkers(n, n > 10000 ? 10 : 30);
      const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
      const all = new AllTracks();
      const ms: number[] = [];
      for (let f = 0; f < 300; f++) {
        const out: LiveTrack[] = [];
        // A few hundred labels drawn: those placed exactly.
        for (let i = 0; i < 300; i++) all.exactly(s.personOf[(i * 7919) % s.tracks]);
        all.collect(s, 1 + f / 60, 2, null, new Set(), out);
        ms.push(all.ms);
      }
      ms.sort((x, y) => x - y);
      process.stdout.write(`\n${n} units: p50 ${ms[150].toFixed(2)} p99 ${ms[297].toFixed(2)} ms\n`);
    }
  });
});
