/**
 * The level under the data, picked and loaded by itself: a first look at a
 * War Thunder or Counter-Strike match is the match on its map, not a heat
 * blob over a grid with the map somewhere in a list of forty.
 *
 * What the data is on comes from the files: a container names its game and
 * map (`pickIdentity.ts`), and the levels folder (`/__heat3d/catalog`, the
 * local server's index of what the extractors wrote) is searched for the one
 * level of that name. A Tacview recording names no map; where it flies says
 * which theatre it is (`theatreOfData`), and that theatre is streamed under
 * it as the level panel's "Stream theatre" would.
 *
 * A game with no map extractor yet (Gunner, HEAT, PC!) gets a ground traced
 * from where its ground units drove (`trackGround`), until a level of its map
 * is in the levels folder.
 *
 * Once per pick, after the data is loaded, while no level is or the level is
 * one that came by itself for the data before (a second recording on another
 * map goes onto its own map): a level the person chose is never replaced. A
 * small chip over the view says which level was picked, with a way to change it.
 */

import { levelMismatch, stem } from './levelMismatch';
import { sameData } from '../../state/lineage';
import { create } from 'zustand';
import { useEffect } from 'react';
import { fetchCatalogIndex, levelForMap, onlyLevelOf, type CatalogItem } from '../../data/catalogIndex';
import { frostbiteLevelsFor } from '../../data/frostbiteLevel';
import { listLevels } from '../../data/levelLibrary';
import { bestR6Level } from '../../data/r6Level';
import { LoadCancelled, modelLoader } from '../../data/modelLoader';
import { IMPORT_DEFAULT_LOD, LOD_TARGETS } from '../../data/simplify';
import { int, t, useLang } from '../../i18n';
import { loadMoveMapOf } from '../../tactics/movemap/store';
import { loadLayoutFiles } from '../../state/levelLayoutsStore';
import { useStore } from '../../state/store';
import type { Dataset, GeoPlacement } from '../../state/types';
import { recordingGame, theatreOfData, theatreOfDcsFolder, type Theatre } from '../../world/theatres';
import { dcsBuildings, dcsGroundFrom, mergeDcsModels, type DcsGroundData } from '../../world/dcsGround';
import type { WorldLabel } from '../../world/backdrop';
import { eastNorthOf, planeInverse } from '../../world/tiles';
import { worldToData } from '../../render/pose';
import { groundPersons } from '../../data/groundFit';
import { trackGround } from '../../data/trackGround';
import type { LoadedModel } from '../../data/modelLoader';
import type { ModelUrl } from '../../data/modelParse';
import { reveal } from '../shell/commands';
import { useShell } from '../shell/shellStore';
import { openHomes } from '../docks/homes';
import { useRaceStore } from '../../state/raceStore';
import { levelFolderOf } from '../../data/catalogIndex';
import { mapTitle } from '../../data/mapNames';
import { chooseFolder } from '../../plugins/GameFolder';
import { useGames } from '../../plugins/gamesStore';
import { getMap, leaveMap, pluginOfGame, POLL, stopMap, useMapGet } from '../../plugins/getMap';
import { CATALOG_ROUTE, terrainLevelOf, terrainObjectsOf } from './CatalogSection';
import { currentLevelId, notePickedLevel } from '../../state/catalogSelection';
import { modelLevelFrom, worldLevelFrom } from './LevelPanel';
import { followLevelSurfaces } from './levelSurfaces';
import { dcsLabels, streamedLevel, type DcsLevelMeta } from './WorldBackdrop';

