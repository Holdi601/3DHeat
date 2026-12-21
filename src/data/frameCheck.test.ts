/**
 * Units stand on their level's ground, clear of its walls and not in its lakes, more often than with the table in
 * mirror image (`frameCheck.ts`): on a made-up level here, and over real tables and levels where a list of them is
 * given (kept local, never committed):
 *
 *   FRAME_CHECK=list.json npx vitest run --maxWorkers=1 --silent=false src/data/frameCheck.test.ts
 *
 * The list: `[{ "game": "cs2", "level": "de_dust2.glb", "table": "match.3dheat" }, ...]`, any table the page opens;
 * `"laps": [...]` for lap files in place of a table, `"ships": true` where the units belong on the water. Both files
 * are read the way the page reads them. `FRAME_CHECK_OUT=<file>` writes the results as JSON.
 */
import { existsSync, openAsBlob, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readLaps } from '../race/adapters';
import { applyHints, autoMap, parseHints } from './automap';
import { expandContainerFiles } from './container';
import { frameCheck, type FrameCheck, type Ground } from './frameCheck';
import { FRAME_MARK } from './frames';
import { ingestOcap } from './ingestOcap';
import { ingestParquet } from './ingestParquet';
import { parseGlb } from './modelParse';
import { isOcapName } from './ocap';
import { previewSource } from './sourcePreview';
import { toWorld } from '../match/objectives';
import { blobReader, decodeTile, inflate, parseTerrainIndex } from '../world/terrainFormat';

/** A level: hills that are not the same from either side, a lake in one corner, and walls; in the viewer's axes. */
const height = (x: number, z: number) => 4 * Math.sin(x / 17) + 6 * Math.sin(z / 13 + 0.6);
function madeUp(): { ground: Ground; water: [number, number][]; walls: [number, number, number, number][] } {
  const v: number[] = [];
  const ix: number[] = [];
  const corner = (x: number, y: number, z: number) => v.push(x, y, z, 0, 1, 0) / 6 - 1;
  const quad = (a: number[], b: number[], c: number[], d: number[]) => {
    const [p, q, r, s] = [a, b, c, d].map(([x, y, z]) => corner(x, y, z));
    ix.push(p, q, r, p, r, s);
  };
  for (let x = -60; x < 60; x += 4) for (let z = -60; z < 60; z += 4) quad([x, height(x, z), z], [x + 4, height(x + 4, z), z], [x + 4, height(x + 4, z + 4), z + 4], [x, height(x, z + 4), z + 4]);
  const walls: [number, number, number, number][] = [[-30, -40, 10, -40], [10, -40, 10, -10], [20, 5, 20, 45], [-50, 20, -10, 20]];
  for (const [x0, z0, x1, z1] of walls) quad([x0, -20, z0], [x1, -20, z1], [x1, 20, z1], [x0, 20, z0]);
  const from = ix.length;
  quad([-60, 0, -60], [60, 0, -60], [60, 0, 60], [-60, 0, 60]);
  return { ground: { vertices: Float32Array.from(v), indices: Uint32Array.from(ix) }, water: [[from, ix.length - from]], walls };
}

/** Someone walking about, 0.9 m over the ground (a body's middle), round the walls and out of the lake. */
function walked(walls: [number, number, number, number][], onWater = false): Float32Array {
  const out: number[] = [];
  for (let i = 0; i < 4000; i++) {
    const [x, z] = [58 * Math.sin(i * 0.731), 58 * Math.sin(i * 0.417 + 1)];
    if (height(x, z) < 0 !== onWater) continue;
    if (walls.some(([a, b, c, d]) => x > Math.min(a, c) - 1 && x < Math.max(a, c) + 1 && z > Math.min(b, d) - 1 && z < Math.max(b, d) + 1)) continue;
    out.push(x, (onWater ? 0 : height(x, z)) + 0.9, z);
  }
  return Float32Array.from(out);
}

