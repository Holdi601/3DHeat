/**
 * The GPU tracks' shared vectors (`native/vectors/tracks`): synthetic rows and
 * the keys the page's store builds of them, written down so the native core's
 * port (`native/crates/core/tests/track_vectors.rs`) is held to the same
 * numbers on the same rows.
 *
 *   UPDATE_VECTORS=1 npx vitest run src/render/gpuTracks/coreKeys.test.ts
 *
 * rewrites them after a deliberate change to the store's keys; without it the
 * test checks the page still builds exactly what the files say. Everything in
 * them is made up here.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import { FLAG_GAPS, gpuTrackStore, TRACK_U32, type GpuTrackStore } from './store';
import { retime } from '../../data/retime';
import { coreTracksRequest, coreTrackTable, CORE_HEAD_U32, parseCoreKeys, PERSON_U32 } from './coreKeys';

const dir = join(__dirname, '..', '..', '..', 'native', 'vectors', 'tracks');
const update = !!process.env.UPDATE_VECTORS;

/** A deterministic generator, so the vectors never change unless this file does. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

interface Row {
  p: number;
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  ev: number;
}

const PERSONS = 19;
const SHARED = 10;

/**
 * Rows of every kind the keys care about: long circling flights (many chunks, attitudes), held
 * samples, doubled times, a gap, rows with no position, a shared name, a person with no rows and
 * one with a single row, shots and impacts (not own positions), NaN pitch and roll, a parked unit
 * sampled seldom, a theatre far from the origin, a slow walker, a ship whose times came bunched
 * (`data/retime.ts` evens them).
 */
function rows(): Row[] {
  const r = rng(7);
  const out: Row[] = [];
  const put = (p: number, t: number, x: number, y: number, z: number, yaw = 0, pitch = 0, roll = 0, ev = 0) => out.push({ p, t, x, y, z, yaw, pitch, roll, ev });
  for (let p = 0; p < 6; p++) {
    const R = 500 + 90 * p;
    const t0 = p * 0.37;
    for (let t = 0; t <= 240; t += 0.25 + (p % 3) * 0.05) {
      const a = (120 * t) / R;
      put(p, t0 + t, R * Math.sin(a) + p * 40, 1500 + 30 * Math.sin(t / 7) + p, -R * Math.cos(a), a + Math.PI / 2, 0.1 * Math.sin(t / 5), 25 + 5 * Math.sin(t / 3));
    }
  }
  // Held samples: moving, a run at one place, then on where its speed would have taken it.
  for (let k = 0, x = 0; k < 200; k++) {
    const held = k % 40 >= 20 && k % 40 < 23;
    if (!held) x = k * 10;
    put(6, k * 0.5, x, 10, 5, 0.3, 0, 0);
  }
  // Doubled times.
  for (let k = 0; k < 150; k++) {
    put(7, k * 0.2, k * 3, 2, r() * 2);
    if (k % 9 === 0) put(7, k * 0.2 + 0.0004, k * 3 + 0.5, 2, 0);
  }
  // A gap: 12 s without a sample, somewhere else after it.
  for (let k = 0; k < 120; k++) put(8, k < 60 ? k * 0.5 : 42 + k * 0.5, k < 60 ? k * 4 : 800 + k * 4, 0, 0, 1.2, 0.05, 0);
  // Rows with no position.
  for (let k = 0; k < 100; k++) put(9, k * 0.3, k % 7 === 3 ? NaN : k * 2, 1, k, 2.5, 0, 0);
  // A shared name.
  for (let k = 0; k < 50; k++) put(SHARED, k, k, 0, 0);
  // 11: no rows. 12: one row.
  put(12, 5, 1, 2, 3, 0.5, 0.2, 10);
  // Shots and impacts among the positions.
  for (let k = 0; k < 160; k++) put(13, k * 0.25, k * 5, 3, 1, 0.7, 0, 0, k % 5 === 1 ? 1 : k % 11 === 2 ? 2 : 0);
  // NaN pitch and roll now and then.
  for (let k = 0; k < 140; k++) put(14, k * 0.25, k * 6, 100 + k, -k, -0.4 + k * 0.01, k % 6 === 0 ? NaN : 0.2, k % 4 === 0 ? NaN : -15);
  // Parked: a sample every 10 s, never moved.
  for (let k = 0; k < 30; k++) put(15, k * 10, 50, 0, 50, 1, 0, 0);
  // Far from the origin, fast.
  for (let k = 0; k < 400; k++) put(16, 3 + k * 0.1, 250000 + k * 30 + r(), 8000 + r() * 3, -180000 - k * 12, 2, 0.05, 40 * Math.sin(k / 9));
  // A slow walker with jittered times.
  for (let k = 0; k < 300; k++) put(17, k * 0.5 + r() * 0.01, k * 0.6 + r() * 0.05, 0.2 * r(), 30 + k * 0.1, k * 0.01, 0, 0);
  // A ship at an even pace whose samples were stamped when they arrived: every third one late, the next close behind.
  for (let k = 0; k < 240; k++) put(18, 2 + k * 0.14 + (k % 3 === 1 ? 0.1 : k % 3 === 2 ? 0.02 : 0), 400 + k * 0.3, 0, -300 + k * 0.1 + 0.02 * Math.sin(k / 7), 1.2, 0, 0);
  out.sort((a, b) => a.t - b.t || a.p - b.p);
  return out;
}

