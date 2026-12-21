import { gameName, gameOfKind } from './gameIds';
import { parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { containerOf, isContainer } from './container';
import { asyncBufferFromFile } from './parquet';
import { detectFormat } from './sourcePreview';
import type { PickedFile } from './filePick';
import { COMPRESSORS } from './parquetCodecs';

/**
 * What a pick is, as far as its files say before anything is read: the game
 * and the map their containers name, and how many matches it holds. Shown on
 * the load card, and what picks the level (`autoLevel.ts`).
 */
export { GAME_IDS, gameName, gameOfKind } from './gameIds';

export interface PickIdentity {
  /** The game's id as the files name it (`warthunder`, `cs2`); null when they do not. */
  gameId: string | null;
  /** The game by its own name, for showing; null when not known. */
  game: string | null;
  /** The map every match is on; null when they do not say, or name more than one. */
  map: string | null;
  /** Matches: one a container, else one a table. */
  matches: number;
}

/**
 * The pick's identity from the containers already opened (`expandContainers`):
 * `chosen` as picked, `tables` what they were opened into. A Tacview recording
 * is DCS's or another flight game's; which theatre is worked out from where it
 * flies once it is loaded (`world/theatres.ts`).
 */
export function pickIdentity(chosen: readonly PickedFile[], tables: readonly PickedFile[]): PickIdentity {
  const containers = chosen.filter((f) => isContainer(f.file.name)).length;
  const games = new Set<string>();
  const maps = new Set<string>();
  for (const t of tables) {
    const m = containerOf(t.file)?.manifest;
    if (!m) continue;
    if (m.game) games.add(String(m.game));
    if (m.map) maps.add(String(m.map));
  }
  const gameId = games.size === 1 ? [...games][0] : null;
  const acmi = !gameId && tables.length > 0 && tables.every((t) => detectFormat(t.file.name) === 'acmi');
  return {
    gameId: gameId ?? (acmi ? 'tacview' : null),
    game: gameId ? gameName(gameId) : acmi ? 'Tacview' : null,
    map: maps.size === 1 ? [...maps][0] : null,
    matches: containers || tables.length,
  };
}

/**
 * A map name as a table's column gives it (`de_nuke`, `MP_Prison`, `44_Path_warrior`): letters, digits and
 * underscores with at least one letter. A name with its folder (World of Warships: `spaces/44_Path_warrior`)
 * is taken by its last part, the name its level has.
 */
const MAP_NAME = /^(?=[0-9_]*[A-Za-z])[A-Za-z0-9_]{3,61}$/;
const MAP_PATH = /^(?:[A-Za-z0-9_.-]{1,40}[\\/]){1,3}/;
const mapName = (value: string): string | null => {
  const name = value.replace(MAP_PATH, '');
  return MAP_NAME.test(name) ? name : null;
};
const MAP_COLUMNS = ['map', 'mapName', 'level'];

/**
 * What plain tables (Parquet with no container around them) say about
 * themselves once their footers are read: the game from the `heat3d` hints'
 * kind, the map from the hints' `map`, else the first row's `map` column (a converted CS2 demo names
 * no map anywhere else). Null where the tables do not say, or say more than
 * one. At most `limit` tables are looked at; unreadable ones are skipped.
 */
export async function tableIdentity(files: readonly File[], limit = 50): Promise<{ gameId: string | null; map: string | null }> {
  const games = new Set<string>();
  const maps = new Set<string>();
  for (const file of files.filter((f) => /\.parquet$/i.test(f.name)).slice(0, limit)) {
    try {
      const buf = asyncBufferFromFile(file);
      const metadata = await parquetMetadataAsync(buf);
      const hints = metadata.key_value_metadata?.find((kv) => kv.key === 'heat3d')?.value;
      let named: string | null = null;
      if (hints) {
        try {
          const h = JSON.parse(hints) as { kind?: unknown; map?: unknown };
          const g = gameOfKind(h.kind);
          if (g) games.add(g);
          // A converter that knows its map names it in the hints (Dota 2: `map: "dota"`): no column needed.
          named = typeof h.map === 'string' ? mapName(h.map) : null;
        } catch {
          // Hints that are not JSON say no game.
        }
      }
      if (named) {
        maps.add(named);
        continue;
      }
      const names = metadata.schema.map((e) => e.name);
      const column = MAP_COLUMNS.find((c) => names.includes(c));
      if (!column || Number(metadata.num_rows) === 0) continue;
      const rows = (await parquetReadObjects({ file: buf, metadata, columns: [column], rowStart: 0, rowEnd: 1, compressors: COMPRESSORS })) as Array<Record<string, unknown>>;
      const value = rows[0]?.[column];
      const name = typeof value === 'string' ? mapName(value) : null;
      if (name) maps.add(name);
    } catch {
      // Not a table this can read: it says nothing.
    }
  }
  return { gameId: games.size === 1 ? [...games][0] : null, map: maps.size === 1 ? [...maps][0] : null };
}
