/**
 * "Level detail": how fine a level's placed things are drawn (its trees, island tiles, rocks and buildings, the
 * instanced kinds of `plants.ts`, each with the game's own levels of detail). Each viewer's own, kept per browser
 * and never part of a session's shared view: every member's hardware decides for itself.
 *
 * - `auto` (the default): the game's own distances, shrunk while frames run late (down to a quarter), a step a
 *   frame (`LevelGovernor`), and back up to them while there is room;
 * - `full`: as the game draws it: each kind's shape by the game's own distances, never shrunk, and the finest shape
 *   of a kind the game gives no distances (the slowest). Not the finest shape everywhere: on a War Thunder town that
 *   was 35M triangles in view drawn by every structure pass (p99 30 ms), the game's own distances 7.7M (11.6 ms);
 * - `simple`: the coarsest shape of everything (the fastest, a plain view).
 */

import { create } from 'zustand';

export type LevelDetail = 'auto' | 'full' | 'simple';
export const LEVEL_DETAILS: readonly LevelDetail[] = ['auto', 'full', 'simple'];

const KEY = 'heat3d.levelDetail';

function saved(): LevelDetail {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'full' || v === 'simple' || v === 'auto' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

interface LevelDetailState {
  detail: LevelDetail;
  set: (d: LevelDetail) => void;
}

export const useLevelDetail = create<LevelDetailState>((set) => ({
  detail: saved(),
  set: (detail) => {
    try {
      localStorage.setItem(KEY, detail);
    } catch {
      // Blocked storage: this visit only.
    }
    set({ detail });
  },
}));

/** The automatic detail's range: a quarter of the game's distances while frames run late, at most the game's own. */
export const LEVEL_BIAS_MIN = 0.25;
export const LEVEL_BIAS_MAX = 1;
/** Frames longer than this (ms, smoothed) shrink the distances; frames, or their work, shorter than `LEVEL_ROOM_MS` stretch them. */
export const LEVEL_LATE_MS = 18;
export const LEVEL_ROOM_MS = 12;

/** A frame counts at most this long (ms): one hitch (a load, a tab switch) is no reason to draw the trees coarser. */
export const LEVEL_HITCH_MS = 28;
/** Without the graphics card's own times: frames on time in a row before a finer step is tried, how long a try is watched, and how long a step that was too much is remembered. */
const TRY_FRAMES = 60;
const WATCH_FRAMES = 90;
const FORGET_FRAMES = 3600;

/**
 * The automatic detail's bias, a step a frame: down 10 % while frames run late, up 2 % while they have room. Down fast
 * and up slowly, so a late patch is left quickly and the detail creeps back without swinging about the budget.
 *
 * A display holds the frames at its own pace (60 Hz: 16.7 ms, however little there was to do), so their length alone
 * never says that there is room: until 2026-12-31 one hitch while a level loaded left it at a quarter of the game's
 * distances for good on such a display, trees next to the camera as crossed pictures. The room is read from the
 * frame's work instead, the page's and the graphics card's. Where the card's is not known (WebGL2) a slightly finer
 * step is tried now and then, and one that made frames late is not tried again for a minute.
 */
export class LevelGovernor {
  /** 1: the game's own distances. */
  bias = LEVEL_BIAS_MAX;
  private frame = 16;
  private work = 16;
  private calm = 0;
  private tried = Infinity;
  private tooMuch = Infinity;
  private since = 0;

  /** The frames are on time and their measured work leaves room; false where the card's is not known. */
  room = false;

  /** A frame of `frameMs`; `cpuMs` and `gpuMs` what the page and the card worked for one (null: not known). */
  step(frameMs: number, cpuMs: number, gpuMs: number | null): number {
    if (!Number.isFinite(frameMs) || !Number.isFinite(cpuMs)) return this.bias;
    this.frame += (Math.min(LEVEL_HITCH_MS, frameMs) - this.frame) * 0.1;
    this.work += (Math.min(LEVEL_HITCH_MS, Math.max(cpuMs, gpuMs ?? 0)) - this.work) * 0.1;
    this.tried++;
    if (++this.since > FORGET_FRAMES) this.tooMuch = Infinity;
    this.room = gpuMs !== null && this.frame <= LEVEL_LATE_MS && this.work < LEVEL_ROOM_MS;
    if (this.frame > LEVEL_LATE_MS) {
      if (this.tried < WATCH_FRAMES) {
        this.tooMuch = this.bias;
        this.since = 0;
        this.tried = Infinity;
      }
      this.calm = 0;
      this.bias = Math.max(LEVEL_BIAS_MIN, this.bias * 0.9);
    } else if (this.frame < LEVEL_ROOM_MS || this.room) {
      this.bias = Math.min(LEVEL_BIAS_MAX, this.bias * 1.02);
    } else if (gpuMs === null && this.work < LEVEL_ROOM_MS && this.bias < LEVEL_BIAS_MAX && ++this.calm >= TRY_FRAMES) {
      this.calm = 0;
      const next = Math.min(LEVEL_BIAS_MAX, this.bias * 1.1);
      if (next < this.tooMuch * 0.99) {
        this.bias = next;
        this.tried = 0;
      }
    }
    return this.bias;
  }
}

/** The bias a frame draws with (`PlantView.bias`): Full as the game (`PlantPlan.plan`), Simplified the coarsest, else `auto`. */
export function levelBias(detail: LevelDetail, auto: number): number {
  return detail === 'full' ? Infinity : detail === 'simple' ? 0 : auto;
}
