/**
 * The raw samples as boxes, kept where they are drawn.
 *
 * Each frame built every box of the window again on the page and sent them all: 65,536 at most, past it only every
 * k-th. A box never changes though: a sample stands where it was taken. So the window's samples go to the graphics
 * card once, `BLOCK_ROWS` to a block and a few blocks a frame (the newest first), and a frame only says which
 * boxes of which block it draws; the page keeps none of them. What a block needs is its rows in the walk (the
 * match's rows, or all): the playhead and the window's length only pick a range of them.
 *
 * Another choice of who is shown, of colours, volumes or cuts makes the blocks anew, the old ones drawn until each is
 * replaced. `left` is what the frame leaves out, for the line that says so (`notDrawn.ts`): the rows not on the
 * card yet, and where it has no room for all of them the rows between every `step`-th.
 */

import type { Dataset } from '../state/types';
import { projectPoint, type ScreenSpace } from './pick';

/** Rows of the walk a block covers (times `step`): their places in it fit 16 bits. */
export const BLOCK_ROWS = 16_384;
/** Words a box: x, y, z, its colour (RGBA8), yaw, pitch. */
export const BOX_WORDS = 6;
/** Indices of a box drawn by its three sides towards the eye. */
export const SIDE_INDICES = 18;
/**
 * The indices of `boxes` boxes, 8 numbers a box (`SAMPLE_BOX_WGSL`): six triangles each, a side's two starting with
 * the corner only that side has.
 */
export function boxIndices(boxes = BLOCK_ROWS): Uint32Array<ArrayBuffer> {
  const one = [1, 0, 6, 1, 4, 0, 2, 0, 4, 2, 5, 0, 3, 0, 5, 3, 6, 0];
  const out = new Uint32Array(boxes * SIDE_INDICES);
  for (let i = 0; i < out.length; i++) out[i] = Math.floor(i / SIDE_INDICES) * 8 + one[i % SIDE_INDICES];
  return out;
}
/** Blocks made in one frame at most: 3 MB. */
export const BLOCKS_A_FRAME = 8;
/** Milliseconds a frame spends making them; one is always made. */
const MAKE_MS = 2;
/** Frames a block that is not drawn any more stays on the card: pictures still on their way may draw it. */
const GONE_AFTER = 30;

export interface SampleBlock {
  id: number;
  /** Boxes in it. */
  count: number;
  /** `BOX_WORDS` a box, until the renderer has it (`took`); then null. */
  data: Uint32Array | null;
}

export interface SampleRange {
  block: SampleBlock;
  first: number;
  count: number;
}

/**
 * The boxes a card has room for: a quarter of its budget, or half of what is left of it. `used` does not count the
 * boxes themselves.
 */
export function sampleRoom(budget: number, used: number): number {
  return Math.max(4 * BLOCK_ROWS, Math.floor(Math.min(budget / 4, (budget - used) / 2) / (BOX_WORDS * 4)));
}

export interface SampleView {
  /** Who draws them: another one holds nothing yet. */
  owner: object;
  dataset: Dataset;
  /** The match's rows, or null for all. */
  list: Int32Array | null;
  /** The window, as places in the walk. */
  lo: number;
  hi: number;
  /** What decides who is shown and how: the same values, the same boxes. */
  look: readonly unknown[];
  shown: (person: number) => boolean;
  /** RGB a person, 0..1. */
  colours: Float32Array;
  /** Of the volumes and the cut; null: all. */
  keep: ((row: number, x: number, y: number, z: number) => boolean) | null;
  /** The boxes the card has room for. */
  room: number;
}

interface Made extends SampleBlock {
  gen: number;
  /** The kept rows' places in the block, rising; null: all of them. */
  at: Uint16Array | null;
}

