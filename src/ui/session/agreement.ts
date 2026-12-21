/** The question about sharing game assets, asked and answered (`ShareAgreement.tsx` shows it). */

import { create } from 'zustand';
import type { CatalogEntry } from '../../session/assets';

interface Ask {
  items: CatalogEntry[];
  resolve: (yes: boolean) => void;
}

export const useAgreementAsk = create<{ ask: Ask | null }>(() => ({ ask: null }));

/** Asks the host about these items; true when the host ticked that it holds the rights and pressed Share. */
export function askAgreement(items: CatalogEntry[]): Promise<boolean> {
  return new Promise((resolve) => {
    useAgreementAsk.getState().ask?.resolve(false);
    useAgreementAsk.setState({ ask: { items, resolve } });
  });
}

export function answerAgreement(yes: boolean): void {
  const ask = useAgreementAsk.getState().ask;
  useAgreementAsk.setState({ ask: null });
  ask?.resolve(yes);
}

/** The items by game, in their order: each game's with their size in all. */
export function itemsByGame<T extends { game: string }>(items: T[], bytes: (i: T) => number): { game: string; items: T[]; size: number }[] {
  const by = new Map<string, T[]>();
  for (const i of items) by.set(i.game, [...(by.get(i.game) ?? []), i]);
  return [...by].map(([game, list]) => ({ game, items: list, size: list.reduce((a, i) => a + bytes(i), 0) }));
}
