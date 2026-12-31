/**
 * The trails' lines from the points kept where they are drawn: what `trailkeep.rs` does in the desktop
 * app's viewport, for the browser (and the tests' reference for it).
 *
 * The points lie in chunks of `CHUNK`. A full chunk is measured once (`measure`, Douglas and Peucker's way
 * of splitting a line): each point gets how far the line would move without it. Drawing leaves out the
 * points whose measure is under what can be seen from the eye's distance to the chunk, so a trail far off
 * is a few lines and a bend close by keeps all of its points; nothing is worked out again as the camera
 * moves. A chunk's first and last points, a break's ends and the points of a chunk still filling always stay.
 *
 * The browser draws a set number of vertices at most: past them the lines get coarser, the older the more, and full
 * chunks are joined into blocks of `BLOCK` (a few a frame), whose two ends are all a straight stretch takes.
 */

import { length3 } from '../../data/length';
import { TRAIL_POINT_FLOATS } from './keptTrails';

/** Points a chunk. */
export const CHUNK = 32;
/** Chunks a block. */
const BLOCK = 8;
/** Blocks made at most a frame: each measures its points once more. */
const BLOCKS_A_FRAME = 24;
/** Part of the trail's seconds by which its fading may be off before that counts like being off the line. */
const FADE_PART = 1 / 32;
const F = TRAIL_POINT_FLOATS;

/** Points `lo` to before `hi` of a chunk, how much each matters, and the box around them. */
export interface Chunk {
  lo: number;
  hi: number;
  pts: Float32Array;
  off: Float32Array;
  box: Float64Array;
  /** The points measured, `from` to before `to` (0, 0: none). */
  from: number;
  to: number;
  /** The largest measure between its ends: under it, the ends alone are drawn. */
  most: number;
  /** The inner points drawn at a tolerance of `shownAt` to half as much again: not looked for again in between. */
  shown: Uint16Array;
  shownAt: number;
}

const NONE = new Uint16Array(0);
const newChunk = (at: number, size = CHUNK): Chunk => ({ lo: at, hi: at, pts: new Float32Array(size * F), off: new Float32Array(size).fill(Infinity), box: new Float64Array(6), from: 0, to: 0, most: Infinity, shown: NONE, shownAt: -1 });

/** How far point `i` is off the straight line from `a` to `b`; where the fading is off too, off its place at its time. */
function offLine(p: Float32Array, a: number, b: number, i: number, fade: number): number {
  const A = a * F;
  const B = b * F;
  const I = i * F;
  const dx = p[B] - p[A];
  const dy = p[B + 1] - p[A + 1];
  const dz = p[B + 2] - p[A + 2];
  const ex = p[I] - p[A];
  const ey = p[I + 1] - p[A + 1];
  const ez = p[I + 2] - p[A + 2];
  const span = p[B + 3] - p[A + 3];
  const byTime = span > 0 ? (p[I + 3] - p[A + 3]) / span : 0;
  const l2 = dx * dx + dy * dy + dz * dz;
  const u = l2 > 0 ? Math.max(0, Math.min(1, (ex * dx + ey * dy + ez * dz) / l2)) : byTime;
  const at = Math.abs(u - byTime) * span > fade ? byTime : u;
  return length3(ex - dx * at, ey - dy * at, ez - dz * at);
}

