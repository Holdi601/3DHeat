import { describe, expect, it } from 'vitest';
import { STANCE_MARK } from '../figures/personRig';
import { INSTANCE_STRIDE } from '../figures/instances';
import { MotionModel } from '../figures/motion';
import { datasetOf, tankRows, type Row } from '../nearmiss/fixture';
import { nearMissesOf } from '../nearmiss/model';
import { figureGlslFs, withLogDepth } from '../render/figureShaders';
import type { AxisMapping, Dataset, GeoReference } from '../state/types';
import { geoFrame } from '../world/geoFrame';
import { cameraFrame, project, type GlobeCamera } from './camera';
import { EarthPlace } from './earthPlace';
import { GroundShift } from './earthShots';
import { EarthUnits, type UnitsView } from './earthUnits';
import { ecefToGeodetic, enuBasis, geodeticToEcef, WGS84, type Vec3d } from './geodesy';
import { onGround, PIECE_BEGINS, TRAIL_STRIDE, Trails } from './trails';
import { firstLook } from './unitsStore';

/** Made-up recordings placed like the real ones: a plane round a point (ACMI, simulators) and a DCS theatre. */
const PLANE: GeoReference = { lat0: 47.5, lon0: 8.5, projection: 'tangent-plane', east: 'x', north: 'z', up: 'y' } as GeoReference;
const SOUTH: GeoReference = { ...PLANE, lat0: -33.9, lon0: 151.2 } as GeoReference;
const DCS: GeoReference = { lat0: 42, lon0: 42, projection: 'dcs-tm', theatre: 'Caucasus' } as GeoReference;

function placed(rows: Row[], geo: GeoReference, axes: Partial<AxisMapping> = {}): Dataset {
  const d = datasetOf(rows, axes) as Dataset;
  const min = (a: Float32Array) => a.reduce((x, y) => Math.min(x, y), Infinity);
  const max = (a: Float32Array) => a.reduce((x, y) => Math.max(x, y), -Infinity);
  return Object.assign(d, {
    geo,
    teamId: null,
    teamLabels: [],
    timeRange: [min(d.time!), max(d.time!)],
    bounds: { minX: min(d.px), maxX: max(d.px), minY: min(d.py), maxY: max(d.py), minZ: min(d.pz), maxZ: max(d.pz) },
  });
}

const exact = (d: Dataset, x: number, y: number, z: number): Vec3d => {
  const [lat, lon, h] = geoFrame(d)!.latLon(x, y, z);
  return geodeticToEcef(WGS84, lat, lon, h);
};

describe('a recording placed on the earth', () => {
  it('is where the projection says, to a tenth of a millimetre, from the ground to 20 km up and hundreds of kilometres out', () => {
    for (const geo of [PLANE, SOUTH, DCS]) {
      const d = placed([{ time: 0, who: 'a' }, { time: 1, who: 'a', x: 1 }], geo);
      const p = new EarthPlace(geoFrame(d)!);
      let worst = 0;
      const out = [0, 0, 0];
      for (let i = 0; i < 400; i++) {
        const x = Math.sin(i * 12.9) * 250_000 - (geo === DCS ? 100_000 : 0);
        const z = Math.sin(i * 78.2) * 250_000 + (geo === DCS ? 400_000 : 0);
        const y = (i % 5) * 5000;
        const e = exact(d, x, y, z);
        p.ecef(x, y, z, out);
        worst = Math.max(worst, Math.hypot(out[0] - e[0], out[1] - e[1], out[2] - e[2]));
      }
      expect(worst).toBeLessThan(1e-4);
    }
  });

  it('has its directions turned with the ground: up is up, and ahead is where the next metre lies', () => {
    for (const geo of [PLANE, SOUTH, DCS]) {
      const d = placed([{ time: 0, who: 'a' }, { time: 1, who: 'a', x: 1 }], geo);
      const p = new EarthPlace(geoFrame(d)!);
      const [x, z] = geo === DCS ? [-150_000, 550_000] : [60_000, -90_000];
      const D = p.directions(x, z);
      const a = exact(d, x, 0, z);
      for (const [k, b] of [[0, exact(d, x + 10, 0, z)], [1, exact(d, x, 10, z)], [2, exact(d, x, 0, z + 10)]] as const) {
        const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        const cos = ((b[0] - a[0]) * D[k * 3] + (b[1] - a[1]) * D[k * 3 + 1] + (b[2] - a[2]) * D[k * 3 + 2]) / l;
        expect(cos).toBeGreaterThan(0.99999);
      }
    }
  });
});

