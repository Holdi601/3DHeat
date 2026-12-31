/**
 * Who "you" are in the data (DESIGN.md R3-2): the recording player where the file names one, else the player
 * marked "This is me" on a card, kept per game on this machine only: in this browser, and in the user's own Library
 * catalogue where one runs here (library/me.ts), which tells the own result of a match by it. Never part of a
 * session or a saved view: no session message carries the names.
 */

import { create } from 'zustand';

const KEY = 'heat3d.me';

function read(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function write(v: Record<string, string>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // A browser without storage keeps it for this visit.
  }
}

export interface MeState {
  /** The player marked "This is me", by game ('' where the data names no game). */
  byGame: Record<string, string>;
  /** The recording player the open file names, where it does. */
  recorded: string | null;
  setMine: (game: string, name: string | null) => void;
  setRecorded: (name: string | null) => void;
}

export const useMe = create<MeState>((set, get) => ({
  byGame: typeof localStorage === 'undefined' ? {} : read(),
  recorded: null,
  setMine: (game, name) => {
    const byGame = { ...get().byGame };
    if (name) byGame[game] = name;
    else delete byGame[game];
    write(byGame);
    set({ byGame });
  },
  setRecorded: (recorded) => set({ recorded }),
}));

/** The game a dataset says it is of, as the key the names are kept under. */
export const meGame = (d: { axes?: { game?: string } } | null | undefined): string => d?.axes?.game ?? '';

/** Who "you" are in a game: the file's recording player first, else the one marked. */
export const meIn = (s: Pick<MeState, 'byGame' | 'recorded'>, game: string): string | null => s.recorded ?? s.byGame[game] ?? null;

/** Whether "you" were named by the file (then the card's "This is me" is not offered). */
export const meRecorded = (s: Pick<MeState, 'recorded'>): boolean => !!s.recorded;
