import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import { FLAG_PERSON, gpuTrackStore, TRACK_U32, type GpuTrackStore } from '../../render/gpuTracks/store';
import { LEAN_LEG, packPerson, stridesBetween } from '../../render/gpuTracks/personWord';
import { personNow } from '../../figures/personMotion';
import { LeanAssembler, planJobs, type LeanBuilt } from './assemble';
import { leanStore } from './load';
import { prepare, scanPass1, scanPass2, specColumns, type Columns, type LeanSpec } from './scan';
import { leanSpec, specFor } from './spec';

// Made-up people: they walk, crouch, lie down and jump, eight rows a second.
const HZ = 8;
const COLS = ['time', 'match', 'player', 'side', 'x', 'y', 'z', 'dirX', 'dirY', 'dirZ', 'stance', 'lean', 'airborne'];
const TEXT = new Set(['match', 'player', 'side', 'stance']);
type Row = Record<string, number | string>;

function people(n = 5, seconds = 30): Row[] {
  const r: Row[] = [];
  for (let u = 0; u < n; u++)
    for (let i = 0; i <= seconds * HZ; i++) {
      const t = i / HZ;
      const k = (t + u) % 12;
      const v = 1.2 + 0.6 * u;
      const a = 0.05 * t + u;
      r.push({
        time: t, match: 'one', player: `made up ${u}`, side: u % 2 ? 'A' : 'B', x: 20 * u + (v / 0.05) * Math.sin(a), y: (v / 0.05) * (1 - Math.cos(a)), z: 0,
        dirX: Math.cos(a), dirY: Math.sin(a), dirZ: 0, stance: k < 5 ? 'stand' : k < 8 ? 'crouch' : 'prone', lean: k > 2 && k < 4 ? 1 : 0, airborne: k > 1 && k < 1.5 ? 1 : 0,
      });
    }
  return r.sort((a, b) => (a.time as number) - (b.time as number));
}

const columns = (r: Row[], names = COLS): Columns => Object.fromEntries(names.map((c) => [c, TEXT.has(c) ? r.map((x) => x[c]) : Float64Array.from(r, (x) => x[c] as number)]));
const slice = (c: Columns, a: number, b: number): Columns => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, (v as unknown[]).slice(a, b)]));

function specOf(r: Row[], names = COLS): LeanSpec {
  const hints = JSON.stringify({ axes: { up: 'z', flipY: true }, columns: { x: 'x', y: 'y', z: 'z', time: 'time', timeUnit: 'seconds', personId: 'player', teamId: 'side', sessionId: 'match', lookMode: 'vector', dirX: 'dirX', dirY: 'dirY', dirZ: 'dirZ' } });
  const s = leanSpec({ columns: names, rows: r.slice(0, 50).map((x) => names.map((c) => String(x[c]))), numeric: names.map((c) => !TEXT.has(c)), hints, timestamps: [] });
  if (!s.ok) throw new Error(s.reason);
  return s.spec;
}

function load(r: Row[], group = 1e9, s = specOf(r)): LeanBuilt {
  const c = columns(r);
  const groups: number[] = [];
  for (let i = 0; i < r.length; i += group) groups.push(Math.min(group, r.length - i));
  const files = [{ name: 'one.parquet', rowGroups: groups }];
  const jobs = planJobs(files, group);
  const asm = new LeanAssembler(files, jobs, s, false);
  jobs.forEach((j, k) => asm.addPass1(k, scanPass1(slice(c, j.rowStart, j.rowEnd), j.rowEnd - j.rowStart, s, j.rowStart, asm.levels)));
  asm.plan(1e9);
  jobs.forEach((j, k) => {
    const inp = asm.pass2Input(k);
    asm.addPass2(k, scanPass2(slice(c, j.rowStart, j.rowEnd), j.rowEnd - j.rowStart, s, inp.base, inp.alloc, inp.level));
  });
  return asm.finish('test');
}

