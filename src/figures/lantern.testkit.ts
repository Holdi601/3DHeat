/**
 * Bramblewick, a made-up walking lantern, as a model pack would hold it: a `.glb` with a skin (format 1) and its
 * `.clips.glb`. Drawn from nothing but boxes: a round-shouldered lantern on two stilts, a handle, a wick.
 */

type M = number[]; // column-major 4x4
const IDENTITY: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const moved = (x: number, y: number, z: number): M => [...IDENTITY.slice(0, 12), x, y, z, 1];

function glb(json: Record<string, unknown>, bin: Uint8Array): Uint8Array {
  const pad = (b: Uint8Array, by: number) => {
    const out = new Uint8Array(Math.ceil(b.length / 4) * 4).fill(by);
    out.set(b);
    return out;
  };
  const j = pad(new TextEncoder().encode(JSON.stringify(json)), 32);
  const b = pad(bin, 0);
  const out = new Uint8Array(28 + j.length + b.length);
  const v = new DataView(out.buffer);
  [0x46546c67, 2, out.length, j.length, 0x4e4f534a].forEach((x, i) => v.setUint32(i * 4, x, true));
  out.set(j, 20);
  v.setUint32(20 + j.length, b.length, true);
  v.setUint32(24 + j.length, 0x004e4942, true);
  out.set(b, 28 + j.length);
  return out;
}

class Bin {
  bytes: number[] = [];
  views: { byteOffset: number; byteLength: number }[] = [];
  accessors: Record<string, unknown>[] = [];
  add(a: Float32Array | Uint16Array | Uint8Array, componentType: number, type: string, width: number, more: Record<string, unknown> = {}): number {
    while (this.bytes.length % 4) this.bytes.push(0);
    this.views.push({ byteOffset: this.bytes.length, byteLength: a.byteLength });
    this.bytes.push(...new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    return this.accessors.push({ bufferView: this.views.length - 1, componentType, count: a.length / width, type, ...more }) - 1;
  }
}

/** Joints: the figure, the lamp, a stilt a side. The idle pose stands the lamp 0.1 lower than it was bound. */
export const JOINTS = ['figure', 'lamp', 'stilt_l', 'stilt_r'];
const PLACES = [[0, 0, 0], [0, 1, 0], [0, 1, -0.2], [0, 1, 0.2]];
/** The lamp's idle place, below where it was bound. */
export const SAG = 0.1;

/** `spare` joints that hold nothing come before its own in the skin's list, as a hero's hair and cloth do. */
export function lanternModel(spare = 0): Uint8Array {
  const b = new Bin();
  const p: number[] = [];
  const j: number[] = [];
  const w: number[] = [];
  const idx: number[] = [];
  const box = (lo: number[], hi: number[], joint: number, blend = -1) => {
    const at = p.length / 3;
    for (let i = 0; i < 8; i++) {
      p.push(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]);
      j.push(spare + joint, spare + Math.max(0, blend), 0, 0);
      // The upper end of a stilt hangs half on the lamp.
      w.push(...(blend >= 0 && i & 2 ? [128, 127, 0, 0] : [255, 0, 0, 0]));
    }
    for (const f of [[0, 2, 1, 3], [4, 5, 6, 7], [0, 1, 4, 5], [2, 6, 3, 7], [0, 4, 2, 6], [1, 3, 5, 7]]) idx.push(at + f[0], at + f[1], at + f[2], at + f[2], at + f[1], at + f[3]);
  };
  box([-0.3, 1 - SAG, -0.35], [0.3, 1.8 - SAG, 0.35], 1);
  box([-0.05, 1.8 - SAG, -0.05], [0.05, 2 - SAG, 0.05], 1);
  box([-0.06, 0, -0.26], [0.06, 0.95, -0.14], 2, 1);
  box([-0.06, 0, 0.14], [0.06, 0.95, 0.26], 3, 1);
  const attributes = { POSITION: b.add(Float32Array.from(p), 5126, 'VEC3', 3), JOINTS_0: b.add(Uint16Array.from(j), 5123, 'VEC4', 4), WEIGHTS_0: b.add(Uint8Array.from(w), 5121, 'VEC4', 4, { normalized: true }) };
  const indices = b.add(Uint16Array.from(idx), 5123, 'SCALAR', 1);
  const more = Array.from({ length: spare }, (_, i) => i);
  const inverseBind = b.add(Float32Array.from([...more.map(() => [0, 0, 0]), ...PLACES].flatMap(([x, y, z]) => moved(-x, -y, -z))), 5126, 'MAT4', 16);
  const bindToIdle = b.add(Float32Array.from([...more.map(String), ...JOINTS].flatMap((n) => (n === 'lamp' ? moved(0, -SAG, 0) : IDENTITY))), 5126, 'MAT4', 16);
  const node = (i: number, more: Record<string, unknown> = {}) => ({ name: JOINTS[i], translation: i === 1 ? [0, 1 - SAG, 0] : PLACES[i], ...more });
  return glb(
    {
      asset: { version: '2.0' },
      nodes: [
        { name: 'unit', children: [1, 3], extras: { unit: 'bramblewick', domain: 'person', anchor: 'ground' } },
        { name: 'lod0', children: [2] }, { name: 'hull', mesh: 0, skin: 0 },
        node(0, { children: [4, 5, 6] }), node(1), node(2), node(3),
        ...more.map((i) => ({ name: `spare${i}` })),
      ],
      meshes: [{ primitives: [{ attributes, indices }] }],
      skins: [{ joints: [...more.map((i) => 7 + i), 3, 4, 5, 6], skeleton: 3, inverseBindMatrices: inverseBind, extras: { bindToIdle } }],
      accessors: b.accessors, bufferViews: b.views, buffers: [{ byteLength: b.bytes.length }],
    },
    Uint8Array.from(b.bytes),
  );
}

