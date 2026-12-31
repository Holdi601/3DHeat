/** The placed structures' edge lines (`plantEdges.ts`): the shape drawn has a baked level's, glass and trees none. */
import { describe, expect, it } from 'vitest';
import { townLevel } from '../../tools/make-town-level.mjs';
import { parseGlb } from '../data/modelParse';
import { NativePlants, LEVEL_PLANT_EDGES } from './native/nativePlants';
import { wholeMessage } from './native/wholeMessage';
import { EDGE_SPAN, hasPlacedEdges, plantEdges, PlantEdgeFeed, weldedEdges, type PlantEdges } from './plantEdges';
import { buildPlants, plantPlacement, plantShapes, PLANT_FLOATS, type LevelPlants, type PlantShape } from './plants';
import { WIRE_FS, WIRE_PLANT_VS } from './webgl2/shaders';
import type { FrameParams } from './types';
import { SECTION, type PacketWriter } from './native/framePacket';

/** A box of `s` sides, each face with corners of its own (24), as an extractor writes them. */
function box(s = 1): PlantShape {
  const v: number[] = [];
  const idx: number[] = [];
  for (let a = 0; a < 3; a++) {
    for (const side of [0, 1]) {
      const base = v.length / 6;
      for (const [p, q] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const c = [0, 0, 0];
        c[a] = side * s;
        c[(a + 1) % 3] = p * s;
        c[(a + 2) % 3] = q * s;
        const n = [0, 0, 0];
        n[a] = side ? 1 : -1;
        v.push(...c, ...n);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return { vertices: new Float32Array(v), colours: new Float32Array(v.length / 2).fill(0.5), indices: new Uint32Array(idx) };
}

const town = () => {
  const b = townLevel({ houses: 16, trees: 20, fences: 8, size: 200 });
  return parseGlb(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer).plants!;
};

/** The lines of a pair as the two corners' places. */
function lines(p: LevelPlants, e: PlantEdges, pair: number): string[] {
  const { vertices } = plantShapes(p);
  const at = (v: number) => [0, 1, 2].map((k) => vertices[v * 6 + k].toFixed(2)).join(' ');
  const [first, n] = [e.spans[pair * EDGE_SPAN], e.spans[pair * EDGE_SPAN + 1]];
  const out: string[] = [];
  for (let i = first; i < first + n; i += 2) out.push([at(e.indices[i]), at(e.indices[i + 1])].sort().join(' - '));
  return out;
}

describe('weldedEdges', () => {
  it('a box of loose faces has its 12 edges and one diagonal a face, each once', () => {
    const e = weldedEdges(box().vertices, box().indices);
    expect(e.length / 2).toBe(12 + 6);
  });

  it('-0 and 0 are one place, and a sliver leaves no line of no length', () => {
    const v = new Float32Array([0, 0, 0, 0, 1, 0, -0, 0, -0, 0, 1, 0, 1, 0, 0, 0, 1, 0]);
    expect([...weldedEdges(v, new Uint32Array([0, 1, 2]))]).toEqual([0, 2]);
  });
});

describe('plantEdges', () => {
  it('each structure shape in the shared vertices, its glass left out, the trees none', () => {
    const p = town();
    const e = plantEdges(p) as PlantEdges;
    const { kindAt } = plantShapes(p);
    p.kinds.forEach((k, i) =>
      k.lods.forEach((s, l) => {
        const pair = kindAt[i] + l;
        if (i < p.firstStructure) return expect(e.spans[pair * EDGE_SPAN + 1]).toBe(0);
        const got = lines(p, e, pair);
        const at = (v: number) => [0, 1, 2].map((a) => s.vertices[v * 6 + a].toFixed(2)).join(' ');
        // As the baked level's: once a pair of corners, so twice where two faces meet in corners of their own.
        const want = new Map<string, string>();
        for (let t = 0; t < s.indices.length - (s.glass ?? 0); t += 3) {
          for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
            const [u, v] = [s.indices[t + a], s.indices[t + b]].sort((m, n) => m - n);
            want.set(`${u} ${v}`, [at(u), at(v)].sort().join(' - '));
          }
        }
        expect(got.sort()).toEqual([...want.values()].sort());
      }),
    );
    // The same shapes: the same edges, whatever atlas they draw from.
    expect(plantEdges({ ...p, tileRects: new Float32Array(4) })).toBe(e);
    expect(hasPlacedEdges(p)).toBe(true);
    expect(hasPlacedEdges({ ...p, firstStructure: p.kinds.length })).toBe(false);
  });

  it('a big level is built apart from the frame, and the feed hands it out once it is there', async () => {
    // Two shapes of 1.2M indices in all: past what is built at once.
    const many = (n: number): PlantShape => {
      const b = box();
      const indices = new Uint32Array(b.indices.length * n);
      for (let i = 0; i < n; i++) indices.set(b.indices, i * b.indices.length);
      return { ...b, indices };
    };
    const trees = new Float32Array(2 * PLANT_FLOATS);
    plantPlacement(trees, 0, 0, 0, 0, 1, 0);
    plantPlacement(trees, PLANT_FLOATS, 5, 0, 0, 1, 0);
    const p = buildPlants([1, 2].map((n) => ({ name: `b${n}`, height: 1, structure: true, lods: [many(16_000)] })), trees, new Uint16Array([0, 1]));
    const feed = new PlantEdgeFeed();
    expect(feed.want(p)).toBeNull();
    expect(feed.building).toBe(true);
    await plantEdges(p);
    const e = feed.want(p)!;
    expect(feed.building).toBe(false);
    expect([...e.spans]).toEqual([0, 60, 60, 60]);
    expect(Math.min(...e.indices.subarray(60))).toBe(24);
  });
});

describe('the desktop viewport', () => {
  const frame = (faces: boolean, wire: boolean) =>
    ({
      level: { kind: 'model', plants: { show: false, colour: true, texture: false, bias: Infinity }, structure: { showFaces: faces, showWire: wire } },
      viewProj: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1e6]),
      proj: new Float32Array(16).fill(1),
      cameraPos: [0, 0, 0],
      height: 100,
      perspective: true,
    }) as unknown as FrameParams;
  const words = () => {
    const w: number[] = [];
    return { w, writer: { open: () => undefined, close: () => undefined, word: (v: number) => w.push(v) } as unknown as PacketWriter };
  };

  it('is sent the edges once, after the plants, when they are first shown; with the faces off the structures are still planned', () => {
    const p = town();
    const sent: Uint8Array[] = [];
    const n = new NativePlants((b) => sent.push(wholeMessage(b)));
    n.setLevel(p);
    n.prepare();
    const kinds = () => sent.map((b) => new Uint32Array(b.buffer, 0, 1)[0]);
    n.write(words().writer, frame(true, false), SECTION.plants);
    expect(kinds()).not.toContain(LEVEL_PLANT_EDGES);
    const off = words();
    n.write(off.writer, frame(false, false), SECTION.plants);
    expect(off.w.length).toBe(0);
    const on = words();
    n.write(on.writer, frame(false, true), SECTION.plants);
    expect(on.w[3]).toBeGreaterThan(0);
    n.write(words().writer, frame(true, true), SECTION.plants);
    expect(kinds().filter((k) => k === LEVEL_PLANT_EDGES).length).toBe(1);
    const e = plantEdges(p) as PlantEdges;
    const m = new Uint32Array(sent.at(-1)!.buffer);
    expect([...m.subarray(0, 3)]).toEqual([LEVEL_PLANT_EDGES, e.spans.length / EDGE_SPAN, e.indices.length]);
    expect(m.length).toBe(3 + e.spans.length + e.indices.length);
    // Another level: its edges go again.
    n.setLevel(p);
    n.prepare();
    n.write(words().writer, frame(true, true), SECTION.plants);
    expect(kinds().filter((k) => k === LEVEL_PLANT_EDGES).length).toBe(2);
  });
});

it('WebGL2: the placed vertex stage hands the wire fragment stage what it reads', () => {
  for (const v of WIRE_FS.matchAll(/^in (\w+)\s+(\w+);/gm)) expect(WIRE_PLANT_VS).toMatch(new RegExp(`out ${v[1]}\\s+${v[2]};`));
});