/** The same rows as the generic loader makes them. */
function generic(r: Row[]): GpuTrackStore {
  const names = [...new Set(r.map((x) => x.player as string))];
  const st = ['stand', 'crouch', 'prone'];
  const num = (name: string): AttributeColumn => ({ name, kind: 'number', data: Float32Array.from(r, (x) => x[name] as number), min: 0, max: 1 }) as unknown as AttributeColumn;
  const d = {
    id: 'g', name: 'g', count: r.length,
    px: Float32Array.from(r, (x) => x.x as number), py: Float32Array.from(r, (x) => x.z as number), pz: Float32Array.from(r, (x) => -(x.y as number)),
    yaw: Float32Array.from(r, (x) => Math.atan2(x.dirX as number, x.dirY as number)),
    time: Float32Array.from(r, (x) => x.time as number), timeSorted: true,
    personId: Uint32Array.from(r, (x) => names.indexOf(x.player as string)), personLabels: names, personShared: null, personTeam: new Uint16Array(names.length), personSlot: null, teamSizes: null, teamId: null, teamLabels: ['A'], sessionId: null, sessionLabels: ['one'], lifetime: null,
    attrs: [{ name: 'stance', kind: 'category', categories: st, data: Uint32Array.from(r, (x) => st.indexOf(x.stance as string)), min: 0, max: 2 }, num('lean'), num('airborne')],
    bounds: { minX: -100, maxX: 200, minY: 0, maxY: 2, minZ: -200, maxZ: 100 }, timeRange: [0, 30],
  } as unknown as Dataset;
  return gpuTrackStore(d, { maxKeys: 1e9 })!;
}

const word = (w: number) => ({ phase: (w & 1023) / 1024, level: ((w >>> 10) & 127) / 63, supine: (w >>> 17) & 1, back: (w >>> 18) & 1, air: (w >>> 19) & 1, lean: ((w >>> 20) & 31) / 15 - 1 });

