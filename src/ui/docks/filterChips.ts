/**
 * The filters in force as chips, in words, and the list of the ones used
 * before. A chip is one filter of the store, no copy of it; the list keeps
 * them by name, per game, so it fits the next match of that game.
 */

import { teamName } from '../replay/replayView';
import { create } from 'zustand';
import { CANON, EVENT_COLUMN, eventKindOf } from '../../data/canonical';
import { wonLostKept } from '../../data/wonLost';
import { stanceKept } from '../../figures/stanceFilter';
import { partHitKept } from '../../person/partHitFilter';
import { personStateColumns, stateFilterOf } from '../../person/personStates';
import { toFilterSpec } from '../../insights/apply';
import { int, num, t } from '../../i18n';
import { filterIsActive } from '../../render/filterTables';
import { filterToSaved, type SavedFilter } from '../../state/savedViews';
import type { Dataset, FilterSpec } from '../../state/types';
import { columnLabel, listed, valueLabel } from '../panels/FilterPanel';

/** Values named in a chip before "+n". */
const NAMED = 2;
const few = (names: string[], most = NAMED) => (names.length > most ? `${names.slice(0, most).join(', ')} +${int(names.length - most)}` : names.join(', '));

const digits = (v: number) => (Number.isInteger(v) || Math.abs(v) >= 100 ? 0 : 1);

/** Which units a filter on persons leaves in and takes out, by name: a unit is out once none of its tracks is in. */
export interface UnitsLeft {
  shown: string[];
  hidden: string[];
}

/** A filter in the words of its chip. */
export function chipWords(d: Dataset, f: FilterSpec, units?: UnitsLeft): string {
  const stance = stanceKept(f, d);
  if (stance) return `${t('replay.field.stance')}: ${t(`docks.stance.${stance}`)}`;
  const people = stateFilterOf(f, personStateColumns(d));
  if (people) {
    const [name, key] = people.kind === 'holds' ? ['replay.field.weapon', 'hold'] : people.kind === 'states' ? ['replay.field.state', 'state'] : ['replay.field.side', 'side'];
    return t('docks.filter.without', { name: t(name), values: few(people.values.map((v) => t(`docks.people.${key}.${v}`))) });
  }
  const part = partHitKept(f, d);
  if (part) return `${t('docks.partHit.title')}: ${t(`docks.partHit.${part}`)}`;
  if (f.kind === 'range') {
    const col = d.attrs.find((a) => a.name === f.column);
    const name = columnLabel(f.column);
    const kept = wonLostKept(f, d);
    if (kept) return `${name}: ${t(`heat.filterPanel.outcome.${kept}`)}`;
    if (f.min === f.max) return `${name}: ${num(f.min, digits(f.min))}`;
    if (col && f.min <= col.min) return t('docks.filter.upTo', { name, value: num(f.max, digits(f.max)) });
    if (col && f.max >= col.max) return t('docks.filter.from', { name, value: num(f.min, digits(f.min)) });
    return `${name}: ${num(f.min, digits(f.min))} – ${num(f.max, digits(f.max))}`;
  }
  if (f.kind === 'categories') {
    const col = d.attrs.find((a) => a.name === f.column);
    // Single values of a number column (rounds 3 and 7): the numbers themselves.
    if (col && !col.categories) return `${columnLabel(f.column)}: ${few(f.allowed.map((v) => int(v)))}`;
    const cats = col?.categories ?? [];
    const names = f.allowed.map((i) => (cats[i] ? valueLabel(f.column, cats[i]) : t('heat.filterPanel.empty')));
    const out = cats.length - f.allowed.length;
    const name = f.column === CANON.event ? t('docks.filter.kind') : columnLabel(f.column);
    // Only a few taken out of many: those say more.
    if (f.column !== CANON.event && names.length > NAMED && out > 0 && out <= NAMED) {
      const left = new Set(f.allowed);
      return t('docks.filter.without', { name, values: few(cats.flatMap((c, i) => (left.has(i) ? [] : [valueLabel(f.column, c)]))) });
    }
    return `${name}: ${few(names) || '—'}`;
  }
  if (f.kind === 'persons') {
    const shown = units?.shown ?? f.allowed.map((i) => d.personLabels[i]);
    const hidden = units ? units.hidden.length : d.personLabels.length - f.allowed.length;
    return shown.length <= 2 ? t('docks.filter.only', { names: shown.join(', ') || '—' }) : t('docks.filter.hidden', { count: hidden });
  }
  return t('docks.filter.only', { names: few(f.allowed.map((i) => teamName(d, i) || (d.teamLabels[i] ?? String(i)))) });
}

