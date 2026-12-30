/**
 * The globe for the desktop app's viewport, against made-up ground.
 *
 * The scenes here are written as bytes to `native/vectors/globe` together with
 * where their marks belong on the screen, worked out in double by the page's
 * own camera. `native/crates/viewport/tests/globe.rs` reads the same bytes: the
 * places it works out must be the page's to a hundredth of a pixel, and the
 * picture it draws must show the marks' colours there. After a change:
 *
 *   UPDATE_GLOBE=1 npx vitest run src/globe/native/globePacket.test.ts
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PacketWriter } from '../../render/native/framePacket';
import { cameraFrame, project, type GlobeCamera } from '../camera';
import { WGS84, enuBasis, geodeticToEcef, type Vec3d } from '../geodesy';
import { baseMesh } from '../groundLook';
import { packPoints } from '../heat';
import { GLOBE_FRAME_F32, GLOBE_FRAME_F64, GLOBE_HEAT_SLICE, GLOBE_TILE_HEAD, clearMessage, heatMessages, tileMessage, weightMessages, writeGlobe, type TileOut } from './globePacket';
import { NativeGlobe } from './nativeGlobe';
import type { Entry } from '../tiles';
import { GLOBE_HEAT_WGSL, GLOBE_SHOW_WGSL, GLOBE_SKY_WGSL, GLOBE_TILE_WGSL } from './globeWgsl';

const dir = join(__dirname, '..', '..', '..', 'native', 'vectors', 'globe');
const none = new Uint32Array(0);

const PLACE = { lat: 47.123456, lon: 8.654321, h: 512.25 };
const BASIS = enuBasis(PLACE.lat, PLACE.lon);
const CENTRE = geodeticToEcef(WGS84, PLACE.lat, PLACE.lon, PLACE.h);
/** An offset from the tile's centre, metres east, north, up. */
const enu = (e: number, n: number, u: number): Vec3d => [0, 1, 2].map((k) => BASIS.east[k] * e + BASIS.north[k] * n + BASIS.up[k] * u) as Vec3d;

/** Flat quads facing up, each with its middle, half its side and its colour, as one tile. */
function quads(list: Array<{ at: [number, number, number]; half: number; colour: [number, number, number] }>, part: 'ground' | 'structure', image: TileOut['image'] = null): TileOut {
  const vertices: number[] = [];
  const colours: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  for (const q of list) {
    const a = vertices.length / 6;
    for (const [x, y] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      vertices.push(...enu(q.at[0] + x * q.half, q.at[1] + y * q.half, q.at[2]), ...BASIS.up);
      colours.push(...q.colour);
      uvs.push((x + 1) / 2, (1 - y) / 2);
    }
    idx.push(a, a + 1, a + 2, a, a + 2, a + 3);
  }
  return { vertices: new Float32Array(vertices), colours: new Float32Array(colours), uvs: image ? new Float32Array(uvs) : null, ground: none, water: none, structure: none, [part]: new Uint32Array(idx), centre: CENTRE, image };
}

const MARKS: Array<{ name: string; at: [number, number, number]; colour: [number, number, number] }> = [
  { name: 'red', at: [0, 0, 0.05], colour: [1, 0, 0] },
  { name: 'green', at: [12, 7, 0.05], colour: [0, 1, 0] },
  { name: 'blue', at: [-9, 14, 0.05], colour: [0, 0, 1] },
  // Hangs under the ground: must not be seen.
  { name: 'hidden', at: [5, -6, -0.05], colour: [1, 0, 1] },
];

const ball = baseMesh(WGS84, 16, 32);
const chequer = { width: 2, height: 2, rgba: Uint8Array.from([255, 255, 0, 255, 0, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]) };
const heatAt = { lat: PLACE.lat, lon: PLACE.lon };
const messages = [
  tileMessage(1, { vertices: ball.vertices, colours: ball.colours, uvs: null, ground: ball.indices, water: none, structure: none, centre: [0, 0, 0], image: null }),
  tileMessage(2, quads([{ at: [0, 0, 0], half: 400, colour: [0.5, 0.5, 0.5] }], 'ground')),
  tileMessage(3, quads(MARKS.map((m) => ({ at: m.at, half: 1, colour: m.colour })), 'structure')),
  tileMessage(4, quads([{ at: [30, 30, 0.02], half: 8, colour: [0, 0, 0] }], 'ground', chequer)),
  ...heatMessages(packPoints(WGS84, { count: 2, lat: Float64Array.of(heatAt.lat, 0), lon: Float64Array.of(heatAt.lon, 170), alt: Float32Array.of(0, 0), weight: Float32Array.of(1, 1) } as unknown as Parameters<typeof packPoints>[1])),
];

