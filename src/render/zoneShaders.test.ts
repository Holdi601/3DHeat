import { describe, expect, it } from 'vitest';
import { OBJECTIVE_LAYERS, type Objective } from '../match/objectives';
import { ObjectiveLayerDraw } from './objectives';
import { ZONE_GLSL_VS, ZONE_STATE_FLOATS, ZONE_VERTEX_FLOATS, ZONE_WGSL, zoneDraws, ZONES_A_DRAW } from './zoneShaders';

/** Every capture zone is drawn: until 2026-12-30 only the first 32 of the matches in the view were. */
describe('capture zones', () => {
  const zone = (i: number): Objective => ({
    type: 'capture_zone',
    layer: 'zones',
    team: null,
    name: `Zone ${i}`,
    letter: `Z${i}`,
    shape: 'circle',
    position: [i * 100, 0, 0],
    radius: 20,
    height: 0,
    size: null,
    heading: 0,
    points: [],
    used: null,
    ownerAtStart: 0,
    site: '',
    active: [],
  });

  it('has a state for each of a hundred, and vertices of all', () => {
    const draw = new ObjectiveLayerDraw();
    const objectives = Array.from({ length: 100 }, (_, i) => zone(i));
    const frame = {
      sources: [{ match: 'm', objectives, timeline: null, offset: 0, world: true }],
      axes: null,
      layers: Object.fromEntries(OBJECTIVE_LAYERS.map((l) => [l, true])) as Record<(typeof OBJECTIVE_LAYERS)[number], boolean>,
      t: 0,
      teamColor: () => [1, 1, 1] as [number, number, number],
      ground: () => 0,
      ready: () => true,
      groundKey: 1,
      xray: 0.35,
    };
    for (let i = 0; i < 2000 && (i === 0 || draw.pending); i++) draw.build(frame, null, 0);
    const z = draw.zones!;
    expect(z.state.length).toBe(100 * ZONE_STATE_FLOATS);
    const seen = new Set<number>();
    for (let v = 0; v < z.count; v++) seen.add(z.verts[v * ZONE_VERTEX_FLOATS + 8]);
    expect(seen.size).toBe(100);
  });

  it('go in as many WebGL2 draws as their uniforms need, every vertex once', () => {
    const verts: number[] = [];
    for (let z = 0; z < 70; z++) for (let v = 0; v < 6; v++) verts.push(0, 0, 0, 0, 0, 0, 0, 0, z, 1);
    const draws = zoneDraws(new Float32Array(verts), 420);
    expect(draws.map((d) => d.zone)).toEqual([0, ZONES_A_DRAW, 2 * ZONES_A_DRAW]);
    let at = 0;
    for (const d of draws) {
      expect(d.first).toBe(at);
      at += d.count;
    }
    expect(at).toBe(420);
    expect(ZONE_GLSL_VS).toContain('- uZoneFirst');
  });

  it('are read from a buffer of any length in WGSL', () => {
    expect(ZONE_WGSL).toContain('var<storage, read> zones: array<vec4f>;');
  });
});