export class SampleBoxes {
  /** What this frame draws. */
  readonly draws: SampleRange[] = [];
  /** Rows of the window without a box. */
  left = 0;
  /** Every k-th row of the walk has a box. */
  step = 1;
  private blocks = new Map<number, Made>();
  private gone: { id: number; frames: number }[] = [];
  private nextId = 1;
  private gen = 0;
  private view: SampleView | null = null;
  private shown = new Uint8Array(0);
  private colours = new Uint32Array(0);

  private waiting = 0;
  private lookGen = -1;

  /** Another view: nothing drawn, the card gets its room back. */
  reset(): void {
    if (!this.view) return;
    this.dropAll();
    this.draws.length = 0;
    this.view = null;
    this.left = 0;
    this.waiting = 0;
    this.step = 1;
  }

  /** The renderer holds none of it any more (its device or its viewport is new): all of it goes again. */
  lost(): void {
    this.waiting = Math.max(this.waiting, this.blocks.size);
    this.blocks.clear();
    this.gone.length = 0;
    this.draws.length = 0;
  }

  /** What was sent may not have come: every block goes again under a new number, and the ones the renderer may hold are let go. */
  again(): void {
    this.waiting = Math.max(this.waiting, this.blocks.size);
    for (const [k, b] of [...this.blocks]) this.drop(k, b);
    this.draws.length = 0;
  }

  /** The card's pipeline for them is still compiled (`webgpu/sampleBoxes.ts`, said by each frame's draw). */
  compiling = false;

  /** Blocks are still to be made, or the card is not ready to draw them: frames go on. */
  get filling(): boolean {
    return this.waiting > 0 || this.compiling;
  }

  private dropAll(): void {
    for (const b of this.blocks.values()) this.gone.push({ id: b.id, frames: 0 });
    this.blocks.clear();
  }

  /** This frame's boxes. */
  frame(v: SampleView, now: () => number = () => performance.now()): void {
    this.compiling = false;
    const was = this.view;
    if (was && was.owner !== v.owner) this.lost();
    const rows = Math.max(0, v.hi - v.lo);
    let step = was ? this.step : 1;
    while (rows / step > v.room) step *= 2;
    // Back to finer only well under the room, so a window at its edge does not go back and forth.
    while (step > 1 && rows / (step / 2) < v.room * 0.7) step /= 2;
    if (!was || was.dataset !== v.dataset || was.list !== v.list || step !== this.step) {
      this.dropAll();
      this.gen++;
    } else if (was.look.length !== v.look.length || was.look.some((x, i) => x !== v.look[i])) this.gen++;
    if (!was || this.gen !== this.lookGen) {
      this.lookGen = this.gen;
      this.readPersons(v);
    }
    this.view = v;
    this.step = step;

    const span = BLOCK_ROWS * step;
    const from = Math.floor(v.lo / span);
    const to = rows ? Math.floor((v.hi - 1) / span) : from - 1;
    // Those the window left behind go.
    for (const [k, b] of this.blocks) if (k < from || k > to) this.drop(k, b);
    const t0 = now();
    let made = 0;
    this.waiting = 0;
    this.left = 0;
    this.draws.length = 0;
    for (let k = to; k >= from; k--) {
      let b = this.blocks.get(k);
      if (!b || b.gen !== this.gen) {
        if (made < BLOCKS_A_FRAME && (made === 0 || now() - t0 < MAKE_MS)) {
          if (b) this.drop(k, b);
          b = this.make(v, k * span, step);
          this.blocks.set(k, b);
          made++;
        } else this.waiting++;
      }
      const lo = Math.max(v.lo, k * span);
      const hi = Math.min(v.hi, (k + 1) * span);
      if (!b) {
        this.left += hi - lo;
        continue;
      }
      const a = Math.ceil((lo - k * span) / step);
      const z = Math.ceil((hi - k * span) / step);
      this.left += hi - lo - (z - a);
      const first = b.at ? lower(b.at, a) : a;
      const count = (b.at ? lower(b.at, z) : z) - first;
      if (count > 0) this.draws.push({ block: b, first, count });
    }
  }

