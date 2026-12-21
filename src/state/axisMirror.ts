/**
 * "Invert world axis" (`CameraSettings.mirror`), one choice per game: a
 * user's own table of a left-handed world keeps its inverted axis while every
 * game here is drawn the right way round by itself (`data/frames.ts`).
 *
 * It was one choice for everything, kept under `heat3d.mirror`. That is
 * dropped once: what it was mostly on for (Rainbow Six, Forza, Reforger)
 * comes out right without it now, and left on it would turn them back.
 */

import { gameOfKind } from '../data/gameIds';

export interface AxisMirror {
  x: boolean;
  y: boolean;
  z: boolean;
}

const KEY = 'heat3d.mirror.games';
const OLD_KEY = 'heat3d.mirror';
/** Tables that name no game share one choice. */
export const NO_GAME = 'other';

const OFF: AxisMirror = { x: false, y: false, z: false };
const read = (v: unknown): AxisMirror => {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<AxisMirror>;
  return { x: !!o.x, y: !!o.y, z: !!o.z };
};
const any = (m: AxisMirror) => m.x || m.y || m.z;

function all(): Record<string, AxisMirror> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).map(([k, m]) => [k, read(m)]));
  } catch {
    // No storage, or something unreadable in it: nothing inverted.
  }
  return {};
}

/** The key a game's choice is kept under. */
export const mirrorKey = (game: string | null | undefined): string => (game ? (gameOfKind(game) ?? game.toLowerCase()) : NO_GAME);

/** The axes this viewer has inverted for a game. */
export function savedMirror(game: string): AxisMirror {
  return all()[game] ?? { ...OFF };
}

export function saveMirror(game: string, m: AxisMirror): void {
  try {
    const next = all();
    if (any(m)) next[game] = read(m);
    else delete next[game];
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private windows and blocked storage: the choice lasts this session only.
  }
}

/** Drops the one choice for every game; whether an axis was inverted by it, so the user is told. */
export function dropOldMirror(): boolean {
  try {
    const old = localStorage.getItem(OLD_KEY);
    if (old === null) return false;
    localStorage.removeItem(OLD_KEY);
    return any(read(JSON.parse(old)));
  } catch {
    return false;
  }
}