const cam = (range: number, tilt: number, heading: number): GlobeCamera => ({ lat: PLACE.lat, lon: PLACE.lon, height: PLACE.h, range, heading, tilt });
const SIZE = { width: 640, height: 360 };
const scenes = {
  street: { frame: cameraFrame(WGS84, cam(60, 0.9, 0.4), SIZE.width, SIZE.height, undefined, PLACE.h), tiles: [1, 2, 3, 4], heat: null, x: 0, y: 0 },
  down: { frame: cameraFrame(WGS84, cam(45, 0, 0), SIZE.width, SIZE.height, undefined, PLACE.h), tiles: [1, 2, 3, 4], heat: null, x: 40, y: 20 },
  space: { frame: cameraFrame(WGS84, cam(12_000_000, 0, 0), SIZE.width, SIZE.height), tiles: [1], heat: { radius: 300_000, scale: 1, gain: 1, opacity: 1 }, x: 0, y: 0 },
};

const packet = (s: (typeof scenes)[keyof typeof scenes], seq: number) => {
  const w = new PacketWriter();
  w.begin(seq);
  writeGlobe(w, { ...s, gone: [], look: { dark: 0, quiet: false, atmosphere: true } });
  return w.view().slice();
};

const same = (name: string, bytes: Uint8Array | string) => {
  const path = join(dir, name);
  if (process.env.UPDATE_GLOBE) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, bytes);
    return;
  }
  const hint = `${name} is stale: UPDATE_GLOBE=1 npx vitest run src/globe/native/globePacket.test.ts`;
  expect(existsSync(path), hint).toBe(true);
  const have = readFileSync(path);
  if (typeof bytes === 'string') expect(have.toString('utf8').replace(/\r\n/g, '\n'), hint).toBe(bytes);
  else expect(Buffer.compare(have, Buffer.from(bytes)), hint).toBe(0);
};

describe('the globe for the native viewport', () => {
  it('writes the scenes its Rust side is held against', () => {
    const total = messages.reduce((n, m) => n + 4 + m.length, 0);
    const all = new Uint8Array(total);
    let at = 0;
    for (const m of messages) {
      new DataView(all.buffer).setUint32(at, m.length, true);
      all.set(m, at + 4);
      at += 4 + m.length;
    }
    same('messages.bin', all);
    const expected: Record<string, unknown> = {};
    let seq = 1;
    for (const [name, s] of Object.entries(scenes)) {
      same(`${name}.packet`, packet(s, seq++));
      const marks = s.tiles.includes(3)
        ? MARKS.map((m) => {
            const o = enu(...m.at);
            const p = project(s.frame, [CENTRE[0] + o[0], CENTRE[1] + o[1], CENTRE[2] + o[2]])!;
            return { name: m.name, offset: o, x: Number(p.x.toFixed(4)), y: Number(p.y.toFixed(4)) };
          })
        : [];
      expected[name] = { ...SIZE, x: s.x, y: s.y, centre: CENTRE, eye: s.frame.eye, marks };
    }
    same('expected.json', `${JSON.stringify(expected, null, 1)}\n`);
  });

  it('lays the frame out as the Rust side reads it', () => {
    const b = packet(scenes.street, 1);
    const u = new Uint32Array(b.buffer);
    // Four words of the packet, the section's tag and length, the flags, the numbers, two lists.
    expect(u[4]).toBe(32);
    expect(u[5]).toBe(1 + GLOBE_FRAME_F64 * 2 + GLOBE_FRAME_F32 + 1 + 4 + 1);
    const eye = new Float64Array(b.slice(7 * 4, 7 * 4 + 24).buffer);
    expect(Array.from(eye)).toEqual(scenes.street.frame.eye);
  });

  it('sends a tile whole, its centre in double', () => {
    const m = tileMessage(9, quads([{ at: [0, 0, 0], half: 1, colour: [1, 1, 1] }], 'ground', chequer));
    expect(Array.from(new Float64Array(m.buffer, 40, 3))).toEqual(CENTRE);
    expect(m.length).toBe((GLOBE_TILE_HEAD + 4 * 11 + 6 + 4) * 4);
  });

  it('sends the heat in slices, and other weights for it alone', () => {
    const n = GLOBE_HEAT_SLICE + 3;
    const list = [...heatMessages(new Float32Array(n * 7))].map((m) => m.length);
    expect(list).toEqual([12, 8 + GLOBE_HEAT_SLICE * 28, 8 + 3 * 28]);
    expect([...weightMessages(new Float32Array(n))].map((m) => m.length)).toEqual([8, 8 + GLOBE_HEAT_SLICE * 4, 8 + 12]);
    expect([...weightMessages(null)].map((m) => Array.from(new Uint32Array(m.buffer)))).toEqual([[4, 0]]);
    expect(Array.from(new Uint32Array(clearMessage().buffer))).toEqual([6]);
  });
});

/** The numbers a piece of shader is made of, in order. */
const numbers = (s: string) => (s.replace(/\/\/.*$/gm, '').match(/(?<![\w.])\d+(\.\d+)?/g) ?? []).map(Number);
const body = (src: string, from: string, to: string) => {
  const a = src.indexOf(from);
  expect(a, from).toBeGreaterThan(-1);
  return src.slice(a, src.indexOf(to, a));
};