describe('a table and its level lie the same way round', () => {
  const { ground, water, walls } = madeUp();
  const opts = { water, cell: 8 };

  it('units stand on the ground, not in walls, not in the lake', () => {
    const r = frameCheck(ground, walked(walls), opts);
    expect(r.says).toBe('right way round');
    expect(r.asRead.good).toBeGreaterThan(0.85);
    expect(r.asRead).toMatchObject({ inWall: 0 });
    expect(r.mirrored.good).toBeLessThan(0.5);
    expect(r.mirrored.water).toBeGreaterThan(r.asRead.water);
  });

  it('a table in mirror image is found out, about the zero or about the middle of the level', () => {
    const about = (c: number) => walked(walls).map((p, i) => (i % 3 === 2 ? c - p : p));
    expect(frameCheck(ground, about(0), opts).says).toBe('mirrored');
    const moved = { ...ground, vertices: ground.vertices.map((p, i) => (i % 6 === 2 ? p + 500 : p)) };
    expect(frameCheck(moved, about(500), opts).says).toBe('mirrored');
  });

  it('ships belong on the water', () => {
    const ships = walked(walls, true);
    expect(frameCheck(ground, ships, { ...opts, ships: true }).says).toBe('right way round');
    expect(frameCheck(ground, ships.map((p, i) => (i % 3 === 2 ? -p : p)), { ...opts, ships: true }).says).toBe('mirrored');
  });

  it('says nothing of a flat field, or of a handful of points', () => {
    const flat = { vertices: Float32Array.from([-90, 0, -90, 0, 1, 0, 90, 0, -90, 0, 1, 0, 0, 0, 180, 0, 1, 0]), indices: Uint32Array.from([0, 1, 2]) };
    const p = Float32Array.from({ length: 600 }, (_, i) => (i % 3 === 1 ? 0 : 20 * Math.sin(i)));
    expect(frameCheck(flat, p).says).toBe('cannot tell');
    expect(frameCheck(ground, walked(walls).slice(0, 30), opts).says).toBe('cannot tell');
  });

  it('tables of the games once in mirror image, with and without the mark, come out right', () => {
    const places = walked(walls);
    for (const [kind, up] of [['r6-replay', 'z'], ['forza-horizon-6', 'y'], ['arma-reforger', 'y']] as const)
      for (const marked of [false, true]) {
        // The file's columns for a place in the world, by the axes the tool writes with and without the mark.
        const axes = up === 'z' ? { up, flipY: marked } : { up, flipZ: marked };
        const h = parseHints(JSON.stringify({ kind, axes, ...(marked ? { frame: FRAME_MARK } : {}) }))!;
        const file = Float32Array.from(places);
        for (let i = 0; i < file.length; i += 3) {
          const [x, y, z] = places.subarray(i, i + 3);
          // The tool's own frame had north the wrong way about; with the mark the flag says so.
          file.set(up === 'z' ? [x, -z, y] : [x, y, -z], i);
        }
        const read = new Float32Array(file.length);
        const m = applyHints(autoMap({ columns: ['x', 'y', 'z'], rows: [], numeric: [true, true, true] } as never), h, ['x', 'y', 'z'], [true, true, true]);
        for (let i = 0; i < file.length; i += 3) read.set(toWorld([file[i], file[i + 1], file[i + 2]], m.axes), i);
        expect(frameCheck(ground, read, opts).says, `${kind} ${marked ? 'marked' : 'unmarked'}`).toBe('right way round');
      }
  });
});

interface Listed {
  game: string;
  level: string;
  table?: string;
  laps?: string[];
  ships?: boolean;
}
const LIST = process.env.FRAME_CHECK ?? '';
const fileOf = async (p: string) => new File([await openAsBlob(p)], basename(p));

/** The places in a table (at most `max` of them, spread over it), as the page puts them in its world. */
async function placesOf(l: Listed, max = 6000): Promise<Float32Array> {
  if (l.laps) {
    const laps = l.laps.flatMap((p) => readLaps(readFileSync(p, 'utf8'), basename(p)));
    const all = laps.flatMap(({ channels: { x, y, z } }) => Array.from(x, (_, i) => [x[i], y[i], z[i]]));
    const step = Math.max(1, Math.ceil(all.length / max));
    return Float32Array.from(all.filter((_, i) => i % step === 0).flat());
  }
  const files = await expandContainerFiles([await fileOf(l.table!)]);
  const file = files.find((f) => /\.(parquet|csv)$/i.test(f.name)) ?? files[0];
  const p = await previewSource(file);
  const mapping = p.hints ? applyHints(autoMap(p), p.hints, p.columns, p.numeric) : autoMap(p);
  const b = isOcapName(file.name) ? await ingestOcap(file, mapping, () => {}) : await ingestParquet(file, mapping, () => {});
  const rows = [...Array(b.px.length).keys()].filter((i) => Number.isFinite(b.px[i] + b.py[i] + b.pz[i]));
  const step = Math.max(1, Math.ceil(rows.length / max));
  return Float32Array.from(rows.filter((_, i) => i % step === 0).flatMap((i) => [b.px[i], b.py[i], b.pz[i]]));
}

