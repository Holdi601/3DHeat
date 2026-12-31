import type { Dataset, FilterSpec, SplitRule, ViewMode } from '../state/types';
import { UNDER_COLUMN, underOf } from '../cut/under';
import { isPairColumn, PAIR_CODES, pairOf } from '../versus/pair';
import { partOf } from '../data/rowPart';
import { ROUND_NUMBER } from '../data/outcome';
import { FILTER_MASK_WIDTH, type ActiveFilter, type SplitMode } from './types';

/**
 * What the heat pass is told about filters, groups and the difference split.
 *
 * Pure functions over the dataset and the store's settings, so the rules can be
 * tested without a GPU: which filters restrict anything and so are applied, what
 * the group sign table holds, and how the two sign tables share one upload.
 */

/**
 * The column name the person filter is given.
 *
 * Not a column: both renderers resolve it to `Dataset.personId` when they upload
 * a filter's per-row values (see `filterColumnData`). It starts with a NUL, which
 * no column name read from a file carries, so it cannot shadow a real column.
 */
export const PERSON_FILTER_COLUMN = '\u0000person';

/** Per-row values for a filter or the split: a retained column, or the person ids. */
export function filterColumnData(ds: Dataset, column: string): ArrayLike<number> | null {
  if (column === PERSON_FILTER_COLUMN) return ds.personId;
  const part = partOf(ds);
  if (part) return ds.attrs.find((a) => a.name === column)?.data ?? partColumn(ds, part.from, part.rows, column);
  if (column === UNDER_COLUMN) return underOf(ds)?.flags ?? null;
  if (isPairColumn(column)) return pairOf(ds, column)?.codes ?? null;
  return ds.attrs.find((a) => a.name === column)?.data ?? null;
}

const partColumns = new WeakMap<Dataset, Map<string, { of: ArrayLike<number>; values: ArrayLike<number> }>>();

/** A column some rows of a load (`data/rowPart.ts`) have not brought: worked out on the load, or read from its files since. */
function partColumn(ds: Dataset, from: Dataset, rows: Uint32Array, column: string): ArrayLike<number> | null {
  const of = filterColumnData(from, column);
  if (!of) return null;
  let kept = partColumns.get(ds);
  if (!kept) partColumns.set(ds, (kept = new Map()));
  const had = kept.get(column);
  if (had?.of === of) return had.values;
  // Under the ground where the row is drawn, not where the load has it.
  const under = column === UNDER_COLUMN ? underOf(from) : null;
  const values = under ? Uint8Array.from(rows, (_, i) => (under.at(ds.px[i], ds.py[i], ds.pz[i]) ? 1 : 0)) : Float32Array.from(rows, (r) => of[r]);
  kept.set(column, { of, values });
  return values;
}

/**
 * Whether a filter restricts anything, and so is applied at all.
 *
 * A filter that lets everything through is no filter: a range over the whole
 * column, every category ticked, every person selected. Such a filter costs
 * nothing - no per-row values on the GPU, no pass in the filter mask - and is
 * not counted as active by the panels.
 */
export function filterIsActive(ds: Dataset, f: FilterSpec): boolean {
  if (f.kind === 'range') {
    const attr = ds.attrs.find((a) => a.name === f.column);
    return !!attr && !(f.min <= attr.min && f.max >= attr.max);
  }
  if (f.kind === 'categories') {
    const attr = ds.attrs.find((a) => a.name === f.column);
    if (attr?.categories) return !coversAll(f.allowed, attr.categories.length);
    // Single values of a whole-number column (rounds 3 and 7): no restriction only where every value there is is picked.
    if (attr && filterIds(attr) > 0) return !wholeCovered(f.allowed, attr);
    return false;
  }
  if (f.kind === 'persons') {
    // Without per-row person ids there is nothing to test, and an empty
    // selection means no restriction (see the Entities panel).
    return !!ds.personId && f.allowed.length > 0 && !coversAll(f.allowed, ds.personLabels.length);
  }
  // Groups are decided by the sign table, not per row.
  return false;
}

/** The most single values a whole-number column may be picked by (its values are the mask's ids). */
export const PICKABLE_MAX = 4096;