/** The filters there are chips for: what restricts something. The six buttons' choice is one of them. */
export const chipsOf = (d: Dataset, filters: readonly FilterSpec[]): FilterSpec[] => filters.filter((f) => (f.kind === 'teams' ? f.allowed.length < d.teamLabels.length : filterIsActive(d, f)));

const slot = (f: FilterSpec) => (f.kind === 'range' || f.kind === 'categories' ? `c:${f.column}` : f.kind);

/** With `f` in place of what is on the same column. */
export const withFilter = (filters: readonly FilterSpec[], f: FilterSpec): FilterSpec[] => [...filters.filter((x) => slot(x) !== slot(f)), f];
export const without = (filters: readonly FilterSpec[], f: FilterSpec): FilterSpec[] => filters.filter((x) => slot(x) !== slot(f));

/** The columns a filter is most often made on, first in the menu; the rest are on the Filter page. */
const FIRST = [CANON.event, 'weapon', 'weapontype', 'speed', 'distance', 'range', 'round', 'matchwon', 'roundwon'];
/** So many lines "Filter by" has. */
export const OFFERED = 7;

export function offered(d: Dataset): string[] {
  const rank = (name: string) => {
    const i = FIRST.findIndex((x) => x.toLowerCase() === name.trim().toLowerCase().replace(/[\s_]/g, '') || x === name);
    return i < 0 ? FIRST.length : i;
  };
  const all = listed(d.attrs).filter((a) => (a.kind === 'number' || (a.categories?.length ?? 0) > 1) && !sameAsEventType(d, a.name));
  return [...all].sort((a, b) => rank(a.name) - rank(b.name)).slice(0, OFFERED).map((a) => a.name);
}

/**
 * The recording's own event column says nothing "Event type" does not, when each of its words is one of the types:
 * then only "Event type" is offered. Where it holds more (CS2's plant, which the types call other), both are, the
 * file's as "Event as recorded".
 */
export function sameAsEventType(d: Pick<Dataset, 'attrs'>, name: string): boolean {
  if (name === CANON.event || !EVENT_COLUMN.test(name.trim()) || !d.attrs.some((a) => a.name === CANON.event)) return false;
  const a = d.attrs.find((x) => x.name === name);
  return !!a?.categories?.length && a.categories.every((c) => eventKindOf(c) !== 'other');
}

/* ----------------------------------------------------------- used before */

/** So many are kept a game. */
export const KEPT = 5;
const KEY = '3dheat.filtersUsed';

type Used = Record<string, SavedFilter[]>;

function kept(): Used {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export const useUsedFilters = create<{ used: Used }>()(() => ({ used: kept() }));

const alike = (a: SavedFilter, b: SavedFilter) => JSON.stringify(a) === JSON.stringify(b);

/** A filter switched off goes to the top of its game's list, the oldest falls off. */
export function rememberFilter(game: string, d: Dataset, f: FilterSpec): void {
  const labels = { categories: (c: string) => d.attrs.find((a) => a.name === c)?.categories, teams: d.teamLabels, persons: d.personLabels };
  const s = filterToSaved(f, labels);
  // Whom one looked at in one match says nothing in the next.
  if (!s || s.by === 'person') return;
  const { used } = useUsedFilters.getState();
  const next = { ...used, [game]: [s, ...(used[game] ?? []).filter((x) => !alike(x, s))].slice(0, KEPT) };
  useUsedFilters.setState({ used: next });
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Kept for this visit.
  }
}

/** The list as filters on this data: what it has no column or value for is left out, and what is on already. */
export function usedHere(d: Dataset, list: readonly SavedFilter[] | undefined, filters: readonly FilterSpec[]): FilterSpec[] {
  const on = new Set(filters.map((f) => JSON.stringify(f)));
  return (list ?? []).flatMap((s) => {
    const f = s.by === 'range' ? (d.attrs.some((a) => a.name === s.column && a.kind === 'number') ? ({ kind: 'range', column: s.column, min: s.min, max: s.max } as FilterSpec) : null) : toFilterSpec(d, s);
    return f && !on.has(JSON.stringify(f)) ? [f] : [];
  });
}
