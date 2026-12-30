import { describe, expect, it } from 'vitest';
import {
  APP_ATLAS_MAX,
  ATLAS_MAX,
  atlasCeiling,
  GUTTER,
  TILE_SLACK,
  atlasType,
  surfaceAtlasSize,
  surfaceTexel,
  halveRgba,
  headerSize,
  isRawAtlas,
  mipChain,
  planAtlas,
  rawAtlasBlob,
  rawAtlasPieces,
  RawAtlasStream,
  streamRawAtlas,
  rawAtlasLevels,
  keepRawAtlasLevels,
  readRawAtlas,
  planTiling,
  remapUvs,
  settleAlpha,
  tileVertices,
  type AtlasCell,
} from './atlas';

function overlaps(a: AtlasCell, b: AtlasCell): boolean {
  // Compared with their gutters, which must not overlap either.
  return (
    a.x - GUTTER < b.x + b.width + GUTTER &&
    b.x - GUTTER < a.x + a.width + GUTTER &&
    a.y - GUTTER < b.y + b.height + GUTTER &&
    b.y - GUTTER < a.y + a.height + GUTTER
  );
}

function cellsOf(plan: ReturnType<typeof planAtlas>): AtlasCell[] {
  return plan.cells.filter((c): c is AtlasCell => c !== null);
}

describe('atlasCeiling', () => {
  it('keeps the browser at its cap and gives the app the card, up to its own ceiling', () => {
    expect(atlasCeiling(false, 16384)).toBe(ATLAS_MAX);
    expect(atlasCeiling(true, 16384)).toBe(16384);
    expect(atlasCeiling(true, 32768)).toBe(APP_ATLAS_MAX);
    // A card (or a fallback renderer) with less room: never over what it takes, never under the browser's.
    expect(atlasCeiling(true, 8192)).toBe(ATLAS_MAX);
    expect(atlasCeiling(true, undefined)).toBe(ATLAS_MAX);
  });

  it("lets the app's atlas keep a level's textures at full size where the browser's shrinks them", () => {
    // A textured level: 474 colour maps of 512 pixels (an R6 map) do not fit 8192 whole.
    const sizes = Array.from({ length: 474 }, () => ({ width: 512, height: 512 }));
    const cellWidth = (max: number) => cellsOf(planAtlas(sizes, max))[0].width;
    expect(cellWidth(ATLAS_MAX)).toBeLessThan(512);
    const app = planAtlas(sizes, atlasCeiling(true, 16384));
    expect(cellsOf(app)[0].width).toBe(512);
    expect(Math.max(app.width, app.height)).toBeLessThanOrEqual(16384);
  });
});

