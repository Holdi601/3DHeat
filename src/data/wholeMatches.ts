import { containerOf } from './container';
import type { PickedFile } from './filePick';

/**
 * Whole matches: when a pick is too big for memory, load some of its matches
 * with every row they hold, rather than every Nth row of all of them.
 *
 * A stride thins every match alike, which keeps the heat's shape and loses
 * what a single match is - a replay, a fight, who was where at what moment.
 * Loading fewer matches whole keeps all of that for the ones loaded. Which
 * ones is the user's call (newest first by default); how many is the memory
 * budget's, worked out by the same fit check that would have picked the stride
 * (`checkFit`), so the two can never disagree about what fits.
 *
 * Everything here is read from what the pick already told us without loading
 * a row: each file's row count (Parquet footers, `measureSelection`) and each
 * container's manifest (map, mode, start time, players).
 */

export interface MatchUnit {
  /** The match's name: its container's or table's file name without extensions. Stable across machines. */
  id: string;
  /** Its tables, as picked (a container's tables come together). */
  tables: PickedFile[];
  rows: number;
  bytes: number;
  /** When it was played, ms since 1970; from the manifest, else the file name, else the file's date. */
  started: number | null;
  map: string | null;
  mode: string | null;
  /** Names the manifest gives, where it gives any. */
  players: string[];
}

export type MatchOrder = 'newest' | 'oldest' | 'random' | 'hand';
export type MatchBalance = 'none' | 'maps' | 'modes';

export interface MatchFilter {
  /** '' = any. */
  map: string;
  mode: string;
  /** `YYYY-MM-DD`, inclusive; '' = open. */
  from: string;
  to: string;
  /** Part of a player's name; '' = any. */
  player: string;
  /** Part of the match's name; '' = any. */
  name: string;
}

export interface SubsetChoice {
  order: MatchOrder;
  /** The random sample's seed: the same seed picks the same matches. */
  seed: number;
  balance: MatchBalance;
  filter: MatchFilter;
  /** Picked by hand (match ids), for `order: 'hand'`. */
  hand: string[];
  /** How many to load; 0 = as many as fit. */
  count: number;
}

export const NO_FILTER: MatchFilter = {
  map: '',
  mode: '',
  from: '',
  to: '',
  player: '',
  name: '',
};

export const DEFAULT_CHOICE: SubsetChoice = {
  order: 'newest',
  seed: 1,
  balance: 'none',
  filter: NO_FILTER,
  hand: [],
  count: 0,
};

const EXT = /(\.(3dheat|parquet|pq|csv|tsv|txt|gz|zip|acmi|jsonl|json|gpx|fit|kmz|kml|ocap))+$/i;

export const matchStem = (name: string): string => name.replace(EXT, '');

