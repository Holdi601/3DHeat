import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeRegions, inflateRaw, regionArea } from './regions';
import { buildShapeMesh, densify, type ShapeMesh } from './shapeMesh';

const load = async (f: string) => {
  const b = readFileSync(resolve(__dirname, '../assets/globe', f));
  return decodeRegions(await inflateRaw(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer));
};

/** Every edge of a closed surface is walked once each way. */
function openEdges(m: ShapeMesh, r: number): number {
  const seen = new Map<string, number>();
  // Vertices at the same place count as one.
  const id = new Map<string, number>();
  const at = (i: number) => {
    const k = `${m.vertices[i * 6]} ${m.vertices[i * 6 + 1]} ${m.vertices[i * 6 + 2]} ${m.vertices[i * 6 + 3].toFixed(2)} ${m.vertices[i * 6 + 4].toFixed(2)} ${m.vertices[i * 6 + 5].toFixed(2)} ${i & 1}`;
    let v = id.get(k);
    if (v === undefined) id.set(k, (v = id.size));
    return v;
  };
  const [first, count] = [m.ranges[r * 2], m.ranges[r * 2 + 1]];
  for (let i = first; i < first + count; i += 3) {
    const t = [at(m.indices[i]), at(m.indices[i + 1]), at(m.indices[i + 2])];
    for (let k = 0; k < 3; k++) {
      const a = t[k];
      const b = t[(k + 1) % 3];
      if (a === b) continue;
      const key = a < b ? `${a} ${b}` : `${b} ${a}`;
      seen.set(key, (seen.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  return [...seen.values()].filter((x) => x !== 0).length;
}

/** The area of a region's top, triangle by triangle on the ground. */
function topArea(m: ShapeMesh, r: number): number {
  let a = 0;
  const p = (i: number) => [0, 1, 2].map((k) => m.vertices[i * 6 + k] + m.vertices[i * 6 + 3 + k]);
  for (let i = m.ranges[r * 2]; i < m.ranges[r * 2] + m.ranges[r * 2 + 1]; i += 3) {
    const [x, y, z] = [m.indices[i], m.indices[i + 1], m.indices[i + 2]];
    if ((x & 1) + (y & 1) + (z & 1) !== 0) continue;
    const [A, B, C] = [p(x), p(y), p(z)];
    const u = B.map((v, k) => v - A[k]);
    const w = C.map((v, k) => v - A[k]);
    a += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2;
  }
  return a;
}

describe('countries as prisms', async () => {
  const set = await load('countries-50m.bin');
  const m = buildShapeMesh(set);

  it('are closed: every edge met from both sides, so a fill never leaks', { timeout: 60_000 }, () => {
    for (let r = 0; r < set.regions.length; r++) expect(openEdges(m, r), set.regions[r].id).toBe(0);
  });

  it('know how wide each piece of land is, so an island is no needle when its country stands up', () => {
    expect(m.across.length).toBe(m.vertices.length / 6);
    const r = set.regions.findIndex((x) => x.a3 === 'IND');
    const at = [...m.indices.slice(m.ranges[r * 2], m.ranges[r * 2] + m.ranges[r * 2 + 1])].map((i) => m.across[i]);
    expect(at.reduce((a, b) => Math.max(a, b))).toBeGreaterThan(1.5e6);
    expect(at.reduce((a, b) => Math.min(a, b))).toBeLessThan(1e5);
  });

  it('cover the area the shape has', () => {
    for (const id of ['FIN', 'RUS', 'ZAF', 'CAN', 'ATA', 'VAT', 'FJI']) {
      const r = set.regions.findIndex((x) => x.id === id);
      // Flat triangles of up to three degrees lie a little under the round ground.
      expect(topArea(m, r) / regionArea(set.shapes[r]), id).toBeGreaterThan(0.998);
      expect(topArea(m, r) / regionArea(set.shapes[r]), id).toBeLessThan(1.002);
    }
  });

  it('have borders along the coast but not along the date line', () => {
    const r = set.regions.findIndex((x) => x.id === 'RUS');
    const [first, count] = [m.lineRanges[r * 2], m.lineRanges[r * 2 + 1]];
    expect(count).toBeGreaterThan(1000);
    for (let i = first; i < first + count; i++) {
      const o = i * 12;
      const on = (k: number) => Math.abs(m.lines[o + k + 1]) < 1 && m.lines[o + k] < 0;
      expect(on(0) && on(6)).toBe(false);
    }
  });

  it('know where they are', () => {
    const r = set.regions.findIndex((x) => x.id === 'FIN');
    const b = m.bounds.subarray(r * 4, r * 4 + 4);
    expect((Math.asin(b[2]) * 180) / Math.PI).toBeGreaterThan(59);
    expect((b[3] * 180) / Math.PI).toBeLessThan(8);
  });
});

it('adds a point wherever a long edge crosses a whole degree', () => {
  expect(densify([0.5, 0.5, 3.5, 0.5, 3.5, 0.75])).toHaveLength(6 + 6 + 4 + 2);
  const d = densify([0, 49, 10, 49, 10, 50, 0, 50]);
  expect(d).toHaveLength(2 * 22);
  expect(d.slice(0, 6)).toEqual([0, 49, 1, 49, 2, 49]);
});
