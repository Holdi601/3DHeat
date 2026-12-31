/**
 * The catalogue folder index: everything the extractors wrote into one folder
 * (the levels folder, `E:\...\3DHeat-Data\levels` on the author's machine),
 * told apart by where it sits and what it is called, each item with a content
 * fingerprint.
 *
 *     <root>/<game>/<Level>.glb              a level
 *     <root>/<game>/<Level>.layouts.json     its game-mode layouts (beside it)
 *     <root>/<game>/courses/<course>.glb     a race course
 *     <root>/<game>/ranges.json              the game's range catalogue
 *     <root>/<game>/*.h3dcars                a car pack
 *     <root>/figure-packs/<pack>/figures*.json   a figure pack
 *
 * Anything else with a known extension is listed as `other`, so a new kind of
 * extract shows up before the viewer knows what to do with it.
 *
 * The fingerprint is what two copies of an item are compared by: the SHA-256
 * of the file's bytes, with the extractor and its version and the game's
 * build where the file says them (`sha256:<hex>|<extractor>|<build>`). Two
 * players with the same fingerprint have the same item; a later multiplayer
 * session compares a client's fingerprints with the host's to know what each
 * side already has (sharing an item itself waits for the host to confirm it
 * holds the rights to it).
 *
 * Shared by the local server (vite.config.ts), which hashes the files, and the
 * page, which can index a folder picked by hand without one.
 */

export type CatalogKind = 'level' | 'layouts' | 'movemap' | 'terrain' | 'surfaces' | 'course' | 'ranges' | 'cars' | 'figure-pack' | 'model-pack' | 'catalog' | 'other';

export interface CatalogItem {
  /** The path under the root, with forward slashes: the item's id. */
  path: string;
  /** The game's folder (`battlefield-4`, `cs2`); '' for what belongs to none. */
  game: string;
  kind: CatalogKind;
  /** A level's or course's name (`MP_Prison`), a pack's folder, the file's stem otherwise. */
  name: string;
  bytes: number;
  /** Last change, ms since 1970. */
  mtime: number;
  /** The file's SHA-256, hex; null until it is hashed. */
  sha256: string | null;
  /** The extractor that wrote it and its version, where the file says (`heat3d-battlefield-maps 0.2.1`). */
  extractor: string | null;
  /** The game's build the extract came from, where the file says. */
  gameBuild: string | null;
  /** A level's layouts file, by path. */
  layouts?: string;
  /** A level's movement map (`<Level>.movemap.bin`, tactics/movemap), by path. */
  movemap?: string;
  /**
   * A level's tiled terrain index (`<Level>.terrain.json`, src/world/terrainFormat.ts), by path:
   * loaded instead of the level's glb, which is then only for other tools.
   */
  terrain?: string;
  /**
   * A level's surface maps (`<Level>.surfaces.glb`, any game: its materials' normal and metal/roughness maps and its
   * large surfaces' finer colour, by material name), by path: read with the level only at Level detail: Full.
   */
  surfaces?: string;
  /** A picture of a level or course beside it (its map, an overview the extractor drew), by path: shown when picking it. */
  thumb?: string;
}

export interface CatalogIndex {
  version: 1;
  /** Where it was read from, as the server or the picker saw it. */
  root: string;
  items: CatalogItem[];
  /** Items still being hashed. */
  pending: number;
}

/** Folders that are not a game's. */
const NOT_GAMES = new Set(['figure-packs', 'model-packs']);

const KNOWN = /\.(glb|gltf|json|h3dcars|parquet|3dheat|csv|png|jpg|webp|movemap\.bin)$/i;

