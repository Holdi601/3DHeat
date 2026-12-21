/**
 * A day of traffic as a small file, so that many days open together:
 * the kilometres of path and the time spent in every cell of the equal-area
 * grid, in five bands of height and each country's part apart, with the
 * day's counts by hour, type and airline. Made once from the paths
 * (`tracks.ts`) and kept; days added up are as exact as each was: a tenth of
 * a kilometre a cell. What a summary cannot answer (one callsign, one hour in one place)
 * needs the day itself.
 */

import { cellArea, cellOf } from './cells';
import { cellPlaces, E7, type Places } from './places';
import { inflateRaw, type RegionIndex } from './regions';
import { TILE } from './grid';
import { EVERY_TRACK, type TrackCount, type TrackSet } from './tracks';

/** Cells of about 6 kilometres: a day of all the world's flights is about 5 MB. */
export const DAY_ORDER = 10;
/** Bands of height, metres: near the ground, climbing, middle, high, cruising. Unknown heights are in the first. */
export const BANDS: Array<[number, number]> = [[-1000, 1000], [1000, 3000], [3000, 6000], [6000, 9000], [9000, 1e6]];

export interface DayHead {
  name: string;
  /** Seconds since 1970. */
  from: number;
  to: number;
  crafts: number;
  legs: number;
  read: number;
  /** Seconds without a position that were still joined. */
  gap: number;
  order: number;
  byHour: number[];
  types: TrackCount[];
  airlines: TrackCount[];
  /** Country ids the cells' numbers stand for. */
  ids: string[];
  credit?: { text: string; href: string };
}

const MAGIC = [0x48, 0x33, 0x44, 0x44, 1];
export const isDay = (name: string) => /\.h3dday$/i.test(name);

