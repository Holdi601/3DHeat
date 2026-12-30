/**
 * Filter › Part hit (DELTA4.md, 4): head, chest, arms or legs, one click each, as one filter on the recording's
 * hit group column (Counter-Strike 2's `hitgroup` and its like); for vehicles turret, hull, tracks or engine, from
 * the part struck (War Thunder's `hitPartName` and its like: `turret_front_dm`, `body_side`, `track_l_dm`,
 * `transmission_dm`). A part only where the column names it; one at a time, the same again takes it off.
 */

import type { Dataset, FilterSpec } from '../state/types';
import { hitGroupOf } from './types';

export const HIT_PARTS = ['head', 'chest', 'arms', 'legs'] as const;
export const VEHICLE_PARTS = ['turret', 'hull', 'tracks', 'engine'] as const;
export type HitPart = (typeof HIT_PARTS)[number] | (typeof VEHICLE_PARTS)[number];

const COLUMN = /^(hit_?group|hit_?part|part_?hit|hit_?region)$/i;
const VEHICLE_COLUMN = /^(hit_?part_?name|damage_?part|part_?name)$/i;

/** A vehicle's part struck as one of the four; null for a gun, the crew, ammunition or not known. */
export function vehiclePartOf(word: string): HitPart | null {
  const w = word.trim().toLowerCase();
  if (/turret|mantlet|cupola/.test(w)) return 'turret';
  if (/track|wheel|suspension|sprocket|idler/.test(w)) return 'tracks';
  if (/engine|transmission|gearbox|radiator|fuel_?tank/.test(w)) return 'engine';
  if (/hull|body|glacis|superstructure|roof|floor|bottom|side|front|rear|armou?r|plate/.test(w)) return 'hull';
  return null;
}

/** A hit group (`person/types.ts`) as one of the four parts; null for none, gear or not known. */
export function partOf(group: number): HitPart | null {
  if (group === 1 || group === 2) return 'head';
  if (group === 3 || group === 4) return 'chest';
  if (group === 5 || group === 6) return 'arms';
  if (group === 7 || group === 8) return 'legs';
  return null;
}

/** The parts this recording can filter by, each with its filter. */
export function partHitFilters(d: Dataset): { part: HitPart; filter: FilterSpec }[] {
  const column = (re: RegExp) => d.attrs.find((a) => a.kind === 'category' && re.test(a.name.trim()) && !!a.categories?.length);
  const out: { part: HitPart; filter: FilterSpec }[] = [];
  const offer = (col: ReturnType<typeof column>, list: readonly HitPart[], of: (word: string) => HitPart | null) => {
    if (!col) return;
    const parts = (col.categories ?? []).map(of);
    for (const part of list) {
      const allowed = parts.flatMap((p, i) => (p === part ? [i] : []));
      if (allowed.length) out.push({ part, filter: { kind: 'categories' as const, column: col.name, allowed } });
    }
  };
  offer(column(COLUMN), HIT_PARTS, (c) => partOf(hitGroupOf(c)));
  offer(column(VEHICLE_COLUMN), VEHICLE_PARTS, vehiclePartOf);
  return out;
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
