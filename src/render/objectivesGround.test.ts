import { describe, expect, it } from 'vitest';
import { ZONE_VERTEX_FLOATS } from './zoneShaders';
import { ObjectiveLayerDraw, objectiveGround, type GroundAt } from './objectives';
import { OBJECTIVE_LAYERS, type Objective } from '../match/objectives';

/**
 * A CS2 bomb site's shapes go on its room's floor, not the roof over it (user test 2026-12-12, H8): the ground was
 * asked from above the level, and the first surface down from there is the roof.
 */

const FLOOR = -416;
const ROOF = 300;
/** A floor under a roof over x in [0, 1000]; from above, the roof; from under it, the floor. */
const ground: GroundAt = (x, _z, from) => {
  const surfaces = x >= 0 && x <= 1000 ? [ROOF, FLOOR] : [FLOOR];
  const start = from ?? 1e9;
  for (const s of surfaces) if (s <= start) return s;
  return null;
};

function site(): Objective {
  return {
    type: 'bomb_site',
    layer: 'zones',
    team: null,
    name: 'Bombsite A',
    letter: 'A',
    shape: 'outline',
    position: [688, FLOOR + 48, 720],
    radius: 0,
    height: 96,
    size: null,
    heading: 0,
    points: [
      [502, FLOOR, 500],
      [874, FLOOR, 500],
      [874, FLOOR, 940],
      [502, FLOOR, 940],
    ],
    used: null,
    ownerAtStart: 0,
    site: '',
    active: [],
  };
}

describe("an objective's room is laid on its floor", () => {
  it('asks the ground from the top of the room, not from the sky', () => {
    const g = objectiveGround(site(), null, ground)!;
    expect(ground(688, 720)).toBe(ROOF);
    expect(g(688, 720)).toBe(FLOOR);
  });

  it('a z-up source: the height is along z', () => {
    const o = site();
    o.position = [688, 720, FLOOR + 48];
    o.points = o.points.map((p) => [p[0], p[2], p[1]]);
    const g = objectiveGround(o, { up: 'z' } as never, ground)!;
    expect(g(688, 720)).toBe(FLOOR);
  });

  it('leaves objectives without a room on the ground from above', () => {
    const o = { ...site(), height: 0 };
    expect(objectiveGround(o, null, ground)).toBe(ground);
  });

  it('keeps to the floor under what stands on it, and climbs a step that has none under it', () => {
    const table = FLOOR + 60; // of a room of 96
    const step = FLOOR + 40;
    const g: GroundAt = (x, _z, from = 1e9) => (x < 600 ? [table, FLOOR] : x < 700 ? [step] : x < 800 ? [table] : [FLOOR - 400]).find((y) => y <= from) ?? null;
    const at = objectiveGround(site(), null, g)!;
    expect(at(550, 700)).toBe(FLOOR);
    expect(at(650, 700)).toBe(step);
    expect(at(750, 700)).toBe(FLOOR); // a closed box: its floor is the room's
    expect(at(850, 700)).toBe(FLOOR - 400); // a hole in it
  });

  it('nothing under the room: the ground from above', () => {
    const only: GroundAt = (_x, _z, from) => (from === undefined ? 7 : null);
    expect(objectiveGround(site(), null, only)!(688, 720)).toBe(7);
  });

  it('every filled triangle of the placed site lies on the floor', () => {
    const draw = new ObjectiveLayerDraw();
    const layers = Object.fromEntries(OBJECTIVE_LAYERS.map((l) => [l, true])) as Record<(typeof OBJECTIVE_LAYERS)[number], boolean>;
    const frame = {
      sources: [{ match: 'm', objectives: [site()], timeline: null, offset: 0, world: true }],
      axes: null,
      layers,
      t: 0,
      teamColor: () => [1, 1, 1] as [number, number, number],
      ground,
      ready: () => true,
      groundKey: 1,
      xray: 1,
    };
    for (let i = 0; i < 200 && (i === 0 || draw.pending); i++) draw.build(frame, null, 0);
    expect(draw.pending).toBe(false);
    const ys: number[] = [];
    for (const tris of [draw.ground, draw.top]) {
      if (!tris) continue;
      for (let v = 0; v < tris.count; v++) ys.push(tris.data[v * 7 + 1]);
    }
    const zone = draw.zones;
    if (zone) for (let v = 0; v < zone.count; v++) ys.push(zone.verts[v * ZONE_VERTEX_FLOATS + 1]);
    expect(ys.length).toBeGreaterThan(0);
    for (const y of ys) expect(y).toBeLessThan(FLOOR + 5);
    for (const l of draw.labels) expect(l.y).toBeLessThan(FLOOR + 5);
  });
});
