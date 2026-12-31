/**
 * Games by the ids their files give them. On its own, so what reads a table's
 * hints (in a worker too) needs nothing else for it.
 */

/** Games by the id their files give them, under their own names (not translated: they are names). */
const GAME_NAMES: Record<string, string> = {
  warthunder: 'War Thunder',
  'war-thunder': 'War Thunder',
  cs2: 'Counter-Strike 2',
  dcs: 'DCS World',
  dota: 'Dota 2',
  dota2: 'Dota 2',
  deadlock: 'Deadlock',
  r6: 'Rainbow Six Siege',
  r6siege: 'Rainbow Six Siege',
  wows: 'World of Warships',
  wot: 'World of Tanks',
  ghpc: 'Gunner, HEAT, PC!',
  il2: 'IL-2 Sturmovik',
  'battlefield-1': 'Battlefield 1',
  'battlefield-4': 'Battlefield 4',
  'battlefield-6': 'Battlefield 6',
  'battlefield-v': 'Battlefield V',
  'battlefield-2042': 'Battlefield 2042',
  'battlefield-hardline': 'Battlefield Hardline',
  'battlefield-3': 'Battlefield 3',
  'battlefield-bad-company-2': 'Battlefield: Bad Company 2',
  'battlefield-heroes': 'Battlefield Heroes',
  'battlefield-2142': 'Battlefield 2142',
  'battlefield-2': 'Battlefield 2',
  'battlefield-vietnam': 'Battlefield Vietnam',
  'battlefield-1942': 'Battlefield 1942',
  'arma-reforger': 'Arma Reforger',
  arma3: 'Arma 3',
  forza: 'Forza',
  acrally: 'Assetto Corsa Rally',
  'assetto-corsa': 'Assetto Corsa',
  beamng: 'BeamNG.drive',
  readyornot: 'Ready or Not',
  sc2: 'StarCraft II',
  bar: 'Beyond All Reason',
};

/** Game ids by their names in lower case ("war thunder" -> warthunder), the first id of a name. */
export const GAME_IDS: Record<string, string> = Object.fromEntries(
  Object.entries(GAME_NAMES)
    .reverse()
    .map(([id, name]) => [name.toLowerCase(), id]),
);

/** A game id as a name; the id itself when it is not one listed. */
export function gameName(id: string | null | undefined): string | null {
  if (!id) return null;
  return GAME_NAMES[id.toLowerCase()] ?? id;
}

/**
 * A game id from a table's `heat3d` hints' `kind` (`cs2-demo` -> `cs2`,
 * `battlefield-4-capture` -> `battlefield-4`): the longest leading part that is
 * a game listed; null when none is.
 */
export function gameOfKind(kind: unknown): string | null {
  if (typeof kind !== 'string') return null;
  const parts = kind.toLowerCase().split('-');
  for (let n = parts.length; n > 0; n--) {
    const id = parts.slice(0, n).join('-');
    if (GAME_NAMES[id]) return id;
  }
  return null;
}
