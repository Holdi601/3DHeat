/**
 * "Level detail": how fine a level's placed things are drawn (its trees, island tiles, rocks and buildings, the
 * instanced kinds of `plants.ts`, each with the game's own levels of detail). Each viewer's own, kept per browser
 * and never part of a session's shared view: every member's hardware decides for itself.
 *
 * - `auto` (the default): the game's own distances near the camera, stretched while frames have room (up to twice
 *   as far) and shrunk while they run late (down to a quarter), a step a frame (`governLevelBias`);
 * - `full`: the finest shape of everything drawn, wherever it is (the slowest);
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

/** The automatic detail's range: a quarter of the game's distances while frames run late, twice them with room. */
export const LEVEL_BIAS_MIN = 0.25;
export const LEVEL_BIAS_MAX = 2;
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

/** The bias a frame draws with (`PlantView.bias`): Full the finest everywhere, Simplified the coarsest, else `auto`. */
export function levelBias(detail: LevelDetail, auto: number): number {
  return detail === 'full' ? Infinity : detail === 'simple' ? 0 : auto;
}
