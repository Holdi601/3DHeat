/**
 * A local figure pack: figures kept on this machine only, outside the
 * repository, that replace the catalogue's figures of the same names while
 * the pack is present (for example figures prepared from material that may
 * not be published). Without a pack nothing changes.
 *
 * The pack is one JSON file, `{ "version": 1, "figures": { "<catalogue
 * name>": MeshFigureData, ... } }` (see `meshfig.ts`), each figure a full
 * mesh figure with its own coarse and far builds, its turret and gun as
 * jointed parts. Where one catalogue figure stands for game units of
 * different shapes, the pack may carry a figure per unit: `units` maps a
 * unit id to the pack figure it is drawn as, a catalogue name or a variant
 * `<catalogue name>@<anything>` that joins the catalogue as that figure's
 * kin (same domain and class) while the pack is installed. The dev and preview servers hand it out at
 * `FIGURE_PACK_ROUTE` from the path in the `HEAT3D_FIGURE_PACK` environment
 * variable or, failing that, the `figurePack` entry of the git-ignored
 * `tools/local-data.json` (vite.config.ts); the desktop app's window from the
 * same variable, else from the levels folder's `figure-packs`
 * (native/crates/server/src/packs.rs), its figures as JSON. A build served any
 * other way finds no pack.
 *
 * The page never takes the whole pack: the servers hand out an index (names,
 * units, a tag per figure) and each figure on its own, binary and compressed
 * (`figurepackBin.ts`), at a URL carrying its tag, so the browser keeps it
 * until it changes. Each thread installs the index once (`figurePackReady` in
 * the catalogue) and fetches a figure's data only when it is about to build it
 * (`loadPackFigures`): the model worker for the kinds a recording names, so a
 * pack of hundreds of figures costs a page only the figures it shows. Tests and
 * tools install a whole pack file with `installFigurePack`.
 */

import { setPackIcons, type HandSocket } from './clips';
import { setClipSources, type ClipSource } from './clipSets';
import { commonRig, parseRig, setPackRigs, withPersonRig, type PersonRig } from './personRig';
import { decodePackFigure, encodePackFigure } from './figurepackBin';
import { buildMeshFigure, type MeshFigureData } from './meshfig';
import { figureFromModelGlb, figureSide, kinFor, MODEL_PACK_ROUTE, modelVariantName, packSide, sidesMeet, vehicleKey, type ModelPackIndex, type PackVariant, type UnitSide } from './modelpack';
import { VehicleNames, vehicleSide } from './vehiclenames';
import { setPackLevelClimates } from './looks';
import { arma3SoldierKeys } from '../data/armaUnits';
import type { Template } from './kit';
import { heldName, itemPieces, itemWithParts, splitHeld } from './heldName';
import { withParts } from './weaponParts';
import { placeOf, type PartLight } from './weaponFit';
import { holdItem, type ItemLook } from './holdItem';
import { gripOf } from './itemFigure';
import type { SkinRef } from './skinLayout';

export interface FigurePack {
  version: 1;
  figures: Record<string, MeshFigureData>;
  /** Unit id (as the game names it) -> the pack figure it is drawn as. */
  units?: Record<string, string>;
}

/** What the servers hand out in place of the whole pack: its units and, per figure name, a tag that changes with the figure. */
export interface FigurePackIndex {
  version: 1;
  figures: Record<string, string>;
  units?: Record<string, string>;
  /** Where a figure is read from, when not from this page's server (a pack a session's host shared: `session/sharedPacks.ts`). */
  at?: Record<string, string>;
}

/** Where the dev and preview servers serve the pack's index (404 when there is none); a figure is at `/f/<name>?v=<tag>` under it. */
export const FIGURE_PACK_ROUTE = '/__heat3d/figure-pack';

interface Entry {
  build: () => Template;
}

/** The catalogue's own builders of the figures a pack replaced, by name (to put back). */
const replaced = new Map<string, () => Template>();
/** Variant figures a pack added to the catalogue (to take out again). */
const added = new Set<string>();
/** Aliases a pack's units set, with what each was before (to put back; undefined = none). */
const aliased = new Map<string, string | undefined>();
let aliasTable: Record<string, string> | undefined;
/** An installed index's figures: name -> tag, and where the figure is fetched (a figure pack's or a model pack's route). */
const indexed = new Map<string, { tag: string; at: string }>();
/**
 * Figures fetched for an installed index, and fetches under way, by where they come from and their tag: one model
 * drawn under several names (another game's units of the same vehicle, each on its own figure) is fetched once.
 */
const fetched = new Map<string, MeshFigureData>();
const fetching = new Map<string, Promise<void>>();
/** When each figure's data was last used, and how many bytes of it a thread keeps (`setPackDataRoom`). */
const usedAt = new Map<string, number>();
let dataRoom = Infinity;
/** Data used this lately stays, ms: a build that asked for it is under way. */
const DATA_IN_USE_MS = 10_000;
let trimming = false;

/**
 * How many bytes of models' data this thread keeps for their next build, the last used first. A worker builds a model
 * once and hands it over: a recording of many matches names hundreds, and each of the page's figure workers kept all
 * it had read, in the page's own memory (one process, one wall: `data/memory.ts` `MAX_TAB_ARRAY_BYTES`). Let go, a
 * model is read again from the pack when it is asked for next.
 */
export function setPackDataRoom(bytes: number): void {
  dataRoom = bytes;
}

/** Lets go of the figures' data nothing builds from now (a figure worker's, once the match is unloaded): read again when asked for. */
export function dropPackData(): void {
  trimData(performance.now(), 0);
}

/** Data a figure worker keeps for the next build of a model it has read (its finest build, its triangles). */
export const WORKER_DATA_ROOM = 128e6;

function bytesOf(m: MeshFigureData): number {
  let n = 0;
  for (const l of [...m.lods, ...(m.skins ?? [])]) n += typeof l === 'string' ? l.length : l.byteLength;
  return n;
}

function trimData(now: number = performance.now(), room = dataRoom): void {
  if (room === Infinity) return;
  const by = [...fetched].map(([k, m]) => ({ k, bytes: bytesOf(m), at: usedAt.get(k) ?? 0 })).sort((a, b) => b.at - a.at);
  let kept = 0;
  let later = false;
  for (const x of by) {
    kept += x.bytes;
    if (kept <= room) continue;
    if (now - x.at < DATA_IN_USE_MS) later = true;
    else {
      fetched.delete(x.k);
      usedAt.delete(x.k);
    }
  }
  if (!later || trimming) return;
  trimming = true;
  setTimeout(() => {
    trimming = false;
    trimData(performance.now(), room);
  }, DATA_IN_USE_MS);
}

/**
 * Why a figure's last fetch brought nothing: 'retry' a fetch that failed on its way (no answer in time, the line
 * dropped, the server busy), worth asking again; 'gone' the server has no such model or it does not read.
 */
