/**
 * How far back a unit's trail goes from key to key, and which keys it may skip: the place shader's walk (`shader.ts`)
 * line for line, for the tests. A trail is always as long as set: 48 pieces a unit were the most, two seconds of the
 * eight at 23 samples a second (2026-12-21). A piece now goes back over as many keys as lie within a fraction of a
 * pixel of the straight line, so a parked tank costs next to nothing and a turning aircraft gets every piece it needs.
 */

import { CHUNK_KEYS, CHUNK_SHIFT, CHUNK_U32 } from './chunks';
import { TRACK_U32 } from './store';

/** How far off the drawn line a skipped key may be, pixels. */
export const TRAIL_TOLERANCE_PX = 0.3;
/** The most keys one piece goes back over: a power of two. */
export const TRAIL_STEP_KEYS = 64;
/** Pieces the walk hands over at a time. */
export const TRAIL_PART = 32;

/** Keys looked at within a piece, evenly over it, for being on its line. */
export const TRAIL_LOOKS = 8;

/**
 * The longest one piece may be, seconds, in a trail of `w`: its fading is worked out at its ends, and the keys looked
 * at in between lie an eighth of it apart, an eighth of a second up to two minutes of trail (a player strafing left
 * and right turns within a third of one), a thousandth of the trail past that (0.3 s for five minutes).
 */
export function trailPieceSeconds(w: number): number {
  return Math.max(Math.min(Math.max(w / 16, 0.5), 1), (w * TRAIL_LOOKS) / 1000);
}

/** A key: x, y, z, its time from the playhead (0 or less). */
export type TrailKey = readonly [number, number, number, number];

export interface TrailTrack {
  keyAt(j: number): TrailKey;
  /** A gap in the samples follows key j. */
  gapAfter(j: number): boolean;
  /** Its first key. */
  first: number;
}

/** Data units a pixel covers at a place. */
export type PixelAt = (p: TrailKey) => number;

/** The square of how far `p` is from the line `a` to `b`. */
function off2(p: TrailKey, a: TrailKey, b: TrailKey): number {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const q = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const s = l2 > 0 ? Math.min(1, Math.max(0, (q[0] * d[0] + q[1] * d[1] + q[2] * d[2]) / l2)) : 0;
  return (q[0] - d[0] * s) ** 2 + (q[1] - d[1] * s) ** 2 + (q[2] - d[2] * s) ** 2;
}

/**
 * The pieces of a trail of `w` seconds behind a unit at `p` now, its last key `k`: ends as pairs, newest first.
 * `near`: a piece within this of the unit at both ends is not drawn (a thing that stays put draws nothing).
 */
export function trailPieces(track: TrailTrack, p: TrailKey, k: number, w: number, near: number, pixelAt: PixelAt, tolerance = TRAIL_TOLERANCE_PX, reads = { n: 0 }): [TrailKey, TrailKey][] {
  const out: [TrailKey, TrailKey][] = [];
  const dist = (a: TrailKey, b: TrailKey) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const longest = trailPieceSeconds(w);
  let a = p;
  let b = track.keyAt(k);
  let j = k;
  let step = 1;
  for (;;) {
    if (!(dist(a, p) < near && dist(b, p) < near)) out.push([a, b]);
    if (j <= track.first || b[3] < -w || track.gapAfter(j - 1)) return out;
    a = b;
    let s = Math.min(step, j - track.first);
    for (;;) {
      b = track.keyAt(j - s);
      reads.n++;
      if (s === 1) break;
      let ok = a[3] - b[3] <= longest && b[3] >= -w;
      const by = dist(a, p) < near && dist(b, p) < near;
      const tol = tolerance * Math.min(pixelAt(a), pixelAt(b));
      let seen = 0;
      for (let m = 1; m < TRAIL_LOOKS && ok; m++) {
        const q = Math.floor((s * m) / TRAIL_LOOKS);
        if (q === seen) continue;
        seen = q;
        reads.n++;
        const key = track.keyAt(j - q);
        // Among keys that all lie by the unit nothing is drawn: how they wobble there does not matter.
        ok = off2(key, a, b) <= tol * tol || (by && dist(key, p) < near);
      }
      for (let g = 1; g <= s && ok; g++) ok = !track.gapAfter(j - g);
      if (ok) break;
      s >>= 1;
    }
    j -= s;
    step = Math.min(s * 2, TRAIL_STEP_KEYS);
  }
}

/** Vertices the trail buffer starts with for so many tracks. */
export function firstTrailRoom(tracks: number, most: number): number {
  return Math.min(most, Math.max(1 << 16, tracks * 64));
}

