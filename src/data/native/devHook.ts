/**
 * `window.__heat3dNative`, in the native app only: what its smoke run and
 * benchmarks drive (`native/tools/smoke-shell.mjs`).
 *
 *   hello()                 the core's version, threads, memory and requests served
 *   loadFiles(files)        a load of picked files, mapped automatically (or for a purpose of the load card), shown
 *   echo(bytes)             one reply of `bytes` from the core: the transfer rate
 *   chunks(paths, roles)    the engine's chunk layout built by the core, then read over
 *   buildStats()            timings of the last dataset the core built (`nativeBuild`)
 *   uploading()             whether rows are still on their way to the GPU
 *   play(on)                the timeline playing or not
 *   parity(files, mapping)  the same load built by the core and by the page, every column compared
 *   budget(gpu?)            the budgets, the live reading and the rows on the GPU; with `gpu`, that GPU budget chosen
 *   insights(stopMs?)       "Find what stands out" over the loaded rows, as its button runs it, stopped after `stopMs`;
 *                           for `native/tools/probe-native-search.mjs`
 *   store()                 the app's state store, for probes that set a view up (`native/tools/probe-native-viewport.mjs`)
 *   replayStore()           the replay's store (ranges, labels), for the same
 *   units()                 the loaded data's units (key, vehicles, tracks, spans), for a probe to follow one
 *   models()                the unit models: catalogue variants installed, models asked for and in place
 *   skins(budget?, game?, packed?)  pack models' atlases (ready, of them `packed`, `smaller`, coming, MB); with `budget`
 *                           that atlas budget in bytes (null: the room on the card), with `game` the pack every
 *                           recording's units are drawn from ("Unit models"), with `packed` compression on or off
 *   terrainLevel(name, index, bin)  a tiled terrain's level from its index text and .bin bytes (the probe's made-up one)
 *   heatTiles(query, place) heat from the core's tile pyramid instead of rows (Stage 6), null stops; then
 *   heatTileStats()         the pyramid, bytes and tiles received, time to the first tile
 *   hits()                  the vehicle-hit analysis's module: load hits, read its state, change its view
 *   teamSides()             the sides' line-up module (`lineUpSides`, `withTeamSides`), for `tools/check-figure-flicker.mjs`
 *   levels()                the levels folder's levels and the level's detail (`catalogItems`, `loadCatalogLevel`,
 *                           `useLevelDetail`, `useLevelSurfaces`), for a probe to load one and read its surface maps
 */

import { call, coreEndpoint } from './core';
import { nativeRefs } from './files';
import { ChunkPart } from './gen/heat3d/v1/heat3d_pb';
import type { TilePlacement } from '../../render/heatTiles/lod';
import { HeatTileSource } from '../../render/heatTiles/source';
import { heatTileTransport, type HeatTileQueryInit } from '../../render/heatTiles/transport';

