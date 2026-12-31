/**
 * Which kind of unit each person is, for the legend and its on/off switches:
 * a squadron by its role, a torpedo (`figures/unitFigures.ts` `UNIT_GROUPS`).
 * Persons that are no unit sent out (ships, players) are in no group and are
 * never hidden by the switches. Worked out once a dataset.
 */

import type { Dataset } from '../state/types';
import { personRows } from './flight';
import { ANY_MATCH, matchIdsOf } from './matchRows';
import { rowReader } from './packed';

/** The legend's groups of units, in its order. */
export const UNIT_GROUPS = ['fighter', 'dive_bomber', 'torpedo_bomber', 'skip_bomber', 'scout', 'aircraft', 'torpedo', 'bomb', 'rocket', 'depth_charge'] as const;
export type UnitGroup = (typeof UNIT_GROUPS)[number];

/** A unit's group by its kind and type (`unitKind`, `unitType`, or a drop's ammunition); null for none. */
export function unitGroupOf(kind: string, type: string): UnitGroup | null {
  const k = kind.trim().toLowerCase();
  const ty = type.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (k === 'torpedo') return 'torpedo';
  if (k === 'aircraft') return (['fighter', 'dive_bomber', 'torpedo_bomber', 'skip_bomber', 'scout'] as const).find((g) => g === ty) ?? 'aircraft';
  if (k === 'bomb' || k === 'rocket' || k === 'depth_charge') return k;
  return null;
}

const cache = new WeakMap<Dataset, Uint8Array | null>();

/** Per person: 0 for none, else 1 + its group's index in `UNIT_GROUPS`; null when the data has no units. */
export function personUnitGroups(d: Dataset): Uint8Array | null {
  if (cache.has(d)) return cache.get(d)!;
  const kind = d.attrs.find((a) => a.kind === 'category' && a.categories && /^unit.?kind$/i.test(a.name.trim()));
  const type = d.attrs.find((a) => a.kind === 'category' && a.categories && /^unit.?type$/i.test(a.name.trim()));
  let out: Uint8Array | null = null;
  const idx = kind && d.personId ? personRows(d) : null;
  if (kind && idx) {
    const persons = Math.max(1, d.personLabels.length);
    out = new Uint8Array(persons);
    const k = rowReader(kind);
    const ty = type ? rowReader(type) : null;
    for (let p = 0; p < persons; p++) {
      if (idx.start[p + 1] <= idx.start[p]) continue;
      const r = idx.rows[idx.start[p]];
      const g = unitGroupOf(kind.categories![k(r)] ?? '', ty ? (type!.categories![ty(r)] ?? '') : '');
      if (g) out[p] = 1 + UNIT_GROUPS.indexOf(g);
    }
    if (!out.some((v) => v)) out = null;
  }
  cache.set(d, out);
  return out;
}

/** A person's group, null for none. */
export function unitGroupOfPerson(d: Dataset, p: number): UnitGroup | null {
  const g = personUnitGroups(d)?.[p] ?? 0;
  return g ? UNIT_GROUPS[g - 1] : null;
}

/** Per person, 1 where its group is switched off (`hidden`); null when none is. */
export function hiddenUnitPersons(d: Dataset, hidden: readonly string[]): Uint8Array | null {
  if (!hidden.length) return null;
  const groups = personUnitGroups(d);
  if (!groups) return null;
  const off = UNIT_GROUPS.map((g) => hidden.includes(g));
  if (!off.some(Boolean)) return null;
  const out = new Uint8Array(groups.length);
  let any = false;
  for (let p = 0; p < groups.length; p++) {
    if (groups[p] && off[groups[p] - 1]) {
      out[p] = 1;
      any = true;
    }
  }
  return any ? out : null;
}

/** A unit in a match: from its first row's time to its last. */
interface Out {
  group: number;
  match: number;
  from: number;
  to: number;
}
const spans = new WeakMap<Dataset, Out[]>();

/** Each unit's time out, in each match it is in. */
function spansOf(d: Dataset): Out[] | null {
  const hit = spans.get(d);
  if (hit) return hit;
  const groups = personUnitGroups(d);
  const idx = d.personId && d.time ? personRows(d) : null;
  if (!groups || !idx || !d.time) return null;
  const out: Out[] = [];
  const matchAt = matchIdsOf(d).at;
  for (let p = 0; p < groups.length; p++) {
    if (!groups[p]) continue;
    const by = new Map<number, Out>();
    for (let k = idx.start[p]; k < idx.start[p + 1]; k++) {
      const t = d.time[idx.rows[k]];
      const match = matchAt(idx.rows[k]);
      const s = by.get(match);
      if (!s) by.set(match, { group: groups[p], match, from: t, to: t });
      else {
        if (!(t >= s.from)) s.from = t;
        if (!(t <= s.to)) s.to = t;
      }
    }
    out.push(...by.values());
  }
  spans.set(d, out);
  return out;
}

/** How many units of each group are out at `t` of a match (between their first and last rows). */
export function unitsOutAt(d: Dataset, t: number, match = ANY_MATCH): Partial<Record<UnitGroup, number>> {
  const out: Partial<Record<UnitGroup, number>> = {};
  for (const s of spansOf(d) ?? []) {
    if (!(s.from <= t && t <= s.to) || (match !== ANY_MATCH && s.match !== match)) continue;
    const g = UNIT_GROUPS[s.group - 1];
    out[g] = (out[g] ?? 0) + 1;
  }
  return out;
}

/** The groups a dataset has units of, in the legend's order (`extra`: more that are there, the drops' kinds). */
export function unitGroupsPresent(d: Dataset, extra: readonly UnitGroup[] = []): UnitGroup[] {
  const groups = personUnitGroups(d);
  const has = new Set<UnitGroup>(extra);
  if (groups) for (let p = 0; p < groups.length; p++) if (groups[p]) has.add(UNIT_GROUPS[groups[p] - 1]);
  return UNIT_GROUPS.filter((g) => has.has(g));
}
