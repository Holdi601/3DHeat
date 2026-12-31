/**
 * The loaders that keep their state in a store of their own, read into the load register (register.ts) on their
 * changes, and the engine's few numbers a few times a second (never per frame). Loaders without a store report
 * themselves where they work: the level's (`data/modelLoader.ts`), the tiled ground's objects (`ui/panels/terrainLevel.ts`),
 * the world backdrop (`ui/panels/WorldBackdrop.tsx`), influences, aim and damage where their panels read them.
 *
 * `REPORTERS` names every file that says something is loading and where its state reaches the register; the test
 * (loadRegister.test.ts) fails for a new one that is in neither list.
 */
import { t } from '../i18n';
import { useStore } from '../state/store';
import { useTileHeat } from '../render/heatTiles/tileHeat';
import { useMemberRoom } from '../session/room';
import { useHitMass } from '../vehicle/mass/client';
import { onPackModelsChange, packModelsFailures, packModelsStatus } from '../figures/packModels';
import { drop, fail, finish, missing, report } from './register';
import type { Engine } from '../render/engine';
import { figureSkinsState } from '../render/figureSkins';
import { useLeanStore } from '../overlay/lean/leanState';
import { useGlobeStore } from '../globe/store';

/** Rows, figures, heat tiles, hits, a session's downloads: read on each change of their stores. */
function storeSources(): () => void {
  const offs: (() => void)[] = [];

  // Match rows: one place for every way a load goes (SourcePanel, perfData, the engine's upload to the card).
  const rows = () => {
    const l = useStore.getState().load;
    if (l.error) fail('rows', 'rows', l.error);
    else if (l.active)
      report('rows', {
        kind: 'rows',
        ...(l.fraction !== null && l.fraction > 0 ? { done: l.fraction, total: 1, unit: 'share' as const } : l.rowsSoFar > 0 ? { done: l.rowsSoFar, unit: 'count' as const } : {}),
      });
    else finish('rows');
  };
  offs.push(useStore.subscribe((s, was) => s.load !== was.load && rows()));
  rows();
  // Unloaded data: none of its parts are of the picture any more.
  offs.push(
    useStore.subscribe((s, was) => {
      if (s.dataset === was.dataset || s.dataset) return;
      for (const id of ['rows', 'figures', 'figures-failed', 'weapons-missing', 'units-simple', 'card', 'card-rows', 'hits', 'hits-left', 'hits-failed', 'skins']) drop(id);
    }),
  );

  // Figures, their weapons and animations: one count (packModels.ts), the most asked since it was last 0 as the total.
  let most = 0;
  const figures = () => {
    const s = packModelsStatus();
    if (s.loading > 0) {
      most = Math.max(most, s.loading);
      report('figures', { kind: 'figures', done: most - s.loading, total: most, unit: 'count', look: t('load.look.figures') });
    } else {
      most = 0;
      finish('figures');
    }
    const failures = packModelsFailures();
    if (failures.length) fail('figures-failed', 'figures', failures.join(' · '));
    else drop('figures-failed');
  };
  offs.push(onPackModelsChange(figures));
  figures();

  // Heat from tiles: the pyramid as it is counted, and the rows put in place of the tiles where zoomed in.
  const tiles = () => {
    const s = useTileHeat.getState();
    if (!s.on) {
      drop('heat');
      drop('heat-window');
      return;
    }
    if (s.error) fail('heat', 'heat', s.error);
    else if (!s.complete) report('heat', { kind: 'heat', ...(s.fraction > 0 ? { done: s.fraction, total: 1, unit: 'share' as const } : {}) });
    else finish('heat');
    if (s.window === 'loading') report('heat-window', { kind: 'heat', name: t('load.name.closeRows') });
    else finish('heat-window');
  };
  offs.push(useTileHeat.subscribe(tiles));
  tiles();

  // Hits of many matches (vehicle/mass): files read of all, and the files left out at the memory ceiling.
  const hits = () => {
    const s = useHitMass.getState().stats;
    if (!s) return drop('hits');
    if (s.running) report('hits', { kind: 'hits', done: s.done, total: s.files, unit: 'count' });
    else finish('hits');
    if (s.stopped > 0) missing('hits-left', 'hits', t('load.why.hitsLeft', { count: s.stopped }));
    else drop('hits-left');
    if (s.failed > 0 && !s.running) fail('hits-failed', 'hits', t('load.why.hitsFailed', { count: s.failed, why: s.lastError ?? '' }));
    else drop('hits-failed');
  };
  offs.push(useHitMass.subscribe((s, was) => s.stats !== was.stats && hits()));
  hits();

  // The lean overlay of many matches: pieces read of all.
  const lean = () => {
    const s = useLeanStore.getState();
    if (s.progress) report('lean', { kind: 'heat', name: t('load.name.overlay'), done: s.progress.done, total: s.progress.total, unit: 'count' });
    else if (s.error) fail('lean', 'heat', t(s.error.key));
    else finish('lean');
  };
  offs.push(useLeanStore.subscribe((s, was) => (s.progress !== was.progress || s.error !== was.error) && lean()));
  lean();

  // The World map's pieces (globe/tiles.ts, read into its readout four times a second): no total, the count grows
  // while the map turns, so the most since it was last 0 is the total; only after a second, or every turn flashes it.
  let globeMost = 0;
  let globeSince = 0;
  const globe = () => {
    const n = useGlobeStore.getState().readout?.pending ?? 0;
    const now = performance.now();
    if (n > 0) {
      globeSince ||= now;
      globeMost = Math.max(globeMost, n);
      if (now - globeSince >= 1000) report('globe', { kind: 'globe', done: globeMost - n, total: globeMost, unit: 'count' });
    } else if (globeSince) {
      globeSince = 0;
      globeMost = 0;
      finish('globe');
    }
  };
  offs.push(useGlobeStore.subscribe((s, was) => s.readout !== was.readout && globe()));

  // A session member: what the host shares, downloading, and what is not here.
  const session = () => {
    const r = useMemberRoom.getState();
    const p = r.progress;
    if (p) report('session', { kind: 'session', name: p.name, ...(p.total ? { done: p.bytes ?? 0, total: p.total, unit: 'bytes' as const } : { done: p.done, total: p.all, unit: 'count' as const }) });
    else finish('session');
    if (r.error) fail('session-error', 'session', r.error);
    else drop('session-error');
    const gone = Object.values(r.status).filter((v) => v === 'missing').length;
    if (gone) missing('session-missing', 'session', t('load.why.sessionMissing', { count: gone }));
    else drop('session-missing');
  };
  offs.push(useMemberRoom.subscribe(session));
  session();

  return () => offs.forEach((f) => f());
}

