/**
 * The objectives' big kept arrays for the native viewport (`SECTION.top`): seven floats a vertex
 * (xyz, rgba), tens of megabytes for a battle's marks laid on the ground. They are made anew when a
 * zone's colours or the battle shown change, mostly with the same points in other colours, and
 * each time they went through the app's calls whole: a stall of their size.
 *
 * Now the points go once, keyed by their content, in slices of a few megabytes a frame; the
 * viewport keeps them (`Figures::positions` in the viewport) until the page lets them go. An array
 * is then its points' key and its colours as runs (`count, r, g, b, a`: the vertices in a row of
 * one colour), a few kilobytes, so a change of colour or a battle seen before costs no resend.
 */

/** Floats a vertex in the kept arrays. */
export const VERTEX_FLOATS = 7;
/** Floats a colour run: the vertex count, then rgba. */
export const RUN_FLOATS = 5;
/** Arrays up to this many bytes go inline, as before: keying them would save nothing. */
export const INLINE_BYTES = 256 * 1024;
/** Points' bytes sent in one frame at most (as the figure meshes, `MESH_BYTES_PER_FRAME`). */
export const POINT_BYTES_PER_FRAME = 2 * 1024 * 1024;
/** Point sets the viewport keeps at most: the oldest one not drawn goes when another comes. */
export const MAX_KEPT = 6;

/** An array split into its points and its colours. */
export interface SplitArray {
  /** The points' key: two 32-bit hashes of their bits and the vertex count. */
  key: string;
  lo: number;
  hi: number;
  count: number;
  /** xyz a vertex. */
  xyz: Float32Array;
  /** `RUN_FLOATS` a run (the count stored as a float: exact up to 2^24 vertices a run). */
  runs: Float32Array;
}

/**
 * `data`'s first `count` vertices as points and colour runs; null when the colours change too
 * often to be worth it (more than one run in four vertices).
 */
export function splitArray(data: Float32Array, count: number): SplitArray | null {
  const xyz = new Float32Array(count * 3);
  const bits = new Uint32Array(xyz.buffer);
  const runs: number[] = [];
  let h1 = 0x811c9dc5;
  let h2 = 0x9747b28c ^ count;
  let r = NaN;
  let g = NaN;
  let b = NaN;
  let a = NaN;
  let n = 0;
  const maxRuns = Math.max(16, count >> 2);
  for (let v = 0; v < count; v++) {
    const at = v * VERTEX_FLOATS;
    xyz[v * 3] = data[at];
    xyz[v * 3 + 1] = data[at + 1];
    xyz[v * 3 + 2] = data[at + 2];
    for (let k = 0; k < 3; k++) {
      const w = bits[v * 3 + k];
      h1 = Math.imul(h1 ^ w, 0x01000193);
      h2 = Math.imul(h2 ^ w, 0x5bd1e995);
      h2 ^= h2 >>> 15;
    }
    const cr = data[at + 3];
    const cg = data[at + 4];
    const cb = data[at + 5];
    const ca = data[at + 6];
    if (n > 0 && cr === r && cg === g && cb === b && ca === a && n < 1 << 24) {
      n++;
      continue;
    }
    if (n > 0) runs.push(n, r, g, b, a);
    if (runs.length / RUN_FLOATS > maxRuns) return null;
    r = cr;
    g = cg;
    b = cb;
    a = ca;
    n = 1;
  }
  if (n > 0) runs.push(n, r, g, b, a);
  const lo = h1 >>> 0;
  const hi = h2 >>> 0;
  return {
    key: `${lo}:${hi}:${count}`,
    lo,
    hi,
    count,
    xyz,
    runs: new Float32Array(runs),
  };
}

/** Whether `a` and `b` (seven floats a vertex) hold the same points, whatever their colours. */
export function samePoints(a: Float32Array, b: Float32Array, count: number): boolean {
  if (a.length < count * VERTEX_FLOATS || b.length < count * VERTEX_FLOATS) return false;
  for (let v = 0; v < count * VERTEX_FLOATS; v += VERTEX_FLOATS) {
    if (a[v] !== b[v] || a[v + 1] !== b[v + 1] || a[v + 2] !== b[v + 2]) return false;
  }
  return true;
}