class Bytes {
  a = new Uint8Array(1 << 20);
  n = 0;
  put(v: number): void {
    if (this.n + 9 > this.a.length) {
      const b = new Uint8Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    while (v >= 128) {
      this.a[this.n++] = (v % 128) | 128;
      v = Math.floor(v / 128);
    }
    this.a[this.n++] = v;
  }
}

const deflate = async (b: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([b as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

/** The summary of paths, as a file. */
export async function writeDay(set: TrackSet, name: string, gap: number, index: RegionIndex | null, credit?: DayHead['credit']): Promise<Uint8Array> {
  const info = set.info(gap);
  const head: DayHead = { name, from: info.from, to: info.to, crafts: info.crafts, legs: info.legs, read: info.read, gap, order: DAY_ORDER, byHour: info.byHour.map((x) => Math.round(x * 10) / 10), types: info.types, airlines: info.airlines, ids: index?.set.regions.map((r) => r.id) ?? [], credit };
  const body = new Bytes();
  BANDS.forEach((_, band) => {
    const p = set.cells(DAY_ORDER, EVERY_TRACK, gap, name, { km: 'km', hours: 'h' }, index, band);
    body.put(p.count);
    let last = 0;
    for (let i = 0; i < p.count; i++) {
      const cell = cellOf(DAY_ORDER, p.lat[i] / E7, p.lon[i] / E7);
      body.put(cell - last);
      last = cell;
      body.put(p.country!.of[i] + 1);
      body.put(Math.round(p.columns[0].data[i] * 10));
      body.put(Math.round(p.columns[1].data[i] * 360));
    }
  });
  const h = new TextEncoder().encode(JSON.stringify(head));
  const raw = new Uint8Array(4 + h.length + body.n);
  new DataView(raw.buffer).setUint32(0, h.length, true);
  raw.set(h, 4);
  raw.set(body.a.subarray(0, body.n), 4 + h.length);
  const packed = await deflate(raw);
  const out = new Uint8Array(MAGIC.length + packed.length);
  out.set(MAGIC);
  out.set(packed, MAGIC.length);
  return out;
}

/** Tenths of a kilometre and tens of seconds in every cell and band, as whole numbers: nothing is rounded however many days come together. */
class Cells {
  private slots = new Int32Array(1 << 20).fill(-1);
  /** Cell times 1024 plus country plus 1. */
  keys = new Float64Array(1 << 19);
  km = BANDS.map(() => new Uint32Array(1 << 19));
  time = BANDS.map(() => new Uint32Array(1 << 19));
  n = 0;

  private find(key: number): number {
    const mask = this.slots.length - 1;
    let h = (Math.imul(key % 4294967296, 0x9e3779b1) ^ Math.imul(Math.floor(key / 4294967296) + 1, 0x85ebca6b)) >>> 0;
    h = (h ^ (h >>> 15)) & mask;
    while (this.slots[h] >= 0 && this.keys[this.slots[h]] !== key) h = (h + 1) & mask;
    return h;
  }

  add(band: number, key: number, km: number, time: number): void {
    let h = this.find(key);
    let i = this.slots[h];
    if (i < 0) {
      if (this.n === this.keys.length) {
        this.grow();
        h = this.find(key);
      }
      i = this.slots[h] = this.n++;
      this.keys[i] = key;
    }
    this.km[band][i] += km;
    this.time[band][i] += time;
  }

  private grow(): void {
    const n = this.keys.length * 2;
    const more = <T extends Float64Array | Uint32Array>(a: T): T => {
      const b = new (a.constructor as new (n: number) => T)(n);
      b.set(a as never);
      return b;
    };
    this.keys = more(this.keys);
    this.km = this.km.map(more);
    this.time = this.time.map(more);
    this.slots = new Int32Array(n * 2).fill(-1);
    for (let i = 0; i < this.n; i++) this.slots[this.find(this.keys[i])] = i;
  }
}

/** Days added up. */
export class Days {
  readonly heads: DayHead[] = [];
  private readonly cells = new Cells();
  private ids: string[] = [];

  /** Adds a day; false when the bytes are no summary, or one of another make. A day already there is not added twice. */
  async add(bytes: ArrayBuffer): Promise<'added' | 'twice' | 'unreadable'> {
    const b = new Uint8Array(bytes);
    if (MAGIC.some((x, i) => b[i] !== x)) return 'unreadable';
    const raw = await inflateRaw(bytes.slice(MAGIC.length)).catch(() => null);
    if (!raw) return 'unreadable';
    const n = new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0, true);
    let head: DayHead;
    try {
      head = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + n))) as DayHead;
    } catch {
      return 'unreadable';
    }
    if (head.order !== DAY_ORDER) return 'unreadable';
    if (this.heads.some((h) => h.from === head.from && h.to === head.to && h.read === head.read)) return 'twice';
    if (!this.ids.length) this.ids = [...head.ids];
    // Countries by name, should a later version know more of them.
    const at = head.ids.map((id) => {
      let i = this.ids.indexOf(id);
      if (i < 0) i = this.ids.push(id) - 1;
      return i;
    });
    let p = 4 + n;
    const get = () => {
      let v = 0;
      let m = 1;
      for (;;) {
        const x = raw[p++] ?? 0;
        v += (x & 127) * m;
        if (x < 128) return v;
        m *= 128;
      }
    };
    const body = p;
    // Once to see that all of it is there (a file cut off adds nothing), once to add it.
    for (const add of [false, true]) {
      p = body;
      for (let band = 0; band < BANDS.length; band++) {
        let cell = 0;
        for (let k = get(); k > 0; k--) {
          cell += get();
          const c = get();
          const km = get();
          const time = get();
          if (p > raw.length || c > at.length) return 'unreadable';
          if (add) this.cells.add(band, cell * 1024 + (c && at[c - 1] + 1), km, time);
        }
      }
      if (p !== raw.length) return 'unreadable';
    }
    this.heads.push(head);
    return 'added';
  }