export type PackFetchFailure = 'retry' | 'gone';
const failedAt = new Map<string, PackFetchFailure>();
/** Why a figure is 'gone', in the reader's or the server's words, by the same key (`packFigureReason`). */
const goneFor = new Map<string, string>();
const source = (name: string): string | undefined => {
  const ix = indexed.get(name);
  return ix ? `${ix.at}?v=${ix.tag}` : undefined;
};
const dataOf = (name: string): MeshFigureData | undefined => {
  const k = source(name);
  const m = k ? fetched.get(k) : undefined;
  if (m && dataRoom !== Infinity) usedAt.set(k!, performance.now());
  return m;
};
/** Counts every change of what the packs draw (an index installed or removed, a figure's data arrived): for views that keep what they built. */
let version = 0;

/**
 * Where the page's thread takes pack figures from (`packModels.ts`): built in a worker, adopted once on the GPU. Not
 * set (tests, tools, workers), a pack figure's data is fetched and the figure built where it is asked for.
 */
export interface PackTemplateSource {
  /** The figure, once it is here whole. */
  get(name: string): Template | undefined;
  /** Asks for figures; resolves once each is here or has failed. */
  load(names: string[]): Promise<void>;
  /** The figure with its triangles, which `get`'s goes without; null: there is none, undefined: on its way. */
  whole(name: string): Template | null | undefined;
  /** Resolves once `whole` has it, or there is none. */
  loadWhole(name: string): Promise<void>;
}
let templateSource: PackTemplateSource | null = null;

export function setPackTemplateSource(s: PackTemplateSource | null): void {
  templateSource = s;
  version++;
}

/** A pack figure has arrived from the template source: views that keep their builds build it again. */
export function packFigureArrived(): void {
  version++;
}

/** Whether a pack figure is here to build from: its data, or with a template source, the figure itself. */
const here = (name: string): boolean => {
  if (templateSource) return !!templateSource.get(name);
  if (!dataOf(name)) return false;
  // A person holding an item: the item's data too, unless its fetch failed (then the person alone; both are fetched together).
  const h = splitHeld(name);
  return !h || itemPieces(h.item).every((n) => !!dataOf(n) || failedAt.has(source(n) ?? ''));
};

/** Changes whenever a pack figure's data arrives or a pack is installed or removed (`packFigurePending`). */
export function packFiguresVersion(): number {
  return version;
}

/**
 * Whether `name` is a pack figure whose data is not here yet: built now it would be the figure it stands in for. A
 * view on the main thread that keeps its builds asks `loadPackFigures` for it and builds it once `packFiguresVersion`
 * has moved on.
 */
export function packFigurePending(name: string): boolean {
  return indexed.has(name) && !here(name);
}

/**
 * A pack figure with its triangles, where the page's own figures go without (`PackTemplateSource`): null where there
 * is none to be had or the page builds its figures itself, undefined while it is on its way (asked for now;
 * `packFiguresVersion` moves on once it is here).
 */
export function wholePackFigure(name: string): Template | null | undefined {
  return templateSource && indexed.has(name) ? templateSource.whole(name) : null;
}

/** Asks for a pack figure and its triangles; resolves once they are here or cannot be had. */
export async function loadWholeFigure(name: string): Promise<void> {
  if (!indexed.has(name)) return;
  await loadPackFigures([name]);
  await templateSource?.loadWhole(name);
}

function valid(m: unknown): m is MeshFigureData {
  const d = m as MeshFigureData;
  return (
    !!d &&
    (d.anchor === 'ground' || d.anchor === 'centre') &&
    Array.isArray(d.box) &&
    d.box.length === 6 &&
    Array.isArray(d.parts) &&
    d.parts.length > 0 &&
    Array.isArray(d.lods) &&
    d.lods.length > 0 &&
    d.lods.every((l) => typeof l === 'string' || l instanceof Uint16Array)
  );
}

/**
 * Puts the pack's figures in place of the catalogue's of the same names (names the catalogue lacks are skipped);
 * `builders` (the contact sheet's name -> builder map) follows along. Variant figures (`<name>@...`) of a catalogue
 * figure join the catalogue as its kin, and with `aliases` (the catalogue's alias table) the pack's `units` are drawn
 * as the pack figures they name. Returns how many figures it replaced or added.
 */
export function installFigurePack<E extends Entry>(
  catalog: Record<string, E>,
  pack: FigurePack,
  builders?: Record<string, () => Template>,
  aliases?: Record<string, string>,
): number {
  if (!pack || pack.version !== 1 || typeof pack.figures !== 'object') return 0;
  const names = Object.keys(pack.figures).filter((n) => valid(pack.figures[n]));
  return install(catalog, names, (name, own) => () => buildMeshFigure(pack.figures[name], own), pack.units, builders, aliases);
}

/**
 * Installs a pack's index (`fetchFigurePackIndex`) as `installFigurePack` does a whole pack, without any figure's
 * data: a pack figure builds from its data once `loadPackFigures` has it and, until then, as the catalogue's own
 * figure (and asks for the data, so a later build has it).
 */
export function installFigurePackIndex<E extends Entry>(
  catalog: Record<string, E>,
  index: FigurePackIndex,
  builders?: Record<string, () => Template>,
  aliases?: Record<string, string>,
): number {
  if (!index || index.version !== 1 || typeof index.figures !== 'object') return 0;
  const names = Object.keys(index.figures).filter((n) => typeof index.figures[n] === 'string');
  // What a unit is drawn as is worked out again (`kindOf`): its alias may name another figure now.
  packIndexStamp++;
  for (const n of names) indexed.set(n, { tag: index.figures[n], at: index.at?.[n] ?? `${FIGURE_PACK_ROUTE}/f/${encodeURIComponent(n)}` });
  return install(catalog, names, lazyBuilder, index.units, builders, aliases);
}

/** A pack figure's builder: from its data once `loadPackFigures` has it, until then as `own` (and the data is asked for). */
const lazyBuilder = (name: string, own: () => Template) => () => {
  if (templateSource) {
    const t = templateSource.get(name);
    if (t) return t;
    void templateSource.load([name]);
    return own();
  }
  const m = dataOf(name);
  if (m) return buildMeshFigure(m, own);
  void loadPackFigures([name]);
  return own();
};

/**
 * Installs the local model packs' index (`modelpack.ts`) over whatever figure each unit had. Each pack unit becomes a
 * variant of that figure (`modelVariantName`), drawn from its model once fetched, and a unit is drawn as, in turn:
 *
 * 1. its own model: a pack unit of that id (or one of its `aliases`), the first pack in the index order that has it;
 * 2. another game's model of the same vehicle: an alias whose catalogue figure some pack unit's id also stands for
 *    (two games' T-72B3 both drawn as `t-72b3`), from the first pack that has one, the unit with the
 *    shortest id there; or whose name is one of a pack unit's real vehicle names (`name`, `names`), as
 *    `vehiclenames.ts` takes names for the same vehicle ("T-72B3 obr. 2016" for "T-72B3");
 * 3. its figure, as before.
 *
 * Install it after a figure pack, so a model takes precedence over the pack's figure. Pack units with no figure to
 * stand in for are skipped. Returns how many pack units it installed.
 */
export function installModelPackIndex<E extends Entry & { domain?: string; cls?: string }>(
  catalog: Record<string, E>,
  index: ModelPackIndex,
  builders: Record<string, () => Template> | undefined,
  aliases: Record<string, string>,
): number {
  return whole(installModelPackIndexJob(catalog, index, builders, aliases));
}