describe('planAtlas', () => {
  it('keeps the ground at full size when small textures share the atlas', () => {
    // An extracted racetrack: two 2048-pixel ground tiles and eighty model
    // textures. A grid sized to the largest image shrank every cell - the
    // ground's included - to 800 pixels.
    const sizes = [
      { width: 2048, height: 2048 },
      { width: 2048, height: 2048 },
      ...Array.from({ length: 80 }, () => ({ width: 256, height: 256 })),
    ];
    const plan = planAtlas(sizes);
    expect(plan.cells[0]).toMatchObject({ width: 2048, height: 2048 });
    expect(plan.cells[1]).toMatchObject({ width: 2048, height: 2048 });
    expect(plan.cells[2]).toMatchObject({ width: 256, height: 256 });
    expect(plan.width).toBeLessThanOrEqual(ATLAS_MAX);
    expect(plan.height).toBeLessThanOrEqual(ATLAS_MAX);
  });

  it('never overlaps two cells, gutters included, and keeps all inside', () => {
    const sizes = [
      { width: 1024, height: 1024 },
      { width: 256, height: 512 },
      { width: 512, height: 256 },
      ...Array.from({ length: 30 }, (_, i) => ({ width: 64 << (i % 3), height: 64 << ((i + 1) % 3) })),
    ];
    const plan = planAtlas(sizes);
    const cells = cellsOf(plan);
    expect(cells).toHaveLength(sizes.length);
    for (const c of cells) {
      expect(c.x - GUTTER).toBeGreaterThanOrEqual(0);
      expect(c.y - GUTTER).toBeGreaterThanOrEqual(0);
      expect(c.x + c.width + GUTTER).toBeLessThanOrEqual(plan.width);
      expect(c.y + c.height + GUTTER).toBeLessThanOrEqual(plan.height);
    }
    for (let i = 0; i < cells.length; i++) {
      for (let j = i + 1; j < cells.length; j++) expect(overlaps(cells[i], cells[j])).toBe(false);
    }
  });

  it('keeps each image its own shape', () => {
    const plan = planAtlas([
      { width: 128, height: 512 },
      { width: 512, height: 128 },
    ]);
    expect(plan.cells[0]).toMatchObject({ width: 128, height: 512 });
    expect(plan.cells[1]).toMatchObject({ width: 512, height: 128 });
  });

  it('shrinks everything by one factor only when it cannot fit', () => {
    const sizes = Array.from({ length: 25 }, () => ({ width: 2048, height: 2048 }));
    const plan = planAtlas(sizes);
    const cells = cellsOf(plan);
    expect(cells).toHaveLength(25);
    expect(plan.width).toBeLessThanOrEqual(ATLAS_MAX);
    expect(plan.height).toBeLessThanOrEqual(ATLAS_MAX);
    expect(cells[0].width).toBeLessThan(2048);
    expect(new Set(cells.map((c) => c.width)).size).toBe(1);
  });

  it('respects a lower ceiling', () => {
    const plan = planAtlas([{ width: 2048, height: 2048 }], 1024);
    expect(plan.width).toBeLessThanOrEqual(1024);
    expect(plan.cells[0]!.width).toBeLessThanOrEqual(1024 - 2 * GUTTER);
  });

  it('gives a missing image no cell and an empty list an empty atlas', () => {
    const plan = planAtlas([null, { width: 64, height: 64 }, { width: 0, height: 0 }]);
    expect(plan.cells[0]).toBeNull();
    expect(plan.cells[1]).not.toBeNull();
    expect(plan.cells[2]).toBeNull();
    expect(planAtlas([])).toEqual({ width: 0, height: 0, cells: [] });
  });
});

describe('remapUvs', () => {
  const plan = {
    width: 100,
    height: 50,
    cells: [{ x: 10, y: 5, width: 40, height: 20 }, null],
  };

  it('maps a vertex into its image cell', () => {
    const out = remapUvs(new Float32Array([0, 0, 1, 1, 0.5, 0.5]), new Int16Array([0, 0, 0]), plan);
    expect(Array.from(out)).toEqual([0.1, 0.1, 0.5, 0.5, 0.3, 0.3].map((v) => Math.fround(v)));
  });

  it('marks a vertex with no image, or an image with no cell, as -1', () => {
    const out = remapUvs(new Float32Array([0.5, 0.5, 0.5, 0.5]), new Int16Array([-1, 1]), plan);
    expect(Array.from(out)).toEqual([-1, -1, -1, -1]);
  });

  it('clamps a UV past its own image so it cannot reach a neighbour', () => {
    const out = remapUvs(new Float32Array([1.2, -0.3]), new Int16Array([0]), plan);
    expect(out[0]).toBeCloseTo(0.5);
    expect(out[1]).toBeCloseTo(0.1);
  });
});

