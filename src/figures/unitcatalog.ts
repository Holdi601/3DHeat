/**
 * The games' own unit catalogues, kept on this machine only: every vehicle,
 * weapon and item a game's install lists, with its display name, class, side
 * and the real vehicle it stands for. Each game's ext tool writes them
 * (`catalog` verb) to `<levels>/<game>/catalog.json` as `{ format:
 * '3dheat-catalog', version: 1, game, items: [{ id, kind, name, class,
 * nation, key, model? }] }`; `key` is the real vehicle's name ("T-72B3").
 *
 * The dev and preview servers hand them out at `UNIT_CATALOG_ROUTE`
 * (vite.config.ts) as `{ version: 1, games: [{ game, items, influences?, devices? }] }`, the items cut
 * to what the viewer uses. They name units (`units.ts`: a DCS `F-16C_50` reads
 * as its display name, with its class and side for the unit list's search and
 * order) and draw a unit no pack of its own game covers with another game's
 * model of the same real vehicle (`lendCatalogModels`). Without catalogues
 * nothing changes.
 */

import { gameName } from '../data/gameIds';
import type { AbilityArea } from '../match/abilityArea';
import type { ModelPackIndex } from './modelpack';
import { VehicleNames, vehicleSide } from './vehiclenames';

/** Where the servers serve the catalogues (204 when there are none). */
export const UNIT_CATALOG_ROUTE = '/__heat3d/unit-catalogs';

export interface CatalogUnit {
  id: string;
  name: string;
  kind?: string;
  class?: string;
  nation?: string;
  /** The real vehicle's name, the same in every game ("T-72B3"). */
  key?: string;
  /** More names of the same vehicle (a short form, another army's designation). */
  names?: string[];
  domain?: string;
  /** The game's own name of the unit and the folder it is filed in, where they differ from its id (IL-2: `bf109e4` in `planes`), for writing missions. */
  unit?: string;
  folder?: string;
  /** The game's type word, its rank and its battle rating by difficulty (`ab`, `rb`, `sb`), where given (War Thunder). */
  type?: string;
  rank?: number;
  br?: Record<string, number>;
  /** The game's own numbers; a list is one a level (an ability's radius, duration, channel time ...). */
  numbers?: Record<string, number | number[]>;
  /** The ground an ability covers (`match/abilityArea.ts`). */
  area?: AbilityArea;
  /** An ability cast at nothing: what it does, it does round its hero. */
  noTarget?: boolean;
  /** An ability's hero, as the game names it. */
  owner?: string;
}

/** One thing an effect of the game's changes (`influence/types.ts`); a list is one size a level. */
export interface CatalogChange {
  what: string;
  effect: -1 | 0 | 1;
  /** About what is fired at the unit, not what it fires. */
  on?: 'incoming';
  factor?: number | number[];
  add?: number | number[];
  unit?: string;
}

/** What one of a game's effects on a unit (Dota's and Deadlock's modifiers) changes. */
export interface CatalogInfluence {
  name: string;
  /** The ability or item it is from. */
  of?: string;
  changes: CatalogChange[];
  /** Its ability has no other effect: the ability's name alone says which it is. */
  only?: boolean;
}

/** How far a thing that goes off reaches and what it does there, from the game's files: metres, seconds. */
export interface DeviceEffect {
  /** What it is: `he`, `flash`, `stinger`, `gas`, `smoke`, `fire`, `breach`, `shell` ... (`data/effectDevices.ts`). */
  kind: string;
  what: string[];
  /** As far as it does anything, and as far as it does all of it. */
  radius?: number;
  inner?: number;
  /** It goes off so many times, so far apart; how long it lasts. */
  times?: number;
  every?: number;
  seconds?: number;
  /** The share of it that is left behind a wall. */
  walls?: number;
}

export interface CatalogDevice {
  id: string;
  name: string;
  effect: DeviceEffect;
}

export interface UnitCatalogIndex {
  version: 1;
  games: { game: string; items: CatalogUnit[]; influences?: Record<string, CatalogInfluence>; devices?: CatalogDevice[] }[];
}

/** Lower-case id -> item, the first game's where two games share an id; and per game. */
const byId = new Map<string, CatalogUnit & { game: string }>();
const byGame = new Map<string, Map<string, CatalogUnit>>();

const influences = new Map<string, CatalogInfluence>();
/** Per game, by id and by name in lower case. */
const devices = new Map<string, Map<string, CatalogDevice>>();

let installs = 0;
/** Counts up as catalogues are installed. */
export const catalogInstalls = (): number => installs;

/** Installs the catalogues for `catalogItem`; returns how many items. Replaces what was installed. */
export function installUnitCatalogs(index: UnitCatalogIndex | null): number {
  installs++;
  byId.clear();
  byGame.clear();
  influences.clear();
  devices.clear();
  if (!index || index.version !== 1 || !Array.isArray(index.games)) return 0;
  let n = 0;
  for (const g of index.games) {
    if (!g || typeof g.game !== 'string' || !Array.isArray(g.items)) continue;
    const own = new Map<string, CatalogUnit>();
    for (const it of g.items) {
      if (!it || typeof it.id !== 'string' || typeof it.name !== 'string') continue;
      const id = it.id.toLowerCase();
      own.set(id, it);
      if (!byId.has(id)) byId.set(id, { ...it, game: g.game });
      n++;
    }
    byGame.set(g.game.toLowerCase(), own);
    const goesOff = new Map<string, CatalogDevice>();
    for (const x of [...(g.devices ?? []), ...g.items.flatMap(byItsArea)]) for (const k of [x.id, x.name]) if (!goesOff.has(k.toLowerCase())) goesOff.set(k.toLowerCase(), x);
    if (goesOff.size) devices.set(sameGame(g.game), goesOff);
    for (const [id, i] of Object.entries(g.influences ?? {})) {
      if (!influences.has(id)) influences.set(id, i);
      if (i.only && i.of && !influences.has(i.of)) influences.set(i.of, i);
    }
  }
  return n;
}

