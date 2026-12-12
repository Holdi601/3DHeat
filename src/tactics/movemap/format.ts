/**
 * Movement maps (`<map>.movemap.bin`): how fast players get anywhere on a
 * map, baked on the user's machine by a game's map tool (the CS2 tool's
 * `movemap` verb; docs/movement-maps.md). Two layers:
 *
 * - the walkable graph: a grid of columns over the level's (x, z), each with
 *   the floors a player can stand on (height, crouch-only flag) and per floor
 *   a link byte to each of the eight neighbours (the target's place in its
 *   column in the low nibble, how one gets there in the high one), plus links
 *   farther than a neighbour (an edge jumped onto, a move players were seen to
 *   make);
 * - what players did (optional): per observation square and height band,
 *   per origin (a side's spawn) and class of gun, the fastest and median
 *   first arrival in hundredths of a second and n player-rounds; per pair of
 *   call-out places the fastest and median transit.
 *
 * Layout: "H3DMOVE\0", u32 version, u32 JSON header length, the header, u32
 * length, then one zlib stream of the arrays, little-endian, in the order read
 * below. The CS2 tool writes it (heat3d_cs2/movemap.py); the parity fixture in
 * `fixtures/` holds both sides to the same bytes and numbers.
 */

export const MOVEMAP_VERSION = 1;
const MAGIC = "H3DMOVE\0";

/** Link kinds, as the file numbers them. */
export const WALK = 1;
export const CROUCH = 2;
export const JUMP = 3;
export const CJUMP = 4;
export const DROP = 5;
export const HURT = 6;
export const CLIMB = 7;
/** From the floor at a ladder's foot to the floor at its top, or back. */
export const LADDER = 8;
/** A spot with room only for a crouching player. */
export const F_CROUCH = 1;
/** The eight neighbours (x, z), counter-clockwise from +x: the order of a spot's link bytes. */
export const DIRS: readonly [number, number][] = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];
/** "No time" in the observed arrays. */
export const NONE16 = 0xffff;

export interface MoveMapHeader {
  format: string;
  version: number;
  game: string;
  level: string;
  units?: string;
  metresPerUnit?: number;
  x0: number;
  z0: number;
  cell: number;
  nx: number;
  nz: number;
  nodes: number;
  extra?: number;
  rules: Record<string, number>;
  minMedian: number;
  minFastest: number;
  source?: {
    geometry?: string;
    tool?: string;
    toolVersion?: string;
    built?: string;
  };
  /** Each side's spawn points, in the level's frame. */
  spawns?: Record<string, number[][]>;
  observed?: {
    source: string;
    matches: number;
    rounds: number;
    samples: number;
    cell: number;
    band: number;
    ncx: number;
    spots: number;
    origins: string[];
    classes: string[];
    places: string[];
    transits: number;
  };
}

export interface Transit {
  a: number;
  b: number;
  cls: number;
  /** Seconds. */
  fastest: number;
  median: number;
  n: number;
}

export interface Observed {
  source: string;
  matches: number;
  rounds: number;
  samples: number;
  cell: number;
  band: number;
  ncx: number;
  origins: string[];
  classes: string[];
  places: string[];
  keys: Uint32Array;
  bands: Int16Array;
  place: Uint8Array;
  /** [origin][class][spot], hundredths of a second, NONE16 where none. */
  fastest: Uint16Array;
  median: Uint16Array;
  count: Uint16Array;
  transits: Transit[];
}

export interface MoveMap {
  head: MoveMapHeader;
  x0: number;
  z0: number;
  cell: number;
  nx: number;
  nz: number;
  colStart: Uint32Array;
  y: Float32Array;
  flags: Uint8Array;
  /** Eight bytes a spot. */
  links: Uint8Array;
  exFrom: Uint32Array;
  exTo: Uint32Array;
  exKind: Uint8Array;
  /** Each spot's column (derived). */
  colOf: Uint32Array;
  obs: Observed | null;
}

export function isMoveMapFile(name: string): boolean {
  return /\.movemap\.bin$/i.test(name);
}

async function inflate(bytes: Uint8Array): Promise<ArrayBuffer> {
  const stream = new Blob([bytes.slice()])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  return new Response(stream).arrayBuffer();
}

/** Reads a movement map; throws on anything that is not one, or one newer than this viewer reads. */
export async function parseMoveMap(buf: ArrayBuffer): Promise<MoveMap> {
  const bytes = new Uint8Array(buf);
  const dv = new DataView(buf);
  if (
    bytes.length < 20 ||
    new TextDecoder().decode(bytes.subarray(0, 8)) !== MAGIC
  )
    throw new Error("not a movement map");
  const version = dv.getUint32(8, true);
  if (version > MOVEMAP_VERSION)
    throw new Error(
      `movement map version ${version}, this viewer reads up to ${MOVEMAP_VERSION}`,
    );
  const hl = dv.getUint32(12, true);
  const head = JSON.parse(
    new TextDecoder().decode(bytes.subarray(16, 16 + hl)),
  ) as MoveMapHeader;
  const pl = dv.getUint32(16 + hl, true);
  const body = await inflate(bytes.subarray(20 + hl, 20 + hl + pl));
  let o = 0;
  // Copies: the sections do not start on their element size.
  const take = <T>(
    make: (b: ArrayBuffer) => T,
    size: number,
    count: number,
  ): T => {
    const part = body.slice(o, o + size * count);
    if (part.byteLength !== size * count)
      throw new Error("movement map cut short");
    o += size * count;
    return make(part);
  };
  const { nx, nz, nodes: n } = head;
  const colStart = take((b) => new Uint32Array(b), 4, nx * nz + 1);
  const y = take((b) => new Float32Array(b), 4, n);
  const flags = take((b) => new Uint8Array(b), 1, n);
  const links = take((b) => new Uint8Array(b), 1, n * 8);
  const k = head.extra ?? 0;
  const exFrom = take((b) => new Uint32Array(b), 4, k);
  const exTo = take((b) => new Uint32Array(b), 4, k);
  const exKind = take((b) => new Uint8Array(b), 1, k);
  let obs: Observed | null = null;
  const h = head.observed;
  if (h) {
    const m = h.spots;
    const size = h.origins.length * h.classes.length * m;
    const keys = take((b) => new Uint32Array(b), 4, m);
    const bands = take((b) => new Int16Array(b), 2, m);
    const place = take((b) => new Uint8Array(b), 1, m);
    const fastest = take((b) => new Uint16Array(b), 2, size);
    const median = take((b) => new Uint16Array(b), 2, size);
    const count = take((b) => new Uint16Array(b), 2, size);
    const raw = take((b) => new DataView(b), 10, h.transits);
    const transits: Transit[] = [];
    for (let i = 0; i < h.transits; i++) {
      const p = i * 10;
      transits.push({
        a: raw.getUint8(p),
        b: raw.getUint8(p + 1),
        cls: raw.getUint8(p + 2),
        fastest: raw.getUint16(p + 4, true) / 100,
        median: raw.getUint16(p + 6, true) / 100,
        n: raw.getUint16(p + 8, true),
      });
    }
    obs = { ...h, keys, bands, place, fastest, median, count, transits };
  }
  const colOf = new Uint32Array(n);
  for (let c = 0; c < nx * nz; c++)
    for (let s = colStart[c]; s < colStart[c + 1]; s++) colOf[s] = c;
  return {
    head,
    x0: head.x0,
    z0: head.z0,
    cell: head.cell,
    nx,
    nz,
    colStart,
    y,
    flags,
    links,
    exFrom,
    exTo,
    exKind,
    colOf,
    obs,
  };
}
