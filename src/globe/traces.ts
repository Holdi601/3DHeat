/**
 * Aircraft traces as readsb and tar1090 write them (`trace_full_<hex>.json`,
 * gzip or not; the published days of adsb.lol, or a receiver of one's own)
 * into legs of points, thinned to a stated distance.
 *
 * Format: https://github.com/wiedehopf/readsb/blob/dev/README-json.md ("trace
 * JSONs"). Heights are feet there and metres here. The owner's name, which
 * some files carry, is not read.
 */

/** A point on the ground, and one whose height nobody knows. */
export const GROUND = -32767;
export const NO_HEIGHT = -32768;
const FT = 0.3048;
/** Seconds without a position that make a gap: both its ends are always kept, and it is drawn only up to the length chosen. */
export const GAP = 60;
/** Faster than this (metres a second) two positions cannot be of one flight: an error in one of them. */
const TOO_FAST = 1300;
/** A pause this long always ends a leg, seconds. */
const LEG_PAUSE = 4 * 3600;

export type Source = 'adsb' | 'mlat' | 'tisb' | 'other';
export const SOURCES: Source[] = ['adsb', 'mlat', 'tisb', 'other'];

export interface Craft {
  /** Transponder address, or any track id. */
  id: string;
  registration?: string;
  type?: string;
  desc?: string;
  /** Whose rows they were, as `TrackRows.who` says. */
  who?: number;
}

/** Legs of points, ready to hand over: columns, a leg being a run of points. */
export interface LegBatch {
  /** Degrees in ten-millionths. */
  lat: Int32Array;
  lon: Int32Array;
  /** Metres, or GROUND or NO_HEIGHT. */
  alt: Int16Array;
  /** Tenths of a second since `base`. */
  time: Uint32Array;
  /** Seconds without a position right before this point when more than `GAP`, else 0. */
  gap: Uint16Array;
  /** First point of each leg, and one past the last. */
  starts: Uint32Array;
  /** Per leg: index into `crafts`, its callsign or label, and how its positions came. */
  craft: Uint32Array;
  labels: string[];
  source: Uint8Array;
  crafts: Craft[];
  /** Seconds since 1970. */
  base: number;
  /** Positions read, and left out as unusable. */
  read: number;
  bad: number;
}

/** One position as the file has it, in metres and metres a second. */
export interface TraceRow {
  /** Seconds since 1970. */
  time: number;
  lat: number;
  lon: number;
  /** Height over the ellipsoid where known, else by pressure; GROUND or NO_HEIGHT. */
  alt: number;
  /** Metres a second over the ground, and degrees from north; NaN unknown. */
  speed: number;
  track: number;
  /** The position was already old: the next one comes after a gap. */
  stale: boolean;
  /** A new flight begins here. */
  leg: boolean;
  callsign: string;
  source: Source;
}

type RawPoint = [number, number, number, number | 'ground' | null, number | null, number | null, number, number | null, { flight?: string } | null, string?, (number | null)?, ...unknown[]];
export interface RawTrace {
  icao?: string;
  r?: string;
  t?: string;
  desc?: string;
  timestamp?: number;
  trace?: RawPoint[];
}

const sourceOf = (s: string | undefined): Source => (!s ? 'other' : s.startsWith('ads') ? 'adsb' : s === 'mlat' ? 'mlat' : s.startsWith('tisb') ? 'tisb' : 'other');

/** The usable positions of one file, in time order. */
export function traceRows(j: RawTrace): { craft: Craft; rows: TraceRow[]; read: number } {
  const rows: TraceRow[] = [];
  const list = Array.isArray(j.trace) ? j.trace : [];
  const t0 = Number(j.timestamp) || 0;
  let call = '';
  // Height over the ellipsoid minus height by pressure, carried on where only the latter is known: no steps in between.
  let lift = 0;
  let last = -Infinity;
  for (const p of list) {
    const flight = p[8]?.flight?.trim();
    if (flight) call = flight;
    const [dt, lat, lon] = p;
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180) || !Number.isFinite(dt) || dt < last) continue;
    last = dt;
    const geom = typeof p[10] === 'number' ? p[10] : null;
    const baro = typeof p[3] === 'number' ? p[3] : null;
    let alt = NO_HEIGHT;
    if (p[3] === 'ground') alt = GROUND;
    else if (geom !== null) {
      if (baro !== null) lift = geom - baro;
      alt = geom * FT;
    } else if (baro !== null) alt = (baro + lift) * FT;
    const flags = p[6] | 0;
    rows.push({
      time: t0 + dt,
      lat,
      lon,
      alt,
      speed: typeof p[4] === 'number' ? (p[4] * 1852) / 3600 : NaN,
      track: typeof p[5] === 'number' ? p[5] : NaN,
      stale: (flags & 1) !== 0,
      leg: (flags & 2) !== 0,
      callsign: call,
      source: sourceOf(p[9]),
    });
  }
  return { craft: { id: j.icao ?? '', registration: j.r, type: j.t, desc: j.desc }, rows, read: list.length };
}

