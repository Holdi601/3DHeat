/**
 * The shapes of countries and provinces on the World map: reading the packs
 * shipped with the app (tools/build-globe-shapes.mjs, Natural Earth, public
 * domain), saying which one a place lies in, matching a table's names and
 * codes to them, and their areas.
 *
 * Natural Earth draws who controls the ground in fact. Some borders are
 * disputed; the panel and the docs name the source and say so.
 */

import { ringArea } from './cells';

export interface Region {
  id: string;
  name: string;
  /** Two and three letter ISO 3166-1 codes and the number, where it has them. */
  a2?: string;
  a3?: string;
  n3?: string;
  /** ISO 3166-2, for a province. */
  code?: string;
  long?: string;
  own?: string;
  /** Continent. */
  part?: string;
  /** The country a province belongs to. */
  of?: string;
  /** Longitude and latitude for the name. */
  at: [number, number];
  /** Values that came with the shape (a user's GeoJSON). */
  values?: Record<string, number>;
}

export interface RegionSet {
  regions: Region[];
  /** Per region, per polygon, its rings: [lon, lat, lon, lat, ...] in degrees, first ring outside, the rest holes. */
  shapes: Float64Array[][][];
  source: string;
}

/** Undoes `deflateRawSync`. */
export async function inflateRaw(bytes: ArrayBuffer): Promise<Uint8Array> {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** Reads a pack's header (JSON), and where its rings begin. */
export function packHeader<T>(b: Uint8Array): { head: T; at: number } {
  const len = new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
  return { head: JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + len))) as T, at: 4 + len };
}

export function decodeRegions(b: Uint8Array): RegionSet {
  const { head, at } = packHeader<{ q: number; source: string; regions: Region[] }>(b);
  let p = at;
  const varint = () => {
    let v = 0;
    let m = 1;
    for (;;) {
      const x = b[p++];
      v += (x & 127) * m;
      if (x < 128) return v;
      m *= 128;
    }
  };
  const zigzag = () => {
    const v = varint();
    return v % 2 ? -(v + 1) / 2 : v / 2;
  };
  const inv = Math.round(1 / head.q);
  const shapes = head.regions.map(() => {
    const polys: Float64Array[][] = [];
    for (let i = varint(); i > 0; i--) {
      const rings: Float64Array[] = [];
      for (let j = varint(); j > 0; j--) {
        const n = varint();
        const r = new Float64Array(n * 2);
        let x = 0;
        let y = 0;
        for (let k = 0; k < n; k++) {
          x += zigzag();
          y += zigzag();
          r[k * 2] = x / inv;
          r[k * 2 + 1] = y / inv;
        }
        rings.push(r);
      }
      polys.push(rings);
    }
    return polys;
  });
  return { regions: head.regions, shapes, source: head.source };
}

/** A region's area on the ellipsoid, square metres: its polygons less their holes. */
export function regionArea(polys: Float64Array[][]): number {
  let a = 0;
  for (const rings of polys) rings.forEach((r, i) => (a += (i === 0 ? 1 : -1) * Math.abs(ringArea(r))));
  return a;
}

/** Bands of the index, degrees. */
const STEP = 0.25;
const COLS = 360 / STEP;
const ROWS = 180 / STEP;
const NONE = -1;
const MIXED = -2;

const M_PER_DEG = 111_195;

/**
 * Which region a place lies in, for millions of places: a grid of quarter
 * degrees knows the answer wherever no border passes (nearly everywhere);
 * where one does, the place is tested against the borders of the regions
 * there (even-odd, only the edges of its own quarter-degree band).
 */
export class RegionIndex {
  private readonly cell = new Int16Array(COLS * ROWS).fill(NONE);
  /** For a cell a border passes: the regions whose borders do. */
  private readonly who = new Map<number, number[]>();
  /** Per region and band: its edges there, four numbers each. */
  private readonly edges = new Map<number, number[]>();