/** A job run to its end at once. */
function whole<T>(g: Generator<unknown, T, void>): T {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
}

/** Units between two of the job's checkpoints. */
const UNITS_A_STEP = 128;

/**
 * `installModelPackIndex` as a job that yields at checkpoints (`data/slices.ts`), so the page takes it a slice a
 * frame: with every game's pack (20,000 vehicle names) it was one task of 100-200 ms when the index arrived. What
 * the rest of the page reads (the catalogue, the aliases, the packs' tables) changes only at the end, all at once.
 */
export function* installModelPackIndexJob<E extends Entry & { domain?: string; cls?: string }>(
  catalog: Record<string, E>,
  index: ModelPackIndex,
  builders: Record<string, () => Template> | undefined,
  aliases: Record<string, string>,
): Generator<void, number, void> {
  if (!index || index.version !== 1 || !Array.isArray(index.packs)) return 0;
  let step = 0;
  // Read by the page meanwhile: filled here, put in place at the end.
  const newIndexed = new Map<string, { tag: string; at: string }>();
  const newNamesByGame = new Map<string, Map<string, string>>();
  const newVehiclesByGame = new Map<string, VehicleNames<string>>();
  const newRealNames = new Map<string, string[]>();
  const newLooks = new Map<string, PackVariant[]>();
  const newRigs = new Map<string, PersonRig>();
  // A pack's people without joints of their own: those the others of it have (`commonRig`).
  const lentRigs = new Map<string, PersonRig>();
  const without = new Map<string, { rigs: PersonRig[]; names: string[] }>();
  const newClips = new Map<string, ClipSource>();
  const newItems = new Map<string, PackItem[]>();
  const newFitted = new Map<string, Set<string>>();
  const newSockets = new Map<string, HandSocket>();
  // Units drawn as another of their pack while they move (`movingAs`): its variant -> game and unit id; and every person's variant.
  const moves = new Map<string, string>();
  const variantOf = new Map<string, string>();
  const names: string[] = [];
  const units: Record<string, string> = {};
  /** A pack unit as it may be lent: its own variant, where its model is, its side. */
  type Lent = { name: string; game: string; id: string; side: UnitSide; ix: { tag: string; at: string } };
  const byFigure = new Map<string, Lent & { pack: number }>();
  const byName = new Map<string, Lent>();
  const sameVehicle = new VehicleNames<Lent>();
  const base = (f: string) => (f.indexOf('@') > 0 ? f.slice(0, f.indexOf('@')) : f);
  // A class's first figure (a generic one where the catalogue has it under the class's name).
  const classes = new Map<string, string>();
  for (const [n, e] of Object.entries(catalog)) if (e.cls && !n.includes('@') && !classes.has(e.cls)) classes.set(e.cls, n);
  const entry = (n: string) => catalog[n];
  const byClass = (cls: string) => (catalog[cls] ? cls : (classes.get(cls) ?? null));
  // Every pack's own units, also where an earlier pack has a unit of the same id (Battlefield 4's `lav25` and Arma
  // Reforger's `LAV25`): the alias table keeps the first, and a recording of the other game is drawn with its own
  // (`packGameOf`, `ownModelIn`).
  const claimed = new Map<string, Map<string, string>>();
  // Each game's units by id, so one listed twice counts once (an id another unit of the game has as an alias still
  // counts: Arma 3's "HEMTT Repair" shares its file with "HEMTT Box", which lists it, and keeps its own names).
  const seen = new Set<string>();
  for (const [pi, pack] of index.packs.entries()) {
    if (!pack || typeof pack.game !== 'string' || typeof pack.units !== 'object') continue;
    for (const [unit, info] of Object.entries(pack.units)) {
      if (++step % UNITS_A_STEP === 0) yield;
      const id = unit.trim().toLowerCase();
      if (!info || typeof info.tag !== 'string' || seen.has(`${pack.game}:${id}`)) continue;
      seen.add(`${pack.game}:${id}`);
      // A weapon or gadget: no unit, the item a person holds (`heldItems.ts`), its model fetched when one does.
      if (packSide(info) === 'item' && HELD_KINDS.test(`${info.kind ?? ''} ${info.type ?? ''}`)) {
        const item = modelVariantName('item', pack.game, id);
        newIndexed.set(item, { tag: info.tag, at: info.at ?? `${MODEL_PACK_ROUTE}/u/${encodeURIComponent(pack.game)}/${encodeURIComponent(id)}` });
        let list = newItems.get(pack.game);
        if (!list) newItems.set(pack.game, (list = []));
        list.push({ id: unit, names: [info.name, ...(info.names ?? [])].filter((n): n is string => typeof n === 'string' && n.trim() !== ''), model: item });
        const hand = info.sockets?.handR;
        if (hand) newSockets.set(item, hand);
        continue;
      }
      // What is fitted to a weapon (`weaponParts.ts`): its model fetched when a weapon in somebody's hands has it.
      if (packSide(info) === 'item' && info.type === 'attachment') {
        newIndexed.set(modelVariantName('item', pack.game, id), { tag: info.tag, at: info.at ?? `${MODEL_PACK_ROUTE}/u/${encodeURIComponent(pack.game)}/${encodeURIComponent(id)}` });
        let set = newFitted.get(pack.game);
        if (!set) newFitted.set(pack.game, (set = new Set()));
        set.add(id);
        continue;
      }
      // A static object (a barrier, a building, a container) and any other item stand for no unit: `kinFor` gives none.
      const kin = kinFor(id, info, entry, aliases, byClass);
      if (!kin) continue;
      const name = modelVariantName(kin, pack.game, id);
      // A pack a session's host shared names where each unit's model is (`session/sharedPacks.ts`).
      const ix = { tag: info.tag, at: info.at ?? `${MODEL_PACK_ROUTE}/u/${encodeURIComponent(pack.game)}/${encodeURIComponent(id)}` };
      newIndexed.set(name, ix);
      names.push(name);
      if (Array.isArray(info.variants) && info.variants.length > 1) newLooks.set(name, info.variants);
      // A person's joints, where its extractor wrote them (`personRig.ts`).
      const rig = info.domain === 'person' ? parseRig(info.rig) : null;
      if (rig) newRigs.set(name, rig);
      if (info.domain === 'person') {
        let w = without.get(pack.game);
        if (!w) without.set(pack.game, (w = { rigs: [], names: [] }));
        if (rig) w.rigs.push(rig);
        else w.names.push(name);
      }
      // Its own movements, played in place of the built one (`clipSets.ts`); not a shared pack's: its host sends models alone.
      if (info.clips && !info.at) newClips.set(name, { model: ix.at, tag: ix.tag, clips: `${MODEL_PACK_ROUTE}/clips/${encodeURIComponent(pack.game)}/${encodeURIComponent(id)}`, names: info.clips.names, ...(info.clips.hand ? { hand: info.clips.hand } : {}), ...(info.clips.skin ? { skin: `${MODEL_PACK_ROUTE}/skin/${encodeURIComponent(pack.game)}/${encodeURIComponent(id)}`, shared: `${pack.game}/${info.clips.file}` } : {}) });
      if (info.domain === 'person') {
        variantOf.set(`${pack.game}:${id}`, name);
        if (typeof info.movingAs === 'string') moves.set(name, `${pack.game}:${info.movingAs.trim().toLowerCase()}`);
      }
      // The pack's vehicles by their real names, for recordings of another game drawn with this game's models
      // (`modelOfVehicleIn`, the unit models choice).
      const real = [info.name, ...(info.names ?? [])].filter((n): n is string => typeof n === 'string' && n.trim() !== '');
      if (real.length) {
        let vn = newVehiclesByGame.get(pack.game);
        if (!vn) newVehiclesByGame.set(pack.game, (vn = new VehicleNames<string>()));
        vn.add(real, name, vehicleSide(info.domain, `${info.kind ?? ''} ${info.type ?? ''}`));
        newRealNames.set(name, real);
      }
      // The vehicle's names in its own game's recordings (an Arma 3 vehicle without a real counterpart: "Motorboat").
      let named = newNamesByGame.get(pack.game);
      if (!named) newNamesByGame.set(pack.game, (named = new Map()));
      for (const n of [info.name, ...(info.names ?? [])]) if (typeof n === 'string' && n.trim() && !named.has(n.trim().toLowerCase())) named.set(n.trim().toLowerCase(), name);
      for (const k of [id, ...(info.aliases ?? []).map((a) => a.trim().toLowerCase())]) {
        units[k] ??= name;
        let by = claimed.get(k);
        if (!by) claimed.set(k, (by = new Map()));
        if (!by.has(pack.game)) by.set(pack.game, name);
      }
      // An id an earlier pack has already: drawn as this game's own model only in this game's recordings.
      if (units[id] !== name) continue;
      const lent: Lent = { name, game: pack.game, id, side: packSide(info), ix };
      // Only an id the catalogue knows by name speaks for its figure's vehicle (not one placed by its type word).
      const known = aliases[id];
      if (known && sidesMeet(lent.side, figureSide(catalog[base(known)]), catalog[base(known)]?.cls)) {
        const had = byFigure.get(base(known));
        if (!had || (had.pack === pi && id.length < had.id.length)) byFigure.set(base(known), { ...lent, pack: pi });
      }
      for (const n of [info.name, ...(info.names ?? [])]) if (typeof n === 'string' && vehicleKey(n) && !byName.has(vehicleKey(n))) byName.set(vehicleKey(n), lent);
      sameVehicle.add([info.name, ...(info.names ?? [])], lent, vehicleSide(info.domain, `${info.kind ?? ''} ${info.type ?? ''}`));
    }
  }
  // Other games' units of the same vehicles (below), worked out before anything changes: what they lend, and
  // where (an alias key -> a variant name; a new variant's model).
  const lends = new Map<string, string>();
  const extraIx = new Map<string, { tag: string; at: string }>();
  const isIndexed = (name: string) => extraIx.has(name) || newIndexed.has(name) || indexed.has(name);
  const named = new Set(names);
  // Other games' units of the same vehicles: aliases left on a figure a pack model stands for, and real names. A
  // lent model sits on the borrowing unit's own figure (a DCS Mi-8MT on the Mi-8MTV2's, not on whatever figure the
  // lending game's unit stands in for), and only where the two are of one side: a helicopter's model never on a
  // fighter's figure, a drone's never on a crewed aircraft's.
  const extra: string[] = [];
  const lend = (key: string, l: Lent, onFigure: string | null) => {
    let name = l.name;
    if (onFigure && base(l.name) !== onFigure) {
      name = modelVariantName(onFigure, l.game, l.id);
      if (!isIndexed(name)) {
        extraIx.set(name, l.ix);
        extra.push(name);
      }
    }
    if (aliases[key] === name) return;
    lends.set(key, name);
  };
  for (const [key, fig] of Object.entries(aliases)) {
    if (++step % (UNITS_A_STEP * 4) === 0) yield;
    if (units[key] || fig.includes('@model:')) continue;
    const kin = base(fig);
    const e = catalog[kin];
    if (!e) continue;
    const side = figureSide(e);
    const meets = (l: Lent | undefined) => (l && sidesMeet(l.side, side, e.cls) ? l : undefined);
    const l = meets(byFigure.get(kin)) ?? meets(byName.get(vehicleKey(key))) ?? meets(sameVehicle.find([key], side === 'drone' ? '' : side, ['same'])?.value);
    if (l) lend(key, l, kin);
  }
  // A real vehicle name the catalogue has no figure or alias of: the lending unit's own variant (in the catalogue
  // once installed below).
  for (const [key, l] of byName) if (!aliases[key] && !units[key] && !catalog[key] && (catalog[l.name] || named.has(l.name))) lend(key, l, null);
  yield;
  // The units' figures into the catalogue, a slice at a time: no alias names them until the end.
  const { have } = yield* installNames(catalog, names, lazyBuilder, builders);
  yield;
  // All at once from here: the page sees the old packs or the new, never half.
  forgetHeld(catalog);
  heldCatalog = catalog as Record<string, Entry & { domain?: string }>;
  itemsByGame.clear();
  itemSockets.clear();
  for (const [n, h] of newSockets) itemSockets.set(n, h);
  for (const [g, l] of newItems) itemsByGame.set(g, l);
  fittedByGame.clear();
  for (const [g, l] of newFitted) fittedByGame.set(g, l);
  for (const [n, ix] of newIndexed) indexed.set(n, ix);
  namesByGame.clear();
  for (const [g, m] of newNamesByGame) namesByGame.set(g, m);
  vehiclesByGame.clear();
  for (const [g, v] of newVehiclesByGame) vehiclesByGame.set(g, v);
  realNames.clear();
  for (const [n, r] of newRealNames) realNames.set(n, r);
  packLooks.clear();
  for (const [n, v] of newLooks) packLooks.set(n, v);
  const newMoving = new Map<string, string>();
  for (const [n, to] of moves) {
    const as = variantOf.get(to);
    if (as && as !== n) newMoving.set(n, as);
  }
  for (const w of without.values()) {
    const rig = w.names.length ? commonRig(w.rigs) : null;
    if (rig) for (const n of w.names) lentRigs.set(n, rig);
  }
  setPackRigs(newRigs, newMoving, lentRigs);
  setClipSources(newClips);
  packGameList = index.packs.filter((p) => p && typeof p.game === 'string').map((p) => p.game);
  // The packs' level climates: which look a level picks (`looks.ts`).
  setPackLevelClimates(index.packs.map((p) => p?.levelEnv));
  setPackIcons(index.packs, MODEL_PACK_ROUTE);
  installUnits(catalog, have, units, aliases);
  ownByGame.clear();
  idsByGame.clear();
  for (const [id, by] of claimed) {
    if (by.size > 1) ownByGame.set(id, by);
    for (const g of by.keys()) {
      let ids = idsByGame.get(g);
      if (!ids) idsByGame.set(g, (ids = new Set()));
      ids.add(id);
    }
  }
  packIndexStamp++;
  aliasTable = aliases;
  for (const [n, ix] of extraIx) indexed.set(n, ix);
  for (const [key, name] of lends) {
    if (aliases[key] === name) continue;
    if (!aliased.has(key)) aliased.set(key, aliases[key]);
    aliases[key] = name;
  }
  if (extra.length) install(catalog, extra, lazyBuilder, undefined, builders);
  return names.length;
}

