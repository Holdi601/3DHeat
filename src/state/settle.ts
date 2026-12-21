/**
 * Old pages let go. React keeps each part of the page twice: as it is, and as it was before its last change, with
 * everything that one read (its values, its handlers and what they close over). A part that shows an unloaded match
 * for the last time and then draws nothing never changes again, so its earlier copy held the match, its level and all
 * that was worked out from them for as long as the page was open.
 *
 * So once another match or level is there, or none, every part that reads the store is drawn a second time, a moment
 * later and between frames: both copies are then of what is loaded now. `useStore` reads the context, so a part
 * needs nothing of its own for it.
 *
 * What outlives a render has to look after itself: a listener, a timer or a callback made inside a component keeps
 * all that component saw when it was made. Those are made outside it, or again with `useSettled()` among their
 * dependencies. `tools/check-unload.mjs` finds the ones that are not.
 */
import { createContext, createElement, startTransition, useContext, useEffect, useState, type ReactNode } from 'react';

/** Counts up when the page is drawn again to let go; its number means nothing else. */
export const SettleContext = createContext(0);

/** Changes a moment after another match or level is there, or none: for effects whose listeners see the component's values. */
export const useSettled = (): number => useContext(SettleContext);

/** What the settling follows: a zustand store with the match and the level. */
interface Followed<D> {
  subscribe(fn: (s: { dataset: D; level: unknown }, prev: { dataset: D; level: unknown }) => void): () => void;
}
/** Whether `next` is only more of the match `prev` was (a live one, new every second): nothing to let go for. */
type SameMatch<D> = (prev: D, next: D) => boolean;

/** After the last change of match or level, in ms: past the load's own work, and once for a run of changes. */
const SETTLE_MS = 800;

/** Calls `settle` a moment after the match or the level last changed. Returns the way to stop. */
export function followChanges<D>(store: Followed<D>, same: SameMatch<D>, settle: () => void, ms = SETTLE_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const off = store.subscribe((s, prev) => {
    if (s.level === prev.level && (s.dataset === prev.dataset || same(prev.dataset, s.dataset))) return;
    clearTimeout(timer);
    timer = setTimeout(settle, ms);
  });
  return () => {
    clearTimeout(timer);
    off();
  };
}

/** Around the whole page. */
export function Settle<D>({ store, same, children }: { store: Followed<D>; same: SameMatch<D>; children: ReactNode }) {
  const [n, setN] = useState(0);
  // As a transition: React draws it in slices between frames, and anything the user does goes first.
  useEffect(() => followChanges(store, same, () => startTransition(() => setN((v) => v + 1))), [store, same]);
  return createElement(SettleContext.Provider, { value: n }, children);
}