describe('both globes look the same', () => {
  const gl = readFileSync(join(__dirname, '..', 'gl.ts'), 'utf8').replace(/\r\n/g, '\n');
  const sky = readFileSync(join(__dirname, '..', 'skyGl.ts'), 'utf8').replace(/\r\n/g, '\n');
  it('the heat has the same colours', () => {
    expect(numbers(body(GLOBE_SHOW_WGSL, 'let a = ', '\n}'))).toEqual(numbers(body(gl, 'vec3 a = ', '\n}')));
    expect(numbers(body(GLOBE_SHOW_WGSL, 'if (v <=', 'f.heat.y'))).toEqual(expect.arrayContaining([0.002, 6, 0.55, 0.45]));
    expect(numbers(body(gl, 'if (v <=', 'uOpacity;'))).toEqual(expect.arrayContaining([0.002, 6, 0.55, 0.45]));
  });
  it('the sky, the ground and the bumps are made of the same numbers', () => {
    expect(numbers(body(GLOBE_SKY_WGSL, 'let a = 0.95', 'return'))).toEqual(numbers(body(sky, 'float a = 0.95', 'outColour =')));
    const set = (s: string) => [...new Set(numbers(s))].filter((n) => n % 1 !== 0).sort();
    expect(set(body(GLOBE_TILE_WGSL, 'fn fsTile', '\n}'))).toEqual(set(body(gl, 'in float vDist;\nuniform vec3 uLight;', '\n}`')).filter((n) => n !== 0.0));
    expect(set(body(GLOBE_HEAT_WGSL, 'let p = (hi', '\n}')).filter((n) => n !== 2)).toEqual(set(body(gl, 'vec3 p = (aHi', '\n}`')));
  });
});

describe('the page tells the viewport about its tiles', () => {
  const entry = (key: string, bytes = 100, image: ImageBitmap | null = null) => {
    const q = quads([{ at: [0, 0, 0], half: 1, colour: [1, 1, 1] }], 'ground');
    return { key, z: 1, x: 0, y: 0, bytes, lastUsed: 0, gpu: null, tile: { mesh: { vertices: q.vertices, colours: q.colours, indices: q.ground, waterIndices: none, structureIndices: none }, uvs: null, image, centre: CENTRE } } as unknown as Entry;
  };
  const lists = (w: PacketWriter) => {
    const u = new Uint32Array(w.view().slice().buffer);
    const at = 7 + GLOBE_FRAME_F64 * 2 + GLOBE_FRAME_F32;
    const n = u[at];
    return { tiles: Array.from(u.slice(at + 1, at + 1 + n)), gone: Array.from(u.slice(at + 2 + n)) };
  };
  const frame = (g: NativeGlobe, tiles: Entry[]) => {
    const w = new PacketWriter();
    w.begin(1);
    g.draw(w, scenes.street.frame, { x: 0, y: 0 }, tiles, null, 0, { dark: 0, quiet: false, atmosphere: false });
    return lists(w);
  };

  it('sends each once, a few megabytes a frame, and lets go only with a frame that no longer draws it', () => {
    const sent: Uint8Array[] = [];
    let closed = 0;
    const g = new NativeGlobe((m) => sent.push(m), () => chequer);
    g.makeBase(WGS84);
    const picture = { close: () => closed++ } as unknown as ImageBitmap;
    const a = entry('a', 4e6, picture);
    const b = entry('b', 4e6);
    const arrived = [a, b];
    expect(g.uploadSome(arrived, () => null)).toBe(1);
    expect(closed).toBe(1);
    expect(frame(g, [a])).toEqual({ tiles: [1, 2], gone: [] });
    // Built again under other options: the new one takes its place, the old one goes with the same frame.
    const a2 = entry('a');
    arrived.push(a2);
    expect(g.uploadSome(arrived, (e) => (e === a2 ? a : null))).toBe(2);
    expect(sent).toHaveLength(4);
    expect(frame(g, [a2, b])).toEqual({ tiles: [1, 4, 3], gone: [2] });
    expect(frame(g, [a2, b]).gone).toEqual([]);
    expect(g.gpuBytes).toBe(4e6 + 100);
  });

  it('sends the heat a slice a frame, and never weights for points that are gone', () => {
    const sent: number[] = [];
    const g = new NativeGlobe((m) => sent.push(new Uint32Array(m.buffer, 0, 1)[0]));
    const pump = () => {
      while (g.pumpHeat());
    };
    g.setHeat(new Float32Array((GLOBE_HEAT_SLICE + 1) * 7));
    expect(g.pumpHeat()).toBe(true);
    expect(sent).toEqual([2]);
    g.setHeatWeights(new Float32Array(GLOBE_HEAT_SLICE + 1));
    pump();
    expect(sent).toEqual([2, 3, 3, 4, 5, 5]);
    sent.length = 0;
    g.setHeatWeights(new Float32Array(GLOBE_HEAT_SLICE + 1));
    g.setHeat(new Float32Array(7));
    g.setHeatWeights(new Float32Array(5));
    pump();
    expect(sent).toEqual([2, 3]);
  });
});