/** Unit ids more than one pack has a model of: id -> game -> that game's variant (`installModelPackIndex`). */
const ownByGame = new Map<string, Map<string, string>>();
/** Each pack's unit ids (and aliases), by game. */
const idsByGame = new Map<string, Set<string>>();
/** Each pack's vehicle names (real and display names, lower case), by game: the first unit of each name. */
const namesByGame = new Map<string, Map<string, string>>();
let packIndexStamp = 0;
/** Each pack's vehicles by their real names (`name`, `names`): the unit's variant. */
const vehiclesByGame = new Map<string, VehicleNames<string>>();
/** A pack unit's variant -> its real vehicle names. */
const realNames = new Map<string, string[]>();
/** The games of the installed packs, in the index's order. */
let packGameList: string[] = [];
/** A pack unit's variant -> its looks as the pack's index lists them (`ModelPackUnit.variants`), where it has more than one. */
const packLooks = new Map<string, PackVariant[]>();

/** A pack model's looks as its pack's index lists them (known before the model loads); undefined with one look. */
export function packModelLooks(variant: string): readonly PackVariant[] | undefined {
  return packLooks.get(variant);
}

/** The games whose model packs are installed, in the packs' order of precedence. */
export function packGames(): readonly string[] {
  return packGameList;
}

