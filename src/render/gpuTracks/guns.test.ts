import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import type { Joint, Template } from '../../figures/kit';
import { GUN_AT, meshOf, MESH_STRIDE, NO_PITCH } from '../../figures/instances';
import { receivedMesh, sentMesh } from '../../figures/modelMesh';
import { gunKey, gunTable, mountsOf, SECONDARY_GUN, type Mounts } from '../../figures/mounts';
import { figureWgsl } from '../figureShaders';
import { gunFrom, gunWords } from './guns';
import { nearFigures } from './near';
import { FLAG_GUNS, FLAG_PERSON, gpuTrackStore, TRACK_U32, type GpuTrackStore } from './store';
import { PLACE_WGSL } from './shader';

/**
 * Every turret of a ship placed by the GPU turns by its own rows (user 2026-12-20: "the ship turrets don't turn at
 * all"), in big loads as in small ones. All synthetic.
 */

interface Row {
  p: number;
  t: number;
  ev: string;
  weapon?: string;
  gunId?: number;
  yaw?: number;
  pitch?: number;
}

function dataset(list: Row[]): Dataset {
  const n = list.length;
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((x) => labels.indexOf(x))), min: 0, max: labels.length - 1, categories: labels } as AttributeColumn;
  };
  const num = (name: string, f: (r: Row) => number | undefined): AttributeColumn => ({ name, kind: 'number', data: Float32Array.from(list, (r) => f(r) ?? NaN), min: -4, max: 4 }) as AttributeColumn;
  return {
    id: 'ships', name: 'ships', count: n,
    px: Float32Array.from(list, (r) => r.p * 500 + r.t), py: new Float32Array(n), pz: new Float32Array(n),
    time: Float32Array.from(list, (r) => r.t), personId: Uint32Array.from(list, (r) => r.p),
    personLabels: ['a', 'b', 'c'], personShared: null, personTeam: null, personSlot: null, teamSizes: null, sessionId: null, lifetime: null,
    yaw: new Float32Array(n), pitch: new Float32Array(n), timeSorted: true,
    bounds: { minX: 0, minY: 0, minZ: -100, maxX: 2000, maxY: 100, maxZ: 100 }, timeRange: [0, 200],
    attrs: [cat('event', list.map((r) => r.ev)), cat('weapon', list.map((r) => r.weapon ?? '')), num('gunId', (r) => r.gunId), num('turretYaw', (r) => r.yaw), num('turretPitch', (r) => r.pitch)],
  } as unknown as Dataset;
}

/** Ship 0 with two main guns and a secondary, ship 1 with one main gun turning on past a full turn, ship 2 without rows. */
function fleet(): Dataset {
  const list: Row[] = [];
  for (let t = 0; t <= 200; t++) {
    for (let p = 0; p < 3; p++) list.push({ p, t, ev: 'position' });
    list.push({ p: 0, t, ev: 'turret', weapon: 'main_gun', gunId: 0, yaw: Math.sin(t / 7), pitch: 0.1 + 0.05 * Math.cos(t) });
    if (t % 17 === 0) list.push({ p: 0, t, ev: 'turret', weapon: 'main_gun', gunId: 2, yaw: -t / 200, pitch: 0.2 });
    if (t === 60) list.push({ p: 0, t, ev: 'turret', weapon: 'secondary_gun', gunId: 1, yaw: -0.4 });
    if (t % 3 === 0) list.push({ p: 1, t, ev: 'turret', weapon: 'main_gun', gunId: 0, yaw: t / 10, pitch: 0 });
  }
  return dataset(list);
}

function words(m: Mounts, trackOf: number[], tracks: number): Uint32Array {
  const g = gunWords(m, trackOf, tracks);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value!;
  }
}