export function installNativeHook(): void {
  const at = coreEndpoint();
  type TileEngine = { setHeatTiles(s: HeatTileSource | null): void; heatTiles(): HeatTileSource | null; invalidate(n?: number): void };
  const engine = () => (globalThis as unknown as { __3dheat_engine?: TileEngine }).__3dheat_engine;
  const hook = {
    async heatTiles(query: HeatTileQueryInit | null, place: TilePlacement = { sx: 1, sz: 1, ground: 0 }) {
      const e = engine();
      if (!e) return false;
      e.heatTiles()?.dispose();
      if (!query) {
        e.setHeatTiles(null);
        return true;
      }
      const src = new HeatTileSource(heatTileTransport(await at, query), place, {}, () => e.invalidate(1));
      e.setHeatTiles(src);
      src.start();
      return true;
    },

    heatTileStats() {
      const src = engine()?.heatTiles();
      return src ? { info: src.info, ...src.stats, cached: src.cachedTiles(), version: src.version } : null;
    },

    async endpoint() {
      return (await at).url;
    },

    async hello() {
      const r = await call(await at, { case: 'hello', value: { client: '3dheat-web' } }, 'helloReply');
      return {
        core: r.body.core,
        version: r.body.coreVersion,
        threads: r.body.threads,
        memoryBytes: Number(r.body.memoryBytes),
        // What the core's datasets hold now (shared with this window or not).
        heldBytes: Number(r.body.heldBytes ?? 0),
        served: Object.fromEntries(Object.entries(r.body.served).map(([k, v]) => [k, Number(v)])),
      };
    },

    async tokens(files: File[]) {
      return nativeRefs(files);
    },

    /** `mapping` overrides what the automatic mapping chose (`ColumnMapping` fields). */
    async loadFiles(files: File[], stride = 1, mapping?: Record<string, unknown>, show = true, purpose?: 'kills' | 'moves') {
      const { loader } = await import('../loader');
      const { autoMap } = await import('../automap');
      const { useStore } = await import('../../state/store');
      const t0 = performance.now();
      const preview = await loader.preview(files[0]);
      const guessed = autoMap({
        columns: preview.columns,
        rows: preview.rows,
        numeric: preview.numeric,
        logicalTypes: preview.logicalTypes,
        hints: preview.hints,
        constant: preview.constant,
        fileCount: files.length,
      });
      if (mapping) Object.assign(guessed, mapping);
      if (purpose) {
        // As the load card's "What do you want to see?" makes it (`SourcePanel`'s `mappingFor`).
        const { eventColumnOf, purposeMapping } = await import('../purpose');
        const col = eventColumnOf(preview.columns);
        const sampled = col && preview.format === 'parquet' ? ((await loader.profile(files[0]).catch(() => [])).find((c) => c.name === col)?.values ?? []).map((v) => v.value) : [];
        const m = purposeMapping(purpose, guessed, preview.columns, sampled, preview.format === 'parquet');
        if (m) Object.assign(guessed, m);
      }
      const size = await loader.measure(files);
      const t1 = performance.now();
      const dataset = await loader.ingest(files, guessed, preview.columns, `native (${files.length})`, stride, size.rows);
      const t2 = performance.now();
      if (show) {
        const { prepareUnits } = await import('../../ui/replay/units');
        await prepareUnits(dataset);
        // As the source panel's load: the outcome and the sides between frames, not in `setDataset`'s frame.
        const { deriveOutcomeSliced } = await import('../outcome');
        const { lineUpSidesSliced } = await import('../teamSides');
        await deriveOutcomeSliced(dataset);
        await lineUpSidesSliced(dataset);
        useStore.getState().setDataset(dataset);
        (await import('../../session/dataRefs')).noteDataFiles(files);
      }
      return { rows: dataset.count, people: dataset.personLabels.length, groups: dataset.teamLabels.length, previewMs: t1 - t0, ingestMs: t2 - t1 };
    },

    async buildStats() {
      const { nativeBuildStats } = await import('./build');
      return nativeBuildStats.last;
    },

    uploading() {
      const eng = (globalThis as unknown as { __3dheat_engine?: { renderer?: { dataPending?: boolean } } }).__3dheat_engine;
      return !!eng?.renderer?.dataPending;
    },

    async budget(gpu?: number) {
      const { useStore } = await import('../../state/store');
      const { useLiveMemory } = await import('../liveBudget');
      if (typeof gpu === 'number') useStore.getState().setBudgets({ ...useStore.getState().budgets, gpu });
      const b = useStore.getState().budgets;
      const l = (globalThis as unknown as { __3dheat_engineLive?: { gpuBytes: number; residentRows: number; droppedRows: number } }).__3dheat_engineLive;
      return {
        gpu: b.gpu,
        gpuMax: b.gpuMax,
        gpuCeiling: b.gpuCeiling,
        gpuLive: b.gpuLive ?? null,
        ram: b.ram,
        gpuSource: b.gpuSource,
        ramSource: b.ramSource,
        host: useLiveMemory.getState().host,
        at: useLiveMemory.getState().at,
        gpuBytes: l?.gpuBytes ?? 0,
        residentRows: l?.residentRows ?? 0,
        droppedRows: l?.droppedRows ?? 0,
      };
    },

    async insights(stopMs?: number) {
      const [{ runInsights }, { useStore }, { FULL_SCOPE }] = await Promise.all([import('../../insights/run'), import('../../state/store'), import('../../volumes/stats')]);
      const { dataset, level } = useStore.getState();
      if (!dataset) return null;
      const steps = async () => (await hook.hello()).served.search ?? 0;
      const from = await steps();
      const stop = new AbortController();
      if (stopMs !== undefined) setTimeout(() => stop.abort(), stopMs);
      const t0 = performance.now();
      let first = 0;
      const pick = { filters: [], session: -1 };
      const report = await runInsights(dataset, FULL_SCOPE, level, { pick, signal: stop.signal, onPartial: () => (first ||= performance.now() - t0) }).catch((e: Error) => e.name);
      const ms = performance.now() - t0;
      return { report, ms, first, coreSteps: (await steps()) - from, pageRows: dataset.count, rows: dataset.native?.rows ?? dataset.count };
    },

    async store() {
      return (await import('../../state/store')).useStore;
    },

    async units() {
      const { unitsOf } = await import('../../ui/replay/units');
      const d = (await import('../../state/store')).useStore.getState().dataset;
      return d ? unitsOf(d).units.map((u) => ({ key: u.key, vehicle: u.vehicle, vehicles: u.vehicles, persons: u.persons, spans: u.spans })) : [];
    },

    async models() {
      const { CATALOG, figurePackReady } = await import('../../figures/catalog');
      const { builtFiguresState, packModelsState } = await import('../../figures/packModels');
      const installed = await figurePackReady;
      const { figureCacheState } = await import('../../figures/meshBudget');
      return { installed, variants: Object.keys(CATALOG).filter((n) => n.includes('@model:')), ...packModelsState(), built: builtFiguresState(), cache: figureCacheState() };
    },

    async skins(budget?: number | null, game?: string, packed?: boolean) {
      const { figureSkinsState, setFigureSkinBudget, setSkinPacking } = await import('../../render/figureSkins');
      if (budget !== undefined) setFigureSkinBudget(budget);
      if (packed !== undefined) setSkinPacking(packed);
      if (game) {
        const { useModelChoice, OTHER_DATA } = await import('../../figures/modelChoice');
        useModelChoice.getState().set(OTHER_DATA, game);
      }
      return figureSkinsState();
    },

    async replayStore() {
      return (await import('../../state/replayStore')).useReplayStore;
    },

    /** A tiled terrain's level from its index (JSON text) and `.bin` bytes, as a picked pack opens. */
    async terrainLevel(name: string, indexText: string, bin: ArrayBuffer) {
      const { openTerrainLevel } = await import('../../ui/panels/terrainLevel');
      const { blobReader } = await import('../../world/terrainFormat');
      return openTerrainLevel(name, indexText, blobReader(new Blob([bin])));
    },

    async play(on: boolean) {
      const { useStore } = await import('../../state/store');
      useStore.getState().patchTimeline({ playing: on });
    },

    /** Builds `files` both ways and names what differs (`describeBuilt`); empty when nothing does. */
    async parity(files: File[], mapping: Record<string, unknown>) {
      const { loader } = await import('../loader');
      const { emptyColumnMapping } = await import('../../state/types');
      const { describeBuilt } = await import('./build');
      const m = { ...emptyColumnMapping(), ...mapping } as import('../../state/types').ColumnMapping;
      const was = localStorage.getItem('heat3d.nativeBuild');
      const build = async (how: 'on' | 'off') => {
        localStorage.setItem('heat3d.nativeBuild', how);
        const ds = await loader.ingest(files, m, [], 'parity', 1, 0);
        return { native: !!ds.native, d: JSON.parse(JSON.stringify(describeBuilt(ds, []))) as Record<string, unknown> };
      };
      try {
        const core = await build('on');
        const page = await build('off');
        const differs = Object.keys(page.d).filter((k) => k !== 'failed' && JSON.stringify(page.d[k]) !== JSON.stringify(core.d[k]));
        return { coreBuilt: core.native, rows: core.d.count, differs };
      } finally {
        if (was === null) localStorage.removeItem('heat3d.nativeBuild');
        else localStorage.setItem('heat3d.nativeBuild', was);
      }
    },

    async echo(bytes: number) {
      const r = await call(await at, { case: 'echo', value: { payloadBytes: BigInt(bytes) } }, 'echo');
      return { bytes: r.frame.byteLength, ms: r.ms, gbPerS: r.frame.byteLength / 1e9 / (r.ms / 1e3) };
    },

    /** The same bytes through WebView2 shared memory (Windows): the fastest path the app has. */
    async sharedEcho(bytes: number) {
      const w = globalThis as unknown as {
        chrome?: { webview?: { addEventListener(t: string, f: (e: { additionalData: { heat3d?: string; id?: number }; getBuffer(): ArrayBuffer }) => void): void; releaseBuffer(b: ArrayBuffer): void } };
        __TAURI_INTERNALS__?: { invoke(cmd: string, args: unknown): Promise<unknown> };
      };
      const wv = w.chrome?.webview;
      if (!wv || !w.__TAURI_INTERNALS__) return null;
      const id = Math.floor(Math.random() * 1e9);
      const t0 = performance.now();
      const got = new Promise<number>((resolve) =>
        wv.addEventListener('sharedbufferreceived', (e) => {
          if (e.additionalData?.id !== id) return;
          const buf = e.getBuffer();
          const n = buf.byteLength;
          // Touch every page, as a reader would.
          const v = new Uint8Array(buf);
          let sum = 0;
          for (let i = 0; i < v.length; i += 4096) sum += v[i];
          wv.releaseBuffer(buf);
          resolve(n + (sum & 0));
        }),
      );
      await w.__TAURI_INTERNALS__.invoke('shared_echo', { bytes, id });
      const n = await got;
      const ms = performance.now() - t0;
      return { bytes: n, ms, gbPerS: n / 1e9 / (ms / 1e3) };
    },

    async chunks(paths: string[], roles: Record<string, string>) {
      const files = paths.map((p) => ({ source: { case: 'path' as const, value: p }, member: '' }));
      const t0 = performance.now();
      const set = await call(await at, { case: 'buildChunks', value: { files, timeScale: 1, ...roles } }, 'chunkSet');
      const t1 = performance.now();
      let bytes = 0;
      for (const c of set.body.chunks) {
        for (const part of [ChunkPart.POSITIONS, ChunkPart.TIMES]) {
          const r = await call(await at, { case: 'readChunk', value: { handle: set.body.handle, index: c.index, part } }, 'chunkData');
          bytes += Number(r.body.data?.length ?? 0);
        }
      }
      const t2 = performance.now();
      await call(await at, { case: 'closeDataset', value: { handle: set.body.handle } }, 'closed');
      return {
        rows: Number(set.body.rows),
        chunks: set.body.chunks.length,
        buildMs: t1 - t0,
        coreMs: set.body.timing?.totalMs,
        peakBytes: Number(set.body.peakMemoryBytes),
        transferBytes: bytes,
        transferMs: t2 - t1,
        gbPerS: bytes / 1e9 / ((t2 - t1) / 1e3),
      };
    },

    /** The vehicle-hit analysis's own module (`loadHits`, `useHitMass`, `patchHits`, ...), for `native/tools/probe-native-hits.mjs`. */
    hits() {
      return import('../../vehicle/mass/client');
    },

    /** Compare's group columns (`groupsRecipe`, `groupsSplit`, `pairOf`), for `tools/probe-capacity.mjs --modes groups`. */
    pair() {
      return import('../../versus/pair');
    },

    /** The sides' line-up (`TeamPanel`'s "line up sides"), for `tools/check-figure-flicker.mjs` to switch it as a person would. */
    teamSides() {
      return import('../teamSides');
    },

    /** A levels-folder level loaded and its detail set as a person would (`ui/panels/autoLevel.tsx`, `render/levelDetail.ts`). */
    async levels() {
      const [auto, detail, surfaces] = await Promise.all([
        import('../../ui/panels/autoLevel'),
        import('../../render/levelDetail'),
        import('../../ui/panels/levelSurfaces'),
      ]);
      return {
        catalogItems: auto.catalogItems,
        loadCatalogLevel: auto.loadCatalogLevel,
        useLevelDetail: detail.useLevelDetail,
        useLevelSurfaces: surfaces.useLevelSurfaces,
      };
    },
  };
  (globalThis as unknown as { __heat3dNative: typeof hook }).__heat3dNative = hook;
}