/** A pack model's real vehicle names (`name`, `names`); [] for anything else. */
export function packVehicleNames(variant: string): readonly string[] {
  return realNames.get(variant) ?? [];
}

/**
 * `game`'s pack model of the vehicle one of `names` stands for (the same vehicle, else the nearest of its family, as
 * `vehiclenames.ts` matches names across games), of the same side ('air', 'heli', 'ground', 'sea'): the variant it is
 * drawn as in `game`'s own recordings, so every thread that installed the packs can build it. Undefined for none.
 */
export function modelOfVehicleIn(game: string, names: readonly string[], side: string): string | undefined {
  if (!side) return undefined;
  return vehiclesByGame.get(game)?.find(names, side, ['same', 'family'])?.value;
}

/** Changes whenever a model packs' index is installed: what `packGameOf` and `ownModelIn` answered may have changed. */
export function modelPackIndexStamp(): number {
  return packIndexStamp;
}

/**
 * The game whose pack has the most of a recording's unit names as its own units (null: none has any): the game the
 * recording is of, as far as the packs can tell. Ties go to the earlier pack.
 */
export function packGameOf(names: Iterable<string>): string | null {
  if (!idsByGame.size) return null;
  const count = new Map<string, number>();
  for (const raw of names) {
    const id = raw.toLowerCase();
    for (const [g, ids] of idsByGame) {
      // (an Arma 3 soldier's key the pack has only a stand-in of counts too: `packIdVariants`)
      if (ids.has(id) || (g === 'arma3' && id.startsWith('arma3-soldier:') && packIdVariants(g, id).some((k) => ids.has(k)))) {
        count.set(g, (count.get(g) ?? 0) + 1);
      }
    }
  }
  let best: string | null = null;
  let top = 0;
  for (const [g, n] of count) if (n > top) [best, top] = [g, n];
  return best;
}

/**
 * A unit's own model in a recording of `game`, where more than one pack has a unit of that id: that game's, never the
 * other's. Undefined where the id is only one pack's (the alias table has it) or not this game's.
 */
export function ownModelIn(game: string, id: string): string | undefined {
  return ownByGame.get(id.toLowerCase())?.get(game);
}

/**
 * The model `game`'s pack has of a name (a unit id or an alias of one), as the recording of that game draws it: its
 * own game's model before any figure another of the recording's names would find (an Arma 3 recording names a vehicle
 * by its real counterpart, "Patria AMV", a catalogue figure, beside its own name, "AMV-7 Marshall", the pack's).
 * Undefined where `game`'s pack has no unit of that name.
 */
export function ownGameModel(game: string, id: string): string | undefined {
  for (const k of packIdVariants(game, id)) {
    const own = ownByGame.get(k)?.get(game);
    if (own) return own;
    if (!idsByGame.get(game)?.has(k)) continue;
    const a = aliasTable?.[k];
    if (a && a.includes(`@model:${game}:`)) return a;
  }
  return undefined;
}

/**
 * The ids a recording's name may have in `game`'s pack, the name itself first (lower case). Dota 2's replays name
 * the map's buildings by their entity names (`dota_goodguys_tower3_bot`, `good_rax_melee_mid`,
 * `npc_dota_watch_tower_top`, `npc_dota_ward_base`), the pack by the unit's (`goodguys_tower3_bot`,
 * `goodguys_melee_rax_mid`, `watch_tower`, `observer_wards`). DCS's ejected pilot, `Pilot`, is the pack's
 * `pilot_parashut` (only in a DCS recording: elsewhere a pilot is a soldier on foot). An Arma 3 soldier's key
 * (`arma3-soldier:west:spotter`) is followed by its role's stand-ins on that side (`arma3SoldierKeys`), for a pack
 * without a soldier of that role.
 */
export function packIdVariants(game: string, id: string): string[] {
  const k = id.trim().toLowerCase();
  if (game === 'arma3') {
    const keys = arma3SoldierKeys(k);
    return keys.length ? keys : [k];
  }
  // DCS recordings name an ejected pilot `Pilot`; the pack files him by his model (`pilot_parashut`).
  if (game === 'dcs') return k === 'pilot' ? [k, 'pilot_parashut'] : [k];
  if (game !== 'dota') return [k];
  const out = [k];
  const bare = k.replace(/^(npc_dota_|ent_dota_|dota_)/, '');
  out.push(bare);
  let m = /^(good|bad)_rax_(melee|range)_(top|mid|bot)$/.exec(bare);
  if (m) out.push(`${m[1]}guys_${m[2]}_rax_${m[3]}`);
  m = /^(good|bad)guys_tower4_(top|mid|bot)$/.exec(bare);
  if (m) out.push(`${m[1]}guys_tower4`);
  if (/^watch_tower_(top|bot|bottom)$/.test(bare)) out.push('watch_tower');
  // The wards as placed (the item's model): an observer ward, a sentry ward (true sight).
  if (bare === 'ward_base') out.push('observer_wards');
  if (bare === 'ward_base_truesight') out.push('sentry_wards');
  return [...new Set(out)];
}

/**
 * The model `game`'s pack has of a vehicle by its name (a real or display name, `name` and `names` in the pack), for
 * names no unit has as an id or alias: asked after `ownGameModel` has had every name of a row, so the most particular
 * name wins ("HEMTT Fuel" before "HEMTT").
 */
export function ownGameModelNamed(game: string, name: string): string | undefined {
  return namesByGame.get(game)?.get(name.trim().toLowerCase());
}

/**
 * Fetches the data of an installed index's figures among `names` that are not here yet (others are skipped), so their
 * builds take it. Resolves once each is here or has failed (a failed one keeps building as the catalogue's own); never
 * rejects.
 */