const EVENTS = ['position', 'shot', 'impact'];

function dataset(rs: Row[], entitySize?: number): Dataset {
  const n = rs.length;
  const cat = (name: string, labels: string[], data: Uint32Array): AttributeColumn => ({ name, kind: 'category', data, min: 0, max: labels.length - 1, categories: labels }) as AttributeColumn;
  return {
    id: 'v',
    name: 'v',
    count: n,
    px: Float32Array.from(rs, (r) => r.x),
    py: Float32Array.from(rs, (r) => r.y),
    pz: Float32Array.from(rs, (r) => r.z),
    time: Float32Array.from(rs, (r) => r.t),
    personId: Uint32Array.from(rs, (r) => r.p),
    personLabels: Array.from({ length: PERSONS }, (_, p) => `u${p}`),
    personShared: Uint8Array.from({ length: PERSONS }, (_, p) => (p === SHARED ? 1 : 0)),
    personTeam: Uint16Array.from({ length: PERSONS }, (_, p) => p % 2),
    personSlot: null,
    teamSizes: null,
    sessionId: null,
    lifetime: null,
    yaw: Float32Array.from(rs, (r) => r.yaw),
    pitch: Float32Array.from(rs, (r) => r.pitch),
    bounds: { minX: -1e6, minY: -1e4, minZ: -1e6, maxX: 1e6, maxY: 1e4, maxZ: 1e6 },
    timeRange: [rs[0].t, rs[n - 1].t],
    attrs: [cat('Event', EVENTS, Uint32Array.from(rs, (r) => r.ev)), cat('kind', ['truck'], new Uint32Array(n)), { name: 'roll', kind: 'number', data: Float32Array.from(rs, (r) => r.roll), min: -90, max: 90 } as AttributeColumn],
    warnings: [],
    ...(entitySize ? { entitySize } : {}),
  } as unknown as Dataset;
}

/** The input rows as the Rust test reads them: n, persons, then the columns, then the shared flags. */
function rowsFile(d: Dataset, roll: Float32Array, ev: Uint32Array): Uint8Array {
  const n = d.count;
  const parts: ArrayBufferView[] = [new Uint32Array([n, PERSONS]), d.px, d.py, d.pz, d.time!, d.yaw!, d.pitch!, roll, d.personId!, ev, d.personShared!];
  const bytes = parts.reduce((a, p) => a + p.byteLength, 0);
  const out = new Uint8Array(bytes);
  let at = 0;
  for (const p of parts) {
    out.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), at);
    at += p.byteLength;
  }
  return out;
}

