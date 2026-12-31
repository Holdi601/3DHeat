/**
 * How the Library looks at a glance: whose picture a card shows, which filters stand in the column and which wait
 * under "More filters", and the words of the status line. Plain functions, so the rules are tested without a window.
 */

import type { FacetValue, Filter, Item } from './api';

/** The item whose picture a card shows: its own, else the one the catalogue names for it (its match, its level). */
export function pictureOf(it: Pick<Item, 'id' | 'thumb' | 'thumbOf'>): number | null {
  if (it.thumb) return it.id;
  return it.thumbOf ?? null;
}

export type FacetKey = 'game' | 'map' | 'mode' | 'type' | 'own' | 'outcome' | 'kind' | 'format' | 'tag' | 'player' | 'converter' | 'year' | 'conv' | 'event' | 'team';

/** The filters most searches start with, in the order of the column: map > mode > match, by date, by result, by tag. */
export const MAIN_FACETS: FacetKey[] = ['game', 'map', 'mode', 'type', 'own', 'year', 'tag'];
/** The rest: there when asked for. */
export const MORE_FACETS: FacetKey[] = ['outcome', 'event', 'team', 'player', 'kind', 'conv', 'converter', 'format'];

/**
 * Whether a filter group has anything to choose: at least one named value. A group whose only entry is "nobody
 * told" narrows nothing and is left out. What is picked stays in sight, so it can be taken back.
 */
export function hasChoice(dim: FacetKey, values: FacetValue[] | undefined, picked: string[] | undefined): boolean {
  if (picked?.length) return true;
  const named = (values ?? []).filter((x) => String(x.v ?? '') !== '' && !(dim === 'conv' && x.v === 'na'));
  // One game, one kind, one file type: nothing to pick between.
  if (dim === 'game' || dim === 'kind' || dim === 'format' || dim === 'conv' || dim === 'converter') return named.length > 1;
  return named.length > 0;
}

/** The groups of the column and of "More filters" that have something to choose now. */
export function facetPlan(facets: Record<string, unknown> | null | undefined, filter: Filter): { main: FacetKey[]; more: FacetKey[] } {
  const ok = (d: FacetKey) => hasChoice(d, facets?.[d] as FacetValue[] | undefined, filter[d] as string[] | undefined);
  return { main: MAIN_FACETS.filter(ok), more: MORE_FACETS.filter(ok) };
}

/** Whether something under "More filters" is set, so the fold opens by itself and never hides an active filter. */
export function moreIsSet(filter: Filter): boolean {
  return MORE_FACETS.some((d) => (filter[d] as string[] | undefined)?.length) || filter.from !== undefined || filter.to !== undefined || filter.dupes === true || filter.missing === true || filter.fold === false;
}

/** Whether any filter narrows the listing (a folder or a collection is a place, not a filter). */
export function anyFilter(filter: Filter): boolean {
  return Object.entries(filter).some(([k, v]) => k !== 'collection' && k !== 'root' && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length));
}

/** The parts of the status line worth saying: no "0 B", no "0.0 h". */
export function statusParts(total: number, bytes: number | undefined, seconds: number | undefined): { size: boolean; hours: number | null } {
  const h = seconds ? Math.round(seconds / 360) / 10 : 0;
  return {
    size: total > 0 && !!bytes,
    hours: total > 0 && h >= 0.1 ? h : null,
  };
}

/** Side words every match of a game has: they say nothing about who played. */
const SIDES = new Set([
  'red',
  'blue',
  'ct',
  't',
  'attackers',
  'defenders',
  'attack',
  'defense',
  'defence',
  'allies',
  'axis',
  'ally',
  'enemy',
  'radiant',
  'dire',
  'team 1',
  'team 2',
  'team1',
  'team2',
  '1',
  '2',
  'a',
  'b',
  'amber',
  'sapphire',
  'blufor',
  'opfor',
  'east',
  'west',
  'north',
  'south',
  'green',
  'spectators',
]);

/** The file's name without what only a program needs. */
function stem(name: string): string {
  return name.replace(/\.(zip\.acmi|txt\.acmi|match\.json|[a-z0-9]{2,12})$/i, '');
}

type Titled = Pick<Item, 'name' | 'title' | 'teams' | 'map' | 'mode' | 'kind' | 'game'> & Partial<Pick<Item, 'named' | 'score' | 'type'>>;

/** The two teams of a match, when they are names of teams and not the game's words for its sides. */
export function teamsOf(it: Pick<Item, 'teams'>): [string, string] | null {
  const t = it.teams;
  if (!t || t.length !== 2 || !t.every((x) => typeof x === 'string' && x.trim())) return null;
  if (t.some((x) => SIDES.has(x.trim().toLowerCase()))) return null;
  return [t[0], t[1]];
}

/** The score in the order of the teams, only where the file ties each number to its team. */
export function scoreOf(it: Pick<Item, 'teams'> & { score?: unknown }): string | null {
  const teams = teamsOf(it);
  const s = it.score;
  if (!teams || !s || typeof s !== 'object' || Array.isArray(s)) return null;
  const by = s as Record<string, unknown>;
  const [a, b] = [by[teams[0]], by[teams[1]]];
  return typeof a === 'number' && typeof b === 'number' ? `${a}:${b}` : null;
}

/**
 * The map in a player's words. A file named by the converters' rule (MAP_MODE_TYPE_MatchId) carries the map's own
 * name as its first word ("Abandoned-Factory"), where the file's inside may only have the game's short word for it
 * ("avg_abandoned_factory"). Told by the type standing third in the name; any other file keeps the map it names.
 */
export function mapShown(it: Pick<Titled, 'name' | 'map' | 'type'>): string | null {
  const parts = stem(it.name).split('_');
  if (it.map && parts.length >= 4 && it.type && parts[0] && parts[2].toLowerCase() === it.type.toLowerCase() && !/^unknown$/i.test(parts[0])) return parts[0].replace(/-/g, ' ');
  return it.map;
}

/**
 * What a player would call the match: the two teams (with the score where the file gives it by team), else the title
 * its source gave it, else its map and mode. Never the file's name where anything better is known, never "unknown".
 * `words`: the Library's words for a game and a kind, for an item of which nothing else is known.
 */
export function shownTitle(it: Titled, words: { game: (g: string | null) => string; kind: (k: string) => string }): string {
  if (it.kind === 'level' || it.kind === 'models' || it.kind === 'session') return it.title || stem(it.name);
  const teams = teamsOf(it);
  if (teams) {
    const score = scoreOf(it);
    return `${teams[0]} – ${teams[1]}${score ? ` ${score}` : ''}`;
  }
  const named = it.named ?? (!!it.title && it.title !== stem(it.name) && it.title !== it.name);
  if (named && it.title && !/unknown/i.test(it.title)) return it.title;
  const place = [mapShown(it), it.mode].filter((x) => x && !/^unknown$/i.test(x));
  if (place.length) return place.join(', ');
  return it.game ? `${words.game(it.game)}, ${words.kind(it.kind)}` : words.kind(it.kind);
}

/** What the second line adds: of map, mode and type, what the title does not say already. */
export function secondWords(it: Titled, title: string): string[] {
  const low = title.toLowerCase();
  return [mapShown(it), it.mode, it.type].filter((x): x is string => !!x && !/^unknown$/i.test(x) && !low.includes(x.toLowerCase()));
}