export function loadPackFigures(names: Iterable<string>): Promise<void> {
  // A person holding an item (`heldName.ts`): known here once asked for, and both models fetched.
  const asked: string[] = [];
  for (const n of names) {
    asked.push(n);
    if (ensureHeld(n)) asked.push(...itemPieces(splitHeld(n)!.item));
    else if (n.startsWith('item@model:') && ensureFitted(n)) asked.push(...itemPieces(n));
  }
  if (templateSource) return templateSource.load(asked.filter((n) => indexed.has(n) && !n.startsWith('item@model:')));
  const waits: Promise<void>[] = [];
  for (const name of asked) {
    const ix = indexed.get(name);
    const key = source(name);
    if (ix === undefined || key === undefined || fetched.has(key)) continue;
    let w = fetching.get(key);
    if (!w) {
      failedAt.delete(key);
      w = fetchPackFigure(ix.at, ix.tag).then((m) => {
        if (!fetching.has(key)) return;
        if (typeof m !== 'string') {
          fetched.set(key, m);
          usedAt.set(key, performance.now());
          version++;
          trimData();
        } else failedAt.set(key, m);
        fetching.delete(key);
      });
      fetching.set(key, w);
    }
    waits.push(w);
  }
  return Promise.all(waits).then(() => undefined);
}

/** Where a pack figure's data comes from ('' for a figure of no pack): another one after another pack was installed. */
export function packFigureSource(name: string): string {
  return source(name) ?? '';
}

/** Whether `name` is a figure of an installed index (a pack figure, built from its data once that is here). */
export function packFigureIndexed(name: string): boolean {
  return indexed.has(name);
}

/** Whether an installed index's figure has its data here (`loadPackFigures`). */
export function packFigureLoaded(name: string): boolean {
  return here(name);
}

/**
 * Why an installed index's figure is not here after `loadPackFigures` (undefined: it is here, under way, never asked
 * for, or of no pack): 'retry' its fetch failed on the way and a later `loadPackFigures` fetches it again; 'gone' the
 * server has no readable model for it.
 */
export function packFigureFailure(name: string): PackFetchFailure | undefined {
  const key = source(name);
  return key === undefined ? undefined : failedAt.get(key);
}

/** What a 'gone' figure's file or server said, for the log and the note on the page: a stand-in is never drawn without it. */
export function packFigureReason(name: string): string {
  return goneFor.get(source(name) ?? '') ?? 'no data';
}

/** A pack figure's data, once fetched (`loadPackFigures`); undefined before, or for a figure of no pack. */
export function packFigureData(name: string): MeshFigureData | undefined {
  return dataOf(name);
}

/** Where a shared pack's unit model is made into its figure, or a shared figure read (`session/sharedPacks.ts`; the page and the pack worker each register it). */
let sharedFigure: ((at: string) => Promise<ArrayBuffer | Uint8Array | null>) | null = null;

export function setSharedFigureSource(f: typeof sharedFigure): void {
  sharedFigure = f;
}

/**
 * At most this many model fetches at once from one thread. Each waits its turn here, not in the browser's own
 * queue (six a server): there a fetch's time limit ran while it waited behind others, and of 19 large models asked
 * at once only 7 were here within the minute; the rest gave up without a byte.
 */
export const PACK_FETCHES_AT_ONCE = 4;
/** A fetch that has brought no byte for this long (ms) gives up: the line is gone, not slow. */
export const PACK_FETCH_STALL_MS = 30_000;
let fetchesRunning = 0;
const fetchTurns: (() => void)[] = [];

async function fetchTurn<T>(f: () => Promise<T>): Promise<T> {
  if (fetchesRunning >= PACK_FETCHES_AT_ONCE) await new Promise<void>((go) => fetchTurns.push(go));
  fetchesRunning++;
  try {
    return await f();
  } finally {
    fetchesRunning--;
    fetchTurns.shift()?.();
  }
}

/** A response's body whole, given up when no byte came for `PACK_FETCH_STALL_MS` (`abort` ends the fetch). */
async function bodyOf(r: Response, cameAndGaveUp: () => boolean): Promise<Uint8Array> {
  if (!r.body) return new Uint8Array(await r.arrayBuffer());
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (cameAndGaveUp()) throw new Error('stalled');
    if (done) break;
    parts.push(value);
    n += value.byteLength;
  }
  if (parts.length === 1 && parts[0].byteOffset === 0) return parts[0];
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

/** A pack figure's data with where its model's images are read from, when it has any (`MeshFigureData.skinAt`). */
function withSkinAt(m: MeshFigureData, at: string, tag: string): MeshFigureData {
  if (m.images?.length) m.skinAt = { at, tag };
  return m;
}

/** A pack figure's data, or why there is none (`PackFetchFailure`). */
async function fetchPackFigure(at: string, tag: string): Promise<MeshFigureData | PackFetchFailure> {
  const gone = (why: string): 'gone' => {
    goneFor.set(`${at}?v=${tag}`, why);
    return 'gone';
  };
  if (/^shared(-figure)?:/.test(at)) {
    try {
      const bytes = sharedFigure ? await sharedFigure(at) : null;
      const m = bytes ? decodePackFigure(bytes) : null;
      return m && valid(m) ? withSkinAt(m, at, tag) : bytes ? gone('the shared figure is not one') : 'retry';
    } catch {
      return 'retry';
    }
  }
  return fetchTurn(async () => {
    // Given up only when nothing comes for a while (`PACK_FETCH_STALL_MS`): a large model on a slow line keeps
    // coming, and a fetch that hangs (seen with many requests to one server at once) ends and is asked again.
    const abort = new AbortController();
    let last = performance.now();
    let gaveUp = false;
    const watch = setInterval(() => {
      if (performance.now() - last < PACK_FETCH_STALL_MS) return;
      gaveUp = true;
      abort.abort();
    }, 1000);
    try {
      const r = await fetch(`${at}?v=${encodeURIComponent(tag)}`, { signal: abort.signal });
      last = performance.now();
      // Not there, or not allowed: asking again changes nothing. A busy or failing server: later.
      if (!r.ok) return r.status >= 500 || r.status === 408 || r.status === 429 ? 'retry' : gone(`the server answered ${r.status}`);
      const bytes = await bodyOf(r, () => {
        // A part came: the watch starts again from now.
        last = performance.now();
        return gaveUp;
      });
      let m: unknown = null;
      try {
        // The app's window server hands out the unit's model as the pack has it: made into its figure here, as the
        // development server does before sending it (vite.config.ts), the same way as a shared pack's (`sharedFigure.ts`).
        const type = r.headers.get('content-type') ?? '';
        if (type.includes('json')) {
          // Its figure pack's figures likewise: as the pack file has them, packed here.
          m = decodePackFigure(encodePackFigure(JSON.parse(new TextDecoder().decode(bytes)) as MeshFigureData));
        } else if (type.includes('gltf-binary')) {
          const scale = Number(r.headers.get('x-heat3d-scale'));
          m = decodePackFigure(encodePackFigure(figureFromModelGlb(bytes, scale > 0 ? scale : 1)));
        } else m = decodePackFigure(bytes);
      } catch (e) {
        return gone(e instanceof Error ? e.message : String(e));
      }
      return valid(m) ? withSkinAt(m, at, tag) : gone('not a figure');
    } catch {
      return 'retry';
    } finally {
      clearInterval(watch);
    }
  });
}

