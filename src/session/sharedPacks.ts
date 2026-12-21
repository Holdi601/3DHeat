/**
 * A unit catalogue, a model pack, a figure pack or a game's cars the host shared, put to use in this
 * viewer: the catalogue names the game's units, the pack draws them as their
 * own models, as a local pack on this machine would (`figures/catalog.ts`,
 * `installSessionPacks`). Every file was checked by its hash when it came
 * (`assets.ts`); a unit's model stays in this page's memory (`sessionFiles.ts`) and is made into
 * its figure only when a unit of it is drawn (`figures/sharedFigure.ts`), on
 * the page or in the pack worker, which is told the same packs. A game's cars
 * go to the race replay's car files, for as long as the page lives
 * (`race/carPieces.ts`).
 */

import { installSessionPacks } from '../figures/catalog';
import { setSharedFigureSource, type FigurePackIndex } from '../figures/figurepack';
import { packIndexUnit, type PackFileEntry } from '../figures/packIndexFiles';
import { packLevelEnv, type ModelPackIndex, type ModelPackUnit } from '../figures/modelpack';
import { postSessionPacks } from '../figures/packModels';
import { sharedFigureBytes } from '../figures/sharedFigure';
import { carIndexOf, carPackOfPieces } from '../race/carPieces';
import { readCarPack, type CarPack } from '../race/carPack';
import { useRaceStore } from '../state/raceStore';
import type { CatalogUnit, UnitCatalogIndex } from '../figures/unitcatalog';
import { releaseFigures } from '../figures/packModels';
import { sha256Hex, sharedHash, sharedPath } from './assets';
import { heldUrl, holdFile } from './sessionFiles';

/** Where the workers read a file from: its own address, held from now on. */
function heldAt(hash: string, f: File): string {
  holdFile(hash, f);
  return `:${heldUrl(hash)}`;
}

/** What was shared in this session, per game (a second share of a game's catalogue replaces the first; a pack's units add up). */
const models = new Map<string, ModelPackIndex['packs'][number]>();
const catalogs = new Map<string, UnitCatalogIndex['games'][number]>();
/** The figure pack's shared figures (there is one pack, of no game's own). */
let figures: FigurePackIndex | null = null;
/** The games whose cars were shared, by the car file's name for the game. */
const cars = new Set<string>();
/** The shared item's own game of each of these (a car file may name its game otherwise than the host's folder), by kind and game. */
const itemGame = new Map<string, string>();

/** Catalogue kinds that are no units (served apart by the dev server too). */
const FACT_KINDS = new Set(['ammo', 'magazine', 'vest', 'helmet', 'uniform', 'man']);
const KEEP = ['id', 'name', 'kind', 'class', 'nation', 'key', 'domain', 'type'] as const;

/** A game's catalogue file as the viewer takes it (the dev server cuts it the same way); null when it is not one. */
export function catalogOf(text: string): { game: string; items: CatalogUnit[] } | null {
  const doc = JSON.parse(text) as { format?: string; version?: number; game?: string; items?: Record<string, unknown>[] };
  if (doc?.format !== '3dheat-catalog' || doc.version !== 1 || !Array.isArray(doc.items)) return null;
  const items: CatalogUnit[] = [];
  for (const it of doc.items) {
    if (!it || typeof it.id !== 'string' || typeof it.name !== 'string' || FACT_KINDS.has(String(it.kind ?? ''))) continue;
    const out: Record<string, unknown> = Object.fromEntries(KEEP.filter((k) => typeof it[k] === 'string' && it[k] !== '').map((k) => [k, it[k]]));
    const names = [...(Array.isArray(it.names) ? it.names : []), it.short].filter((n): n is string => typeof n === 'string' && n !== '' && n !== it.name);
    if (names.length) out.names = [...new Set(names)];
    if (typeof it.rank === 'number' && Number.isFinite(it.rank)) out.rank = it.rank;
    if (it.br && typeof it.br === 'object') {
      const br = Object.fromEntries(Object.entries(it.br as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)));
      if (Object.keys(br).length) out.br = br;
    }
    items.push(out as unknown as CatalogUnit);
  }
  return { game: String(doc.game ?? 'game'), items };
}

/** A model pack's index (`model-pack.json`) with each unit's model by its hash among the shared files; null when it is not one. */
export async function modelPackOf(game: string, files: File[]): Promise<ModelPackIndex['packs'][number] | null> {
  const index = files.find((f) => sharedPath(f) === 'model-pack.json');
  if (!index) return null;
  const pack = JSON.parse(await index.text()) as { format?: string; version?: number; game?: string; scale?: number; levelEnv?: unknown; units?: Record<string, Record<string, unknown>> };
  if (pack?.format !== '3dheat-model-pack' || pack.version !== 1 || !pack.units || typeof pack.units !== 'object') return null;
  const byPath = new Map(files.map((f) => [sharedPath(f), f]));
  const scale = typeof pack.scale === 'number' && pack.scale > 0 ? pack.scale : 1;
  const units: Record<string, ModelPackUnit> = {};
  for (const [id, e] of Object.entries(pack.units)) {
    if (!e || typeof e.file !== 'string' || /[\\]|\.\./.test(e.file)) continue;
    const f = byPath.get(e.file);
    if (!f) continue;
    const hash = sharedHash(f) ?? (await sha256Hex(await f.arrayBuffer()));
    // The unit as the servers' own index has it (`packIndexUnit`: its looks, a person's joints), so a member draws and
    // moves it as the host does.
    units[id.toLowerCase()] = { tag: hash.slice(0, 16), at: `shared:${hash}:${scale}${heldAt(hash, f)}`, ...packIndexUnit(e as PackFileEntry) };
  }
  const g = String(pack.game ?? game).toLowerCase().replace(/[^a-z0-9_-]/g, '') || game;
  const levelEnv = packLevelEnv(pack.levelEnv);
  return Object.keys(units).length ? { game: g, units, ...(levelEnv ? { levelEnv } : {}) } : null;
}