/** An aircraft going north-east at 200 m/s and 3 km, a tank standing, a man walking. */
function scene(geo: GeoReference): Dataset {
  const rows: Row[] = [];
  for (let t = 0; t <= 60; t++) {
    rows.push({ time: t, who: 'Falcon', x: t * 141.4, y: 3000, z: t * 141.4, Name: 'F-16C', Type: 'Air+FixedWing' });
    rows.push({ time: t, who: 'Tank', x: 500, y: 408, z: 200, Name: 'M1A2', Type: 'Ground+Tank' });
    rows.push({ time: t, who: 'Walker', x: 520 + t * 1.4, y: 408, z: 200, Name: 'Infantry', Type: 'Ground+Light+Human+Infantry' });
  }
  return placed(rows, geo);
}

function look(d: Dataset, over: Partial<UnitsView> = {}, cam: Partial<GlobeCamera> = {}): { u: EarthUnits; v: UnitsView } {
  const [lat, lon] = geoFrame(d)!.latLon(500, 0, 200);
  const camera = cameraFrame(WGS84, { lat, lon, height: 400, range: 300, heading: 0.4, tilt: 1, ...cam }, 1600, 900);
  const v: UnitsView = { time: 30.4, session: -1, camera, dpr: 1, heightAt: () => 400, now: 1000, minPixels: 0, stale: 10, ...over };
  const u = new EarthUnits(d, geoFrame(d)!);
  u.build(v);
  return { u, v };
}