/** What the page's store says of its keys, in the core's answer layout plus its arrays. */
function expected(s: GpuTrackStore): Uint8Array {
  const head = Math.max(1, s.tracks) * TRACK_U32;
  const T = s.trackData;
  const F = new Float32Array(T.buffer, T.byteOffset, T.length);
  const chunks = T.subarray(head);
  const persons = new Uint32Array(PERSONS * PERSON_U32);
  const time = s.dataset.time!;
  for (let i = 0; i < s.tracks; i++) {
    const o = i * TRACK_U32;
    const q = s.personOf[i] * PERSON_U32;
    persons[q] = T[o];
    persons[q + 1] = T[o + 1];
    persons[q + 2] = T[o + 7] - head;
    for (let j = 0; j < 6; j++) persons[q + 3 + j] = T[o + 8 + j];
    new Float32Array(persons.buffer, (q + 9) * 4, 2).set([F[o + 12], time[s.keyRow![T[o] + T[o + 1] - 1]]]);
    persons[q + 11] = T[o + 5] & FLAG_GAPS ? 1 : 0;
  }
  const hdr = new Uint32Array(CORE_HEAD_U32);
  hdr.set([s.keys, chunks.length, PERSONS, 0, s.samples, 0, s.keysAim ? 1 : 0]);
  new Float32Array(hdr.buffer).set([s.tolerance], 3);
  const parts = [hdr, persons, s.keysA, s.keysB, chunks, ...(s.keysAim ? [s.keysAim] : [])];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), at);
    at += p.byteLength;
  }
  return out;
}

/** The aim case's columns, in the order its rows file carries them after the others. */
const AIM_F32 = ['turretYaw', 'gunPitch', 'viewYaw', 'viewPitch', 'alive', 'LandingGear', 'AGL'] as const;
const KINDS = ['truck', 'aircraft', 'helicopter', 'tank'];

/**
 * The rows with turrets, guns, views, deaths and aircraft: tanks 6-9 with turret yaw and gun columns (gaps,
 * one dying by its alive column, one by a death event), 13 and 14 with only where their players look (turret
 * from the view), aircraft 0-2 (their view taken by no turret; 0 with a gear column, 1 with AGL, 2 a
 * helicopter by the estimate), 16 an aircraft far off. `ev` gets a death row for 8.
 */
function aimDataset(rs: Row[]): { d: Dataset; cols: Float32Array[]; kind: Uint32Array; ev: Uint32Array } {
  const n = rs.length;
  const cols = AIM_F32.map(() => new Float32Array(n).fill(NaN));
  const kind = new Uint32Array(n);
  const ev = Uint32Array.from(rs, (r) => r.ev);
  const r2 = rng(3);
  for (let i = 0; i < n; i++) {
    const r = rs[i];
    const tank = r.p >= 6 && r.p <= 9;
    const viewOnly = r.p === 13 || r.p === 14;
    const air = r.p <= 2 || r.p === 16;
    kind[i] = air ? (r.p === 2 ? 2 : 1) : tank || viewOnly ? 3 : 0;
    if (tank && !(r.t > 20 && r.t < 23)) {
      cols[0][i] = ((r.t * 37 + r.p * 50) % 360) - 180 + r2();
      cols[1][i] = 5 * Math.sin(r.t / 4) + (r.p === 9 && r.t > 40 ? NaN : 0);
    }
    if (tank || viewOnly || air) {
      // Compass degrees, near the turret (hull yaw back in degrees, plus the turret).
      cols[2][i] = ((r.yaw * 180) / Math.PI + (Number.isFinite(cols[0][i]) ? cols[0][i] : 30 * Math.sin(r.t / 3)) + 0.5) % 360;
      cols[3][i] = (Number.isFinite(r.pitch) ? (r.pitch * 180) / Math.PI : 0) + 3 * Math.cos(r.t / 5);
    }
    cols[4][i] = r.p === 7 ? (r.t > 60 ? 0 : 1) : r.p % 3 === 0 ? 1 : NaN;
    if (r.p === 0) cols[5][i] = Math.floor(r.t / 30) % 2;
    if (r.p === 1) cols[6][i] = 5 + 400 * Math.abs(Math.sin(r.t / 40));
    if (r.p === 8 && Math.abs(r.t - 10) < 0.01 && ev[i] === 0) ev[i] = 3;
  }
  const d = dataset(rs);
  const num = (name: string, data: Float32Array) => ({ name, kind: 'number', data, min: -180, max: 360 }) as AttributeColumn;
  d.attrs = [
    { ...d.attrs[0], data: ev, categories: [...EVENTS, 'death'], max: EVENTS.length } as AttributeColumn,
    d.attrs.find((a) => a.name === 'roll')!,
    ...AIM_F32.map((name, k) => num(name, cols[k])),
    { name: 'kind', kind: 'category', data: kind, min: 0, max: KINDS.length - 1, categories: KINDS } as AttributeColumn,
  ];
  return { d, cols, kind, ev };
}

