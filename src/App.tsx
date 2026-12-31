import { MapCheckPanel } from './ui/docks/MapCheckPanel';
import { useAbilityHeatBack } from './ui/replay/AbilityHeat';
import { useEffect, useMemo, useRef, useState } from 'react';
import { notePick } from './usage/hooks';
import { installUsage, setUsageEngine } from './usage/track';
import { UsageHost } from './ui/usage/UsageUI';
import { CrashHost, CrashNotices } from './ui/crash/CrashUI';
import { ReportsHost } from './ui/reports/ReportsWindow';
import { restoreWorkspace, startWorkspaceKeep } from './session/workspaceKeep';
import { RestoredBar } from './ui/panels/RestoredBar';
import { installCrashCapture, reportProblem, setCrashEngine } from './crash/capture';
import { setMemorySaid } from './data/pageRoom';
import { filesFromDataTransfer } from './data/filePick';
import { probeHostMemory } from './data/hostMemory';
import { detectBudgets } from './data/memory';
import { startLiveBudgets, useLiveMemory } from './data/liveBudget';
import { residentColumns } from './data/resident';
import { datasetCapabilities, modeBlockedReason, splitHasTwoSides } from './data/validate';
import { t, useLang } from './i18n';
import type { BackendPreference } from './render/createRenderer';
import { Engine } from './render/engine';
import { dropOldMirror } from './state/axisMirror';
import { useStore } from './state/store';
import { enterReplay } from './match/enterReplay';
import { useRaceStore } from './state/raceStore';
import { loadLapFiles } from './ui/race/actions';
import { RaceBar } from './ui/race/RaceBar';
import { GlobeCharts } from './ui/globe/GlobeCharts';
import { GlobePanel } from './ui/globe/GlobePanel';
import { GlobeView } from './ui/globe/GlobeView';
import { loadHeatFile } from './globe/heatActions';
import { isGlobeFile, returnWhenLoaded } from './globe/recordingDrop';
import './ui/globe/globe.css';
import { HelpPanel } from './ui/help/HelpPanel';
import { DashboardWindow } from './ui/dashboards/DashboardWindow';
import { RaceWheelLabels } from './ui/race/RaceHelp';
import { RaceHud } from './ui/race/RaceHud';
import { RaceLabels } from './ui/race/RaceLabels';
import { RacePanel } from './ui/race/RacePanel';
import './ui/race/race.css';
import { useMatchStore } from './state/matchStore';
import { loadObjectiveFiles } from './state/objectivesStore';
import { ObjectivesPanel } from './ui/match/ObjectivesPanel';
import { ObjectiveLabels } from './ui/match/ObjectiveLabels';
import { ManeuverLabels } from './ui/insights/ManeuverLabels';
import { MatchPanel } from './ui/match/MatchPanel';
import { BoardBar, TacticsPanel } from './ui/tactics/TacticsPanel';
import { LayoutReference } from './ui/tactics/LayoutReference';
import { BoardLabels } from './ui/tactics/BoardLabels';
import { ReplayOverlay } from './ui/replay/ReplayOverlay';
import { HitMarkTip } from './ui/replay/HitMarkTip';
import { ReplayExtras } from './ui/replay/ReplayExtras';
import { ReplayPanel } from './ui/replay/ReplayPanel';
import { Staged } from './ui/Staged';
import { UnitCard } from './ui/replay/UnitCard';
import { DamageWindow } from './ui/damage/DamagePanel';
import { SalvoWindow } from './ui/salvo/SalvoPanel';
import { OverlayBuildStatus, OverlayPanel, useFigureOverlay } from './ui/replay/FigureOverlay';
import { LeanOverlayPanel } from './ui/overlay/LeanOverlayPanel';
import { GameOverview, MatchPicker } from './ui/match/MatchPicker';
import { SeriesPanel } from './ui/match/SeriesPanel';
import { matchesAreSessions } from './match/matches';
import { sessionsAreRounds } from './match/rounds';
import { useReplayStore } from './state/replayStore';
import { usePlanStore } from './state/planStore';
import './ui/match/match.css';
import type { ViewMode } from './state/types';
import { Segmented } from './ui/controls';
import { EngineContext } from './ui/EngineContext';
import { applyBuildings } from './ui/replay/buildings';
import { SessionPicker } from './ui/SessionPicker';
import { SoftwareRenderingNotice, SoftwareRenderingWarning } from './ui/SoftwareRenderingWarning';
import { DevToolsPanel } from './ui/panels/DevToolsPanel';
import { dropData, StartScreen } from './ui/panels/OpenData';
import { LoadCard } from './ui/panels/LoadCard';
import { TileHeatStatus } from './ui/panels/TileHeatStatus';
import { useTileHeat } from './render/heatTiles/tileHeat';
import { figureSkinBytes } from './render/figureSkins';
import { figureShapeBytes } from './figures/meshBudget';
import { poseStore } from './figures/poseStore';
import { AutoLevelChip, useAutoLevel } from './ui/panels/autoLevel';
import { WorkedOutNote } from './ui/replay/WorkedOutNote';
import { LoadLine } from './ui/load/LoadLine';
import { LiveCard } from './ui/live/LiveCard';
import { setLiveEngine } from './live/live';
import { tacticsGameFor } from './tactics/games';
import { usePendingLoad } from './state/pendingLoad';
import { EntityPanel } from './ui/panels/EntityPanel';
import { FilterPanel } from './ui/panels/FilterPanel';
import { NearMissPanel } from './ui/nearmiss/NearMissPanel';
import { HeatPanel } from './ui/panels/HeatPanel';
import { LevelPanel } from './ui/panels/LevelPanel';
import { ExtractorsPanel } from './ui/panels/ExtractorsPanel';
import { MeasurePanel } from './ui/panels/MeasurePanel';
import { VolumePanel } from './ui/panels/VolumePanel';
import { InsightsPanel } from './ui/insights/InsightsPanel';
import { TeamDebriefPanel } from './ui/teamwork/TeamDebriefPanel';
import { SuspicionPanel } from './ui/suspicion/SuspicionPanel';
import { PathPanel } from './ui/panels/PathPanel';
import { SourceInWaiting } from './ui/panels/SourceInWaiting';
import { SourcePanel } from './ui/panels/SourcePanel';
import { SlicePanel } from './ui/panels/SlicePanel';
import { SplitPanel } from './ui/panels/SplitPanel';
import { DifferenceBar } from './ui/panels/DifferenceBar';
import { HeatLegend } from './ui/HeatLegend';
import { TeamPanel, TeamsList } from './ui/panels/TeamPanel';
import { CameraPanel, PerfPanel } from './ui/panels/ViewPanel';
import { SpeedFlash, SpeedOverlay } from './ui/SpeedOverlay';
import { StatsOverlay } from './ui/StatsOverlay';
import { WorldCredits } from './ui/WorldCredits';
import { WorldOverlay } from './ui/WorldOverlay';
import { VolumeSigns } from './ui/signs/VolumeSigns';
import { CameraReadout } from './ui/CameraReadout';
import { useCameraShown } from './ui/cameraShown';
import { PickCard } from './ui/PickCard';
import { HeatLabels } from './ui/heatInspect/HeatLabels';
import { CasterCinema } from './ui/insights/CasterCinema';
import { AskWindow } from './ui/assistant/AskPanel';
import { FindingOverlay } from './ui/insights/FindingOverlay';
import { ViewsPanel } from './ui/panels/ViewsPanel';
import { NotesPanel } from './ui/notes/NotesPanel';
import { NotesLayer } from './ui/notes/NotesLayer';
import { BreakdownWindow } from './ui/breakdown/BreakdownPanel';
import { AreaBar } from './ui/docks/AreaBar';
import { PairBar } from './ui/versus/PairBar';
import { isEachSplit } from './versus/pair';
import { VersusWindow } from './ui/versus/VersusPanel';
import { MassPanel, MassWindow } from './ui/mass/MassPanel';
import { Timeline } from './ui/Timeline';
import { LinePanel } from './ui/panels/LinePanel';
import { HeatDisplayBar } from './ui/panels/HeatDisplayBar';
import { UpdateBanner } from './ui/UpdateBanner';
import { PurposeLine } from './ui/docks/PurposeLine';
import { AppUpdateBanner } from './ui/AppUpdate';
import { VehiclePanel } from './ui/vehicle/VehiclePanel';
import { VehicleOverlay } from './ui/vehicle/VehicleOverlay';
import { guardBrowserKeys } from './ui/browserKeys';
import { Brand, More, TaskBar, TaskGroup, WorkspaceBar } from './ui/shell/Shell';
import { CommandPalette } from './ui/shell/CommandPalette';
import { RadialWheel } from './ui/shell/RadialWheel';
import { ShortcutSheet } from './ui/shell/ShortcutSheet';
import { GamesPage } from './plugins/GamesPage';
import { WelcomeHost } from './plugins/Welcome';
import { OpeningHost } from './open/openReplay';
import { FolderDialog } from './plugins/GameFolder';
import { LibraryView } from './library/LibraryView';
import { useLibrary } from './library/store';
import { QuickBar } from './ui/shell/QuickBar';
import { Movable } from './ui/shell/placement';
import { MarkBar } from './ui/marks/MarkBar';
import { ConfirmHost, ToastHost, toast } from './ui/shell/kit';
import { LevelsFolderHost } from './ui/levels/LevelsFolder';
import { ContentWatchHost } from './extractors/ContentNotices';
import { installViewKeys } from './ui/viewShortcuts';
import { installSeeThroughWheel } from './ui/replay/seeThrough';
import { viewElement } from './ui/viewKeys';
import { ProjectionBadge } from './ui/ProjectionBadge';
import { ViewHint } from './ui/ViewHint';
import { EffectScopeNote } from './ui/replay/EffectScope';
import { HandoverNote } from './ui/panels/HandoverNote';
import { NotDrawnNote } from './ui/panels/NotDrawnNote';
import { SessionLayer } from './ui/session/SessionLayer';
import { ShareStoppedLine } from './ui/session/ShareState';
import { useVideoStore } from './session/video';
import { installShellKeys, setShellEngine } from './ui/shell/keys';
import { watchFullPages } from './ui/shell/fullPage';
import { SettingsPage } from './ui/docks/SettingsPage';
import { DataWindow } from './ui/docks/DataWindow';
import { AskPage, CloseCue, DockStrip, PageHead, PageMore } from './ui/docks/Inspector';
import { useAskShown } from './ui/docks/askPlace';
import { CutBar } from './ui/docks/CutBar';
import { GhostRound } from './ui/docks/GhostRound';
import { AreaTag } from './ui/docks/AreaTag';
import { FollowChip } from './ui/docks/FollowChip';
import { Caption } from './ui/docks/Caption';
import { ChartsBar } from './ui/chartsBar/ChartsBar';
import { PickedHost } from './ui/chartsBar/PickedHost';
import { TravelCharts } from './ui/chartsBar/TravelCharts';
import { Lens } from './ui/docks/Lens';
import { RaceKey } from './ui/docks/RaceColours';
import { moreKey, pageOf } from './ui/docks/pages';
import { Rail } from './ui/docks/Rail';
import { TopBar } from './ui/docks/TopBar';
import { Transport } from './ui/docks/Transport';
import './ui/docks/docks.css';
import { togglePlay } from './ui/shell/commands';
import { taskOf, useShell } from './ui/shell/shellStore';
import { modelLoader } from './data/modelLoader';
import { atlasCeiling } from './data/atlas';
import { inApp } from './appHost';

