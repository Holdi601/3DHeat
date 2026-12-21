import { describe, expect, it } from 'vitest';
import { FALLBACK_CELL, parseGlb } from './modelParse';

/** A glb of `nodes`, each its own mesh: positions (x y z), triangles, a translation and extras. */
function glb(nodes: Array<{ name: string; p: number[]; i: number[]; t?: number[]; extras?: unknown }>): ArrayBuffer {
  const chunks: Uint8Array[] = [];
  const views: unknown[] = [];
  const accessors: unknown[] = [];
  let length = 0;
  const add = (data: Float32Array | Uint32Array, acc: Record<string, unknown>): number => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    chunks.push(bytes);
    length += bytes.length;
    accessors.push({ bufferView: views.length - 1, ...acc });
    return accessors.length - 1;
  };
  const meshes = nodes.map((n) => {
    const P = add(new Float32Array(n.p), { componentType: 5126, count: n.p.length / 3, type: 'VEC3' });
    const I = add(new Uint32Array(n.i), { componentType: 5125, count: n.i.length, type: 'SCALAR' });
    return { primitives: [{ attributes: { POSITION: P }, indices: I, mode: 4 }] };
  });
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, k) => k) }],
    nodes: nodes.map((n, k) => ({ name: n.name, mesh: k, translation: n.t ?? [0, 0, 0], ...(n.extras ? { extras: n.extras } : {}) })),
    meshes,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: length }],
  });
  let jb = new TextEncoder().encode(json);
  const jl = Math.ceil(jb.length / 4) * 4;
  const jp = new Uint8Array(jl).fill(0x20);
  jp.set(jb);
  jb = jp;
  const bl = Math.ceil(length / 4) * 4;
  const out = new ArrayBuffer(12 + 8 + jl + 8 + bl);
  const dv = new DataView(out);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.byteLength, true);
  dv.setUint32(12, jl, true);
  dv.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out, 20, jl).set(jb);
  dv.setUint32(20 + jl, bl, true);
  dv.setUint32(24 + jl, 0x004e4942, true);
  let o = 28 + jl;
  for (const c of chunks) {
    new Uint8Array(out, o, c.length).set(c);
    o += c.length;
  }
  return out;
}

/** A flat square from (x0, z0) to (x1, z1) at height y, facing up. */
const square = (x0: number, z0: number, x1: number, z1: number, y = 0) => ({
  p: [x0, y, z0, x0, y, z1, x1, y, z1, x1, y, z0],
  i: [0, 1, 2, 0, 2, 3],
});

describe('level floors: one surface, drawn once', () => {
  it('a face placed twice on one spot is kept once; a face back to back with another stays', () => {
    const floor = square(0, 0, 4, 4);
    const raw = parseGlb(
      glb([
        { name: 'ground:test a', ...floor },
        // The same floor again, from another model on the same spot (written from another corner).
        { name: 'ground:test b', p: floor.p, i: [1, 2, 0, 2, 3, 0] },
        // Its underside: the same corners wound the other way.
        { name: 'structure:test under', p: floor.p, i: [0, 2, 1, 0, 3, 2] },
        // Beside it, not on it.
        { name: 'ground:test c', ...square(0, 0, 4, 4), t: [4, 0, 0] },
      ]),
    );
    expect(raw.triangles).toBe(6);
    expect(raw.parts.find((p) => p.name === 'ground:test b')?.count ?? 0).toBe(0);
  });

  it('a fallback sheet (R6 ground plate) fills only the spots no floor covers, never over a floor or a stairwell', () => {
    const plate = { ...square(-20, -20, 20, 20, 0.01), extras: { r6: { entity: '1', plate: true } } };
    const raw = parseGlb(
      glb([
        { name: 'ground:r6 Test floor', ...square(-8, -8, 8, 8) },
        // A stairwell's steps: the plate must not cap them.
        { name: 'ground:r6 Test stairs', ...square(8, -2, 12, 2, -3) },
        { name: 'ground:r6 Test plate', ...plate },
      ]),
    );
    const part = raw.parts.find((p) => p.name === 'ground:r6 Test plate')!;
    expect(part.count).toBeGreaterThan(0);
    const v = raw.vertices;
    let area = 0;
    for (let i = part.start; i < part.start + part.count; i += 3) {
      const a = raw.indices[i] * 6, b = raw.indices[i + 1] * 6, c = raw.indices[i + 2] * 6;
      const mx = (v[a] + v[b] + v[c]) / 3, mz = (v[a + 2] + v[b + 2] + v[c + 2]) / 3;
      // No piece over the floor or the stairs (their spots, rounded out to the cut's cells).
      const over = (x0: number, z0: number, x1: number, z1: number) => mx > x0 && mx < x1 && mz > z0 && mz < z1;
      expect(over(-8, -8, 8, 8) || over(8, -2, 12, 2)).toBe(false);
      area += Math.abs((v[b] - v[a]) * (v[c + 2] - v[a + 2]) - (v[c] - v[a]) * (v[b + 2] - v[a + 2])) / 2;
    }
    // The rest of the 40 x 40 sheet is still ground (less the spots taken, rounded to the cut's cells).
    expect(area).toBeGreaterThan(1600 - 16 * 16 - 4 * 4 - 40 * 4 * FALLBACK_CELL);
    expect(area).toBeLessThan(1600 - 16 * 16);
  });

  it('collision, sound and visibility helpers are never drawn as level geometry', () => {
    const raw = parseGlb(
      glb([
        { name: 'ground:test floor', ...square(0, 0, 4, 4) },
        { name: 'ground:collision_group_debris_block_projectile', ...square(0, 0, 4, 4, 1) },
        { name: 'structure:audioblocker', ...square(0, 0, 4, 4, 2) },
        { name: 'structure:test occluder', ...square(0, 0, 4, 4, 3) },
      ]),
    );
    expect(raw.triangles).toBe(2);
    expect(raw.parts.map((p) => p.name)).toEqual(['ground:test floor']);
  });
});
