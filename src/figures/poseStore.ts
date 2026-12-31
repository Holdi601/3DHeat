/**
 * The poses of figures moved by their own clips (`clipFigure.ts`) in the one texture all renderers read them from:
 * which rows each figure's set has, and what of them is still to be written, a slice a frame. The texture is made
 * when the first figure asks for one. A set not drawn for a while makes room for another; one with no room, or not
 * whole there yet, is not drawn from: its figure keeps its built movement.
 */

import { knownHostMemory } from '../data/hostMemory';
import { cardRoomBeside, currentHeld } from '../data/memory';
import { POSE_ROW, POSE_WORDS, type PoseSet } from './clipFigure';

/**
 * Rows of the pose texture to begin with (half floats, four a texel): 12.6 MB, about 50 heroes with all their abilities,
 * or three of the ones with the most joints. It grows as sets ask for more: in the app by the card's room, in a browser
 * to `BROWSER_ROWS` (50 MB), and never past the renderer's `limit` (`uploader`: its longest texture side).
 */
export const POSE_ROWS = 1024;
export const BROWSER_ROWS = 4096;
export const POSE_TEXELS = POSE_ROW * 3;
/** Bytes a row of the texture. */
export const POSE_ROW_BYTES = POSE_TEXELS * 8;

const inApp = () => typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis;

/**
 * The pose texture's room on the card in the app, bytes, for a texture of `mine` bytes now (`cardRoomBeside`, the one
 * account); null before the card is read: no growth. A browser's: `BROWSER_ROWS`.
 */
export function poseCardRoom(mine: number): number | null {
  return inApp() ? cardRoomBeside(knownHostMemory(), currentHeld(), mine) : BROWSER_ROWS * POSE_ROW_BYTES;
}
/** Pose bytes written in one frame at most. */
export const POSE_BYTES_PER_FRAME = 256 * 1024;
/** A set not drawn for so many frames may make room. */
const IDLE_FRAMES = 600;
const ROW_WORDS = POSE_ROW * POSE_WORDS;

interface Held {
  set: PoseSet;
  row: number;
  /** Rows written so far. */
  sent: number;
  used: number;
}

/** A slice for the renderer: `rows` rows of the texture from `y` on. */
export interface PoseSlice {
  y: number;
  rows: number;
  data: Uint16Array;
}

/** Rows of the texture for people posed as the rows say (`peoplePose.ts`), about two hundred: written each frame they move. */
export const LIVE_ROWS = 16;

interface Slot {
  /** Its first joint in the live rows. */
  at: number;
  used: number;
  /** What its pose was worked out for (`fresh`). */
  key: string;
}

/**
 * Finished poses of people, one each, made anew as the playhead moves: a place in the pose texture a person, kept while
 * they are drawn.
 */
export class LivePoses {
  readonly set: PoseSet = { joints: 0, clips: {}, rows: LIVE_ROWS, data: new Uint16Array(LIVE_ROWS * ROW_WORDS) };
  private stride = 0;
  private free: number[] = [];
  private slots = new Map<object, Map<number, Slot>>();
  private dirty = new Uint8Array(LIVE_ROWS);
  frame = 0;

  /** Everything is written again (another renderer, another place). */
  renew(): void {
    this.dirty.fill(1);
  }

  /** A person's place for `joints` joints; null: all are taken by others drawn now. */
  slot(owner: object, person: number, joints: number): Slot | null {
    if (joints > this.stride) {
      this.stride = Math.ceil(joints / 8) * 8;
      this.slots.clear();
      // The shaders read the pose after a pose too: the last place stays empty.
      const n = Math.floor((LIVE_ROWS * POSE_ROW) / this.stride) - 1;
      this.free = Array.from({ length: n }, (_, i) => (n - 1 - i) * this.stride);
    }
    let of = this.slots.get(owner);
    if (!of) this.slots.set(owner, (of = new Map()));
    let s = of.get(person);
    if (!s) {
      if (!this.free.length) this.sweep();
      const at = this.free.pop();
      if (at === undefined) return null;
      of.set(person, (s = { at, used: 0, key: '' }));
    }
    s.used = this.frame;
    return s;
  }

  /** Places of people not drawn for a while. */
  private sweep(): void {
    for (const [o, of] of this.slots) {
      for (const [p, s] of of)
        if (this.frame - s.used > 30) {
          this.free.push(s.at);
          of.delete(p);
        }
      if (!of.size) this.slots.delete(o);
    }
  }

  /** A place's pose was written. */
  wrote(s: Slot): void {
    const to = Math.floor((s.at + this.stride - 1) / POSE_ROW);
    for (let y = Math.floor(s.at / POSE_ROW); y <= to; y++) this.dirty[y] = 1;
  }

  /** The rows changed since the last frame, neighbours together. */
  *changed(row: number): Generator<PoseSlice, void, void> {
    this.frame++;
    for (let y = 0; y < LIVE_ROWS; y++) {
      if (!this.dirty[y]) continue;
      let to = y;
      while (to < LIVE_ROWS && this.dirty[to]) this.dirty[to++] = 0;
      yield { y: row + y, rows: to - y, data: this.set.data.subarray(y * ROW_WORDS, to * ROW_WORDS) };
      y = to;
    }
  }
}

/** The main view's renderer. */
const MAIN = {};

export class PoseStore {
  /** The people posed as the rows say; their rows are taken when the first is drawn. */
  readonly live = new LivePoses();

  /** Where the live rows' first joint is in the texture; -1: no renderer writes poses, or no room. */
  liveBase(): number {
    if (!this.on) return -1;
    let h = this.held.get(this.live.set);
    if (!h) {
      const row = this.room(LIVE_ROWS);
      if (row < 0) return -1;
      // Never idle: it holds whoever is drawn now. Written by `next` each frame, all of it at first.
      this.held.set(this.live.set, (h = { set: this.live.set, row, sent: LIVE_ROWS, used: Infinity }));
      this.live.renew();
    }
    return h.row * POSE_ROW;
  }