/**
 * How many ids a column's values are for a pick of single values: a category column's categories, a column of whole
 * round numbers from 0 to `PICKABLE_MAX` (DESIGN.md no. 36) its largest value + 1, else 0 (none can be picked).
 */
export function filterIds(a: { kind: string; categories?: readonly string[]; min: number; max: number; name: string }): number {
  if (a.categories) return a.categories.length;
  // Only round numbers are picked one by one; any other number column stays a from-to.
  if (a.kind !== 'number' || !ROUND_NUMBER.test((a.name ?? '').trim()) || !Number.isFinite(a.min) || !Number.isFinite(a.max) || a.min < 0 || a.max >= PICKABLE_MAX) return 0;
  return Number.isInteger(a.min) && Number.isInteger(a.max) ? a.max + 1 : 0;
}

/** Whether the picked values hold every whole number from the column's least to its greatest. */
function wholeCovered(allowed: readonly number[], a: { min: number; max: number }): boolean {
  const have = new Set(allowed);
  for (let v = a.min; v <= a.max; v++) if (!have.has(v)) return false;
  return true;
}

/** Whether `allowed` names every id in `[0, n)`; repeats and stray ids do not count. */
function coversAll(allowed: readonly number[], n: number): boolean {
  if (allowed.length < n) return false;
  const seen = new Uint8Array(n);
  let count = 0;
  for (const i of allowed) {
    if (i >= 0 && i < n && seen[i] === 0) {
      seen[i] = 1;
      count++;
    }
  }
  return count === n;
}

/**
 * Which of the filters are applied, in the order given.
 *
 * There is no cap: every filter that restricts anything is applied, ANDed with
 * the others. The engine and the Filters and Entities panels all ask this, so
 * what the panels call active is what the renderers apply.
 */
export function activeFilterFlags(ds: Dataset | null, filters: FilterSpec[]): boolean[] {
  return filters.map((f) => !!ds && filterIsActive(ds, f));
}

/**
 * The store's filters as the renderers apply them: every active one.
 *
 * `cache` keeps each spec's description across frames, keyed by the spec object,
 * which the store replaces on every change: the person filter's mask is a
 * byte a person and is built once per selection rather than once per frame. The
 * caller clears it when the dataset changes.
 */
export function buildActiveFilters(
  ds: Dataset | null,
  filters: FilterSpec[],
  cache?: WeakMap<FilterSpec, ActiveFilter>,
): ActiveFilter[] {
  if (!ds) return [];
  const out: ActiveFilter[] = [];
  for (const f of filters) {
    if (!filterIsActive(ds, f)) continue;
    let active = cache?.get(f);
    if (!active) {
      active = describeFilter(ds, f);
      cache?.set(f, active);
    }
    out.push(active);
  }
  return out;
}

/**
 * Whether one row passes every filter: the rule both renderers' filter passes
 * follow, and `splitSideCounts` too. `data[k]` is filter k's per-row values.
 */
export function rowPasses(filters: readonly ActiveFilter[], data: readonly ArrayLike<number>[], row: number): boolean {
  for (let k = 0; k < filters.length; k++) {
    const f = filters[k];
    const v = data[k][row];
    if (f.kind === 'range') {
      if (!(v >= f.min && v <= f.max)) return false;
    } else {
      const c = Math.trunc(v);
      if (!f.mask || !(c >= 0 && c < f.mask.length) || f.mask[c] === 0) return false;
    }
  }
  return true;
}

/**
 * The filters as one table of u32 words, for the WebGPU heat shader.
 *
 * Words 0-3: the filter count and three spare. Then four words a filter: mode
 * (1 range, 2 categories), and for a range its bounds as f32 bits, for
 * categories the mask's length in ids and the word its bitset starts at. The
 * bitsets follow the table, one bit an id. Any number of filters fit: the
 * buffer grows with them.
 */
