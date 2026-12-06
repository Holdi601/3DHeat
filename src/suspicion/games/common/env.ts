/**
 * What a game module may read beside the replay itself, all from the user's
 * own machine: the level of the match (its ground, for line of sight), the
 * game's weapon catalogue (`ranges.json`, the converters' `ranges` verb), a
 * vehicle's damage-model plates (the local model pack) and other game-data
 * files. Every reader may answer null: a module then leaves out the checks
 * that need it and says which (`MatchInput` built without it).
 *
 * `browserEnv` asks the viewer's own servers (the levels folder route, which
 * answers byte ranges, the ranges route and the model-pack route); the Node
 * tool (`tools/suspicion-games.mjs`) reads the same files from disk.
 */

import type { ArmourPlate } from '../warthunder/armour';
import { urlSource, type ByteSource } from './terrain';
import { modelPlatesFrom } from '../../../figures/modelpack';

export interface GameEnv {
  /** The match's level glb (read by ranges), by game folder and map name; null where the levels folder lacks it. */
  level?(game: string, map: string): Promise<ByteSource | null>;
  /** The game's weapon catalogue as parsed JSON. */
  ranges?(game: string): Promise<unknown | null>;
  /** A unit's damage-model plates from the local model pack, and its turret pivot (figure frame). */
  plates?(game: string, unit: string): Promise<{ plates: ArmourPlate[]; turret: [number, number, number] | null } | null>;
  /** Another game-data file by name (`wt-guns.json`), parsed. */
  data?(game: string, name: string): Promise<unknown | null>;
}

const CATALOG_FILE = '/__heat3d/catalog/file?path=';
const RANGES = '/__heat3d/ranges/';
const MODEL_PACK = '/__heat3d/model-pack';

/** The viewer's servers as the environment (works in a worker: URLs are made absolute against `origin`). */
export function browserEnv(origin: string): GameEnv {
  const url = (p: string) => new URL(p, origin).toString();
  const json = async (p: string) => {
    try {
      const r = await fetch(url(p));
      return r.ok && r.status !== 204 ? ((await r.json()) as unknown) : null;
    } catch {
      return null;
    }
  };
  return {
    async level(game, map) {
      if (!/^[\w-]+$/.test(game) || !/^[\w.-]+$/.test(map)) return null;
      try {
        return await urlSource(url(`${CATALOG_FILE}${encodeURIComponent(`${game}/${map}/${map}.glb`)}`));
      } catch {
        return null;
      }
    },
    ranges: (game) => json(`${RANGES}${encodeURIComponent(game === 'warthunder' ? 'wt' : game)}`),
    async plates(game, unit) {
      const list = await fetch(url(`${MODEL_PACK}/dm/${encodeURIComponent(game)}/${encodeURIComponent(unit)}`))
        .then(modelPlatesFrom)
        .catch(() => null);
      if (!list) return null;
      return {
        plates: list.map((p) => ({ name: p.name, part: p.part, mm: p.mm, cls: p.cls, pos: p.pos, idx: p.idx })),
        turret: null,
      };
    },
    data: (game, name) => json(`${CATALOG_FILE}${encodeURIComponent(`${game}/${name}`)}`),
  };
}