/** What a file under the root is, from its path alone; null for files that are not extracts (logs, notes, locks). */
export function classify(path: string): Pick<CatalogItem, 'game' | 'kind' | 'name'> | null {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return null;
  const file = parts[parts.length - 1];
  if (file.startsWith('.') || !KNOWN.test(file)) return null;
  const top = parts.length > 1 ? parts[0] : '';
  const stem = file.replace(/\.(layouts|terrain)\.json$|\.movemap\.bin$|\.surfaces\.glb$/i, '').replace(/\.[^.]+$/, '');
  if (top === 'figure-packs') {
    if (/^figures.*\.json$/i.test(file)) return { game: '', kind: 'figure-pack', name: parts.length > 2 ? parts[1] : stem };
    return null;
  }
  // A game's model pack is one item, its index: the unit models and side files under it are its own.
  if (top === 'model-packs') return parts.length === 3 && file === 'model-pack.json' ? { game: parts[1], kind: 'model-pack', name: parts[1] } : null;
  const game = NOT_GAMES.has(top) ? '' : top;
  if (parts.length === 2 && file === 'catalog.json') return { game, kind: 'catalog', name: game };
  if (/\.layouts\.json$/i.test(file)) return { game, kind: 'layouts', name: stem };
  if (/\.movemap\.bin$/i.test(file)) return { game, kind: 'movemap', name: file.replace(/\.movemap\.bin$/i, '') };
  if (/\.terrain\.json$/i.test(file)) return { game, kind: 'terrain', name: stem };
  // A level's surface maps: its own, never a level of their own (`linkLayouts`).
  if (SURFACES.test(file)) return { game, kind: 'surfaces', name: file.replace(SURFACES, '') };
  if (/^ranges\.json$/i.test(file)) return { game, kind: 'ranges', name: game || stem };
  if (/\.h3dcars$/i.test(file)) return { game, kind: 'cars', name: stem };
  if (/\.(glb|gltf)$/i.test(file)) return { game, kind: parts.includes('courses') ? 'course' : 'level', name: stem };
  // A DCS area's or an IL-2 map's own .json beside its .glb (where it lies, towns, airfields, buildings): read with it (`autoLevel.tsx`, `missionLevel.ts`).
  if (/\.json$/i.test(file) && (game === 'dcs' || game === 'il2') && parts.length > 2) return { game, kind: 'other', name: stem };
  if (/\.(png|jpg|webp|csv|json)$/i.test(file)) return parts.length === 2 ? { game, kind: 'other', name: stem } : null;
  return { game, kind: 'other', name: stem };
}

/** The fingerprint two copies of an item are compared by; null until the file is hashed. */
export function fingerprint(item: Pick<CatalogItem, 'sha256' | 'extractor' | 'gameBuild'>): string | null {
  if (!item.sha256) return null;
  return `sha256:${item.sha256}|${item.extractor ?? ''}|${item.gameBuild ?? ''}`;
}

/** Pictures the extractors write beside a level (a game's own map image, an overview): served, never listed. */
export const LEVEL_IMAGE = /\.(png|jpe?g|webp)$/i;

/**
 * A picture of the level at `path` among `files` (every file under the root, by path), or null: the game's map of it
 * (`<Level>_tankmap.png`, `<Level>_map.png`, as War Thunder's tool writes them), an overview or top view the
 * extractor drew (`<Level>-overview.png`, `preview/<Level>-top.png`), or an image of the level's own name.
 */
export function thumbFor(path: string, files: ReadonlySet<string>): string | null {
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  const stem = path.slice(dir.length).replace(/\.[^.]+$/, '');
  const base = stem.replace(/-\d+m-preview$/i, '');
  const up = /\/preview\/$/i.test(dir) ? dir.slice(0, -'preview/'.length) : dir;
  const names = [`${base}_tankmap`, `${base}_map`, `${base}-overview`, `${base}-top`, `${base}-viewer`, base, `${base}.thumb`, `${base}.preview`];
  for (const d of [dir, `${up}preview/`, up]) {
    for (const n of names) {
      for (const ext of ['png', 'jpg', 'webp']) {
        const p = `${d}${n}.${ext}`;
        if (files.has(p)) return p;
      }
    }
  }
  return null;
}

/** Each level's and course's picture among `files` (`thumbFor`). */
export function linkThumbs(items: CatalogItem[], files: Iterable<string>): CatalogItem[] {
  const all = new Set(files);
  return items.map((it) => {
    if (it.kind !== 'level' && it.kind !== 'course') return it;
    const thumb = thumbFor(it.path, all);
    return thumb ? { ...it, thumb } : it;
  });
}

/** A level's surface maps beside it (`CatalogItem.surfaces`), for every game. */
export const SURFACES = /\.surfaces\.glb$/i;

/** A tiled terrain's tiles: beside its index, served with it, never listed. */
export const TERRAIN_BIN = /\.terrain\.bin$/i;

