import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import { planeEnds, planesAt } from '../../data/squadrons';
import { UNIT_GROUPS } from '../../data/unitGroups';
import { wingmanOffset } from '../../figures/formation';
import { FLASH_SECONDS, mountsOf, type GunTable } from '../../figures/mounts';
import type { SliceJob } from '../../data/slices';
import { EV_FIREBALL, EV_FLASH, EV_WATER, EVENT_CLASSES, EVENT_F32, EVENT_GLSL_VS, EVENT_WGSL, EventList, eventRange, type TrackEvents } from './events';
import { EVENT_COLUMNS, storeEvents, wingmenOf } from './extras';
import { evaluateTrack, emptyPose } from './evaluate';
import { TRACKS_UNIFORM_BYTES } from './gpuLayout';
import { gpuTrackStore } from './store';

/**
 * What big loads draw besides the units' own tracks (user 2026-12-20: "gunfire invisible, no planes / torpedoes /
 * bombs"): squadrons as their planes, drops, shots, flashes and impacts. All synthetic.
 */

interface Row {
  p: number;
  t: number;
  ev: string;
  x?: number;
  y?: number;
  z?: number;
  kind?: string;
  type?: string;
  weapon?: string;
  ammo?: string;
  gun?: string;
  gunId?: number;
  shot?: number;
  value?: number;
  seconds?: number;
  yaw?: number;
  s?: number;
}

function table(list: Row[], labels: string[], sessions = false): Dataset {
  const rows = [...list].sort((a, b) => a.t - b.t);
  const n = rows.length;
  const cat = (name: string, f: (r: Row) => string | undefined): AttributeColumn => {
    const values = rows.map((r) => f(r) ?? '');
    const c = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((x) => c.indexOf(x))), min: 0, max: c.length - 1, categories: c } as AttributeColumn;
  };
  const num = (name: string, f: (r: Row) => number | undefined): AttributeColumn => ({ name, kind: 'number', data: Float32Array.from(rows, (r) => f(r) ?? NaN), min: 0, max: 100 }) as AttributeColumn;
  return {
    id: 'x', name: 'x', count: n,
    px: Float32Array.from(rows, (r) => r.x ?? 0), py: Float32Array.from(rows, (r) => r.y ?? 0), pz: Float32Array.from(rows, (r) => r.z ?? 0),
    time: Float32Array.from(rows, (r) => r.t), personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: labels, personShared: null, personTeam: null, personSlot: null, teamSizes: null,
    sessionId: sessions ? Uint32Array.from(rows, (r) => r.s ?? 0) : null, sessionLabels: sessions ? ['a', 'b'] : [], lifetime: null,
    yaw: new Float32Array(n), pitch: new Float32Array(n), timeSorted: true,
    bounds: { minX: -2e4, minY: 0, minZ: -2e4, maxX: 2e4, maxY: 2000, maxZ: 2e4 }, timeRange: [rows[0].t, rows[n - 1].t],
    attrs: [
      cat('event', (r) => r.ev), cat('unitKind', (r) => r.kind), cat('unitType', (r) => r.type), cat('weapon', (r) => r.weapon), cat('ammoType', (r) => r.ammo), cat('gun', (r) => r.gun),
      num('gunId', (r) => r.gunId), num('shot', (r) => r.shot), num('value', (r) => r.value), num('seconds', (r) => r.seconds), num('turretYaw', (r) => r.yaw),
    ],
  } as unknown as Dataset;
}

/** A carrier and its dive bombers, five planes of which two are shot down, that drop one bomb; a torpedo from the air. */
function carrier(): Dataset {
  const list: Row[] = [];
  for (let t = 0; t <= 60; t++) {
    list.push({ p: 0, t, ev: 'position', x: 0, z: 0 });
    if (t >= 10) list.push({ p: 1, t, ev: t === 10 ? 'unit_start' : 'position', value: t === 10 ? 5 : undefined, kind: 'aircraft', type: 'dive_bomber', x: 100 * (t - 10), y: 300, z: 0 });
  }
  list.push({ p: 1, t: 30.5, ev: 'plane_lost', kind: 'aircraft', type: 'dive_bomber', value: 2, x: 2050, y: 300 });
  list.push({ p: 0, t: 40, ev: 'drop', weapon: 'bomb', ammo: 'bomb', x: 3200, y: 0, z: 20, seconds: 4 });
  list.push({ p: 0, t: 42, ev: 'drop', weapon: 'torpedo', ammo: 'torpedo', x: 3250, y: 0, z: 0, seconds: 2 });
  return table(list, ['cv', 'cv · dive bombers 1']);
}