const about = (axis: 'x' | 'y' | 'z', a: number) => [axis === 'x' ? Math.sin(a / 2) : 0, axis === 'y' ? Math.sin(a / 2) : 0, axis === 'z' ? Math.sin(a / 2) : 0, Math.cos(a / 2)];

/** Its clips: standing (the lamp breathes), running (the stilts swing), a cast of the lamp alone, a strike, a fall that ends in the air. */
export function lanternClips(): Uint8Array {
  const b = new Bin();
  const animations: Record<string, unknown>[] = [];
  const clip = (name: string, seconds: number, tracks: { joint: number; path: 'rotation' | 'translation'; at: (k: number) => number[] }[]) => {
    const n = 9;
    const input = b.add(Float32Array.from({ length: n }, (_, i) => (seconds * i) / (n - 1)), 5126, 'SCALAR', 1);
    const samplers = tracks.map((t) => {
      const v = Float32Array.from(Array.from({ length: n }, (_, i) => t.at(i / (n - 1))).flat());
      return { input, output: b.add(v, 5126, t.path === 'rotation' ? 'VEC4' : 'VEC3', t.path === 'rotation' ? 4 : 3), interpolation: 'LINEAR' };
    });
    animations.push({ name, samplers, channels: tracks.map((t, i) => ({ sampler: i, target: { node: t.joint, path: t.path } })) });
  };
  const lamp = (y: number) => [0, 1 - SAG + y, 0];
  clip('idle', 2, [{ joint: 1, path: 'translation', at: (k) => lamp(0.03 * Math.sin(2 * Math.PI * k)) }]);
  clip('run', 0.8, [2, 3].map((joint) => ({ joint, path: 'rotation' as const, at: (k: number) => about('z', (joint === 2 ? 0.7 : -0.7) * Math.sin(2 * Math.PI * k)) })));
  clip('cast:ember_ring', 1, [{ joint: 1, path: 'rotation', at: (k) => about('y', 2 * Math.PI * k * 0.9) }]);
  clip('attack', 0.6, [{ joint: 0, path: 'rotation', at: (k) => about('z', -0.6 * Math.sin(Math.PI * k)) }]);
  clip('death', 1, [{ joint: 0, path: 'translation', at: (k) => [0, 1.5 * k, 0] }]);
  return glb({ asset: { version: '2.0' }, nodes: JOINTS.map((name, i) => ({ name, translation: i === 1 ? lamp(0) : PLACES[i] })), animations, accessors: b.accessors, bufferViews: b.views, buffers: [{ byteLength: b.bytes.length }] }, Uint8Array.from(b.bytes));
}

export const LANTERN_FACTS = {
  format: 1, file: 'bramblewick.clips.glb',
  names: {
    idle: { seconds: 2, loop: true }, run: { seconds: 0.8, loop: true, speed: 3 }, 'cast:ember_ring': { seconds: 1, loop: false, eventAt: 0.4, layer: true },
    attack: { seconds: 0.6, loop: false, eventAt: 0.3 }, death: { seconds: 1, loop: false, end: 'falls' },
  },
};
