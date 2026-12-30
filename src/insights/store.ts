/**
 * The last insight report and the work towards the next. Kept out of the
 * panel so a later narrator, the caster or the command layer reads the same.
 */

import { create } from 'zustand';
import type { FilterSpec, ViewMode } from '../state/types';
import type { SearchProgress } from './run';
import type { InsightReport } from './types';

/** Where the user was before a finding was shown: what "Back to my view" goes back to, beside the filters. */
export interface ViewBefore {
  camera: { position: { x: number; y: number; z: number }; forward: { x: number; y: number; z: number } };
  mode: ViewMode;
  playhead: number;
  session: number;
}

export interface InsightsState {
  report: InsightReport | null;
  /** The data and scope the report was counted on (dataset id + scope key). */
  key: string | null;
  running: boolean;
  /** Findings of a search still going on: the list so far. */
  partial: boolean;
  progress: SearchProgress | null;
  /** The filters changed while it ran, and it began again. */
  restarted: boolean;
  error: string | null;
  selected: string | null;
  /** The filters from before the first insight was shown; null when none is shown. */
  before: FilterSpec[] | null;
  /** The whole view from then 's camera, time and mode, where there is an engine. */
  beforeView: ViewBefore | null;
  /** The findings' numbers drawn at their places. */
  marks: boolean;
  set: (p: Partial<Omit<InsightsState, 'set'>>) => void;
}

/**
 * What a click on a row's title leaves open: the row, or nothing when it was
 * the open one - the title opens and closes it, as a disclosure does.
 */
export function toggledSelection(selected: string | null, id: string): string | null {
  return selected === id ? null : id;
}

export const useInsights = create<InsightsState>((set) => ({
  report: null,
  key: null,
  running: false,
  partial: false,
  progress: null,
  restarted: false,
  error: null,
  selected: null,
  before: null,
  beforeView: null,
  marks: true,
  set: (p) => set(p),
}));
