/**
 * Which model packs the browser version's server hands out (vite.config.ts): the ones named in
 * `tools/local-data.json` or `HEAT3D_MODEL_PACK`, and the levels folder's own. No Node imports, so it is tested alone.
 */

/** A game's pack in the levels folder: `<levels>/model-packs/<game>`. */
export interface LevelsPack {
  game: string;
  path: string;
}

/**
 * The places to read, in order. `{ <game>: path }` names packs game by game, and every other game's pack comes
 * from the levels folder: a game whose models arrive later is drawn without a new line in the list. An empty
 * path turns a game's models off. A path or a list of paths is exactly those (a probe's own pack stays alone);
 * nothing given is every pack of the levels folder.
 */
export function packPlaces(given: unknown, inLevels: readonly LevelsPack[]): string[] {
  const all = inLevels.map((p) => p.path);
  const paths = (list: readonly unknown[]) => list.filter((p): p is string => typeof p === 'string' && p.trim() !== '');
  if (typeof given === 'string') return given.trim() ? [given] : all;
  if (Array.isArray(given)) return given.length ? paths(given) : all;
  if (!given || typeof given !== 'object') return all;
  const named = new Set(Object.keys(given).map((g) => g.toLowerCase()));
  return [...paths(Object.values(given)), ...inLevels.filter((p) => !named.has(p.game.toLowerCase())).map((p) => p.path)];
}