/**
 * Joins each level to its layouts file and its tiled terrain beside it; a
 * tiled terrain with no glb beside it is a level of its own.
 */
export function linkLayouts(items: CatalogItem[]): CatalogItem[] {
  const layouts = new Map<string, string>();
  const moves = new Map<string, string>();
  const terrains = new Map<string, CatalogItem>();
  const key = (it: CatalogItem) => `${it.game}/${it.name.toLowerCase()}`;
  for (const it of items) if (it.kind === 'layouts') layouts.set(key(it), it.path);
  for (const it of items) if (it.kind === 'movemap') moves.set(key(it), it.path);
  for (const it of items) if (it.kind === 'terrain') terrains.set(key(it), it);
  const surfaces = new Map<string, string>();
  for (const it of items) if (it.kind === 'surfaces') surfaces.set(key(it), it.path);
  const levels = new Set(items.filter((it) => it.kind === 'level').map(key));
  return items.map((it) => {
    if (it.kind === 'terrain' && !levels.has(key(it))) {
      const l = layouts.get(key(it));
      const mv = moves.get(key(it));
      return { ...it, kind: 'level', terrain: it.path, ...(l ? { layouts: l } : {}), ...(mv ? { movemap: mv } : {}) };
    }
    if (it.kind !== 'level') return it;
    const l = layouts.get(key(it));
    const mv = moves.get(key(it));
    const tr = terrains.get(key(it));
    const sf = surfaces.get(key(it));
    return l || tr || mv || sf
      ? { ...it, ...(l ? { layouts: l } : {}), ...(mv ? { movemap: mv } : {}), ...(tr ? { terrain: tr.path } : {}), ...(sf ? { surfaces: sf } : {}) }
      : it;
  });
}

/** What a `.glb`'s JSON chunk says of who wrote it (`asset.extras.source`, `.version`, `.gameBuild`), from its first bytes. */
export function glbExtras(head: Uint8Array): { extractor: string | null; gameBuild: string | null } {
  const none = { extractor: null, gameBuild: null };
  if (head.length < 20) return none;
  const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) return none;
  const n = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== 0x4e4f534a || 20 + n > head.length) return none;
  try {
    const j = JSON.parse(new TextDecoder().decode(head.subarray(20, 20 + n))) as { asset?: { extras?: Record<string, unknown>; generator?: string } };
    const x = j.asset?.extras ?? {};
    const src = typeof x.source === 'string' ? x.source : (j.asset?.generator ?? null);
    const ver = typeof x.version === 'string' ? x.version : null;
    const build = typeof x.gameBuild === 'string' ? x.gameBuild : typeof x.build === 'string' ? x.build : null;
    return { extractor: src ? (ver && !src.includes(ver) ? `${src} ${ver}` : src) : null, gameBuild: build };
  } catch {
    return none;
  }
}

/** What a JSON extract says of who wrote it (`source`, `gameBuild`), from its text. */
export function jsonExtras(text: string): { extractor: string | null; gameBuild: string | null } {
  const src = /"source"\s*:\s*"([^"]{1,120})"/.exec(text.slice(0, 4096));
  const build = /"(?:gameBuild|game_build)"\s*:\s*"([^"]{1,80})"/.exec(text.slice(0, 4096));
  return { extractor: src ? src[1] : null, gameBuild: build ? build[1] : null };
}

/**
 * The index from what a server answered: the development server's index as it
 * is, or the app's plain list of the folder's files (`native/crates/server/src/catalog.rs`)
 * told apart here by the same rules, unhashed. Null for anything else (a
 * server without the folder answers with the page).
 */
export function catalogIndexFrom(json: unknown): CatalogIndex | null {
  if (!json || typeof json !== 'object') return null;
  const j = json as { items?: unknown; files?: unknown; root?: unknown };
  if (Array.isArray(j.items)) return json as CatalogIndex;
  if (!Array.isArray(j.files)) return null;
  const files = (j.files as Array<{ path?: unknown; bytes?: unknown; mtime?: unknown }>).filter((f) => typeof f?.path === 'string') as Array<{ path: string; bytes?: number; mtime?: number }>;
  const items: CatalogItem[] = [];
  for (const f of files) {
    const c = classify(f.path);
    if (c) items.push({ path: f.path, bytes: Number(f.bytes) || 0, mtime: Number(f.mtime) || 0, ...c, sha256: null, extractor: null, gameBuild: null });
  }
  const images = files.map((f) => f.path).filter((p) => LEVEL_IMAGE.test(p));
  return { version: 1, root: typeof j.root === 'string' ? j.root : '', items: linkThumbs(linkLayouts(items), images), pending: 0 };
}