describe('settleAlpha', () => {
  const texels = () => new Uint8ClampedArray([200, 100, 50, 255, 200, 100, 50, 90, 200, 100, 50, 0, 200, 100, 50, 150]);

  it('cuts a masked image at its own cutoff: 0 and black below, 255 at or above', () => {
    const p = texels();
    settleAlpha(p, 0.5);
    expect(Array.from(p)).toEqual([200, 100, 50, 255, 0, 0, 0, 0, 0, 0, 0, 0, 200, 100, 50, 255]);
  });

  it('honours a lower cutoff', () => {
    const p = texels();
    settleAlpha(p, 0.3);
    // 90 of 255 is 0.35, kept; 0 is cut.
    expect([p[7], p[11], p[15]]).toEqual([255, 0, 255]);
  });

  it('makes an image drawn opaque fully opaque and leaves its colour alone', () => {
    const p = texels();
    settleAlpha(p, undefined);
    expect(Array.from(p)).toEqual([200, 100, 50, 255, 200, 100, 50, 255, 200, 100, 50, 255, 200, 100, 50, 255]);
  });
});

describe('atlasType', () => {
  const plan = planAtlas([{ width: 8, height: 8 }, { width: 8, height: 8 }]);
  const jpeg = { mime: 'image/jpeg', bytes: new Uint8Array([1]) };

  it('stays JPEG while every image is opaque', () => {
    expect(atlasType([jpeg, { mime: 'image/png', bytes: new Uint8Array([1]) }], plan)).toBe('image/jpeg');
  });

  it('keeps alpha once a cut-out image has a cell', () => {
    expect(atlasType([jpeg, { mime: 'image/png', bytes: new Uint8Array([1]), cutoff: 0.5 }], plan)).toBe('image/webp');
  });

  it('ignores a cut-out image that has no cell or no bytes', () => {
    const one = planAtlas([{ width: 8, height: 8 }, null]);
    expect(atlasType([jpeg, { mime: 'image/png', bytes: new Uint8Array([1]), cutoff: 0.5 }], one)).toBe('image/jpeg');
    expect(atlasType([jpeg, { mime: 'image/png', bytes: new Uint8Array(0), cutoff: 0.5 }], plan)).toBe('image/jpeg');
  });
});