/** Each point's measure, of `c`'s points `lo` to before `hi`. */
export function measure(c: Chunk, secs: number): void {
  const { pts, off, box, lo, hi } = c;
  const fade = secs * FADE_PART;
  box[0] = box[2] = box[4] = Infinity;
  box[1] = box[3] = box[5] = -Infinity;
  for (let i = lo; i < hi; i++) {
    for (let a = 0; a < 3; a++) {
      box[a * 2] = Math.min(box[a * 2], pts[i * F + a]);
      box[a * 2 + 1] = Math.max(box[a * 2 + 1], pts[i * F + a]);
    }
    off[i] = Infinity;
  }
  const todo: [number, number, number][] = [];
  for (let a = lo; a < hi; ) {
    let b = a;
    while (b + 1 < hi && pts[(b + 1) * F + 4] !== 0) b++;
    todo.push([a, b, Infinity]);
    a = b + 1;
  }
  for (let r = todo.pop(); r; r = todo.pop()) {
    const [a, b, most] = r;
    if (b - a < 2) continue;
    let far = -1;
    let at = a + 1;
    for (let i = a + 1; i < b; i++) {
      const o = offLine(pts, a, b, i, fade);
      if (o > far) [far, at] = [o, i];
    }
    const o = Math.min(most, far);
    off[at] = o;
    todo.push([a, at, o], [at, b, o]);
  }
  c.most = 0;
  for (let i = lo + 1; i < hi - 1; i++) c.most = Math.max(c.most, off[i]);
  c.from = lo;
  c.to = hi;
  c.shownAt = -1;
}

/** Whether every place of `c` holds a point. */
const full = (c: Chunk) => c.lo === 0 && c.hi === c.off.length;

/** The oldest `BLOCK` full chunks in a row, as one block; false when there are not so many. */
export function join(chunks: Chunk[], secs: number): boolean {
  let a = 0;
  let run = 0;
  // The newest two stay chunks: played back and forth, points are taken off and put on there.
  for (let i = 0; i < chunks.length - 2 && run < BLOCK; i++) {
    run = chunks[i].off.length === CHUNK && full(chunks[i]) ? run + 1 : 0;
    a = i + 1 - run;
  }
  if (run < BLOCK) return false;
  const b = newChunk(0, CHUNK * BLOCK);
  for (let i = 0; i < BLOCK; i++) b.pts.set(chunks[a + i].pts, i * CHUNK * F);
  b.hi = CHUNK * BLOCK;
  measure(b, secs);
  chunks.splice(a, BLOCK, b);
  return true;
}

/** A unit's points kept, and where its words lie in the frame's section. */
interface Kept {
  chunks: Chunk[];
  /** Its colour, alpha and seconds, and the points up to the playhead (`head` to before `stop`): in the section. */
  look: number;
  head: number;
  stop: number;
  /** The last frame that named it. */
  frame: number;
}

/** What a frame's segments are drawn by, in `TrailLines.by`: numbers handed on one by one are an object each. */
const [NOW, FROM, SECS, RED, GREEN, BLUE, SCALE] = [0, 1, 2, 3, 4, 5, 6];

export class TrailLines {
  readonly units = new Map<number, Kept>();
  /** The units of the frame, in the section's order. */
  private readonly drawn: Kept[] = [];
  private frame = 0;
  private readonly by = new Float64Array(7);
  private readonly eye = new Float64Array(3);
  /** The lines, two vertices a segment, seven floats a vertex (xyz, rgba), and the vertices in it. */
  data = new Float32Array(7 * 1024);
  count = 0;
  /** Segments the last frame had no room for. */
  left = 0;
  /** What a point may be off the line, times what cannot be seen: over 1 only where the lines do not fit `most`. */
  coarse = 1;

  /** `most`: vertices a frame at most (a browser's); then the lines get coarser before any goes missing. */
  constructor(private readonly most = Infinity) {}