export function packFilterTable(filters: readonly ActiveFilter[]): Uint32Array {
  let words = 4 + filters.length * 4;
  const starts: number[] = [];
  for (const f of filters) {
    starts.push(words);
    if (f.kind === 'categories') words += Math.ceil((f.mask?.length ?? 0) / 32);
  }
  const table = new Uint32Array(Math.max(4, words));
  const asFloat = new Float32Array(table.buffer);
  table[0] = filters.length;
  filters.forEach((f, k) => {
    const at = 4 + k * 4;
    if (f.kind === 'range') {
      table[at] = 1;
      asFloat[at + 1] = f.min;
      asFloat[at + 2] = f.max;
      return;
    }
    const mask = f.mask;
    const n = mask?.length ?? 0;
    table[at] = 2;
    table[at + 2] = n;
    table[at + 3] = starts[k];
    for (let c = 0; c < n; c++) if (mask![c]) table[starts[k] + (c >> 5)] |= 1 << (c & 31);
  });
  return table;
}

/** One filter's description; only called for an active filter. */
function describeFilter(ds: Dataset, f: FilterSpec): ActiveFilter {
  if (f.kind === 'range') {
    return {
      column: f.column,
      kind: 'range',
      min: f.min,
      max: f.max,
      mask: null,
      key: `r:${f.column}:${f.min}:${f.max}`,
    };
  }
  if (f.kind === 'categories') {
    const a = ds.attrs.find((x) => x.name === f.column);
    const n = a ? filterIds(a) : 0;
    return {
      column: f.column,
      kind: 'categories',
      min: 0,
      max: 0,
      mask: allowMask(f.allowed, n),
      key: `c:${f.column}:${f.allowed.join(',')}`,
    };
  }
  // The person filter. The `teams` kind never reaches here.
  const allowed = f.kind === 'persons' ? f.allowed : [];
  return {
    column: PERSON_FILTER_COLUMN,
    kind: 'categories',
    min: 0,
    max: 0,
    mask: allowMask(allowed, ds.personLabels.length),
    key: `p:${allowed.join(',')}`,
  };
}

/**
 * One byte per id, 255 where allowed, for every id there is: until 2026-12-30
 * the mask ended at 65,536 ids, and the rows of a selected person past it were
 * not drawn (a thousand matches of sixty units come close).
 */
function allowMask(allowed: number[], ids: number): Uint8Array {
  const mask = new Uint8Array(Math.max(0, ids));
  for (const i of allowed) if (i >= 0 && i < mask.length) mask[i] = 255;
  return mask;
}

/**
 * Per-group weight: +1 added, -1 subtracted, 0 hidden — or, unsigned, 1 shown.
 *
 * `signed` is difference mode splitting by group. Everywhere else, including a
 * difference split by a column, the table is visibility only: the Teams list's
 * checkboxes and the group filter. Null when the dataset has no groups.
 */
export function buildGroupTable(
  ds: Dataset | null,
  signed: boolean,
  positive: number[],
  negative: number[],
  visibility: Record<number, boolean>,
  filters: FilterSpec[],
  reuse: Int8Array | null = null,
): Int8Array | null {
  if (!ds || !ds.teamId || ds.teamLabels.length === 0) return null;
  const n = ds.teamLabels.length;
  const sign = reuse && reuse.length === n ? reuse : new Int8Array(n);

  const teamFilter = filters.find((f) => f.kind === 'teams');
  const allowed = teamFilter && teamFilter.kind === 'teams' ? new Set(teamFilter.allowed) : null;
  const pos = new Set(positive);
  const neg = new Set(negative);
  for (let i = 0; i < n; i++) {
    const shown = visibility[i] !== false && (!allowed || allowed.has(i));
    if (!signed) sign[i] = shown ? 1 : 0;
    else sign[i] = !shown ? 0 : pos.has(i) ? 1 : neg.has(i) ? -1 : 0;
  }
  return sign;
}

/**
 * Why a column split cannot be drawn: the column is not in the dataset, it is
 * not the kind the rule needs, no value is on either side, or the two groups
 * are still being worked out.
 */
export type SplitProblem = 'noColumn' | 'wrongKind' | 'noSides' | 'counting';

/** The difference split, resolved against the dataset. */
export interface SplitTable {
  mode: SplitMode;
  column: string | null;
  /** Mode 1: sign per category of `column`. */
  sign: Int8Array | null;
  positiveRange: [number, number];
  negativeRange: [number, number];
  /** Set when the rule cannot be drawn; the split then draws nothing. */
  problem: SplitProblem | null;
}