/** The view modes, in the viewer's language: a function, so the words are looked up when shown. */
const modes = (): Array<{ value: ViewMode; label: string; title: string }> => [
  {
    value: 'heat-simple',
    label: t('app.mode.heat.label'),
    title: t('app.mode.heat.title'),
  },
  {
    value: 'heat-difference',
    label: t('app.mode.difference.label'),
    title: t('app.mode.difference.title'),
  },
  {
    value: 'heat-teams',
    label: t('app.mode.teamHeat.label'),
    title: t('app.mode.teamHeat.title'),
  },
  {
    value: 'team',
    label: t('app.mode.overlay.label'),
    title: t('app.mode.overlay.title'),
  },
  {
    value: 'heat-lines',
    label: t('app.mode.lineHeat.label'),
    title: t('app.mode.lineHeat.title'),
  },
];

/** The docks' "Show": the players first, then the heat's four kinds; the words are the design's (ui/docks). */
const SHOW: ViewMode[] = ['team', 'heat-simple', 'heat-difference', 'heat-teams', 'heat-lines'];

/** The number keys, in the mode bar's order. */

/** The match tab's two views: the units played back as figures, or the heat of the picked matches. */
type MatchView = 'replay' | 'heat';


/** When the hint below was last shown, `performance.now()` ms. */
let viewKeysHinted = -Infinity;