interface AutoLevelState {
  /** What the last pick is on, as its files say; null before any. */
  wanted: { game: string | null; map: string | null } | null;
  status: 'idle' | 'loading' | 'loaded' | 'none';
  /** The level loaded by itself, by its `name` on the level; the chip shows while it is the level. */
  level: string | null;
  /** What the chip calls it: the map or theatre. */
  label: string | null;
  /** The level picked with the data's files, not found by itself: the chip says so. */
  picked?: boolean;
  /** A level of another map than the data's that the person keeps the data on (the mismatch note is gone for it). */
  kept?: string | null;
  /** The Level panel puts a saved level under this pick by itself (`savedLevelFor`): no map is missing. */
  elsewhere?: boolean;
  /** Why the last level could not be loaded, said over the view; null when it was, or none was tried. */
  error: string | null;
  /** The tables' own footers are still being read for the game or map the pick's files did not name; the pick waits. */
  reading?: boolean;
  /**
   * The level that came by itself for the data before this pick (its `name`), which this pick may replace with its
   * own map's; null when the level there was chosen, or none was. Only once the pick's data is in (`from` is the data
   * before), so a pick never loaded leaves the level as it was.
   */
  replaces?: { level: string; from: Dataset | null } | null;
}

export const useAutoLevel = create<AutoLevelState>(() => ({ wanted: null, status: 'idle', level: null, label: null, error: null }));

// Another pick: what the one before waited for is not waited for any more. (Not when the line goes out of sight: on
// the Race tab a map went on coming, and back on the match the line said that there was none.)
useAutoLevel.subscribe((s, before) => {
  if (s.wanted !== before.wanted) leaveMap();
});

/** How long the level waits for the tables' footers (a slow network share), before it is picked with what is known. */
const READ_WAIT_MS = 8000;

/**
 * A new pick: the game and map its files name (either may be null). `more`,
 * when the files named not both: what the tables themselves say once read
 * (`tableIdentity`: a plain CS2 table names its map only in its `map`
 * column); it fills in what is missing, and the level is picked after it.
 */
export function noteWantedLevel(game: string | null, map: string | null, more?: Promise<{ gameId: string | null; map: string | null }>): void {
  const wanted = { game, map };
  const replaces = replaceableLevel(useAutoLevel.getState(), useStore.getState().level?.name ?? null, useStore.getState().dataset);
  useAutoLevel.setState({ wanted, status: 'idle', level: null, label: null, picked: false, elsewhere: false, error: null, reading: !!more, replaces });
  if (!more) return;
  const late = new Promise<null>((done) => setTimeout(() => done(null), READ_WAIT_MS));
  void Promise.race([more, late])
    .catch(() => null)
    .then((found) => {
      // A newer pick meanwhile has its own.
      if (useAutoLevel.getState().wanted !== wanted) return;
      const filled = found ? { game: game ?? found.gameId, map: map ?? found.map } : wanted;
      useAutoLevel.setState({ wanted: filled.game === game && filled.map === map ? wanted : filled, reading: false });
    });
}

/** The level a new pick may replace: the one there, when it came by itself and was not picked with the files. */
export function replaceableLevel(s: Pick<AutoLevelState, 'status' | 'level' | 'picked'>, current: string | null, data: Dataset | null): AutoLevelState['replaces'] {
  return s.status === 'loaded' && !s.picked && !!s.level && s.level === current ? { level: current, from: data } : null;
}

/**
 * Whether the pick looks for a level now: its data is in, and no level is there or only the one it may replace
 * (`replaces`), once the data is the pick's own and not the one before.
 */
export function pickDue(dataset: Dataset | null, levelName: string | null, s: Pick<AutoLevelState, 'status' | 'wanted' | 'reading' | 'replaces'>): boolean {
  if (!dataset || s.status !== 'idle' || !s.wanted || s.reading) return false;
  if (!levelName) return true;
  return !!s.replaces && s.replaces.level === levelName && s.replaces.from !== dataset && !!s.wanted.map;
}

/**
 * Why a level could not be loaded, in words a first-time user follows: out of
 * memory said as such (a page holds a few gigabytes; big levels one after
 * another can fill it), anything else as the error says it.
 */
export function levelFailure(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if (/memory|allocation|RangeError|Array buffer|too large|Invalid typed array length|QuotaExceeded/i.test(`${(e as Error)?.name ?? ''} ${text}`)) return t('app.autoLevel.noMemory');
  return text || t('app.autoLevel.unknown');
}