describe('every turret\'s rows for the GPU', () => {
  it('reads as the CPU does, at any moment, each gun its own', () => {
    const m = mountsOf(fleet())!;
    const w = words(m, [2, 0, 1], 3);
    const a = { yaw: NaN, pitch: NaN };
    const b = { yaw: NaN, pitch: NaN };
    for (const [person, track, keys] of [
      [0, 2, [gunKey('main_gun', 0), gunKey('main_gun', 2), SECONDARY_GUN + 1]],
      [1, 0, [gunKey('main_gun', 0)]],
    ] as const)
      for (const key of keys)
        for (let t = -5; t < 210; t += 0.313) {
          expect(m.at(person, key, t, a)).toBe(true);
          expect(gunFrom(w, track, key + 1, t, b)).toBe(true);
          // Within a step of the 16 bits, turned past half a turn too (up to 20 rad here).
          expect(Math.abs(b.yaw - a.yaw)).toBeLessThan(2e-3);
          if (Number.isFinite(a.pitch)) expect(Math.abs(b.pitch - a.pitch)).toBeLessThan(2e-4);
          else expect(b.pitch).toBeNaN();
        }
  });

  it('says so where a gun, or a ship, has none', () => {
    const w = words(mountsOf(fleet())!, [2, 0, 1], 3);
    const o = { yaw: 0, pitch: 0 };
    expect(gunFrom(w, 2, gunKey('main_gun', 1) + 1, 10, o)).toBe(false);
    expect(gunFrom(w, 2, gunKey('main_gun', 40) + 1, 10, o)).toBe(false);
    expect(gunFrom(w, 2, SECONDARY_GUN + 1, 10, o)).toBe(false);
    expect(gunFrom(w, 1, 1, 10, o)).toBe(false);
    expect(gunFrom(w, 7, 1, 10, o)).toBe(false);
    expect(gunFrom(w, 0, 0, 10, o)).toBe(false);
  });
});

/** A hull, a forward and an after turret with a gun each, named; one triangle a part. */
function ship(turrets: 1 | 2): Template {
  const joints: Joint[] = [
    { kind: 'yaw', pivot: [10, 2, 0], parent: -1, rest: 0, mount: { n: 1, weapon: 'main_gun', gunId: 0 } },
    { kind: 'pitch', pivot: [11, 2.5, 0], parent: 0, rest: 0, pitch: 0 },
    { kind: 'yaw', pivot: [-10, 2, 0], parent: -1, rest: Math.PI, mount: { n: 2, weapon: 'main_gun', gunId: 2 } },
    { kind: 'pitch', pivot: [-11, 2.5, 0], parent: 2, rest: Math.PI, pitch: 0 },
  ].slice(0, turrets * 2) as Joint[];
  const v: number[] = [];
  const j: number[] = [];
  for (const [joint, x] of [[0, 0], [1, 10], [2, 12], [3, -10], [4, -12]].slice(0, 1 + turrets * 2)) {
    for (const [dx, dz] of [[0, 0], [0.1, 0.1], [-0.1, 0.1]]) v.push(x + dx, 2, dz, 0.5, 0.5, 0.5, 1);
    j.push(joint, joint, joint);
  }
  const fixed = Float32Array.from(v);
  return {
    team: new Float32Array(0), teamN: new Float32Array(0), teamJ: new Uint8Array(0),
    fixed, fixedN: new Float32Array((fixed.length / 7) * 4), fixedJ: Uint8Array.from(j),
    min: [-12, 0, -1], max: [12, 3, 1], anchor: 'ground', triangles: fixed.length / 21, joints,
  } as Template;
}

