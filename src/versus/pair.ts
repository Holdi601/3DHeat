/**
 * Two groups of the Compare window on the map: a code for every row - in
 * neither, in the first, in the second, in both - kept as a column of its own
 * that the difference split reads like any other. So the heat of "knock-outs
 * made from the ridge" against "knocked out at the ford" is the ordinary
 * difference picture, on every renderer and with every row counted.
 *
 * A row in both groups weighs nothing in the difference (one on each side) and
 * is on neither side; how many there are is said.
 *
 * The split carries the recipe - the two groups and the areas they name - so a
 * saved view, another member of a session and the next load of data work the
 * codes out for themselves (`pairKeep.ts`). The column's name is made from the
 * recipe: what the graphics card holds is keyed by the name, and the same name
 * is the same rows.
 */

import type { Dataset } from '../state/types';
import { parseVolume, type Volume } from '../volumes/volume';
import type { GroupSetup } from './run';

const PREFIX = '\u0000pair:';
/** The core's name of a pair's column starts so; it keeps one (`add_column`). */
export const PAIR_CORE = '@pair:';

export const NEITHER = 0;
export const FIRST = 1;
export const SECOND = 2;
export const BOTH = 3;
/** The codes as the column's categories, for whoever asks how many there are. */
export const PAIR_CODES = ['neither', 'first', 'second', 'both'] as const;

export interface PairRecipe {
  /** Two groups against each other; with `each`, any number of them, each in its own colour. */
  groups: GroupSetup[];
  /** The areas the groups name, as they were. */
  areas: Volume[];
  /**
   * Each group in its own colour on the map (R3-7): the column holds a row's first group + 1 (0 in none) rather
   * than which of two it is in, and is drawn by the "By group" heat (split mode 3).
   */
  each?: boolean;
}

/** The most groups one map can colour: a row's group rides one byte. */
export const MAX_EACH = 255;

export interface PairColumn {
  codes: Uint8Array;
  /** Rows in the first group, the second, and in both of them (counted in each), over the whole load. */
  counts: [number, number, number];
  /** With `each`: the rows of each group (a row in several counts to the first), and how many were in more than one. */
  rows?: number[];
  multi?: number;
}

const kept = new WeakMap<Float32Array, PairColumn & { column: string }>();

export const isPairColumn = (column: string): boolean => column.startsWith(PREFIX);
export const corePairName = (column: string): string => PAIR_CORE + column.slice(PREFIX.length);

/** 64 bits of the text (two FNV-1a runs): the name of what is worked out from it. */
function hash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000197) ^ (b >>> 13);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** The column's name for a recipe: what decides the rows, not the groups' names or colours. */
export function pairName(r: PairRecipe): string {
  const g = r.groups.map((x) => [x.filter.trim(), x.source ? [x.source.column, x.source.values] : 0, x.areas ?? [], !!x.outside]);
  const used = new Set(r.groups.flatMap((x) => x.areas ?? []));
  const at = r.areas.filter((v) => used.has(v.id)).map((v) => [v.id, v.shape]);
  // Each group in its colour codes the rows otherwise: another name, never the pair's column.
  return PREFIX + hash(JSON.stringify(r.each ? [g, at, 'each'] : [g, at]));
}

/** The recipe of two groups: only the areas they name go with it. */
export function pairRecipe(a: GroupSetup, b: GroupSetup, areas: readonly Volume[]): PairRecipe {
  const used = new Set([...(a.areas ?? []), ...(b.areas ?? [])]);
  const own = ({ label, filter, source, areas: at, outside }: GroupSetup): GroupSetup => ({ label, filter, ...(source ? { source } : {}), ...(at?.length ? { areas: [...at], outside: !!outside } : {}) });
  return { groups: [own(a), own(b)], areas: areas.filter((v) => used.has(v.id)).map((v) => ({ ...v })) };
}

/** The recipe of any number of groups, each in its own colour (R3-7). */
export function groupsRecipe(groups: readonly GroupSetup[], areas: readonly Volume[]): PairRecipe {
  const used = new Set(groups.flatMap((g) => g.areas ?? []));
  const own = ({ label, filter, source, areas: at, outside }: GroupSetup): GroupSetup => ({ label, filter, ...(source ? { source } : {}), ...(at?.length ? { areas: [...at], outside: !!outside } : {}) });
  return { groups: groups.slice(0, MAX_EACH).map(own), areas: areas.filter((v) => used.has(v.id)).map((v) => ({ ...v })), each: true };
}