describe('planTiling', () => {
  const plan = {
    width: 100,
    height: 50,
    cells: [
      { x: 10, y: 5, width: 40, height: 20 },
      { x: 60, y: 5, width: 20, height: 20 },
      { x: 60, y: 30, width: 10, height: 10 },
      null,
    ],
  };
  // Image 0: a brick wall, 0 to 6 along u and 0 to 2 up v. Image 1: a sign,
  // inside 0..1 but for rounding. Image 2: a trim running 0 to 3 along u only.
  // Image 3: no cell.
  const uvs = new Float32Array([0, 0, 6, 2, 0, 1 + TILE_SLACK / 2, 1, -TILE_SLACK / 2, -1, 0.2, 3, 0.8, 5, 5]);
  const imageOf = new Int16Array([0, 0, 1, 1, 2, 2, 3]);

  it('makes a tile of each image whose repeating UVs leave 0..1, numbered from 1', () => {
    const tiling = planTiling(uvs, imageOf, [{}, {}, {}, {}], plan);
    // The repeating ones first; then, as something tiles, the sign too, clamped both ways.
    expect(Array.from(tiling.tileOf)).toEqual([1, 3, 2, 0]);
    expect(Array.from(tiling.axes)).toEqual([3, 0, 1, 0]);
    // The cell as fractions of the atlas; the trim's v clamps, so its height is negative.
    expect(Array.from(tiling.rects)).toEqual([0.1, 0.1, 0.4, 0.4, 0.6, 0.6, 0.1, -0.2, 0.6, 0.1, -0.2, -0.4].map(Math.fround));
  });

  it('leaves an image clamped along an axis its sampler clamps', () => {
    const tiling = planTiling(uvs, imageOf, [{ repeatU: false }, {}, { repeatU: false, repeatV: true }, {}], plan);
    // The wall still repeats up its height; the trim, clamped along its only
    // repeating axis, is no tile at all.
    expect(Array.from(tiling.tileOf)).toEqual([1, 2, 3, 0]);
    expect(Array.from(tiling.axes)).toEqual([2, 0, 0, 0]);
    expect(tiling.rects[4 * 2 + 2]).toBeCloseTo(-0.1);
    expect(tiling.rects[2]).toBeCloseTo(-0.4);
    expect(tiling.rects[3]).toBeCloseTo(0.4);
  });

  it('numbers each vertex by its image tile, and gives none when nothing tiles', () => {
    const tiling = planTiling(uvs, imageOf, [{}, {}, {}, {}], plan);
    expect(Array.from(tileVertices(new Int16Array([0, 1, 2, -1, 3]), tiling)!)).toEqual([1, 3, 2, 0, 0]);
    const none = planTiling(new Float32Array([0.5, 0.5]), new Int16Array([0]), [{}], plan);
    expect(none.rects).toHaveLength(0);
    expect(tileVertices(new Int16Array([0]), none)).toBeNull();
  });

  it('keeps a tiled or clamped-tile vertex UV its own', () => {
    const tiling = planTiling(uvs, imageOf, [{}, {}, {}, {}], plan);
    const out = remapUvs(uvs, imageOf, plan, tiling);
    // The wall and the trim: as they were, unclamped.
    expect(Array.from(out.slice(0, 4))).toEqual([0, 0, 6, 2]);
    expect(Array.from(out.slice(8, 12))).toEqual([-1, 0.2, 3, 0.8].map(Math.fround));
    // The sign: its own too, clamped by its rectangle in the shaders.
    expect(Array.from(out.slice(4, 8))).toEqual([0, 1 + TILE_SLACK / 2, 1, -TILE_SLACK / 2].map(Math.fround));
    // No cell: no texture.
    expect(Array.from(out.slice(12))).toEqual([-1, -1]);
    // Nothing tiles: the sign is mapped into its cell, and no vertex needs a tile number.
    const alone = planTiling(new Float32Array([0.5, 0.5]), new Int16Array([1]), [{}, {}, {}, {}], plan);
    expect(alone.rects).toHaveLength(0);
    expect(remapUvs(new Float32Array([0.5, 0.5]), new Int16Array([1]), plan, alone)[0]).toBeCloseTo(0.7);
  });

  it('gives the same UVs and tile numbers when the cells move (a finer image read again), only other rectangles', () => {
    const bigger = { ...plan, width: 200, cells: [{ x: 10, y: 5, width: 80, height: 40 }, { x: 100, y: 5, width: 20, height: 20 }, { x: 130, y: 5, width: 10, height: 10 }, null] };
    const a = planTiling(uvs, imageOf, [{}, {}, {}, {}], plan);
    const b = planTiling(uvs, imageOf, [{}, {}, {}, {}], bigger);
    expect(Array.from(remapUvs(uvs, imageOf, bigger, b))).toEqual(Array.from(remapUvs(uvs, imageOf, plan, a)));
    expect(Array.from(tileVertices(imageOf, b)!)).toEqual(Array.from(tileVertices(imageOf, a)!));
    expect(Array.from(b.rects)).not.toEqual(Array.from(a.rects));
  });
});