/** The engine's own: rows on their way to the graphics card, rows that did not fit on it. Four times a second. */
function engineSource(engine: Engine): () => void {
  let pendingSince = 0;
  let ticks = 0;
  let skinsMost = 0;
  let comingAt = 0;
  // Figure textures (render/figureSkins.ts): finer detail of figures already there, once a second. "waiting" alone
  // also counts atlases whose unit left the view, so it holds the line only a few seconds after the last "coming".
  const skins = () => {
    const s = figureSkinsState();
    const now = performance.now();
    if (s.coming > 0) comingAt = now;
    const left = s.coming + (now - comingAt < 3000 ? s.waiting : 0);
    if (left > 0) {
      skinsMost = Math.max(skinsMost, left + s.ready);
      report('skins', { kind: 'textures', fine: true, done: skinsMost - left, total: skinsMost, unit: 'count', look: t('load.look.textures') });
    } else if (skinsMost) {
      skinsMost = 0;
      finish('skins');
    }
  };
  const tick = () => {
    if (++ticks % 4 === 0) skins();
    const d = useStore.getState().dataset;
    const pending = !!d && engine.loadPending;
    if (pending) {
      pendingSince ||= performance.now();
      const live = engine.live;
      report('card', { kind: 'upload', ...(d && live.residentRows < d.count ? { done: live.residentRows, total: d.count, unit: 'count' as const } : {}) });
    } else if (pendingSince) {
      pendingSince = 0;
      finish('card');
    }
    const dropped = d ? engine.live.droppedRows : 0;
    if (dropped > 0) missing('card-rows', 'upload', t('load.why.droppedRows', { count: dropped }));
    else drop('card-rows');
  };
  const timer = window.setInterval(tick, 250);
  return () => window.clearInterval(timer);
}