export const NO_SPLIT: SplitTable = {
  mode: 0,
  column: null,
  sign: null,
  positiveRange: [0, 0],
  negativeRange: [0, 0],
  problem: null,
};

/**
 * A column split that cannot be drawn: mode 1 over no column.
 *
 * Draws nothing - both renderers skip a column split whose column they cannot
 * read - and says why, so the panel can. It used to fall back to the group
 * split, and a group split drawn under a column the user had just chosen is
 * the one picture that looks like it worked: someone splitting kills by event
 * saw the teams again and could not tell why.
 */
function unusableSplit(problem: SplitProblem): SplitTable {
  return { ...NO_SPLIT, mode: 1, problem };
}

/**
 * The split rule as the shader needs it: a mode, the column whose per-row values
 * to read, and either a sign-per-category table or two ranges.
 *
 * A rule that cannot be drawn - its column gone, the wrong kind, neither side
 * chosen - draws nothing and carries the reason (`problem`), rather than
 * quietly drawing the group split instead.
 */
export function buildSplitTable(
  ds: Dataset | null,
  rule: SplitRule,
  reuse: Int8Array | null = null,
): SplitTable {
  if (!ds || rule.kind === 'teams') return NO_SPLIT;
  if (rule.kind === 'categories' && isPairColumn(rule.column)) {
    if (!pairOf(ds, rule.column)) return unusableSplit(rule.pair ? 'counting' : 'noColumn');
    if (rule.pair?.each) {
      // Each group in its colour (R3-7): one entry per code, 0 (in no group) never drawn, a group shown 1, hidden 0.
      const n = rule.pair.groups.length + 1;
      const sign = reuse && reuse.length === n ? reuse : new Int8Array(n);
      for (let i = 0; i < n; i++) sign[i] = i > 0 && rule.positive.includes(i) ? 1 : 0;
      return { mode: 3, column: rule.column, sign, positiveRange: [0, 0], negativeRange: [0, 0], problem: null };
    }
    const n = PAIR_CODES.length;
    const sign = reuse && reuse.length === n ? reuse : new Int8Array(n);
    for (let i = 0; i < n; i++) sign[i] = rule.positive.includes(i) ? 1 : rule.negative.includes(i) ? -1 : 0;
    return sign.some((s) => s !== 0) ? { mode: 1, column: rule.column, sign, positiveRange: [0, 0], negativeRange: [0, 0], problem: null } : unusableSplit('noSides');
  }
  const attr = ds.attrs.find((a) => a.name === rule.column);
  if (!attr) return unusableSplit('noColumn');

  if (rule.kind === 'categories') {
    // A category column, or single values of a whole-number column (rounds 3 and 7 against round 5: DESIGN.md no. 36).
    const n = filterIds(attr);
    if ((attr.kind !== 'category' || !attr.categories) && !n) return unusableSplit('wrongKind');
    const sign = reuse && reuse.length === n ? reuse : new Int8Array(n);
    // Values named by `labels` (a split chosen on heat from tiles): matched to the column's by name.
    const labels = rule.labels;
    const byName = (side: number[]) => new Set(side.map((i) => labels![i]));
    const posNames = labels ? byName(rule.positive) : null;
    const negNames = labels ? byName(rule.negative) : null;
    const pos = new Set(rule.positive);
    const neg = new Set(rule.negative);
    let any = false;
    for (let i = 0; i < n; i++) {
      const name = attr.categories ? attr.categories[i] : String(i);
      sign[i] = posNames ? (posNames.has(name) ? 1 : negNames!.has(name) ? -1 : 0) : pos.has(i) ? 1 : neg.has(i) ? -1 : 0;
      if (sign[i] !== 0) any = true;
    }
    // Neither side selected rejects every row. Said so, rather than drawn as the
    // group split: see `unusableSplit`.
    if (!any) return unusableSplit('noSides');
    return { mode: 1, column: rule.column, sign, positiveRange: [0, 0], negativeRange: [0, 0], problem: null };
  }

  if (attr.kind !== 'number') return unusableSplit('wrongKind');
  return {
    mode: 2,
    column: rule.column,
    sign: null,
    positiveRange: normaliseRange(rule.positive),
    negativeRange: normaliseRange(rule.negative),
    problem: null,
  };
}

