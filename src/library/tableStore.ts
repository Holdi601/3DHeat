/**
 * What the Library's tree and its table of matches share: the groups, in which
 * order the maps stand, what is folded, and which group a match is of. The
 * rows themselves are fetched where one looks (`useRows`).
 */

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { create } from 'zustand';
import { useAutoLevel } from '../ui/panels/autoLevel';
import { lib, type Filter, type Group, type Item } from './api';
import { byMap, groupFilter, type MapGroups } from './groups';
import { PAGE, useLibrary } from './store';
import { listed, mapKey, typeKey, type Folds, type TreeOrder } from './table';

interface TableState extends Pick<Folds, 'by' | 'whole'> {
  order: TreeOrder;
  /** The group of each match the table has met, by its id. */
  of: ReadonlyMap<number, string>;
  setOrder: (order: TreeOrder) => void;
  fold: (key: string, open: boolean) => void;
  showWhole: (key: string) => void;
}

export const useTable = create<TableState>((set) => ({
  order: 'most',
  by: {},
  whole: {},
  of: new Map(),
  setOrder: (order) => set({ order }),
  fold: (key, open) => set((s) => ({ by: { ...s.by, [key]: open } })),
  showWhole: (key) => set((s) => ({ whole: { ...s.whole, [key]: true } })),
}));

/** Notes which group these matches are of. */
export function know(ids: readonly number[], g: Group): void {
  const of = new Map(useTable.getState().of);
  const key = typeKey(g);
  for (const id of ids) of.set(id, key);
  useTable.setState({ of });
}

/** The groups of a filter under their maps, again when the catalogue or the filter changes; null until they are there. */
export function useMaps(filter: Filter): MapGroups[] | null {
  // The filters' counts come again with every change of the catalogue: so do the groups.
  const facets = useLibrary((s) => s.facets);
  const [maps, setMaps] = useState<MapGroups[] | null>(null);
  const asked = JSON.stringify(filter);
  useEffect(() => {
    let live = true;
    lib
      .groups(JSON.parse(asked) as Filter)
      .then((r) => live && setMaps(byMap(r.groups)))
      .catch(() => live && setMaps((m) => m ?? []));
    return () => {
      live = false;
    };
  }, [asked, facets]);
  return maps;
}

/** The map open in the view, as the catalogue's key among `maps`; null when it is none of them. */
export function useCurrentMap(maps: MapGroups[] | null): string | null {
  const map = useAutoLevel((s) => s.wanted?.map ?? '').toLowerCase();
  const m = map ? maps?.find((x) => x.map?.toLowerCase() === map) : undefined;
  return m ? mapKey(m) : null;
}

/** The rows of the groups, a page of 200 at a time, in the listing's order; the old ones stay until the new are there. */
export function useRows(filter: Filter, sort: string, desc: boolean): { row: (g: Group, i: number) => Item | undefined; want: (g: Group, from: number, to: number) => void } {
  const facets = useLibrary((s) => s.facets);
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const asked = JSON.stringify([filter, sort, desc]);
  const held = useRef({ asked, facets, pages: new Map<string, { items: Item[]; old: boolean }>(), under: new Set<string>() });
  if (held.current.asked !== asked) held.current = { asked, facets, pages: new Map(), under: new Set() };
  else if (held.current.facets !== facets) {
    held.current.facets = facets;
    for (const p of held.current.pages.values()) p.old = true;
  }
  const row = (g: Group, i: number) => held.current.pages.get(`${typeKey(g)}:${Math.floor(i / PAGE)}`)?.items[i % PAGE];
  const want = useCallback(
    (g: Group, from: number, to: number) => {
      const h = held.current;
      for (let n = Math.floor(from / PAGE); n * PAGE < to; n++) {
        const key = `${typeKey(g)}:${n}`;
        const p = h.pages.get(key);
        if ((p && !p.old) || h.under.has(key)) continue;
        h.under.add(key);
        lib
          .items(listed(groupFilter(filter, g)), sort, desc, n * PAGE, PAGE)
          .then((r) => {
            h.pages.set(key, { items: r.items, old: false });
            know(r.items.map((x) => x.id), g);
            if (held.current === h) draw();
          })
          .catch(() => {})
          .finally(() => h.under.delete(key));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [asked, facets],
  );
  return { row, want };
}

/** Ticks every match of these groups, or takes them all off again. */
export async function tickGroups(groups: readonly Group[], on: boolean): Promise<void> {
  const { filter } = useLibrary.getState();
  const lists = await Promise.all(groups.map((g) => lib.ids(listed(groupFilter(filter, g)), 'started', false).then((r) => ({ g, ids: r.ids }))));
  for (const { g, ids } of lists) know(ids, g);
  const selected = new Set(useLibrary.getState().selected);
  for (const { ids } of lists) for (const id of ids) if (on) selected.add(id); else selected.delete(id);
  useLibrary.setState({ selected });
}
