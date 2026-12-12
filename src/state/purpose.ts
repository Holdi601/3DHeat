import { create } from 'zustand';
import type { PurposeId } from '../data/purpose';

/**
 * What the user wants to see (`data/purpose.ts`): the purpose the next load
 * is for, chosen on the load card, and the purpose the data on screen was
 * loaded for, which the switch offers the others against.
 */
interface PurposeState {
  /** The purpose of the pick waiting on the load card (and of the next load). */
  chosen: PurposeId;
  /** The purpose of the rows loaded now; null when none were loaded through it. */
  shown: PurposeId | null;
  set: (p: Partial<Omit<PurposeState, 'set'>>) => void;
}

export const usePurpose = create<PurposeState>((set) => ({
  chosen: 'everything',
  shown: null,
  set: (p) => set(p),
}));