/** The guns case's columns (rows per gun, `figures/mounts.ts`), in the order its rows file carries them; then `weapon`. */
const GUNS_F32 = ['turretYaw', 'turretPitch', 'gunId'] as const;
const WEAPONS = ['', 'main_gun', 'secondary_gun'];

/**
 * Ships 6-9 with rows per gun (World of Warships): each row one of three guns in turn, radians from the turret's
 * rest, a few of 9's gun 0 rows its secondary battery's (not the main gun's: left out of the one aim per unit), 7
 * without a weapon column word (''), dying by its event.
 */
function gunsDataset(rs: Row[]): { d: Dataset; cols: Float32Array[]; weapon: Uint32Array; ev: Uint32Array } {
  const n = rs.length;
  const cols = GUNS_F32.map(() => new Float32Array(n).fill(NaN));
  const weapon = new Uint32Array(n);
  const ev = Uint32Array.from(rs, (r) => r.ev);
  const r2 = rng(5);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const r = rs[i];
    if (r.p < 6 || r.p > 9) continue;
    const g = k++ % 3;
    cols[0][i] = Math.sin(r.t / 7 + g) * 2.5 + 0.01 * r2();
    cols[1][i] = 0.2 * Math.cos(r.t / 9 + g);
    cols[2][i] = g;
    weapon[i] = r.p === 9 && g === 0 && k % 2 === 0 ? 2 : r.p === 7 ? 0 : 1;
    if (r.p === 8 && Math.abs(r.t - 10) < 0.01 && ev[i] === 0) ev[i] = 3;
  }
  const d = dataset(rs);
  const num = (name: string, data: Float32Array) => ({ name, kind: 'number', data, min: -4, max: 4 }) as AttributeColumn;
  d.attrs = [
    { ...d.attrs[0], data: ev, categories: [...EVENTS, 'death'], max: EVENTS.length } as AttributeColumn,
    d.attrs.find((a) => a.name === 'roll')!,
    ...GUNS_F32.map((name, k) => num(name, cols[k])),
    d.attrs[1],
    { name: 'weapon', kind: 'category', data: weapon, min: 0, max: WEAPONS.length - 1, categories: WEAPONS } as AttributeColumn,
  ];
  return { d, cols, weapon, ev };
}

/** The people cases' columns, in the order their rows file carries them; then `stance`. */
const PEOPLE_F32 = ['crouch', 'prone', 'leaning', 'airborne', 'downed', 'viewPitch'] as const;
const STANCES = ['', 'stand', 'crouch', 'prone', 'supine'];

/**
 * Everyone a soldier, holding themselves in every way: shares of a crouch and of lying (empty for some rows), words
 * for the stance, a lean in degrees, jumps, someone knocked out, a view up and down. `people-words` has the words, who
 * is down and the lean only: the way between two words, onto the back over a crouch, jumps found in the path.
 */
