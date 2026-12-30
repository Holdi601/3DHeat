/**
 * What the view leaves out for want of room, for the line that says so (`NotDrawnNote`): never silently. In the app
 * only the graphics card or the memory limits a picture; a browser keeps fixed limits, and tells them the same way.
 */

import { create } from 'zustand';

/** What may be left out. */
export type LeftOutKind = 'hitMarks' | 'fires' | 'trails' | 'samples' | 'views' | 'marks' | 'insightMarks';

export const useNotDrawn = create<Partial<Record<LeftOutKind, number>>>(() => ({}));

/** A frame's count changes the line at most this often, ms: it would flicker with every frame. */
const EVERY_MS = 1000;
const told = new Map<LeftOutKind, number>();

/** `count` of `kind` had no room in this frame (0: all are drawn, said at once). Cheap: called every frame. */
export function noteLeftOut(kind: LeftOutKind, count: number, now = performance.now()): void {
  const was = useNotDrawn.getState()[kind] ?? 0;
  if (count === was) return;
  if (count && was && now - (told.get(kind) ?? -Infinity) < EVERY_MS) return;
  told.set(kind, now);
  useNotDrawn.setState({ [kind]: count });
}
