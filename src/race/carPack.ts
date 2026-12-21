/**
 * The car files the game tools write (`heat3d-forza-maps cars`, `heat3d-ac
 * cars`): each car of an installed game in its own shape at its true size.
 *
 * Version 1 is one low-detail shell a car, the whole file gzipped. Version 2
 * carries each car as the game draws it: every level of detail, the finest
 * whole, each the body and the four wheels apart, every face with its material
 * (`carLods.ts`). Its header is read at once; a car's own data (one gzip
 * member each) only when a lap is drawn as that car, so a file of hundreds of
 * cars stays on disk. Version 3 adds the game's look: texture coordinates per
 * piece, the car's images (JPEG or PNG, stored outside any gzip and decoded
 * straight from the file, `carSkin.ts`), and per material its image, how its
 * alpha is drawn, its roughness and metal.
 *
 * The shapes are the game's, so the viewer ships none: the file is made on the
 * machine the game is on, loaded once, and kept in this browser.
 */

import { finishModel, shellModel, type CarModel } from './carModel';

/** A car in the file. Numbers are metres, in the car's axes: x right, y up, z forward. */
export interface PackCar {
  key: string;
  ordinals: number[];
  make: string;
  model: string;
  year: number | null;
  /** Roof over the road, and nose to tail. */
  height: number;
  length: number;
  /** x, y, z, radius of each wheel: FL, FR, RL, RR. */
  wheels: number[][];
  lights: number[][];
  /** Version 1: the shell's place in `CarPack.data`. */
  vertexAt?: number;
  vertices?: number;
  faceAt?: number;
  faces?: number;
  /** Version 2: the car's materials, its levels of detail (finest first) and where its gzipped data is in the file. */
  materials?: PackMaterial[];
  lods?: PackLod[];
  dataAt?: number;
  dataBytes?: number;
  rawBytes?: number;
  /** Version 3: the car's images; materials point into this list. Identical images of several cars are stored once. */
  images?: PackImage[];
  /** Version 2: where the wheels' size comes from - `telemetry`: measured from the laps the tool found for the car; `estimate`: from its shape. */
  wheelSize?: 'telemetry' | 'estimate';
  /** A shared pack (`carPieces.ts`): the host's file has this car, but it is not shared here: known by name only. */
  absent?: boolean;
}

/**
 * What a material is: `paint` is the body's paint (the game's livery, or the lap's colour), `decal` a livery's number,
 * logo or stripe over it, `taillight` lights up as the car brakes, `tyre` shows its temperature.
 */
export type MaterialKind = 'paint' | 'decal' | 'glass' | 'light' | 'taillight' | 'tyre' | 'rim' | 'chrome' | 'trim' | 'interior' | 'other';

export interface PackMaterial {
  name: string;
  kind: MaterialKind;
  /** sRGB, 0-1: the material's colour, a textured one's average (what a far car is drawn in). */
  colour: number[];
  alpha?: number;
  /** Version 3, each optional: its base-colour image (an index into the car's `images`), normal and roughness/metal maps. */
  texture?: number;
  normalTexture?: number;
  /** G: roughness, B: metal. */
  mrTexture?: number;
  /** `MASK`: texels below `alphaCutoff` are not drawn; `BLEND`: see-through. Absent: glass blends, the rest is opaque. */
  alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
  alphaCutoff?: number;
  doubleSided?: boolean;
  roughness?: number;
  metallic?: number;
  /** Which texture coordinates the images use: the piece's `uvAt` (0, the default) or `uv2At` (1). */
  uvSet?: number;
}

/** A version 3 image: `at` is its first byte in the file itself (no gzip round it), so it is decoded straight from there. */
export interface PackImage {
  at: number;
  bytes: number;
  mime: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
}

export interface PackLod {
  /** The game's distance for this level, metres, where the files say. */
  distance?: number;
  parts: PackPart[];
}

export interface PackPart {
  name: string;
  role: 'body' | 'wheel';
  /** 0-3 (FL, FR, RL, RR) for a wheel. */
  wheel?: number;
  /** A wheel's hub, in the file's axes. */
  pivot: number[];
  pieces: PackPiece[];
}

/** Up to 65,000 vertices of a part, indexed in 16 bits; byte offsets into the car's data after its gzip. */
export interface PackPiece {
  vertexAt: number;
  vertices: number;
  /** -1: none. */
  normalAt: number;
  faceAt: number;
  faces: number;
  /** Material index and face count, tiling the faces in order. */
  groups: [number, number][];
  /** Version 3: float32 u, v a vertex (v 0 at the image's top), 4-byte aligned in the car's data; -1 or absent: none. */
  uvAt?: number;
  uv2At?: number;
}