const DEG = Math.PI / 180;
const M_PER_DEG = 111_320;

/** Metres between two places, near enough at any distance. */
export function metresBetween(la1: number, lo1: number, la2: number, lo2: number): number {
  const s = Math.sin(((la2 - la1) * DEG) / 2) ** 2 + Math.cos(la1 * DEG) * Math.cos(la2 * DEG) * Math.sin(((lo2 - lo1) * DEG) / 2) ** 2;
  return 2 * 6_371_009 * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Points of one leg: plain columns. */
export interface LegPoints {
  t: ArrayLike<number>;
  lat: ArrayLike<number>;
  lon: ArrayLike<number>;
  /** Metres. */
  alt: ArrayLike<number>;
}

/**
 * Which points of `[from, to]` to keep so that at every moment the thinned
 * path is within `tolerance` metres of the full one (heights count three
 * times). Not only the line is kept true but also when each place was passed,
 * so a replay of the thinned path is right too. `fixed` points always stay.
 */
export function thin(p: LegPoints, from: number, to: number, tolerance: number, keep: Uint8Array, fixed?: Uint8Array): void {
  keep[from] = keep[to] = 1;
  const stack: number[] = [];
  let a0 = from;
  if (fixed)
    for (let i = from + 1; i < to; i++) {
      if (!fixed[i]) continue;
      keep[i] = 1;
      stack.push(a0, i);
      a0 = i;
    }
  stack.push(a0, to);
  const limit = tolerance * tolerance;
  while (stack.length) {
    const b = stack.pop()!;
    const a = stack.pop()!;
    if (b - a < 2) continue;
    const ta = p.t[a];
    const dt = p.t[b] - ta || 1;
    const la = p.lat[a];
    const lo = p.lon[a];
    const za = p.alt[a];
    const dla = p.lat[b] - la;
    let dlo = p.lon[b] - lo;
    if (dlo > 180) dlo -= 360;
    else if (dlo < -180) dlo += 360;
    const dz = p.alt[b] - za;
    const c = Math.cos((la + dla / 2) * DEG);
    let worst = limit;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const k = (p.t[i] - ta) / dt;
      const y = (la + dla * k - p.lat[i]) * M_PER_DEG;
      let d = lo + dlo * k - p.lon[i];
      if (d > 180) d -= 360;
      else if (d < -180) d += 360;
      const x = d * M_PER_DEG * c;
      const z = (za + dz * k - p.alt[i]) * 3;
      const e = x * x + y * y + z * z;
      if (e > worst) {
        worst = e;
        at = i;
      }
    }
    if (at < 0) continue;
    keep[at] = 1;
    stack.push(a, at, at, b);
  }
}

/** Collects thinned legs; hands them over as columns. */
export class LegSink {
  private lat: Int32Array = new Int32Array(1 << 16);
  private lon: Int32Array = new Int32Array(1 << 16);
  private alt: Int16Array = new Int16Array(1 << 16);
  private time: Uint32Array = new Uint32Array(1 << 16);
  private gap: Uint16Array = new Uint16Array(1 << 16);
  private n = 0;
  private starts: number[] = [];
  private craft: number[] = [];
  private labels: string[] = [];
  private source: number[] = [];
  private crafts: Craft[] = [];
  private read = 0;
  private bad = 0;
  private base: number | null = null;

  /** `air`: aircraft, whose positions cannot leap; other things may (a player set down elsewhere), and then a new path begins only past any rocket's speed. */
  constructor(
    readonly tolerance: number,
    private readonly air = true,
  ) {}

  get points(): number {
    return this.n;
  }

  private room(k: number): void {
    if (this.n + k <= this.lat.length) return;
    const size = Math.max(this.n + k, this.lat.length * 2);
    const grow = <A extends Int32Array | Int16Array | Uint32Array | Uint16Array>(a: A): A => {
      const b = new (a.constructor as new (n: number) => A)(size);
      b.set(a);
      return b;
    };
    this.lat = grow(this.lat);
    this.lon = grow(this.lon);
    this.alt = grow(this.alt);
    this.time = grow(this.time);
    this.gap = grow(this.gap);
  }