  constructor(readonly set: RegionSet) {
    const n = set.regions.length;
    // Where each band's middle parallel crosses a region's border.
    const cross: Array<Array<[number, number]>> = Array.from({ length: ROWS }, () => []);
    for (let r = 0; r < n; r++) {
      for (const poly of set.shapes[r]) {
        for (const ring of poly) {
          for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) this.addEdge(r, ring[j], ring[j + 1], ring[i], ring[i + 1], cross);
        }
      }
    }
    // The cells no border passes: inside whichever region's crossings enclose their middle.
    for (let row = 0; row < ROWS; row++) {
      const by = new Map<number, number[]>();
      for (const [r, x] of cross[row]) {
        const l = by.get(r);
        if (l) l.push(x);
        else by.set(r, [x]);
      }
      for (const [r, xs] of by) {
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const c0 = Math.max(0, Math.ceil((xs[k] + 180) / STEP - 0.5));
          const c1 = Math.min(COLS - 1, Math.floor((xs[k + 1] + 180) / STEP - 0.5));
          for (let c = c0; c <= c1; c++) {
            const at = row * COLS + c;
            if (this.cell[at] === NONE) this.cell[at] = r;
          }
        }
      }
    }
  }

  private mark(r: number, row: number, c0: number, c1: number): void {
    for (let c = Math.max(0, c0); c <= Math.min(COLS - 1, c1); c++) {
      const at = row * COLS + c;
      if (this.cell[at] !== MIXED) {
        this.cell[at] = MIXED;
        this.who.set(at, [r]);
      } else {
        const w = this.who.get(at)!;
        if (!w.includes(r)) w.push(r);
      }
    }
  }

  private addEdge(r: number, x0: number, y0: number, x1: number, y1: number, cross: Array<Array<[number, number]>>): void {
    const lo = Math.min(y0, y1);
    const hi = Math.max(y0, y1);
    const band = (y: number) => Math.max(0, Math.min(ROWS - 1, Math.floor((y + 90) / STEP)));
    const r1 = band(hi);
    for (let row = band(lo); row <= r1; row++) {
      const s = row * STEP - 90;
      const key = r * ROWS + row;
      const l = this.edges.get(key);
      if (l) l.push(x0, y0, x1, y1);
      else this.edges.set(key, [x0, y0, x1, y1]);
      // The part of the edge in this band, and the cells it passes.
      const at = (y: number) => x0 + ((x1 - x0) * (y - y0)) / (y1 - y0);
      const xa = y1 === y0 ? x0 : at(Math.max(lo, s));
      const xb = y1 === y0 ? x1 : at(Math.min(hi, s + STEP));
      this.mark(r, row, Math.floor((Math.min(xa, xb) + 180) / STEP - 1e-9), Math.floor((Math.max(xa, xb) + 180) / STEP + 1e-9));
      const mid = s + STEP / 2;
      if (y0 > mid !== y1 > mid) cross[row].push([r, at(mid)]);
    }
  }

  private inside(r: number, row: number, lat: number, lon: number): boolean {
    const e = this.edges.get(r * ROWS + row);
    if (!e) return false;
    let c = false;
    for (let i = 0; i < e.length; i += 4) {
      const y0 = e[i + 1];
      const y1 = e[i + 3];
      if (y0 > lat !== y1 > lat && lon < e[i] + ((e[i + 2] - e[i]) * (lat - y0)) / (y1 - y0)) c = !c;
    }
    return c;
  }

  /**
   * The region of a place, -1 for none. A place outside every shape but
   * within `reach` metres of one counts to the nearest: a drawn coast is a
   * little off the real one, and a harbour should not fall into the sea.
   */
  at(lat: number, lon: number, reach = 0): number {
    const row = Math.max(0, Math.min(ROWS - 1, Math.floor((lat + 90) / STEP)));
    const col = Math.max(0, Math.min(COLS - 1, Math.floor((lon + 180) / STEP)));
    const c = this.cell[row * COLS + col];
    if (c >= 0) return c;
    if (c === MIXED) {
      for (const r of this.who.get(row * COLS + col)!) if (this.inside(r, row, lat, lon)) return r;
    }
    return reach > 0 ? this.near(lat, lon, row, col, reach) : NONE;
  }

  private near(lat: number, lon: number, row: number, col: number, reach: number): number {
    const kx = M_PER_DEG * Math.max(0.02, Math.cos((lat * Math.PI) / 180));
    const dr = Math.ceil(reach / M_PER_DEG / STEP);
    const dc = Math.ceil(reach / kx / STEP);
    const j0 = Math.max(0, row - dr);
    const j1 = Math.min(ROWS - 1, row + dr);
    const cand = new Set<number>();
    for (let j = j0; j <= j1; j++) {
      for (let i = col - dc; i <= col + dc; i++) {
        const at = j * COLS + ((i + COLS) % COLS);
        if (this.cell[at] === MIXED) for (const r of this.who.get(at)!) cand.add(r);
      }
    }
    let best = NONE;
    let d2 = reach * reach;
    for (const r of cand) {
      for (let j = j0; j <= j1; j++) {
        const e = this.edges.get(r * ROWS + j);
        if (!e) continue;
        for (let i = 0; i < e.length; i += 4) {
          const turn = e[i] - lon > 180 ? -360 : e[i] - lon < -180 ? 360 : 0;
          const ax = (e[i] + turn - lon) * kx;
          const ay = (e[i + 1] - lat) * M_PER_DEG;
          const bx = (e[i + 2] + turn - lon) * kx - ax;
          const by = (e[i + 3] - lat) * M_PER_DEG - ay;
          const l2 = bx * bx + by * by;
          const t = l2 > 0 ? Math.max(0, Math.min(1, -(ax * bx + ay * by) / l2)) : 0;
          const x = ax + bx * t;
          const y = ay + by * t;
          const d = x * x + y * y;
          if (d < d2) {
            d2 = d;
            best = r;
          }
        }
      }
    }
    return best;
  }
}

/** How far off a drawn coast a place still counts to it, metres (the shapes are generalised by up to about this). */
export const COAST_REACH = 2000;