describe('raw atlas', () => {
  it('halves by the mean of each two-by-two, odd edges repeated', () => {
    // 3 x 2: columns (10, 30) average, the third column repeats itself.
    const src = new Uint8Array([10, 0, 0, 255, 30, 0, 0, 255, 50, 0, 0, 0, 10, 0, 0, 255, 30, 0, 0, 255, 50, 0, 0, 0]);
    const out = halveRgba(src, 3, 2);
    expect(Array.from(out)).toEqual([20, 0, 0, 255]);
  });

  it('keeps a cut-out premultiplied: an empty texel darkens the mean and lowers its alpha', () => {
    const src = new Uint8Array([200, 100, 0, 255, 0, 0, 0, 0, 200, 100, 0, 255, 0, 0, 0, 0]);
    expect(Array.from(halveRgba(src, 2, 2))).toEqual([100, 50, 0, 128]);
  });

  it('makes a chain down to one texel at most', () => {
    const top = new Uint8Array(8 * 4 * 4).fill(255);
    const chain = mipChain(top, 8, 4, 10);
    expect(chain.map((l) => l.length / 4)).toEqual([32, 8, 2, 1]);
  });

  it('reads back what it wrote, from the first level a limit allows', async () => {
    const levels = mipChain(new Uint8Array(16 * 8 * 4).map((_, i) => i & 255), 16, 8, 3);
    const blob = rawAtlasBlob(16, 8, levels);
    expect(isRawAtlas(blob)).toBe(true);
    const all = await readRawAtlas(blob);
    expect(all?.width).toBe(16);
    expect(all?.levels.length).toBe(3);
    expect(Array.from(all!.levels[1])).toEqual(Array.from(levels[1]));
    const small = await readRawAtlas(blob, 8);
    expect([small?.width, small?.height, small?.levels.length]).toEqual([8, 4, 2]);
    expect(Array.from(small!.levels[0])).toEqual(Array.from(levels[1]));
    expect(await readRawAtlas(new Blob([new Uint8Array(32)], { type: 'image/png' }))).toBeNull();
  });

  it('gives the same levels as pieces of the Blob, unread (the app viewport copies them a window at a time)', async () => {
    const levels = mipChain(new Uint8Array(16 * 8 * 4).map((_, i) => (i * 3) & 255), 16, 8, 3);
    const blob = rawAtlasBlob(16, 8, levels);
    for (const [limit, cap] of [[Infinity, Infinity], [8, Infinity], [Infinity, 2]] as const) {
      const read = (await readRawAtlas(blob, limit))!;
      const pieces = (await rawAtlasPieces(blob, limit, cap))!;
      expect([pieces.width, pieces.height]).toEqual([read.width, read.height]);
      const want = read.levels.slice(0, cap);
      expect(pieces.levels.length).toBe(want.length);
      for (let i = 0; i < want.length; i++) expect(Array.from(new Uint8Array(await pieces.levels[i].arrayBuffer()))).toEqual(Array.from(want[i]));
    }
    expect(await rawAtlasPieces(new Blob([new Uint8Array(32)], { type: 'image/png' }))).toBeNull();
  });
});

