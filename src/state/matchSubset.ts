import { create } from 'zustand';
import { DEFAULT_CHOICE, type SubsetChoice } from '../data/wholeMatches';
import { useStore } from './store';
import type { Dataset } from './types';

/**
 * Whole matches (`data/wholeMatches.ts`): how a pick too big for memory is
 * made to fit, which matches it keeps, and - once loaded - what part of the
 * pick the data is, for every panel that sums matches up to say so.
 *
 * `mode` and `choice` are the view sync's (`session/viewSlices.ts`): a host's
 * choice of matches reaches the members, who pick the same matches by name
 * from their own copy of the files.
 */
export type FitMode = 'auto' | 'whole' | 'stride';

export interface LoadedSubset {
  /** Matches loaded, of `total` picked. */
  loaded: number;
  total: number;
  ids: string[];
  order: SubsetChoice['order'];
  /** Matches that fit when it was loaded: more fitting later is memory freed up. */
  fitAtLoad: number;
  /** The containers or tables of every match picked: for analyses that read all of them cheaply (mass analysis). */
  allFiles: File[];
  /** The data it describes (`dataKey`): another load in its place makes it stale (`useSubsetNow`). */
  key: string;
}

export interface WholeOffer {
  /** Matches that fit now, whole, in the order chosen; more than `loaded` once memory freed up. */
  fit: number;
  /** Loads as many as fit now. */
  loadMore: (() => void) | null;
  /** Shows the choice of matches in the data panel. */
  change: (() => void) | null;
}

interface SubsetState {
  /** `auto`: whole matches when the pick would need a stride, else everything. */
  mode: FitMode;
  choice: SubsetChoice;
  /** What the data loaded is, when it is some of the pick's matches; null when it is all of them. */
  loaded: LoadedSubset | null;
  offer: WholeOffer | null;
  setMode: (mode: FitMode) => void;
  patchChoice: (p: Partial<SubsetChoice>) => void;
}

export const useMatchSubset = create<SubsetState>((set) => ({
  mode: 'auto',
  choice: DEFAULT_CHOICE,
  loaded: null,
  offer: null,
  setMode: (mode) => set({ mode }),
  patchChoice: (p) => set((s) => ({ choice: { ...s.choice, ...p } })),
}));

/** The same outside of a component. */
export function subsetNow(): LoadedSubset | null {
  const { loaded } = useMatchSubset.getState();
  const { dataset } = useStore.getState();
  return loaded && dataset && loaded.key === dataKey(dataset) ? loaded : null;
}

/** The subset the data on screen is, if it is one: null after any other load took its place. */
export function useSubsetNow(): LoadedSubset | null {
  const loaded = useMatchSubset((s) => s.loaded);
  const dataset = useStore((s) => s.dataset);
  return loaded && dataset && loaded.key === dataKey(dataset) ? loaded : null;
}

/**
 * What data a dataset is, through the copies the store makes of it (teams lined
 * up, units put on the ground): its rows and its matches.
 */
export function dataKey(d: Pick<Dataset, 'count' | 'sessionLabels'>): string {
  const s = d.sessionLabels;
  return `${d.count}|${s.length}|${s[0] ?? ''}|${s[s.length - 1] ?? ''}`;
}