/** What is said about a level that did not load; nothing when another took its place (a friend's session left while it loaded). */
export const failedText = (name: string, e: unknown): string | null => (e instanceof LoadCancelled ? null : t('app.autoLevel.failed', { name, reason: levelFailure(e) }));

/**
 * A level file picked together with the data (a `.glb` beside the matches):
 * loaded as the level, in place of one found by itself. While it loads the
 * automatic pick waits (it starts only from 'idle'); if it cannot be read, the
 * reason is said and the automatic pick runs as without it.
 */
export async function loadPickedLevel(file: File): Promise<void> {
  const label = file.name.replace(/\.[^.]+$/, '');
  useAutoLevel.setState({ status: 'loading', label, level: null, picked: true, error: null });
  try {
    // The level before goes first: its memory is wanted for this one.
    useStore.getState().setLevel(null);
    const m = await modelLoader.load(file, LOD_TARGETS[IMPORT_DEFAULT_LOD], () => undefined);
    const lv = modelLevelFrom(file.name, m);
    useStore.getState().setLevel(lv);
    useAutoLevel.setState({ status: 'loaded', level: lv.name, label, picked: true });
  } catch (e) {
    useAutoLevel.setState({ status: 'idle', level: null, label: null, picked: false, error: failedText(label, e) });
  }
}

/**
 * Whether the level panel picks this map from the saved levels itself (Siege by map version, Battlefield by map
 * column). It looks at nothing else: without a saved one the levels folder is searched here, as for every game
 * (maps the extractor had written there never came by themselves, 2026-12-21).
 */
async function savedLevelFor(game: string, map: string | null): Promise<boolean> {
  if (!map || !/^(r6|battlefield-)/i.test(game)) return false;
  const saved = await listLevels().catch(() => []);
  return /^r6/i.test(game) ? !!bestR6Level(saved, { map, world: null }) : frostbiteLevelsFor(saved, map).length === 1;
}

/** Games with no map extractor yet: without a level of their map, a ground traced from the units' tracks. */
const TRACK_GROUND_GAMES = /^ghpc$/i;

/** Games whose recordings are on the real earth, under a theatre streamed as the level. */
const THEATRE_GAMES = /^(tacview|dcs|il2)$/i;

let catalog: Promise<CatalogItem[]> | null = null;

/** The levels folder's items, asked once; nothing without a local server. */
export function catalogItems(): Promise<CatalogItem[]> {
  catalog ??= fetchCatalogIndex().then((ix) => ix?.items ?? []);
  // An empty answer is asked again next time: the server may have been starting.
  void catalog.then((items) => {
    if (!items.length) catalog = null;
  });
  return catalog;
}

export async function catalogFile(path: string): Promise<File | null> {
  const r = await fetch(`${CATALOG_ROUTE}/file?path=${encodeURIComponent(path)}`);
  if (!r.ok) return null;
  return new File([await r.blob()], path.split('/').pop() ?? path);
}

/** A model of the levels folder, for the model worker to fetch itself (no Blob of gigabytes in the page). */
export function catalogModel(path: string): ModelUrl {
  return { name: path.split('/').pop() ?? path, url: new URL(`${CATALOG_ROUTE}/file?path=${encodeURIComponent(path)}`, location.href).href };
}

/**
 * Whether a level is there that the person chose, which stands: any level but the one that came by itself for the
 * data before, which a pick on another map replaces (`AutoLevelState.replaces`).
 */
const levelTaken = () => {
  const name = useStore.getState().level?.name ?? null;
  return !!name && name !== useAutoLevel.getState().replaces?.level;
};

