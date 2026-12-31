/**
 * Ask in the docks (DESIGN.md: Ask is a rail entry below Views): shown in the page's place beside the view, in place
 * of the open page, until a page's button is pressed again. The classic layout keeps its window (`AskWindow`).
 */

import { create } from 'zustand';
import { useShell } from '../shell/shellStore';

export const useAskShown = create<{ shown: boolean }>(() => ({ shown: false }));

/** Ask in the page's place, or the page back. */
export function showAsk(on = true): void {
  useAskShown.setState({ shown: on });
  if (!on) return;
  useShell.setState({ pageAsked: true });
  const s = useShell.getState();
  if (s.pageHidden) s.setPageHidden(false);
}