  /** The cells of the bands from one to another (not including the last), as rows. */
  places(from: number, to: number, name: string, column: { km: string; hours: string }): Places {
    const { keys, km, time, n } = this.cells;
    const sum = new Float64Array(n);
    const spent = new Float64Array(n);
    let k = 0;
    const at = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      for (let b = from; b < to; b++) {
        sum[i] += km[b][i];
        spent[i] += time[b][i];
      }
      if (sum[i] || spent[i]) at[k++] = i;
    }
    const e = { cell: new Float64Array(k), country: new Int16Array(k), sum: new Float64Array(k) };
    const hours = new Float64Array(k);
    for (let j = 0; j < k; j++) {
      const i = at[j];
      e.cell[j] = Math.floor(keys[i] / 1024);
      e.country[j] = (keys[i] % 1024) - 1;
      e.sum[j] = sum[i] / 10;
      hours[j] = spent[i] / 360;
    }
    const p = cellPlaces(DAY_ORDER, e, name, column.km, this.ids);
    p.columns.push({ name: column.hours, data: hours });
    p.credit = this.heads.find((h) => h.credit)?.credit;
    return p;
  }

  /** Kilometres in each band. */
  byBand(): number[] {
    return this.cells.km.map((a) => a.subarray(0, this.cells.n).reduce((x, y) => x + y, 0) / 10);
  }

  summary(): { from: number; to: number; crafts: number; legs: number; read: number; byHour: number[]; types: TrackCount[]; airlines: TrackCount[] } {
    const add = (pick: (h: DayHead) => TrackCount[]) => {
      const m = new Map<string, number>();
      for (const h of this.heads) for (const x of pick(h)) m.set(x.key, (m.get(x.key) ?? 0) + x.legs);
      return [...m].map(([key, legs]) => ({ key, legs })).sort((a, b) => b.legs - a.legs || (a.key < b.key ? -1 : 1));
    };
    const sum = (pick: (h: DayHead) => number) => this.heads.reduce((a, h) => a + pick(h), 0);
    return {
      from: Math.min(...this.heads.map((h) => h.from)),
      to: Math.max(...this.heads.map((h) => h.to)),
      crafts: sum((h) => h.crafts),
      legs: sum((h) => h.legs),
      read: sum((h) => h.read),
      byHour: Array.from({ length: 24 }, (_, i) => sum((h) => h.byHour[i] ?? 0)),
      types: add((h) => h.types),
      airlines: add((h) => h.airlines),
    };
  }
}

/** Cells as a picture (`gridGl.ts`): each cell's density over its own ground. */
export class CellPicture {
  private readonly at = new Map<number, number>();
  top = 0;
  /** Finer tiles would show nothing but the cells' edges. */
  readonly maxZoom: number;

  constructor(
    readonly order: number,
    lat: Int32Array,
    lon: Int32Array,
    values: Float64Array,
  ) {
    const per = 1e6 / cellArea(order);
    // A cell on a border is several rows: one place all the same.
    for (let i = 0; i < values.length; i++) {
      const c = cellOf(order, lat[i] / E7, lon[i] / E7);
      const v = (this.at.get(c) ?? 0) + values[i] * per;
      this.at.set(c, v);
      if (v > this.top) this.top = v;
    }
    this.maxZoom = Math.max(0, Math.ceil(Math.log2(40_075_017 / TILE / (Math.sqrt(cellArea(order)) / 4))));
  }

  tile(z: number, x: number, y: number): Float32Array | null {
    const n = 2 ** z;
    const out = new Float32Array(TILE * TILE);
    let any = false;
    const wide = 40_075_017 / n / TILE;
    // From far away a texel covers several cells: look at as many points as it has cells across.
    const k = Math.max(1, Math.min(4, Math.round(wide / Math.sqrt(cellArea(this.order)))));
    for (let j = 0; j < TILE; j++) {
      for (let b = 0; b < k; b++) {
        const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (j + (b + 0.5) / k) / TILE)) / n))) * 180) / Math.PI;
        for (let i = 0; i < TILE; i++) {
          for (let a = 0; a < k; a++) {
            const v = this.at.get(cellOf(this.order, lat, ((x + (i + (a + 0.5) / k) / TILE) / n) * 360 - 180));
            if (v) {
              out[j * TILE + i] += v / (k * k) / this.top;
              any = true;
            }
          }
        }
      }
    }
    return any ? out : null;
  }
}
