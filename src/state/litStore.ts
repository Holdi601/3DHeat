/**
 * What a chart's mark lights in the view while it is pointed at: one filter
 * more, for the picture alone. The store's own filters stay as they are, so
 * nothing that counts by them (the charts themselves, the caption, the
 * Compare window) counts again, and letting go brings back the picture that
 * was there. This viewer's own; never shared, never saved.
 */

import { create } from 'zustand';
import type { FilterSpec } from './types';

export interface Lit {
  filter: FilterSpec;
  /** What is lit, in words, and the chart it was pointed at in. */
  label: string;
  from: string;
}

export const useLit = create<{ lit: Lit | null }>(() => ({ lit: null }));

/** The same thing asked of a row: the same kind, and the same column where there is one. */
export function sameSlot(a: FilterSpec, b: FilterSpec): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'teams' || a.kind === 'persons') return true;
  return (a as { column: string }).column === (b as { column: string }).column;
}

/** Rows that pass both, as one filter: two of a kind would each take the other's place. */
function both(a: FilterSpec, b: FilterSpec): FilterSpec {
  if (a.kind === 'range' && b.kind === 'range') return { ...a, min: Math.max(a.min, b.min), max: Math.min(a.max, b.max) };
  const has = new Set((a as { allowed: number[] }).allowed);
  return { ...a, allowed: (b as { allowed: number[] }).allowed.filter((x) => has.has(x)) } as FilterSpec;
}

let last: { filters: FilterSpec[]; lit: FilterSpec; out: FilterSpec[] } | null = null;

/** The filters the picture is drawn by: the view's, and what is lit now. The same list again while neither changes. */
export function drawnFilters(filters: FilterSpec[]): FilterSpec[] {
  const lit = useLit.getState().lit?.filter;
  if (!lit) return filters;
  if (last && last.filters === filters && last.lit === lit) return last.out;
  const had = filters.some((f) => sameSlot(f, lit));
  const out = had ? filters.map((f) => (sameSlot(f, lit) ? both(f, lit) : f)) : [...filters, lit];
  last = { filters, lit, out };
  return out;
}