/**
 * The buffer's next size, vertices, after a frame that needed `need` in a buffer of `room`: bigger with half as much on
 * top before it is full, smaller once it is ten times too big, else as it is. `most`: what a buffer may hold.
 */
export function nextTrailRoom(room: number, need: number, first: number, most: number): number {
  if (need > room * 0.9) return Math.min(most, Math.max(room, Math.ceil(need * 1.5)));
  const small = Math.max(first, need * 3);
  return room > small * 3 ? small : room;
}

/**
 * The tolerance the next frame's trails are drawn at where even the biggest buffer (`most` vertices) is too small for
 * them: coarser until they fit, finer again once they have room. Every trail is there at its full length.
 */
export function nextTolerance(now: number, need: number, most: number): number {
  if (need > most) return Math.min(TRAIL_TOLERANCE_PX * 1024, now * 2);
  return now > TRAIL_TOLERANCE_PX && need < most * 0.3 ? Math.max(TRAIL_TOLERANCE_PX, now / 2) : now;
}

/** Line vertices all trails together come to at most on WebGL2, where a unit's pieces are not picked one by one. */
export const TRAIL_VERTS_GL = 6_000_000;

/** The most keys a track of the store has within any `w` seconds, no more than a chunk span or two over it. */
export function mostKeysWithin(trackData: Uint32Array, tracks: number, w: number): number {
  const f = new Float32Array(trackData.buffer, trackData.byteOffset, trackData.length);
  let most = 0;
  for (let i = 0; i < tracks; i++) {
    const keys = trackData[i * TRACK_U32 + 1];
    if (keys <= most) continue;
    const spans = trackData[i * TRACK_U32 + 7];
    // One span for all of its keys: at most those.
    if (!spans) {
      most = keys;
      continue;
    }
    const chunks = (keys + CHUNK_KEYS - 1) >> CHUNK_SHIFT;
    const at = (c: number) => f[spans + c * CHUNK_U32 + 4];
    // From chunk `a`, whose last key is in the window that ends in chunk `b`: all keys of both and those between.
    for (let a = 0, b = 0; b < chunks; b++) {
      while (a < b && at(a + 1) < at(b) - w) a++;
      most = Math.max(most, Math.min(keys, (b - a + 1) << CHUNK_SHIFT));
    }
  }
  return most;
}

const within = new WeakMap<Uint32Array, { w: number; most: number }>();

/** On WebGL2, trails of `w` seconds: the pieces a unit needs and how many keys each goes back over. */
export function trailLines(trackData: Uint32Array, tracks: number, w: number): { pieces: number; step: number } {
  if (!(w > 0)) return { pieces: 0, step: 1 };
  let c = within.get(trackData);
  if (c?.w !== w) within.set(trackData, (c = { w, most: mostKeysWithin(trackData, tracks, w) + 1 }));
  const step = Math.max(1, Math.ceil((c.most * 2 * tracks) / TRAIL_VERTS_GL));
  return { pieces: Math.ceil(c.most / step) + 1, step };
}

/** Bytes a trail vertex takes: its place and its colour. */
export const TRAIL_VERTEX_BYTES = 32;

/** The most vertices a trail buffer may hold where a shader may write `binding` bytes: 512 MB at the outside. */
export function mostTrailRoom(binding: number): number {
  return Math.floor(Math.min(binding, 2 ** 29) / TRAIL_VERTEX_BYTES);
}

/** The trail buffer's size and the trails' tolerance from frame to frame, by what the last ones needed (`tracks.rs` the same). */
export class TrailRoom {
  room: number;
  tolerance = TRAIL_TOLERANCE_PX;
  /** The size it should have by the last frame's need; differs from `room` until a buffer of it is there (`took`). */
  want: number;
  private readonly first: number;

  constructor(tracks: number, private most: number) {
    this.first = firstTrailRoom(tracks, most);
    this.room = this.first;
    this.want = this.first;
  }

  /** A frame needed so many vertices, drawn at `tolerance`. */
  needed(vertices: number): void {
    this.want = nextTrailRoom(this.room, vertices, this.first, this.most);
    this.tolerance = nextTolerance(this.tolerance, vertices, this.most);
  }

  /** A buffer of `want` is there. */
  took(): void {
    this.room = this.want;
  }

  /** The card has no room for one: no bigger than now, the trails coarser instead. */
  refused(): void {
    this.most = Math.max(1, Math.min(this.most, this.room));
    this.want = this.room;
  }
}
