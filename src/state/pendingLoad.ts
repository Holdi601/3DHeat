import { create } from 'zustand';
import type { PurposeOffer } from '../data/purpose';

/**
 * A pick waiting to be loaded, as the load card in the middle of the view shows
 * it (`ui/panels/LoadCard.tsx`): what was detected and the one action, Load.
 *
 * The Source panel owns the pick - the preview, the mapping, the fit check -
 * and publishes this summary of it with the actions that act on it, so the card
 * can stand where the eye is after a pick without the panel's controls.
 */
export interface PendingLoad {
  /** The selection as the panel names it (`describeSelection`). */
  name: string;
  /** Tables to read. */
  files: number;
  /** Matches Load loads: containers picked (else tables), or the whole matches chosen. */
  matches: number;
  /** Matches picked, where Load loads only some of them (whole matches); null when it loads all. */
  matchesOf?: number | null;
  /** The files Load reads (the chosen matches' files with whole matches). */
  bytes: number;
  /** Rows Load loads (the chosen matches', after a pre-filter and a stride); null while they are counted. */
  rows: number | null;
  /** The game, as the files name it (a container's manifest, a table's hints); null when they do not. */
  game: string | null;
  /** The map or theatre the files name; null when they do not. */
  map: string | null;
  /**
   * How the columns were found: `ok` from the file's own reading instructions
   * or an unambiguous guess, `unsure` when the guess wants a look, `bad` when
   * no position could be mapped.
   */
  columns: 'ok' | 'unsure' | 'bad' | null;
  /** The memory check's verdict; null until the rows are counted. */
  verdict: 'fits' | 'tight' | 'too-big' | null;
  /** One row in `stride` is read. */
  stride: number;
  /** Whole matches (`data/wholeMatches.ts`): some matches with every row, instead of a stride; null when not on offer. */
  whole?: PendingWhole | null;
  /** The load's projected time (`estimateLoadSeconds`); null until the rows are counted. */
  seconds: number | null;
  canLoad: boolean;
  /** What the pick can be loaded for (`data/purpose.ts`): the card asks which. */
  purposes?: PurposeOffer[];
  /** The purpose chosen reads only the hits, in the Vehicles tab's analysis: the row checks do not apply. */
  hits?: boolean;
  /** The pick's maps with their match counts, for "only one map?" when it is still too much. */
  maps?: [string, number][];
}

export interface PendingWhole {
  /** Whole matches are what Load loads (else every `stride`th row of all). */
  on: boolean;
  /** Everything would need a stride, and at least one whole match fits. */
  recommended: boolean;
  /** Matches Load loads while `on`. */
  count: number;
  total: number;
  /** Matches that fit whole, in the order chosen. */
  fit: number;
  /** Bytes all of it needs, and the budget it is held to. */
  need: number;
  budget: number;
  /** The stride all of it would need. */
  stride: number;
  order: 'newest' | 'oldest' | 'random' | 'hand';
}

interface PendingState {
  pending: PendingLoad | null;
  /** Load the pick, as the panel's own Load button does. */
  go: (() => void) | null;
  /** Set the pick aside without loading it. */
  dismiss: (() => void) | null;
}

export const usePendingLoad = create<PendingState>(() => ({ pending: null, go: null, dismiss: null }));

export function setPendingLoad(pending: PendingLoad | null, go: (() => void) | null = null, dismiss: (() => void) | null = null): void {
  usePendingLoad.setState({ pending, go: pending ? go : null, dismiss: pending ? dismiss : null });
}
