/** The question about sharing game assets, asked and answered (`ShareAgreement.tsx` shows it). */

import { create } from 'zustand';
import type { CatalogEntry } from '../../session/assets';

interface Ask {
  items: CatalogEntry[];
  /** The places of the items that may go out; false for "Don't share". */
  resolve: (yes: string[] | false) => void;
}

export const useAgreementAsk = create<{ ask: Ask | null }>(() => ({ ask: null }));

/** Asks the host about these items: the places of those it may and wants to share, or false. */
export function askAgreement(items: CatalogEntry[]): Promise<string[] | false> {
  return new Promise((resolve) => {
    useAgreementAsk.getState().ask?.resolve(false);
    useAgreementAsk.setState({ ask: { items, resolve } });
  });
}

export function answerAgreement(yes: string[] | false): void {
  const ask = useAgreementAsk.getState().ask;
  useAgreementAsk.setState({ ask: null });
  ask?.resolve(yes);
}