/** Whether a place lies in a ring (degrees; the ring may cross the date line). */
export function inRing(ring: ArrayLike<number>, lat: number, lon: number): boolean {
  return ringTest(ring)(lat, lon);
}

/** The same test for many places. */
export function ringTest(ring: ArrayLike<number>): (lat: number, lon: number) => boolean {
  const n = ring.length;
  // The ring's longitudes run on without a jump: each point within half a turn of the one before.
  const xs = new Float64Array(n / 2);
  xs[0] = ring[0];
  for (let i = 1; i < xs.length; i++) xs[i] = xs[i - 1] + ((((ring[i * 2] - xs[i - 1] + 180) % 360) + 360) % 360) - 180;
  return (lat, lon) => {
    let c = false;
    for (let x = lon - 360; x <= lon + 360; x += 360) {
      for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
        const y = ring[i * 2 + 1];
        const v = ring[j * 2 + 1];
        if (y > lat !== v > lat && x < xs[i] + ((xs[j] - xs[i]) * (lat - y)) / (v - y)) c = !c;
      }
    }
    return c;
  };
}

/** A name with no accents, case, or punctuation, for matching. */
export const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\bst\b\.?/g, 'saint')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the | the$/g, '')
    .trim();

/** Names public tables use that neither Natural Earth nor `Intl` spells the same way. */
const ALSO: Record<string, string[]> = {
  USA: ['united states', 'united states of america', 'us', 'u s', 'u s a', 'america'],
  GBR: ['uk', 'united kingdom', 'great britain', 'britain', 'united kingdom of great britain and northern ireland'],
  RUS: ['russia', 'russian federation'],
  KOR: ['south korea', 'korea rep', 'korea republic of', 'republic of korea', 'korea south'],
  PRK: ['north korea', 'korea dem people s rep', 'democratic people s republic of korea', 'korea north'],
  CZE: ['czech republic', 'czechia'],
  CIV: ['ivory coast', 'cote d ivoire'],
  COD: ['dr congo', 'congo dem rep', 'democratic republic of the congo', 'congo kinshasa', 'democratic republic of congo'],
  COG: ['congo', 'congo rep', 'republic of the congo', 'congo brazzaville'],
  SWZ: ['swaziland', 'eswatini'],
  MKD: ['macedonia', 'north macedonia'],
  MMR: ['burma', 'myanmar'],
  CPV: ['cape verde', 'cabo verde'],
  TLS: ['east timor', 'timor leste'],
  VNM: ['vietnam', 'viet nam'],
  IRN: ['iran islamic rep', 'iran islamic republic of'],
  EGY: ['egypt arab rep'],
  VEN: ['venezuela rb', 'venezuela bolivarian republic of'],
  BOL: ['bolivia plurinational state of'],
  TZA: ['tanzania united republic of', 'tanzania'],
  SYR: ['syrian arab republic', 'syria'],
  LAO: ['lao pdr', 'laos', 'lao people s democratic republic'],
  MDA: ['moldova republic of', 'republic of moldova'],
  TUR: ['turkey', 'turkiye'],
  YEM: ['yemen rep'],
  SVK: ['slovak republic'],
  KGZ: ['kyrgyz republic'],
  HKG: ['hong kong', 'hong kong sar china', 'china hong kong sar'],
  MAC: ['macao', 'macau', 'macao sar china', 'china macao sar'],
  TWN: ['taiwan', 'taiwan china', 'taiwan province of china'],
  PSX: ['palestine', 'west bank and gaza', 'state of palestine', 'occupied palestinian territory'],
  FSM: ['micronesia fed sts', 'micronesia', 'micronesia country'],
  VAT: ['vatican', 'holy see'],
  BRN: ['brunei darussalam'],
  KOS: ['kosovo'],
};

/** Finds regions by code or name in any of the ways tables write them. `names` adds other spellings (another language's). */
export class RegionNames {
  private readonly map = new Map<string, number>();
  constructor(set: Pick<RegionSet, 'regions'>, names?: (r: Region) => string[]) {
    const put = (k: string | undefined, i: number) => {
      if (k && !this.map.has(k)) this.map.set(k, i);
    };
    set.regions.forEach((r, i) => {
      for (const c of [r.a3, r.a2, r.n3, r.code, r.id]) if (c) put(`#${c.toUpperCase()}`, i);
    });
    set.regions.forEach((r, i) => {
      for (const n of [r.name, r.long, r.own, ...(ALSO[r.id] ?? []), ...(names?.(r) ?? [])]) if (n) put(plain(n), i);
    });
  }
  find(text: string): number {
    const s = text.trim();
    if (!s) return NONE;
    const byName = this.map.get(plain(s));
    const byCode = this.map.get(`#${/^\d{1,2}$/.test(s) ? s.padStart(3, '0') : s.toUpperCase()}`);
    // Two or three letters are a code before they are a name.
    return (s.length <= 3 ? (byCode ?? byName) : (byName ?? byCode)) ?? NONE;
  }
}
