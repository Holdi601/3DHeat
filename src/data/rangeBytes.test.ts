import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGlb, parseGlbRanges, parseModel, SLICE_VERTICES, WHOLE_BYTES, type RawMesh } from './modelParse';
import { BLOCK_BYTES, KEEP_BYTES, RangeBytes } from './rangeBytes';

/** A .glb of `json` with its views' bytes one after another. */
function glb(json: Record<string, unknown>, views: ArrayBufferView[]): Uint8Array<ArrayBuffer> {
  let at = 0;
  const bufferViews = views.map((v) => {
    const o = at;
    at += Math.ceil(v.byteLength / 4) * 4;
    return { buffer: 0, byteOffset: o, byteLength: v.byteLength, ...((v as { stride?: number }).stride ? { byteStride: (v as { stride?: number }).stride } : {}) };
  });
  let text = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ byteLength: at }], bufferViews, ...json });
  while (text.length % 4) text += ' ';
  const out = new Uint8Array(28 + text.length + at);
  const dv = new DataView(out.buffer);
  [0x46546c67, 2, out.length, text.length, 0x4e4f534a].forEach((w, i) => dv.setUint32(i * 4, w, true));
  out.set(new TextEncoder().encode(text), 20);
  dv.setUint32(20 + text.length, at, true);
  dv.setUint32(24 + text.length, 0x004e4942, true);
  views.forEach((v, i) => out.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), 28 + text.length + bufferViews[i].byteOffset));
  return out;
}

/** A ground of `side` x `side` corners, coloured, two triangles a square. */
function ground(side: number): { pos: Float32Array; col: Uint8Array; idx: Uint32Array } {
  const pos = new Float32Array(side * side * 3);
  const col = new Uint8Array(side * side * 4);
  for (let z = 0, i = 0; z < side; z++)
    for (let x = 0; x < side; x++, i++) {
      pos[i * 3] = x * 2;
      pos[i * 3 + 1] = Math.sin(x / 9) * Math.cos(z / 7) * 5;
      pos[i * 3 + 2] = z * 2;
      col[i * 4] = x;
      col[i * 4 + 1] = z;
      col[i * 4 + 2] = x + z;
    }
  const idx = new Uint32Array((side - 1) * (side - 1) * 6);
  let k = 0;
  for (let z = 0; z + 1 < side; z++)
    for (let x = 0; x + 1 < side; x++) {
      const a = z * side + x;
      idx.set([a, a + side, a + 1, a + 1, a + side, a + side + 1], k);
      k += 6;
    }
  return { pos, col, idx };
}

/** A ground, a turned house twice (its attributes side by side, short indices), and an unused gigantic part. */
function level(side: number, unused = 0): Uint8Array<ArrayBuffer> {
  const g = ground(side);
  const house = new Float32Array([0, 0, 0, 0, 1, 0, 4, 0, 0, 0, 1, 0, 0, 6, 0, 0, 1, 0, 0, 0, 4, 0, 1, 0]);
  (house as unknown as { stride: number }).stride = 24;
  const n = side * side;
  return glb(
    {
      scene: 0,
      scenes: [{ nodes: [0, 1, 2] }],
      nodes: [
        { name: 'ground:a', mesh: 0 },
        { name: 'structure:b', mesh: 1, translation: [10, 0, 10], rotation: [0, 0.6, 0, 0.8] },
        { name: 'structure:c', mesh: 1, translation: [30, 0, 10] },
      ],
      meshes: [
        { primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, indices: 2 }] },
        { primitives: [{ attributes: { POSITION: 3, NORMAL: 4 }, indices: 5 }] },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: n, type: 'VEC3' },
        { bufferView: 1, componentType: 5121, normalized: true, count: n, type: 'VEC4' },
        { bufferView: 2, componentType: 5125, count: g.idx.length, type: 'SCALAR' },
        { bufferView: 4, componentType: 5126, count: 4, type: 'VEC3' },
        { bufferView: 4, byteOffset: 12, componentType: 5126, count: 4, type: 'VEC3' },
        { bufferView: 5, componentType: 5123, count: 6, type: 'SCALAR' },
      ],
    },
    [g.pos, g.col, g.idx, new Uint8Array(unused), house, new Uint16Array([0, 1, 2, 0, 2, 3])],
  );
}

const same = (a: RawMesh, b: RawMesh): void => {
  expect(a.triangles).toBe(b.triangles);
  expect(a.bounds).toEqual(b.bounds);
  expect(a.parts).toEqual(b.parts);
  for (const k of ['vertices', 'colours', 'indices'] as const) {
    const [x, y] = [a[k]!, b[k]!];
    expect(x.length).toBe(y.length);
    expect(Buffer.compare(Buffer.from(x.buffer, x.byteOffset, x.byteLength), Buffer.from(y.buffer, y.byteOffset, y.byteLength))).toBe(0);
  }
};

const ranged = (bytes: Uint8Array<ArrayBuffer>, asked: Array<[number, number]> = []): RangeBytes =>
  new RangeBytes(bytes.length, async (start, length) => {
    asked.push([start, length]);
    return bytes.slice(start, start + length).buffer;
  });

afterEach(() => vi.unstubAllGlobals());

