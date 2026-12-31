/**
 * "Your games" in the docks, one line per game (GameLines.tsx): its state in
 * words, and the one button for the next step. The same states as the cards of
 * the classic layout (`pluginStatus`), told from what a game needs next.
 */

import type { CatalogItem } from '../data/catalogIndex';
import { mapCounts, type MapCounts, type MapGame, type MapState } from '../extractors/manager';
import { contentAction, pluginError, pluginStatus, type Plugin } from './plugins';

/** What the button does; `where` asks for the folder the game is in (GameFolder.tsx). */
export type Step = 'add' | 'finish' | 'retry' | 'update' | 'newMaps' | 'allMaps' | 'changedMaps' | 'models' | 'catalogue' | 'cancel' | 'check' | 'where' | null;

/** In the list: something to do, something running, all there, not on this computer. */
export type Dot = 'todo' | 'busy' | 'bad' | 'good' | 'off';

export interface GameLine {
  dot: Dot;
  step: Step;
}

export function gameLine(p: Plugin): GameLine {
  const status = pluginStatus(p);
  if (status === 'unavailable') return { dot: 'off', step: null };
  if (status === 'busy') return { dot: 'busy', step: null };
  if (status === 'extracting') return { dot: 'busy', step: 'cancel' };
  if (status === 'failed') return { dot: 'bad', step: p.installed ? 'check' : 'retry' };
  if (status === 'partial') return { dot: 'todo', step: 'finish' };
  if (status === 'found') return { dot: 'todo', step: 'add' };
  if (status === 'missing') return { dot: 'off', step: 'add' };
  if (status === 'update') return { dot: 'todo', step: 'update' };
  const c = p.maps?.counts;
  if (c?.new && !wholeGame(c)) return { dot: 'todo', step: 'newMaps' };
  if (c && c.changed + c.outdated > 0) return { dot: 'todo', step: 'changedMaps' };
  // Its tool is here, the game is not: none of its maps can be read.
  if (p.kind === 'game' && !p.detected && c && !c.current && p.maps?.status && !p.maps.status.games.some((g) => g.found)) return { dot: 'off', step: 'where' };
  if (contentAction(p.models) !== 'none' && contentAction(p.models) !== 'ready') return { dot: 'todo', step: 'models' };
  if (contentAction(p.catalogue) !== 'none' && contentAction(p.catalogue) !== 'ready') return { dot: 'todo', step: 'catalogue' };
  // Most of its maps were never fetched: nothing to do, the ones of the user's matches come by themselves.
  return { dot: 'good', step: c && wholeGame(c) ? 'allMaps' : 'check' };
}

/** More maps are missing than are there, and not just a few: they come only when asked for (`by_themselves` in my_maps.rs). */
export const wholeGame = (c: Pick<MapCounts, 'new' | 'changed' | 'outdated' | 'current'>): boolean => c.new > Math.max(5, c.current + c.changed + c.outdated);

const ORDER: Record<Dot, number> = { bad: 0, busy: 1, todo: 2, good: 3, off: 4 };

/** What needs something first, then what is up to date, then what is not on this computer; by name within. */
export function orderLines(list: readonly Plugin[]): Plugin[] {
  const at = new Map(list.map((p) => [p, ORDER[gameLine(p).dot]]));
  return [...list].sort((a, b) => at.get(a)! - at.get(b)! || a.name.localeCompare(b.name));
}

/** How many lines the page shows before it folds the quiet rest into one. */
export const LINES = 10;

/** The lines on show and the folded rest: whatever needs something is always on show. */
export function foldLines(ordered: readonly Plugin[], max = LINES): { shown: Plugin[]; rest: Plugin[] } {
  const loud = ordered.filter((p) => !['good', 'off'].includes(gameLine(p).dot)).length;
  const n = Math.max(loud, max);
  // One line for one game would save nothing.
  return ordered.length <= n + 1 ? { shown: [...ordered], rest: [] } : { shown: ordered.slice(0, n), rest: ordered.slice(n) };
}

/** The plugins with new or changed maps: what "Get everything new" gets. */
export const withNews = (list: readonly Plugin[]): Plugin[] => list.filter((p) => ['newMaps', 'changedMaps'].includes(gameLine(p).step ?? ''));

/** Fetched maps of all there are for the game (not those whose files the game no longer has). */
export function mapsHeld(p: Plugin): { held: number; all: number } | null {
  if (!p.maps?.status) return null;
  const c = mapCounts(p.maps.status);
  const held = c.current + c.changed + c.outdated;
  const all = held + c.new;
  return all ? { held, all } : null;
}

export interface MapLineOf {
  game: string;
  id: string;
  title: string;
  state: MapState;
  /** Of the fetched files, where the levels folder has them under the map's name. */
  bytes: number | null;
  path: string | null;
}

/** The maps of a game's tool, one line each, with the file in the levels folder where one is found by its name. */
export function mapLines(games: readonly MapGame[], items: readonly CatalogItem[]): MapLineOf[] {
  const files = new Map<string, CatalogItem>();
  for (const it of items) if (it.kind === 'level' || it.kind === 'course') files.set(`${it.game}/${it.name}`.toLowerCase(), it);
  return games.flatMap((g) =>
    g.maps.map((m) => {
      const it = files.get(`${g.game}/${m.id}`.toLowerCase());
      return { game: g.game, id: m.id, title: m.title, state: m.state, bytes: it?.bytes ?? null, path: it?.path ?? null };
    }),
  );
}

export const failedLine = (p: Plugin): string => pluginError(p) ?? '';