/** A unit's catalogue entry by the id the data names it with (any game, or the one given), or undefined. */
export function catalogItem(id: string, game?: string): (CatalogUnit & { game?: string }) | undefined {
  if (!id || (!byId.size && !byGame.size)) return undefined;
  const k = id.toLowerCase();
  return game ? byGame.get(game.toLowerCase())?.get(k) : byId.get(k);
}

/** What an effect changes, by the game's id of it (or its ability's, where that has one effect only). */
export function catalogInfluence(id: string): CatalogInfluence | undefined {
  return influences.get(id);
}

/** A gadget whose catalogue entry says the circle it covers (Rainbow Six): the same said as a device's reach. */
function byItsArea(it: CatalogUnit): CatalogDevice[] {
  const a = it?.area;
  if (!a || a.shape !== 'circle' || a.at !== 'point' || typeof a.radius !== 'number' || typeof it.name !== 'string') return [];
  return [{ id: it.id, name: it.name, effect: { kind: a.what || 'damage', what: [], radius: a.radius, ...(typeof a.inner === 'number' && a.inner > 0 ? { inner: a.inner } : {}) } }];
}

/** One key for a game's ids (Rainbow Six's recordings say `r6`, its catalogue `r6siege`). */
const sameGame = (id: string) => (gameName(id) ?? id).toLowerCase();

/** What goes off, by a game's id or name of it; undefined: its files name no such device. */
export function catalogDevice(game: string, name: string): CatalogDevice | undefined {
  return devices.get(sameGame(game))?.get(name.trim().toLowerCase());
}

/** Every unit of a game's catalogue, in its order (empty without one). */
export function catalogItems(game: string): CatalogUnit[] {
  return [...(byGame.get(game.toLowerCase())?.values() ?? [])];
}

/** The catalogue's display name of a unit id, or '' when no catalogue lists it. */
export function catalogName(id: string): string {
  return catalogItem(id)?.name ?? '';
}

/**
 * Other games' models for the catalogued units no model of their own covers:
 * a unit id whose real vehicle (`key`, its display name, its further `names`)
 * names a pack unit (`vehiclenames.ts`: the same vehicle, else the nearest of
 * its family, else the same nickname, aircraft only for aircraft and so on)
 * is drawn as that unit's model. `aliases` maps lower-case unit ids to figures
 * (`figures/catalog.ts`); the pack's own units are already in it as
 * `<figure>@model:<game>:<unit>`. Returns how many ids it lent a model.
 */
export function lendCatalogModels(index: UnitCatalogIndex | null, packs: ModelPackIndex | null, aliases: Record<string, string>): number {
  const g = lendCatalogModelsJob(index, packs, aliases);
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
}

/** Items between two of `lendCatalogModelsJob`'s checkpoints. */
const ITEMS_A_STEP = 128;

/**
 * `lendCatalogModels` as a job that yields at checkpoints (`data/slices.ts`), taken a slice a frame at start (it
 * was 60-90 ms of one task). The aliases change at the end, all at once.
 */
export function* lendCatalogModelsJob(index: UnitCatalogIndex | null, packs: ModelPackIndex | null, aliases: Record<string, string>): Generator<void, number, void> {
  if (!index || !packs || !Array.isArray(packs.packs) || !Array.isArray(index.games)) return 0;
  const filed = new VehicleNames<string>();
  let step = 0;
  for (const pack of packs.packs) {
    for (const [unit, info] of Object.entries(pack?.units ?? {})) {
      if (++step % ITEMS_A_STEP === 0) yield;
      const fig = aliases[unit.toLowerCase()];
      if (!fig || !fig.includes('@model:') || !info) continue;
      filed.add([info.name, ...(info.names ?? [])], fig, vehicleSide(info.domain, `${info.kind ?? ''} ${info.type ?? ''}`));
    }
  }
  const lent = new Map<string, string>();
  let n = 0;
  for (const g of index.games) {
    for (const it of g?.items ?? []) {
      if (++step % ITEMS_A_STEP === 0) yield;
      if (!it || typeof it.id !== 'string' || (it.kind && it.kind !== 'vehicle')) continue;
      const id = it.id.toLowerCase();
      if ((lent.get(id) ?? aliases[id])?.includes('@model:')) continue;
      const hit = filed.find([it.key, it.name, ...(Array.isArray(it.names) ? it.names : [])], vehicleSide(it.domain, it.class));
      if (!hit) continue;
      lent.set(id, hit.value);
      n++;
    }
  }
  for (const [id, fig] of lent) aliases[id] = fig;
  return n;
}

/** The catalogues the server hands out, or null (none, no route). Never throws. */
export async function fetchUnitCatalogs(): Promise<UnitCatalogIndex | null> {
  try {
    const r = await fetch(UNIT_CATALOG_ROUTE, { cache: 'no-cache' });
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return null;
    const c = (await r.json()) as UnitCatalogIndex;
    return c && c.version === 1 && Array.isArray(c.games) ? c : null;
  } catch {
    return null;
  }
}
