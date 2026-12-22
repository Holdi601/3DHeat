/**
 * "Level detail": how fine a level's placed things are drawn (its trees, island tiles, rocks and buildings, the
 * instanced kinds of `plants.ts`, each with the game's own levels of detail). Each viewer's own, kept per browser
 * and never part of a session's shared view: every member's hardware decides for itself.
 *
 * - `auto` (the default): the game's own distances, shrunk while frames run late (down to a quarter), a step a
 *   frame (`governLevelBias`), and back up to them while frames have room;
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
/** Frames longer than this (ms, smoothed) shrink the distances; shorter than `LEVEL_ROOM_MS` stretch them. */
export const LEVEL_LATE_MS = 18;
export const LEVEL_ROOM_MS = 12;

/**
 * The automatic detail's next bias from the smoothed frame time: down 10 % a frame while frames run late, up 2 % a
 * frame while they have room, held in between (a 60 Hz display's 16.7 ms frames hold it where it is). Down fast and
 * up slowly, so a late patch is left quickly and the detail creeps back without swinging about the budget.
 */
export function governLevelBias(bias: number, frameMs: number): number {
  const b = Number.isFinite(bias) && bias > 0 ? bias : 1;
  if (frameMs > LEVEL_LATE_MS) return Math.max(LEVEL_BIAS_MIN, b * 0.9);
  if (frameMs < LEVEL_ROOM_MS) return Math.min(LEVEL_BIAS_MAX, b * 1.02);
  return b;
}

/** The bias a frame draws with (`PlantView.bias`): Full as the game (`PlantPlan.plan`), Simplified the coarsest, else `auto`. */
export function levelBias(detail: LevelDetail, auto: number): number {
  return detail === 'full' ? Infinity : detail === 'simple' ? 0 : auto;
}
