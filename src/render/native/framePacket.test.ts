import { describe, expect, it } from 'vitest';
import { FRAME_AT, FRAME_WORDS, PacketWriter, SECTION, writeFrame, writeGeometry, writeSceneStatic } from './framePacket';
import { FIGURE_CUT_LANES, FOLLOW_CUT_LANES } from '../followCut';
import type { FrameParams } from '../types';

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
  if (kind === 2) {
    const top = f32[at++];
    const out = new Float32Array(n * 7);
    for (let i = 0; i < n; i++) {
      const c = u32[at + n * 3 + i];
      out.set([...f32.subarray(at + i * 3, at + i * 3 + 3), ...[0, 1, 2, 3].map((k) => (((c >>> (8 * k)) & 255) / 255) * top)], i * 7);
    }
    return { kind, data: out };
  }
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

  it('sends short runs as points and a byte colour a vertex, in steps of the top value (a glow past 1 too)', () => {
    const bright = verts(600, 2);
    for (let v = 0; v < 600; v += 7) bright[v * 7 + 4] = 1.8;
    for (const [d, top] of [
      [verts(600, 2), 1],
      [bright, 1.8],
    ] as const) {
      const w = new PacketWriter();
      w.begin(1);
      writeGeometry(w, d, 600);
      const back = readBack(w, 600);
      expect(back.kind).toBe(2);
      for (let i = 0; i < d.length; i++) expect(Math.abs(back.data[i] - d[i])).toBeLessThanOrEqual(i % 7 < 3 ? 0 : (0.5 * top) / 255 + 1e-6);
      // 16 bytes a vertex, not 28.
      expect(w.view().byteLength).toBeLessThan((4 + 600 * 7) * 4 * 0.58);
    }
  });

  it('keeps every point where the packet grows between the points and the colours', () => {
    // The writer starts with 16,384 words: the points of these fit, their colours do not.
    for (const n of [4096, 5000, 5400]) {
      const d = verts(n, 2);
      const w = new PacketWriter();
      w.begin(1);
      writeGeometry(w, d, n);
      const back = readBack(w, n);
      expect(back.kind).toBe(2);
      let wrong = 0;
      for (let i = 0; i < d.length; i++) if (i % 7 < 3 && back.data[i] !== d[i]) wrong++;
      expect(wrong, `${n} vertices`).toBe(0);
    }
  });

  it('sends colours below 0, and small lists, as they are', () => {
    const odd = verts(600, 2);
    odd[5 * 7 + 3] = -1;
    for (const [n, d] of [
      [600, odd],
      [40, verts(40, 40)],
    ] as const) {
      const w = new PacketWriter();
      w.begin(1);
      writeGeometry(w, d, n);
      const back = readBack(w, n);
      expect(back.kind).toBe(0);
      expect(back.data).toEqual(d);
    }
  });
});

describe('the scene kept in the viewport', () => {
  it('writes both lists when the version is new to the viewport, else only the version and the counts', () => {
    const k = { version: 9, tris: verts(6, 3), triCount: 6, lines: verts(4, 2), lineCount: 4 };
    const words = (sent: number) => {
      const w = new PacketWriter();
      w.begin(1);
      expect(writeSceneStatic(w, k, sent)).toBe(9);
      const v = w.view();
      return new Uint32Array(v.buffer, v.byteOffset, v.byteLength / 4).slice(4);
    };
    // The section, its length, the version, the counts, 1 with the lists.
    const all = words(-1);
    expect([all[0], all[2], all[3], all[4], all[5], all[6]]).toEqual([SECTION.sceneStatic, 9, 6, 4, 1, 6]);
    expect(all.length).toBe(all[1] + 2);
    // Small lists go as they are: a count, a kind, seven floats a vertex.
    expect(all[1]).toBe(4 + (2 + 6 * 7) + (2 + 4 * 7));
    expect([...words(9)]).toEqual([SECTION.sceneStatic, 4, 9, 6, 4, 0]);
  });
});

describe('figures: a ship turret part by part', () => {
  it('writes a batch of one part of its mesh with the part after the id (`figure_run` in packet.rs)', async () => {
    const { writeFigures, MESH_PART, LOOK_SKIN } = await import('./framePacket');
    const mesh = { id: 4, data: new Float32Array(0), count: 100 };
    const inst = Float32Array.from({ length: 16 }, (_, i) => i);
    const w = new PacketWriter();
    w.begin(1);
    writeFigures(
      w,
      [
        { mesh, data: inst, count: 1 },
        { mesh, data: inst, count: 1, first: 30, verts: 12 },
        { mesh, data: inst, count: 1, first: 42, verts: 6, skin: {} as never },
      ],
      () => true,
      () => 9,
    );
    const v = w.view();
    const u32 = new Uint32Array(v.buffer, v.byteOffset, v.byteLength / 4);
    const at = 4;
    expect(u32[at]).toBe(3);
    expect(u32[at + 1]).toBe(4);
    expect(u32[at + 2]).toBe(1);
    const second = at + 3 + 16;
    expect(Array.from(u32.subarray(second, second + 4))).toEqual([(MESH_PART | 4) >>> 0, 30, 12, 1]);
    const third = second + 4 + 16;
    expect(Array.from(u32.subarray(third, third + 5))).toEqual([(LOOK_SKIN | MESH_PART | 4) >>> 0, 9, 42, 6, 1]);
  });
});

describe("the frame's numbers", () => {
  // Nobody followed: eight zeros went into the figures' four lanes at the block's end, "offset is out of bounds", and the
  // desktop app drew no frame at all.
  it('are written with somebody followed and with nobody, each cut into its own lanes', () => {
    const p = {
      viewProj: new Float32Array(16), viewProjRel: new Float32Array(16), proj: new Float32Array(16), cameraPos: new Float32Array(3), cameraForward: new Float32Array(3),
      origin: [0, 0, 0], heat: { rate: null }, lifetime: null, splitPositive: [0, 0], splitNegative: [0, 0], splitScale: [0, 0],
    } as unknown as FrameParams;
    const lanes = (q: FrameParams) => {
      const w = new PacketWriter();
      w.begin(1);
      w.open(SECTION.frame);
      writeFrame(w, q, 0);
      w.close();
      const v = w.view();
      const f = new Float32Array(v.buffer, v.byteOffset, v.byteLength / 4).subarray(6);
      expect(f.length).toBe(FRAME_WORDS);
      return [Array.from(f.subarray(FRAME_AT.followCut, FRAME_AT.followCut + FOLLOW_CUT_LANES)), Array.from(f.subarray(FRAME_AT.figureCut, FRAME_AT.figureCut + FIGURE_CUT_LANES))];
    };
    expect(lanes(p)).toEqual([new Array(8).fill(0), new Array(4).fill(0)]);
    expect(lanes({ ...p, followCut: Float32Array.of(1, 2, 3, 4, 5, 6, 7, 8), figureCut: Float32Array.of(9, 10, 11, 12) })).toEqual([[1, 2, 3, 4, 5, 6, 7, 8], [9, 10, 11, 12]]);
  });
});