function peopleDataset(rs: Row[], whole: boolean): { d: Dataset; cols: Float32Array[]; stance: Uint32Array } {
  const n = rs.length;
  const cols = PEOPLE_F32.map(() => new Float32Array(n).fill(NaN));
  const stance = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const { p, t } = rs[i];
    const k = (t + p * 1.7) % 16;
    if (p % 5 !== 4) cols[0][i] = Math.max(0, Math.min(1, k < 4 ? 0 : k < 5 ? k - 4 : k < 14 ? 1 : 16 - k));
    if (p % 3 === 0) cols[1][i] = k > 8 && k < 12 ? Math.min(1, (k - 8) * 2) : 0;
    cols[2][i] = p % 4 === 1 ? 45 * Math.sign(Math.sin(t / 3)) : p % 4 === 2 ? Math.sin(t) : 0;
    if (p !== 17) cols[3][i] = k > 2 && k < 2.8 ? 1 : 0;
    cols[4][i] = p === 14 && t > 9 && t < 20 ? 1 : 0;
    cols[5][i] = 40 * Math.sin(t / 5 + p);
    stance[i] = p === 9 ? 0 : k < 4 ? 1 : k < 7 ? 2 : k < 10 ? 3 : k < 12 ? 4 : k < 13 ? 3 : 1;
  }
  const d = dataset(rs);
  const num = (name: string, data: Float32Array) => ({ name, kind: 'number', data, min: -180, max: 360 }) as AttributeColumn;
  const own = d.attrs.filter((a) => a.name !== 'kind');
  const word = { name: 'stance', kind: 'category', data: stance, min: 0, max: STANCES.length - 1, categories: STANCES } as AttributeColumn;
  d.attrs = [...own, { name: 'kind', kind: 'category', data: new Uint32Array(n), min: 0, max: 0, categories: ['infantry'] } as AttributeColumn, ...PEOPLE_F32.map((name, k) => num(name, cols[k])).filter((_, k) => whole || k === 2 || k === 4), word];
  return { d, cols, stance };
}

const CASES = [
  { name: 'aim', maxKeys: 1 << 24, entitySize: undefined },
  { name: 'guns', maxKeys: 1 << 24, entitySize: undefined },
  { name: 'lossless', maxKeys: 1 << 24, entitySize: undefined },
  { name: 'reduced', maxKeys: 4200, entitySize: 2 },
  { name: 'people', maxKeys: 1 << 24, entitySize: undefined },
  { name: 'people-words', maxKeys: 1 << 24, entitySize: undefined },
];