/** A figure pack's index with each shared figure's file by its hash; null when the files are not one. */
export async function figurePackOf(files: File[]): Promise<FigurePackIndex | null> {
  const f = files.find((x) => sharedPath(x) === 'figure-index.json');
  if (!f) return null;
  const index = JSON.parse(await f.text()) as { format?: string; version?: number; units?: Record<string, string> };
  if (index?.format !== 'heat3d-figure-index' || index.version !== 1) return null;
  const out = { version: 1 as const, figures: {} as Record<string, string>, units: index.units && typeof index.units === 'object' ? index.units : {}, at: {} as Record<string, string> };
  for (const x of files) {
    const m = /^figures\/([^/]+)\.json$/.exec(sharedPath(x));
    if (!m) continue;
    const name = decodeURIComponent(m[1]);
    const hash = sharedHash(x) ?? (await sha256Hex(await x.arrayBuffer()));
    out.figures[name] = hash.slice(0, 16);
    out.at[name] = `shared-figure:${hash}${heldAt(hash, x)}`;
  }
  return Object.keys(out.figures).length ? out : null;
}

/** A game's shared cars: its laps are drawn with them from the next frame on, unless this browser has the game's own car file. */
async function installCars(item: string, files: File[]): Promise<boolean> {
  const list = files.find((f) => sharedPath(f) === 'car-index.json');
  const whole = files.find((f) => /\.h3dcars$/i.test(f.name));
  const held = (game: string): CarPack | undefined => useRaceStore.getState().carPacks.find((p) => p.game === game);
  let pack: CarPack;
  if (list) {
    const index = carIndexOf(await list.text());
    if (!index) return false;
    const pieces = await Promise.all(files.filter((f) => /\.h3dcar$/i.test(f.name)).map(async (f) => ({ blob: f as Blob, tag: sharedHash(f) ?? (await sha256Hex(await f.arrayBuffer())) })));
    if (!pieces.length) return false;
    const had = held(index.game);
    pack = await carPackOfPieces(index, pieces, had?.shared ? had : undefined);
  } else if (whole) pack = { ...(await readCarPack(whole)), shared: true };
  else return false;
  cars.add(pack.game);
  itemGame.set(`cars|${pack.game}`, item);
  const had = held(pack.game);
  if (had && !had.shared) return true;
  const store = useRaceStore.getState();
  store.setCarPacks([...store.carPacks.filter((p) => p.game !== pack.game), pack]);
  return true;
}

/** The kinds of shared item that are put to use here. */
export type PackKind = 'catalog' | 'model-pack' | 'cars' | 'figure-pack';

/** Installs a shared catalogue, model pack, figure pack or a game's cars; false when its files are not one. */
export async function installSharedPack(kind: PackKind, game: string, files: File[]): Promise<boolean> {
  if (kind === 'cars') return installCars(game, files);
  if (kind === 'catalog') {
    const f = files.find((x) => /catalog\.json$/i.test(x.name));
    const c = f ? catalogOf(await f.text()) : null;
    if (!c) return false;
    catalogs.set(c.game, c);
    itemGame.set(`catalog|${c.game}`, game);
  } else if (kind === 'figure-pack') {
    const p = await figurePackOf(files);
    if (!p) return false;
    figures = figures ? { ...p, figures: { ...figures.figures, ...p.figures }, at: { ...figures.at, ...p.at } } : p;
  } else {
    const p = await modelPackOf(game, files);
    if (!p) return false;
    // A pack shared in part, then with more of its models: the units already here stay.
    const had = models.get(p.game);
    itemGame.set(`model-pack|${p.game}`, game);
    models.set(p.game, had ? { ...p, units: { ...had.units, ...p.units } } : p);
  }
  await install();
  return true;
}

/** Puts what is shared now in place, here and in the workers. */
async function install(): Promise<void> {
  setSharedFigureSource(sharedFigureBytes);
  const session = { models: models.size ? { version: 1 as const, packs: [...models.values()] } : null, catalogs: catalogs.size ? { version: 1 as const, games: [...catalogs.values()] } : null, figures };
  await installSessionPacks(session.models, session.catalogs, session.figures);
  postSessionPacks({ session });
}

/** The host stopped sharing these: their units, cars and names are this page's own again, or the built-in figures. */
export async function removeSharedPacks(gone: readonly { kind: string; game: string }[]): Promise<void> {
  let figuresToo = false;
  for (const { kind, game } of gone) {
    if (kind === 'figure-pack') figures = null;
    const held: { keys(): Iterable<string>; delete(k: string): boolean } | null = kind === 'cars' ? cars : kind === 'catalog' ? catalogs : kind === 'model-pack' ? models : null;
    for (const g of held ? [...held.keys()] : []) if (itemGame.get(`${kind}|${g}`) === game) held!.delete(g);
    if (kind !== 'cars') {
      figuresToo = true;
      continue;
    }
    const store = useRaceStore.getState();
    const left = store.carPacks.filter((p) => !p.shared || cars.has(p.game));
    if (left.length !== store.carPacks.length) store.setCarPacks(left);
  }
  if (!figuresToo) return;
  await install();
  // What was built from them, on the page, in the workers and on the graphics card.
  releaseFigures();
}

/** The games whose catalogue, model pack or cars were shared and installed in this session ('' for the figure pack). */
export function sharedGames(kind: PackKind): Set<string> {
  if (kind === 'figure-pack') return new Set(figures ? [''] : []);
  return new Set(kind === 'catalog' ? catalogs.keys() : kind === 'cars' ? cars : models.keys());
}
