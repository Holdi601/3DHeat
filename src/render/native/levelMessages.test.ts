import { describe, expect, it } from 'vitest';
import { rawAtlasBlob } from '../../data/atlas';
import type { LevelPlants } from '../plants';
import { indicesMessage, LEVEL_INDICES, LEVEL_MESH, LEVEL_SURFACE, LEVEL_TILES, levelSends, levelSurfaceMessage, meshMessage, tilesMessage } from './levelMessages';

const words = (parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new Uint32Array(all.buffer);
};

describe('level messages to the native viewport', () => {
  it("says how many of the structure indices are glass, in the head's last word", () => {
    const m = { vertices: new Float32Array(18), indices: new Uint32Array([0, 1, 2]), structureIndices: new Uint32Array([0, 1, 2, 2, 1, 0]), structureGlass: 3 };
    const w = words(meshMessage(0, m));
    expect(w[0]).toBe(LEVEL_MESH);
    expect(w[5]).toBe(6);
    expect(w[11]).toBe(3);
    // Never more than the structures have.
    expect(words(meshMessage(0, { ...m, structureGlass: 9 }))[11]).toBe(6);
    expect(words(meshMessage(0, { ...m, structureGlass: undefined }))[11]).toBe(0);
  });

  it('puts the glass after the sets of a new simplification', () => {
    const msg = indicesMessage({ ground: new Uint32Array([0, 1, 2]), structure: new Uint32Array([3, 4, 5, 6, 7, 8]), glass: 3, edges: new Uint32Array([3, 4]) });
    const w = new Uint32Array(msg.buffer);
    expect(Array.from(w.subarray(0, 4))).toEqual([LEVEL_INDICES, 3, 6, 2]);
    expect(w.length).toBe(4 + 3 + 6 + 2 + 1);
    expect(w[w.length - 1]).toBe(3);
  });

  it("sends a level's raw surface atlas (its surface maps file's normal and metal maps) as LEVEL_SURFACE, its levels as they are", async () => {
    const top = new Uint8Array(4 * 4 * 4).fill(200);
    const next = new Uint8Array(2 * 2 * 4).fill(100);
    const m = await levelSurfaceMessage(rawAtlasBlob(4, 4, [top, next]), 8, () => false);
    expect(m).not.toBeNull();
    expect([...new Uint32Array((m![0] as Uint8Array).slice().buffer)]).toEqual([LEVEL_SURFACE, 0, 4, 4, 2]);
    expect(m!.slice(1).map((p) => (p as Blob).size)).toEqual([64, 16]);
    expect(new Uint8Array(await (m![1] as Blob).arrayBuffer())[0]).toBe(200);
    // Past the card's limit, from the level that fits.
    const fit = await levelSurfaceMessage(rawAtlasBlob(4, 4, [top, next]), 8, () => false, 2);
    expect([...new Uint32Array((fit![0] as Uint8Array).slice().buffer)]).toEqual([LEVEL_SURFACE, 0, 2, 2, 1]);
  });

  it('sends no surface atlas for none, an encoded one, or a level replaced on the way', async () => {
    expect(await levelSurfaceMessage(null, 8, () => false)).toBeNull();
    expect(await levelSurfaceMessage(new Blob([new Uint8Array(8)], { type: 'image/png' }), 8, () => false)).toBeNull();
    expect(await levelSurfaceMessage(rawAtlasBlob(2, 2, [new Uint8Array(16)]), 8, () => true)).toBeNull();
  });

  it("sends a level's new tile places with whether a surface atlas follows, before its new atlas", () => {
    const m = tilesMessage(new Float32Array([0, 0, 0.5, 0.25]), true);
    expect([...new Uint32Array(m.buffer, 0, 3)]).toEqual([LEVEL_TILES, 4, 1]);
    expect([...new Float32Array(m.buffer, 12, 4)]).toEqual([0, 0, 0.5, 0.25]);
    expect([...new Uint32Array(tilesMessage(null, false).buffer)]).toEqual([LEVEL_TILES, 0, 0]);
    // The placed kinds' own places behind the level's, or alone.
    const p = tilesMessage(new Float32Array([0, 0, 0.5, 0.25]), false, new Float32Array([0.5, 0.5, 0.25, 0.25]));
    expect([...new Uint32Array(p.buffer, 0, 3)]).toEqual([LEVEL_TILES, 4, 0]);
    expect([...new Float32Array(p.buffer, 28)]).toEqual([0.5, 0.5, 0.25, 0.25]);
    expect(tilesMessage(null, false, new Float32Array(4)).length).toBe(28);
  });

  it('sends the atlas of a level whose shapes are all placed kinds, with no mesh', () => {
    // One placed kind of one shape with UVs: its image packed into the level's atlas.
    const plants = { kinds: [{ lods: [{ uvs: new Float32Array([0.5, 0.5, 0.2, 0.1, 0.9, 0.3]) }] }] } as unknown as LevelPlants;
    const atlas = new Blob([new Uint8Array(4)], { type: 'image/png' });
    const none = new Uint32Array(0);
    const placedOnly = levelSends({ indices: none, atlas, uvs: null, plants });
    expect(placedOnly).toEqual({ mesh: false, atlas });
    // Structures with no ground are a mesh all the same.
    expect(levelSends({ indices: none, structureIndices: new Uint32Array([0, 1, 2]), atlas, uvs: null, plants }).mesh).toBe(true);
    // Nothing draws from an atlas with no UVs and no textured placed kind.
    expect(levelSends({ indices: new Uint32Array([0, 1, 2]), atlas, uvs: null, plants: null })).toEqual({ mesh: true, atlas: null });
  });
});