describe('GPU tracks: the core keys vectors', () => {
  const rs = rows();
  const ev = Uint32Array.from(rs, (r) => r.ev);
  const roll = Float32Array.from(rs, (r) => r.roll);
  const file = rowsFile(dataset(rs), roll, ev);

  it('hold the core to the evened times too: the bunched ship\'s are moved (`data/retime.ts`)', () => {
    const rs = rows().filter((r) => r.p === 18);
    const n = rs.length;
    const out = new Float64Array(n);
    const t = Float32Array.from(rs, (r) => r.t);
    const moved = retime(Array.from({ length: n }, (_, i) => i), n, t, Float32Array.from(rs, (r) => r.x), new Float32Array(n), Float32Array.from(rs, (r) => r.z), 1, out);
    expect(moved).toBeGreaterThan(n / 4);
  });

  it('rows on disk are the generator`s', () => {
    const p = join(dir, 'rows.bin');
    if (update) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(p, file);
    }
    expect(existsSync(p)).toBe(true);
    expect(Buffer.compare(readFileSync(p), Buffer.from(file))).toBe(0);
  });

  it('aim rows on disk are the generator`s', () => {
    const a = aimDataset(rs);
    const base = rowsFile(a.d, roll, a.ev);
    const extra = [...a.cols, a.kind];
    const out = new Uint8Array(base.byteLength + extra.reduce((n, c) => n + c.byteLength, 0));
    out.set(base);
    let at = base.byteLength;
    for (const c of extra) {
      out.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), at);
      at += c.byteLength;
    }
    const p = join(dir, 'aim-rows.bin');
    if (update) writeFileSync(p, out);
    expect(Buffer.compare(readFileSync(p), Buffer.from(out))).toBe(0);
  });

  it('guns rows on disk are the generator`s', () => {
    const a = gunsDataset(rs);
    const base = rowsFile(a.d, roll, a.ev);
    const extra = [...a.cols, a.weapon];
    const out = new Uint8Array(base.byteLength + extra.reduce((n, c) => n + c.byteLength, 0));
    out.set(base);
    let at = base.byteLength;
    for (const c of extra) {
      out.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), at);
      at += c.byteLength;
    }
    const p = join(dir, 'guns-rows.bin');
    if (update) writeFileSync(p, out);
    expect(Buffer.compare(readFileSync(p), Buffer.from(out))).toBe(0);
  });

  it('people rows on disk are the generator`s', () => {
    const a = peopleDataset(rs, true);
    const base = rowsFile(a.d, roll, ev);
    const extra = [...a.cols, a.stance];
    const out = new Uint8Array(base.byteLength + extra.reduce((n, c) => n + c.byteLength, 0));
    out.set(base);
    let at = base.byteLength;
    for (const c of extra) {
      out.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), at);
      at += c.byteLength;
    }
    const p = join(dir, 'people-rows.bin');
    if (update) writeFileSync(p, out);
    expect(Buffer.compare(readFileSync(p), Buffer.from(out))).toBe(0);
  });

  for (const c of CASES) {
    it(`${c.name}: the store's keys are the vectors'`, () => {
      const d = c.name === 'aim' ? aimDataset(rs).d : c.name === 'guns' ? gunsDataset(rs).d : c.name.startsWith('people') ? peopleDataset(rs, c.name === 'people').d : dataset(rs, c.entitySize);
      const s = gpuTrackStore(d, { maxKeys: c.maxKeys })!;
      expect(s).toBeTruthy();
      if (c.name === 'reduced') expect(s.tolerance).toBeGreaterThan(0);
      else expect(s.tolerance).toBe(0);
      if (c.name === 'aim' || c.name === 'guns') expect(s.keysAim).toBeTruthy();
      const want = expected(s);
      const p = join(dir, `${c.name}.bin`);
      const req = coreTracksRequest(d, c.maxKeys, s);
      if (c.name === 'aim') {
        expect(req.aim?.yaw).toBe('turretYaw');
        expect(req.gear?.flying.some((v) => v === 2)).toBe(true);
      }
      if (c.name === 'guns') {
        expect(req.aim).toMatchObject({ yaw: 'turretYaw', yawRadians: true, pitch: 'turretPitch', pitchRadians: true, gunId: 'gunId', weapon: 'weapon', mainGun: [0, 1, 0] });
      }
      if (c.name.startsWith('people')) {
        expect(req.people?.legs.filter((l) => l > 0.5).length).toBeGreaterThan(10);
        expect(req.people).toMatchObject({ stance: 'stance', stanceCodes: [null, 0, 1, 2, 3], downed: 'downed', lean: 'leaning', crouch: c.name === 'people' ? 'crouch' : null, air: c.name === 'people' ? 'airborne' : null });
      } else expect(req.people).toBeUndefined();
      const meta = { name: c.name, ...req };
      if (update) {
        writeFileSync(p, want);
        const all = existsSync(join(dir, 'cases.json')) ? (JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')) as (typeof meta)[]) : [];
        const next = [...all.filter((x) => x.name !== c.name), meta].sort((a, b) => a.name.localeCompare(b.name));
        writeFileSync(join(dir, 'cases.json'), JSON.stringify(next, null, 2) + '\n');
      }
      expect(Buffer.compare(readFileSync(p), Buffer.from(want))).toBe(0);
      const cases = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')) as (typeof meta)[];
      expect(cases.find((x) => x.name === c.name)).toEqual(meta);

      // The table made for the core's keys, given the page's own answer, is the page's table.
      const buf = want.buffer.slice(want.byteOffset, want.byteOffset + (CORE_HEAD_U32 + PERSONS * PERSON_U32) * 4);
      const k = parseCoreKeys(buf as ArrayBuffer);
      expect(k.keys).toBe(s.keys);
      const ct = coreTrackTable(s, k);
      expect(ct.extra).toBe(0);
      expect(ct.tracks).toBe(s.tracks);
      expect(Array.from(ct.meshTracks)).toEqual(Array.from(s.meshTracks));
      expect(Array.from(ct.table)).toEqual(Array.from(s.trackData.subarray(0, Math.max(1, s.tracks) * TRACK_U32)));
    });
  }
});