/**
 * A view shortcut pressed with the focus elsewhere: says once in a while that
 * the view takes its keys once clicked (ui/viewKeys.ts), rather than leaving
 * the key to do nothing without a word.
 */
function hintViewKeys(): void {
  // The Library over the view takes its own keys (a rating, a flag): the view's hint would only confuse there.
  if (useLibrary.getState().open) return;
  const now = performance.now();
  if (now - viewKeysHinted < 20_000) return;
  viewKeysHinted = now;
  toast(t('shell.viewKeys.hint'));
}

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);

  const mode = useStore((s) => s.mode);
  const setMode = useStore((s) => s.setMode);
  const dataset = useStore((s) => s.dataset);
  const pendingPick = usePendingLoad((s) => !!s.pending);
  // Heat from tiles draws without rows: the start screen stands down as for a load.
  const tileHeat = useTileHeat((s) => s.on);
  // Watching the host's picture: the view is not empty, so no start screen over it.
  const watching = useVideoStore((s) => s.state === 'on');
  const tab = useRaceStore((s) => s.tab);
  const raceTab = tab === 'race';
  const matchTab = tab === 'match';
  const planTab = tab === 'plan';
  const vehicleTab = tab === 'vehicle';
  const globeTab = tab === 'globe';
  // The tactics board opens on the game of the data loaded, while the board is still empty.
  useEffect(() => {
    if (!planTab) return;
    const preset = tacticsGameFor(useAutoLevel.getState().wanted?.game ?? null);
    const ps = usePlanStore.getState();
    if (preset && ps.plan.game !== preset && !ps.plan.figures.length && !ps.plan.arrows.length && useStore.getState().dataset) ps.setGame(preset);
  }, [planTab]);
  const raceCharts = useRaceStore((s) => s.view.charts);
  const sidebarHidden = useShell((s) => s.sidebarHidden);
  // The docks around the view (ui/docks), or the one side panel: the view, its engine and every panel stay mounted either way.
  const docks = useShell((s) => s.layout === 'docks');
  const page = useShell((s) => pageOf(s.page, tab));
  const pageHidden = useShell((s) => s.pageHidden);
  const asking = useAskShown((s) => s.shown);
  const moreOpen = useShell((s) => s.more[moreKey(tab, page)] ?? false);
  const clean = useShell((s) => s.clean);
  const sidebarTask = useShell((s) => taskOf(s.task, tab));
  const lang = useLang();
  const loading = useStore((s) => s.load.active);
  // First start, nothing loaded (DESIGN.md RA-2): only the start page, nothing technical around it; no page, no lens,
  // no rails, no transport. Opening anything brings them back: a level alone too, and a page asked for by name.
  const levelOpen = useStore((s) => !!s.level);
  const pageAsked = useShell((s) => s.pageAsked);
  const startEmpty = docks && (tab === 'heat' || tab === 'match') && !dataset && !levelOpen && !pageAsked && !pendingPick && !tileHeat && !watching && !loading;

  /**
   * The replay lives on the match tab: there the units play back as figures
   * (the replay mode) unless the heat of the picked matches is asked for, and
   * the heatmap tab only ever shows heat. The heat mode last used is kept, so
   * going back to the heat finds it as it was.
   */
  const lastHeat = useRef<ViewMode>('heat-simple');
  /** The heatmap tab's own mode, the figure overlay among them, kept while the match tab borrows the setting. */
  const heatTabMode = useRef<ViewMode>('heat-simple');
  // Browser shortcuts (Ctrl+S, Ctrl+P, F5...) don't fire while flying, and closing the tab with data loaded asks first.
  useEffect(() => guardBrowserKeys(), []);
  // Local usage statistics: off unless switched on (Settings, or this install's tools/local-data.json).
  // Its key listener goes first, so it knows a key opened what the shell's keys then open.
  useEffect(() => installUsage(), []);
  // The workspace kept and put back (FB12-R2): a reload or a restart loses nothing.
  useEffect(() => {
    if (!engine) return;
    const stop = startWorkspaceKeep(engine);
    void restoreWorkspace(engine);
    return stop;
  }, [engine]);
  // Crash, error and freeze reports (FB12-R3): every handler, once.
  useEffect(() => installCrashCapture(), []);
  // The shell's keys (palette, key sheet, side panel, workspaces), ahead of every other handler.
  useEffect(() => installShellKeys(), []);
  useEffect(() => watchFullPages(), []);
  // The label size on the document, so every kind of label over the view takes
  // it - units, events, objectives, the grid, place names, race and board labels
  // - and not only the units' own (`--label-scale` in the stylesheets).
  useEffect(() => {
    const apply = (v: number) => document.documentElement.style.setProperty('--label-scale', String(v));
    apply(useReplayStore.getState().labelScale);
    return useReplayStore.subscribe((s, prev) => {
      if (s.labelScale !== prev.labelScale) apply(s.labelScale);
    });
  }, []);
  useEffect(() => {
    if (mode !== 'team') lastHeat.current = mode;
    if (useRaceStore.getState().tab === 'heat') heatTabMode.current = mode;
  }, [mode]);
  useEffect(() => {
    // The figures need a person column: without one the Match tab opens on its heat.
    const st = useStore.getState();
    const figures = !st.dataset || !modeBlockedReason('team', datasetCapabilities(st.dataset));
    if (tab === 'match') {
      if (figures) enterReplay();
      else setMode(lastHeat.current);
    }
    else if (tab === 'heat') setMode(heatTabMode.current);
    // A level's painted buildings: solid in the replay (as chosen there), see-through over the heat.
    if (tab === 'match') applyBuildings(useReplayStore.getState().buildings === 'solid');
    else if (tab === 'heat') applyBuildings(false);
  }, [tab, setMode]);
  useAbilityHeatBack();
  useFigureOverlay();
  const matchView: MatchView = mode === 'team' ? 'replay' : 'heat';

  // Modes the loaded data cannot support are disabled rather than offered,
  // because the alternative is an empty viewport with no explanation.
  const capabilities = useMemo(() => datasetCapabilities(dataset), [dataset]);
  // A column split gives difference mode its two sides on data without groups.
  const split = useStore((s) => s.split);
  const columnSplit = useMemo(() => splitHasTwoSides(split, dataset), [split, dataset]);
  // Groups of the Compare window each in its colour (R3-7): the team heat's place says "By group" then.
  const byGroup = isEachSplit(split);
  const modeOptions = useMemo(
    () =>
      modes().map((m) => {
        const grouped = byGroup && m.value === 'heat-teams';
        const blocked = dataset ? modeBlockedReason(m.value, capabilities, m.value === 'heat-teams' ? grouped : columnSplit) : null;
        return {
          ...m,
          ...(grouped ? { label: t('app.mode.byGroup.label') } : {}),
          disabled: !!blocked,
          title: blocked ? t('app.mode.unavailable', { reason: blocked }) : grouped ? t('app.mode.byGroup.title') : m.title,
        };
      }),
    // `lang`: the labels are words, looked up again in a new language.
    [dataset, capabilities, columnSplit, byGroup, lang],
  );
  const figuresOption = modeOptions.find((m) => m.value === 'team');
  const showOptions = docks ? SHOW.map((v) => ({ ...modeOptions.find((m) => m.value === v)!, label: t(byGroup && v === 'heat-teams' ? 'docks.show.byGroup' : `docks.show.${v}`) })) : modeOptions;

  /**
   * Ask the host its real memory, once, at startup.
   *
   * Here rather than only in the resource panel, because the figure is what sizes
   * the fit check next to the Load button — and that is read long before anyone
   * opens the panel. Without this the first verdict a user sees is computed from
   * the browser's 8GiB cap, which on a large machine can be the difference between
   * "load every 6th row" and "loads fine".
   *
   * A null answer changes nothing: the store's initial detection already holds the
   * heuristic, and that stays correct for any static deployment, where there is no
   * server to ask.
   */
  useEffect(() => {
    let cancelled = false;
    const gpuHint = () => {
      const r = engine?.rendererInfo() ?? null;
      return r ? { gpuName: r.gpuName, maxTextureSize: r.maxTextureSize, maxBufferBytes: r.maxBufferBytes } : null;
    };
    // What this viewer holds, which a reading of the machine counts as taken.
    const stopLive = startLiveBudgets(gpuHint, () => {
      const ds = useStore.getState().dataset;
      return {
        // The viewport's own buffers (binning grid, pre-summed cells, the units' track stores) with the rows: they take what the rows leave of
        // the viewport's budget and give way to them, so they are not taken from the rows' budget (`gpuOther`), but every
        // other part's room on the card (`cardRoomBeside`) sees them.
        gpuRows: (engine?.live.gpuBytes ?? 0) + (engine?.live.heatBytes ?? 0),
        gpuOther: (engine?.live.levelBytes ?? 0) + figureSkinBytes() + figureShapeBytes() + poseStore.bytes,
        ram: ds ? residentColumns(ds).reduce((a, c) => a + c.bytes, 0) : 0,
      };
    });
    void probeHostMemory().then((host) => {
      if (cancelled || !host) return;
      useLiveMemory.setState({ host, at: Date.now() });
      // With the renderer's own limits when there is a renderer, and this is not
      // optional: passing null here re-derived the GPU ceiling from nothing and
      // wrote back the 2GB fallback, undoing the figure the resource panel had
      // already detected. It presented as a 2GB GPU budget refusing a load on a
      // machine with a large card — a race whose loser was whichever effect ran
      // second. Depending on `engine` makes the later run the better-informed one.
      const r = engine?.rendererInfo() ?? null;
      useStore.getState().setBudgets(
        detectBudgets(
          r
            ? {
                gpuName: r.gpuName,
                maxTextureSize: r.maxTextureSize,
                maxBufferBytes: r.maxBufferBytes,
              }
            : null,
          host,
        ),
      );
    });
    return () => {
      cancelled = true;
      stopLive();
    };
  }, [engine]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const e = new Engine(canvas);
    let cancelled = false;

    // Backend choice is overridable from the URL so a WebGPU problem can be
    // isolated from a rendering problem without editing code.
    const forced = new URLSearchParams(window.location.search).get('backend');
    const preference: BackendPreference =
      forced === 'webgl2' || forced === 'webgpu' || forced === 'native' ? forced : 'auto';

    // The runtime safety net (`Engine.recoverRenderer`): said in plain words, long enough to read.
    e.onRendererRecovered = (ok, from, to, reason) => {
      toast(t(ok ? (from === 'native' && to !== 'native' ? 'render.backend.recoveredNative' : 'render.backend.recovered') : 'render.backend.recoverFailed'), ok ? 'info' : 'bad', 12_000);
      // A GPU device lost, the viewport stalled or gone (FB12-R1/R3): reported with why.
      void reportProblem('gpu', ok ? 'warning' : 'error', `the ${from} renderer stopped; ${to === from ? 'it was started again' : to ? `${to} took over` : 'nothing could take over'}`, { name: 'RendererLost', message: reason });
    };
    if (dropOldMirror()) toast(t('heat.viewPanel.camera.mirrorDropped'), 'info', 25_000);
    setMemorySaid(() => toast(t('render.memory.refused'), 'info', 12_000));
    setCrashEngine(() => ({ gpu: e.live.gpuName ?? undefined, renderer: e.live.backend }));
    void e.init(preference).then(() => {
      if (cancelled) return;
      if (e.initError) {
        setFatal(e.initError);
        e.dispose();
        return;
      }
      e.start();
      setEngine(e);
      setShellEngine(e);
      setUsageEngine(e);
      setLiveEngine(e);
      // Levels' atlases as large as this renderer takes: the card's own room in the app, the browser's cap in a browser.
      modelLoader.atlasMax = atlasCeiling(inApp(), e.rendererInfo()?.maxTextureSize);
      if (import.meta.env.DEV || '__TAURI_INTERNALS__' in globalThis) {
        // Handle for the smoke test and console poking: dev, and the native app's probes.
        (window as unknown as Record<string, unknown>).__3dheat_engine = e;
        (window as unknown as Record<string, unknown>).__3dheat_engineLive = e.live;
      }
    });

    return () => {
      cancelled = true;
      e.dispose();
      setEngine(null);
      setShellEngine(null);
      setLiveEngine(null);
    };
  }, []);

  // The docks: Space tapped plays and pauses, held it stays "camera up".
  useEffect(() => {
    if (!engine || !docks) return;
    engine.camera.spaceTap = togglePlay;
    return () => void (engine.camera.spaceTap = null);
  }, [engine, docks]);

  // The view's keys (ui/viewShortcuts.ts): time, framing and camera views, the heat, the panel's sections, the session.
  useEffect(() => installViewKeys(engine, hintViewKeys), [engine]);
  // Following a unit, Shift and the wheel size the circle that shows it through walls.
  useEffect(() => (engine ? installSeeThroughWheel(engine, viewElement) : undefined), [engine]);

  return (
    <EngineContext.Provider value={engine}>
      <div className={`app${docks ? ' docks' : ''}${docks ? (pageHidden ? ' no-page' : '') : sidebarHidden ? ' no-sidebar' : ''}${clean ? ' clean' : ''}${startEmpty ? ' start-empty' : ''}${raceTab ? ' race' : ''}${matchTab ? ' match' : ''}${vehicleTab ? ' vehicle' : ''}${globeTab ? ' globe' : ''}${raceTab && !raceCharts ? ' no-charts' : ''}`}>
        {docks && <TopBar />}
        {docks && <Lens />}
        {docks && <Rail />}
        {docks && (
          <div className="dock-caption">
            <CrashNotices />
            <SoftwareRenderingNotice />
            <UpdateBanner />
            <AppUpdateBanner />
            <ShareStoppedLine />
            <PurposeLine />
            <Caption />
          </div>
        )}
        <aside className="sidebar" data-task={docks ? 'all' : sidebarTask} data-page={docks ? (asking ? 'ask' : page) : undefined} data-fold={docks && !moreOpen ? 'more' : undefined}>
          {docks ? (
            asking ? <AskPage /> : <PageHead />
          ) : (
            <>
              <Brand />
              <UpdateBanner />
              <AppUpdateBanner />
              <WorkspaceBar />
            </>
          )}
          {docks && !asking && <PageMore />}
          {/* The host's data loads on the tabs without a data panel too. */}
          {!docks && (raceTab || planTab || globeTab) && <SourceInWaiting />}

          {globeTab ? (
            <GlobePanel />
          ) : vehicleTab ? (
            <>
              {/* Empty (and so gone, app.css) unless the warning shows. */}
              <div className="sw-slot">
                <SoftwareRenderingWarning />
              </div>
              <TaskBar tab="vehicle" />
              <TaskGroup task="load">{!docks && <SourcePanel />}</TaskGroup>
              {/* Its own groups: Explore (the vehicle, the look, the filter) and Analyse (the tallies). */}
              <VehiclePanel />
              <TaskGroup task="present">
                <CameraPanel />
              </TaskGroup>
            </>
          ) : planTab ? (
            <TacticsPanel
              load={
                <>
                  {!docks && <LevelPanel />}
                  <LayoutReference />
                </>
              }
              present={
                <>
                  {/* The map slice in every tab (user test 2026-12-12, H7). */}
                  <SlicePanel />
                  <CameraPanel />
                </>
              }
            />
          ) : raceTab ? (
            <>
              <TaskBar tab="race" />
              <TaskGroup task="load">
                <RacePanel part="load" />
                {!docks && <LevelPanel />}
              </TaskGroup>
              <TaskGroup task="analyse">
                <RacePanel part="analyse" />
              </TaskGroup>
              <TaskGroup task="present">
                <RacePanel part="present" />
                <SlicePanel />
                <CameraPanel />
              </TaskGroup>
            </>
          ) : matchTab ? (
            <>
              <div style={{ padding: '12px 16px 0' }}>
                <SoftwareRenderingWarning />
                {docks ? (
                  <Movable id="bar.heatModes">
                    {/* One bar of choices: the players or a heat of them (ui/docks/Lens.tsx). */}
                    <Segmented value={mode} options={showOptions} onChange={(v) => (v === 'team' ? enterReplay() : setMode(v))} />
                    <HeatDisplayBar />
                  </Movable>
                ) : (
                <Movable id="bar.matchView">
                <Segmented<MatchView>
                  value={matchView}
                  options={[
                    {
                      value: 'replay',
                      label: t('app.matchView.replay'),
                      // As the heat tab's figure overlay: unavailable, and why, when the data cannot support it.
                      title: figuresOption?.disabled ? figuresOption.title : t('app.matchView.replayTitle'),
                      disabled: figuresOption?.disabled,
                    },
                    { value: 'heat', label: t('app.matchView.heat'), title: t('app.matchView.heatTitle') },
                  ]}
                  onChange={(v) => (v === 'replay' ? enterReplay() : setMode(lastHeat.current))}
                />
                </Movable>
                )}
                {!docks && matchView === 'heat' && (
                  <Movable id="bar.heatModes">
                  <div style={{ marginTop: 8 }}>
                    <Segmented value={mode} options={modeOptions.filter((m) => m.value !== 'team')} onChange={setMode} />
                    <HeatDisplayBar />
                  </div>
                  </Movable>
                )}
                {/* Rounds (CS2) are picked over the time bar (ui/match/Rounds.tsx), the matches themselves below. */}
                <Movable id="bar.matches">
                  {dataset && !(matchView === 'replay' && sessionsAreRounds(dataset)) && !matchesAreSessions(dataset) && <SessionPicker />}
                </Movable>
              </div>
              <TaskBar tab="match" />
              {/* Grouped by task (ui/shell/Shell.tsx); the level first: it is loaded before the data. */}
              <TaskGroup task="load">
                <Staged>
                  {!docks && <LevelPanel />}
                  {!docks && !dataset && <SourcePanel />}
                  <MatchPicker />
                  <SeriesPanel />
                  <GameOverview />
                  {!docks && dataset && <SourcePanel />}
                </Staged>
              </TaskGroup>
              <TaskGroup task="explore">
                {/* One panel a frame as the tab opens (`Staged`): each its own child, so each takes its own turn. */}
                <Staged first={0}>
                  {matchView === 'replay' && <ReplayPanel />}
                  {matchView !== 'replay' && <HeatPanel />}
                  <ObjectivesPanel />
                  {matchView === 'replay' && <TeamPanel />}
                  <MatchPanel />
                  <FilterPanel />
                  <NearMissPanel />
                  <SlicePanel />
                </Staged>
              </TaskGroup>
              <TaskGroup task="compare">
                <Staged first={0}>
                  <VolumePanel />
                  <InsightsPanel />
                  <MapCheckPanel />
                  <TeamDebriefPanel />
                  <SuspicionPanel />
                </Staged>
              </TaskGroup>
              <TaskGroup task="present">
                <Staged first={0}>
                  <ViewsPanel />
                  <NotesPanel />
                  <CameraPanel />
                </Staged>
              </TaskGroup>
            </>
          ) : (
          <>
          <div style={{ padding: '12px 16px' }}>
            {/*
              Before the controls, not filed under diagnostics: a CPU rasteriser
              is experienced as the viewer being broken, so the explanation has
              to be where the user already is.
            */}
            <SoftwareRenderingWarning />
            <Movable id="bar.heatModes">
              <Segmented value={mode} options={showOptions} onChange={setMode} />
              <HeatDisplayBar />
            </Movable>
            {/* What the difference sets against what: where Difference is picked, not under Compare alone. */}
            <Movable id="bar.difference">
              <DifferenceBar />
            </Movable>
            {/*
              Above everything, and outside the team panel: the session decides
              what counts as one continuous track, so it changes what the viewer
              is showing rather than how it looks. Renders nothing when the data
              has no session column.
            */}
            <Movable id="bar.matches">
              <SessionPicker />
            </Movable>
            {dataset && !capabilities.canTimeline && (
              <div className="hint" style={{ marginTop: 8, color: 'var(--warm)' }}>
                {t('app.hint.noTime')}
              </div>
            )}
          </div>

          <TaskBar tab="heat" />
          {/*
            Grouped by task (ui/shell/Shell.tsx). The data first: it is what a
            first session comes with, and a level from the levels folder follows
            it by itself. The developer tools (test data) last, under More, and
            only when turned on (DevToolsPanel).
          */}
          <TaskGroup task="load">
            {!docks && <SourcePanel />}
            {!docks && <LevelPanel />}
            <ExtractorsPanel />
            <More id="heat.load">
              <LeanOverlayPanel />
              <DevToolsPanel />
            </More>
          </TaskGroup>
          <TaskGroup task="explore">
            {mode === 'heat-lines' && <LinePanel />}
            {mode === 'team' ? (
              <>
                <OverlayPanel />
                <TeamPanel />
              </>
            ) : (
              <HeatPanel />
            )}
            <TeamsList />
            <EntityPanel />
            <FilterPanel />
            <NearMissPanel />
            <SlicePanel />
          </TaskGroup>
          <TaskGroup task="compare">
            <SplitPanel />
            <VolumePanel />
            <InsightsPanel />
            <MapCheckPanel />
            <MassPanel />
            <MeasurePanel />
          </TaskGroup>
          <TaskGroup task="present">
            <ViewsPanel />
            <NotesPanel />
            <PathPanel />
            <CameraPanel />
            <More id="heat.present">
              <PerfPanel />
            </More>
          </TaskGroup>
          </>
          )}
        </aside>
        {docks && <DockStrip />}
        {/* What is loaded, the map and the memory: one window on every tab (ui/docks/homes.ts), its panels always there behind it. */}
        {docks && (
          <DataWindow>
            <SourcePanel />
            <LevelPanel />
          </DataWindow>
        )}

        <div
          className="stage"
          onDragOver={(e) => {
            if (!planTab) e.preventDefault();
          }}
          onDrop={(e) => {
            if (planTab) return;
            if (globeTab) {
              // A file of coordinates dropped on the globe is its heat; a recording is loaded as everywhere, and shown on it.
              e.preventDefault();
              const f = e.dataTransfer.files[0];
              if (f && isGlobeFile(f.name)) void loadHeatFile(f);
              else if (f) void dropData(e.dataTransfer).then(() => returnWhenLoaded());
              return;
            }
            if (!raceTab && !matchTab && !vehicleTab) {
              // The heatmap: to the Source panel, as if picked there (ui/panels/OpenData.tsx).
              e.preventDefault();
              void dropData(e.dataTransfer);
              return;
            }
            if (matchTab || vehicleTab) {
              e.preventDefault();
              // Nothing loaded on Match: the tables go to the Source panel as on the start screen,
              // which reads the match documents beside them too.
              if (matchTab && !useStore.getState().dataset) {
                void loadObjectiveFiles(Array.from(e.dataTransfer.files));
                void dropData(e.dataTransfer);
                return;
              }
              const files = Array.from(e.dataTransfer.files);
              notePick('drop', files.map((f) => f.name));
              void useMatchStore.getState().load(files);
              // The battles' capture zones over time, dropped with them.
              void loadObjectiveFiles(files);
              return;
            }
            if (!raceTab) return;
            e.preventDefault();
            // Folders too: the car's name is in the lap library's folders.
            void filesFromDataTransfer(e.dataTransfer).then((files) =>
              loadLapFiles(files, () => engine?.frameDataset(true)),
            );
          }}
        >
          {globeTab && <GlobeView />}
          <canvas
            ref={canvasRef}
            tabIndex={0}
            onDoubleClick={() => {
              if (planTab) usePlanStore.getState().finish();
            }}
          />
          {fatal ? (
            <div className="fatal">
              <strong>{t('app.fatal')}</strong>
              <pre>{fatal}</pre>
            </div>
          ) : (
            <>
              {globeTab ? null : vehicleTab ? <VehicleOverlay /> : planTab ? (
                <>
                  <ObjectiveLabels />
                  <BoardLabels />
                </>
              ) : raceTab ? (
                <>
                  <RaceLabels />
                  <RaceWheelLabels />
                  <RaceHud />
                  <RaceEmpty />
                  {docks && <RaceKey />}
                </>
              ) : (
                <>
              <ObjectiveLabels />
              <ManeuverLabels />
              <HeatLabels />
              <ReplayOverlay />
              {/* In the docks the row above the view says it (ui/docks/Caption.tsx). */}
              {!docks && <EffectScopeNote />}
              <HandoverNote />
              <NotDrawnNote />
              <WorkedOutNote />
              <CasterCinema />
              <FindingOverlay />
              <ReplayExtras />
              <HitMarkTip />
              <VolumeSigns />
              <StatsOverlay />
              <SpeedOverlay />
              <HeatLegend />
              <InspectHud />
              <NotesLayer />
              {/* Nothing loaded: open real data (ui/panels/OpenData.tsx); a pick waiting: load it (LoadCard.tsx). */}
              {!dataset && !pendingPick && !tileHeat && !watching && <StartScreen />}
              <LoadCard />
              <AutoLevelChip />
              <LiveCard />
              <TileHeatStatus />
              <OverlayBuildStatus />
                </>
              )}
              <DashboardWindow />
              <AskWindow />
              <HelpPanel />
              {!globeTab && <WorldOverlay />}
              {!globeTab && <WorldCredits />}
              <SessionLayer />
              {/* What of the picture is still on its way, in one line (load/register.ts); figures that failed say it there too. */}
              <LoadLine />
              {!globeTab && !docks && <QuickBar />}
              {!globeTab && <MarkBar />}
              {!globeTab && <SpeedFlash />}
              {!globeTab && <ProjectionBadge />}
              <ToastHost />
              {docks && <CloseCue />}
              {docks && <GhostRound />}
              {docks && <AreaTag />}
              {!globeTab && !raceTab && <AreaBar />}
              {!globeTab && !raceTab && <PairBar />}
              {docks && <CutBar />}
              {docks && <FollowChip />}
              {docks && !raceTab && <PickedHost />}
              <RestoredBar />
              <ContentWatchHost />
              {!globeTab && <ViewHint />}
            </>
          )}
        </div>

        <CommandPalette />
        <RadialWheel engine={engine} />
        <ShortcutSheet />
        <GamesPage />
        <WelcomeHost />
        <OpeningHost />
        <FolderDialog />
        <LibraryView />
        {docks && <SettingsPage />}
        <ReportsHost />
        {/* After the windows that ask: a later one lies over an earlier one. */}
        <ConfirmHost />
        <LevelsFolderHost />
        <UsageHost />
        <CrashHost notices={!docks} />
        <div className="timeline-bar">{vehicleTab ? null : globeTab ? <GlobeCharts /> : planTab ? <>{docks && <TravelCharts />}<BoardBar charts={docks} /></> : raceTab ? <RaceBar /> : <>{docks && <ChartsBar />}<Timeline rows={docks ? <Transport /> : undefined} /></>}</div>
      </div>
    </EngineContext.Provider>
  );
}

/**
 * The camera readout and the pick card, top left of the view: the corner the
 * other overlays leave free, and stacked so the card never covers the readout.
 */
function InspectHud() {
  const showCamera = useCameraShown();
  // Not over the start screen: coordinates of nothing are noise on a first look.
  const something = useStore((s) => !!s.dataset || !!s.level);
  return (
    <div className="inspect-hud">
      {showCamera && something && <CameraReadout />}
      <UnitCard />
      <DamageWindow />
      <SalvoWindow />
      <PickCard />
      <BreakdownWindow />
      <VersusWindow />
      <MassWindow />
    </div>
  );
}

function RaceEmpty() {
  const laps = useRaceStore((s) => s.laps.length);
  if (laps > 0) return null;
  return (
    <div className="empty-state">
      <h2>{t('app.empty.race.title')}</h2>
      <div>{t('app.empty.race.hint')}</div>
    </div>
  );
}