  /** A frame's section (`KeptTrails.write`) applied, its lines in `data`. */
  apply(u32: Uint32Array, f32: Float32Array): void {
    const { drawn, eye } = this;
    const frame = ++this.frame;
    const units = u32[0];
    const now = f32[1];
    eye[0] = f32[2];
    eye[1] = f32[3];
    eye[2] = f32[4];
    const perUnit = f32[5];
    const flat = f32[6];
    let at = 7;
    let blocks = this.most < Infinity ? BLOCKS_A_FRAME : 0;
    for (let i = 0; i < units; i++) {
      const person = u32[at];
      let k = this.units.get(person);
      if (!k) this.units.set(person, (k = { chunks: [], look: 0, head: 0, stop: 0, frame }));
      const chunks = k.chunks;
      if (u32[at + 1] !== 0) chunks.length = 0;
      k.frame = frame;
      k.look = at + 2;
      const secs = Math.max(1e-6, f32[at + 6]);
      drop(chunks, u32[at + 7], u32[at + 8]);
      at += 9;
      let to = at + 1 + u32[at] * F;
      addFront(chunks, f32, at + 1, to);
      at = to;
      to = at + 1 + u32[at] * F;
      addBack(chunks, f32, at + 1, to);
      at = to;
      for (let c = 0; c < chunks.length; c++) if (full(chunks[c]) && chunks[c].to - chunks[c].from !== chunks[c].off.length) measure(chunks[c], secs);
      if (blocks && chunks.length > BLOCK && join(chunks, secs)) blocks--;
      k.head = at + 1;
      at = k.stop = at + 1 + u32[at] * F;
      drawn[i] = k;
    }
    if (drawn.length > units) drawn.length = units;
    // Those the section does not name are let go.
    if (this.units.size > units) for (const [person, k] of this.units) if (k.frame !== frame) this.units.delete(person);
    // Coarser until all of them fit; finer again, in the next frame, once there is room for twice as many.
    for (let i = 0; ; i++) {
      this.count = 0;
      this.left = 0;
      for (let d = 0; d < drawn.length; d++) this.unit(drawn[d], f32, now, perUnit, flat);
      if (!this.left || i === 16) break;
      this.coarse *= 2;
    }
    if (this.left) this.coarse = 65536;
    else if (this.coarse > 1 && this.count * 2.5 < this.most) this.coarse /= 2;
  }

  release(): void {
    this.units.clear();
    this.drawn.length = 0;
    this.data = new Float32Array(7 * 1024);
    this.count = 0;
    this.coarse = 1;
  }

  /** The point before, which the next is joined to. */
  private prev: Float32Array | null = null;
  private po = 0;

  private point(a: Float32Array, o: number): void {
    if (this.prev && a[o + 4] !== 0 && a[o + 3] > this.by[FROM]) this.segment(this.prev, this.po, a, o);
    this.prev = a;
    this.po = o;
  }

  private unit(d: Kept, f32: Float32Array, now: number, perUnit: number, flat: number): void {
    const { by, eye } = this;
    const secs = Math.max(1e-6, f32[d.look + 4]);
    by[NOW] = now;
    by[FROM] = now - secs;
    by[SECS] = secs;
    by[RED] = f32[d.look];
    by[GREEN] = f32[d.look + 1];
    by[BLUE] = f32[d.look + 2];
    by[SCALE] = f32[d.look + 3];
    this.prev = null;
    for (let n = 0; n < d.chunks.length; n++) {
      const c = d.chunks[n];
      // A chunk still filling is measured only where the lines have to get coarser than can be seen.
      if (this.coarse > 1 && c.to - c.from !== c.off.length && (c.from !== c.lo || c.to !== c.hi)) measure(c, secs);
      let tol = -1;
      if (c.to > c.from && c.from <= c.lo && c.to >= c.hi) {
        let q = 0;
        for (let a = 0; a < 3; a++) q += Math.max(0, c.box[a * 2] - eye[a], eye[a] - c.box[a * 2 + 1]) ** 2;
        // Where there is no room for all: exact at the unit, the coarser the further back.
        const age = Math.max(0, Math.min(1, (now - c.pts[(c.hi - 1) * F + 3]) / secs));
        tol = (Math.sqrt(q) * perUnit + flat) * (1 + (this.coarse - 1) * age * age);
      }
      if (c.most <= tol) {
        this.point(c.pts, c.lo * F);
        if (c.hi - 1 > c.lo) this.point(c.pts, (c.hi - 1) * F);
      } else if (tol <= 0) for (let i = c.lo; i < c.hi; i++) this.point(c.pts, i * F);
      else {
        if (!(c.shownAt > 0 && tol >= c.shownAt && tol < c.shownAt * 1.5)) {
          c.shownAt = tol / 1.2;
          const list: number[] = [];
          for (let i = c.from + 1; i < c.to - 1; i++) if (c.off[i] > c.shownAt) list.push(i);
          c.shown = Uint16Array.from(list);
        }
        this.point(c.pts, c.lo * F);
        const { shown, lo, hi, pts } = c;
        for (let s = 0; s < shown.length; s++) if (shown[s] > lo && shown[s] < hi - 1) this.point(pts, shown[s] * F);
        if (c.hi - 1 > c.lo) this.point(c.pts, (c.hi - 1) * F);
      }
    }
    for (let o = d.head; o < d.stop; o += F) this.point(f32, o);
    this.prev = null;
  }

