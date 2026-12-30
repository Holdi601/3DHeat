/**
 * The near-miss settings (docs/near-misses.md): the map heat's (on, where, how close, what counted), the unit heat
 * map's (hits, misses or both, and the distance range) and the replay's marks.
 */

import { create } from 'zustand';
import type { MissCount, MissPlace, MissShow } from '../nearmiss/place';

export type UnitShow = 'hits' | 'misses' | 'both';

export interface NearMissState {
  /** The map heat shows near misses (off: all rows as always). */
  on: boolean;
  place: MissPlace;
  /** Closer than this (m); null: the game's own "near". */
  closer: number | null;
  count: MissCount;
  show: MissShow;
  bystanders: boolean;
  /** The unit heat map. */
  unitShow: UnitShow;
  /** The unit heat map's distance range (m); null: the game's near to its far limit... all written. */
  unitRange: [number, number] | null;
  /** The summary's grouping on the Analyse page. */
  groupBy: 'weapon' | 'band' | 'shooter' | 'vehicle';
  /** The replay draws near misses (a line from the shooter, a mark at the closest point). */
  matchMarks: boolean;
  set: (p: Partial<Omit<NearMissState, 'set'>>) => void;
}

export const useNearMiss = create<NearMissState>((set) => ({
  on: false,
  place: 'target',
  closer: null,
  count: 'situations',
  show: 'misses',
  bystanders: true,
  unitShow: 'hits',
  unitRange: null,
  groupBy: 'band',
  matchMarks: false,
  set: (p) => set(p),
}));
