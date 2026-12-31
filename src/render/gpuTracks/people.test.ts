import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import { personNow, PersonTrack, postureColumns, trackSteps } from '../../figures/personMotion';
import { ACTION, AIM_STEP, GAIT_MARK, poseParts, SPEED_STEPS, stanceParts, WEAPON } from '../../figures/personRig';
import { isAboard, KEY_ABOARD, KEY_ACT } from './personWord';
import { emptyPose, evaluateTrack } from './evaluate';
import { packPerson, PEOPLE_WGSL, personInstance, personWordsNow } from './people';
import { FLAG_AIM, FLAG_PERSON, gpuTrackStore, RING_MESH, setDeadSpan, TRACK_U32, trackFloats } from './store';
import { INSTANCE_STRIDE } from '../../figures/instances';
import { trackRuns } from './gpuLayout';
import { nearFigures } from './near';
import { teamRingMesh } from '../../figures/replay';
import { useTeamTint } from '../../ui/teamTint';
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

  it('has nobody in a vehicle standing in its roof: their keys aboard say so, and getting in is no jump of the stance', () => {
    const d = dataset();
    // The first person is in the truck from 5 s to 12 s.
    const inside = (i: number) => d.personId![i] === 0 && d.time![i] >= 5 && d.time![i] <= 12;
    const cat = (name: string, v: string) => ({ name, kind: 'category', categories: ['', v], data: Uint32Array.from({ length: d.count }, (_, i) => (inside(i) ? 1 : 0)), min: 0, max: 1 }) as AttributeColumn;
    const s = gpuTrackStore({ ...d, timeSorted: true, attrs: [...d.attrs, cat('RidingUnit', `u${PEOPLE}`), cat('Riding', 'Truck')] } as Dataset, { maxKeys: 1 << 20 })!;
    const pose = emptyPose();
    const out = [0, 0, 0];
    const tracks = Array.from({ length: s.tracks }, (_, i) => i);
    const aboard = (p: number, t: number) => tracks.filter((i) => s.personOf[i] === p && evaluateTrack(s, i, t, Infinity, pose)).map(() => isAboard(s.keysAim![pose.key]));
    expect([2, 8, 15].map((t) => aboard(0, t)[0])).toEqual([false, true, false]);
    expect(aboard(1, 8)[0]).toBe(false);
    // Another match loaded, where the same person walks at that moment: on foot in its keys.
    const other = (i: number) => d.personId![i] === 0 && Math.round(d.time![i] * HZ) % 2 === 1;
    const two = gpuTrackStore({ ...d, timeSorted: true, sessionId: Uint32Array.from({ length: d.count }, (_, i) => (other(i) ? 1 : 0)), sessionLabels: ['a', 'b'], attrs: [...d.attrs, { ...cat('RidingUnit', `u${PEOPLE}`), data: Uint32Array.from({ length: d.count }, (_, i) => (inside(i) && !other(i) ? 1 : 0)) }, { ...cat('Riding', 'Truck'), data: Uint32Array.from({ length: d.count }, (_, i) => (inside(i) && !other(i) ? 1 : 0)) }] } as Dataset, { maxKeys: 1 << 20 })!;
    let seen = 0;
    for (let k = 0; k < two.keyRow!.length; k++) {
      const row = two.keyRow![k];
      if (d.personId![row] !== 0) continue;
      if (other(row)) seen++;
      if (other(row) || inside(row)) expect(isAboard(two.keysAim![k]), `row ${row}`).toBe(!other(row));
    }
    expect(seen).toBeGreaterThan(0);
    const i = tracks.find((k) => s.personOf[k] === 0)!;
    for (let t = 4; t < 5; t += 0.05) {
      evaluateTrack(s, i, t, Infinity, pose);
      if (isAboard(s.keysAim![pose.key])) continue;
      personInstance(s, i, t, pose, 1, NaN, out);
      expect(stanceParts(out[2]).level, `at ${t}`).toBeLessThan(0.05);
    }
    // The figures near the camera (WebGL2) leave them out too.
    const view = Float32Array.of(1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1);
    const near = (t: number) => nearFigures(s, { t, viewProj: view, camera: [0, 100, 0], focalPx: 0, orthoPx: 0.002, minPixels: 0, stale: Infinity, scale: 1, fullPx: 40, dartPx: 5, visible: null, noWeapons: false, farMode: 0 }).reduce((n, f) => n + (f.mesh.person ? f.count : 0), 0);
    expect(near(4)).toBe(PEOPLE);
    expect(near(8)).toBe(PEOPLE - 1);
    for (const w of [PLACE_WGSL, PEOPLE_WGSL]) expect(w).toContain(`& ${KEY_ABOARD}u) == ${KEY_ABOARD}u`);
  });

  it('holds the arms as the rows say: the weapon state, hands up, cuffed (as the CPU figures)', () => {
    const d = dataset();
    const words = ['', 'ads', 'low_ready', 'holstered'];
    const code = (p: number, t: number) => (p === 1 ? (t < 5 ? 1 : t < 10 ? 2 : 3) : 0);
    const n = d.count;
    const weapon = new Uint32Array(n);
    const hands = new Float32Array(n);
    const cuffs = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      weapon[i] = code(d.personId![i], d.time![i]);
      hands[i] = d.personId![i] === 3 && d.time![i] > 8 ? 1 : 0;
      cuffs[i] = d.personId![i] === 5 && d.time![i] > 8 ? 1 : 0;
    }
    d.attrs.push({ name: 'weaponState', kind: 'category', categories: words, data: weapon, min: 0, max: 3 } as AttributeColumn);
    d.attrs.push({ name: 'surrendered', kind: 'number', data: hands, min: 0, max: 1 } as AttributeColumn);
    d.attrs.push({ name: 'arrested', kind: 'number', data: cuffs, min: 0, max: 1 } as AttributeColumn);
    const cowering = new Uint32Array(n);
    for (let i = 0; i < n; i++) cowering[i] = d.personId![i] === 0 && d.time![i] > 8 ? 1 : 0;
    d.attrs.push({ name: 'behaviour', kind: 'category', categories: ['normal', 'cowering'], data: cowering, min: 0, max: 1 } as AttributeColumn);
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const pose = emptyPose();
    const out = [0, 0, 0];
    const at = (p: number, t: number) => {
      const i = Array.from(s.personOf).indexOf(p);
      expect(evaluateTrack(s, i, t, Infinity, pose)).toBe(true);
      personInstance(s, i, t, pose, 1, NaN, out);
      return poseParts(out[1]);
    };
    expect(at(1, 2)).toMatchObject({ action: ACTION.weapon });
    expect(Math.round(at(1, 2).progress * 63)).toBe(WEAPON.ads);
    expect(Math.round(at(1, 7).progress * 63)).toBe(WEAPON.low);
    expect(Math.round(at(1, 15).progress * 63)).toBe(WEAPON.holstered);
    expect(at(3, 12)).toMatchObject({ action: ACTION.surrender, progress: 1 });
    expect(at(5, 12)).toMatchObject({ action: ACTION.cuffed, progress: 1 });
    expect(at(0, 4).action).toBe(0);
    expect(Math.round(at(0, 12).progress * 63)).toBe(WEAPON.cower);
    // A dead person falls whatever the arms did.
    at(1, 2);
    personInstance(s, Array.from(s.personOf).indexOf(1), 2, pose, 1, 5, out);
    expect(poseParts(out[1]).action).toBe(ACTION.dead);
    // The key word keeps the arms in its four low bits and the stride above them.
    const w = packPerson({ ...personNow(), phase: 0.5 }, false, NaN, KEY_ACT.cuffed);
    expect([w & 15, (w >>> 4) & 63]).toEqual([KEY_ACT.cuffed, 32]);
  });

  it('gives the hit marks the words each person is drawn by, walking, crouched and dead', () => {
    const s = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    // Dead from half way on.
    setDeadSpan(s.trackData, 3 * TRACK_U32, 32768);
    const view = new Float32Array([1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1]);
    const pose = emptyPose();
    const seen = new Set<number>();
    for (const t of [3, 7.3, 10.6, 13]) {
      const drawn = nearFigures(s, { t, viewProj: view, camera: [0, 100, 0], focalPx: 0, orthoPx: 0.002, minPixels: 0, stale: 5, scale: 1, fullPx: 40, dartPx: 5, visible: null, noWeapons: false, farMode: 0 }).filter((b) => b.mesh.person);
      let people = 0;
      for (let i = 0; i < s.tracks; i++) {
        const words = [0, 0, 0];
        evaluateTrack(s, i, t, 5, pose);
        if (!personWordsNow(s, i, t, pose, words, 1, false)) continue;
        people++;
        const at = drawn.flatMap((b) => Array.from({ length: b.count }, (_, k) => b.data.subarray(k * INSTANCE_STRIDE, (k + 1) * INSTANCE_STRIDE))).find((o) => Math.hypot(o[0] - pose.x, o[2] - pose.z) < 0.01)!;
        // The gait and stance as drawn; the pose but for the team's tint in it.
        expect([at[11], at[8]]).toEqual([Math.fround(words[0]), Math.fround(words[2])]);
        expect(poseParts(at[15]).action).toBe(poseParts(words[1]).action);
        expect(poseParts(at[15]).progress).toBeCloseTo(poseParts(words[1]).progress, 5);
        seen.add(poseParts(words[1]).action);
      }
      expect(people).toBe(PEOPLE);
    }
    expect(seen.has(5)).toBe(true);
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

  it('walks a figure larger than life slower for its legs, as the CPU draws it, in the same stride', () => {
    // The CPU's gait word takes the speed over the figure's size (`FigureReplay.personWords`: speedQ(speed / big)). The GPU's took
    // the true speed: at figure size 3 every runner was drawn in a stride three times too long, a split (2026-12-22).
    const s = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    const pose = emptyPose();
    const one = [0, 0, 0];
    const three = [0, 0, 0];
    const speedOf = (w: number) => Math.floor(w - GAIT_MARK) / SPEED_STEPS;
    let running = 0;
    for (let i = 0; i < s.tracks; i++) {
      if (s.personOf[i] >= PEOPLE) continue;
      for (let t = 1; t < SECONDS - 1; t += 0.25) {
        expect(evaluateTrack(s, i, t, Infinity, pose)).toBe(true);
        personInstance(s, i, t, pose, 1, NaN, one);
        personInstance(s, i, t, pose, 1, NaN, three, 3);
        expect(Math.abs(speedOf(three[0]) - speedOf(one[0]) / 3), `track ${i} at ${t}`).toBeLessThanOrEqual(1 / SPEED_STEPS);
        expect(three[0] % 1).toBeCloseTo(one[0] % 1, 6);
        expect(three.slice(1)).toEqual(one.slice(1));
        if (speedOf(one[0]) > 3) running++;
      }
    }
    expect(running).toBeGreaterThan(100);
    // The place pass the same: the figure's size over true size from its uniform.
    expect(PEOPLE_WGSL).toMatch(/dead : f32, big : f32, walk : f32\) -> vec3<f32>/);
    expect(PEOPLE_WGSL).toContain('speed / max(big, ');
    expect(PLACE_WGSL).toContain('deadFor, u.lod.y / u.lod.x, select(pathSpeed(k, first, last, gaps), 0.0, kb == k))');
  });

  it('lets people stand where the recording jumps faster than anyone runs, as the CPU does', () => {
    // A recording in another unit than metres (the gate's synthetic CS2 match: 250 units a second, no size said, so
    // 250 m/s): the CPU's people stand there (`personMotion.ts` TOO_FAST, no strides for a jump), the GPU's ran flat out
    // in a split (2026-12-22).
    const d = dataset();
    const far = { ...d, px: d.px.map((x) => x * 40), pz: d.pz.map((z) => z * 40) } as Dataset;
    const s = gpuTrackStore(far, { maxKeys: 1 << 20 })!;
    const f = trackFloats(s.trackData);
    const pose = emptyPose();
    const out = [0, 0, 0];
    const now = personNow();
    let compared = 0;
    for (let i = 0; i < s.tracks; i++) {
      const p = s.personOf[i];
      if (p >= PEOPLE || p % 5 === 4) continue;
      const cpu = trackOf(far, p, Math.min(2, f[i * TRACK_U32 + 4]) * 0.52);
      for (let t = 1; t < SECONDS - 1; t += 0.5) {
        expect(evaluateTrack(s, i, t, Infinity, pose)).toBe(true);
        personInstance(s, i, t, pose, 1, NaN, out);
        cpu.at(t, NaN, NaN, now);
        expect(now.speed).toBe(0);
        expect(Math.floor(out[0] - GAIT_MARK), `u${p} at ${t}`).toBe(0);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(200);
    expect(PLACE_WGSL).toContain('fn pathSpeed(');
    expect(PLACE_WGSL).toContain('chord <= 0.5 + 14.0 * h');
  });

  it('takes the speed over the way gone about now, as the CPU: one shuffling on the spot does not run', () => {
    // Held at a place, the synthetic CS2 players step about a metre and a half to and fro every sixteenth of a second.
    // The curve between two such keys goes at 20 m/s; the CPU's speed is the way gone over 0.4 s, jumps left out.
    const P = 2;
    const HZ = 16;
    const n = 20 * HZ;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const px = new Float32Array(P * n);
    const pz = new Float32Array(P * n);
    const time = new Float32Array(P * n);
    const personId = new Uint32Array(P * n);
    const at = [
      [0, 0],
      [50, 0],
    ];
    for (let r = 0; r < P * n; r++) {
      const p = r % P;
      if (p === 0) {
        at[0][0] += (rnd() - 0.5) * 3;
        at[0][1] += (rnd() - 0.5) * 3;
      } else at[1][0] += 4 / HZ;
      px[r] = at[p][0];
      pz[r] = at[p][1];
      time[r] = Math.floor(r / P) / HZ;
      personId[r] = p;
    }
    const d = {
      ...dataset(),
      count: P * n,
      px,
      py: new Float32Array(P * n),
      pz,
      time,
      yaw: null,
      personId,
      personLabels: ['shuffles', 'walks'],
      personShared: new Uint8Array(P),
      personTeam: new Uint16Array(P),
      timeRange: [0, (n - 1) / HZ],
      attrs: [],
    } as unknown as Dataset;
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const f = trackFloats(s.trackData);
    const pose = emptyPose();
    const out = [0, 0, 0];
    const now = personNow();
    const sum = [0, 0, 0];
    for (let i = 0; i < s.tracks; i++) {
      const p = s.personOf[i];
      const cpu = trackOf(d, p, Math.min(2, f[i * TRACK_U32 + 4]) * 0.52);
      for (let t = 2; t < 18; t += 0.37) {
        expect(evaluateTrack(s, i, t, Infinity, pose)).toBe(true);
        personInstance(s, i, t, pose, 1, NaN, out);
        cpu.at(t, NaN, NaN, now);
        const off = Math.abs(Math.floor(out[0] - GAIT_MARK) / SPEED_STEPS - now.speed);
        // The keys leave out some of the shuffle's samples: alike over time, not at every moment.
        if (p === 0) {
          sum[0] += off;
          sum[1] += now.speed;
          sum[2]++;
        } else expect(off, `walks at ${t}`).toBeLessThanOrEqual(1 / SPEED_STEPS);
        if (p === 1) expect(now.speed).toBeCloseTo(4, 1);
      }
    }
    // The CPU's shuffle goes at some 9 m/s on average (its steps within TOO_FAST count); the curve's was over 16.
    expect(sum[1] / sum[2]).toBeGreaterThan(5);
    expect(sum[0] / sum[2]).toBeLessThan(0.3);
  });

  it('is in the place pass', () => {
    expect(PLACE_WGSL).toContain('fn personInstance(');
    expect(PLACE_WGSL).toContain(`(flags & ${FLAG_PERSON}u) != 0u`);
  });
});

/**
 * The ring under a person's feet (2026-12-22): the CPU draws one under every living person at every team colour
 * setting, the GPU path drew none, and the figure gate's pose check saw the CPU's people larger (median 0.89).
 */
describe('GPU tracks: the ring under a person', () => {
  it('has the rings after the darts and room for one under every person', () => {
    const s = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    expect(s.meshes[RING_MESH]).toBe(teamRingMesh(1));
    expect(s.meshes[RING_MESH + 1]).toBe(teamRingMesh(2));
    const r = trackRuns(s, 1e9);
    expect(r.runRoom[RING_MESH]).toBe(PEOPLE);
    expect(r.runRoom[RING_MESH + 1]).toBe(PEOPLE);
  });

  it('puts one under every person drawn near, thin or wide by the team colour setting, none under the truck', () => {
    const s = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    const view = new Float32Array([1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1]);
    const near = () => nearFigures(s, { t: 10, viewProj: view, camera: [0, 100, 0], focalPx: 0, orthoPx: 0.002, minPixels: 0, stale: 5, scale: 1, fullPx: 40, dartPx: 5, visible: null, noWeapons: false, farMode: 0 });
    const was = useTeamTint.getState().setting;
    try {
      for (const [setting, ring] of [['off', 1], ['subtle', 1], ['strong', 2]] as const) {
        useTeamTint.getState().set(setting);
        const list = near();
        const rings = list.filter((b) => b.mesh === teamRingMesh(ring));
        const people = list.filter((b) => b.mesh.person).reduce((n, b) => n + b.count, 0);
        expect(people).toBe(PEOPLE);
        expect(rings.reduce((n, b) => n + b.count, 0)).toBe(PEOPLE);
        expect(list.some((b) => b.mesh === teamRingMesh(ring === 1 ? 2 : 1))).toBe(false);
      }
    } finally {
      useTeamTint.getState().set(was);
    }
  });

  it('is in the place pass: a ring for a living person on foot, from the rings\' runs', () => {
    expect(PLACE_WGSL).toContain(`if (person && ride == 0u && deadFor < 0.0 && ${RING_MESH + 1}u < u.n.y)`);
    expect(PLACE_WGSL).toContain(`let rm = ${RING_MESH}u + select(0u, 1u, ((u.m.z >> 2u) & 3u) == 2u);`);
  });
});