/** Loads a level of the levels folder as the level. One the person chose stands: one from before not with `replace` (a mission opened on its own map), one chosen meanwhile always. */
export async function loadCatalogLevel(item: CatalogItem, replace = false): Promise<void> {
  // The level the data before had, which this one replaces (never one the person chose: `levelTaken`).
  const swap = !!useStore.getState().level && !levelTaken();
  if (swap) replace = true;
  let before = useStore.getState().level?.name ?? null;
  const taken = () => {
    const now = useStore.getState().level?.name ?? null;
    return replace ? !!now && now !== before : levelTaken();
  };
  useAutoLevel.setState({ status: 'loading', label: item.name, picked: false, error: null });
  try {
    if (item.layouts) {
      const l = await catalogFile(item.layouts);
      if (l) await loadLayoutFiles([new File([l], l.name.endsWith('.layouts.json') ? l.name : `${item.name}.layouts.json`)]);
    }
    // Its movement map ("Fastest way" on the board), beside it; read in the background.
    if (item.movemap) void loadMoveMapOf(item.movemap, item.name, catalogFile);
    // A big map's tiled terrain, streamed, before its glb (src/world/terrainStream.ts).
    const tiled = item.terrain ? await terrainLevelOf(item) : null;
    if (tiled) {
      if (taken()) {
        tiled.terrain?.dispose();
        useAutoLevel.setState({ status: 'none' });
        return;
      }
      useStore.getState().setLevel(tiled);
      terrainObjectsOf(item, tiled);
      notePickedLevel(item);
      useAutoLevel.setState({ status: 'loaded', level: tiled.name });
      return;
    }
    // Replacing a level: the one before goes first, so its memory is free for this one.
    if (replace && before && !taken()) {
      useStore.getState().setLevel(null);
      before = null;
    }
    // Read by the worker from the folder itself, never held as a Blob (`ModelUrl`).
    const src = catalogModel(item.path);
    let m: LoadedModel;
    try {
      m = await modelLoader.load(src, LOD_TARGETS[IMPORT_DEFAULT_LOD], () => undefined);
    } catch (e) {
      throw /^HTTP 404\b/.test(e instanceof Error ? e.message : '') ? new Error(t('app.autoLevel.notServed')) : e;
    }
    if (taken()) {
      useAutoLevel.setState({ status: 'none' });
      return;
    }
    const lv = modelLevelFrom(src.name, m);
    useStore.getState().setLevel(lv);
    notePickedLevel(item);
    useAutoLevel.setState({ status: 'loaded', level: lv.name });
  } catch (e) {
    // The folder's level could not be read: said over the view (the panel still lists it).
    console.warn('3DHeat: level', item.path, 'not loaded:', e);
    useAutoLevel.setState({ status: 'none', error: failedText(item.name, e) });
  }
}

/** DCS areas loaded under one recording at most: each is tens of megabytes of the game's terrain. */
const MAX_AREAS = 3;

/**
 * Where a recording's ground units are, on the earth: up to `n` of their rows,
 * spread over the data, as [lat, lon].
 */
function groundPlaces(d: Dataset, n: number): Array<[number, number]> {
  const geo = d.geo!;
  const ground = groundPersons(d);
  const inverse = planeInverse(geo);
  const out: Array<[number, number]> = [];
  const step = Math.max(1, Math.floor(d.count / (n * 4)));
  for (let r = 0; r < d.count && out.length < n; r += step) {
    if (ground && d.personId && !ground[d.personId[r]]) continue;
    const [e, nn] = eastNorthOf(geo, worldToData({ x: d.px[r], y: d.py[r], z: d.pz[r] }, d.axes ?? null));
    const [lat, lon] = inverse(e, nn);
    if (Number.isFinite(lat) && Number.isFinite(lon)) out.push([lat, lon]);
  }
  return out;
}

/**
 * The game's own ground under a DCS recording, from the levels folder's DCS
 * areas (`dcs/<theatre>/r<n>/`, the DCS converter's levels with their .json):
 * the areas its ground units drive in, most of them first. A recording's
 * heights are the game's, and the real earth's differ from them by metres in
 * the hills - tanks half in a slope beside others above it - so the streamed
 * tiles take the game's heights wherever an area reaches. Null when no area
 * holds any.
 */
