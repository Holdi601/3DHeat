/**
 * The poses of figures moved by their own clips (`clipFigure.ts`) in the one texture all renderers read them from:
 * which rows each figure's set has, and what of them is still to be written, a slice a frame. The texture is made
 * when the first figure asks for one. A set not drawn for a while makes room for another; one with no room, or not
 * whole there yet, is not drawn from: its figure keeps its built movement.
 */

import { POSE_ROW, POSE_WORDS, type PoseSet } from './clipFigure';

/** Rows of the pose texture (half floats, four a texel): 12.6 MB, about 50 heroes with all their abilities. */
export const POSE_ROWS = 1024;
export const POSE_TEXELS = POSE_ROW * 3;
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

  constructor(private readonly rows = POSE_ROWS) {}

  /** A renderer that writes poses starts (true: whatever an earlier one had is written again) or stops. */
  uploader(on: boolean): void {
    this.on = on;
    for (const h of this.held.values()) h.sent = 0;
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
      yield { y, rows, data };
    }
  }

  /** The first free run of `n` rows, idle sets let go for it, the longest idle first; -1: none. */
  private room(n: number): number {
    if (n > this.rows) return -1;
    const idle = [...this.held.values()].filter((h) => this.frame - h.used > IDLE_FRAMES).sort((a, b) => a.used - b.used);
    for (;;) {
      let at = 0;
      for (const h of [...this.held.values()].sort((a, b) => a.row - b.row)) {
        if (h.row - at >= n) break;
        at = h.row + h.set.rows;
      }
      if (this.rows - at >= n) return at;
      const go = idle.shift();
      if (!go) return -1;
      this.held.delete(go.set);
    }
  }
}

export const poseStore = new PoseStore();