export interface CarPack {
  game: string;
  source: string;
  cars: PackCar[];
  /** Version 1: every car's shell. Empty for version 2. */
  data: ArrayBuffer;
  /** 1 when absent. */
  version?: number;
  /** Version 2 and 3: the file itself, each car's data (and version 3's images) read from it when needed. */
  blob?: Blob;
  /** Shared by a session's host (`carPieces.ts`): used while the page lives, never kept in this browser as the user's own. */
  shared?: boolean;
}

const MAGIC = 'H3DCARS1';
const FORMAT_VERSION = 1;
const MAGIC_V2 = 'H3DCARS2';
const FORMAT_V2 = 2;
const MAGIC_V3 = 'H3DCARS3';
const FORMAT_V3 = 3;
const KINDS = new Set<MaterialKind>(['paint', 'decal', 'glass', 'light', 'taillight', 'tyre', 'rim', 'chrome', 'trim', 'interior', 'other']);
const MIMES = new Set(['image/jpeg', 'image/png']);
/** The largest image side this viewer takes (the files' own budget is 1024). */
const MAX_IMAGE_SIDE = 8192;
/** Most vertices one piece may index (16 bits). */
export const MAX_PIECE_VERTICES = 65_535;

/** Read a version 1 file's bytes, after the gzip. Throws on anything that is not a car file. */
export function parseCarPack(raw: ArrayBuffer): CarPack {
  const bytes = new Uint8Array(raw);
  if (raw.byteLength < 12 || String.fromCharCode(...bytes.subarray(0, 8)) !== MAGIC) {
    throw new Error('not a car file');
  }
  const length = new DataView(raw).getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + length))) as Omit<CarPack, 'data'> & { version?: number };
  const start = 12 + length + (-(12 + length) & 3);
  if (header.version !== FORMAT_VERSION || typeof header.game !== 'string' || !Array.isArray(header.cars)) {
    throw new Error('not a car file this viewer can read');
  }
  const data = raw.slice(start);
  for (const car of header.cars) checkCar(car, data);
  return { game: header.game, source: header.source, cars: header.cars, data };
}

/** Everything a car's drawing relies on, checked here so that a bad file is refused whole. */
function checkCar(car: PackCar, data: ArrayBuffer): void {
  const bad = (what: string) => new Error(`car file: ${car?.key ?? 'a car'}: ${what}`);
  if (!wholeWheels(car)) throw bad('wheels');
  const fits = (at: number | undefined, count: number | undefined, size: number) =>
    Number.isInteger(at) && Number.isInteger(count) && at! >= 0 && count! >= 0 && at! % 2 === 0 && at! + count! * size <= data.byteLength;
  if (!fits(car.vertexAt, car.vertices, 6) || !fits(car.faceAt, car.faces, 6)) throw bad('data past the end of the file');
  const view = new DataView(data, car.faceAt!, car.faces! * 6);
  for (let i = 0; i < car.faces! * 3; i++) if (view.getUint16(i * 2, true) >= car.vertices!) throw bad('a face past the vertices');
}

function wholeWheels(car: PackCar): boolean {
  return Array.isArray(car.wheels) && car.wheels.length === 4 && car.wheels.every((w) => Array.isArray(w) && w.length === 4 && w.every(Number.isFinite));
}

/**
 * A version 2 or 3 header, checked as far as it can be without the cars' data: every offset inside the file (version
 * 3's images too), every piece within 16 bits, every group on a material, every material's image in the car's list.
 * The data itself is checked as each car is read (`carLods.ts`), an image as it is decoded (`carSkin.ts`).
 */
export function parseCarPackV2(head: ArrayBuffer, size: number, blob: Blob): CarPack {
  const bytes = new Uint8Array(head);
  const magic = head.byteLength < 12 ? '' : String.fromCharCode(...bytes.subarray(0, 8));
  if (magic !== MAGIC_V2 && magic !== MAGIC_V3) throw new Error('not a car file');
  const version = magic === MAGIC_V3 ? FORMAT_V3 : FORMAT_V2;
  const length = new DataView(head).getUint32(8, true);
  if (12 + length > head.byteLength) throw new Error('car file: the header runs past what was read');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + length))) as Omit<CarPack, 'data'>;
  if (header.version !== version || typeof header.game !== 'string' || !Array.isArray(header.cars)) {
    throw new Error('not a car file this viewer can read');
  }
  for (const car of header.cars) checkCarV2(car, size, version);
  return { game: header.game, source: header.source, cars: header.cars, data: new ArrayBuffer(0), version, blob };
}