  /** Takes one craft's rows in time order, cut into legs where one flight ends and the next begins. */
  add(craft: Craft, rows: TraceRow[], read = rows.length): void {
    this.read += read;
    this.bad += read - rows.length;
    if (!rows.length) return;
    const day = Math.floor(rows[0].time / 86_400) * 86_400;
    if (this.base !== null && day < this.base) {
      // Set out before the first one taken: the times so far count from this one's day.
      for (let i = 0; i < this.n; i++) this.time[i] += (this.base - day) * 10;
      this.base = day;
    }
    this.base ??= day;
    const me = this.crafts.push(craft) - 1;
    let from = 0;
    let call = rows[0].callsign;
    for (let i = 1; i <= rows.length; i++) {
      const r = rows[i];
      const q = rows[i - 1];
      if (r) {
        const dt = r.time - q.time;
        const jump = metresBetween(q.lat, q.lon, r.lat, r.lon) > 2000 + (this.air ? TOO_FAST : 5 * TOO_FAST) * dt;
        const other = r.callsign !== '' && call !== '' && r.callsign !== call;
        if (!call) call = r.callsign;
        if (!r.leg && !jump && !other && dt < LEG_PAUSE) continue;
      }
      this.leg(me, call, rows, from, i - 1);
      from = i;
      call = r?.callsign ?? '';
    }
  }

  private leg(craft: number, label: string, rows: TraceRow[], from: number, to: number): void {
    // One position alone is no path.
    if (to <= from) return;
    const n = to - from + 1;
    const p = { t: new Float64Array(n), lat: new Float64Array(n), lon: new Float64Array(n), alt: new Float64Array(n) };
    const fixed = new Uint8Array(n);
    const heights = new Int16Array(n);
    const count = [0, 0, 0, 0];
    let ground = 0;
    for (let i = 0; i < n; i++) {
      const r = rows[from + i];
      p.t[i] = r.time;
      p.lat[i] = r.lat;
      p.lon[i] = r.lon;
      const known = r.alt > GROUND;
      heights[i] = known ? Math.max(-500, Math.min(32_000, Math.round(r.alt))) : r.alt;
      if (known) ground = heights[i];
      p.alt[i] = known ? heights[i] : r.alt === GROUND ? 0 : ground;
      count[SOURCES.indexOf(r.source)]++;
      if (i && r.time - rows[from + i - 1].time > GAP) fixed[i] = fixed[i - 1] = 1;
      // Lift-off and touch-down stay where they were.
      if (i && (heights[i] === GROUND) !== (heights[i - 1] === GROUND)) fixed[i] = fixed[i - 1] = 1;
    }
    const keep = new Uint8Array(n);
    thin(p, 0, n - 1, this.tolerance, keep, fixed);
    this.room(n);
    this.starts.push(this.n);
    this.craft.push(craft);
    this.labels.push(label);
    this.source.push(count.indexOf(Math.max(...count)));
    let last = 0;
    for (let i = 0; i < n; i++) {
      if (!keep[i]) continue;
      const o = this.n++;
      this.lat[o] = Math.round(p.lat[i] * 1e7);
      this.lon[o] = Math.round(p.lon[i] * 1e7);
      this.alt[o] = heights[i];
      this.time[o] = Math.max(0, Math.round((p.t[i] - this.base!) * 10));
      const dt = i ? p.t[i] - p.t[i - 1] : 0;
      this.gap[o] = i && dt > GAP && last === i - 1 ? Math.min(65_535, Math.round(dt)) : 0;
      last = i;
    }
  }

  done(): LegBatch {
    return {
      lat: this.lat.slice(0, this.n),
      lon: this.lon.slice(0, this.n),
      alt: this.alt.slice(0, this.n),
      time: this.time.slice(0, this.n),
      gap: this.gap.slice(0, this.n),
      starts: Uint32Array.from([...this.starts, this.n]),
      craft: Uint32Array.from(this.craft),
      labels: this.labels,
      source: Uint8Array.from(this.source),
      crafts: this.crafts,
      base: this.base ?? 0,
      read: this.read,
      bad: this.bad,
    };
  }
}

/** Whether a file name is one of these traces. */
export const isTrace = (name: string) => /(^|[/\\])trace_(full|recent)_[^/\\]*\.json(\.gz)?$/i.test(name);

export async function gunzip(b: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([b as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** Reads one trace file, packed or not; null when it is none. */
export async function readTrace(b: Uint8Array): Promise<RawTrace | null> {
  try {
    const raw = b[0] === 0x1f && b[1] === 0x8b ? await gunzip(b) : b;
    const j = JSON.parse(new TextDecoder().decode(raw)) as RawTrace;
    return Array.isArray(j.trace) ? j : null;
  } catch {
    return null;
  }
}
