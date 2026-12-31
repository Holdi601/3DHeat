import { createRoot } from 'react-dom/client';
import { noReactStacks } from './dev/reactStacks';
import { App } from './App';
import { startLanguage } from './i18n';
import { applyMotionVars } from './ui/motion';
import { applyTheme, useShell } from './ui/shell/shellStore';
import { useVersus } from './ui/versus/VersusPanel';
import { noteDataFiles } from './session/dataRefs';
import { noteOrigin } from './state/dataOrigin';
import { useStore } from './state/store';
import { Settle } from './state/settle';
import { liveSwap } from './live/liveData';
import { useInspectStore } from './state/inspectStore';
import { DEFAULT_SYNTH, generateSynthetic, type SynthOptions } from './data/synth';
import { VIEW_PRESETS } from './render/camera';
import { mixTeamColor, teamHeatColor } from './render/colors';
import { CURVE_PRESETS, evalCurve } from './state/curve';
import { installColumnDemand } from './data/columnStore';
import { installGroundFit } from './data/groundFitRun';
import { installMatchWarm } from './ui/replay/warmMatch';
import { installQuiet } from './extractors/quiet';
import './app.css';

// The columns on demand follow the view: read what it uses, evict what it does not (data/columnStore).
installColumnDemand(useStore);
// Each match's ground units against the 3D level: a match off by one height lifted onto it, and said (data/groundFit).
installGroundFit(useStore);
// The Match tab's events and marks, worked out between frames after a load (ui/replay/warmMatch).
installMatchWarm(useStore);
// The look for new maps keeps still while a match plays or a session is shared.
installQuiet();

// The app window's X asks first: the Library over the viewer closes, people or data make it ask (ui/shell/closeAsk).
if ('__TAURI_INTERNALS__' in window) void import('./ui/shell/closeAsk').then((m) => m.installCloseAsk());

// What the soak run drives and reads (tools/soak-app.mjs): the app, the dev server, or a page opened with `?soak`.
if (import.meta.env.DEV || '__TAURI_INTERNALS__' in window || /[?&]soak\b/.test(location.search)) void import('./soak/hook').then((m) => m.installSoakHook()).catch((e) => console.warn('soak hook:', e));

if (import.meta.env.DEV && !/[?&]reactStacks\b/.test(location.search)) noReactStacks();

const el = document.getElementById('root');
if (!el) throw new Error('#root missing');