/** Order a user-entered range so `min <= max`, and keep it finite. */
function normaliseRange(r: [number, number]): [number, number] {
  const a = Number.isFinite(r[0]) ? r[0] : 0;
  const b = Number.isFinite(r[1]) ? r[1] : 0;
  return a <= b ? [a, b] : [b, a];
}

/**
 * Both sign tables for a frame: the group table and the split.
 *
 * Only difference mode has two sides, so a column split is inert elsewhere. Under
 * a column split the group table turns into visibility only — the column decides
 * the sign — and is still sent, because a group unticked in the Teams list or
 * left out of the group filter has to stay hidden whichever way the difference
 * is split.
 *
 * `last` holds what the frame before was made of. A load has up to 65,535 groups and a split column any number of
 * values, so a table is made anew only when the choice it comes from is another; the same signs are the same array,
 * and an array handed out is never written again. What is worked out of one (a key, the renderers' upload) can
 * therefore go by the array itself (`signKey`).
 */
export function frameSignTables(
  ds: Dataset | null,
  mode: ViewMode,
  positive: number[],
  negative: number[],
  visibility: Record<number, boolean>,
  filters: FilterSpec[],
  rule: SplitRule,
  last: SignTables,
): { teamSign: Int8Array | null; split: SplitTable } {
  // Each group of the Compare window in its colour is the "By group" heat's split (R3-7).
  const split = mode === 'heat-difference' || (mode === 'heat-teams' && rule.kind === 'categories' && !!rule.pair?.each) ? keptSplit(ds, rule, last) : NO_SPLIT;
  const signed = mode === 'heat-difference' && split.mode === 0;
  const of = [ds?.teamLabels, ds?.teamId, signed, positive, negative, visibility, filters.find((f) => f.kind === 'teams')];
  if (!last.groupOf || !sameItems(of, last.groupOf)) {
    last.group = keptSigns(buildGroupTable(ds, signed, positive, negative, visibility, filters), last.group);
    last.groupOf = of;
  }
  return { teamSign: last.group, split };
}

/** The sign tables of the frame before; see `frameSignTables`. */
export interface SignTables {
  group: Int8Array | null;
  split: Int8Array | null;
  groupOf?: readonly unknown[];
  splitOf?: readonly unknown[];
  splitWas?: SplitTable;
}

function keptSplit(ds: Dataset | null, rule: SplitRule, last: SignTables): SplitTable {
  // By a column's values: the one table that may be long. The two groups of the Compare window change on their own.
  const labels = rule.kind === 'categories' && !isPairColumn(rule.column) ? ds?.attrs.find((a) => a.name === rule.column)?.categories : undefined;
  const of = [rule, labels];
  if (labels && last.splitWas && last.splitOf && sameItems(of, last.splitOf)) return last.splitWas;
  const made = buildSplitTable(ds, rule);
  const split = made.sign ? { ...made, sign: keptSigns(made.sign, last.split) } : made;
  if (split.sign) last.split = split.sign;
  last.splitWas = split;
  last.splitOf = of;
  return split;
}

function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** `before` where `now` says the same. */
function keptSigns(now: Int8Array | null, before: Int8Array | null): Int8Array | null {
  return now && before && now.length === before.length && now.every((v, i) => v === before[i]) ? before : now;
}

const SIGN_KEYS = new WeakMap<Int8Array, string>();
let signKeys = 0;

/** A sign table in a key: which table it is (`frameSignTables`), not its thousands of numbers a frame. */
export function signKey(signs: Int8Array | null | undefined): string {
  if (!signs) return '';
  let key = SIGN_KEYS.get(signs);
  if (!key) SIGN_KEYS.set(signs, (key = `s${++signKeys}`));
  return key;
}

/**
 * What a column split counts, for the scale: another column or other sides may be a handful of the rows, and two groups
 * of the Compare window are none until they are worked out. The scale kept from the whole heat left them black. Empty
 * for the split by team, which leaves the rows as they are.
 */
