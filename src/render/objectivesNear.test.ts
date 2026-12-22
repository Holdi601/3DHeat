import { describe, expect, it } from 'vitest';
import { Inspector } from './inspector';
import { buildSurfaceIndex, finish, raycastSurface } from './pick';
import { footprints, ObjectiveLayerDraw, type GroundAt, type NearGround } from './objectives';
import { OBJECTIVE_LAYERS, type Objective } from '../match/objectives';
import type { ModelLevel } from './level';

/**
 * A level's bomb sites within a second of loading, not a minute (user test 2026-12-22): they waited for the whole
 * level's surface index, built in idle time - on a 4.5-million-triangle indoor level a minute in the browser. They are
 * laid from the surface under them alone now, indexed in the frames' budget, on the same floor the whole index gives.
 */

/** A ground of small squares at 0 over 2 km, and over (0..20, 0..20) a building's floors at 3 and 6 (structure). */
function level(): ModelLevel {
  const v: number[] = [];
  const ground: number[] = [];
  const structure: number[] = [];
  const quad = (x0: number, z0: number, s: number, y: number, into: number[]) => {
    const i = v.length / 6;
    for (const [x, z] of [[x0, z0], [x0 + s, z0], [x0 + s, z0 + s], [x0, z0 + s]]) v.push(x, y, z, 0, 1, 0);
    into.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  for (let x = -1000; x < 1000; x += 20) for (let z = -1000; z < 1000; z += 20) quad(x, z, 20, 0, ground);
  for (const y of [3, 6]) for (let x = 0; x < 20; x += 1) for (let z = 0; z < 20; z += 1) quad(x, z, 1, y, structure);
  return {
    kind: 'model',
    vertices: Float32Array.from(v),
    indices: Uint32Array.from(ground),
    structureIndices: Uint32Array.from(structure),
    bounds: { minX: -1000, maxX: 1000, minY: 0, maxY: 6, minZ: -1000, maxZ: 1000 },
  } as unknown as ModelLevel;
}

const down = (x: number, z: number, from = 100) => ({ origin: { x, y: from, z }, dir: { x: 0, y: -1, z: 0 } });

/** A bomb site on the floor at 3, in the room up to 6: the shape a Siege or CS2 recording gives. */
function site(): Objective {
  return {
    type: 'bomb_site',
    layer: 'zones',
    team: null,
    name: '1F Bar',
    letter: '',
    shape: 'outline',
    position: [10, 4.5, 10],
    radius: 0,
    height: 3,
    size: null,
    heading: 0,
    points: [
      [5, 3, 5],
      [15, 3, 5],
      [15, 3, 15],
      [5, 3, 15],
    ],
    used: null,
    ownerAtStart: 0,
    site: '',
    active: [],
  };
}

describe('the surface under the objectives alone', () => {
  it('meets the same surfaces as the whole level index, and only a few of its triangles are indexed', () => {
    const l = level();
    const ins = new Inspector();
    ins.setLevel(l);
    const local = finish(ins.localSteps(Float32Array.of(4, 4, 16, 16, Infinity, -300, -300, -290, -290, Infinity)))!;
    expect(local).not.toBeNull();
    const whole = finish(buildSurfaceIndex(l.vertices, [{ name: 'ground', indices: l.indices }, { name: 'structure', indices: l.structureIndices! }]));
    expect(local.index.triangles).toBeLessThan(whole.triangles / 10);
    for (const [x, z, from] of [[10, 10, 100], [10, 10, 5.9], [10, 10, 2.9], [4.5, 15.5, 100], [-295, -295, 100]]) {
      const a = ins.localHit(local, down(x, z, from), false);
      const b = raycastSurface(whole, l.vertices, down(x, z, from), Infinity, null)?.point ?? null;
      expect(a?.y).toBeCloseTo(b!.y, 5);
    }
    // Under the roofs: the ground, as the whole level's `groundHit`.
    expect(ins.localHit(local, down(10, 10), true)!.y).toBeCloseTo(0, 5);
  });

  it("leaves out what lies over a room's top: a basement site does not index the storeys over it", () => {
    const l = level();
    const ins = new Inspector();
    ins.setLevel(l);
    const all = finish(ins.localSteps(Float32Array.of(4, 4, 16, 16, Infinity)))!;
    const room = finish(ins.localSteps(Float32Array.of(4, 4, 16, 16, 4.6)))!;
    expect(room.index.triangles).toBeLessThan(all.index.triangles);
    // From the room's top: its floor, as before.
    expect(ins.localHit(room, down(10, 10, 4.6), false)!.y).toBeCloseTo(3, 5);
  });

  it('is no shortcut where the places cover much of the level: the whole index is waited for', () => {
    const ins = new Inspector();
    ins.setLevel(level());
    expect(finish(ins.localSteps(Float32Array.of(-1000, -1000, 1000, 1000, Infinity)))).toBeNull();
  });

  it('holds every place an objective is laid on: outlines, rings, markers, boxes, spawn points', () => {
    const shapes: Partial<Objective>[] = [
      { shape: 'outline' },
      { shape: 'point', radius: 40, points: [], layer: 'zones' },
      { shape: 'point', radius: 0, points: [], type: 'airfield', layer: 'airfields' },
      { shape: 'box', size: [30, 4, 12], heading: 30, points: [] },
      { shape: 'points', radius: 0, layer: 'spawns', points: [[100, 0, 100], [140, 0, 90]] },
      { shape: 'points', radius: 60, layer: 'spawns', points: [[-100, 0, 100]] },
    ];
    for (const s of shapes) {
      const o = { ...site(), ...s, position: [50, 4.5, 50] } as Objective;
      const sources = [{ match: 'm', objectives: [o], timeline: null, offset: 0, world: true }];
      const rects = footprints(sources, null);
      const asked: [number, number][] = [];
      const ground: GroundAt = (x, z) => (asked.push([x, z]), 0);
      const draw = new ObjectiveLayerDraw();
      const frame = {
        sources,
        axes: null,
        layers: Object.fromEntries(OBJECTIVE_LAYERS.map((l) => [l, true])) as Record<(typeof OBJECTIVE_LAYERS)[number], boolean>,
        t: 0,
        teamColor: () => [1, 1, 1] as [number, number, number],
        ground,
        ready: () => true,
        groundKey: 1,
        xray: 1,
      };
      for (let i = 0; i < 200 && (i === 0 || draw.pending); i++) draw.build(frame, null, 0);
      expect(asked.length).toBeGreaterThan(0);
      expect(rects).toHaveLength(5);
      for (const [x, z] of asked) expect(x >= rects[0] && x <= rects[2] && z >= rects[1] && z <= rects[3], `${s.shape} ${x},${z}`).toBe(true);
    }
  });

  it('lays a bomb site on its floor while the whole index is still being built', () => {
    const l = level();
    const ins = new Inspector();
    ins.setLevel(l);
    const near: NearGround = function* (rects) {
      const local = yield* ins.localSteps(rects);
      if (!local) return null;
      const at = (x: number, z: number, from: number, under: boolean) => ins.localHit(local, down(x, z, from), under)?.y ?? null;
      return { ground: (x, z, from) => at(x, z, from ?? 100, false), bare: (x, z) => at(x, z, 100, true) };
    };
    const frame = {
      sources: [{ match: 'm', objectives: [site()], timeline: null, offset: 0, world: true }],
      axes: null,
      layers: Object.fromEntries(OBJECTIVE_LAYERS.map((l) => [l, true])) as Record<(typeof OBJECTIVE_LAYERS)[number], boolean>,
      t: 0,
      teamColor: () => [1, 1, 1] as [number, number, number],
      // The whole level's ground: never ready in this test.
      ground: (() => null) as GroundAt,
      ready: () => false,
      groundKey: 1,
      xray: 1,
    };
    const draw = new ObjectiveLayerDraw();
    for (let i = 0; i < 200 && (i === 0 || draw.pending); i++) draw.build({ ...frame, near }, null, 0);
    expect(draw.pending).toBe(false);
    expect(draw.labels.map((x) => x.text)).toEqual(['1F Bar']);
    // On the floor at 3, not the roof at 6 or the ground at 0.
    const z = draw.zones!;
    expect(z.count).toBeGreaterThan(0);
    for (let v = 0; v < z.count; v++) expect(Math.abs(z.verts[v * 10 + 1] - 3)).toBeLessThan(0.2);
  });
});