if (import.meta.env.DEV) {
  // Handle for automated smoke tests and console poking. Dev only — the point is
  // to drive the app without going through the UI, including loading real files
  // through the real worker pipeline rather than a stubbed one.
  (window as unknown as Record<string, unknown>).__3dheat = {
    useStore,
    useInspectStore,
    useVersus,
    /**
     * The app's own instances of modules a probe drives (tools/smoke-analysis.mjs):
     * importing their URL from the page gets a second copy once the dev server has
     * versioned them, and its stores are not the app's.
     */
    modules: {
      'live/live': () => import('./live/live'),
      'session/liveFeed': () => import('./session/liveFeed'),
      'insights/run': () => import('./insights/run'),
      'influence/stateColumns': () => import('./influence/stateColumns'),
      'figures/meshBudget': () => import('./figures/meshBudget'),
      'data/fileHandles': () => import('./data/fileHandles'),
      'session/dataRefs': () => import('./session/dataRefs'),
      'session/room': () => import('./session/room'),
      'ui/docks/pages': () => import('./ui/docks/pages'),
      'ui/panels/OpenData': () => import('./ui/panels/OpenData'),
      'insights/store': () => import('./insights/store'),
      'insights/search': () => import('./insights/search'),
      'assistant/store': () => import('./assistant/store'),
      'insights/ai/settings': () => import('./insights/ai/settings'),
      'ui/insights/show': () => import('./ui/insights/show'),
      'insights/highlight': () => import('./insights/highlight'),
      'volumes/store': () => import('./volumes/store'),
      'state/matchSubset': () => import('./state/matchSubset'),
      'volumes/scope': () => import('./volumes/scope'),
      'load/register': () => import('./load/register'),
      'versus/pair': () => import('./versus/pair'),
      'state/replayStore': () => import('./state/replayStore'),
      'ui/replay/engagements': () => import('./ui/replay/engagements'),
      'render/volumeContours': () => import('./render/volumeContours'),
      'ui/insights/cinemaStore': () => import('./ui/insights/cinemaStore'),
      'ui/insights/Caster': () => import('./ui/insights/Caster'),
      'ui/teamTint': () => import('./ui/teamTint'),
      'insights/cast/moments': () => import('./insights/cast/moments'),
      'insights/cast/source': () => import('./insights/cast/source'),
      'match/matches': () => import('./match/matches'),
      'render/record': () => import('./render/record'),
      'data/loader': () => import('./data/loader'),
      'data/columnStore': () => import('./data/columnStore'),
      'data/native/shared': () => import('./data/native/shared'),
      'render/filterTables': () => import('./render/filterTables'),
      'state/levelLayoutsStore': () => import('./state/levelLayoutsStore'),
      'tactics/movemap/store': () => import('./tactics/movemap/store'),
      'state/spawnDisplayStore': () => import('./state/spawnDisplayStore'),
      'volumes/signs/store': () => import('./volumes/signs/store'),
      'volumes/signs/client': () => import('./volumes/signs/client'),
      'dashboards/client': () => import('./dashboards/client'),
      'dashboards/store': () => import('./dashboards/store'),
      'crash/reports': () => import('./crash/reports'),
      'ui/shell/shellStore': () => import('./ui/shell/shellStore'),
      'ui/shell/placement': () => import('./ui/shell/placement'),
      'ui/shell/openCommands': () => import('./ui/shell/openCommands'),
      'ui/shell/commands': () => import('./ui/shell/commands'),
      'ui/race/actions': () => import('./ui/race/actions'),
      'session/workspaceKeep': () => import('./session/workspaceKeep'),
      'notes/store': () => import('./notes/store'),
      'notes/export': () => import('./notes/export'),
      'notes/capture': () => import('./notes/capture'),
      'ui/notes/actions': () => import('./ui/notes/actions'),
      'ui/replay/units': () => import('./ui/replay/units'),
      'figures/catalog': () => import('./figures/catalog'),
      'figures/packModels': () => import('./figures/packModels'),
      'figures/residency': () => import('./figures/residency'),
      'render/gpuTracks/store': () => import('./render/gpuTracks/store'),
      'figures/unitcatalog': () => import('./figures/unitcatalog'),
      'figures/hitmarks': () => import('./figures/hitmarks'),
      'vehicle/hits': () => import('./vehicle/hits'),
      'data/groundFitRun': () => import('./data/groundFitRun'),
      'ui/heatInspect/jump': () => import('./ui/heatInspect/jump'),
      'teamwork/client': () => import('./teamwork/client'),
      'teamwork/floorNow': () => import('./teamwork/floorNow'),
      'teamwork/lines': () => import('./teamwork/lines'),
      'state/raceStore': () => import('./state/raceStore'),
      'render/figureSkins': () => import('./render/figureSkins'),
      'state/catalogSelection': () => import('./state/catalogSelection'),
      'figures/modelChoice': () => import('./figures/modelChoice'),
      'state/matchStore': () => import('./state/matchStore'),
      'state/vehicleStore': () => import('./state/vehicleStore'),
      'state/nearMissStore': () => import('./state/nearMissStore'),
      'nearmiss/model': () => import('./nearmiss/model'),
      'nearmiss/hitSpots': () => import('./nearmiss/hitSpots'),
      'ui/replay/bookmarks': () => import('./ui/replay/bookmarks'),
      'mass/client': () => import('./mass/client'),
      'mass/outcomeClient': () => import('./mass/outcomeClient'),
      'data/sourcePreview': () => import('./data/sourcePreview'),
      'data/automap': () => import('./data/automap'),
      'data/modelLoader': () => import('./data/modelLoader'),
      'tactics/missions': () => import('./tactics/missions'),
      'state/planStore': () => import('./state/planStore'),
      'globe/store': () => import('./globe/store'),
      'session/marks': () => import('./session/marks'),
      'state/debriefStore': () => import('./state/debriefStore'),
      'ui/panels/autoLevel': () => import('./ui/panels/autoLevel'),
      'session/sharedLevel': () => import('./session/sharedLevel'),
      'render/levelDetail': () => import('./render/levelDetail'),
      'ui/panels/levelSurfaces': () => import('./ui/panels/levelSurfaces'),
      'tactics/groundPath': () => import('./tactics/groundPath'),
      'tactics/plan': () => import('./tactics/plan'),
      'tactics/fire': () => import('./tactics/fire'),
      'tactics/scene': () => import('./tactics/scene'),
      'vehicle/mass/client': () => import('./vehicle/mass/client'),
      'vehicle/scene': () => import('./vehicle/scene'),
      'vehicle/plates': () => import('./vehicle/plates'),
      'figures/figurepack': () => import('./figures/figurepack'),
      'person/client': () => import('./person/client'),
      'state/purpose': () => import('./state/purpose'),
      'suspicion/client': () => import('./suspicion/client'),
    } as Record<string, () => Promise<unknown>>,
    generateSynthetic,
    DEFAULT_SYNTH,
    CURVE_PRESETS,
    VIEW_PRESETS,
    evalCurve,
    // The team palette, so a probe can compare what reached the screen against
    // what the palette says it should be rather than against a hand-copied hex
    // value. There are three implementations of this arithmetic — here, in WGSL
    // and in GLSL — and the only way to know the three agree is to check the two
    // on the GPU against this one.
    teamHeatColor,
    mixTeamColor,
    load: (rows: number) => {
      const made = generateSynthetic({ ...DEFAULT_SYNTH, rows });
      noteOrigin(made, { kind: 'made' });
      useStore.getState().setDataset(made);
    },
    /**
     * Test data through the ingest worker, as the developer tools' generator
     * makes it - the stable way for a test or a docs picture to get it, without
     * driving the developer tools' UI. Resolves to the row count.
     */
    async generate(rows: number, opts: Partial<Omit<SynthOptions, 'rows'>> = {}) {
      const { generatePerfData } = await import('./data/perfData');
      return (await generatePerfData({ ...opts, rows }))?.count ?? 0;
    },
    /** The developer tools on or off for this page (the setting, kept in this browser like the gear's). */
    devTools(on: boolean) {
      useShell.getState().setDevTools(on);
    },

    /** Fetch files the dev server is serving and ingest them for real. */
    async loadUrls(urls: string[], stride = 1) {
      const { loader } = await import('./data/loader');
      const { autoMap } = await import('./data/automap');
      const files: File[] = [];
      for (const url of urls) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
        const blob = await res.blob();
        files.push(new File([blob], url.split('/').pop() ?? 'data', { type: blob.type }));
      }
      const preview = await loader.preview(files[0]);
      const mapping = autoMap({
        columns: preview.columns,
        rows: preview.rows,
        numeric: preview.numeric,
        logicalTypes: preview.logicalTypes,
        hints: preview.hints,
        constant: preview.constant,
        fileCount: files.length,
      });
      const size = await loader.measure(files);
      const dataset = await loader.ingest(
        files,
        mapping,
        preview.columns,
        `smoke (${files.length})`,
        stride,
        size.rows,
      );
      const { prepareUnits } = await import('./ui/replay/units');
      await prepareUnits(dataset);
      useStore.getState().setDataset(dataset);
      noteDataFiles(files);
      return {
        rows: dataset.count,
        entities: dataset.personLabels.length,
        groups: dataset.teamLabels.length,
        hasTime: !!dataset.time,
        hasLifetime: !!dataset.lifetime,
        mapping: {
          x: mapping.x,
          y: mapping.y,
          z: mapping.z,
          time: mapping.time,
          person: mapping.personId,
          team: mapping.teamId,
          session: mapping.sessionId,
          look: mapping.lookMode,
          axes: mapping.axes,
          extra: mapping.extra,
        },
      };
    },
  };
}

// Deliberately not wrapped in StrictMode: its double-invoked effects would
// build and tear down the WebGL context and every GPU resource twice on mount,
// which for a dataset of this size is seconds of wasted upload. The language
// first - the browser's, or the one picked - so the first frame is in it.
void startLanguage()
  .catch(() => undefined)
  .then(() => {
    applyMotionVars();
    applyTheme();
    createRoot(el).render(
      <Settle store={useStore} same={liveSwap}>
        <App />
      </Settle>,
    );
  });
