/** The order the list of units is in: its columns, and the units sorted as the list is now, for what steps through them. */

import { t } from '../../i18n';
import type { Dataset } from '../../state/types';
import { sortList } from '../sort/order';
import { keptSort, naturalDir, type SortOption } from '../sort/useSort';
import { teamName } from './replayView';
import { sortUnits, tracksShown, type Unit } from './units';

export const UNIT_SORT = 'replay.units';

export const unitSorts = (d: Dataset | null): SortOption<Unit>[] => [
  { id: 'name', label: t('ui.sort.name'), key: (u) => u.name },
  { id: 'team', label: t('ui.sort.team'), key: (u) => (d && u.team >= 0 ? teamName(d, u.team) : null) },
  { id: 'vehicle', label: t('ui.sort.vehicle'), key: (u) => u.vehicle },
  // The vehicle's class by the game's catalogue: tanks with tanks, fighters with fighters.
  { id: 'kind', label: t('ui.sort.kind'), key: (u) => u.vehicleClass ?? null },
  { id: 'time', label: t('ui.sort.time'), key: (u) => tracksShown(u).spans[0]?.[0], kind: 'number', dir: 'asc' },
];

/** Name order first (quick, by rank); another sort refines it, so ties stay by name. */
export function sortedUnits(units: Unit[], option: SortOption<Unit>, dir: 'asc' | 'desc', language: string): Unit[] {
  const named = sortUnits(units);
  return option.id === 'name' ? sortList(named, null, 'text', dir) : sortList(named, option.key, option.kind ?? 'text', dir, language);
}

/** `units` as the list shows them now. */
export function orderUnits(d: Dataset, units: Unit[], language: string): Unit[] {
  const options = unitSorts(d);
  const kept = keptSort(UNIT_SORT);
  const option = options.find((o) => o.id === kept?.by) ?? options[0];
  return sortedUnits(units, option, kept?.dir ?? naturalDir(option), language);
}
