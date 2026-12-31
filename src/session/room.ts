/**
 * The host's room: what the host has on screen that every member needs too -
 * the map, the game's unit catalogue and model pack, the cars of the host's
 * laps and the laps, the figures of its figure pack, the host's data - and what of it the host shares. The host's viewer keeps it in a document only
 * the host may write (`host-room`, native/crates/session/src/roles.rs), so
 * every member follows it live:
 *
 * - The host loads a map: every member loads it by itself, from their own
 *   levels folder when they have it, else from what the host shares.
 * - What a member lacks goes back to the host with the member's presence
 *   (`lacks.ts`). The host is asked, when such a member joins and whenever
 *   the map changes, whether to share it with them; nothing is shared unless
 *   the host says so.
 * - What the host shares and a member lacks: the member is asked once
 *   ("download?"), and after Yes it is fetched, checked by hash and loaded.
 *
 * Needs carry names, kinds, games and sizes only; never a path of the host's.
 */

import { create } from 'zustand';
import { gameName } from '../data/pickIdentity';
import { sameGame } from '../library/games';
import { FIGURES_ONLY, OTHER_DATA, setHostModelChoice } from '../figures/modelChoice';
import { currentCatalogSelection } from '../state/catalogSelection';
import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';
import { inCache, isHeld, itemBytes, loadHostData, loadShared, refreshShareIndex, sharedNow, unshare, useShareIndex, withdrawShare, type CatalogEntry, type PackListing, type ShareIndex, type ShareKind, type SharedItem } from './assets';
import { loadedData } from './dataRefs';
import { dataKey, dataName, publishedData, type DataProgress } from './dataShare';
import { dataForAll, dataId, dataMayGo, dataOpen, dataShared, lapsMayGo, lapsShared, levelMayGo, saidNo } from './goesOut';
import { hostMap, useHostOpen } from './goesOutState';
import { dataNeedId, needId, isLevelOf } from './needIds';
import { lapsBytes, lapsTag, loadPublishedLaps, publishedLaps } from './lapShare';
import { sameLevel } from './levelRequest';
import { setMyLacks, useLacks } from './lacks';
import { carNeedsOf, dataUnitNames, knownUnits, modelNeedsOf, neededByNames, packListingOf, unitsBytes } from './neededModels';
import { registerSharedDoc } from './shared';
import { holdOf, useFrameHold } from './frameHold';
import { mirroredGame, planGame, type MirroredGame } from '../data/frames';
import { sceneGame } from '../state/sceneFrame';
import { usePlanStore } from '../state/planStore';
import { hasContent } from '../tactics/autosave';
import { appVersion } from '../crash/capture';
import type { PackKind } from './sharedPacks';
import { dropTaken, isHostLevel, takenItems } from './sessionFiles';
import { useSessionStore, type SessionRole } from './store';

export { dataNeedId, needId };

export const ROOM_DOC = 'host-room';

export type NeedKind = 'level' | 'catalog' | 'model-pack' | 'cars' | 'figure-pack' | 'data' | 'laps';

/** A pack of bodies - a game's unit models, its cars, the figure pack - of which only those the session needs are shared. */
export const isBodies = (kind: string): kind is 'model-pack' | 'cars' | 'figure-pack' => kind === 'model-pack' || kind === 'cars' || kind === 'figure-pack';

/** Something the host has on screen that members need too. */
export interface Need {
  id: string;
  kind: NeedKind;
  name: string;
  game: string;
  /** What sharing it sends, bytes (0: not known). */
  size: number;
  /** How many files it is (the host's data: the files of the matches it has loaded). */
  files?: number;
  /** A pack of bodies: how many of its models, cars or figures the session needs (the loaded data's, and those shared already). */
  units?: number;
  /** The host's laps: which they are (`lapsTag`); how many is `units`. */
  tag?: string;
}

/** A shared item that answers a need: what a member fetches. */
export interface Offer {
  /** The shared item's id (`data`: the host's published data, `laps`: its laps). */
  id: string;
  need: string;
  kind: ShareKind | 'data' | 'laps';
  name: string;
  game: string;
  size: number;
  files: number;
  /** The manifest's hash (the data's own hash for `data`). */
  manifest: string;
  confidential?: boolean;
  /** Some of a pack's models, cars or figures only: how many, of how many the pack has. */
  units?: number;
  of?: number;
}

export interface RoomState {
  /** The need id of the host's map; '' when no map is loaded. */
  level: string;
  needs: Need[];
  offers: Offer[];
  /**
   * The unit models the host draws the data with (its choice, `figures/modelChoice.ts`: '' each game's own models,
   * `FIGURES_ONLY`, or a game drawn first) and the game of the data it is for: members follow it, so everyone sees
   * the same models (where they have them, else as the room asks).
   */
  models?: string;
  modelsGame?: string;
  /** Needs (maps, models: the host's extracted game assets) the host said it is not sharing; a member is told so. */
  notSharing?: string[];
  /** How often the host stopped sharing something in this session: members look then whether they still may have what they took. */
  withdrawn?: number;
  /** What may go to everyone now of what comes out of the recordings (`goesOut.ts`): the data's need id, the laps' tag, the need id of the map whose name may. */
  open?: { data?: string; laps?: string; level?: string };
  /** Units and cars the host itself draws as simple figures (no game model on its machine either), by the data's names. */
  standIns?: string[];
  /**
   * The game on the host's screen, when that is one older viewers draw in mirror image (`frameHold.ts`): its server holds
   * the shared data and places back from members on such a viewer.
   */
  turned?: string;
  /** The host's 3DHeat (`crash/capture.ts`, `appVersion`): a member on another one is told (`versionGap`). */
  version?: string;
}

