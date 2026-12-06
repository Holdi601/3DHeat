import { describe, expect, it } from 'vitest';
import { PacketWriter, writeGeometry } from './framePacket';

/** `n` vertices, seven floats each, a new colour every `band` vertices. */
function verts(n: number, band: number): Float32Array {
  const d = new Float32Array(n * 7);
  for (let v = 0; v < n; v++) d.set([v, v * 0.5, -v, Math.floor(v / band) % 2, 0.5, 0.25, 1], v * 7);
  return d;
}

/** The list as the app reads it back (`packet.rs`, the geometry section): seven floats a vertex. */
function readBack(w: PacketWriter, n: number): { kind: number; data: Float32Array } {
  const v = w.view();
  const u32 = new Uint32Array(v.buffer, v.byteOffset, v.byteLength / 4);
  const f32 = new Float32Array(v.buffer, v.byteOffset, v.byteLength / 4);
  let at = 4;
  const kind = u32[at++];
  if (kind === 0) return { kind, data: f32.slice(at, at + n * 7) };
  const xyz = f32.slice(at, at + n * 3);
  at += n * 3;
  const runs = u32[at++];
  const out = new Float32Array(n * 7);
  let v0 = 0;
  for (let r = 0; r < runs; r++, at += 5) {
    for (let i = 0; i < f32[at]; i++, v0++) out.set([...xyz.subarray(v0 * 3, v0 * 3 + 3), ...f32.subarray(at + 1, at + 5)], v0 * 7);
  }
  expect(v0).toBe(n);
  return { kind, data: out };
}

describe('frame geometry', () => {
  it('sends long colour runs as points and runs, the same vertices', () => {
    const d = verts(600, 6);
    const w = new PacketWriter();
    w.begin(1);
    writeGeometry(w, d, 600);
    const back = readBack(w, 600);
    expect(back.kind).toBe(1);
    expect(back.data).toEqual(d);
    // Points and 100 runs: 3 + 5/6 floats a vertex, not 7.
    expect(w.view().byteLength).toBeLessThan((4 + 600 * 7) * 4 * 0.56);
  });

  it('sends short runs and small lists as they are', () => {
    for (const [n, band] of [
      [600, 2],
      [40, 40],
    ]) {
      const d = verts(n, band);
      const w = new PacketWriter();
      w.begin(1);
      writeGeometry(w, d, n);
      const back = readBack(w, n);
      expect(back.kind).toBe(0);
      expect(back.data).toEqual(d);
    }
  });
});
