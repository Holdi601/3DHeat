/**
 * The Library's table of matches under map, mode and type (LibraryTable.tsx),
 * worked out from the catalogue's groups alone: which headings stand open,
 * where every line lies (a group of 5,000 matches is one stretch, its rows are
 * fetched where one looks), what is picked, and an event's short name.
 */

import type { Filter, Group, Item } from './api';
import { gameName, kindName } from './games';
import type { MapGroups, ModeGroups } from './groups';
import { shownTitle } from './look';
import { plainMap } from './plain';

/** With more matches than this every group starts folded: one line a map. */
export const FOLD_OVER = 200;
/** Rows of a group shown in a small list before "n more". */
export const FIRST_ROWS = 5;

export const mapKey = (g: Pick<Group, 'game' | 'map'>) => JSON.stringify([g.game, g.map]);
export const modeKey = (g: Pick<Group, 'game' | 'map' | 'mode'>) => JSON.stringify([g.game, g.map, g.mode]);
export const typeKey = (g: Pick<Group, 'game' | 'map' | 'mode' | 'type'>) => JSON.stringify([g.game, g.map, g.mode, g.type]);

/** The matches of a group the table lists: what opens as it is and is there now, as the groups count them. */
export function listed(f: Filter): Filter {
  const kinds = ['match', 'recording'];
  return { ...f, kind: f.kind?.length ? f.kind.filter((k) => kinds.includes(k)) : kinds, missing: false };
}

export type TreeOrder = 'most' | 'last' | 'name';

/** The maps in the order picked; the modes and types under them stay by name. */
export function ordered(maps: MapGroups[], by: TreeOrder): MapGroups[] {
  if (by === 'name') return [...maps].sort((a, b) => Number(a.map === null) - Number(b.map === null) || (a.map ?? '').localeCompare(b.map ?? '', undefined, { sensitivity: 'base', numeric: true }));
  const last = (m: MapGroups) => Math.max(0, ...m.modes.flatMap((x) => x.groups.map((g) => g.last ?? 0)));
  const value = by === 'most' ? (m: MapGroups) => m.count : last;
  return [...maps].sort((a, b) => value(b) - value(a));
}

/** The maps with only what fits `words` in a map's, mode's or type's name; the path to each hit stays. */
export function found(maps: MapGroups[], words: string, nameOf: (m: MapGroups) => string): MapGroups[] {
  const q = words.trim().toLowerCase();
  if (!q) return maps;
  const has = (s: string | null) => (s ?? '').toLowerCase().includes(q);
  return maps.flatMap((m) => {
    if (has(m.map) || has(plainMap(m.game, m.map)) || nameOf(m).toLowerCase().includes(q)) return [m];
    const modes = m.modes.flatMap((x) => (has(x.mode) ? [x] : x.groups.some((g) => has(g.type)) ? [{ ...x, groups: x.groups.filter((g) => has(g.type)) }] : []));
    return modes.length ? [{ ...m, modes }] : [];
  });
}

export type Line =
  | { kind: 'map'; y: number; h: number; key: string; m: MapGroups; open: boolean }
  | { kind: 'mode'; y: number; h: number; key: string; m: MapGroups; mode: ModeGroups; leaf: Group | null; open: boolean }
  | { kind: 'type'; y: number; h: number; key: string; m: MapGroups; mode: ModeGroups; leaf: Group; open: boolean }
  | { kind: 'rows'; y: number; h: number; key: string; m: MapGroups; leaf: Group; count: number }
  | { kind: 'more'; y: number; h: number; key: string; m: MapGroups; leaf: Group; count: number };

export const HEIGHT = { map: 46, mode: 42, type: 32, row: 28, more: 28 } as const;

export interface Folds {
  /** What was folded or unfolded by hand, by key. */
  by: Readonly<Record<string, boolean>>;
  /** Small groups shown whole ("n more" was pressed), by the type's key. */
  whole: Readonly<Record<string, boolean>>;
  /** The map open in the view, by its key: it starts unfolded down to its types. */
  current: string | null;
}