/**
 * What a level not shared is called in the room: a member finds its own copy by the need's id (`isLevelOf`). Not empty:
 * an older member would take any level of its own for it.
 */
const UNNAMED = '?';

/** At most this many stand-in names travel in the room. */
export const STAND_INS_MAX = 100;

const EMPTY: RoomState = { level: '', needs: [], offers: [] };

export const useRoom = create<{ doc: RoomState }>(() => ({ doc: EMPTY }));

let registered = false;

/** The room's document in the shared layers (once). */
export function registerRoomDoc(): void {
  if (registered) return;
  registered = true;
  registerSharedDoc({
    key: ROOM_DOC,
    colls: ['needs', 'offers'],
    get: () => useRoom.getState().doc,
    set: (state) => {
      const doc = readRoom(state);
      // (A host of an older version: what it shares.)
      useHostOpen.setState({ data: doc.open?.data ?? doc.offers.find((o) => o.kind === 'data')?.need ?? '', laps: doc.open?.laps ?? (doc.offers.some((o) => o.kind === 'laps') ? (doc.needs.find((n) => n.kind === 'laps')?.tag ?? '') : ''), level: doc.level, map: !!doc.level && (doc.open?.level === doc.level || doc.needs.some((n) => n.id === doc.level && !!n.name && n.name !== UNNAMED)) });
      useRoom.setState({ doc });
    },
    empty: () => EMPTY,
    // Nothing of it belongs in a session file: it follows what is loaded.
    hasContent: () => false,
  });
}

function readRoom(v: unknown): RoomState {
  const o = (v ?? {}) as Partial<RoomState>;
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
  const needs = (Array.isArray(o.needs) ? o.needs : [])
    .filter((n) => n && typeof n.id === 'string' && ['level', 'catalog', 'model-pack', 'cars', 'figure-pack', 'data', 'laps'].includes(n.kind))
    .map((n) => ({ id: n.id, kind: n.kind, name: n.kind === 'level' && n.name === UNNAMED ? '' : str(n.name), game: str(n.game), size: num(n.size), ...(num(n.files) > 1 ? { files: num(n.files) } : {}), ...(num(n.units) > 0 ? { units: num(n.units) } : {}), ...(/^[\w-]{1,40}$/.test(str(n.tag)) ? { tag: str(n.tag) } : {}) }));
  const offers = (Array.isArray(o.offers) ? o.offers : [])
    .filter((x) => x && typeof x.id === 'string' && typeof x.need === 'string' && /^[0-9a-f]{64}$/.test(str(x.manifest)))
    .map((x) => ({
      id: x.id,
      need: x.need,
      kind: x.kind,
      name: str(x.name),
      game: str(x.game),
      size: num(x.size),
      files: num(x.files),
      manifest: x.manifest,
      confidential: !!x.confidential,
      ...(num(x.units) > 0 ? { units: num(x.units), ...(num(x.of) > 0 ? { of: num(x.of) } : {}) } : {}),
    }));
  const models = /^[\w-]{0,40}$/.test(str(o.models)) ? str(o.models) : '';
  const modelsGame = /^[\w-]{0,40}$/.test(str(o.modelsGame)) ? str(o.modelsGame) : '';
  const standIns = (Array.isArray(o.standIns) ? o.standIns : []).filter((x): x is string => typeof x === 'string' && x !== '').slice(0, STAND_INS_MAX).map((x) => x.slice(0, 80));
  const notSharing = (Array.isArray(o.notSharing) ? o.notSharing : []).filter((x): x is string => typeof x === 'string' && needs.some((n) => n.id === x));
  const turned = mirroredGame(o.turned);
  const gone = num(o.withdrawn);
  const version = /^[\w.+-]{1,40}$/.test(str(o.version)) ? str(o.version) : '';
  const id = (x: unknown) => (/^[\w-]{1,40}$/.test(str(x)) ? str(x) : '');
  const open = { ...(id(o.open?.data) ? { data: id(o.open?.data) } : {}), ...(id(o.open?.laps) ? { laps: id(o.open?.laps) } : {}), ...(id(o.open?.level) ? { level: id(o.open?.level) } : {}) };
  return { level: str(o.level), needs, offers, ...(open.data || open.laps || open.level ? { open } : {}), ...(turned ? { turned } : {}), ...(notSharing.length ? { notSharing } : {}), ...(gone ? { withdrawn: gone } : {}), ...(models || modelsGame ? { models, modelsGame } : {}), ...(standIns.length ? { standIns } : {}), ...(version ? { version } : {}) };
}

/** The one need for the host's laps. */
export const LAPS_NEED = needId('laps', 'laps');

// ------------------------------------------------------------ the host

/** The host's own record of which catalogue item answers each need (paths stay here). */
const sources = new Map<string, CatalogEntry>();

/** The catalogue item a need is made from, on the host's machine (a pack of bodies: those the session needs only). */
export function needSource(id: string): CatalogEntry | undefined {
  return sources.get(id);
}

/** The host's levels on screen so far, by their need: the others are told the name with the level. */
const levelNames = new Map<string, string>();

/** A need's name on the host's own screen: the level's, the data's and the laps' too, which the others are told once they are shared. */
export function needName(n: Pick<Need, 'id' | 'kind' | 'name'>): string {
  if (n.kind === 'level') return levelNames.get(n.id) ?? n.name;
  if (n.name) return n.name;
  if (sources.has(n.id)) return sources.get(n.id)!.name;
  if (n.kind === 'data') return dataName(loadedData().picked);
  return n.kind === 'laps' ? lapsName() : '';
}

function lapsName(): string {
  const { laps } = useRaceStore.getState();
  return laps.find((l) => l.track)?.track ?? gameName(laps[0]?.game) ?? laps[0]?.game ?? '';
}