/** What each installed figure is built as until its data is here (`packStandIn`). */
const standIns = new Map<string, () => Template>();

/**
 * The figure an installed index's figure is drawn as until its data is here (the catalogue's own figure of that name,
 * or its kin's), to build without asking for the data (`packWorker.ts`, a figure built for the page); undefined for a
 * figure of no index.
 */
export function packStandIn(name: string): (() => Template) | undefined {
  return indexed.has(name) ? standIns.get(name) : undefined;
}

function install<E extends Entry>(
  catalog: Record<string, E>,
  names: string[],
  builder: (name: string, own: () => Template) => () => Template,
  units: Record<string, string> | undefined,
  builders?: Record<string, () => Template>,
  aliases?: Record<string, string>,
): number {
  const { n, have } = whole(installNames(catalog, names, builder, builders));
  installUnits(catalog, have, units, aliases);
  return n;
}

/** `install`'s figures, a checkpoint every few hundred (`installModelPackIndexJob`): no alias names them yet. */
function* installNames<E extends Entry>(
  catalog: Record<string, E>,
  names: string[],
  builder: (name: string, own: () => Template) => () => Template,
  builders?: Record<string, () => Template>,
): Generator<void, { n: number; have: Set<string> }, void> {
  let n = 0;
  version++;
  const have = new Set<string>();
  for (const [i, name] of names.entries()) {
    if (i % 512 === 511) yield;
    const at = name.indexOf('@');
    const kin = at > 0 ? catalog[name.slice(0, at)] : undefined;
    if (at > 0 && kin && !catalog[name]) {
      // A variant: the kin's own builder stands behind it (a hybrid takes that one's hull).
      const own = replaced.get(name.slice(0, at)) ?? kin.build;
      standIns.set(name, own);
      catalog[name] = { ...kin, build: (kin as { domain?: string }).domain === 'person' ? withPersonRig(name, builder(name, own)) : builder(name, own) };
      added.add(name);
      if (builders) builders[name] = catalog[name].build;
      have.add(name);
      n++;
      continue;
    }
    const e = catalog[name];
    if (!e) continue;
    const own = replaced.get(name) ?? e.build;
    replaced.set(name, own);
    standIns.set(name, own);
    e.build = (e as { domain?: string }).domain === 'person' ? withPersonRig(name, builder(name, own)) : builder(name, own);
    if (builders) builders[name] = e.build;
    have.add(name);
    n++;
  }
  return { n, have };
}

/** `install`'s units: each one's alias to its figure. */
function installUnits<E extends Entry>(catalog: Record<string, E>, have: Set<string>, units: Record<string, string> | undefined, aliases?: Record<string, string>): void {
  if (aliases && units && typeof units === 'object') {
    aliasTable = aliases;
    for (const [unit, name] of Object.entries(units)) {
      if (typeof name !== 'string' || !catalog[name] || !have.has(name)) continue;
      const key = unit.toLowerCase();
      if (!aliased.has(key)) aliased.set(key, aliases[key]);
      aliases[key] = name;
    }
  }
}

/**
 * Lets go of the figures a session's host shared, except those read from `keep` (the addresses of what is still
 * shared): nothing is drawn from them any more, and the units they stood for find their own figures again once the
 * packs that are left are installed (`installSessionPacks`). Returns whether any went.
 */
export function forgetSharedFigures(keep: ReadonlySet<string>, aliases: Record<string, string>): boolean {
  let any = false;
  for (const [name, ix] of indexed) {
    if (!/^shared(-figure)?:/.test(ix.at) || keep.has(ix.at)) continue;
    const k = source(name)!;
    fetched.delete(k);
    usedAt.delete(k);
    failedAt.delete(k);
    indexed.delete(name);
    any = true;
  }
  if (!any) return false;
  for (const [key, was] of aliased) {
    if (was === undefined) delete aliases[key];
    else aliases[key] = was;
  }
  aliased.clear();
  // Names other games' catalogues lent the models to (`lendCatalogModels`).
  for (const [key, fig] of Object.entries(aliases)) if (fig.includes('@model:') && !indexed.has(fig)) aliases[key] = fig.slice(0, fig.indexOf('@model:'));
  packIndexStamp++;
  version++;
  return true;
}

/** Puts the catalogue's own figures and aliases back. */
export function removeFigurePack<E extends Entry>(catalog: Record<string, E>, builders?: Record<string, () => Template>): void {
  for (const [name, own] of replaced) {
    if (catalog[name]) catalog[name].build = own;
    if (builders) builders[name] = own;
  }
  replaced.clear();
  for (const name of added) {
    delete catalog[name];
    if (builders) delete builders[name];
  }
  added.clear();
  standIns.clear();
  if (aliasTable) {
    for (const [key, was] of aliased) {
      if (was === undefined) delete aliasTable[key];
      else aliasTable[key] = was;
    }
  }
  aliased.clear();
  ownByGame.clear();
  idsByGame.clear();
  namesByGame.clear();
  vehiclesByGame.clear();
  realNames.clear();
  packLooks.clear();
  setPackLevelClimates([]);
  packGameList = [];
  indexed.clear();
  fetched.clear();
  usedAt.clear();
  fetching.clear();
  failedAt.clear();
  goneFor.clear();
  version++;
}

/**
 * The pack's index the server hands out, or null (no server route, no pack, or not one). Never throws. Checked with
 * the server on each page load (unchanged: a bodiless 304).
 */
