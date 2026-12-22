import { describe, expect, it } from 'vitest';
import { mapQuadFromAnchors, type ImageLevel } from '../render/level';
import { DOTA_MAX, DOTA_MIN, dotaAnchors, dotaToMinimap, FALLBACK, isDotaLevel, newestDotaMap, patchOf } from './dotaMap';

describe('the Dota 2 map', () => {
  it('puts the fountains in the corners, Radiant bottom left', () => {
    // The fountains as a replay has them, in Dota world units.
    const radiant = dotaToMinimap(-6900, -6425);
    const dire = dotaToMinimap(6950, 6500);
    expect(radiant.u).toBeLessThan(0.15);
    expect(radiant.v).toBeGreaterThan(0.85);
    expect(dire.u).toBeGreaterThan(0.85);
    expect(dire.v).toBeLessThan(0.15);
    expect(dotaToMinimap(DOTA_MIN, DOTA_MAX)).toEqual({ u: 0, v: 0 });
  });

  it('anchors the image so north is towards -Z, as a replay table loads', () => {
    const [a, b] = dotaAnchors(900, 900);
    expect(a).toEqual({ px: 0, py: 0, worldX: -8192, worldZ: -8064 });
    expect(b).toEqual({ px: 900, py: 900, worldX: 8064, worldZ: 8192 });
    const level = { width: 900, height: 900, anchors: [a, b], elevation: 0 } as unknown as ImageLevel;
    const q = mapQuadFromAnchors(level);
    // A table's row at Dota (x, y) is drawn at world (x, -y): pixel row 0 is the north edge.
    expect([q.minX, q.maxX, q.minZ, q.maxZ]).toEqual([-8192, 8064, -8064, 8192]);
  });

  it('takes the newest drawing from OpenDota\'s list, else the one it knows', async () => {
    const list = (async () => new Response('jpg: "/x/detailed_741.jpg", webp: "/x/detailed_741.webp" ... detailed_740.webp')) as unknown as typeof fetch;
    expect(await newestDotaMap(list)).toBe('detailed_741.webp');
    const down = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    expect(await newestDotaMap(down)).toBe(FALLBACK);
    const offline = (async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    expect(await newestDotaMap(offline)).toBe(FALLBACK);
    expect(patchOf('detailed_740.webp')).toBe('7.40');
  });

  it('knows a dota-map level by its parts, in every version of the tool', () => {
    // The first files: the terrain and the trees as parts of the drawn scene.
    const first = ['ground:terrain', 'structure:terrain', 'structure:tower', 'structure:barracks', 'structure:ancient', 'structure:tree', 'water:river'];
    // 0.8.0 on (textured): the terrain only in the collision scene, buildings and props per material.
    const textured = ['ground:cliff_wall001', 'structure:tower', 'structure:tower', 'structure:barracks', 'structure:ancient', 'structure:tree', 'structure:outpost'];
    // 0.12.0 on: the trees instanced (`plants:<model>` kinds are no parts), so no tree part either.
    const instanced = ['ground:good_base_stone001', 'structure:tower', 'structure:barracks', 'structure:ancient', 'structure:fountain', 'structure:filler'];
    for (const parts of [first, textured, instanced]) {
      expect(isDotaLevel(parts)).toBe(true);
      expect(isDotaLevel(parts.filter((p) => p !== 'structure:ancient'))).toBe(false);
      expect(isDotaLevel(parts.filter((p) => p !== 'structure:tower'))).toBe(false);
    }
    // A CS2 map called Ancient, or any level with a tower, is no Dota map.
    expect(isDotaLevel(['ground:concrete', 'structure:ancient', 'structure:tower'])).toBe(false);
    expect(isDotaLevel(['ground:concrete', 'structure:metal'])).toBe(false);
    expect(isDotaLevel(undefined)).toBe(false);
  });

  it('knows the textured map by its buildings on both sides, without terrain or tree parts', () => {
    // As the drawn scene of today's textured file names its parts: each building after its model, trees instanced.
    const today = [
      'ground:cliff_wall001', 'ground:radiant_tower_base002', 'structure:radiant_tower002', 'structure:dire_tower002',
      'structure:radiant_melee_barracks001', 'structure:dire_barracks_ranged001', 'structure:radiant_ancient001',
      'structure:dire_ancient_base001', 'structure:fountain', 'water:river',
    ];
    expect(today.includes('ground:terrain') || today.includes('structure:tree')).toBe(false);
    expect(isDotaLevel(today)).toBe(true);
    // One side's ancient missing, or a lone tower: not enough.
    expect(isDotaLevel(today.filter((p) => !p.includes('dire_ancient')))).toBe(false);
    expect(isDotaLevel(['ground:radiant_tower', 'structure:tower_bridge'])).toBe(false);
  });

  it("knows the map by the level's own name, or by the data's map hint when the level is that map", () => {
    expect(isDotaLevel([], 'dota.glb')).toBe(true);
    expect(isDotaLevel([], 'C:\\levels\\dota\\Dota_7.40.glb')).toBe(true);
    expect(isDotaLevel([], 'dotapark.glb')).toBe(false);
    expect(isDotaLevel([], 'de_ancient.glb')).toBe(false);
    // The replay says dota: a level named for it is the Dota map, another level stays what it is.
    expect(isDotaLevel([], 'Dota 2 map.glb', { map: 'dota' })).toBe(true);
    expect(isDotaLevel([], 'de_dust2.glb', { map: 'dota' })).toBe(false);
    expect(isDotaLevel([], 'something.glb', { map: 'Mirage' })).toBe(false);
  });
});