describe('people in an overlay of many matches', () => {
  const r = people();

  it('reads the columns that say how a person holds themselves, and writes no such words for vehicles', () => {
    const s = specOf(r);
    expect(s.people).toBe(true);
    expect(s.posture).toEqual(['stance', 'lean', 'airborne']);
    expect(specColumns(s, 2)).toEqual(expect.arrayContaining(['stance', 'lean', 'airborne']));
    expect(specColumns(s, 1)).not.toContain('stance');
    // A file without them: its people walk all the same.
    expect(specFor(s, new Set(['time', 'match', 'player', 'x', 'y', 'z']))!.posture).toEqual([]);
    const plain = COLS.filter((c) => !['stance', 'lean', 'airborne'].includes(c));
    expect(specOf(r, plain).people).toBe(true);
    const tanks = specOf(r.map((x) => ({ ...x, vehicle: 'made up' })), [...plain, 'vehicle']);
    expect(tanks.people).toBeUndefined();
    expect(load(r, 1e9, { ...specOf(r), people: undefined }).keysP).toHaveLength(0);
  });

  it('stands people on their feet where the file gives the middle of their body, each file by its own word (Ready or Not)', () => {
    const names = ['time', 'pawn', 'x', 'y', 'z', 'event', 'kind', 'deathReason', 'fakeSurrender'];
    const cells = [['position', 'suspect', 52], ['shot', 'officer', 108], ['position', 'object', 10]] as const;
    const cols: Columns = { time: [0, 1, 2], pawn: ['a', 'b', 'c'], x: [0, 1, 2], y: [5, 5, 5], z: cells.map((c) => c[2]), event: cells.map((c) => c[0]), kind: cells.map((c) => c[1]) };
    const rows = cells.map((_, i) => names.map((n) => String(cols[n]?.[i] ?? '')));
    const hints = (people?: object) => JSON.stringify({ axes: { up: 'z', flipY: true, scale: 0.01 }, columns: { x: 'x', y: 'y', z: 'z', time: 'time', timeUnit: 'seconds', personId: 'pawn' }, ...(people ? { people } : {}) });
    const first = leanSpec({ columns: names, rows, numeric: names.map((n) => ['time', 'x', 'y', 'z'].includes(n)), hints: hints(), timestamps: [] });
    if (!first.ok) throw new Error(first.reason);
    expect(specColumns(first.spec, 2)).toContain('kind');
    const heights = (people?: object, of = names) => Array.from(prepare(cols, 3, specFor(first.spec, new Set(of), hints(people))!).y, (v) => Math.round(v * 100));
    expect(heights()).toEqual([-40, 108, 10]);
    expect(heights({ origin: 'centre', halfHeight: 90 })).toEqual([-38, 108, 10]);
    expect(heights({ origin: 'feet' })).toEqual([52, 108, 10]);
    expect(heights(undefined, names.filter((n) => n !== 'deathReason'))).toEqual([52, 108, 10]);
  });

  it('holds them at each key as a match loaded in full does', () => {
    const b = load(r);
    const s = leanStore(b, 'team');
    const g = generic(r);
    expect(b.tracks).toBe(5);
    expect(b.keysP).toHaveLength(b.keys);
    expect(s.keysAim).toBe(b.keysP);
    for (let i = 0; i < b.tracks; i++) {
      const o = i * TRACK_U32;
      expect(s.trackData[o + 5] & FLAG_PERSON).toBe(FLAG_PERSON);
      const p = s.dataset.personLabels[i].split(' · ')[0];
      const j = g.trackOf[g.dataset.personLabels.indexOf(p)] * TRACK_U32;
      const n = s.trackData[o + 1];
      let start = NaN;
      let seen = 0;
      for (let k = 0; k < n; k++) {
        const a = word(b.keysP[s.trackData[o] + k]);
        const row = g.dataset.time![g.keyRow![g.trackData[j] + 0]];
        expect(row).toBe(0);
        // The full load leaves keys out on a straight way: the one of the same moment, where it has it.
        let q = -1;
        for (let m = 0; m < g.trackData[j + 1]; m++) if (Math.abs(g.dataset.time![g.keyRow![g.trackData[j] + m]] - k / HZ) < 1e-6) q = g.trackData[j] + m;
        if (q < 0) continue;
        const w = word(g.keysAim![q]);
        seen++;
        expect(Math.abs(a.level - w.level)).toBeLessThan(0.02);
        expect([a.supine, a.back, a.lean]).toEqual([w.supine, w.back, w.lean]);
        if (g.trackData[j + 1] === n) {
          const off = (((a.phase - w.phase) % 1) + 1) % 1;
          // Everyone starts at a stride of their own: from key to key the same way on (the legs' length a soldier's here).
          if (!Number.isNaN(start)) {
            const d = Math.abs(off - start);
            expect(Math.min(d, 1 - d)).toBeLessThan(0.02);
          }
          start = off;
        }
      }
      expect(seen).toBeGreaterThan(10);
    }
    const levels = [...b.keysP].map((w) => word(w).level);
    expect(Math.min(...levels)).toBe(0);
    expect(Math.max(...levels)).toBe(2);
    expect([...b.keysP].some((w) => word(w).air)).toBe(true);
  });

  it('goes on in its stride from one piece of a file to the next', () => {
    const b = load(r, 150);
    for (let i = 0; i < b.tracks; i++) {
      const first = b.trackData[i * TRACK_U32];
      const n = b.trackData[i * TRACK_U32 + 1];
      const v = 1.2 + 0.6 * i;
      for (let k = 1; k < n; k++) {
        const a = word(b.keysP[first + k - 1]);
        const c = word(b.keysP[first + k]);
        const want = (a.phase + stridesBetween(v / HZ, 1 / HZ, 0)) % 1;
        const d = Math.abs(want - c.phase);
        expect(Math.min(d, 1 - d)).toBeLessThan(0.06);
      }
    }
  });

  it('packs what it is given', () => {
    const n = Object.assign(personNow(), { phase: 2.25, level: 1, lean: -1, air: 1, supine: false });
    expect(word(packPerson(n, true, NaN))).toEqual({ phase: 0.25, level: 1, supine: 0, back: 1, air: 1, lean: -1 });
    expect(stridesBetween(0, 1, 0)).toBe(0);
    expect(stridesBetween(1, 1, 1)).toBeLessThan(0);
    expect(LEAN_LEG).toBeGreaterThan(0.8);
  });
});