/** `data`'s colours as runs (for points the viewport has already). */
export function colourRuns(data: Float32Array, count: number): Float32Array {
  const runs: number[] = [];
  let n = 0;
  for (let v = 0; v < count; v++) {
    const at = v * VERTEX_FLOATS + 3;
    const prev = at - VERTEX_FLOATS;
    if (
      n > 0 &&
      n < 1 << 24 &&
      data[at] === data[prev] &&
      data[at + 1] === data[prev + 1] &&
      data[at + 2] === data[prev + 2] &&
      data[at + 3] === data[prev + 3]
    ) {
      n++;
      continue;
    }
    if (n > 0) runs.push(n, data[prev], data[prev + 1], data[prev + 2], data[prev + 3]);
    n = 1;
  }
  if (n > 0) {
    const last = (count - 1) * VERTEX_FLOATS + 3;
    runs.push(n, data[last], data[last + 1], data[last + 2], data[last + 3]);
  }
  return new Float32Array(runs);
}

/** A slice of points on its way: key, total vertices, the first vertex, the points. */
export interface PointPart {
  lo: number;
  hi: number;
  total: number;
  first: number;
  xyz: Float32Array;
}

interface Held {
  lo: number;
  hi: number;
  total: number;
  /** The points still to send, and how many vertices of them went. */
  xyz: Float32Array | null;
  sent: number;
}

/**
 * What the viewport keeps of the points, mirrored here: the page alone decides what it lets go
 * (`drops`), so the two never disagree.
 */
export class KeptPoints {
  private held = new Map<string, Held>();
  /** Every point set dropped and the viewport told to forget everything (`all`). */
  private clear = false;
  private drops: [number, number][] = [];

  /** Starting over (the viewport made again): it is told to forget what it kept. */
  reset(): void {
    this.held.clear();
    this.drops = [];
    this.clear = true;
  }

  /** `s`'s points kept or on their way; the oldest set not in `inUse` goes past `MAX_KEPT`. */
  want(s: SplitArray, inUse: ReadonlySet<string>): void {
    const h = this.held.get(s.key);
    if (h) {
      // The newest last: what was wanted lately is kept longest.
      this.held.delete(s.key);
      this.held.set(s.key, h);
      return;
    }
    this.held.set(s.key, {
      lo: s.lo,
      hi: s.hi,
      total: s.count,
      xyz: s.xyz,
      sent: 0,
    });
    for (const [k, old] of this.held) {
      if (this.held.size <= MAX_KEPT) break;
      if (k === s.key || inUse.has(k)) continue;
      this.held.delete(k);
      this.drops.push([old.lo, old.hi]);
    }
  }

  /** Whether all of the set's points went. */
  complete(key: string): boolean {
    const h = this.held.get(key);
    return !!h && h.xyz === null;
  }

  /** This frame's part of the cache: forget all, the sets let go, the slices that fit `budget` bytes. */
  take(budget = POINT_BYTES_PER_FRAME): {
    clear: boolean;
    drops: [number, number][];
    parts: PointPart[];
  } {
    const out = {
      clear: this.clear,
      drops: this.drops,
      parts: [] as PointPart[],
    };
    this.clear = false;
    this.drops = [];
    let left = Math.max(12, budget);
    for (const h of this.held.values()) {
      if (!h.xyz || left < 12) continue;
      const n = Math.min(h.total - h.sent, Math.floor(left / 12));
      out.parts.push({
        lo: h.lo,
        hi: h.hi,
        total: h.total,
        first: h.sent,
        xyz: h.xyz.subarray(h.sent * 3, (h.sent + n) * 3),
      });
      h.sent += n;
      left -= n * 12;
      if (h.sent >= h.total) h.xyz = null;
    }
    return out;
  }

  get size(): number {
    return this.held.size;
  }
}