export function splitMeterKey(split: SplitTable, rule: SplitRule): string {
  if (split.mode === 0 || rule.kind === 'teams') return '';
  let sides = SIDES.get(rule);
  if (sides === undefined) SIDES.set(rule, (sides = `${rule.positive}|${rule.negative}`));
  return `|${rule.column}|${split.problem ?? ''}|${sides}`;
}

const SIDES = new WeakMap<SplitRule, string>();

/**
 * Entries of each sign table on the graphics card: as many as the load's groups and the split's values take, at least
 * the 4,096 a load had at most until 2026-12-31, in powers of two so that it seldom changes.
 */
export function signTableWidth(groups: Int8Array | null, categories: Int8Array | null): number {
  let width = FILTER_MASK_WIDTH;
  while (width < Math.max(groups?.length ?? 0, categories?.length ?? 0)) width *= 2;
  return width;
}

/**
 * The group table and the split's category table, packed for one upload.
 *
 * `width` entries each: groups first, categories after. Past the end of either
 * table the defaults differ on purpose. A group the table does not cover still
 * draws, while an unlisted category is rejected — it belongs to neither side, and
 * counting it as positive would add a population nobody selected. With no group
 * table every group draws; with no category table every category is rejected,
 * which only a category split reads.
 */
export function packSignTables(
  groups: Int8Array | null,
  categories: Int8Array | null,
  width: number,
  out?: Float32Array,
): Float32Array {
  const packed = out && out.length >= width * 2 ? out : new Float32Array(width * 2);
  for (let i = 0; i < width; i++) {
    packed[i] = groups && i < groups.length ? groups[i] : 1;
    packed[width + i] = categories && i < categories.length ? categories[i] : 0;
  }
  return packed;
}

/**
 * The second table a frame takes: the split's category signs, the Compare window's groups shown, or in the team colours
 * each team's place in the palette (`teamSlots` in colors.ts), which the shaders read instead of its place in the list.
 */
export function secondTable(p: { splitMode: number; splitSign: Int8Array | null; heat: { teamColors: boolean } }): Int8Array | null {
  return p.splitMode === 1 || p.splitMode === 3 || (p.splitMode === 0 && p.heat.teamColors) ? p.splitSign : null;
}

/** Rows on each side of the difference; see `splitSideCounts`. */
export interface SideCounts {
  positive: number;
  negative: number;
  /** False when only every so-many-th row was read and the totals scaled up. */
  exact: boolean;
  /**
   * Matches (sessions) with any row on each side, 0 and 0 where the data has no
   * session column. Exact even when the rows were sampled: a match long enough to
   * count is read many times over by the stride.
   */
  positiveMatches?: number;
  negativeMatches?: number;
}

/**
 * Rows on each side of the difference among rows `[rowLo, rowHi)`.
 *
 * By the rules the shader signs rows with - the filters, the group table, the
 * split - and not by the view: the distance cull and the slice follow the
 * camera, and a side's share of the data should not change because the camera
 * moved. Reads every row up to `maxRows`, then every so-many-th one and scales
 * up. All at once here (the panels, the tests); the engine counts a slice of
 * rows a frame with `sideCountSteps`, so a new split never stalls a frame.
 */