export async function fetchFigurePackIndex(): Promise<FigurePackIndex | null> {
  try {
    const r = await fetch(FIGURE_PACK_ROUTE, { cache: 'no-cache' });
    // 204: the server has no pack.
    if (!r.ok || r.status === 204 || !(r.headers.get('content-type') ?? '').includes('json')) return null;
    const p = (await r.json()) as FigurePackIndex;
    return p && p.version === 1 && typeof p.figures === 'object' ? p : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Items a person holds (`holdItem.ts`, `heldItems.ts`)

/** Which items of a pack are held in the hands: weapons and gadgets, by those words or by their class as Counter-Strike's pack has it (not doors, armour, equipment worn or props). */
const HELD_KINDS = /\b(weapon|gadget|pistol|rifle|sniper|smg|shotgun|lmg|knife|grenade|taser|c4)\b/i;

/** A weapon or gadget of a pack: its unit id, its names, and its model's name (`item@model:<game>:<unit>`). */
export interface PackItem {
  id: string;
  names: string[];
  model: string;
}

/** Each pack's weapons and gadgets, by game. */
const itemsByGame = new Map<string, PackItem[]>();
/** Each pack's weapon attachments (`weaponParts.ts`), their unit ids, by game. */
const fittedByGame = new Map<string, Set<string>>();

/** Whether a game's pack has a weapon attachment of this name (its class in the game). */
export function hasAttachment(game: string, name: string): boolean {
  return fittedByGame.get(game)?.has(name.trim().toLowerCase()) ?? false;
}

/** A pack's weapon with attachments of its pack on it (those the pack has), as the model name everything here takes. */
export function fittedItem(item: string, game: string, parts: readonly string[]): string {
  const name = itemWithParts(item, parts.map((p) => p.trim().toLowerCase()).filter((p) => hasAttachment(game, p)));
  return ensureFitted(name) ? name : item;
}

/** Puts a fitted weapon's name among the indexed ones: its file is the bare weapon's. Every thread does it when first asked. */
function ensureFitted(item: string): boolean {
  if (indexed.has(item)) return true;
  const [bare, ...parts] = itemPieces(item);
  const ix = parts.length ? indexed.get(bare) : undefined;
  if (!ix) return false;
  indexed.set(item, ix);
  heldNames.add(item);
  return true;
}

/** Each item's own place for the hand that holds it, by its model's name. */
const itemSockets = new Map<string, HandSocket>();

/** How a held figure's item lies in its person's hand: its own place for it, null where it names none; and its grip (`gripOf`). */
export function heldSocket(name: string): { socket: HandSocket | null; grip: readonly number[] } | null {
  const h = splitHeld(name);
  const t = h && itemTemplate(h.item);
  return t ? { socket: itemSockets.get(itemPieces(h.item)[0]) ?? null, grip: gripOf(t) } : null;
}

/** The lights and lasers on the weapon a held figure's name has in its hands, each at its place in the item's own frame. */
export function heldLights(name: string): PartLight[] {
  const [bare, ...parts] = itemPieces(splitHeld(name)?.item ?? '');
  const w = parts.length ? dataOf(bare)?.weapon : undefined;
  if (!w) return [];
  return parts.flatMap((n) => {
    const a = dataOf(n)?.attachment;
    const at = a?.lights.length ? placeOf(w, a) : null;
    return at ? a!.lights.map((l) => ({ ...l, at: [0, 1, 2].map((r) => at[r * 4] * l.at[0] + at[r * 4 + 1] * l.at[1] + at[r * 4 + 2] * l.at[2] + at[r * 4 + 3]) })) : [];
  });
}

/** A pack's weapons and gadgets (`heldItems.ts` matches a recording's item names on them); none for a game without. */
export function packItems(game: string): readonly PackItem[] {
  return itemsByGame.get(game) ?? [];
}

/** The catalogue the packs were installed in (each thread its own): held figures join it when first named. */
let heldCatalog: Record<string, Entry & { domain?: string }> | null = null;
/** Held figures put in the catalogue, to take out with the packs. */
const heldNames = new Set<string>();
/** Each item's template, built once a thread (the items are small). */
const itemTemplates = new Map<string, Template>();

function forgetHeld(catalog: Record<string, Entry>): void {
  for (const n of heldNames) {
    delete catalog[n];
    indexed.delete(n);
    standIns.delete(n);
  }
  heldNames.clear();
  itemTemplates.clear();
  itemLooks.clear();
}

/** Each item's own look (`itemLook.ts`), where the pack worker has made it: its held figures are coloured by it. */
const itemLooks = new Map<string, ItemLook>();

/** Gives an item its look (`holdItem.ts` `ItemLook`), for the held figures built from here on. */
export function setItemLook(item: string, look: ItemLook | null): void {
  if (look) itemLooks.set(item, look);
  else itemLooks.delete(item);
}

/** The skin of an item's full build (its atlas: `Template.skin`), once its data is here; null for none. */
export function packItemSkin(item: string): SkinRef | null {
  return (!templateSource && itemTemplate(item)?.skin) || null;
}

/** An item's template from its data, once it is here (`loadPackFigures`); null before or where it cannot be had. */
function itemTemplate(item: string): Template | null {
  let t = itemTemplates.get(item);
  if (t) return t;
  const m = dataOf(item);
  if (!m) return null;
  const parts = itemPieces(item).slice(1);
  // Attachments still on their way: not kept, so they are on it once they are here.
  const whole = parts.every((n) => dataOf(n) || failedAt.has(source(n) ?? ''));
  t = parts.length ? withParts(m, parts.flatMap((n) => (dataOf(n) ? [{ data: dataOf(n)!, look: itemLooks.get(n) }] : []))) : buildMeshFigure(m);
  if (whole) itemTemplates.set(item, t);
  return t;
}

/**
 * A pack's item (an `item@model:` name: a weapon or gadget a person holds, drawn beside them by `itemFigure.ts`) with
 * its triangles: null while it is on its way (asked for now; `packFiguresVersion` moves on once it is here) or where it
 * cannot be had. Items are no catalogue figures: they are drawn only in hands. With a template source the worker builds
 * it (`wholePackFigure`, which keeps every item: they are few and small).
 */
export function packItemFigure(item: string): Template | null {
  if (!item.startsWith('item@model:') || !indexed.has(item)) return null;
  if (templateSource) return templateSource.whole(item) ?? null;
  const t = itemTemplate(item);
  // Asked for once: a fetch that failed is not asked again each frame.
  if (!t && !failedAt.has(source(item)!)) void loadPackFigures([item]);
  return t;
}

/**
 * Puts a held figure's name (`heldName.ts`) in the catalogue, where its person is a pack figure and its item a pack's
 * weapon or gadget: built from both models (`holdItem`), its person's stand-in meanwhile, its data the person's. Every
 * thread does it when first asked for the name (the workers know it by the name alone). Whether the name is one.
 */
export function ensureHeld(name: string): boolean {
  if (heldNames.has(name)) return true;
  const h = splitHeld(name);
  const cat = heldCatalog;
  if (!h || !cat) return false;
  const pe = cat[h.person];
  const ix = indexed.get(h.person);
  if (!pe || pe.domain !== 'person' || !ix || !(indexed.has(h.item) || ensureFitted(h.item))) return false;
  const own = standIns.get(h.person) ?? pe.build;
  standIns.set(name, own);
  indexed.set(name, ix);
  const build = () => {
    if (templateSource) {
      const t = templateSource.get(name);
      if (t) return t;
      void templateSource.load([name]);
      return pe.build();
    }
    const p = pe.build();
    return dataOf(h.person) ? holdItem(p, itemTemplate(h.item), itemLooks.get(itemPieces(h.item)[0])) : p;
  };
  cat[name] = { ...pe, build: withPersonRig(name, build) };
  heldNames.add(name);
  version++;
  return true;
}

/** The figure of `person` holding `item` (a `PackItem.model`), put in the catalogue (`ensureHeld`); null where it cannot be. */
export function heldFigure(person: string, item: string): string | null {
  const name = heldName(person, item);
  return ensureHeld(name) ? name : null;
}

/** A held figure's finest build (the pack worker builds it on its own, `PackAsk.fine`): the person's with the item's. */
export function heldFine(name: string, personFine: Template | null): Template | null {
  const h = splitHeld(name);
  if (!personFine || !h || !heldNames.has(name)) return personFine;
  const it = itemTemplate(h.item);
  return holdItem(personFine, it?.fine?.() ?? it, itemLooks.get(itemPieces(h.item)[0]));
}