  /** The renderer holds `b`: the page lets its boxes go. */
  took(b: SampleBlock): void {
    b.data = null;
  }

  /** Once a frame drawn: the blocks the renderer may let go. */
  takeGone(): number[] {
    const ids: number[] = [];
    this.gone = this.gone.filter((g) => (++g.frames > GONE_AFTER ? (ids.push(g.id), false) : true));
    return ids;
  }

  private drop(k: number, b: Made): void {
    this.blocks.delete(k);
    this.gone.push({ id: b.id, frames: 0 });
  }

  private readPersons(v: SampleView): void {
    const n = v.colours.length / 3;
    if (this.shown.length < n) {
      this.shown = new Uint8Array(n);
      this.colours = new Uint32Array(n);
    }
    const byte = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 255);
    for (let p = 0; p < n; p++) {
      this.shown[p] = v.shown(p) ? 1 : 0;
      this.colours[p] = (byte(v.colours[p * 3]) | (byte(v.colours[p * 3 + 1]) << 8) | (byte(v.colours[p * 3 + 2]) << 16) | 0xff000000) >>> 0;
    }
  }

  private make(v: SampleView, start: number, step: number): Made {
    const { personId, px, py, pz, yaw, pitch, count } = v.dataset;
    const last = v.list ? v.list.length : count;
    const n = Math.max(0, Math.min(BLOCK_ROWS, Math.ceil((last - start) / step)));
    const data = new Uint32Array(n * BOX_WORDS);
    const f = new Float32Array(data.buffer);
    const at = new Uint16Array(n);
    let m = 0;
    for (let j = 0; j < n; j++) {
      const k = start + j * step;
      const i = v.list ? v.list[k] : k;
      const p = personId ? personId[i] : 0;
      if (!this.shown[p]) continue;
      if (v.keep && !v.keep(i, px[i], py[i], pz[i])) continue;
      const o = m * BOX_WORDS;
      f[o] = px[i];
      f[o + 1] = py[i];
      f[o + 2] = pz[i];
      data[o + 3] = this.colours[p];
      f[o + 4] = yaw ? yaw[i] : 0;
      f[o + 5] = pitch ? pitch[i] : 0;
      at[m++] = j;
    }
    const all = m === n;
    return { id: this.nextId++, gen: this.gen, count: m, data: all ? data : data.slice(0, m * BOX_WORDS), at: all ? null : at.slice(0, m) };
  }

  /**
   * The box nearest to a click among those drawn, `radiusPx` its reach at a depth: over the rows, a slice at a time.
   */
  *nearest(screen: ScreenSpace, click: { x: number; y: number }, radiusPx: (w: number) => number, slice = 262_144): Generator<number, { row: number; point: { x: number; y: number; z: number } } | null, void> {
    const v = this.view;
    if (!v) return null;
    const { personId, px, py, pz } = v.dataset;
    const step = this.step;
    let best: { row: number; pixels: number; depth: number; point: { x: number; y: number; z: number } } | null = null;
    let done = 0;
    for (let k = Math.ceil(v.lo / step) * step; k < v.hi; k += step) {
      if (++done % slice === 0) yield (k - v.lo) / (v.hi - v.lo);
      const i = v.list ? v.list[k] : k;
      if (!this.shown[personId ? personId[i] : 0]) continue;
      const p = projectPoint(screen, px[i], py[i], pz[i]);
      if (!p) continue;
      const pixels = Math.hypot(p.x - click.x, p.y - click.y);
      if (pixels > radiusPx(p.w)) continue;
      if (best && (pixels > best.pixels + 0.5 || (pixels > best.pixels - 0.5 && p.w >= best.depth))) continue;
      if (v.keep && !v.keep(i, px[i], py[i], pz[i])) continue;
      best = { row: i, pixels, depth: p.w, point: { x: px[i], y: py[i], z: pz[i] } };
    }
    return best;
  }
}

function lower(a: Uint16Array, v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}