/** A pack need on the host: its pack, the list of its bodies, what the session needs of it and what is shared of it. */
export interface PackPlan {
  need: string;
  /** The whole pack, as the catalogue lists it. */
  pack: CatalogEntry;
  listing: PackListing;
  /** Units, cars or figures the loaded data is drawn with (by the pack's ids). */
  needed: string[];
  /** Units shared now; null when the whole pack is. */
  shared: string[] | null;
  /** Needed and not shared yet. */
  missing: string[];
}

const plans = new Map<string, PackPlan>();

/** Needs answered from the catalogue folder the host said no to, or stopped sharing: what a member is told. */
const withheld = new Set<string>();
/** What the host decides about: an item of its catalogue folder, or what it loaded itself. */
const canSay = (n: Need) => n.kind === 'data' || n.kind === 'laps' || sources.has(n.id);
/** Those of them the host stopped sharing itself: not asked about again until the host shares them again. */
const stopped = new Set<string>();
/** `RoomState.withdrawn`: also something of another map than the one on screen may have stopped. */
let withdrawn = 0;

/** The server serves these no more (all of them without `path`): the room says so at once, and the host is not asked again about them. */
async function noteStopped(path?: string): Promise<void> {
  for (const [id, it] of sources) {
    if (path !== undefined && it.path !== path) continue;
    withheld.add(id);
    stopped.add(id);
  }
  withdrawn++;
  const { index, at } = useShareIndex.getState();
  const left = <T,>(list: T[] | undefined, of: (x: T) => string | undefined) => (path === undefined ? [] : (list ?? []).filter((x) => of(x) !== path));
  if (index) useShareIndex.setState({ index: { ...index, shared: left(index.shared, (s) => s.path), agreed: left(index.agreed, (p) => p) }, at });
  await refreshHostRoom();
}

/** The host takes back the agreement to share its game assets in this session: the server stops at once, the room follows. */
export async function withdrawAssets(): Promise<void> {
  await withdrawShare();
  await noteStopped();
}

/** The host stops sharing one item (and with it the agreement to share it). */
export async function stopAsset(item: { id: string; path?: string }): Promise<void> {
  await unshare(item.id);
  await noteStopped(item.path ?? '');
}

/** The host's pack needs with their plans, for the panel. */
export function packPlans(): PackPlan[] {
  return [...plans.values()];
}

/** Whether a shared item gives all a need asks for (a pack shared in part may not). */
export function offerCovers(o: Pick<Offer, 'units'> | undefined, n: Pick<Need, 'units'>): boolean {
  return !!o && (o.units === undefined || o.units >= (n.units ?? 0));
}

/**
 * The item of the catalogue folder a need is shared from, with its list: the one shared from already, else the one with
 * all (or most) of the wanted bodies; the likely ones (`first`) are read first, the others only where those lack some.
 * Null while its list is being read (the room is published again then), or when there is none.
 */
function packItem(items: CatalogEntry[], want: Iterable<string>, fits: (i: CatalogEntry, l: PackListing) => boolean, first: (i: CatalogEntry) => boolean): { item: CatalogEntry; listing: PackListing | 'failed' } | null {
  const wanted = [...want].map((x) => x.toLowerCase());
  const taken = new Set((useShareIndex.getState().index?.shared ?? []).map((s) => s.path));
  let best: { item: CatalogEntry; listing: PackListing; n: number } | null = null;
  for (const item of [...items].sort((a, b) => Number(taken.has(b.path)) - Number(taken.has(a.path)) || Number(first(b)) - Number(first(a)))) {
    const listing = packListingOf(item.path, publishRoom);
    // One after the other: a car file's list may be tens of megabytes to read.
    if (listing === 'loading') return null;
    // No list (an older server, a file of an old version): only by hand, whole - or it is shared so already.
    if (listing === 'failed') {
      if (taken.has(item.path) && first(item)) return { item, listing };
      continue;
    }
    if (!fits(item, listing)) continue;
    if (taken.has(item.path)) return { item, listing };
    const n = knownUnits(listing, wanted).length;
    if (n > (best?.n ?? 0)) best = { item, listing, n };
    if (n === wanted.length) break;
  }
  return best;
}

/** The games whose cars are shared (as their files name the game), also when no loaded lap needs them now. */
function carsShared(items: CatalogEntry[], index: ShareIndex | null): string[] {
  const out: string[] = [];
  for (const s of index?.shared ?? []) {
    if (s.kind !== 'cars' || !s.path || !items.some((i) => i.path === s.path)) continue;
    const l = packListingOf(s.path, publishRoom);
    if (typeof l !== 'object') continue;
    // As the loaded cars' file writes the game, where it is loaded.
    out.push(useRaceStore.getState().carPacks.find((p) => p.game.toLowerCase() === l.game)?.game ?? (l.game || s.game));
  }
  return out;
}

/** Whether anyone but `me` is connected. */
export function othersInRoom(members: readonly { id: number; connected: boolean }[], me: number | null): boolean {
  return members.some((m) => m.connected && m.id !== me);
}

/** A game of 3DHeat's list by its key; another one is the name of a folder of the host's, said once what is in it is shared. */
const gameOut = (g: string, shared: boolean): string => (shared || gameName(g) ? g : '');

/**
 * What the host's room is now: the level on screen and the unit model packs the data is drawn with (the levels
 * folder's selection, `state/catalogSelection.ts`), the game's unit catalogue, the loaded data, and what is shared.
 */
