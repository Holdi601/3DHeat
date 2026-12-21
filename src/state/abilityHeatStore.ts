/**
 * The heat of abilities as it is shown: the choice made, and the casts' dataset standing in for the loaded one
 * (`match/abilityHeat.ts`). It goes back by itself where the heroes' own rows are needed: in the replay, on another
 * tab, and when something else is loaded.
 */

import { create } from 'zustand';
import { castDataset, castsOf, chosen, type CastChoice, type Place } from '../match/abilityHeat';
import { useStore } from './store';
import type { Dataset, FilterSpec } from './types';

interface Standing {
  loaded: Dataset;
  shown: Dataset;
  filters: FilterSpec[];
}

interface AbilityHeatState {
  choice: CastChoice;
  place: Place;
  standing: Standing | null;
  /** Of the casts chosen: shown, and left out for want of a point. */
  count: number;
  without: number;
  show: (choice: CastChoice, place: Place) => void;
  back: () => void;
}

export const ANY: CastChoice = { ability: '', person: -1, hit: 'any' };

export const useAbilityHeat = create<AbilityHeatState>((set, get) => ({
  choice: ANY,
  place: 'landed',
  standing: null,
  count: 0,
  without: 0,
  show: (choice, place) => {
    const s = useStore.getState();
    const was = get().standing;
    const mine = !!was && s.dataset === was.shown;
    const loaded = mine ? was.loaded : s.dataset;
    if (!loaded) return;
    const { data, without } = castDataset(loaded, chosen(castsOf(loaded), choice), place);
    const next = { choice, place, count: data.count, without };
    // Nothing to show: the loaded data stays, and the panel says why.
    if (!data.count) {
      get().back();
      set(next);
      return;
    }
    set({ ...next, standing: { loaded, shown: data, filters: mine ? was.filters : s.filters } });
    useStore.setState({ dataset: data, filters: [], ...(s.mode === 'team' ? { mode: 'heat-simple' as const } : {}) });
  },
  back: () => {
    const was = get().standing;
    if (!was) return;
    set({ standing: null, count: 0, without: 0 });
    if (useStore.getState().dataset === was.shown) useStore.setState({ dataset: was.loaded, filters: was.filters });
  },
}));

/** Puts the loaded data back where the casts alone must not stand in for it. `heat`: the heat map's own tab is open. */
export function keepAbilityHeat(heat: boolean): void {
  const { standing, back } = useAbilityHeat.getState();
  if (!standing) return;
  const s = useStore.getState();
  if (s.dataset !== standing.shown) useAbilityHeat.setState({ standing: null, count: 0, without: 0 });
  else if (!heat || s.mode === 'team') back();
}