/** A date and time in a file name (`..._2026-11-23_04-57-56_...`), as UTC ms; null when there is none. */
export function dateInName(name: string): number | null {
  const m = /(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?:[ T_-]+(\d{2})[-_.:h]?(\d{2})(?:[-_.:m]?(\d{2}))?)?/.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

/** Player names a manifest gives: `players` at its top, in an extension, or in its `matches`. */
export function playersOf(manifest: Record<string, unknown> | null | undefined): string[] {
  if (!manifest) return [];
  const out = new Set<string>();
  const take = (v: unknown) => {
    if (Array.isArray(v)) {
      for (const x of v) {
        if (typeof x === 'string') out.add(x);
        else if (x && typeof x === 'object') {
          const o = x as Record<string, unknown>;
          const n = o.name ?? o.nick ?? o.player;
          if (typeof n === 'string') out.add(n);
        }
      }
    } else if (v && typeof v === 'object') for (const k of Object.keys(v)) out.add(k);
  };
  take(manifest.players);
  const ext = manifest.extensions;
  if (ext && typeof ext === 'object') for (const e of Object.values(ext)) if (e && typeof e === 'object') take((e as Record<string, unknown>).players);
  if (Array.isArray(manifest.matches)) for (const m of manifest.matches) if (m && typeof m === 'object') take((m as Record<string, unknown>).players);
  return [...out].slice(0, 1000);
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * The pick as matches: one a container (its tables together), else one a
 * table. `perFile` are the rows of each of `picked` (`SelectionSize.perFile`);
 * without them the rows are shared out by file size.
 */
export function matchUnits(picked: readonly PickedFile[], perFile: readonly number[] | null | undefined, totalRows: number): MatchUnit[] {
  const totalBytes = picked.reduce((s, p) => s + p.file.size, 0);
  const byKey = new Map<unknown, MatchUnit>();
  const out: MatchUnit[] = [];
  picked.forEach((p, i) => {
    const c = containerOf(p.file);
    const key = c ? c.file : p.file;
    const rows = perFile && perFile.length === picked.length ? perFile[i] : totalBytes > 0 ? Math.round((totalRows * p.file.size) / totalBytes) : 0;
    let u = byKey.get(key);
    if (!u) {
      const name = c ? c.file.name : p.file.name;
      const man = c?.manifest as Record<string, unknown> | undefined;
      const started = Date.parse(text(man?.started) ?? '');
      u = {
        id: text(man?.match) ?? matchStem(name),
        tables: [],
        rows: 0,
        bytes: 0,
        started: Number.isFinite(started) ? started : (dateInName(name) ?? ((c ? c.file : p.file).lastModified || null)),
        map: text(man?.map),
        mode: text(man?.mode),
        players: playersOf(man),
      };
      byKey.set(key, u);
      out.push(u);
    }
    u.tables.push(p);
    u.rows += rows;
    u.bytes += p.file.size;
  });
  return out;
}

/** The day of a time as `YYYY-MM-DD` (UTC, as the file names and manifests give them). */
export const dayOf = (ms: number | null): string => (ms === null ? '' : new Date(ms).toISOString().slice(0, 10));

export function passesFilter(u: MatchUnit, f: MatchFilter): boolean {
  if (f.map && u.map !== f.map) return false;
  if (f.mode && u.mode !== f.mode) return false;
  const day = dayOf(u.started);
  if (f.from && (!day || day < f.from)) return false;
  if (f.to && (!day || day > f.to)) return false;
  if (f.name && !u.id.toLowerCase().includes(f.name.toLowerCase())) return false;
  if (f.player) {
    const p = f.player.toLowerCase();
    if (!u.players.some((n) => n.toLowerCase().includes(p))) return false;
  }
  return true;
}

/** A small seeded generator (mulberry32): the same seed, the same sample, on every machine. */
function random(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const byId = (a: MatchUnit, b: MatchUnit) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const newest = (a: MatchUnit, b: MatchUnit) => (b.started ?? -Infinity) - (a.started ?? -Infinity) || byId(a, b);

/** Round robin over groups, each in its own order: any first N are spread as evenly as N allows. */
function spread(list: MatchUnit[], key: (u: MatchUnit) => string): MatchUnit[] {
  const groups = new Map<string, MatchUnit[]>();
  for (const u of list) {
    const k = key(u);
    const g = groups.get(k);
    if (g) g.push(u);
    else groups.set(k, [u]);
  }
  if (groups.size < 2) return list;
  const lists = [...groups.values()];
  const out: MatchUnit[] = [];
  for (let i = 0; out.length < list.length; i++) for (const g of lists) if (i < g.length) out.push(g[i]);
  return out;
}

/**
 * The matches the choice allows, in the order they are taken: filtered, then
 * newest / oldest / a seeded shuffle, spread across maps or modes when asked.
 * Picked by hand: the ones ticked, newest first.
 */
export function orderMatches(units: readonly MatchUnit[], c: SubsetChoice): MatchUnit[] {
  let list = units.filter((u) => passesFilter(u, c.filter));
  if (c.order === 'hand') {
    const want = new Set(c.hand);
    return list.filter((u) => want.has(u.id)).sort(newest);
  }
  if (c.order === 'random') {
    // From a fixed order, so the sample does not depend on the order the files were picked in.
    list.sort(byId);
    const r = random(c.seed);
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
  } else {
    list.sort(newest);
    if (c.order === 'oldest') list.reverse();
  }
  if (c.balance === 'maps') list = spread(list, (u) => u.map ?? '');
  else if (c.balance === 'modes') list = spread(list, (u) => u.mode ?? '');
  return list;
}

/**
 * How many of `ordered`, from the first, fit: the largest N whose rows and
 * tables `fits` accepts. Binary search on the running totals, as cost only
 * grows with every match added.
 */
export function wholeMatchesThatFit(ordered: readonly MatchUnit[], fits: (rows: number, tables: number) => boolean): number {
  const rows = [0];
  const tables = [0];
  for (const u of ordered) {
    rows.push(rows[rows.length - 1] + u.rows);
    tables.push(tables[tables.length - 1] + u.tables.length);
  }
  let lo = 0;
  let hi = ordered.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(rows[mid], tables[mid])) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The matches a choice loads: the hand-picked ones, else the first `count` (or as many as fit). */
export function chosenMatches(ordered: readonly MatchUnit[], c: SubsetChoice, maxFit: number): MatchUnit[] {
  if (c.order === 'hand') return ordered.slice();
  return ordered.slice(0, c.count > 0 ? Math.min(c.count, ordered.length) : maxFit);
}

/** How many of `list` are on each map (or mode), most first. */
export function countBy(list: readonly MatchUnit[], by: 'map' | 'mode'): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const u of list) {
    const k = u[by] ?? '';
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}
