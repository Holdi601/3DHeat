/**
 * What the loaded matches changed in their level (`world/levelChanges.ts`):
 * each `.3dheat`'s `level` member, read in a worker when its match is first
 * shown on its own. Whether it is drawn is the viewer's choice, kept in this
 * browser.
 */

import { create } from 'zustand';
import { isContainer } from '../data/container';
import type { LevelChanges } from '../world/levelChanges';
import { askObjectives } from './objectivesLazy';

export interface LevelDamageState {
  on: boolean;
  /** The loaded containers' matches: any of them may have changes to show. */
  matches: readonly { match: string }[];
  /** What was read of them, by match; null for a match whose file says nothing of its level. */
  docs: Readonly<Record<string, LevelChanges | null>>;
  /** Whether the level drawn has its struck parts on their own (`LevelDamage.active`): else only what was put on it shows. */
  cut: boolean;
  /** The match shown, for the panel. */
  shown: string | null;
  /** Its time minus the playhead's. */
  offset: number;
  setOn: (on: boolean) => void;
}

const KEY = '3dheat.levelDamage';

function savedOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
}

export const useLevelDamage = create<LevelDamageState>((set) => ({
  on: savedOn(),
  matches: [],
  docs: {},
  cut: false,
  shown: null,
  offset: 0,
  setOn: (on) => {
    set({ on });
    try {
      localStorage.setItem(KEY, on ? '1' : '0');
    } catch {
      // The choice lasts this session only.
    }
  },
}));

let files = new Map<string, File>();

/** Takes over from the last load: `list` are the files loaded. */
export function registerLevelChanges(list: readonly File[]): void {
  files = new Map();
  for (const f of list) if (isContainer(f.name)) files.set(f.name.replace(/\.3dheat$/i, ''), f);
  useLevelDamage.setState({ matches: [...files.keys()].map((match) => ({ match })), docs: {}, cut: false, shown: null });
}

/** A match is shown: its changes, read once. */
export function wantLevelChanges(match: string): void {
  const file = files.get(match);
  if (!file) return;
  files.delete(match);
  const mine = files;
  void askObjectives({ kind: 'level', file, match }).then((r) => {
    if (files === mine) useLevelDamage.setState((s) => ({ docs: { ...s.docs, [match]: r.level ?? null } }));
  });
}
