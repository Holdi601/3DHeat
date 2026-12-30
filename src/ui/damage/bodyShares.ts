/**
 * "Where they were hit" as a small figure (DELTA4.md section 4): the damage window's parts struck, as the game names
 * them, summed into head, chest, arms and legs (the hit groups of person/types.ts), each with its share of the most
 * struck part. Parts that are none of the four (gear, "generic", a vehicle's plates) are left to the list beside it.
 */

import { partOf, HIT_PARTS, type HitPart } from '../../person/partHitFilter';
import { hitGroupOf } from '../../person/types';

export type BodyShare = { part: HitPart; value: number; count: number; amount: number | null; share: number };

/** The four parts with what struck them; empty when no part named is one of them. */
export function bodyShares(rows: readonly { key: string; value: number; count: number; amount: number | null }[]): BodyShare[] {
  const sum = new Map<HitPart, { value: number; count: number; amount: number | null }>();
  for (const r of rows) {
    const part = r.key ? partOf(hitGroupOf(r.key)) : null;
    if (!part) continue;
    const s = sum.get(part) ?? { value: 0, count: 0, amount: null };
    s.value += r.value;
    s.count += r.count;
    if (r.amount !== null) s.amount = (s.amount ?? 0) + r.amount;
    sum.set(part, s);
  }
  if (!sum.size) return [];
  const most = Math.max(...[...sum.values()].map((s) => s.value), 1e-9);
  return HIT_PARTS.map((part) => {
    const s = sum.get(part) ?? { value: 0, count: 0, amount: null };
    return { part, ...s, share: s.value / most };
  });
}
