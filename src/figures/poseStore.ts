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
 * Rows of the pose texture (half floats, four a texel): 12.6 MB, about 50 heroes with all their abilities. A browser's
 * renderers keep it at that; the app's viewport grows it (`uploader`'s `limit`) as sets ask for more, by the card's room.
 */
export const POSE_ROWS = 1024;
export const POSE_TEXELS = POSE_ROW * 3;
/** Bytes a row of the texture. */
export const POSE_ROW_BYTES = POSE_TEXELS * 8;

const inApp = () => typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis;

/**
 * The pose texture's room on the card in the app, bytes, for a texture of `mine` bytes now (`cardRoomBeside`, the one
 * account); null in a browser or before the card is read: no growth.
 */
export function poseCardRoom(mine: number): number | null {
  return inApp() ? cardRoomBeside(knownHostMemory(), currentHeld(), mine) : null;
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

export class PoseStore {
  private readonly held = new Map<PoseSet, Held>();
  private frame = 0;
  private on = false;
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
   * most rows its texture grows to (the app's viewport: the card's longest texture side); a browser's renderers keep
   * `POSE_ROWS`. A store grown past a new renderer's limit starts over at its size.
   */
  uploader(on: boolean, limit = POSE_ROWS): void {
    this.on = on;
    this.limit = Math.max(1, limit);
    this.made = false;
    if (this.rows > this.limit) {
      this.held.clear();
      this.rows = Math.min(POSE_ROWS, this.limit);
    }
    for (const h of this.held.values()) h.sent = 0;
  }

  /** Rows of the texture now. */
  get size(): number {
    return this.rows;
  }

  /** Card bytes of the texture (once the renderer made it): on the card's account (`App.tsx`). */
  get bytes(): number {
    return this.made ? this.rows * POSE_ROW_BYTES : 0;
  }

  /** Whether any figure has poses: the texture is needed. */
  get wanted(): boolean {
    return this.held.size > 0;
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

  /** The figure is gone (its match was unloaded). */
  drop(set: PoseSet): void {
    this.held.delete(set);
  }

  /** A frame's slices, `bytes` at most in all (one row at least). */
  *next(bytes = POSE_BYTES_PER_FRAME): Generator<PoseSlice, void, void> {
    this.frame++;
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