/** Each group in its colour: the "By group" heat, the groups `hidden` (their places in the recipe) left out. */
export function groupsSplit(recipe: PairRecipe, hidden: readonly number[] = []) {
  const positive: number[] = [];
  for (let i = 0; i < recipe.groups.length; i++) if (!hidden.includes(i)) positive.push(i + 1);
  return { kind: 'categories' as const, column: pairName(recipe), positive, negative: [] as number[], pair: recipe };
}

/** Whether a split is groups each in their colour. */
export const isEachSplit = (split: { kind: string; pair?: PairRecipe }): boolean => split.kind === 'categories' && !!split.pair?.each;

/** Which of the two the map shows: one against the other, or one alone. */
export type PairSide = 'both' | 'first' | 'second';

export function pairSplit(recipe: PairRecipe, side: PairSide = 'both') {
  return {
    kind: 'categories' as const,
    column: pairName(recipe),
    positive: side === 'both' ? [FIRST] : side === 'first' ? [FIRST, BOTH] : [SECOND, BOTH],
    negative: side === 'both' ? [SECOND] : [],
    pair: recipe,
  };
}

/** Which of the three a split over a pair is. */
export function pairSideOf(split: { positive: number[]; negative: number[] }): PairSide {
  return split.negative.length ? 'both' : split.positive.includes(SECOND) ? 'second' : 'first';
}

/** A recipe read from a saved view or a session's member; null when it is none. */
export function readPairRecipe(v: unknown): PairRecipe | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as { groups?: unknown; areas?: unknown; each?: unknown };
  const each = o.each === true;
  if (!Array.isArray(o.groups) || (each ? o.groups.length < 1 || o.groups.length > MAX_EACH : o.groups.length !== 2)) return null;
  const str = (x: unknown, n: number): x is string => typeof x === 'string' && x.length <= n;
  const list = (x: unknown): string[] => (Array.isArray(x) && x.length <= 5000 ? x.filter((y): y is string => str(y, 500)) : []);
  const groups: GroupSetup[] = [];
  for (const g of o.groups as Record<string, unknown>[]) {
    if (!g || typeof g !== 'object' || !str(g.label, 200) || !str(g.filter, 4000)) return null;
    const src = g.source as { column?: unknown; values?: unknown } | null | undefined;
    const areas = list(g.areas);
    groups.push({ label: g.label, filter: g.filter, ...(src && str(src.column, 200) ? { source: { column: src.column, values: list(src.values) } } : {}), ...(areas.length ? { areas, outside: g.outside === true } : {}) });
  }
  const areas = (Array.isArray(o.areas) ? o.areas.slice(0, 256) : []).map((a, i) => parseVolume(a, i)).filter((a): a is Volume => !!a);
  return { groups, areas, ...(each ? { each: true } : {}) };
}

/** Keep a data set's pair; the one before it goes. */
export function keepPair(ds: Pick<Dataset, 'py'>, column: string, codes: Uint8Array, each?: { groups: number; multi: number }): PairColumn {
  if (each) {
    const rows = new Array<number>(each.groups + 1).fill(0);
    for (let i = 0; i < codes.length; i++) if (codes[i] <= each.groups) rows[codes[i]]++;
    const p = { column, codes, counts: [rows[1] ?? 0, rows[2] ?? 0, 0] as [number, number, number], rows: rows.slice(1), multi: each.multi };
    kept.set(ds.py, p);
    return p;
  }
  const n = [0, 0, 0, 0];
  for (let i = 0; i < codes.length; i++) n[codes[i] & 3]++;
  const p = { column, codes, counts: [n[FIRST] + n[BOTH], n[SECOND] + n[BOTH], n[BOTH]] as [number, number, number] };
  kept.set(ds.py, p);
  return p;
}

/** The pair a column's name stands for; null when it is no pair's, or not worked out on this data. */
export function pairOf(ds: Pick<Dataset, 'py'> | null, column: string): PairColumn | null {
  const p = ds && isPairColumn(column) ? kept.get(ds.py) : null;
  return p?.column === column ? p : null;
}