/** Where the page asks for the levels folder's index (the development server, or the app's window server). */
export const CATALOG_ROUTE = '/__heat3d/catalog';

/** The levels folder's index from the local server, or null where there is none. */
export async function fetchCatalogIndex(): Promise<CatalogIndex | null> {
  try {
    const r = await fetch(CATALOG_ROUTE);
    if (r.status !== 200) return null;
    return catalogIndexFrom(await r.json());
  } catch {
    return null;
  }
}

/** The items grouped by game, games in name order, levels first within each. */
export function byGame(items: readonly CatalogItem[]): { game: string; items: CatalogItem[] }[] {
  const order: CatalogKind[] = ['level', 'course', 'model-pack', 'catalog', 'figure-pack', 'ranges', 'cars', 'layouts', 'movemap', 'terrain', 'surfaces', 'other'];
  const groups = new Map<string, CatalogItem[]>();
  for (const it of items) {
    const g = groups.get(it.game);
    if (g) g.push(it);
    else groups.set(it.game, [it]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
    .map(([game, list]) => ({ game, items: list.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name)) }));
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The level for data on a map: the one level whose name is the map's
 * (`MP_Prison`, `de_dust2`), of the given game when one is known; null when
 * none or several match (two games share an `MP_Naval`).
 */
export function levelFor(items: readonly CatalogItem[], map: string, game?: string): CatalogItem | null {
  const pick = (name: string) => {
    const want = norm(name);
    if (!want) return null;
    const hits = items.filter((it) => it.kind === 'level' && norm(it.name) === want && (!game || it.game === game));
    return hits.length === 1 ? hits[0] : null;
  };
  // A map named with its folder (World of Warships: `spaces/44_Path_warrior`) is also found by its last part.
  const last = map.split(/[\\/]/).pop() ?? '';
  return pick(map) ?? (last && last !== map ? pick(last) : null);
}

/**
 * The level for data a file names the map and game of: in the game's folder
 * when there is one of that name (`warthunder`), else the one level of that
 * name in any (a container's game id need not be its folder's name).
 */
export function levelForMap(items: readonly CatalogItem[], map: string, game: string | null): CatalogItem | null {
  const folder = levelFolderOf(game);
  // An extractor may write the game before the map (`r6/r6_Clubhouse.glb` for the match's `Clubhouse`).
  return (folder ? (levelFor(items, map, folder) ?? levelFor(items, `${folder}_${map}`, folder)) : null) ?? levelFor(items, map);
}

/** The game whose folder has a level or a course of this name (a file's name does as well); null when none or several have. */
export function gameOfLevel(items: readonly CatalogItem[], name: string): string | null {
  const want = norm(name.replace(/\.(glb|gltf)$/i, ''));
  const games = new Set(items.filter((it) => (it.kind === 'level' || it.kind === 'course') && want !== '' && norm(it.name) === want).map((it) => it.game));
  return games.size === 1 ? [...games][0] : null;
}

/** The levels folder of a game whose files give it another id (`r6siege` matches, levels in `r6`). */
const FOLDER_OF: Record<string, string> = { r6siege: 'r6', dota2: 'dota', 'war-thunder': 'warthunder' };
export const levelFolderOf = (game: string | null): string | null => (game ? (FOLDER_OF[game.toLowerCase()] ?? game) : null);

/** Games played on one map: their matches need not name it. */
const ONE_MAP_GAMES = new Set(['dota', 'deadlock']);

/** The level for data that names its game and no map: the only one of a game played on one map; null otherwise. */
export function onlyLevelOf(items: readonly CatalogItem[], game: string | null): CatalogItem | null {
  const folder = levelFolderOf(game);
  if (!folder || !ONE_MAP_GAMES.has(folder)) return null;
  const levels = items.filter((it) => it.kind === 'level' && it.game === folder);
  return levels.length === 1 ? levels[0] : null;
}