function run<T>(g: SliceJob<T>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

describe('a squadron in the GPU tracks', () => {
  it('counts its planes: the last wingmen go first', () => {
    const d = carrier();
    expect(Array.from(planeEnds(d, 1)!)).toEqual([Infinity, Infinity, Infinity, 30.5, 30.5]);
    expect(planesAt(d, 1, 30)).toBe(5);
    expect(planesAt(d, 1, 31)).toBe(3);
    expect(planeEnds(d, 0)).toBeNull();
  });

  // Order of 2026-12-21: no fixed most of planes a squadron (it was 24); as many as the recording says.
  it('flies as every plane the recording names, 40 as well', () => {
    const list: Row[] = [];
    for (let t = 0; t <= 20; t++) list.push({ p: 0, t, ev: t === 0 ? 'unit_start' : 'position', value: t === 0 ? 40 : undefined, kind: 'aircraft', type: 'dive_bomber', x: 100 * t, y: 300, z: 0 });
    const d = table(list, ['a squadron of 40']);
    expect(wingmenOf(d, 0)!.length).toBe(39);
    expect(gpuTrackStore(d, { maxKeys: 1e9 })!.personOf.filter((p) => p === 0).length).toBe(40);
  });

  it('flies as its planes in formation, as many as are up', () => {
    const d = carrier();
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    expect(s.extraFrom).toBe(2);
    const wings = [2, 3, 4, 5];
    expect(wings.map((i) => s.personOf[i])).toEqual([1, 1, 1, 1]);
    const lead = s.trackOf[1];
    const a = emptyPose();
    const b = emptyPose();
    const up = (t: number) => wings.filter((i) => evaluateTrack(s, i, t, 5, a) && a.alpha > 0).length;
    expect(up(29)).toBe(4);
    expect(up(40)).toBe(2);
    expect(up(9)).toBe(0);
    // Each keeps its own place: apart from the leader and from each other, level with its track.
    const seen: number[][] = [];
    expect(evaluateTrack(s, lead, 25, 5, b)).toBe(true);
    for (const i of wings) {
      evaluateTrack(s, i, 25, 5, a);
      seen.push([a.x - b.x, a.y - b.y, a.z - b.z]);
    }
    for (let i = 0; i < 4; i++) {
      expect(Math.hypot(...(seen[i] as [number, number, number]))).toBeGreaterThan(1);
      for (let j = 0; j < i; j++) expect(Math.hypot(seen[i][0] - seen[j][0], seen[i][2] - seen[j][2])).toBeGreaterThan(1);
    }
  });

  it('keeps its wingmen a figure\'s length and more from each other', () => {
    const at = Array.from({ length: 11 }, (_, k) => wingmanOffset(k + 1, 10, 3, -2, [0, 0, 0]));
    // Behind the way it flies, the first to its right (of north-east, south-east).
    for (const p of at) expect(p[0] * 3 - p[2] * 2).toBeLessThan(0);
    expect(at[0][0] * 2 + at[0][2] * 3).toBeGreaterThan(0);
    at.push([0, 0, 0]);
    for (let i = 0; i < at.length; i++) for (let j = 0; j < i; j++) expect(Math.hypot(at[i][0] - at[j][0], at[i][2] - at[j][2])).toBeGreaterThan(11);
  });
});

describe('drops in the GPU tracks', () => {
  it('fall from their squadron to where the data has them come down, and go then', () => {
    const s = gpuTrackStore(carrier(), { maxKeys: 1e9 })!;
    const bomb = 6;
    expect(s.tracks).toBe(8);
    expect(Array.from(s.extraGroup!)).toEqual([0, 0, 0, 0, 1 + UNIT_GROUPS.indexOf('bomb'), 1 + UNIT_GROUPS.indexOf('torpedo')]);
    const a = emptyPose();
    expect(evaluateTrack(s, bomb, 39.5, 5, a)).toBe(false);
    evaluateTrack(s, bomb, 40.01, 5, a);
    expect(a.y).toBeGreaterThan(250);
    expect(Math.abs(a.x - 3000)).toBeLessThan(30);
    evaluateTrack(s, bomb, 43.99, 5, a);
    expect(a.y).toBeLessThan(15);
    expect(Math.abs(a.x - 3200)).toBeLessThan(5);
    // Nose down as it lands.
    expect(a.f[1]).toBeLessThan(-0.3);
    // Its burst, when it comes down.
    const e = s.events!;
    const kinds = new Map(Array.from({ length: e.count }, (_, i) => [e.data[i * EVENT_F32 + 8], i]));
    expect(e.data[kinds.get(EV_FIREBALL)! * EVENT_F32 + 3]).toBeCloseTo(44);
    expect(kinds.has(EV_WATER)).toBe(true);
  });
});

describe('shots and flashes in the GPU tracks', () => {
  it('are found by time: every event under way is in the range, whatever the playhead', () => {
    const list = new EventList();
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 5000; i++) list.add(i, 0, 0, 100 + 600 * rnd(), 1, 1, 1, 0.2 + 8 * rnd(), 0, 0);
    const e = run(list.sorted()) as TrackEvents;
    const time = (i: number) => e.data[i * EVENT_F32 + 3];
    for (let i = 1; i < e.count; i++) expect(Math.floor((time(i) - e.from) / e.step)).toBeGreaterThanOrEqual(Math.floor((time(i - 1) - e.from) / e.step));
    let most = 0;
    for (let t = 90; t < 720; t += 1.7) {
      const [a, n] = eventRange(e, t);
      most = Math.max(most, n);
      for (let i = 0; i < e.count; i++) if (time(i) <= t && t <= time(i) + e.data[i * EVENT_F32 + 7]) expect(i >= a && i < a + n).toBe(true);
    }
    // And few more than that: not the whole list.
    expect(most).toBeLessThan(e.count / 10);
    expect(eventRange(e, 50)).toEqual([0, 0]);
    expect(eventRange(null, 5)).toEqual([0, 0]);
  });

  it('fly from where they were fired to where they landed, each session\'s shot numbers its own', () => {
    const list: Row[] = [];
    for (const s of [0, 1]) {
      for (let t = 0; t <= 20; t += 5) list.push({ p: s, s, t, ev: 'position', z: s * 100 });
      list.push({ p: s, s, t: 1, ev: 'shot', weapon: 'main_gun', ammo: 'AP', shot: 7, z: s * 100 });
      list.push({ p: s, s, t: 9 + s, ev: 'impact', shot: 7, x: 5000 + s * 1000, z: s * 100 });
    }
    const st = gpuTrackStore(table(list, ['a', 'b'], true), { maxKeys: 1e9 })!;
    const e = st.events!;
    const shots = Array.from({ length: e.count }, (_, i) => Array.from(e.data.subarray(i * EVENT_F32, (i + 1) * EVENT_F32))).filter((r) => r[8] === EVENT_CLASSES.indexOf('main')).sort((a, b) => a[2] - b[2]);
    expect(shots.length).toBe(2);
    expect([shots[0][4], shots[1][4]]).toEqual([5000, 6000]);
    expect(shots[0][3]).toBeCloseTo(1);
    expect(shots[0][7]).toBeCloseTo(8, 0);
    expect(shots[1][7]).toBeCloseTo(9, 0);
  });

  it('are drawn from an overlay whose page copy the core chose by the keys, not from one that keeps every k-th row', () => {
    const list: Row[] = [];
    for (let t = 0; t <= 20; t += 5) list.push({ p: 0, t, ev: 'position', x: 10 * t });
    list.push({ p: 0, t: 1, ev: 'shot', weapon: 'main_gun', ammo: 'AP', shot: 3 }, { p: 0, t: 4, ev: 'impact', shot: 3, x: 900 });
    list.push({ p: 0, t: 6, ev: 'explosion', x: 300, z: 40 });
    const thinned = { ...table(list, ['tank']), native: { handle: 1, rows: 400, pageStep: 8, chunks: [], shared: false, onDemand: [] } } as unknown as Dataset;
    expect(gpuTrackStore(thinned, { maxKeys: 1e9 })!.events).toBeNull();
    const byKeys = { ...thinned, native: { ...thinned.native!, pageTolerance: 0.5 } } as Dataset;
    const e = gpuTrackStore(byKeys, { maxKeys: 1e9 })!.events!;
    expect(e.count).toBeGreaterThanOrEqual(2);
    const at = Array.from({ length: e.count }, (_, i) => e.data[i * EVENT_F32 + 3]).sort((x, y) => x - y);
    expect(at[0]).toBeCloseTo(1);
    expect(at.some((x) => Math.abs(x - 6) < 0.01)).toBe(true);
  });

  it('flash at the muzzle of the gun that fired, turned as its turret was then', () => {
    const list: Row[] = [];
    for (let t = 0; t <= 20; t += 5) list.push({ p: 0, t, ev: 'position', x: 0 });
    // (A shot elsewhere in the table: its `gunfire` rows are the flashes beside it.)
    list.push({ p: 0, t: 90, ev: 'shot', weapon: 'main_gun', ammo: 'AP', x: NaN });
    list.push({ p: 0, t: 0, ev: 'turret', weapon: 'main_gun', gunId: 1, yaw: 0 }, { p: 0, t: 10, ev: 'turret', weapon: 'main_gun', gunId: 1, yaw: 1 }, { p: 0, t: 5, ev: 'gunfire', weapon: 'main_gun', gunId: 1 });
    const d = table(list, ['ship']);
    const st = gpuTrackStore(d, { maxKeys: 1e9 })!;
    expect(st.events).toBeNull();
    // Gun 0 ahead, gun 1 facing aft, its muzzle 5 m from its ring (`muzzlesOf`).
    const guns: GunTable = { keys: Int32Array.of(0, 1), rests: Float32Array.of(0, Math.PI), muzzles: new Float32Array(16), size: 100 };
    guns.muzzles.set([10, 2, 0, 5, 0, 0, 10, 0], 0);
    guns.muzzles.set([-10, 2, 0, 5, Math.PI, 0, -10, 0], 8);
    const e = run(storeEvents(st, [], mountsOf(d), () => [{ guns, on: null }], () => null, () => false))!;
    expect(e.count).toBe(1);
    const r = Array.from(e.data.subarray(0, EVENT_F32));
    expect(r[3]).toBeCloseTo(5);
    expect(r[7]).toBeCloseTo(FLASH_SECONDS);
    expect(r[8]).toBe(EV_FLASH);
    expect(r[9]).toBeCloseTo(2.5);
    // From the after gun, not the forward one, its turret half a radian round.
    const pose = emptyPose();
    evaluateTrack(st, 0, 5, 5, pose);
    expect(r[4] * pose.f[0] + r[6] * pose.f[2]).toBeCloseTo(-10 - 5 * Math.cos(0.5), 2);
    expect(r[5]).toBeCloseTo(2, 2);
    expect(Math.abs(r[4] * pose.f[2] - r[6] * pose.f[0])).toBeCloseTo(5 * Math.sin(0.5), 2);
  });

  it('are read from their columns, and drawn by a shader that takes their layout', () => {
    for (const c of ['event', 'shot', 'gun', 'seconds']) expect(EVENT_COLUMNS).toContain(c);
    expect(TRACKS_UNIFORM_BYTES).toBe(256);
    for (const sh of [EVENT_WGSL, EVENT_GLSL_VS]) {
      expect(sh).not.toMatch(/undefined|NaN|\[object/);
      expect(sh).toContain('ek.x');
    }
  });
});