describe('a raw atlas read as a stream', () => {
  it('hands over every row of every level in order, a chunk at a time, never more than a little ahead', async () => {
    const levels = mipChain(new Uint8Array(16 * 8 * 4).map((_, i) => (i * 7) & 255), 16, 8, 3);
    const blob = rawAtlasBlob(16, 8, levels);
    const pieces = (await rawAtlasPieces(blob))!;
    // 64-byte chunks: one 16-texel row of level 0, two rows of level 1, the whole 4 x 2 of level 2.
    const s = new RawAtlasStream(pieces.width, pieces.height, pieces.levels, 64, 128);
    expect(s.bytes).toBe(levels.reduce((a, l) => a + l.length, 0));
    const got: Uint8Array[][] = [[], [], []];
    let rows = 0;
    for (let spins = 0; !s.done && spins < 1000; spins++) {
      const c = s.take();
      if (!c) {
        await new Promise((r) => setTimeout(r, 0));
        continue;
      }
      expect(c.data.byteLength).toBe(c.rows * c.width * 4);
      expect(c.data.byteLength).toBeLessThanOrEqual(64);
      expect(c.row).toBe(got[c.level].reduce((a, d) => a + d.byteLength, 0) / (c.width * 4));
      got[c.level].push(c.data);
      rows++;
    }
    expect(s.done).toBe(true);
    expect(rows).toBe(8 + 2 + 1);
    for (let i = 0; i < 3; i++) {
      const joined = new Uint8Array(got[i].reduce((a, d) => a + d.byteLength, 0));
      let o = 0;
      for (const d of got[i]) joined.set(d, (o += d.byteLength) - d.byteLength);
      expect(Array.from(joined)).toEqual(Array.from(levels[i]));
    }
  });

  it("writes from the levels the Blob was made from where this thread holds them, then lets them go", async () => {
    const levels = mipChain(new Uint8Array(16 * 8 * 4).map((_, i) => (i * 5) & 255), 16, 8, 3);
    const blob = rawAtlasBlob(16, 8, levels);
    expect(rawAtlasLevels(blob)?.levels).toBe(levels);
    const s = (await streamRawAtlas(blob))!;
    expect(rawAtlasLevels(blob)).toBeUndefined();
    // All of it at once, views of the levels (no Blob read): 1 MB chunks hold a whole small level.
    const got = [s.take()!, s.take()!, s.take()!];
    expect(s.done).toBe(true);
    expect(got.map((c) => c.data.buffer)).toEqual(levels.map((l) => l.buffer));
    expect(got.map((c) => Array.from(c.data))).toEqual(levels.map((l) => Array.from(l)));
    // Handed over by the worker with a Blob read elsewhere: kept with it, and a limit skips the big level.
    const other = new Blob([await blob.arrayBuffer()], { type: blob.type });
    keepRawAtlasLevels(other, { width: 16, height: 8, levels });
    const small = (await streamRawAtlas(other, 8))!;
    expect([small.width, small.height, small.levels]).toEqual([8, 4, 2]);
    expect(Array.from(small.take()!.data)).toEqual(Array.from(levels[1]));
  });

  it('starts at the first level a limit allows; not a raw atlas: null', async () => {
    const levels = mipChain(new Uint8Array(16 * 8 * 4).fill(9), 16, 8, 3);
    const s = (await streamRawAtlas(rawAtlasBlob(16, 8, levels), 8))!;
    expect([s.width, s.height, s.levels]).toEqual([8, 4, 2]);
    s.close();
    expect(s.take()).toBeNull();
    expect(await streamRawAtlas(new Blob([new Uint8Array(32)], { type: 'image/png' }))).toBeNull();
  });
});

describe('headerSize', () => {
  it('reads a PNG header', () => {
    const b = new Uint8Array(24);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 0, 0, 0, 1, 0]);
    expect(headerSize(b)).toEqual({ width: 512, height: 256 });
  });

  it('reads a JPEG frame header past other segments', () => {
    const app0 = [0xff, 0xe0, 0, 4, 0, 0];
    const sof2 = [0xff, 0xc2, 0, 11, 8, 300 >> 8, 300 & 255, 0, 200, 3, 0, 0, 0, 0];
    const b = new Uint8Array([0xff, 0xd8, ...app0, ...sof2]);
    expect(headerSize(b)).toEqual({ width: 200, height: 300 });
  });

  it('gives up on anything else', () => {
    expect(headerSize(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBeNull();
  });
});

describe('surface atlas', () => {
  it('is half the colour atlas, so one UV addresses both', () => {
    expect(surfaceAtlasSize(4096, 2050)).toEqual({ width: 2048, height: 1025 });
    expect(surfaceAtlasSize(1, 3)).toEqual({ width: 1, height: 2 });
  });

  it('holds the normal bent by its scale, roughness and metal by their constants', () => {
    const out = new Uint8Array(4);
    surfaceTexel(out, 0, 200, 64, 255, 255, { normalScale: 0.5, rough: 0.6, metal: 1 });
    expect([...out]).toEqual([164, 96, 153, 255]);
    // Flat, rough and not metal: what a level shader draws exactly as without maps.
    surfaceTexel(out, 0, 128, 128, 255, 0, { normalScale: 1, rough: 1, metal: 0 });
    expect([...out]).toEqual([128, 128, 255, 0]);
  });
});
