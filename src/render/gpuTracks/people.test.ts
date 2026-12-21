import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import { personNow, PersonTrack, postureColumns, trackSteps } from '../../figures/personMotion';
import { AIM_STEP, poseParts, stanceParts } from '../../figures/personRig';
import { emptyPose, evaluateTrack } from './evaluate';
import { packPerson, personInstance } from './people';
import { FLAG_AIM, FLAG_PERSON, gpuTrackStore, TRACK_U32, trackFloats } from './store';
import { PLACE_WGSL } from './shader';

const PEOPLE = 12;
const HZ = 8;
const SECONDS = 20;

/** Made-up people walking curves at their own speeds, every third a while crouched, every fourth lying; and a truck. */
function dataset(): Dataset {
  const rows: { p: number; t: number; x: number; z: number; yaw: number; stance: number; lean: number; air: number }[] = [];
  for (let i = 0; i <= SECONDS * HZ; i++) {
    const t = i / HZ;
    for (let p = 0; p <= PEOPLE; p++) {
      const v = p % 5 === 4 ? 0 : 0.8 + 0.4 * p;
      const R = 12 + p;
      const a = (v * t) / R;
      // Every sixth steps backwards.
      const yaw = a + Math.PI / 2 + (p % 6 === 5 ? Math.PI : 0);
      rows.push({ p, t, x: 100 * p + R * Math.sin(a), z: -R * Math.cos(a), yaw, stance: p % 3 === 1 && t > 5 && t < 12 ? 1 : p % 4 === 3 && t > 9 && t < 14 ? 2 : 0, lean: p % 2 && t > 6 ? 1 : 0, air: p === 2 && t > 7 && t < 8 ? 1 : 0 });
    }
  }
  const n = rows.length;
  const f32 = (g: (r: (typeof rows)[0]) => number) => Float32Array.from(rows, g);
  const cat = (name: string, categories: string[], g: (r: (typeof rows)[0]) => number) => ({ name, kind: 'category', categories, data: Uint32Array.from(rows, g), min: 0, max: categories.length - 1 }) as AttributeColumn;
  const num = (name: string, g: (r: (typeof rows)[0]) => number) => ({ name, kind: 'number', data: f32(g), min: 0, max: 1 }) as AttributeColumn;
  return {
    id: 'people',
    name: 'people',
    count: n,
    px: f32((r) => r.x),
    py: new Float32Array(n),
    pz: f32((r) => r.z),
    time: f32((r) => r.t),
    yaw: f32((r) => r.yaw),
    pitch: null,
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: Array.from({ length: PEOPLE + 1 }, (_, p) => `u${p}`),
    personShared: new Uint8Array(PEOPLE + 1),
    personTeam: Uint16Array.from({ length: PEOPLE + 1 }, (_, p) => p % 2),
    bounds: { minX: -100, minY: 0, minZ: -100, maxX: 2000, maxY: 1, maxZ: 100 },
    timeRange: [0, SECONDS],
    attrs: [cat('kind', ['soldier', 'truck'], (r) => (r.p === PEOPLE ? 1 : 0)), cat('stance', ['stand', 'crouch', 'prone'], (r) => r.stance), num('lean', (r) => r.lean), num('airborne', (r) => r.air)],
    warnings: [],
  } as unknown as Dataset;
}

function trackOf(d: Dataset, p: number, leg: number): PersonTrack {
  const rows: number[] = [];
  for (let i = 0; i < d.count; i++) if (d.personId![i] === p) rows.push(i);
  const g = trackSteps(d, postureColumns(d), { rows, from: 0, to: rows.length }, leg, 0);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

describe('GPU tracks: people', () => {
  it('packs how a person holds themselves into a key', () => {
    const w = packPerson({ ...personNow(), phase: 7.25, level: 2, supine: true, lean: -1, air: 1 }, true, 10 * AIM_STEP);
    expect(w & 1023).toBe(256);
    expect((w >>> 10) & 127).toBe(126);
    expect((w >>> 17) & 7).toBe(7);
    expect((w >>> 20) & 31).toBe(0);
    expect(w >>> 25).toBe(73);
    const rest = packPerson(personNow(), false, NaN);
    expect((rest >>> 10) & 127).toBe(0);
    expect((rest >>> 17) & 7).toBe(0);
    expect((rest >>> 20) & 31).toBe(15);
    expect(rest >>> 25).toBe(63);
  });

  it('marks the people of a store, not its vehicles', () => {
    const s = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    expect(s.keysAim).toBeTruthy();
    for (let i = 0; i < s.tracks; i++) {
      const flags = s.trackData[i * TRACK_U32 + 5];
      const person = s.personOf[i] < PEOPLE;
      expect(!!(flags & FLAG_PERSON)).toBe(person);
      if (person) expect(flags & FLAG_AIM).toBe(0);
    }
  });

  it('gives the GPU the stride, stance, lean and jump the CPU draws, forwards and backwards', () => {
    const d = dataset();
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const f = trackFloats(s.trackData);
    const pose = emptyPose();
    const out = [0, 0, 0];
    const now = personNow();
    let compared = 0;
    let flying = 0;
    for (let i = 0; i < s.tracks; i++) {
      const p = s.personOf[i];
      if (p >= PEOPLE) continue;
      const leg = Math.min(2, f[i * TRACK_U32 + 4]) * 0.52;
      const cpu = trackOf(d, p, leg);
      let offset = NaN;
      const times = Array.from({ length: 400 }, (_, k) => 1 + (k * (SECONDS - 2)) / 400);
      for (const t of i % 2 ? [...times].reverse() : times) {
        expect(evaluateTrack(s, i, t, Infinity, pose)).toBe(true);
        personInstance(s, i, t, pose, 1, NaN, out);
        cpu.at(t, NaN, NaN, now);
        const st = stanceParts(out[2]);
        const po = poseParts(out[1]);
        // The keys hold the level the way between two stances had there; between them straight.
        expect(Math.abs(st.level - now.level), `u${p} at ${t}`).toBeLessThan(0.25);
        if (now.level === 0 || now.level === 2) expect(Math.abs(st.level - now.level)).toBeLessThan(0.25);
        expect(Math.abs(po.lean - now.lean)).toBeLessThan(0.5);
        expect(po.action).toBe(0);
        expect(st.legs).toBeCloseTo(now.legs, 0);
        if (st.air > 0.5) flying++;
        if (now.speed > 0.3) {
          // The same place in the stride at the same moment: no foot slides further than a few per cent of a step.
          const phase = out[0] - Math.floor(out[0]);
          if (Number.isNaN(offset)) offset = phase - now.phase;
          let off = phase - now.phase - offset;
          off -= Math.round(off);
          expect(Math.abs(off), `u${p} at ${t}`).toBeLessThan(0.06);
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(2500);
    expect(flying).toBeGreaterThan(10);
  });

  it('lets a killed person fall over and lie', () => {
    const s = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    const pose = emptyPose();
    const out = [0, 0, 0];
    evaluateTrack(s, 0, 5, Infinity, pose);
    let last = -1;
    for (const since of [0, 0.2, 0.4, 0.7, 5]) {
      personInstance(s, 0, 5, pose, 1, since, out);
      const p = poseParts(out[1]);
      expect(p.action).toBe(5);
      expect(p.progress).toBeGreaterThanOrEqual(last);
      last = p.progress;
    }
    expect(last).toBe(1);
  });

  it('is in the place pass', () => {
    expect(PLACE_WGSL).toContain('fn personInstance(');
    expect(PLACE_WGSL).toContain(`(flags & ${FLAG_PERSON}u) != 0u`);
  });
});
