/** Unit files in the model packs' layout, made of boxes, for the tests that read packs (no game's data). */

/** A box as a glb mesh: 8 corners, 12 triangles. */
function box(lo: number[], hi: number[]): { p: Float32Array; i: Uint16Array } {
  const p = new Float32Array(24);
  for (let c = 0; c < 8; c++) {
    p[c * 3] = c & 1 ? hi[0] : lo[0];
    p[c * 3 + 1] = c & 2 ? hi[1] : lo[1];
    p[c * 3 + 2] = c & 4 ? hi[2] : lo[2];
  }
  const i = new Uint16Array([0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]);
  return { p, i };
}

export type BoxPart = { lo: number[]; hi: number[]; extras?: object };

/**
 * A synthetic unit file in the pack layout: by default a hull, running gear, a turret and a gun, at two levels of
 * detail; `dm` regions under a `dm` node.
 */
export function syntheticGlb(given?: Record<string, BoxPart>, dm: Record<string, BoxPart> = {}): Uint8Array {
  const parts: Record<string, BoxPart> = given ?? {
    hull: { lo: [-3, 0.4, -1.5], hi: [3, 1.6, 1.5] },
    gear: { lo: [-3, 0, -1.6], hi: [3, 0.6, 1.6] },
    turret: { lo: [-1, 1.6, -1], hi: [1, 2.3, 1], extras: { joint: 'yaw', pivot: [0.2, 1.6, 0] } },
    gun: { lo: [1, 1.9, -0.1], hi: [4.5, 2.1, 0.1], extras: { joint: 'pitch', pivot: [1.0, 2.0, 0], parent: 'turret' } },
  };
  const chunks: Uint8Array[] = [];
  let size = 0;
  const views: object[] = [];
  const accessors: object[] = [];
  const meshes: object[] = [];
  const nodes: { name: string; mesh?: number; children?: number[]; extras?: object }[] = [{ name: 'unit', children: [], extras: { anchor: 'ground' } }];
  const add = (b: Uint8Array) => {
    views.push({ buffer: 0, byteOffset: size, byteLength: b.length });
    chunks.push(b);
    size += (b.length + 3) & ~3;
    if (b.length & 3) chunks.push(new Uint8Array(4 - (b.length & 3)));
    return views.length - 1;
  };
  const mesh = (q: BoxPart) => {
    const { p, i } = box(q.lo, q.hi);
    accessors.push({ bufferView: add(new Uint8Array(p.buffer)), componentType: 5126, count: 8, type: 'VEC3' });
    accessors.push({ bufferView: add(new Uint8Array(i.buffer)), componentType: 5123, count: 36, type: 'SCALAR' });
    meshes.push({ primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1 }] });
    return meshes.length - 1;
  };
  if (Object.keys(dm).length) {
    const di = nodes.push({ name: 'dm', children: [] }) - 1;
    for (const [name, q] of Object.entries(dm)) nodes[di].children!.push(nodes.push({ name: `dm:${name}`, mesh: mesh(q), ...(q.extras ? { extras: q.extras } : {}) }) - 1);
  }
  for (let l = 0; l < 2; l++) {
    const li = nodes.push({ name: `lod${l}`, children: [] }) - 1;
    nodes[0].children!.push(li);
    for (const [name, q] of Object.entries(parts)) {
      const { p, i } = box(q.lo, q.hi);
      accessors.push({ bufferView: add(new Uint8Array(p.buffer)), componentType: 5126, count: 8, type: 'VEC3' });
      accessors.push({ bufferView: add(new Uint8Array(i.buffer)), componentType: 5123, count: 36, type: 'SCALAR' });
      meshes.push({ primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1 }] });
      nodes[li].children!.push(nodes.push({ name, mesh: meshes.length - 1, ...(q.extras ? { extras: q.extras } : {}) }) - 1);
    }
  }
  let js = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, nodes, meshes, accessors, bufferViews: views, buffers: [{ byteLength: size }] }));
  if (js.length & 3) js = new Uint8Array([...js, ...new Array(4 - (js.length & 3)).fill(32)]);
  const bin = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    bin.set(c, o);
    o += c.length;
  }
  const out = new Uint8Array(12 + 8 + js.length + 8 + bin.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, js.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(js, 20);
  dv.setUint32(20 + js.length, bin.length, true);
  dv.setUint32(24 + js.length, 0x004e4942, true);
  out.set(bin, 28 + js.length);
  return out;
}