describe('a level read by ranges', () => {
  it('is the level read whole, and reads no more than its parts name', async () => {
    const bytes = level(300, 20 * 1024 * 1024);
    const asked: Array<[number, number]> = [];
    const file = ranged(bytes, asked);
    same((await parseGlbRanges(file))!, parseGlb(bytes.buffer));
    // The 20 MB no part names are never asked for (but for the ends of the blocks beside them).
    expect(asked.reduce((a, [, n]) => a + n, 0)).toBeLessThan(bytes.length - 20 * 1024 * 1024 + 3 * BLOCK_BYTES);
  });

  it('reads only the placed objects of a level whose ground is tiled', async () => {
    const bytes = level(1200);
    const asked: Array<[number, number]> = [];
    const mesh = (await parseGlbRanges(ranged(bytes, asked), { only: 'structures' }))!;
    expect(mesh.parts.map((p) => p.name)).toEqual(['structure:b', 'structure:c']);
    expect(asked.reduce((a, [, n]) => a + n, 0)).toBeLessThanOrEqual(2 * BLOCK_BYTES);
    expect(bytes.length).toBeGreaterThan(8 * BLOCK_BYTES);
  });

  it('adds a big part in slices, each no bigger than a slice', async () => {
    const side = Math.ceil(Math.sqrt(SLICE_VERTICES * 1.3));
    const bytes = level(side);
    const asked: Array<[number, number]> = [];
    const mesh = (await parseGlbRanges(ranged(bytes, asked)))!;
    expect(Math.max(...asked.map(([, n]) => n))).toBeLessThanOrEqual(SLICE_VERTICES * 6 * 4 + BLOCK_BYTES);
    const g = ground(side);
    // Colours and places of vertices of both slices, and the triangles' order.
    for (const v of [0, SLICE_VERTICES - 1, SLICE_VERTICES, side * side - 1]) {
      expect([...mesh.vertices.subarray(v * 6, v * 6 + 3)]).toEqual([...g.pos.subarray(v * 3, v * 3 + 3)]);
      expect(mesh.colours![v * 3 + 1]).toBeCloseTo(g.col[v * 4 + 1] / 255, 6);
    }
    expect(Buffer.compare(Buffer.from(mesh.indices.buffer, 0, g.idx.byteLength), Buffer.from(g.idx.buffer))).toBe(0);
    expect(mesh.parts.map((p) => p.count)).toEqual([g.idx.length, 6, 6]);
    // One store each, made at its size: no slack, nothing copied on the way.
    expect(mesh.vertices.buffer.byteLength).toBe(mesh.vertices.byteLength);
    expect(mesh.colours!.buffer.byteLength).toBe(mesh.colours!.byteLength);
  });

  it('keeps few blocks, however many it reads', async () => {
    const file = new RangeBytes(100 * KEEP_BYTES, async (_s, n) => new ArrayBuffer(n));
    for (let i = 0; i < 60; i++) {
      await file.read({ start: i * 3 * BLOCK_BYTES, length: 10 });
      expect(file.heldBytes).toBeLessThanOrEqual(KEEP_BYTES);
    }
    // One read for itself is not kept at all; one others need next is.
    const before = file.heldBytes;
    expect((await file.read({ start: KEEP_BYTES * 9, length: BLOCK_BYTES * 3 })).own).toBe(true);
    expect(file.heldBytes).toBe(before);
    await file.read({ start: KEEP_BYTES * 9, length: BLOCK_BYTES * 3, again: true });
    expect(file.have({ start: KEEP_BYTES * 9 + 12, length: BLOCK_BYTES * 3 - 12 })?.own).toBe(false);
  });

  it('says so where the file ends before what it says it holds', async () => {
    const bytes = level(300);
    const cut = bytes.slice(0, bytes.length - 40);
    // The binary part is not whole, as for a file read whole: nothing of it is used.
    await expect(parseGlbRanges(ranged(cut))).rejects.toThrow();
    const file = new RangeBytes(100, async () => new ArrayBuffer(3));
    await expect(file.read({ start: 0, length: 12 })).rejects.toThrow(/changed/);
    await expect(file.read({ start: 90, length: 12 })).rejects.toThrow(/ends before/);
  });
});

describe('a model behind a URL', () => {
  const bytes = level(300);
  const serve = (ranges: boolean, size = bytes) => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init?: { headers?: Record<string, string> }) => {
      const range = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range ?? '');
      calls.push(range ? range[0] : 'whole');
      if (!range || !ranges) return new Response(size, { headers: { 'content-length': String(size.length) } });
      const end = Math.min(size.length, Number(range[2]) + 1);
      const part = size.subarray(Number(range[1]), end);
      return new Response(part, { status: 206, headers: { 'content-length': String(part.length), 'content-range': `bytes ${range[1]}-${end - 1}/${size.length}` } });
    });
    return calls;
  };

  it('costs one request for a small file, with or without a server that gives ranges', async () => {
    for (const ranges of [true, false]) {
      const calls = serve(ranges);
      same(await parseModel({ name: 'a.glb', url: 'http://x/a.glb' }), parseGlb(bytes.buffer));
      expect(calls).toHaveLength(1);
    }
  });

  it('reads a big one by its ranges', async () => {
    const big = level(300, WHOLE_BYTES);
    const calls = serve(true, big);
    same(await parseModel({ name: 'a.glb', url: 'http://x/a.glb' }), parseGlb(big.buffer));
    expect(calls.length).toBeGreaterThan(1);
    expect(calls).not.toContain('whole');
    same(await parseModel(new File([big], 'a.glb')), parseGlb(big.buffer));
  });
});