describe('units on the globe', () => {
  it('draws every figure where the unit is: the instance through its matrix lands on the unit', () => {
    for (const geo of [PLANE, SOUTH]) {
      const d = scene(geo);
      const { u, v } = look(d);
      expect(u.count).toBe(3);
      const seen: number[] = [];
      for (const b of u.figures.batches.list) {
        for (let i = 0; i < b.count; i++) {
          const o = i * INSTANCE_STRIDE;
          const [x, y, z] = b.data.subarray(o, o + 3);
          const M = u.viewProj;
          const w = M[3] * x + M[7] * y + M[11] * z + M[15];
          const sx = ((M[0] * x + M[4] * y + M[8] * z + M[12]) / w + 1) * 800;
          const sy = (1 - (M[1] * x + M[5] * y + M[9] * z + M[13]) / w) * 450;
          for (let k = 0; k < 3; k++) {
            const s = project(v.camera, [u.at[k * 3], u.at[k * 3 + 1], u.at[k * 3 + 2]]);
            if (s && Math.hypot(s.x - sx, s.y - sy) < 0.05) seen.push(k);
          }
          // True size in metres, whatever the projection.
          expect(b.data[o + 3]).toBeCloseTo(1, 5);
        }
      }
      expect(new Set(seen).size).toBe(3);
    }
  });

  it('points an aircraft where it flies on the earth, level with the horizon there', () => {
    for (const geo of [PLANE, SOUTH, DCS]) {
      const shift = geo === DCS ? { x: -150_000, z: 550_000 } : { x: 0, z: 0 };
      const d = scene(geo);
      for (let i = 0; i < d.count; i++) {
        d.px[i] += shift.x;
        d.pz[i] += shift.z;
      }
      Object.assign(d.bounds, { minX: d.bounds.minX + shift.x, maxX: d.bounds.maxX + shift.x, minZ: d.bounds.minZ + shift.z, maxZ: d.bounds.maxZ + shift.z });
      const [lat, lon] = geoFrame(d)!.latLon(4300 + shift.x, 0, 4300 + shift.z);
      const at = { lat, lon, height: 400, range: 3000, heading: 0, tilt: 0.5 };
      const { u } = look(d, {}, at);
      const i = u.indexOf(d.personLabels.indexOf('Falcon'));
      const here = [u.at[i * 3], u.at[i * 3 + 1], u.at[i * 3 + 2]] as Vec3d;
      const later = new EarthUnits(d, geoFrame(d)!);
      later.build({ time: 31.4, session: -1, camera: cameraFrame(WGS84, at, 1600, 900), dpr: 1, heightAt: () => 400, now: 0, minPixels: 0, stale: 10 });
      const go = [0, 1, 2].map((k) => later.at[i * 3 + k] - here[k]);
      const l = Math.hypot(...go);
      const { east, north, up } = enuBasis(lat, lon);
      const way = [go[0] * east[0] + go[1] * east[1] + go[2] * east[2], go[0] * up[0] + go[1] * up[1] + go[2] * up[2], -(go[0] * north[0] + go[1] * north[1] + go[2] * north[2])].map((x) => x / l);
      // The instance flying the same way, among all drawn.
      let best = -1;
      for (const b of u.figures.batches.list) {
        for (let k = 0; k < b.count; k++) {
          const o = k * INSTANCE_STRIDE;
          if (b.data[o + 1] > -2000 && Math.abs(b.data[o + 9]) > 0.9) best = Math.max(best, b.data[o + 4] * way[0] + b.data[o + 5] * way[1] + b.data[o + 6] * way[2]);
        }
      }
      expect(best).toBeGreaterThan(0.9999);
    }
  });

  it('does not shake: a step of the camera moves nothing on the earth, to a hundredth of a millimetre a metre', () => {
    const d = scene(PLANE);
    const a = look(d);
    const b = look(d, {}, { range: 299.99, heading: 0.4001 });
    for (let i = 0; i < 9; i++) expect(Math.abs(a.u.at[i] - b.u.at[i])).toBeLessThan(1e-6);
  });

  it('stands the ground on the globe, whatever height the game gave it, and leaves aircraft at theirs', () => {
    const d = scene(PLANE);
    for (const ground of [400, 391, 418]) {
      const { u } = look(d, { heightAt: () => ground });
      const h = (who: string) => {
        const i = u.indexOf(d.personLabels.indexOf(who));
        return ecefToGeodetic(WGS84, u.at[i * 3], u.at[i * 3 + 1], u.at[i * 3 + 2])[2];
      };
      expect(h('Tank')).toBeCloseTo(ground, 2);
      expect(h('Walker')).toBeCloseTo(ground, 2);
      expect(h('Falcon')).toBeCloseTo(3000, 2);
    }
    // A flat map has no heights: what stands is on it.
    const { u } = look(d, { heightAt: null });
    expect(u.heights[u.indexOf(d.personLabels.indexOf('Tank'))]).toBeCloseTo(0, 2);
  });

  it('keeps somebody high over the ground up there, with no step on the way', () => {
    expect(onGround(2400, 400, false)).toBe(2400);
    expect(onGround(420, 400, false)).toBe(400);
    let last = onGround(400, 400, false);
    for (let h = 400; h < 520; h += 0.5) {
      const now = onGround(h, 400, false);
      expect(now - last).toBeGreaterThanOrEqual(0);
      expect(now - last).toBeLessThan(2);
      last = now;
    }
  });

  it('keeps a person upright and its way of standing whole', () => {
    const { u } = look(scene(PLANE));
    const people = u.figures.batches.list.filter((b) => b.mesh.person && b.count);
    expect(people.length).toBeGreaterThan(0);
    for (const b of people) {
      expect(b.data[8] > STANCE_MARK - 0.5 ? b.data[9] : 1).toBeCloseTo(1, 5);
      expect(Math.abs(b.data[5])).toBeLessThan(0.01);
    }
  });

  it('finds the unit under the pointer, and none beside it', () => {
    const d = scene(PLANE);
    const { u, v } = look(d);
    const i = u.indexOf(d.personLabels.indexOf('Tank'));
    const s = u.screen(v.camera, i)!;
    expect(u.persons[u.hit(v.camera, s.x + 2, s.y - 1, 14)]).toBe(d.personLabels.indexOf('Tank'));
    expect(u.hit(v.camera, 5, 5, 14)).toBe(-1);
  });
});