describe('a figure whose turrets name their guns', () => {
  it('has each turret vertex carry its gun, the hull none, and its table of guns', () => {
    const m = meshOf(ship(2));
    expect(m.guns).toBe(true);
    const codes = Array.from({ length: m.count }, (_, v) => m.data[v * MESH_STRIDE + GUN_AT]);
    expect(codes).toEqual([0, 0, 0, -1, -1, -1, -1, -1, -1, -3, -3, -3, -3, -3, -3]);
    const g = gunTable(ship(2))!;
    expect(Array.from(g.keys)).toEqual([0, 2]);
    expect(g.rests[1]).toBeCloseTo(Math.PI);
    const bare = ship(2);
    expect(gunTable({ ...bare, joints: bare.joints!.map(({ mount: _m, ...x }) => x as Joint) })).toBeNull();
  });

  it('comes from the model worker whole: its turrets\' parts with it, each still turned on its own', () => {
    const m = meshOf(ship(2));
    const { id, ...sent } = receivedMesh(sentMesh(m), 7);
    const { id: _own, ...built } = m;
    expect(id).toBe(7);
    expect(sent).toEqual(built);
  });

  for (const turrets of [1, 2] as const)
    it(`is drawn on WebGL2 with every turret at its own angle (${turrets} turret${turrets > 1 ? 's' : ''})`, () => {
      const d = fleet();
      const base = gpuTrackStore(d, { maxKeys: 1e9 })!;
      const mesh = meshOf(ship(turrets));
      const trackData = base.trackData.slice();
      const f32 = new Float32Array(trackData.buffer);
      const meshes = [...base.meshes, mesh];
      const id = meshes.length - 1;
      for (let i = 0; i < 3; i++) {
        const o = i * TRACK_U32;
        trackData[o + 3] = id | (id << 16);
        trackData[o + 6] = (trackData[o + 6] & 0xffff0000) | id;
        f32[o + 4] = 24;
        // Ships, not the people the bare rows would be (no ring under them, `RING_MESH`).
        trackData[o + 5] &= ~FLAG_PERSON;
        if (base.personOf[i] < 2) trackData[o + 5] |= FLAG_GUNS;
      }
      const s: GpuTrackStore = { ...base, trackData, meshes, guns: words(mountsOf(d)!, Array.from(base.trackOf), base.tracks) };
      const t = 33.3;
      // Everything in view, close: an orthographic view that maps the whole field into the clip cube.
      const view = new Float32Array([1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1]);
      const list = nearFigures(s, { t, viewProj: view, camera: [0, 100, 0], focalPx: 0, orthoPx: 0.05, minPixels: 0, stale: 5, scale: 1, fullPx: 40, dartPx: 5, visible: null, noWeapons: false, farMode: 0 });
      const m = mountsOf(d)!;
      const now = { yaw: NaN, pitch: NaN };
      const whole = list.filter((b) => b.verts === undefined);
      // The ship without rows whole, once; the other two a part at a time.
      expect(whole.map((b) => b.count)).toEqual([1]);
      const parts = list.filter((b) => b.verts !== undefined);
      expect(parts.map((b) => b.count)).toEqual(turrets === 1 ? [2] : [2, 2, 2]);
      const row = (b: (typeof parts)[number], x: number) => Array.from({ length: b.count }, (_, k) => k * 16).find((k) => Math.abs(b.data[k] - x) < 200)!;
      const fwd = parts[turrets === 1 ? 0 : 1];
      for (const [p, x] of [[0, 33], [1, 533]] as const) {
        m.at(p, 0, t, now);
        const k = row(fwd, x);
        expect(fwd.data[k + 11]).toBeCloseTo(now.yaw, 2);
        expect(fwd.data[k + 15]).toBeCloseTo(now.pitch, 2);
      }
      if (turrets === 2) {
        m.at(0, 2, t, now);
        expect(parts[2].data[row(parts[2], 33) + 11]).toBeCloseTo(Math.PI + now.yaw, 2);
        // Ship 1 has no rows for that gun: as built, facing aft.
        expect(parts[2].data[row(parts[2], 533) + 11]).toBeCloseTo(Math.PI, 5);
        expect(parts[2].data[row(parts[2], 533) + 15]).toBe(NO_PITCH);
      }
    });

  it('is drawn on WebGPU by looking each turret\'s gun up in the vertex shader; the plain shader stands it as built', () => {
    expect(PLACE_WGSL.includes("tYaw = -1000.0 - f32(i);")).toBe(true);
    const guns = figureWgsl(false, false, true);
    expect(guns).toContain('@group(2) @binding(1) var<storage, read> guns');
    expect(guns).toContain('yaw = art0.w + gun.x');
    for (const skin of [false, true]) {
      const plain = figureWgsl(skin, false);
      expect(plain).not.toContain('gunFrom');
      expect(plain).toContain('yaw = art0.w;');
    }
  });
});