export function hostRoom(): RoomState {
  const index = useShareIndex.getState().index;
  const items = index?.items ?? [];
  const level = useStore.getState().level;
  const sel = currentCatalogSelection();
  const needs: Need[] = [];
  sources.clear();
  plans.clear();
  const dataset = useStore.getState().dataset;
  // Every row's needs once someone else is in the room; alone, the first rows' (`modelNeedsOf`).
  const ss = useSessionStore.getState();
  const modelNeeds = modelNeedsOf(dataset, othersInRoom(ss.members, ss.me));
  let game = '';
  if (level?.name) {
    // The levels folder's level on screen by its id; else one of the same name (picked by hand, from the library).
    const byId = sel.level ? items.find((i) => i.path === sel.level!.id) : undefined;
    const it = byId ?? items.find((i) => (i.kind === 'level' || i.kind === 'course') && sameLevel(level.name, { name: i.name, path: i.path }));
    // A level by name: also one the host has no catalogue item of (members may have it in their own folder).
    const name = it?.name ?? level.name.replace(/\.(glb|gltf)$/i, '');
    const id = needId('level', name);
    levelNames.set(id, name);
    const named = !!it && !!index?.shared.some((s) => s.path === it.path);
    Object.assign(hostMap, { of: level, name, shared: named });
    needs.push({ id, kind: 'level', name: named ? name : UNNAMED, game: gameOut(it?.game ?? '', named), size: it ? itemBytes(it) : 0 });
    if (it) {
      sources.set(id, it);
      game = it.game;
    }
  }
  // The unit catalogues of the map's game and the data's; the model packs the data is drawn with (none when the host
  // chose the built-in figures), else the map's game's own.
  const games = [...new Set([game, sel.dataGame ?? ''].filter(Boolean))];
  // (This page's own server may serve no packs, as `3dheat serve` does not: the folder's pack of each game then.)
  const packIds = sel.modelPackIds.length ? sel.modelPackIds : sel.modelChoice === FIGURES_ONLY ? [] : games.map((g) => `model-packs/${g}/model-pack.json`);
  // The packs whose models the data is drawn with, another game's too (a vehicle borrowed from its pack).
  for (const g of modelNeeds.byGame.keys()) {
    const p = `model-packs/${g}/model-pack.json`;
    if (!packIds.includes(p)) packIds.push(p);
  }
  for (const g of games) {
    const it = items.find((i) => i.kind === 'catalog' && i.game === g);
    if (!it) continue;
    const id = needId('catalog', g);
    const named = !!index?.shared.some((s) => s.path === it.path);
    needs.push({ id, kind: 'catalog', name: named ? it.name : '', game: gameOut(g, named), size: itemBytes(it) });
    sources.set(id, it);
  }
  /** A need for `want` of a pack of bodies, with what is shared of it already; all of it where it has no list or is shared whole. */
  const bodies = (kind: 'model-pack' | 'cars' | 'figure-pack', id: string, it: CatalogEntry, listing: PackListing | 'failed', wanted: Iterable<string>, inGame = it.game) => {
    // Cars are called by their game, not by their file.
    const shared = index?.shared.find((s) => s.path === it.path);
    const name = (kind === 'cars' ? gameName(it.game) : '') || (shared ? it.name : '');
    inGame = gameOut(inGame, !!shared);
    if (listing === 'failed' || (shared && !shared.unitIds)) {
      needs.push({ id, kind, name, game: inGame, size: itemBytes(it) });
      sources.set(id, it);
      return;
    }
    const want = knownUnits(listing, wanted);
    const sharedIds = shared?.unitIds ?? [];
    const all = knownUnits(listing, [...want, ...sharedIds]);
    if (!all.length) return;
    const have = new Set(sharedIds);
    plans.set(id, { need: id, pack: it, listing, needed: want, shared: shared ? sharedIds : [], missing: want.filter((u) => !have.has(u)) });
    const size = unitsBytes(listing, all);
    needs.push({ id, kind, name, game: inGame, size, units: all.length });
    sources.set(id, { ...it, units: all, total: size });
  };
  let names: Set<string> | null = null;
  for (const path of packIds) {
    const it = items.find((i) => i.kind === 'model-pack' && i.path === path);
    if (!it || needs.some((n) => n.kind === 'model-pack' && n.game === it.game)) continue;
    const id = needId('model-pack', it.game);
    const listing = packListingOf(it.path, publishRoom);
    if (listing === 'loading') continue;
    // The units the data is drawn with; on a page without packs, the units its names name.
    let want: Iterable<string> = [];
    if (listing !== 'failed') {
      want = knownUnits(listing, modelNeeds.byGame.get(listing.game || it.game) ?? modelNeeds.byGame.get(it.game) ?? []);
      if (!(want as string[]).length) want = neededByNames(listing, (names ??= dataUnitNames(dataset)));
    }
    bodies('model-pack', id, it, listing, want);
  }
  // The cars the loaded laps are drawn as, of each car file they come from.
  const race = useRaceStore.getState();
  const carNeeds = carNeedsOf(race.laps, race.carPacks);
  for (const g of new Set([...carNeeds.byGame.keys(), ...carsShared(items, index)])) {
    const want = carNeeds.byGame.get(g) ?? new Set<string>();
    const it = packItem(items.filter((i) => i.kind === 'cars'), want, (i, l) => l.game === g.toLowerCase() || (l.game === '' && i.game === g), (i) => i.game === g);
    if (it) bodies('cars', needId('cars', g), it.item, it.listing, want, g);
  }
  // The figure pack's figures the data is drawn with.
  const figureItems = items.filter((i) => i.kind === 'figure-pack');
  const figureShared = index?.shared.some((s) => s.kind === 'figure-pack') ?? false;
  if (modelNeeds.figures.size || figureShared) {
    const it = packItem(figureItems, modelNeeds.figures, () => true, (i) => /(^|\/)figures\.json$/i.test(i.path));
    if (it) bodies('figure-pack', needId('figure-pack', 'figures'), it.item, it.listing, modelNeeds.figures);
  }
  // The matches loaded (each one's container or tables and the documents beside them); their name once they are shared.
  const { picked, links } = loadedData();
  const shared = { data: dataShared(), laps: lapsShared() };
  if (picked.length) {
    const size = picked.reduce((n, p) => n + p.file.size, 0);
    needs.push({ id: dataId(), kind: 'data', name: shared.data ? dataName(picked) : '', game: '', size, ...(picked.length > 1 ? { files: picked.length } : {}) });
  }
  // The loaded laps, all as one need whichever they are: a member that took them takes the next ones too.
  if (race.laps.length) {
    const g = race.laps[0].game;
    needs.push({ id: LAPS_NEED, kind: 'laps', name: shared.laps ? lapsName() : '', game: gameOut(g, shared.laps), size: lapsBytes(race.laps), units: race.laps.length, tag: lapsTag(race.laps) });
  }
  // What is shared already, by the need it answers.
  const offers: Offer[] = [];
  for (const s of index?.shared ?? []) {
    const need = needs.find((n) => sources.get(n.id)?.path === s.path);
    if (!need) continue;
    offers.push({
      id: s.id,
      need: need.id,
      kind: s.kind,
      name: s.name,
      game: s.game,
      size: s.size,
      files: s.files,
      manifest: s.manifest,
      confidential: !!s.confidential,
      ...(s.units ? { units: s.units, ...(s.of ? { of: s.of } : {}) } : {}),
    });
  }
  // Shared (again): no longer said no to.
  for (const o of offers) {
    withheld.delete(o.need);
    stopped.delete(o.need);
  }
  const notSharing = needs.filter((n) => withheld.has(n.id) && canSay(n)).map((n) => n.id);
  const ds = useSessionStore.getState().info?.dataset;
  const dataNeed = needs.find((n) => n.kind === 'data');
  const pub = publishedData();
  if (ds?.published && dataNeed && /^[0-9a-f]{64}$/.test(ds.hash)) {
    // This pick, as the host published it (its list's hash); or the one file a server was started with.
    // A pick published before (other data loaded since, not published yet) offers nothing: its list would
    // answer the new data's need, and a member holding that list would wait for data that never comes.
    if (pub && pub.manifest === ds.hash && pub.key === dataKey(picked, links))
      offers.push({ id: 'data', need: dataNeed.id, kind: 'data', name: dataNeed.name, game: '', size: pub.size, files: pub.files, manifest: ds.hash });
    else if (!dataNeed.files && ds.name === dataName(picked) && ds.hash !== pub?.manifest)
      offers.push({ id: 'data', need: dataNeed.id, kind: 'data', name: ds.name, game: '', size: ds.size, files: 1, manifest: ds.hash });
  }
  // The laps on screen, as shared; others (one more loaded since) are the host's to share first.
  const lapNeed = needs.find((n) => n.kind === 'laps');
  const laps = publishedLaps();
  if (lapNeed && laps && laps.tag === lapNeed.tag)
    offers.push({ id: 'laps', need: lapNeed.id, kind: 'laps', name: lapNeed.name, game: lapNeed.game, size: laps.size, files: laps.files, manifest: laps.manifest, units: lapNeed.units });
  const models = { models: sel.modelChoice, modelsGame: gameOut(sel.dataGame ?? '', dataMayGo()) || OTHER_DATA };
  const standIns = [...new Set([...(dataForAll() ? modelNeeds.standIns : []), ...(shared.laps ? carNeeds.standIns : [])])].slice(0, STAND_INS_MAX).map((x) => x.slice(0, 80));
  const turned = shownGame();
  const levelNeed = needs.find((n) => n.kind === 'level')?.id ?? '';
  const goes: NonNullable<RoomState['open']> = { ...(dataOpen() ? { data: dataId() } : {}), ...(race.laps.length && lapsMayGo() ? { laps: lapsTag(race.laps) } : {}), ...(levelNeed && levelMayGo() ? { level: levelNeed } : {}) };
  return { level: levelNeed, needs, offers, ...(goes.data || goes.laps || goes.level ? { open: goes } : {}), ...(turned ? { turned } : {}), ...(notSharing.length ? { notSharing } : {}), ...(withdrawn ? { withdrawn } : {}), ...models, ...(standIns.length ? { standIns } : {}), version: appVersion() };
}