describe('the view and a recording', () => {
  it('goes to each recording once, also after the earth was looked at, and not back again', () => {
    const r = (name: string, box: [number, number, number, number]) => ({ on: true, recording: { name, from: 0, to: 9, matches: [], box } });
    const alps = r('a.acmi', [46, 7, 47, 8]);
    expect(firstLook({ on: true, recording: null })).toBe(false);
    expect(firstLook({ ...alps, on: false })).toBe(false);
    expect(firstLook(alps)).toBe(true);
    expect(firstLook(alps)).toBe(false);
    // Another match of the same file is at the same place.
    expect(firstLook({ on: true, recording: { ...alps.recording, from: 20, to: 40 } })).toBe(false);
    expect(firstLook(r('b.acmi', [41, 40, 44, 43]))).toBe(true);
  });
});

describe('trails on the globe', () => {
  const made = (d: Dataset, session = -1) => {
    const u = new EarthUnits(d, geoFrame(d)!);
    const model = MotionModel.of(d)!;
    const g = Trails.make(model, u.place, session, (p) => u.trail(model, p));
    let r = g.next();
    while (!r.done) r = g.next();
    return { t: r.value, u, model };
  };
  const at = (t: Trails, i: number) => [0, 1, 2].map((k) => t.data[i * TRAIL_STRIDE + k] + t.data[i * TRAIL_STRIDE + 3 + k]);

  it('follow the way flown to a third of a metre, with far fewer points on a straight one', () => {
    const rows: Row[] = [];
    // Straight for two minutes, then a full circle.
    for (let i = 0; i <= 2400; i++) {
      const s = i / 10;
      const a = Math.max(0, s - 120) * 0.05;
      rows.push({ time: s, who: 'A', x: (s < 120 ? s * 200 : 24_000 + Math.sin(a) * 4000), y: 5000, z: s < 120 ? 0 : 4000 - Math.cos(a) * 4000, Name: 'F-16C', Type: 'Air+FixedWing' });
    }
    const d = placed(rows, PLANE);
    const { t, u, model } = made(d);
    expect(t.count).toBeLessThan(rows.length / 7);
    const m = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, q: [0, 0, 0, 1] as [number, number, number, number], hasAttitude: false };
    let worst = 0;
    for (let s = 0.05; s < 239; s += 0.73) {
      model.at(0, s, -1, m);
      const e = [0, 0, 0];
      u.place.ecef(m.x, m.y, m.z, e);
      const k = t.pointAt(0, s);
      const a = at(t, k);
      const b = at(t, k + 1);
      const ab = b.map((v, i) => v - a[i]);
      const l2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
      const f = Math.max(0, Math.min(1, ((e[0] - a[0]) * ab[0] + (e[1] - a[1]) * ab[1] + (e[2] - a[2]) * ab[2]) / l2));
      worst = Math.max(worst, Math.hypot(...e.map((v, i) => v - a[i] - ab[i] * f)));
    }
    expect(worst).toBeLessThan(0.35);
  });

  it('do not join two matches, and show one match when asked', () => {
    const rows: Row[] = [];
    for (let i = 0; i < 100; i++) rows.push({ time: i, who: 'A', x: (i < 50 ? 0 : 90_000) + i * 100, y: 3000, z: Math.sin(i / 5) * 2000, Name: 'F-16C', Type: 'Air+FixedWing' });
    const d = placed(rows, PLANE);
    Object.assign(d, { sessionId: Uint32Array.from(rows, (_, i) => (i < 50 ? 0 : 1)), sessionLabels: ['one', 'two'] });
    const both = made(d).t;
    let begins = 0;
    for (let i = 0; i < both.count; i++) if (both.words[i * TRAIL_STRIDE + 8] & PIECE_BEGINS) begins++;
    expect(begins).toBe(2);
    const two = made(d, 1).t;
    expect(two.count).toBeGreaterThan(5);
    for (let i = 0; i < two.count; i++) expect(two.time(i)).toBeGreaterThanOrEqual(50);
  });

  it('hand over the stretch of time shown, each unit a piece of its own', () => {
    const { t } = made(scene(PLANE));
    const runs = t.runs(20, 25);
    // The tank never moves: its trail is a point or two; the others go through.
    expect(runs.length).toBeGreaterThanOrEqual(4);
    const places = t.places(runs);
    const all = places[places.length - 1];
    const whole = t.packed(runs, places, 0, all).slice();
    const words = new Uint32Array(whole.buffer);
    let o = 0;
    for (let k = 0; k < runs.length; k += 2) {
      expect(words[o * TRAIL_STRIDE + 8] & PIECE_BEGINS).not.toBe(0);
      o += runs[k + 1] - runs[k];
    }
    expect(all).toBe(o);
    // In parts it is the same, wherever they are cut.
    for (const part of [1, 3, 7]) {
      const out = new Uint32Array(all * TRAIL_STRIDE);
      for (let i = 0; i < all; i += part) {
        const q = t.packed(runs, places, i, Math.min(all, i + part));
        out.set(new Uint32Array(q.buffer, 0, q.length), i * TRAIL_STRIDE);
      }
      expect(out).toEqual(words);
    }
  });

  it('say which of their points the ground moved, so that only those go to the card again', () => {
    const { t } = made(scene(PLANE));
    const runs = t.runs(0, 60);
    const places = t.places(runs);
    const all = places[places.length - 1];
    const there = t.packed(runs, places, 0, all).slice();
    let tick = 0;
    let most = 0;
    for (let i = 0; i < 1000 && t.rounds < 2; i++) {
      if (!t.settle(runs, () => 431, 1, () => (tick += 0.4))) continue;
      for (let m = 0; m < t.moved.length; m += 3) {
        const [k, from, to] = t.moved.slice(m, m + 3);
        const at = places[k / 2] + from - runs[k];
        most = Math.max(most, to - from);
        there.set(t.packed(runs, places, at, at + to - from), at * TRAIL_STRIDE);
      }
      t.moved.length = 0;
    }
    expect(most).toBeGreaterThan(0);
    expect(new Uint32Array(there.buffer)).toEqual(new Uint32Array(t.packed(runs, places, 0, all).slice().buffer));
  });

  it('of the ground lie on the ground, a little at a time', () => {
    const { t, u } = made(scene(PLANE));
    const runs = t.runs(0, 60);
    const p = u.d.personLabels.indexOf('Walker');
    let tick = 0;
    for (let i = 0; i < 1000 && t.rounds < 2; i++) t.settle(runs, () => 431, 1, () => (tick += 0.4));
    const o = t.starts[p] * TRAIL_STRIDE;
    expect(t.heights[t.starts[p]] + t.data[o + 7]).toBeCloseTo(431, 1);
    // The aircraft's stays where it flew.
    expect(t.data[t.starts[u.d.personLabels.indexOf('Falcon')] * TRAIL_STRIDE + 7]).toBe(0);
  });
});

