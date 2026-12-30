/**
 * The globe for the desktop app's native viewport (`native/crates/viewport/src/globe.rs`), as bytes.
 *
 * The page keeps the globe's camera, chooses the tiles (`../lod.ts`), asks for
 * them and says which to let go (`../tiles.ts`); the viewport draws the list it
 * is given, so both renderers always show the same ground. Two kinds of bytes go over:
 *
 * - **Messages** (`viewport_globe`, one after the other): a tile's mesh and
 *   picture once, when it was built; the heat's points in slices, and other
 *   weights for them when some rows are left out. All of it is made ready off
 *   the viewport's drawing thread.
 * - **The frame** (`SECTION.globe` of the frame's packet): the camera in
 *   double, the look, the tiles to draw, the tiles let go.
 *
 * Everything the picture's precision hangs on is sent in double: the eye, the
 * view's axes and every tile's centre. The viewport works a tile's place out
 * from them in double and only then rounds, as the page does (`../camera.ts`).
 */

import type { CameraFrame } from '../camera';
import type { Vec3d } from '../geodesy';
import type { GlobeExtras, HeatSettings } from '../gl';
import { HAZE, SKY_PRESS, hazeRange, lightOf, skyEye, skyStrength } from '../groundLook';
import { MIN_PX } from '../heat';
import { SECTION, type PacketWriter } from '../../render/native/framePacket';

/** What a message is: its first word. */
export const GLOBE_MSG = {
  /** A tile, or the ball under them. */
  tile: 1,
  /** The heat's points: how many, in how many slices. 0: no heat. */
  heat: 2,
  /** One slice of them. */
  heatSlice: 3,
  /** Other weights for the points: in how many slices. 0: the points' own again. */
  weights: 4,
  weightSlice: 5,
  /** The tab is closed: everything is let go. */
  clear: 6,
} as const;

/** Words before a tile's arrays. */
export const GLOBE_TILE_HEAD = 18;
/** A tile's flags. */
export const GLOBE_TILE_UVS = 1;
export const GLOBE_TILE_IMAGE = 2;
/** Points in a slice of the heat (28 bytes each: 14 MB). */
export const GLOBE_HEAT_SLICE = 1 << 19;

/** Frame flags. */
export const GLOBE_SKY = 1;
export const GLOBE_QUIET = 2;
export const GLOBE_HEAT = 4;
/** Numbers of a frame after its flags: doubles, then floats. */
export const GLOBE_FRAME_F64 = 12;
export const GLOBE_FRAME_F32 = 28;

export interface TileOut {
  /** Six floats a vertex (offset from the centre, normal), three a colour, two a picture coordinate. */
  vertices: Float32Array;
  colours: Float32Array;
  uvs: Float32Array | null;
  ground: Uint32Array;
  water: Uint32Array;
  structure: Uint32Array;
  centre: Vec3d;
  /** The picture draped over it, RGBA. */
  image: { width: number; height: number; rgba: Uint8Array | Uint8ClampedArray } | null;
}

/** A tile's message: the viewport knows it by `id` from then on. */
export function tileMessage(id: number, t: TileOut): Uint8Array<ArrayBuffer> {
  const verts = t.vertices.length / 6;
  const uvs = t.uvs && t.uvs.length === verts * 2 ? t.uvs : null;
  const rgba = t.image?.rgba ?? null;
  const words = GLOBE_TILE_HEAD + verts * 9 + (uvs ? verts * 2 : 0) + t.ground.length + t.water.length + t.structure.length + (rgba ? rgba.length / 4 : 0);
  const buf = new ArrayBuffer(words * 4);
  const u = new Uint32Array(buf);
  const f = new Float32Array(buf);
  u.set([GLOBE_MSG.tile, id, (uvs ? GLOBE_TILE_UVS : 0) | (rgba ? GLOBE_TILE_IMAGE : 0), verts, t.ground.length, t.water.length, t.structure.length, t.image?.width ?? 0, t.image?.height ?? 0, 0]);
  new Float64Array(buf, 40, 3).set(t.centre);
  let at = GLOBE_TILE_HEAD;
  f.set(t.vertices, at);
  at += verts * 6;
  f.set(t.colours.subarray(0, verts * 3), at);
  at += verts * 3;
  if (uvs) {
    f.set(uvs, at);
    at += verts * 2;
  }
  for (const list of [t.ground, t.water, t.structure]) {
    u.set(list, at);
    at += list.length;
  }
  if (rgba) new Uint8Array(buf, at * 4).set(rgba);
  return new Uint8Array(buf);
}

