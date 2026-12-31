/**
 * A map in a player's words, one source for the cards, the filters, the tree and the table. First the name most of
 * the map's files carry (the Library's own list: a file named by the converters' rule starts with it, "Abandoned
 * Factory"); else the game's short word made readable ("avg_ireland" is "Ireland"). The filters themselves go on by
 * the word the file's inside names: this is only what is shown.
 */

export interface MapName {
  game: string | null;
  map: string;
  name: string;
}

const key = (game: string | null | undefined, map: string) => `${game ?? ''}\u0000${map.toLowerCase()}`;
let names = new Map<string, string>();
let stamp = '';

/** Takes the Library's list (the most common name of a map comes last and wins). True when anything changed. */
export function setMapNames(list: readonly MapName[] | null | undefined): boolean {
  const next = new Map<string, string>();
  for (const n of list ?? []) {
    if (!n || typeof n.map !== 'string' || typeof n.name !== 'string' || !n.name.trim()) continue;
    next.set(key(n.game, n.map), n.name);
    // A list (a filter's) that does not say the game: any game's name for that map.
    next.set(key(null, n.map), n.name);
  }
  const now = JSON.stringify([...next]);
  if (now === stamp) return false;
  names = next;
  stamp = now;
  return true;
}

/** What a game puts before its maps' own names: the kind of battle or of map, not part of the name. */
const PREFIX: Record<string, RegExp> = {
  warthunder: /^(?:avg|avn|air|aircraft|hangar)_/i,
  cs2: /^(?:de|cs|ar|dm|gg)_/i,
  csgo: /^(?:de|cs|ar|dm|gg)_/i,
};

/** A short word made readable: without the game's prefix, spaces for underscores, each word with a capital. */
export function readable(game: string | null | undefined, map: string): string {
  // Without its game a word is left alone: whose spelling it is, nobody knows.
  if (!game) return map;
  const prefix = PREFIX[game];
  const bare = prefix ? map.replace(prefix, '') || map : map;
  // Only a word in the game's own spelling (small letters, digits, underscores) is touched.
  if (!/^[a-z0-9_]+$/.test(bare) || (!bare.includes('_') && bare === map)) return bare === map ? map : cap(bare);
  return bare.split('_').filter(Boolean).map(cap).join(' ');
}

const cap = (w: string) => (w.length <= 1 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1));

/** The map as shown. `game` may be unknown (a filter over several games). */
export function plainMap(game: string | null | undefined, map: string | null | undefined): string | null {
  if (!map) return null;
  return names.get(key(game, map)) ?? (game ? undefined : names.get(key(null, map))) ?? readable(game, map);
}
