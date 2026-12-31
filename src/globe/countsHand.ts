import { create } from 'zustand';
import type { ChartCount } from './charts';

/**
 * The charts' numbers on their way to the cards. An answer of the worker holds
 * all charts at once; drawn all in one frame they held the map up while it was
 * turned. So the cards get theirs one a frame, and a card whose numbers are
 * what they were keeps them and is not drawn at all.
 */
export const useChartCounts = create<{ of: ReadonlyMap<string, ChartCount> }>(() => ({ of: new Map() }));

/** The same numbers, though in new objects. */
export const sameCount = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

let next = 0;

/** Hands the counts out, one a frame; those of charts that are not asked for any more go. A new answer takes the place of one still being handed out. */
export function handOut(counts: readonly ChartCount[]): void {
  stopHanding();
  const waiting = counts.filter((c) => !sameCount(useChartCounts.getState().of.get(c.id), c));
  const gone = [...useChartCounts.getState().of.keys()].filter((id) => !counts.some((c) => c.id === id));
  if (!waiting.length && !gone.length) return;
  const step = () => {
    next = 0;
    const of = new Map(useChartCounts.getState().of);
    for (const id of gone.splice(0)) of.delete(id);
    const c = waiting.shift();
    if (c) of.set(c.id, c);
    useChartCounts.setState({ of });
    if (waiting.length) next = requestAnimationFrame(step);
  };
  step();
}

export function stopHanding(): void {
  if (next) cancelAnimationFrame(next);
  next = 0;
}

/** Other rows on the map: no card has numbers. */
export function clearCounts(): void {
  stopHanding();
  if (useChartCounts.getState().of.size) useChartCounts.setState({ of: new Map() });
}