/** Starts reading every store and the engine into the register; returns the stop. */
export function startLoadSources(engine: Engine | null): () => void {
  const a = storeSources();
  const b = engine ? engineSource(engine) : () => undefined;
  return () => {
    a();
    b();
  };
}

/**
 * Every file that says in its own words that something is loading, and how its state reaches the register: "store"
 * (read here), "reports" (calls report() itself), or why it is no part of the picture.
 */
export const REPORTERS: Record<string, string> = {
  // Read here from their stores.
  'render/engine.ts': 'store: useStore.load (rows on their way to the card), engineSource',
  'ui/panels/LoadCard.tsx': 'store: useStore.load',
  'ui/panels/SourcePanel.tsx': 'store: useStore.load',
  'ui/docks/partLines.ts': 'store: useStore.load, the data window words',
  'ui/panels/TileHeatStatus.tsx': 'store: useTileHeat',
  'ui/panels/UnitModels.tsx': 'store: packModels (figures, weapons, animations)',
  'ui/vehicle/HitMassPanel.tsx': 'store: useHitMass.stats',
  'ui/session/RoomPrompts.tsx': 'store: useMemberRoom.progress (a member); the host sending is no part of its picture',
  'ui/session/SessionPanel.tsx': 'store: useMemberRoom, the session report words',
  // Through the level loader (data/modelLoader.ts reports every load).
  'ui/panels/autoLevel.tsx': 'reports: ModelLoader',
  'ui/panels/LevelPanel.tsx': 'reports: ModelLoader (level) and the surfaces loader',
  'ui/panels/CatalogSection.tsx': 'reports: ModelLoader (the level picked from the folder)',
  'ui/tactics/TacticsPanel.tsx': 'reports: ModelLoader (the map asked for from the Tactics board)',
  // Reports itself (owner said).
  'ui/globe/GlobeView.tsx': 'store: useGlobeStore.readout.pending (the World map pieces)',
  // No part of the 3D picture: pages and panels of their own, which show their own progress where they were started.
  'extractors/content.ts': 'page: getting content from a game, the extractors page',
  'library/LibraryGroups.tsx': 'page: the library',
  'library/LibraryMaps.tsx': 'page: the library',
  'library/LibrarySetup.tsx': 'page: the library',
  'library/LibraryTable.tsx': 'page: the library',
  'plugins/GameLines.tsx': 'page: the games page',
  'plugins/GamesPage.tsx': 'page: the games page',
  'plugins/Welcome.tsx': 'page: the first start',
  'ui/panels/ExtractorsPanel.tsx': 'page: the extractors',
  'ui/usage/UsageUI.tsx': 'page: your usage',
  'ui/session/PublicSection.tsx': 'page: public sessions list',
  'ui/panels/ViewPanel.tsx': 'setting: the word "progressive" of the heat, no load',
  'ui/match/ObjectivesPanel.tsx': 'panel: a hint to load the progress file, no load running',
  'ui/match/SeriesPanel.tsx': 'panel: the series list reads its matches when opened',
  'ui/panels/PathPanel.tsx': 'panel: a path recording it was asked to make, with its own cancel',
  'ui/suspicion/SuspicionPanel.tsx': 'panel: its own analysis when opened',
  'ui/tactics/TacticsInspector.tsx': 'panel: the telemetry of one tactics item',
  'ui/replay/ToolsPanel.tsx': 'panel: the runways for the glide slope, said beside its switch',
  'ui/overlay/LeanOverlayPanel.tsx': 'store: useLeanStore.progress',
  'ui/damage/DamagePanel.tsx': 'panel: the damage of one unit when its window opens (owner: vehicles work)',
};
