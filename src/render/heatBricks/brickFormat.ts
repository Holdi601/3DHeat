/**
 * Heat bricks (Stage 6, 3D) as the core writes them (`native/crates/core/src/bricks.rs`): a 32-byte header, then a
 * zstd frame of 64 x 64 x 64 cells per channel (z, then y, then x), u16 or u32 little-endian. Level `l` covers the
 * octree's cube with 2^l x 2^l bricks across and as many up as the data's height needs.
 */

import { decompress as zstd } from 'fzstd';

export const BRICK = 64;
export const BRICK_CELLS = BRICK * BRICK * BRICK;
const HEADER = 32;

/** A brick's rows by cell, channels summed, kept sparse: most of a brick is air. */
export interface DecodedBrick {
  level: number;
  x: number;
  y: number;
  z: number;
  channels: number;
  estimate: boolean;
  max: number;
  /** Rows in the brick. */
  rows: number;
  /** The cells holding rows, `(z * 64 + y) * 64 + x`, ascending. */
  cells: Uint32Array;
  /** Their rows, every channel summed. */
  counts: Float32Array;
}

/** `level << 56 | z << 38 | y << 19 | x`, as the protocol's brick ids. */
export function brickId(level: number, x: number, y: number, z: number): bigint {
  return (BigInt(level) << 56n) | (BigInt(z) << 38n) | (BigInt(y) << 19n) | BigInt(x);
}

export function brickOf(id: bigint): { level: number; x: number; y: number; z: number } {
  return { level: Number(id >> 56n), z: Number((id >> 38n) & 0x3ffffn), y: Number((id >> 19n) & 0x7ffffn), x: Number(id & 0x7ffffn) };
}

/** A string key for maps: "l/x/y/z". */
export function brickKey(level: number, x: number, y: number, z: number): string {
  return `${level}/${x}/${y}/${z}`;
}

/** Bricks up at level `l` of an octree whose leaf `leaf` holds `zCells` cells up (`bricks_up` in the core). */
export function bricksUp(zCells: number, leaf: number, l: number): number {
  const per = BRICK * 2 ** (leaf - Math.min(l, leaf));
  return Math.max(1, Math.ceil(zCells / per));
}

export function decodeBrick(bytes: Uint8Array): DecodedBrick {
  if (bytes.length < HEADER || bytes[0] !== 0x48 || bytes[1] !== 0x33 || bytes[2] !== 0x44 || bytes[3] !== 0x42 || bytes[4] !== 1) {
    throw new Error('not a heat brick');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = bytes[5];
  const channels = bytes[6];
  const rawLen = dv.getUint32(28, true);
  if ((width !== 2 && width !== 4) || channels === 0 || rawLen !== BRICK_CELLS * channels * width) throw new Error('bad heat brick header');
  const raw = zstd(bytes.subarray(HEADER), new Uint8Array(rawLen));
  const v = width === 4 ? new Uint32Array(raw.buffer, raw.byteOffset, rawLen / 4) : new Uint16Array(raw.buffer, raw.byteOffset, rawLen / 2);
  const sum = new Float32Array(BRICK_CELLS);
  for (let c = 0; c < channels; c++) {
    const off = c * BRICK_CELLS;
    for (let i = 0; i < BRICK_CELLS; i++) sum[i] += v[off + i];
  }
  let n = 0;
  let rows = 0;
  for (let i = 0; i < BRICK_CELLS; i++) if (sum[i] !== 0) n++;
  const cells = new Uint32Array(n);
  const counts = new Float32Array(n);
  n = 0;
  for (let i = 0; i < BRICK_CELLS; i++) {
    if (sum[i] === 0) continue;
    cells[n] = i;
    counts[n++] = sum[i];
    rows += sum[i];
  }
  return {
    level: bytes[8],
    x: dv.getUint32(12, true),
    y: dv.getUint32(16, true),
    z: dv.getUint32(20, true),
    channels,
    estimate: (bytes[7] & 1) !== 0,
    max: dv.getUint32(24, true),
    rows,
    cells,
    counts,
  };
}