  /** The segment from point `p` to `q`, from where the trail begins on. */
  private segment(p: Float32Array, po: number, q: Float32Array, qo: number): void {
    if (this.count + 2 > this.most) {
      this.left++;
      return;
    }
    if ((this.count + 2) * 7 > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const out = this.data;
    const o = this.count * 7;
    const by = this.by;
    const from = by[FROM];
    let x = p[po];
    let y = p[po + 1];
    let z = p[po + 2];
    let t = p[po + 3];
    if (t < from) {
      const u = (from - t) / (q[qo + 3] - t);
      x += (q[qo] - x) * u;
      y += (q[qo + 1] - y) * u;
      z += (q[qo + 2] - z) * u;
      t = from;
    }
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
    out[o + 7] = q[qo];
    out[o + 8] = q[qo + 1];
    out[o + 9] = q[qo + 2];
    out[o + 3] = out[o + 10] = by[RED];
    out[o + 4] = out[o + 11] = by[GREEN];
    out[o + 5] = out[o + 12] = by[BLUE];
    out[o + 6] = Math.max(0, Math.min(1, 1 - (by[NOW] - t) / by[SECS])) * by[SCALE];
    out[o + 13] = Math.max(0, Math.min(1, 1 - (by[NOW] - q[qo + 3]) / by[SECS])) * by[SCALE];
    this.count += 2;
  }
}

/** The oldest `front` and the newest `back` points go. */
function drop(chunks: Chunk[], front: number, back: number): void {
  let gone = 0;
  while (front > 0 && gone < chunks.length) {
    const c = chunks[gone];
    const n = Math.min(front, c.hi - c.lo);
    c.lo += n;
    front -= n;
    if (c.lo < c.hi) break;
    gone++;
  }
  if (gone) chunks.splice(0, gone);
  while (back > 0 && chunks.length) {
    const c = chunks[chunks.length - 1];
    const n = Math.min(back, c.hi - c.lo);
    c.hi -= n;
    back -= n;
    if (c.lo < c.hi) break;
    chunks.pop();
  }
}

/** The points `from` to before `to` of `pts` at the new end. */
function addBack(chunks: Chunk[], pts: Float32Array, from: number, to: number): void {
  for (let o = from; o < to; o += F) {
    let c = chunks[chunks.length - 1];
    if (!c || c.hi === c.off.length) chunks.push((c = newChunk(0)));
    put(c, c.hi++, pts, o);
  }
}

/** The points `from` to before `to` of `pts` at the old end. */
function addFront(chunks: Chunk[], pts: Float32Array, from: number, to: number): void {
  if (from >= to) return;
  const older: Chunk[] = [];
  let c = chunks[0];
  for (let o = to - F; o >= from; o -= F) {
    if (!c || c.lo === 0) older.push((c = newChunk(CHUNK)));
    put(c, --c.lo, pts, o);
  }
  if (older.length) chunks.unshift(...older.reverse());
}

/** Point `i` of the chunk; the same point put back (played backwards and on) leaves what was measured. */
function put(c: Chunk, i: number, pts: Float32Array, o: number): void {
  let same = i >= c.from && i < c.to;
  for (let a = 0; a < F; a++) {
    if (c.pts[i * F + a] !== pts[o + a]) same = false;
    c.pts[i * F + a] = pts[o + a];
  }
  if (!same) c.from = c.to = 0;
}
