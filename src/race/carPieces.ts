/**
 * The cars of a session's shared laps, one file each: the host's server takes them out of its car file
 * (`native/crates/session/src/pieces.rs`) and sends them with an index of every car the file has. Put together here
 * into a car pack as the file's own, so the same laps are drawn as the same cars:
 *
 * - the index lists the cars in the file's order, so `matchCar` finds for each lap the car it finds on the host's
 *   machine; one that is not shared is marked `absent` and drawn as the viewer's own body until it comes;
 * - a piece holds the car as the file describes it, and the bytes of its shape and every image its materials use.
 *   The offsets are moved to where the piece stands in the pack, and each car is checked as a file's is.
 */

import { checkCarV2, type CarPack, type PackCar } from './carPack';

const PIECE = 'H3DCARP1';

export interface CarIndex {
  format: string;
  version: number;
  game: string;
  source: string;
  cars: { key: string; ordinals: number[]; make: string; model: string; year: number | null; height: number }[];
}

/** The index of a car file's cars; null when the text is not one. */
export function carIndexOf(text: string): CarIndex | null {
  const x = JSON.parse(text) as CarIndex;
  if (x?.format !== 'heat3d-car-index' || (x.version !== 2 && x.version !== 3) || typeof x.game !== 'string' || !x.game || !Array.isArray(x.cars)) return null;
  const ok = x.cars.every((c) => c && typeof c.key === 'string' && Array.isArray(c.ordinals) && typeof c.make === 'string' && typeof c.model === 'string' && typeof c.height === 'number');
  return ok ? x : null;
}

/** One shared car: its file and what tells it from another version of itself (its hash). */
export interface CarPiece {
  blob: Blob;
  tag: string;
}

/** Each shared car's piece by its tag, to know what a later share brings anew. */
const tagOf = new WeakMap<PackCar, string>();

/** A piece's car with its offsets as they are in the piece itself. */
async function readPiece(blob: Blob): Promise<{ car: PackCar; version: number }> {
  const start = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (start.length < 12 || String.fromCharCode(...start.subarray(0, 8)) !== PIECE) throw new Error('not a car');
  const length = new DataView(start.buffer).getUint32(8, true);
  if (12 + length > blob.size) throw new Error('not a car');
  const head = JSON.parse(await blob.slice(12, 12 + length).text()) as { version: number; ranges: [number, number][]; car: PackCar };
  if (!Array.isArray(head.ranges) || !head.car || typeof head.car.key !== 'string') throw new Error('not a car');
  let at = 12 + length + (-(12 + length) & 3);
  const moved = new Map<string, number>();
  for (const [from, bytes] of head.ranges) {
    moved.set(`${from}:${bytes}`, at);
    at += bytes;
  }
  if (at !== blob.size) throw new Error(`car file: ${head.car.key}: data past the end of the file`);
  const place = (from: number | undefined, bytes: number | undefined) => {
    const to = moved.get(`${from}:${bytes}`);
    if (to === undefined) throw new Error(`car file: ${head.car.key}: data that was not sent`);
    return to;
  };
  const car: PackCar = { ...head.car, dataAt: place(head.car.dataAt, head.car.dataBytes) };
  if (head.version >= 3 && Array.isArray(car.images)) car.images = car.images.map((im) => ({ ...im, at: place(im?.at, im?.bytes) }));
  return { car, version: head.version };
}

/**
 * The shared cars as one pack. `had`: the pack made of an earlier share of the same game; its cars stay the very
 * objects they are (a car on screen is not read and put on the GPU again), and only new pieces are read.
 */
export async function carPackOfPieces(index: CarIndex, pieces: readonly CarPiece[], had?: CarPack): Promise<CarPack> {
  const old = new Map<string, PackCar>();
  for (const c of had?.version === index.version ? had.cars : []) {
    const tag = tagOf.get(c);
    if (tag) old.set(tag, c);
  }
  const cars = new Map<string, PackCar>();
  // The earlier share's bytes first, so its cars' offsets stand; then the new pieces.
  const parts: Blob[] = old.size && had?.blob ? [had.blob] : [];
  let size = parts[0]?.size ?? 0;
  const fresh: { car: PackCar; tag: string }[] = [];
  for (const p of pieces) {
    const same = old.get(p.tag);
    if (same) {
      cars.set(same.key, same);
      continue;
    }
    const { car, version } = await readPiece(p.blob);
    if (version !== index.version) throw new Error(`car file: ${car.key}: another version than its list`);
    car.dataAt! += size;
    for (const im of car.images ?? []) im.at += size;
    parts.push(p.blob);
    size += p.blob.size;
    fresh.push({ car, tag: p.tag });
  }
  for (const { car, tag } of fresh) {
    checkCarV2(car, size, index.version);
    tagOf.set(car, tag);
    cars.set(car.key, car);
  }
  return {
    game: index.game,
    source: String(index.source ?? ''),
    version: index.version,
    data: new ArrayBuffer(0),
    blob: new Blob(parts),
    shared: true,
    cars: index.cars.map((c) => cars.get(c.key) ?? { key: c.key, ordinals: c.ordinals, make: c.make, model: c.model, year: typeof c.year === 'number' ? c.year : null, height: c.height, length: 0, wheels: [], lights: [], absent: true }),
  };
}