/** Everything a version 2 or 3 car's drawing relies on that its description tells (`parseCarPackV2`). */
export function checkCarV2(car: PackCar, size: number, version: number): void {
  const bad = (what: string) => new Error(`car file: ${car?.key ?? 'a car'}: ${what}`);
  if (!wholeWheels(car)) throw bad('wheels');
  const whole = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
  if (!whole(car.dataAt) || !whole(car.dataBytes) || !whole(car.rawBytes) || car.dataAt + car.dataBytes > size) throw bad('data past the end of the file');
  const materials = car.materials;
  if (!Array.isArray(materials) || !materials.every((m) => m && typeof m.kind === 'string' && Array.isArray(m.colour) && m.colour.length >= 3 && m.colour.every(Number.isFinite))) {
    throw bad('materials');
  }
  // A kind this viewer does not know (a newer tool's) is drawn as any other material.
  for (const m of materials) if (!KINDS.has(m.kind)) m.kind = 'other';
  if (version >= FORMAT_V3) checkLook(car, size, bad);
  else {
    // Version 2 has no images: anything a v3 field might say is not read.
    delete car.images;
    for (const m of materials) {
      delete m.texture;
      delete m.normalTexture;
      delete m.mrTexture;
    }
  }
  if (car.wheelSize !== 'telemetry') car.wheelSize = 'estimate';
  if (!Array.isArray(car.lods) || !car.lods.length) throw bad('no levels of detail');
  for (const lod of car.lods) {
    if (!Array.isArray(lod?.parts) || !lod.parts.some((p) => p?.role === 'body')) throw bad('a level without its body');
    for (const part of lod.parts) {
      if ((part.role !== 'body' && part.role !== 'wheel') || (part.role === 'wheel' && !(whole(part.wheel) && part.wheel < 4))) throw bad('a part');
      if (!Array.isArray(part.pivot) || part.pivot.length !== 3 || !part.pivot.every(Number.isFinite) || !Array.isArray(part.pieces)) throw bad('a part');
      for (const pc of part.pieces) {
        const fits = (at: number, n: number) => whole(at) && at % 2 === 0 && at + n <= car.rawBytes!;
        if (!whole(pc.vertices) || pc.vertices > MAX_PIECE_VERTICES || !whole(pc.faces)) throw bad('a piece over 16 bits');
        if (!fits(pc.vertexAt, pc.vertices * 6) || !fits(pc.faceAt, pc.faces * 6)) throw bad('a piece past its data');
        if (pc.normalAt !== -1 && !(whole(pc.normalAt) && pc.normalAt + pc.vertices * 3 <= car.rawBytes!)) throw bad('normals past the data');
        if (!Array.isArray(pc.groups)) throw bad('groups');
        let n = 0;
        for (const g of pc.groups) {
          if (!Array.isArray(g) || !whole(g[0]) || g[0] >= materials.length || !whole(g[1])) throw bad('a group');
          n += g[1];
        }
        if (n !== pc.faces) throw bad('groups that do not cover the faces');
        for (const k of ['uvAt', 'uv2At'] as const) {
          const at = pc[k];
          if (version < FORMAT_V3 || at === undefined || at === -1) {
            pc[k] = -1;
            continue;
          }
          if (!whole(at) || at % 4 !== 0 || at + pc.vertices * 8 > car.rawBytes!) throw bad('texture coordinates past the data');
        }
      }
    }
  }
}

/** A version 3 car's images and its materials' looks: every image inside the file, every material's image in the list. */
function checkLook(car: PackCar, size: number, bad: (what: string) => Error): void {
  const whole = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
  const images = car.images ?? [];
  if (!Array.isArray(images)) throw bad('images');
  for (const im of images) {
    if (!im || !whole(im.at) || !whole(im.bytes) || im.bytes < 8 || im.at + im.bytes > size) throw bad('an image past the end of the file');
    if (!MIMES.has(im.mime)) throw bad('an image neither JPEG nor PNG');
    if (!whole(im.width) || !whole(im.height) || !im.width || !im.height || im.width > MAX_IMAGE_SIDE || im.height > MAX_IMAGE_SIDE) throw bad('an image size');
  }
  car.images = images;
  const unit = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 1;
  for (const m of car.materials!) {
    for (const k of ['texture', 'normalTexture', 'mrTexture'] as const) {
      if (m[k] !== undefined && !(whole(m[k]) && m[k] < images.length)) throw bad(`a material's ${k} not in the car's images`);
    }
    // A newer tool's alpha mode, or a number out of range: drawn as if it were not given.
    if (m.alphaMode !== undefined && m.alphaMode !== 'OPAQUE' && m.alphaMode !== 'MASK' && m.alphaMode !== 'BLEND') delete m.alphaMode;
    if (m.alphaCutoff !== undefined && !unit(m.alphaCutoff)) delete m.alphaCutoff;
    if (m.roughness !== undefined && !unit(m.roughness)) delete m.roughness;
    if (m.metallic !== undefined && !unit(m.metallic)) delete m.metallic;
    if (m.uvSet !== undefined && m.uvSet !== 0 && m.uvSet !== 1) delete m.uvSet;
  }
}