/** The host's version when it is not this viewer's; '' while they are the same, or the host (an older one) does not say. */
export function versionGap(role: SessionRole | null, doc: RoomState, mine = appVersion()): string {
  return role && role !== 'host' && doc.version && doc.version !== mine ? doc.version : '';
}

/** The mirrored game this viewer shows or has laps of: the data's, the laps' or the level's; with none, the board's. */
export function shownGame(): MirroredGame | null {
  const { dataset, level } = useStore.getState();
  const { laps } = useRaceStore.getState();
  if (dataset || level || laps.length) return mirroredGame(dataset?.axes?.game) ?? mirroredGame(laps[0]?.game) ?? sceneGame();
  const { plan } = usePlanStore.getState();
  return hasContent(plan) ? planGame(plan) : null;
}

/** Whether the session is held back from this viewer now (`frameHold.ts`): called as the members, the room or the scene change. */
export function checkHold(): void {
  const st = useSessionStore.getState();
  if (st.state !== 'joined') return;
  const next = holdOf(st.role, st.members, useRoom.getState().doc, shownGame());
  const cur = useFrameHold.getState();
  if (cur.held !== next.held || cur.game !== next.game) useFrameHold.setState(next);
}

/** Packs the host shared and installed for itself (by manifest), so it is not done twice. */
const hostAdopted = new Set<string>();

/**
 * The host draws what it shares: a pack its own page does not have - a model or figure pack its server does not hand
 * out (the app's window, a browser on `3dheat serve`), a game's cars it loaded no file of - is installed here from the shared copy, as each member installs it, so host and members draw
 * the same models. A page whose server has the pack (the dev and preview servers) keeps its own.
 */