export function splitSideCounts(
  ds: Dataset,
  rowLo: number,
  rowHi: number,
  filters: ActiveFilter[],
  teamSign: Int8Array | null,
  split: SplitTable,
  maxRows = 4_000_000,
): SideCounts {
  const steps = sideCountSteps(ds, rowLo, rowHi, filters, teamSign, split, maxRows, Infinity);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * `splitSideCounts` a slice at a time: yields after every `slice` rows read,
 * returns the counts. The tables it is given must not change while it runs
 * (the engine starts a new count when they do).
 */
export function* sideCountSteps(
  ds: Dataset,
  rowLo: number,
  rowHi: number,
  filters: ActiveFilter[],
  teamSign: Int8Array | null,
  split: SplitTable,
  maxRows = 4_000_000,
  slice = 65_536,
): Generator<void, SideCounts, void> {
  const lo = Math.max(0, rowLo);
  const hi = Math.min(ds.count, rowHi);
  const span = hi - lo;
  if (span <= 0 || split.problem) return { positive: 0, negative: 0, exact: true };
  const stride = Math.max(1, Math.ceil(span / Math.max(1, maxRows)));
  const resolved = filters.map((f) => ({ f, data: filterColumnData(ds, f.column) }));
  // A filter whose column is gone passes nothing, in the shaders as here.
  if (resolved.some((r) => !r.data)) return { positive: 0, negative: 0, exact: stride === 1 };
  const splitData = split.mode !== 0 && split.column ? filterColumnData(ds, split.column) : null;
  if (split.mode !== 0 && !splitData) return { positive: 0, negative: 0, exact: stride === 1 };
  const team = ds.teamId;
  // Which side each match has rows on: bit 1 the + side, bit 2 the − side.
  const session = ds.sessionId;
  const seen = session && ds.sessionLabels.length ? new Uint8Array(ds.sessionLabels.length) : null;
  let pos = 0;
  let neg = 0;
  const fs = resolved.map((r) => r.f);
  const cols = resolved.map((r) => r.data!);
  let read = 0;
  for (let i = lo; i < hi; i += stride) {
    if (++read >= slice) {
      read = 0;
      yield;
    }
    if (!Number.isFinite(ds.px[i])) continue;
    if (!rowPasses(fs, cols, i)) continue;
    const g = team ? team[i] : 0;
    const groupSign = teamSign && g < teamSign.length ? teamSign[g] : 1;
    let sign = groupSign;
    if (split.mode !== 0) {
      if (groupSign === 0) continue;
      const v = splitData![i];
      if (split.mode === 1 || split.mode === 3) {
        const cat = Math.round(v);
        sign = split.sign && cat >= 0 && cat < split.sign.length ? split.sign[cat] : 0;
      } else {
        sign =
          v >= split.positiveRange[0] && v <= split.positiveRange[1]
            ? 1
            : v >= split.negativeRange[0] && v <= split.negativeRange[1]
              ? -1
              : 0;
      }
    }
    if (sign > 0) pos++;
    else if (sign < 0) neg++;
    else continue;
    if (seen) {
      const m = session![i];
      if (m < seen.length) seen[m] |= sign > 0 ? 1 : 2;
    }
  }
  let pm = 0;
  let nm = 0;
  if (seen) {
    for (let m = 0; m < seen.length; m++) {
      if (seen[m] & 1) pm++;
      if (seen[m] & 2) nm++;
    }
  }
  const out: SideCounts = { positive: pos * stride, negative: neg * stride, exact: stride === 1 };
  if (seen) {
    out.positiveMatches = pm;
    out.negativeMatches = nm;
  }
  return out;
}

/**
 * Per-side weights that compare shares rather than counts.
 *
 * Each side is scaled as if it held half of all the rows on either side, so a
 * side with five times the rows of the other no longer covers the picture by
 * sheer number: the colour then says where each side is *proportionally* more
 * common. The total weight is unchanged, so the exposure carries over. 1 and 1
 * when either side is empty, since there is then no comparison to normalise.
 */
export function sideScales(counts: { positive: number; negative: number }): [number, number] {
  const { positive, negative } = counts;
  if (!(positive > 0 && negative > 0)) return [1, 1];
  const half = (positive + negative) / 2;
  return [half / positive, half / negative];
}

/**
 * Per-side weights that compare one match of each side: each side divided by
 * the matches it has rows in, scaled as if each side had half of the matches
 * (as `sideScales` does with rows, so the exposure roughly carries over). Won against lost with the + side's seven matches won
 * and the − side's four lost then reads as the heat of a match won against
 * that of a match lost - not as the side that played more matches being
 * hotter everywhere. Falls back to the row shares where the data has no
 * matches to count.
 */
export function matchScales(counts: SideCounts): [number, number] {
  const p = counts.positiveMatches ?? 0;
  const n = counts.negativeMatches ?? 0;
  if (!(p > 0 && n > 0)) return sideScales(counts);
  return sideScales({ positive: p, negative: n });
}