  private readonly held = new Map<PoseSet, Held>();
  private frame = 0;
  private on = false;
  /** The renderers that write poses, each with a texture of its own: the last one's is the one written (the globe, while it is over the main view). */
  private readonly writers: Array<{ who: object; limit: number }> = [];
  /** The most rows the renderer writing the poses takes (its texture's longest side where it grows it). */
  private limit: number;
  /** Whether a slice was handed out: the renderer has made the texture. */
  private made = false;

  constructor(
    private rows = POSE_ROWS,
    private readonly cardRoom: (mine: number) => number | null = poseCardRoom,
  ) {
    this.limit = rows;
  }

  /**
   * A renderer that writes poses starts (true: whatever an earlier one had is written again) or stops. `limit`: the
   * most rows its texture grows to (the card's longest texture side). A store grown past a new renderer's limit starts over at its size.
   * `who`: which renderer; when the last one stops, the one before it goes on, written afresh.
   */
  uploader(on: boolean, limit = POSE_ROWS, who: object = MAIN): void {
    const top = this.writers.at(-1);
    const at = this.writers.findIndex((w) => w.who === who);
    if (at >= 0) this.writers.splice(at, 1);
    // The main view's renderer, made anew under the globe, waits its turn.
    if (on && who === MAIN) this.writers.unshift({ who, limit });
    else if (on) this.writers.push({ who, limit });
    const now = this.writers.at(-1);
    // One that starts or stops under another changes nothing for that one.
    if (now && now === top) return;
    this.on = !!now;
    this.limit = Math.max(1, now?.limit ?? limit);
    this.made = false;
    if (this.rows > this.limit) {
      this.held.clear();
      this.rows = Math.min(POSE_ROWS, this.limit);
    }
    this.resend();
  }

  /** Rows of the texture now. */
  get size(): number {
    return this.rows;
  }

  /** Card bytes of the texture (once the renderer made it): on the card's account (`App.tsx`). */
  get bytes(): number {
    return this.made ? this.rows * POSE_ROW_BYTES : 0;
  }

  /** The renderer made its texture anew and could not take over what the old one held: all of it is written again. */
  resend(): void {
    for (const h of this.held.values()) h.sent = h.set === this.live.set ? LIVE_ROWS : 0;
    this.live.renew();
  }

  /** Whether any figure has poses: the texture is needed. */
  get wanted(): boolean {
    return this.held.size > 0;
  }

  /** Whether `who` is the renderer whose texture is written now. */
  writes(who: object = MAIN): boolean {
    return this.writers.at(-1)?.who === who;
  }

  /** Where a set's first joint is in the texture; -1: not whole there (asked for now). */
  baseOf(set: PoseSet): number {
    if (!this.on) return -1;
    let h = this.held.get(set);
    if (!h) {
      const row = this.room(set.rows);
      if (row < 0) return -1;
      this.held.set(set, (h = { set, row, sent: 0, used: this.frame }));
    }
    h.used = this.frame;
    return h.sent >= set.rows ? h.row * POSE_ROW : -1;
  }

  /** Whether a set has its rows and is still being written (asked for now); false where there is no room for it. */
  coming(set: PoseSet): boolean {
    return this.baseOf(set) < 0 && this.held.has(set);
  }

  /** The figure is gone (its match was unloaded). */
  drop(set: PoseSet): void {
    this.held.delete(set);
  }

  /** A frame's slices for the renderer that writes now (`writes`), `bytes` at most in all (one row at least). */
  *next(bytes = POSE_BYTES_PER_FRAME): Generator<PoseSlice, void, void> {
    this.frame++;
    const live = this.held.get(this.live.set);
    if (live) {
      this.made = true;
      yield* this.live.changed(live.row);
    }
    let left = Math.max(1, Math.floor(bytes / (ROW_WORDS * 2)));
    for (const h of this.held.values()) {
      if (!left) return;
      const rows = Math.min(left, h.set.rows - h.sent);
      if (rows <= 0) continue;
      const y = h.row + h.sent;
      const data = h.set.data.subarray(h.sent * ROW_WORDS, (h.sent + rows) * ROW_WORDS);
      h.sent += rows;
      left -= rows;
      this.made = true;
      yield { y, rows, data };
    }
  }

  /**
   * The first free run of `n` rows: idle sets let go for it, the longest idle first, then the texture grown (the app:
   * doubled within the renderer's limit and the card's room); -1: none.
   */
  private room(n: number): number {
    const idle = [...this.held.values()].filter((h) => this.frame - h.used > IDLE_FRAMES).sort((a, b) => a.used - b.used);
    for (;;) {
      let at = 0;
      for (const h of [...this.held.values()].sort((a, b) => a.row - b.row)) {
        if (h.row - at >= n) break;
        at = h.row + h.set.rows;
      }
      if (this.rows - at >= n) return at;
      const go = idle.shift();
      if (go) {
        this.held.delete(go.set);
        continue;
      }
      if (!this.grow(at + n)) return -1;
    }
  }

  /** The texture doubled until it has `end` rows, within the renderer's limit and the card's room; false: it cannot. */
  private grow(end: number): boolean {
    let rows = this.rows;
    while (rows < end) rows *= 2;
    if (rows > this.limit) return false;
    const room = this.cardRoom(this.bytes);
    if (room === null || rows * POSE_ROW_BYTES > room) return false;
    this.rows = rows;
    return true;
  }
}

export const poseStore = new PoseStore();