/** A big level's ground, kept in tiles beside it (`terrainFormat.ts`): the cells of its finest level under the points and under their mirror images, added to its triangles. */
async function withTerrain(level: string, g: Ground, points: Float32Array): Promise<Ground> {
  const json = level.replace(/\.glb$/i, '.terrain.json');
  if (!existsSync(json)) return g;
  const ix = parseTerrainIndex(JSON.parse(readFileSync(json, 'utf8')));
  const reader = blobReader(await openAsBlob(json.replace(/json$/, 'bin')));
  const { spacing, tiles, index } = ix.levels[0];
  const middle = ix.extent[1] + ix.extent[3];
  const cells = new Map<number, Set<number>>();
  for (let i = 0; i < points.length; i += 3)
    for (const z of [points[i + 2], -points[i + 2], middle - points[i + 2]]) {
      const [cx, cz] = [Math.floor((points[i] - ix.origin[0]) / spacing), Math.floor((z - ix.origin[1]) / spacing)];
      if (cx < 0 || cz < 0 || cx >= tiles * ix.tile || cz >= tiles * ix.tile) continue;
      const t = Math.floor(cz / ix.tile) * tiles + Math.floor(cx / ix.tile);
      cells.set(t, (cells.get(t) ?? new Set()).add((cz % ix.tile) * ix.tile + (cx % ix.tile)));
    }
  const v: number[] = [];
  const tri: number[] = [];
  const first = g.vertices.length / 6;
  for (const [t, wanted] of cells) {
    const [at, length, base, step] = index[t];
    if (!length) continue;
    const raw = await reader.range(at, length);
    const { heights } = decodeTile(ix.codec === 'zlib' ? await inflate(raw) : new Uint8Array(raw), ix.side, base, step);
    for (const c of wanted) {
      const [cx, cz] = [c % ix.tile, Math.floor(c / ix.tile)];
      const n = first + v.length / 6;
      for (const [dx, dz] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const h = base + step * heights[(cz + dz + ix.apron) * ix.side + cx + dx + ix.apron];
        v.push(ix.origin[0] + ((t % tiles) * ix.tile + cx + dx) * spacing, h, ix.origin[1] + (Math.floor(t / tiles) * ix.tile + cz + dz) * spacing, 0, 1, 0);
      }
      tri.push(n, n + 3, n + 2, n, n + 2, n + 1);
    }
  }
  const vertices = new Float32Array(g.vertices.length + v.length);
  vertices.set(g.vertices);
  vertices.set(v, g.vertices.length);
  const indices = new Uint32Array(g.indices.length + tri.length);
  indices.set(g.indices);
  indices.set(tri, g.indices.length);
  return { vertices, indices };
}

describe.skipIf(!LIST)('real tables on their levels', () => {
  const results: (Listed & FrameCheck)[] = [];
  const list = LIST ? (JSON.parse(readFileSync(LIST, 'utf8')) as Listed[]) : [];
  it.each(list.map((l) => [`${l.game}: ${basename(l.level)}`, l] as const))('%s', async (_, l) => {
    const bytes = readFileSync(l.level);
    const m = parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const water = m.parts.filter((p) => /^(water|sea|ocean)\s*[:|]/i.test(p.name)).map((p): [number, number] => [p.start, p.count]);
    const points = await placesOf(l);
    const r = frameCheck(await withTerrain(l.level, m, points), points, { water, ships: l.ships ?? false, cell: m.bounds.maxX - m.bounds.minX > 1500 ? 16 : 4 });
    results.push({ ...l, ...r });
    const pc = (s: FrameCheck['asRead']) => `good ${(100 * s.good).toFixed(1)} (stands ${(100 * s.stands).toFixed(1)}, in a wall ${(100 * s.inWall).toFixed(1)}, on water ${(100 * s.water).toFixed(1)})`;
    console.log(`${l.game} ${basename(l.level)}: ${r.says}; ${r.asRead.points} points; as read ${pc(r.asRead)}; mirrored ${pc(r.mirrored)}`);
    if (process.env.FRAME_CHECK_OUT) writeFileSync(process.env.FRAME_CHECK_OUT, JSON.stringify(results, null, 1));
    expect(r.says).not.toBe('mirrored');
  }, 900_000);
});