/** Every line of the table from the top down, and the height of them all. A heading with one thing under it is one line for both. */
export function layOut(maps: MapGroups[], f: Folds): { lines: Line[]; height: number; total: number } {
  const total = maps.reduce((a, m) => a + m.count, 0);
  const big = total > FOLD_OVER;
  const lines: Line[] = [];
  let y = 0;
  const put = (l: Record<string, unknown> & { kind: Line['kind'] }, h: number) => {
    lines.push({ ...l, y, h } as unknown as Line);
    y += h;
  };
  const rows = (m: MapGroups, leaf: Group) => {
    const key = typeKey(leaf);
    const n = big || f.whole[key] ? leaf.count : Math.min(FIRST_ROWS, leaf.count);
    put({ kind: 'rows', key, m, leaf, count: n }, n * HEIGHT.row);
    if (n < leaf.count) put({ kind: 'more', key, m, leaf, count: leaf.count - n }, HEIGHT.more);
  };
  for (const m of maps) {
    const here = mapKey(m) === f.current;
    const many = m.modes.length > 1;
    if (many) {
      const open = f.by[mapKey(m)] ?? (!big || here);
      put({ kind: 'map', key: mapKey(m), m, open }, HEIGHT.map);
      if (!open) continue;
    }
    for (const mode of m.modes) {
      const leaf = mode.groups.length === 1 ? mode.groups[0] : null;
      const key = leaf ? typeKey(leaf) : modeKey({ game: m.game, map: m.map, mode: mode.mode });
      const open = f.by[key] ?? (!big || (!leaf && here));
      put({ kind: 'mode', key, m, mode, leaf, open }, HEIGHT.mode);
      if (!open) continue;
      if (leaf) {
        rows(m, leaf);
        continue;
      }
      for (const g of mode.groups) {
        const on = f.by[typeKey(g)] ?? !big;
        put({ kind: 'type', key: typeKey(g), m, mode, leaf: g, open: on }, HEIGHT.type);
        if (on) rows(m, g);
      }
    }
  }
  return { lines, height: y, total };
}

/** The first line that reaches below `top` (the lines lie in order). */
export function firstLine(lines: readonly Line[], top: number): number {
  let a = 0;
  let b = lines.length;
  while (a < b) {
    const mid = (a + b) >> 1;
    if (lines[mid].y + lines[mid].h > top) b = mid;
    else a = mid + 1;
  }
  return a;
}

/** The rows of a stretch in sight, from and to (not included). */
export function rowsIn(l: Extract<Line, { kind: 'rows' }>, top: number, bottom: number): [number, number] {
  return [Math.max(0, Math.floor((top - l.y) / HEIGHT.row)), Math.min(l.count, Math.ceil((bottom - l.y) / HEIGHT.row))];
}

export interface Picked {
  n: number;
  /** How many of each type's group. */
  by: Map<string, number>;
  maps: Set<string>;
  modes: Set<string>;
  types: Set<string>;
}

/** What is picked, by group. `of`: the group of a match, for those the table knows. */
export function pickedOf(selected: ReadonlySet<number>, of: ReadonlyMap<number, string>): Picked {
  const p: Picked = { n: selected.size, by: new Map(), maps: new Set(), modes: new Set(), types: new Set() };
  for (const id of selected) {
    const k = of.get(id);
    if (k) p.by.set(k, (p.by.get(k) ?? 0) + 1);
  }
  for (const k of p.by.keys()) {
    const [game, map, mode, type] = JSON.parse(k) as (string | null)[];
    p.maps.add(mapKey({ game, map }));
    p.modes.add(modeKey({ game, map, mode }));
    p.types.add(JSON.stringify(type));
  }
  return p;
}

/** Whether all, some or none of these groups' matches are picked. */
export function tickOf(p: Picked, groups: readonly Group[]): 'all' | 'some' | 'none' {
  let has = 0;
  let of = 0;
  for (const g of groups) {
    has += Math.min(g.count, p.by.get(typeKey(g)) ?? 0);
    of += g.count;
  }
  return !has ? 'none' : has >= of ? 'all' : 'some';
}

/**
 * An event in a few letters with its year ("HC 2026"): as the file's name has it (`_HC-2026_`), else the first
 * letters of its words. A short name stays as it is.
 */
export function eventShort(it: Pick<Item, 'name' | 'event' | 'started'>): string {
  const named = /_([A-Za-z0-9]{1,12})-(20\d\d)(?=[_.])/.exec(it.name);
  if (named) return `${named[1]} ${named[2]}`;
  const full = it.event?.trim();
  if (!full) return '';
  const year = /\b20\d\d\b/.exec(full)?.[0] ?? (it.started ? String(new Date(it.started).getUTCFullYear()) : '');
  const words = full.replace(/\b20\d\d\b/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const short = words.join(' ').length <= 8 ? words.join(' ') : words.map((w) => (/^\d+$/.test(w) || (w.length <= 4 && w === w.toUpperCase()) ? w : w[0].toUpperCase())).join('');
  return [short, year].filter(Boolean).join(' ');
}

/** A match by its two teams, else its own title. */
export const matchName = (it: Parameters<typeof shownTitle>[0]): string => shownTitle(it, { game: gameName, kind: kindName });