describe('the figures shader on the globe', () => {
  it('writes the ground\'s logarithmic depth in every variant', () => {
    for (const [a, b] of [[false, false], [true, false], [true, true]]) {
      const s = withLogDepth(figureGlslFs(a, b));
      expect(s.match(/gl_FragDepth = log2/g)).toHaveLength(1);
      expect(s.match(/uniform float uLogC;/g)).toHaveLength(1);
      expect(s.trimEnd().endsWith('}')).toBe(true);
    }
  });
});

describe('shots on the globe', () => {
  /** The scene with the tank firing east, a shell landing 900 m on, and a missile that hits the aircraft. */
  const fight = (geo: GeoReference): Dataset => {
    const rows = [...Array(61).keys()].flatMap((t): Row[] => [
      { time: t, who: 'Falcon', x: t * 141.4, y: 3000, z: t * 141.4, Name: 'F-16C', Type: 'Air+FixedWing', event: '' },
      { time: t, who: 'Tank', x: 500, y: 408, z: 200, Name: 'M1A2', Type: 'Ground+Tank', event: '' },
    ]);
    rows.push({ time: 30, who: 'Tank', x: 500, y: 408, z: 200, Name: 'M1A2', Type: 'Ground+Tank', event: 'shot', dir_x: 1, dir_y: 0, dir_z: 0 } as Row);
    rows.push({ time: 30.2, who: 'Shell', x: 1400, y: 405, z: 200, Name: '', Type: '', event: 'explosion' });
    for (let t = 25; t <= 32; t += 0.5) rows.push({ time: t, who: 'AIM', x: 3000 + (t - 25) * 700, y: 3000, z: 4000, Name: 'AIM-120C', Type: 'Weapon+Missile', event: '' });
    return placed(rows.sort((a, b) => a.time - b.time), geo);
  };
  const height = (v: UnitsView, x: number, y: number, z: number): number => {
    // From the drawing's frame back to the earth.
    const g = ecefToGeodetic(WGS84, ...v.camera.target);
    const { east: E, north: N, up: U } = enuBasis(g[0], g[1]);
    const e = v.camera.eye;
    const p = [0, 1, 2].map((k) => e[k] + E[k] * x + U[k] * y - N[k] * z) as Vec3d;
    return ecefToGeodetic(WGS84, ...p)[2];
  };

  it('fly and burst where they happened on the earth, near the ground on the ground drawn', () => {
    for (const geo of [PLANE, SOUTH]) {
      const d = fight(geo);
      for (const ground of [408, 391, null] as const) {
        const { u, v } = look(d, { time: 30.3, shots: true, heightAt: ground === null ? null : () => ground });
        expect(u.shots.count).toBeGreaterThan(0);
        // The fireballs of the shell's burst: around the ground as drawn there, not as the game had it.
        const drawn = ground ?? 0;
        const near: number[] = [];
        for (const b of u.shots.balls.list) for (let i = 0; i < b.count; i++) near.push(height(v, ...(Array.from(b.data.subarray(i * INSTANCE_STRIDE, i * INSTANCE_STRIDE + 3)) as Vec3d)));
        const burst = near.filter((h) => Math.abs(h - drawn) < 30);
        expect(burst.length).toBeGreaterThan(0);
        // The missile's smoke stays up where it flew.
        const { data, count } = u.shots.tris;
        let high = 0;
        for (let i = 0; i < count; i++) if (Math.abs(height(v, data[i * 7], data[i * 7 + 1], data[i * 7 + 2]) - 3000) < 40) high++;
        expect(high).toBeGreaterThan(0);
      }
    }
  });

  it('are left out when switched off, and those of units the charts leave out', () => {
    const d = fight(PLANE);
    expect(look(d, { time: 30.3 }).u.shots.count).toBe(0);
    const all = look(d, { time: 30.3, shots: true }).u.shots.count;
    const only = new Uint8Array(d.personLabels.length);
    only[d.personLabels.indexOf('Falcon')] = 1;
    expect(look(d, { time: 30.3, shots: true, shown: only }).u.shots.count).toBeLessThan(all);
  });

  it('burn on the unit as it is drawn, from when it caught fire until it is out', () => {
    const rows = [...Array(61).keys()].map((t): Row => ({ time: t, who: 'Tank', x: 500 + t * 5, y: 408, z: 200, Name: 'M1A2', Type: 'Ground+Tank', event: t === 20 ? 'fire_on' : t === 40 ? 'fire_off' : '' }));
    const d = placed(rows, PLANE);
    expect(look(d, { time: 10, shots: true, heightAt: () => 391 }).u.shots.count).toBe(0);
    expect(look(d, { time: 45, shots: true, heightAt: () => 391 }).u.shots.count).toBe(0);
    const { u, v } = look(d, { time: 30, shots: true, heightAt: () => 391 });
    expect(u.shots.count).toBe(1);
    const { data, count } = u.shots.tris;
    const h = Array.from({ length: count }, (_, i) => height(v, data[i * 7], data[i * 7 + 1], data[i * 7 + 2]));
    // On the ground as drawn (391 m), not the game's 408 m, and not moved twice.
    expect(Math.min(...h)).toBeGreaterThan(388);
    expect(Math.min(...h)).toBeLessThan(394);
  });

  it('leave their marks on the figure as it is drawn, however far off the recording\'s middle', () => {
    // 400 km east: a mark of a few centimetres is finer than a float of the recording's own coordinates there.
    const at = 400_000;
    const rows: Row[] = [...Array(41).keys()].map((t) => ({ time: t, who: 'Tank', x: at + t * 2, y: 408, z: 200, Name: 'M1A2', Type: 'Ground+Tank', event: '' }));
    for (const [t, z] of [[10, 0.4], [12, -0.6]]) rows.push({ time: t, who: 'Tank', x: at + t * 2, y: 408, z: 200, Name: 'M1A2', Type: 'Ground+Tank', event: 'hit', hitLocalX: 3, hitLocalY: 1.2, hitLocalZ: z, hitDirX: -1, hitDirY: 0, hitDirZ: 0 });
    const d = placed(rows.sort((a, b) => a.time - b.time), PLANE);
    const [lat, lon] = geoFrame(d)!.latLon(at + 30, 408, 200);
    const marks = { seconds: Infinity, float: false, hide: 0, scale: 1 };
    const camera = cameraFrame(WGS84, { lat, lon, height: 391, range: 40, heading: 2, tilt: 1.2 }, 1600, 900);
    const build = (time: number, m: typeof marks | null) => {
      const l = look(d, { time, shots: true, heightAt: () => 391, camera, marks: m });
      for (let i = 0; i < 6; i++) l.u.build(l.v);
      return l;
    };
    expect(build(8, marks).u.shots.marked).toBe(0);
    expect(build(20, null).u.shots.marked).toBe(0);
    const { u, v } = build(20, marks);
    expect(u.shots.marked).toBe(2);
    const { data, count } = u.shots.tris;
    const [x, y, z] = [0, 1, 2].map((k) => Array.from({ length: count - u.shots.near }, (_, i) => data[(u.shots.near + i) * 7 + k]));
    // On the tank as it stands on the globe's ground, all within it.
    const h = x.map((_, i) => height(v, x[i], y[i], z[i]));
    expect(Math.min(...h)).toBeGreaterThan(391);
    expect(Math.max(...h)).toBeLessThan(395);
    expect(Math.max(...x) - Math.min(...x)).toBeLessThan(4);
    // Round, not squared off to the six centimetres a float has out there.
    expect(new Set(x.map((q) => q.toFixed(3))).size).toBeGreaterThan(20);
  });

  it('show what they passed closely, when that is on', () => {
    const rows = [...tankRows(6), ...[0, 5, 10].map((time): Row => ({ time, who: 'Gunner', x: 0, y: 0, z: 0 }))].sort((a, b) => a.time - b.time);
    const d = placed(rows, PLANE);
    const m = nearMissesOf(d)!.misses[0];
    const off = look(d, { time: m.time + 0.5, shots: true }).u.shots;
    const on = look(d, { time: m.time + 0.5, shots: true, misses: true }).u.shots;
    expect(on.tris.count).toBeGreaterThan(off.tris.count + 5);
    for (let i = 0; i < on.tris.count * 7; i++) expect(Number.isFinite(on.tris.data[i])).toBe(true);
  });

  it('move with what stands there, less and less the higher they are', () => {
    const s = new GroundShift(1);
    expect(s.at(0, 0, 100)).toBe(0);
    s.add(100, 100, 500, -500);
    s.add(300, 100, 510, -510);
    expect(s.at(50, 50, 505)).toBeCloseTo(-505, 5);
    // Far from anybody: as the nearest ones.
    expect(s.at(90_000, -20_000, 505)).toBeCloseTo(-505, 5);
    expect(s.at(50, 50, 560)).toBeCloseTo(0, 5);
    let last = s.at(50, 50, 500);
    for (let h = 500; h < 560; h++) {
      const now = s.at(50, 50, h);
      expect(now).toBeGreaterThanOrEqual(last);
      last = now;
    }
  });
});