const slices = (points: number) => Math.ceil(points / GLOBE_HEAT_SLICE);

function words(head: number[], body: Float32Array): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer((head.length + body.length) * 4);
  new Uint32Array(buf, 0, head.length).set(head);
  new Float32Array(buf, head.length * 4).set(body);
  return new Uint8Array(buf);
}

/** The heat's points (`packPoints`: seven floats each) as messages; null or none: the heat goes. */
export function* heatMessages(packed: Float32Array | null): Generator<Uint8Array<ArrayBuffer>> {
  const n = (packed?.length ?? 0) / 7;
  yield words([GLOBE_MSG.heat, n, slices(n)], new Float32Array(0));
  for (let k = 0; k < slices(n); k++) {
    yield words([GLOBE_MSG.heatSlice, k], packed!.subarray(k * GLOBE_HEAT_SLICE * 7, Math.min(n, (k + 1) * GLOBE_HEAT_SLICE) * 7));
  }
}

/** What each point weighs now, as many as there are points; null: what they came with. */
export function* weightMessages(w: Float32Array | null): Generator<Uint8Array<ArrayBuffer>> {
  const n = w?.length ?? 0;
  yield words([GLOBE_MSG.weights, slices(n)], new Float32Array(0));
  for (let k = 0; k < slices(n); k++) yield words([GLOBE_MSG.weightSlice, k], w!.subarray(k * GLOBE_HEAT_SLICE, Math.min(n, (k + 1) * GLOBE_HEAT_SLICE)));
}

export const clearMessage = (): Uint8Array<ArrayBuffer> => words([GLOBE_MSG.clear], new Float32Array(0));

export interface GlobeFrameOut {
  frame: CameraFrame;
  /** Where the view sits in the window, device pixels. */
  x: number;
  y: number;
  /** The tiles to draw, by id, the ball under them first. */
  tiles: number[];
  /** Tiles let go since the last frame sent. */
  gone: number[];
  heat: HeatSettings | null;
  look: Pick<GlobeExtras, 'dark' | 'quiet' | 'atmosphere'>;
}

/** `SECTION.globe`: flags, the doubles, the floats, the tiles to draw and the tiles let go (each a count and ids). */
export function writeGlobe(w: PacketWriter, g: GlobeFrameOut): void {
  const f = g.frame;
  w.open(SECTION.globe);
  w.word((g.look.atmosphere ? GLOBE_SKY : 0) | (g.look.quiet ? GLOBE_QUIET : 0) | (g.heat ? GLOBE_HEAT : 0));
  const back: Vec3d = [-f.forward[0], -f.forward[1], -f.forward[2]];
  w.words(new Uint32Array(Float64Array.from([...f.eye, ...f.right, ...f.up, ...back]).buffer));
  const e = skyEye(f.eye);
  const tan = Math.tan(f.fovY / 2);
  w.floats([
    ...[g.x, g.y, f.width, f.height],
    // The projection: x and y scale, the near plane, pixels a metre at one metre.
    ...[1 / (tan * f.aspect), 1 / tan, f.near, f.pixelScale],
    ...lightOf(f),
    ...HAZE,
    ...[hazeRange(f.eye), g.look.dark],
    ...[g.heat?.radius ?? 0, g.heat?.scale ?? 0, g.heat?.gain ?? 0, g.heat?.opacity ?? 0, MIN_PX],
    ...e,
    skyStrength(e),
    ...SKY_PRESS,
  ]);
  for (const ids of [g.tiles, g.gone]) {
    w.word(ids.length);
    w.words(ids);
  }
  w.close();
}