export async function adoptHostPacks(): Promise<void> {
  for (const o of useRoom.getState().doc.offers) {
    const need = useRoom.getState().doc.needs.find((n) => n.id === o.need);
    if (!need || !isBodies(o.kind) || hostAdopted.has(o.manifest)) continue;
    hostAdopted.add(o.manifest);
    if (await ownPack(need)) continue;
    try {
      // Its own files: kept as long as the page, whatever it stops sharing.
      await loadShared(offerItem(o), undefined, true);
    } catch {
      hostAdopted.delete(o.manifest);
    }
  }
}

/** Puts the host's room into the document when it changed (the sync sends the difference). */
export function publishRoom(): void {
  const next = hostRoom();
  const cur = useRoom.getState().doc;
  if (JSON.stringify(cur) === JSON.stringify(next)) return;
  useRoom.setState({ doc: next });
}

/** Who lacks what the host has not shared yet: need id -> member names. */
export function unsharedLacks(): Map<string, string[]> {
  const { doc } = useRoom.getState();
  const members = useSessionStore.getState().members;
  const by = useLacks.getState().by;
  const out = new Map<string, string[]>();
  for (const n of doc.needs) {
    if (offerCovers(doc.offers.find((o) => o.need === n.id), n)) continue;
    // Only what the host can share (a catalogue item, or its loaded data and laps).
    if (n.kind !== 'data' && n.kind !== 'laps' && !sources.has(n.id)) continue;
    if (stopped.has(n.id)) continue;
    const names = members.filter((m) => m.connected && (by[m.id] ?? []).includes(n.id)).map((m) => m.name);
    if (names.length) out.set(n.id, names);
  }
  return out;
}

/** The host's question: these needs, these members; one at a time. */
export interface HostAsk {
  needs: Need[];
  members: string[];
  /** Who lacks each need, by its id. */
  who: Record<string, string[]>;
  /** What the question is about: the same one is not put anew. */
  key: string;
}

/** A need as it was said no to: by which of its lacking members. */
const noTo = (n: Need, who: string) => `${n.id}${n.tag ? `:${n.tag}` : ''}|${who}`;

/** `declined`: what the host said no to, need by need and member by member (`noTo`), so it holds until someone new lacks it. */
export const useHostAsk = create<{ ask: HostAsk | null; declined: Set<string> }>(() => ({ ask: null, declined: new Set() }));

/** Asks the host when members lack something not shared yet (a member joined, or the map changed). */
export function updateHostAsk(): void {
  const lacks = unsharedLacks();
  const { doc } = useRoom.getState();
  const s = useHostAsk.getState();
  const needs = doc.needs.filter((n) => lacks.get(n.id)?.some((m) => !s.declined.has(noTo(n, m))));
  const members = [...new Set(needs.flatMap((n) => lacks.get(n.id)!))].sort();
  if (!needs.length) {
    if (s.ask) useHostAsk.setState({ ask: null });
    return;
  }
  const key = `${needs.map((n) => (n.tag ? `${n.id}:${n.tag}` : n.id)).join(',')}|${members.join(',')}`;
  if (s.ask?.key === key) return;
  // Asked anew (other data, someone new): not said no to any more.
  if (needs.reduce((had, n) => withheld.delete(n.id) || had, false)) publishRoom();
  useHostAsk.setState({ ask: { needs, members, key, who: Object.fromEntries(lacks) } });
}

/** The host said "Don't share" (to all of it, or to what it left out: `left`): members are told, and it is not asked about again until someone new lacks it. */
export function declineHostAsk(left?: ReadonlySet<string>): void {
  const s = useHostAsk.getState();
  if (!s.ask) return;
  const { needs, who } = s.ask;
  const no = needs.filter((n) => !left || left.has(n.id));
  useHostAsk.setState({ ask: null, declined: new Set([...s.declined, ...no.flatMap((n) => (who[n.id] ?? []).map((m) => noTo(n, m)))]) });
  for (const n of no) if (canSay(n)) withheld.add(n.id);
  if (no.some((n) => n.kind === 'data' && n.id === dataId())) saidNo();
  publishRoom();
}

/** What the host has on screen from its catalogue folder and has not shared (all of): the map, its unit list, the models and cars. */
export function unsharedOnScreen(room: RoomState = useRoom.getState().doc): CatalogEntry[] {
  return room.needs.filter((n) => !offerCovers(room.offers.find((o) => o.need === n.id), n)).flatMap((n) => sources.get(n.id) ?? []);
}

// ------------------------------------------------------------ a member

export type NeedStatus = 'have' | 'checking' | 'loading' | 'offered' | 'missing';

interface MemberRoom {
  status: Record<string, NeedStatus>;
  /** Offers the member is asked to download (what is shared and not here). */
  ask: Offer[];
  /** Offers the member said No to (asked again only for new ones). */
  declined: Set<string>;
  /** A download running: files, and for the host's data its bytes too (and whether the connection dropped). */
  progress: ({ done: number; all: number; name: string } & Partial<DataProgress>) | null;
  error: string | null;
  /** The host stopped sharing maps or models this member had: said over the view until it is put away (or shared again). */
  stopped: boolean;
}

export const useMemberRoom = create<MemberRoom>(() => ({ status: {}, ask: [], declined: new Set(), progress: null, error: null, stopped: false }));

/** The host's map last followed and its game, so a map is loaded once per change of the host's. */
let followed = '';
/** Needs tried from this machine's own folder already. */
const triedLocal = new Set<string>();
/** Shared items installed here (packs, data, levels loaded) in this session. */
const installed = new Set<string>();
/** Needs this member took a shared item for: a newer share of the same (a pack with more of its bodies) loads by itself. */
const acceptedNeeds = new Set<string>();
/** Offers the member said Yes to and that are still to come (by manifest): on their way, never asked about again. */
const accepting = new Set<string>();
/** The host's laps taken last (their list's hash): laps the member loads over them stay, the host's next ones come. */
let lapsTaken = '';