async function dcsGroundUnder(d: Dataset, th: Theatre): Promise<{ dcs: DcsGroundData; labels: WorldLabel[]; name: string } | null> {
  const areas = (await catalogItems()).filter((it) => it.kind === 'level' && it.game === 'dcs' && /^dcs\/[^/]+\/r\d+\//i.test(it.path));
  if (!areas.length) return null;
  const places = groundPlaces(d, 2000);
  if (!places.length) return null;
  const hits: Array<{ item: CatalogItem; meta: DcsLevelMeta; count: number }> = [];
  for (const item of areas) {
    const f = await catalogFile(item.path.replace(/\.glb$/i, '.json'));
    if (!f) continue;
    const meta = JSON.parse(await f.text()) as DcsLevelMeta;
    if (theatreOfDcsFolder(meta.theatre)?.id !== th.id || !meta.bounds_latlon) continue;
    const [s, w] = meta.bounds_latlon.south_west;
    const [nn, e] = meta.bounds_latlon.north_east;
    const count = places.filter(([la, lo]) => la >= s && la <= nn && lo >= w && lo <= e).length;
    if (count) hits.push({ item, meta, count });
  }
  hits.sort((a, b) => b.count - a.count);
  const chosen = hits.slice(0, MAX_AREAS);
  if (!chosen.length) return null;
  const parts: LoadedModel[] = [];
  for (const h of chosen) {
    parts.push(await modelLoader.load(catalogModel(h.item.path), Infinity, () => undefined));
  }
  const m = await mergeDcsModels(parts);
  const metas = chosen.map((h) => h.meta);
  const rows = metas.flatMap((x) => x.buildings?.rows ?? []);
  return {
    dcs: dcsGroundFrom(metas[0].theatre, m.vertices, m.colours, m.indices, m.waterIndices, dcsBuildings(rows)),
    labels: metas.flatMap(dcsLabels),
    name: t('heat.world.dcs.name', { theatre: th.name, level: metas.map((x) => x.level ?? '').join(' + ') }),
  };
}

/** The theatre a recording flies in, streamed under it (on the game's own ground where the folder has it); false when it is in none known. */
async function streamTheatreUnder(d: Dataset): Promise<boolean> {
  if (!d.geo) return false;
  const th = theatreOfData(d.geo, d.bounds, d.axes, recordingGame(d));
  if (!th) return false;
  useAutoLevel.setState({ label: th.name });
  const placement: GeoPlacement = { geo: d.geo, axes: d.axes ?? null };
  const game = th.game === 'dcs' ? await dcsGroundUnder(d, th).catch(() => null) : null;
  if (levelTaken() || !sameData(useStore.getState().dataset, d)) return false;
  const lv = streamedLevel(th, placement, worldLevelFrom, { imagery: false, runways: true }, game ?? undefined);
  useStore.getState().setLevel(lv);
  useAutoLevel.setState({ status: 'loaded', level: lv.name, label: th.name });
  return true;
}

/** Picks the level once the data is in; see the top. */
export async function pickLevel(d: Dataset): Promise<void> {
  const { wanted } = useAutoLevel.getState();
  const game = wanted?.game ?? null;
  useAutoLevel.setState({ status: 'loading' });
  if (game && (await savedLevelFor(game, wanted?.map ?? null))) return void useAutoLevel.setState({ status: 'none', elsewhere: true });
  if (!wanted?.map) {
    const only = onlyLevelOf(await catalogItems(), game);
    if (levelTaken() || !sameData(useStore.getState().dataset, d)) return void useAutoLevel.setState({ status: 'none' });
    if (only) return loadCatalogLevel(only);
  }
  if (wanted?.map) {
    const hit = levelForMap(await catalogItems(), wanted.map, game);
    if (levelTaken() || !sameData(useStore.getState().dataset, d)) return void useAutoLevel.setState({ status: 'none' });
    // The level there already is this map's (two recordings of one map): it stays, not loaded again. Not another game's
    // map of the same name.
    const there = useStore.getState().level?.name ?? null;
    if (hit && there && there === hit.path.split('/').pop() && (currentLevelId() ?? hit.path) === hit.path) return void useAutoLevel.setState({ status: 'loaded', level: there, label: hit.name });
    if (hit) return loadCatalogLevel(hit);
  }
  // No level of the new map: the one before stays (the chip says it is another map's).
  if (useStore.getState().level) return void useAutoLevel.setState({ status: 'none' });
  // A recording on the earth: its theatre, streamed.
  if ((game && THEATRE_GAMES.test(game)) || d.geo?.theatre) {
    if (await streamTheatreUnder(d)) return;
    if (levelTaken()) return void useAutoLevel.setState({ status: 'none' });
  }
  if (game && TRACK_GROUND_GAMES.test(game) && !levelTaken() && sameData(useStore.getState().dataset, d)) {
    const g = trackGround(d);
    if (g) {
      const label = t('app.autoLevel.fromTracks', { map: wanted?.map || d.name });
      const lv = modelLevelFrom(label, g.model);
      useStore.getState().setLevel(lv);
      useAutoLevel.setState({ status: 'loaded', level: lv.name, label });
      return;
    }
  }
  useAutoLevel.setState({ status: 'none' });
}

/**
 * The surface follower's hooks, made out here: the follower keeps them until it stops, and a
 * function made in the chip would keep the chip's first render with them (its dataset after unload).
 */
function surfaceHooks(): Parameters<typeof followLevelSurfaces>[0] {
  return { items: catalogItems, model: catalogModel, levelOf: (name, m) => modelLevelFrom(name, m), atlasMax: () => modelLoader.atlasMax };
}

/**
 * Over the view: the automatic level's chip, and what starts the pick when a
 * dataset arrives with no level under it.
 */
export function AutoLevelChip() {
  useLang();
  const dataset = useStore((s) => s.dataset);
  const levelName = useStore((s) => (s.level ? s.level.name : null));
  const status = useAutoLevel((s) => s.status);
  const auto = useAutoLevel((s) => s.level);
  const label = useAutoLevel((s) => s.label);
  const wanted = useAutoLevel((s) => s.wanted);
  const error = useAutoLevel((s) => s.error);
  const picked = useAutoLevel((s) => s.picked);
  const reading = useAutoLevel((s) => !!s.reading);
  const dropped = useStore((s) => (s.level?.kind === 'model' ? (s.level.droppedVertices ?? null) : null));
  const kept = useAutoLevel((s) => s.kept ?? null);

  const replaces = useAutoLevel((s) => s.replaces ?? null);
  const getting = useMapGet((s) => s.now);
  const games = useGames((s) => s.state);
  const tab = useRaceStore((s) => s.tab);

  // A level's surface maps beside it, read at Level detail: Full (`levelSurfaces.ts`).
  useEffect(() => followLevelSurfaces(surfaceHooks()), []);

  useEffect(() => {
    if (!pickDue(dataset, levelName, { status, wanted, reading, replaces })) return;
    // The level before is replaceable only for this pick.
    void pickLevel(dataset!).finally(() => useAutoLevel.setState({ replaces: null }));
  }, [dataset, levelName, status, wanted, reading, replaces]);

  // The match's own map is fetched by itself where its game is set up: the one map someone waits for.
  const elsewhere = useAutoLevel((s) => !!s.elsewhere);
  const missing = !!dataset && !levelName && status === 'none' && !elsewhere && !reading && !error;
  useEffect(() => {
    if (missing && wanted?.game && wanted.map) void comeByItself(wanted.game, wanted.map);
  }, [missing, wanted]);

  if (error && !levelName && status !== 'loading') {
    return (
      <div className="auto-level auto-level-error" role="alert" data-testid="auto-level-error">
        {error}
        {' · '}
        <button type="button" className="link" onClick={() => useAutoLevel.setState({ error: null })}>
          {t('app.autoLevel.dismiss')}
        </button>
      </div>
    );
  }
  if (status === 'loading' && label) {
    return (
      <div className="auto-level" data-testid="auto-level">
        {t('app.autoLevel.loading', { name: label })}
      </div>
    );
  }
  // Another map picked under data from a known one: said plainly, with the ways on (never put back by itself).
  const mismatch = levelMismatch(wanted?.map ?? null, levelName, kept);
  if (dataset && mismatch && status !== 'loading')
    return (
      <div className="auto-level auto-level-mismatch" role="status" data-testid="level-mismatch">
        {t('app.autoLevel.mismatch', { data: wanted!.map!, level: stem(levelName!) })}
        {' · '}
        <button type="button" className="link" onClick={() => useAutoLevel.setState({ kept: levelName })} data-testid="level-mismatch-keep">
          {t('app.autoLevel.keepHere')}
        </button>
        {' · '}
        <button type="button" className="link" onClick={() => void import('../../session/unload').then((m) => m.unloadData())} data-testid="level-mismatch-unload">
          {t('app.autoLevel.unloadData')}
        </button>
        {' · '}
        <button type="button" className="link" onClick={() => void backToDataMap()} data-testid="level-mismatch-back">
          {t('app.autoLevel.backTo', { map: wanted!.map! })}
        </button>
      </div>
    );
  // No map under the data and none on its way: one quiet line with the way to one (DESIGN.md RA-21).
  if (dataset && !levelName && status !== 'loading' && !reading && (tab === 'heat' || tab === 'match') && showsLevel(dataset)) {
    if (getting && wanted?.game && wanted.map) return <GettingMap now={getting} name={mapTitle(levelFolderOf(wanted.game) ?? wanted.game, getting.map)} again={() => void fetchMap(wanted.game!, wanted.map!)} />;
    const from = wanted?.map ? pluginOfGame(games, wanted.game) : null;
    const offer = from && (from.installed || from.detected) ? from : null;
    return (
      <div className="auto-level auto-level-none" role="status" data-testid="no-map">
        {t('app.autoLevel.noMap')}
        {' · '}
        {offer && (
          <>
            <button type="button" className="link" data-testid="no-map-get" onClick={() => void fetchMap(wanted!.game!, wanted!.map!)}>
              {offer.installed ? t('maps.get') : t('maps.addAndGet', { game: offer.name })}
            </button>
            {' · '}
          </>
        )}
        <button type="button" className="link" data-testid="no-map-add" onClick={() => addMap()}>
          {t('app.autoLevel.addMap')}
        </button>
      </div>
    );
  }
  if (status !== 'loaded' || !auto || levelName !== auto) return null;
  return (
    <div className="auto-level" data-testid="auto-level">
      {t(picked ? 'app.autoLevel.chipPicked' : 'app.autoLevel.chip', { name: label ?? auto })}
      {' · '}
      <button type="button" className="link" onClick={() => void reveal({ path: ['heat.levelPanel.title'] })}>
        {t('app.autoLevel.change')}
      </button>
      {dropped && <div data-testid="auto-level-dropped">{droppedNote(dropped)}</div>}
    </div>
  );
}

/** The map on its way from the game, or why it did not come. */
export function GettingMap({ now, name, again }: { now: NonNullable<ReturnType<typeof useMapGet.getState>['now']>; name: string; again: () => void }) {
  const failed = now.step === 'failed';
  const where = now.where;
  return (
    <div className={`auto-level auto-level-none${failed ? ' auto-level-error' : ''}`} role="status" data-testid="map-get" data-step={now.step}>
      {failed ? t('maps.failed', { map: name, error: now.error ?? '' }) : now.step === 'adding' ? t('maps.adding', { game: now.plugin }) : t('maps.getting', { map: name })}
      {now.step === 'getting' && now.far ? ` ${now.far}` : ''}
      {' · '}
      {failed && where && (
        <>
          <button type="button" className="link" data-testid="map-get-where" onClick={() => void chooseFolder(where).then((ok) => ok && again())}>
            {t('games.step.where')}
          </button>
          {' · '}
        </>
      )}
      {failed && !where && (
        <>
          <button type="button" className="link" onClick={again}>
            {t('maps.again')}
          </button>
          {' · '}
        </>
      )}
      <button type="button" className="link" data-testid="map-get-stop" onClick={() => void stopMap()}>
        {failed ? t('app.autoLevel.dismiss') : t('maps.stop')}
      </button>
    </div>
  );
}

/** Fetches a match's map and puts it under the match, if that is still the one on the screen. */
export async function fetchMap(game: string, map: string): Promise<void> {
  const { wanted } = useAutoLevel.getState();
  // Written meanwhile, by the round over the user's own matches: it is there, and is not made a second time.
  catalog = null;
  const there = levelForMap(await catalogItems(), map, game);
  if (useAutoLevel.getState().wanted !== wanted) return;
  if (there) return useStore.getState().level ? undefined : loadCatalogLevel(there);
  if (!(await getMap(game, map)) || useAutoLevel.getState().wanted !== wanted) return;
  await matchShown();
  // The index of the levels folder follows the new file within a moment.
  for (let k = 0; k < 10; k++) {
    catalog = null;
    const hit = levelForMap(await catalogItems(), map, game);
    if (useAutoLevel.getState().wanted !== wanted || useStore.getState().level) return;
    if (hit) return loadCatalogLevel(hit);
    await new Promise((go) => setTimeout(go, POLL.ms));
  }
  useAutoLevel.setState({ error: t('app.autoLevel.noLevelFor', { map }) });
}

/** Once a tab shows the match: a race or a plan has a ground of its own. */
function matchShown(): Promise<void> {
  const shown = () => ['heat', 'match'].includes(useRaceStore.getState().tab);
  if (shown()) return Promise.resolve();
  return new Promise((go) => {
    const off = useRaceStore.subscribe(() => {
      if (!shown()) return;
      off();
      go();
    });
  });
}

/** The maps fetched, or tried, by themselves since the start: one that failed or was stopped is offered, not tried again. */
const tried = new Set<string>();

async function comeByItself(game: string, map: string): Promise<void> {
  const s = useGames.getState().state ?? (await useGames.getState().reload());
  const p = pluginOfGame(s, game);
  // Off in "Extract new content automatically", or its program is not here: the line offers it.
  if (!p?.installed || s?.settings.autoExtractNew === false || tried.has(`${game}/${map}`)) return;
  tried.add(`${game}/${map}`);
  if (useAutoLevel.getState().wanted?.map === map) await fetchMap(game, map);
}

/** Where a map is picked: the window of what is done once a session in the new layout, the Level panel in the classic one. */
function addMap(): void {
  if (useShell.getState().layout === 'docks') openHomes('map');
  else void reveal({ path: ['heat.levelPanel.title'] });
}

/** Data drawn over a map at all: a race's laps and the globe's tracks have their own grounds. */
export function showsLevel(d: Pick<Dataset, 'bounds'>): boolean {
  return !!d.bounds && Number.isFinite(d.bounds.minX) && Number.isFinite(d.bounds.maxX);
}

/** The data's own map again, from the levels folder. */
async function backToDataMap(): Promise<void> {
  const { wanted } = useAutoLevel.getState();
  if (!wanted?.map) return;
  const hit = levelForMap(await catalogItems(), wanted.map, wanted.game);
  if (hit) await loadCatalogLevel(hit, true);
  else useAutoLevel.setState({ error: t('app.autoLevel.noLevelFor', { map: wanted.map }) });
}

/** What the level panel and the chip say of a level's vertices left out as broken (`ModelLevel.droppedVertices`). */
export function droppedNote(d: { vertices: number; distance: number }): string {
  return d.distance > 0
    ? t('app.autoLevel.droppedFar', { count: int(d.vertices), km: int(Math.round(d.distance / 1000)) })
    : t('app.autoLevel.droppedBroken', { count: int(d.vertices) });
}
