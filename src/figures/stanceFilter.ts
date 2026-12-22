/**
 * Filter › Stance (DELTA4.md, 6): standing, crouched, lying or in the air, each one filter on the column the
 * figures move by (`personMotion.ts`), offered only where the recording says it. One at a time: a second choice
 * takes the place of the first.
 */

import type { Dataset, FilterSpec } from '../state/types';
import { postureRequest } from './personMotion';

export const STANCE_CHOICES = ['stand', 'crouch', 'prone', 'air'] as const;
export type StanceChoice = (typeof STANCE_CHOICES)[number];

/** From this share on a crouch or a lying column counts as crouched or lying, as the sign beside a player does. */
const HALF = 0.5;

/** The stances this recording can filter by, each with its filter. */
export function stanceFilters(d: Dataset): { choice: StanceChoice; filter: FilterSpec }[] {
  const r = postureRequest(d);
  const out: { choice: StanceChoice; filter: FilterSpec }[] = [];
  const col = (name: string) => d.attrs.find((a) => a.name === name);
  if (r.stance && r.stanceCodes) {
    // Words: the categories that say it.
    for (const [choice, code] of [['stand', 0], ['crouch', 1], ['prone', 2]] as const) {
      const allowed = r.stanceCodes.flatMap((c, i) => (c === code ? [i] : []));
      if (allowed.length) out.push({ choice, filter: { kind: 'categories', column: r.stance, allowed } });
    }
  } else {
    const crouch = r.crouch ? col(r.crouch) : undefined;
    const prone = r.prone ? col(r.prone) : undefined;
    // Standing is one column's low end only where no other column could say lying.
    if (crouch && !prone && crouch.min < HALF) out.push({ choice: 'stand', filter: { kind: 'range', column: crouch.name, min: crouch.min, max: HALF - 0.01 } });
    if (crouch && crouch.max >= HALF) out.push({ choice: 'crouch', filter: { kind: 'range', column: crouch.name, min: HALF, max: crouch.max } });
    if (prone && prone.max >= HALF) out.push({ choice: 'prone', filter: { kind: 'range', column: prone.name, min: HALF, max: prone.max } });
  }
  const air = r.air ? col(r.air) : undefined;
  if (air) {
    // A column that says "on the ground" is in the air at 0.
    if (r.ground) {
      if (air.min <= 0) out.push({ choice: 'air', filter: { kind: 'range', column: air.name, min: air.min, max: 0 } });
    } else if (air.max >= HALF) out.push({ choice: 'air', filter: { kind: 'range', column: air.name, min: HALF, max: air.max } });
  }
  return out;
}

const same = (a: FilterSpec, b: FilterSpec) => JSON.stringify(a) === JSON.stringify(b);

/** Which stance a filter keeps, or null for any other filter. */
export function stanceKept(f: FilterSpec, d: Dataset): StanceChoice | null {
  if (f.kind !== 'range' && f.kind !== 'categories') return null;
  return stanceFilters(d).find((s) => same(s.filter, f))?.choice ?? null;
}

/** The filters with `choice` in force and no other stance; the same choice again takes it off. */
export function withStance(filters: readonly FilterSpec[], d: Dataset, choice: StanceChoice): FilterSpec[] {
  const offered = stanceFilters(d);
  const was = filters.find((f) => stanceKept(f, d) !== null);
  const kept = was ? stanceKept(was, d) : null;
  const rest = filters.filter((f) => !offered.some((s) => (s.filter.kind === 'range' || s.filter.kind === 'categories') && (f.kind === 'range' || f.kind === 'categories') && f.column === s.filter.column));
  const next = offered.find((s) => s.choice === choice);
  return kept === choice || !next ? rest : [...rest, next.filter];
}