export function resetMemberRoom(): void {
  withheld.clear();
  stopped.clear();
  hostAdopted.clear();
  followed = '';
  triedLocal.clear();
  installed.clear();
  acceptedNeeds.clear();
  accepting.clear();
  lapsTaken = '';
  withdrawn = 0;
  useMemberRoom.setState({ status: {}, ask: [], declined: new Set(), progress: null, error: null, stopped: false });
  // The host's maps and models were for the session only.
  void dropTaken();
  setMyLacks([]);
  setHostModelChoice(null);
}

function setStatus(id: string, s: NeedStatus): void {
  const st = useMemberRoom.getState().status;
  if (st[id] === s) return;
  useMemberRoom.setState({ status: { ...st, [id]: s } });
}

/** By its id, or its name where the room has it (an older host makes the same id; a level of another name in its list may fit by name). */
const isLevel = (n: Need, entry: { name: string; path?: string }) => isLevelOf(n.id, entry) || sameLevel(n.name, entry);

function haveLevel(n: Need): boolean {
  const lv = useStore.getState().level;
  if (!lv || !isLevel(n, { name: lv.name.replace(/\.(glb|gltf)$/i, '') })) return false;
  // Two games may have a map of one name.
  const mine = isHostLevel(lv) ? null : currentCatalogSelection().level;
  return !mine || !n.game || sameGame(mine.game, n.game);
}

/** The host's data is here: the same files loaded (shared before, or this member's own copy of them). */
function haveData(n: Need): boolean {
  const { picked, source, files, links } = loadedData();
  // (An older host shares its pick whole: what came from it is that.)
  if (picked.length && [picked, source].some((p) => dataNeedId(p, links) === n.id)) return true;
  // One file of the host's (a server started with it) loaded here among others.
  return !n.files && files.some((f) => f.name === n.name && f.size === n.size);
}

async function havePack(n: Need): Promise<boolean> {
  const { sharedGames } = await import('./sharedPacks');
  if (sharedGames(n.kind as PackKind).has(n.game)) return true;
  return ownPack(n);
}

/** The member's own machine has it: its server's packs and catalogues (the dev server; none on a session server), its own car file of the game. */
async function ownPack(n: Need): Promise<boolean> {
  if (n.kind === 'cars') {
    // The car files kept in this browser from earlier visits, read now (the race replay's panel reads them only when open).
    const { restoreCarFiles } = await import('../ui/race/actions');
    await restoreCarFiles();
    return useRaceStore.getState().carPacks.some((p) => !p.shared && p.game === n.game);
  }
  if (n.kind === 'figure-pack') {
    const { fetchFigurePackIndex } = await import('../figures/figurepack');
    return !!(await fetchFigurePackIndex());
  }
  // The member's own machine: its server's packs and catalogues (the dev server; none on a session server).
  if (n.kind === 'catalog') {
    const { fetchUnitCatalogs } = await import('../figures/unitcatalog');
    return !!(await fetchUnitCatalogs())?.games.some((g) => g.game === n.game);
  }
  const { fetchModelPackIndex } = await import('../figures/modelpack');
  return !!(await fetchModelPackIndex())?.packs.some((p) => p.game === n.game);
}

/** The member's own levels folder (the local server's index), by the need: loaded when it is there. */
async function localLevel(n: Need): Promise<boolean> {
  try {
    const { catalogLevel } = await import('../ui/panels/CatalogSection');
    const item = await catalogLevel((i) => isLevel(n, i) && (!n.game || sameGame(i.game, n.game)));
    if (!item) return false;
    const { loadCatalogLevel } = await import('../ui/panels/autoLevel');
    await loadCatalogLevel(item, true);
    return haveLevel(n);
  } catch {
    return false;
  }
}

/**
 * What this member took and the host shares no more is let go of: the map, the models and cars on screen are the
 * member's own again, or simple figures. `soon`: something newer of the same pack is about to come in its place, so
 * the old one waits for it (nothing blinks). A server that does not answer says nothing: all stays until it does.
 */
async function dropStopped(soon: boolean): Promise<boolean> {
  const here = takenItems();
  const { doc } = useRoom.getState();
  const offered = new Set(doc.offers.map((o) => o.manifest));
  if (here.every((i) => offered.has(i.manifest))) return false;
  // Not on offer for what the host has on screen now: another map's, still shared, or stopped.
  const now = await sharedNow();
  if (!now) return false;
  const keep = new Set([...now.map((i) => i.manifest), ...offered]);
  const newer = (i: { kind: string; game: string }) => doc.offers.some((o) => o.kind === i.kind && o.game === i.game && acceptedNeeds.has(o.need) && !here.some((h) => h.manifest === o.manifest));
  if (soon) for (const i of here) if (isBodies(i.kind) && newer(i)) keep.add(i.manifest);
  const gone = here.filter((i) => !keep.has(i.manifest));
  if (!gone.length) return false;
  for (const i of gone) installed.delete(i.manifest);
  // The member's own copy of the map is looked for again.
  triedLocal.clear();
  if ((await dropTaken(keep)).length) useMemberRoom.setState({ stopped: true });
  return true;
}

let checking = false;
let again = false;

/**
 * A member's pass over the host's room: what is here, what is loaded from
 * this machine, what is here already (loaded at once),
 * and what to ask the member to download; the rest is what it lacks, which
 * goes back to the host.
 */
