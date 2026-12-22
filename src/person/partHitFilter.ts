/**
 * Filter › Part hit (DELTA4.md, 4): head, chest, arms or legs, one click each, as one filter on the recording's
 * hit group column (Counter-Strike 2's `hitgroup` and its like). A part only where the column names it; one at a
 * time, the same again takes it off.
 */

import type { Dataset, FilterSpec } from '../state/types';
import { hitGroupOf } from './types';

export const HIT_PARTS = ['head', 'chest', 'arms', 'legs'] as const;
export type HitPart = (typeof HIT_PARTS)[number];

const COLUMN = /^(hit_?group|hit_?part|part_?hit|hit_?region)$/i;

/** A hit group (`person/types.ts`) as one of the four parts; null for none, gear or not known. */
function partOf(group: number): HitPart | null {
  if (group === 1 || group === 2) return 'head';
  if (group === 3 || group === 4) return 'chest';
  if (group === 5 || group === 6) return 'arms';
  if (group === 7 || group === 8) return 'legs';
  return null;
}

/** The parts this recording can filter by, each with its filter. */
export function partHitFilters(d: Dataset): { part: HitPart; filter: FilterSpec }[] {
  const col = d.attrs.find((a) => a.kind === 'category' && COLUMN.test(a.name.trim()) && !!a.categories?.length);
  if (!col) return [];
  const parts = (col.categories ?? []).map((c) => partOf(hitGroupOf(c)));
  return HIT_PARTS.flatMap((part) => {
    const allowed = parts.flatMap((p, i) => (p === part ? [i] : []));
    return allowed.length ? [{ part, filter: { kind: 'categories' as const, column: col.name, allowed } }] : [];
  });
}

const same = (a: FilterSpec, b: FilterSpec) => JSON.stringify(a) === JSON.stringify(b);

/** Which part a filter keeps, or null for any other filter. */
export function partHitKept(f: FilterSpec, d: Dataset): HitPart | null {
  if (f.kind !== 'categories') return null;
  return partHitFilters(d).find((s) => same(s.filter, f))?.part ?? null;
}

/** The filters with `part` in force in the place of any other filter on the column; the same again takes it off. */
export function withPartHit(filters: readonly FilterSpec[], d: Dataset, part: HitPart): FilterSpec[] {
  const offered = partHitFilters(d);
  const next = offered.find((s) => s.part === part);
  if (!next || next.filter.kind !== 'categories') return [...filters];
  const column = next.filter.column;
  const was = filters.find((f) => f.kind === 'categories' && f.column === column);
  const rest = filters.filter((f) => !(f.kind === 'categories' && f.column === column));
  return was && partHitKept(was, d) === part ? rest : [...rest, next.filter];
}
