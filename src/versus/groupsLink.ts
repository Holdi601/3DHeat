/**
 * The groups of the Compare window, for a session: what is compared with what (the groups, the areas they count in,
 * the split, the reference), not how the window shows it, its statistics or whether it is open - those are each
 * viewer's own. The window's store hands itself in (`linkGroups`), so a session does not pull the window in.
 */

import type { DimSetup, GroupSetup } from './run';

export interface ComparedGroups {
  region: 'all' | 'volumes';
  volMode: 'union' | 'separate';
  volOff: string[];
  groups: GroupSetup[];
  split: { column: string; top: number } | null;
  dim: DimSetup | null;
  ref: number;
}

export interface GroupsSide {
  /** Same as last time: nothing changed. */
  deps(): readonly unknown[];
  /** Null while the groups are the ones the window starts with (the teams), which everyone has alike. */
  get(): ComparedGroups | null;
  put(v: ComparedGroups | null): void;
}

let side: GroupsSide | null = null;
export function linkGroups(s: GroupsSide): void {
  side = s;
}
export const linkedGroups = (): GroupsSide | null => side;

const MAX_GROUPS = 256;
const MAX_VALUES = 5000;

const str = (x: unknown, n: number): x is string => typeof x === 'string' && x.length <= n;
const list = (x: unknown): string[] => (Array.isArray(x) && x.length <= MAX_VALUES ? x.filter((y): y is string => str(y, 500)) : []);
const whole = (x: unknown, lo: number, hi: number, d: number): number => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : d);

/** A group read from someone else's; null when it is none. */
export function readGroup(v: unknown): GroupSetup | null {
  if (!v || typeof v !== 'object') return null;
  const g = v as Record<string, unknown>;
  if (!str(g.label, 200) || !str(g.filter, 4000)) return null;
  const src = g.source as { column?: unknown; values?: unknown } | null | undefined;
  const areas = list(g.areas);
  return { label: g.label, filter: g.filter, ...(src && str(src.column, 200) ? { source: { column: src.column, values: list(src.values) } } : {}), ...(areas.length ? { areas, outside: g.outside === true } : {}) };
}

function readDim(v: unknown): DimSetup | null {
  if (!v || typeof v !== 'object') return null;
  const d = v as Record<string, unknown>;
  switch (d.kind) {
    case 'matchTime':
    case 'time':
      return { kind: d.kind, bins: whole(d.bins, 1, 2000, 40) };
    case 'round':
    case 'match':
    case 'day':
      return { kind: d.kind };
    case 'column':
      return str(d.column, 200) ? { kind: 'column', column: d.column, top: whole(d.top, 1, 2000, 12) } : null;
    case 'bins':
      return str(d.column, 200) ? { kind: 'bins', column: d.column, bins: whole(d.bins, 1, 2000, 24) } : null;
    default:
      return null;
  }
}

/** What someone else compares, checked field by field; undefined when it is nothing of the kind, null for the groups the window starts with. */
export function readGroups(v: unknown): ComparedGroups | null | undefined {
  if (v === null) return null;
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.groups) || o.groups.length > MAX_GROUPS) return undefined;
  const groups = o.groups.map(readGroup);
  if (groups.some((g) => !g)) return undefined;
  const split = o.split as { column?: unknown; top?: unknown } | null | undefined;
  return {
    region: o.region === 'volumes' ? 'volumes' : 'all',
    volMode: o.volMode === 'separate' ? 'separate' : 'union',
    volOff: list(o.volOff),
    groups: groups as GroupSetup[],
    split: split && str(split.column, 200) ? { column: split.column, top: whole(split.top, 1, 2000, 8) } : null,
    dim: readDim(o.dim),
    ref: whole(o.ref, 0, Math.max(0, groups.length - 1), 0),
  };
}