export async function checkMemberRoom(): Promise<void> {
  if (checking) {
    again = true;
    return;
  }
  checking = true;
  try {
    do {
      again = false;
      await dropStopped(true);
      await checkOnce();
      if (await dropStopped(false)) again = true;
    } while (again);
  } finally {
    checking = false;
  }
}

async function checkOnce(): Promise<void> {
  const { doc } = useRoom.getState();
  // The host's unit models for its data, followed here (a host of an older version says none: the member's own).
  setHostModelChoice(doc.modelsGame ? { game: doc.modelsGame, choice: doc.models ?? '' } : null);
  const lacks: string[] = [];
  const ask: Offer[] = [];
  const declined = useMemberRoom.getState().declined;
  // The host changed its map: it is followed (from this machine's folder again, if the host went back to one).
  const level = `${doc.level}|${doc.needs.find((n) => n.id === doc.level)?.game ?? ''}`;
  if (level !== followed) triedLocal.delete(doc.level);
  for (const n of doc.needs) {
    const offer = doc.offers.find((o) => o.need === n.id);
    // Said Yes to and still on its way (the map just loaded runs this check while the rest downloads).
    if (offer && accepting.has(offer.manifest)) {
      setStatus(n.id, 'loading');
      lacks.push(n.id);
      continue;
    }
    let have = false;
    let own = false;
    if (n.kind === 'level') have = haveLevel(n);
    else if (n.kind === 'data') have = haveData(n);
    else if (n.kind === 'laps') {
      const mine = useRaceStore.getState().laps;
      have = lapsTag(mine) === n.tag || (!!offer && lapsTaken === offer.manifest);
      // The host's next laps, once taken: by itself. From this browser's cache too, over no laps of the member's own.
      if (!have && offer && (acceptedNeeds.has(n.id) || (!mine.length && (await inCache(offerItem(offer)))))) have = await loadOffer(offer).catch(() => false);
    }
    else if (isBodies(n.kind) && offer) {
      // A pack shared in part: this share of it, or the member's own copy of the pack.
      own = await ownPack(n);
      have = own || installed.has(offer.manifest);
      // A newer share of a pack this member took before (more of its bodies: new data): loaded by itself, only new files fetched.
      if (!have && acceptedNeeds.has(n.id)) have = await loadOffer(offer).catch(() => false);
    } else have = installed.has(offer?.manifest ?? '') || (await havePack(n));
    if (!have && n.kind === 'level' && !triedLocal.has(n.id)) {
      triedLocal.add(n.id);
      setStatus(n.id, 'checking');
      have = await localLevel(n);
    }
    // A map loaded before and replaced since (the host went to another one and back) is loaded again from what is held.
    if (!have && offer && (n.kind === 'level' || !installed.has(offer.manifest)) && offer.kind !== 'data' && offer.kind !== 'laps' && (await isHeld(offerItem(offer)))) {
      // Fetched in this session before: loaded at once, nothing to ask.
      have = await loadOffer(offer);
    }
    if (have) {
      setStatus(n.id, 'have');
      // Some of the models still missing (the host shared part of them): the host is told, as for anything lacked.
      if (isBodies(n.kind) && !own && !offerCovers(offer, n)) lacks.push(n.id);
      continue;
    }
    // The host's data downloaded and handed to the data panel: loading now, not asked for again.
    if (n.kind === 'data' && offer && installed.has(offer.manifest)) {
      setStatus(n.id, 'loading');
      continue;
    }
    lacks.push(n.id);
    if (offer) {
      setStatus(n.id, 'offered');
      if (!declined.has(offer.manifest)) ask.push(offer);
    } else setStatus(n.id, 'missing');
  }
  if (doc.level) followed = level;
  setMyLacks(lacks);
  const cur = useMemberRoom.getState().ask;
  if (cur.map((o) => o.manifest).join() !== ask.map((o) => o.manifest).join()) useMemberRoom.setState({ ask });
}

const offerItem = (o: Offer): SharedItem => ({ id: o.id, kind: o.kind as ShareKind, game: o.game, name: o.name, size: o.size, files: o.files, manifest: o.manifest, confidential: o.confidential });

async function loadOffer(o: Offer): Promise<boolean> {
  try {
    if (o.kind === 'data') {
      await loadHostData({ name: o.name, hash: o.manifest }, (p) => useMemberRoom.setState({ progress: { ...p, name: o.name } }));
    } else if (o.kind === 'laps') {
      await loadPublishedLaps(o.manifest, (p) => useMemberRoom.setState({ progress: { ...p, name: o.name } }));
      lapsTaken = o.manifest;
    } else {
      await loadShared(offerItem(o), (done, all) => useMemberRoom.setState({ progress: { done, all, name: o.name } }));
      useMemberRoom.setState({ stopped: false });
    }
    installed.add(o.manifest);
    acceptedNeeds.add(o.need);
    return true;
  } finally {
    useMemberRoom.setState({ progress: null });
  }
}

/** The member said Yes: everything asked is fetched, checked and loaded, one after the other. */
export async function acceptMemberAsk(): Promise<void> {
  const list = useMemberRoom.getState().ask;
  for (const o of list) accepting.add(o.manifest);
  useMemberRoom.setState({ ask: [], error: null });
  for (const o of list) {
    try {
      await loadOffer(o);
    } catch {
      useMemberRoom.setState({ error: o.name });
    } finally {
      // Not come: the check below asks again.
      accepting.delete(o.manifest);
    }
  }
  void checkMemberRoom();
}

export function declineMemberAsk(): void {
  const s = useMemberRoom.getState();
  useMemberRoom.setState({ ask: [], declined: new Set([...s.declined, ...s.ask.map((o) => o.manifest)]) });
}

/** For the panel: refreshes the host's catalogue (and so the room). */
export async function refreshHostRoom(): Promise<void> {
  await refreshShareIndex();
  publishRoom();
}