/** A car file of any version: a gzipped version 1, or a version 2 or 3 whose header alone is read now. */
export async function readCarPack(file: Blob): Promise<CarPack> {
  const start = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const magic = start.length >= 12 ? String.fromCharCode(...start.subarray(0, 8)) : '';
  if (magic === MAGIC_V2 || magic === MAGIC_V3) {
    const length = new DataView(start.buffer).getUint32(8, true);
    if (12 + length > file.size) throw new Error('car file: the header runs past the end');
    return parseCarPackV2(await file.slice(0, 12 + length).arrayBuffer(), file.size, file);
  }
  const stream = file.stream().pipeThrough(new DecompressionStream('gzip'));
  return parseCarPack(await new Response(stream).arrayBuffer());
}

/** A version 2 or 3 car's data, after its gzip. */
export async function readPackCarData(pack: CarPack, car: PackCar): Promise<ArrayBuffer> {
  if (!pack.blob || car.dataAt === undefined || car.dataBytes === undefined) throw new Error(`car file: ${car.key}: no data`);
  const slice = pack.blob.slice(car.dataAt, car.dataAt + car.dataBytes);
  const raw = await new Response(slice.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  if (raw.byteLength !== car.rawBytes) throw new Error(`car file: ${car.key}: its data is ${raw.byteLength} bytes, not ${car.rawBytes}`);
  return raw;
}

/** How a car of the file is called: the make, the model tag, the year. */
export function packCarName(car: PackCar): string {
  const year = car.year === null ? '' : ` '${String(car.year % 100).padStart(2, '0')}`;
  return `${car.make} ${car.model.replace(/_/g, ' ')}${year}`;
}

/** One car of the file, ready to draw; made once for each car in use. */
const made = new WeakMap<PackCar, CarModel>();

export function packCarModel(pack: CarPack, car: PackCar): CarModel {
  let model = made.get(car);
  if (!model && car.lods) {
    // Version 2: the wheels, lamps and roof from the header; the shape itself is drawn by the GPU from the car's
    // levels of detail (`carDraws.ts`), read when the car is first drawn.
    const ground = carGround(car);
    model = finishModel(
      packCarName(car),
      new Float32Array(0),
      new Uint16Array(0),
      car.wheels.map((w) => ({ fx: w[2], side: w[0], radius: w[3] })),
      car.lights.map((p): [number, number, number] => [p[2], p[0], p[1] - ground]),
    );
    model.roof = car.height;
    model.pack = { pack, car };
    made.set(car, model);
  } else if (!model) {
    const raw = new Int16Array(pack.data.slice(car.vertexAt!, car.vertexAt! + car.vertices! * 6));
    const positions = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) positions[i] = raw[i] / 1000;
    const faces = new Uint16Array(pack.data.slice(car.faceAt!, car.faceAt! + car.faces! * 6));
    model = shellModel({ positions, faces, wheels: car.wheels, lights: car.lights }, packCarName(car));
    made.set(car, model);
  }
  return model;
}

/** Where the road is in a car's file axes: under the wheels. */
export function carGround(car: Pick<PackCar, 'wheels'>): number {
  return car.wheels.reduce((sum, w) => sum + (w[1] - w[3]), 0) / car.wheels.length;
}

const DB_NAME = 'heat3d-cars';
const STORE = 'packs';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'game' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('car store'));
  });
}

/** Keep a file for next time, in place of the same game's earlier one. */
export async function saveCarPack(pack: CarPack): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(pack);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('car store'));
      // A full disk aborts the transaction without an error event.
      tx.onabort = () => reject(tx.error ?? new Error('car store'));
    });
  } finally {
    db.close();
  }
}

/** The files kept in this browser; none where storage is blocked. */
export async function storedCarPacks(): Promise<CarPack[]> {
  try {
    const db = await openDb();
    const packs = await new Promise<CarPack[]>((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll() as IDBRequest<CarPack[]>;
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('car store'));
    });
    db.close();
    return packs;
  } catch {
    return [];
  }
}
