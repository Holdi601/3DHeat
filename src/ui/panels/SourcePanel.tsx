import { connect } from '../../live/live';
import { noteLoadedFiles } from '../../suspicion/client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { autoMap } from '../../data/automap';
import {
  describeSelection,
  filesFromDataTransfer,
  filterDataFiles,
  totalBytes,
  type PickedFile,
} from '../../data/filePick';
import { pickData } from '../../data/fileHandles';
import { expandContainers, memberOf } from '../../data/container';
import { loadMatchesBeside } from '../../state/matchStore';
import { lookForSameMatches, originalsOf, shownLinks, useSameMatch, withSameMatches } from '../../state/sameMatch';
import type { Link } from '../../samematch/links';
import { loadLayoutFiles, noteLayoutModes } from '../../state/levelLayoutsStore';
import { noteR6Maps } from '../../data/r6Level';
import { noteFrostbiteMaps } from '../../data/frostbiteLevel';
import { loader, type LoaderProgress } from '../../data/loader';
import type { SelectionSize, SourcePreview } from '../../data/sourcePreview';
import { DELIMITERS } from '../../data/csv';
import { isElapsedAxis } from '../../data/automap';
import {
  checkFit,
  coreFootprint,
  estimateFootprint,
  estimateLoadSeconds,
  formatBytes,
  formatDuration,
} from '../../data/memory';
import { validateMapping } from '../../data/validate';
import { formatCount } from '../../data/synth';
import { useStore } from '../../state/store';
import { TIME_UNIT_LABELS, type ColumnMapping, type TimeUnit } from '../../state/types';
import { Check, Rich, Section, Select } from '../controls';
import { int, list, num, t } from '../../i18n';
import { prepareUnits } from '../replay/units';
import { lineUpSidesSliced } from '../../data/teamSides';
import { deriveOutcomeSliced } from '../../data/outcome';
import { addRoundNumbersSliced } from '../../match/roundNumbers';
import { NumberBox } from '../NumberBox';
import { SortControl } from '../sort/SortControl';
import { useSort, useSorted } from '../sort/useSort';
import { LoadPlan, type LoadPlanResult } from './LoadPlan';
import { SameMatchLines } from './SameMatch';
import { MemoryPanel } from './MemoryPanel';
import { recallChoice, rememberChoice, sourceKey } from '../../data/columnProfile';
import { activeClauses } from '../../data/rowFilter';
import { dataTaken, handPicked, noteDataFiles, useDataHandoff } from '../../session/dataRefs';
import { ClassicOnly, Home, HomeHead } from '../docks/Home';
import { usePurposeNow } from '../docks/PurposeLine';
import { HowMuch } from '../docks/HowMuch';
import { NO_PICK, usePickStatus, type PickStatus, type Way } from '../docks/partLines';
import { useSessionOpen } from '../../session/sessionOpen';
import { Icon } from '../shell/Icon';
import { useShell } from '../shell/shellStore';
import { DatasetSummary, WorkspaceActions } from './DatasetPanel';
import { DropKinds, openSessionFile, RecentSession } from './OpenData';
import { downloadSession } from '../../session/sessionFile';
import { SessionOpenReport } from '../session/SessionPanel';
import { useEngine } from '../EngineContext';
import { setPendingLoad, type PendingWhole } from '../../state/pendingLoad';
import { gameName, pickIdentity, tableIdentity, type PickIdentity } from '../../data/pickIdentity';
import { loadPickedLevel, noteWantedLevel } from './autoLevel';
import { inNativeApp } from '../../data/native/core';
import { startPickTileHeat, stopTileHeat, tilesPossible, useTileHeat } from '../../render/heatTiles/tileHeat';
import { effectiveGpuBudget } from '../../render/budget';
import { coreFitOf, wholeFitsOf } from '../../data/loadFit';
import { chosenMatches, countBy, matchUnits, NO_FILTER, orderMatches, passesFilter, wholeMatchesThatFit, type MatchUnit } from '../../data/wholeMatches';
import { dataKey, useMatchSubset } from '../../state/matchSubset';
import { showMatchChoice, SubsetLoadedLine, WholeMatchesField } from './WholeMatches';
import { eventColumnOf, isHitPurpose, purposeMapping, purposeOffers, type PurposeId } from '../../data/purpose';
import { usePurpose } from '../../state/purpose';
import { openHitPurpose } from './purposeActions';
import { PurposeSwitch } from './PurposeChoice';

const NO_COLUMNS: string[] = [];

/** Of the files as picked, those of `matches`: their containers, tables and the documents beside them. */
function besideOf(chosen: readonly PickedFile[], matches: readonly MatchUnit[]): File[] {
  const mine = new Set<File>();
  const ids = matches.map((u) => u.id);
  for (const u of matches) for (const t of u.tables) mine.add(memberOf(t.file)?.container ?? t.file);
  return chosen.map((p) => p.file).filter((f) => mine.has(f) || ids.some((id) => f.name === id || f.name.startsWith(`${id}.`)));
}

const delimiterOptions = (): Array<{ value: string; label: string }> => [
  { value: ',', label: t('heat.sourcePanel.delimiter.comma') },
  { value: ';', label: t('heat.sourcePanel.delimiter.semicolon') },
  { value: '\t', label: t('heat.sourcePanel.delimiter.tab') },
  { value: '|', label: t('heat.sourcePanel.delimiter.pipe') },
  { value: ' ', label: t('heat.sourcePanel.delimiter.space') },
];

/** A time unit as the menu names it. */
function timeUnitLabel(u: TimeUnit): string {
  switch (u) {
    case 'seconds':
      return t('heat.sourcePanel.timeUnit.seconds');
    case 'milliseconds':
      return t('heat.sourcePanel.timeUnit.milliseconds');
    case 'microseconds':
      return t('heat.sourcePanel.timeUnit.microseconds');
    case 'nanoseconds':
      return t('heat.sourcePanel.timeUnit.nanoseconds');
    case 'unix_seconds':
      return t('heat.sourcePanel.timeUnit.unixSeconds');
    case 'unix_milliseconds':
      return t('heat.sourcePanel.timeUnit.unixMilliseconds');
    case 'iso8601':
      return t('heat.sourcePanel.timeUnit.iso8601');
    default:
      return TIME_UNIT_LABELS[u as TimeUnit] ?? u;
  }
}

/**
 * File selection and column mapping.
 *
 * The mapping is guessed on preview and applied immediately, so the common case
 * is "select, Load, done". Every guess stays visible and overridable, because a
 * wrong axis or time unit is easy to spot on screen but impossible to fix
 * without these controls.
 */
export function SourcePanel() {
  const engine = useEngine();
  const setDataset = useStore((s) => s.setDataset);
  // Not the whole load state: its progress changes ten times a second while a
  // load runs, and the panel below it is hundreds of controls (`LoadProgress`).
  const loadActive = useStore((s) => s.load.active);
  const loadError = useStore((s) => s.load.error);
  const setLoad = useStore((s) => s.setLoad);

  const [picked, setPicked] = useState<PickedFile[]>([]);
  /** What the pick is, as its containers say: game, map, how many matches. */
  const [identity, setIdentity] = useState<PickIdentity | null>(null);
  /** The pick has been loaded: the load card stands down until the next one. */
  const [loadedPick, setLoadedPick] = useState(false);
  const [skipped, setSkipped] = useState<Array<{ name: string; reason: string }>>([]);
  const [preview, setPreview] = useState<SourcePreview | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [size, setSize] = useState<SelectionSize | null>(null);
  const budgets = useStore((s) => s.budgets);
  const [stride, setStride] = useState(1);
  const [strideTouched, setStrideTouched] = useState(false);
  const [hot, setHot] = useState(false);
  const [showSample, setShowSample] = useState(false);
  /** The pre-filter's expected rows and the kept text columns' label bytes (`LoadPlan`). */
  const [plan, setPlan] = useState<LoadPlanResult | null>(null);
  const dropRef = useRef<HTMLDivElement>(null);
  /** Files handed over to be loaded at once (a session file's data): loaded as soon as they can be. */
  const autoLoad = useRef(false);
  /** The pick is drawn from tiles (too many rows to load, or asked for): the load card stands down. */
  const [tiledPick, setTiledPick] = useState(false);
  const tileHeatOn = useTileHeat((s) => s.on && s.from === 'files');
  const tileSidesUnknown = useTileHeat((s) => s.sidesUnknown);
  /** Tiles were started for this pick once: not again by themselves after Stop. */
  const autoTiled = useRef(false);

  /** The files as picked (containers, match documents; recordings of one match as that match), for the match documents of the matches loaded. */
  const chosenRef = useRef<PickedFile[]>([]);
  /** The match documents were last read for some of the matches only. */
  const besideSubset = useRef(false);

  const patch = (p: Partial<ColumnMapping>) =>
    setMapping((m) => (m ? { ...m, ...p } : m));

  /** The mapping as Everything loads it (guessed, and what was kept last time): what a purpose starts from. */
  const baseRef = useRef<ColumnMapping | null>(null);
  /** The purpose the mapping was last made for. */
  const appliedFor = useRef<PurposeId | null>(null);
  /** The event column's values in the first file's sample, by file: what a purpose's pre-filter keeps. */
  const eventsRef = useRef<{ file: File | null; values: string[] }>({ file: null, values: [] });
  const sampledEvents = async (first: File, p: SourcePreview): Promise<string[]> => {
    if (eventsRef.current.file === first) return eventsRef.current.values;
    const col = eventColumnOf(p.columns);
    let values: string[] = [];
    if (col && p.format === 'parquet') values = ((await loader.profile(first).catch(() => [])).find((c) => c.name === col)?.values ?? []).map((v) => v.value);
    else if (col) {
      const ci = p.columns.indexOf(col);
      values = [...new Set(p.rows.map((r) => r[ci] ?? ''))];
    }
    eventsRef.current = { file: first, values };
    return values;
  };
  /** The mapping for purpose `id`: Everything's for a hit purpose (its own analysis loads the files), or when the files cannot give it. */
  const mappingFor = async (id: PurposeId, base: ColumnMapping, p: SourcePreview, first: File): Promise<ColumnMapping> => {
    if (id === 'everything' || isHitPurpose(id)) return base;
    const m = purposeMapping(id, base, p.columns, await sampledEvents(first, p), p.format === 'parquet');
    if (!m) {
      usePurpose.getState().set({ chosen: 'everything' });
      return base;
    }
    return m;
  };
  const chosenPurpose = usePurpose((s) => s.chosen);
  const shownPurpose = usePurpose((s) => s.shown);

  const accept = useCallback(
    async (given: PickedFile[], delimiter?: string, links: Link[] | null = null) => {
      // Recordings said to be one match stand as that match (docs/same-match.md); a newer pick meanwhile takes over.
      const chosen = await withSameMatches(given, links, (fraction) => setLoad({ active: true, label: t('sameMatch.joining'), fraction, rowsSoFar: 0, error: null }));
      if (!chosen) return;
      // A `.3dheat` container stands for its match's table (docs/container.md).
      const { files: raw, failed } = await expandContainers(chosen);
      chosenRef.current = chosen;
      besideSubset.current = false;
      // The battles' match documents and objectives with them, for the match tab and the level.
      void loadMatchesBeside(chosen.map((f) => f.file));
      // The suspicious-play check reads the matches' view sidecars from these.
      noteLoadedFiles(chosen.map((f) => f.file));
      // A level's `.layouts.json` picked with the data, and the modes the tables are played in, for its layout.
      void loadLayoutFiles(chosen.map((f) => f.file));
      void noteLayoutModes(chosen.map((f) => f.file));
      // The Siege maps they are on, for the level panel to offer the R6 tool's levels.
      void noteR6Maps(chosen.map((f) => f.file));
      // The Battlefield maps they are on (a `map` column), for the level panel to offer those levels.
      void noteFrostbiteMaps(chosen.map((f) => f.file));
      const { accepted, skipped: bad, levels } = filterDataFiles(raw);
      for (const name of failed) bad.push({ name, reason: t('data.filePick.notData') });
      setSkipped(bad);
      setPicked(accepted);
      setLoadedPick(false);
      setTiledPick(false);
      autoTiled.current = false;
      if (useTileHeat.getState().from === 'files') stopTileHeat();
      const who = pickIdentity(chosen, accepted);
      setIdentity(who);
      // Plain tables name their game and map only inside (hints, a `map` column): read from their footers.
      const more = who.gameId && who.map ? undefined : tableIdentity(accepted.map((f) => f.file));
      void more?.then((found) => {
        const gameId = who.gameId ?? found.gameId;
        const map = who.map ?? found.map;
        if (gameId !== who.gameId || map !== who.map) setIdentity((now) => (now === who ? { ...who, gameId, game: gameName(gameId), map } : now));
      });
      // The level the files are on, to load by itself once they are (`autoLevel.ts`).
      noteWantedLevel(who.gameId, who.map, more);
      // A level file picked with them is their level, in place of one found by itself (the first, if several).
      if (levels.length) void loadPickedLevel(levels[0].file);
      setPreview(null);
      setMapping(null);
      setSize(null);
      setPlan(null);
      setStride(1);
      setStrideTouched(false);
      useMatchSubset.getState().setMode('auto');
      if (accepted.length === 0) {
        setLoad({ active: false, label: '', fraction: null, error: bad.length && !levels.length ? t('heat.sourcePanel.noLoadable') : null });
        return;
      }
      setLoad({ active: true, label: t('heat.sourcePanel.readingSchema'), fraction: null, rowsSoFar: 0, error: null });
      try {
        // Schema comes from the first file — a folder of telemetry shares one.
        // Row counts come from every file, because deciding whether a selection
        // fits in memory needs the total, and a Parquet footer read is cheap.
        const p = await loader.preview(accepted[0].file, delimiter);
        setPreview(p);
        const guessed = autoMap({
          columns: p.columns,
          rows: p.rows,
          numeric: p.numeric,
          logicalTypes: p.logicalTypes,
          hints: p.hints,
          constant: p.constant,
          // The preview samples one file, so the mapping has to be told how many
          // are coming: a column holding one value per file — which region, which
          // test run — looks constant in that sample and would be dropped as
          // unfilterable, exactly when merging the files makes it worth having.
          fileCount: accepted.length,
        });
        // What was kept and pre-filtered for this kind of source last time (`LoadPlan`).
        const recalled = recallChoice(sourceKey(p.columns), p.columns);
        const base: ColumnMapping = {
          ...guessed,
          ...(recalled
            ? {
                extra: recalled.extra,
                ...(recalled.onDemand ? { onDemand: recalled.onDemand } : {}),
                extraNumeric: { ...guessed.extraNumeric, ...recalled.extraNumeric },
                rowFilter: recalled.rowFilter,
              }
            : {}),
          delimiter: p.delimiter,
        };
        baseRef.current = base;
        // Made for the purpose chosen on the load card (`data/purpose.ts`): only what that view needs.
        const purpose = usePurpose.getState().chosen;
        appliedFor.current = purpose;
        setMapping(await mappingFor(purpose, base, p, accepted[0].file));
        setLoad({ active: true, label: t('heat.sourcePanel.countingRows'), fraction: null, rowsSoFar: 0, error: null });
        setSize(await loader.measure(accepted.map((f) => f.file)));
        setLoad({ active: false, label: '', fraction: null, error: null });
        // Others among them that show one match, to be offered.
        void lookForSameMatches();
      } catch (err) {
        setLoad({
          active: false,
          label: '',
          fraction: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [setLoad],
  );

  // Files handed over from the session (the host's data) or a packed session file: as if picked here. Those handed over
  // while no panel was up (the race, tactics and globe tabs have none) are taken as this one comes up.
  useEffect(() => {
    const take = (s: ReturnType<typeof useDataHandoff.getState>) => {
      if (!s.files?.length) return;
      autoLoad.current = s.load;
      if (!s.load) dataTaken();
      void accept(s.picked ?? s.files.map((file) => ({ file, relativePath: file.name })), undefined, s.links);
    };
    const now = useDataHandoff.getState();
    if (now.taken !== now.nonce) take(now);
    return useDataHandoff.subscribe((s, prev) => {
      if (s.nonce !== prev.nonce) take(s);
    });
  }, [accept]);

  const pick = async (directory: boolean, multiple: boolean) => {
    autoLoad.current = false;
    const files = await pickData(directory, multiple);
    if (files.length > 0) await accept(files);
  };

  const rePreview = async (delimiter: string) => {
    patch({ delimiter });
    if (!picked.length || preview?.format !== 'csv') return;
    try {
      const p = await loader.preview(picked[0].file, delimiter);
      setPreview(p);
      setMapping({
        ...autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, fileCount: picked.length }),
        delimiter,
      });
    } catch {
      /* keep the previous preview; the separator is probably wrong */
    }
  };

  const doLoad = async () => {
    dataTaken();
    const purpose = usePurpose.getState().chosen;
    // A hit purpose: the files go to their analysis in the Vehicles tab, not into rows.
    if (isHitPurpose(purpose) && offers.some((o) => o.id === purpose && o.offered) && chosenRef.current.length) {
      const files = chosenRef.current.map((p) => p.file);
      dismissRef.current();
      await openHitPurpose(purpose, files);
      return;
    }
    if (!mapping || !preview || picked.length === 0) return;
    const onProgress = (p: LoaderProgress) =>
      setLoad({ active: true, label: p.label, fraction: p.fraction, rowsSoFar: p.rows });
    setLoad({ active: true, label: t('heat.sourcePanel.loading'), fraction: 0, rowsSoFar: 0, error: null });
    // A purpose's own choice is not the one to bring back for this kind of source next time.
    if (purpose === 'everything') rememberChoice(sourceKey(preview.columns), {
      extra: mapping.extra,
      ...(mapping.onDemand ? { onDemand: mapping.onDemand } : {}),
      extraNumeric: mapping.extraNumeric,
      rowFilter: mapping.rowFilter ?? [],
    });
    const filtering = activeClauses(mapping.rowFilter).length > 0;
    // Some of the matches, whole: their tables only, every row of them.
    const some = chosen && chosen.length < units.length ? chosen : null;
    const files = loadPicked.map((p) => p.file);
    if (!files.length) return;
    try {
      const ds = await loader.ingest(
        files,
        mapping,
        preview.columns,
        describeSelection(picked),
        loadStride,
        // Exact for Parquet, estimated for CSV; either way it lets the builder
        // allocate once instead of growing. Under a pre-filter only a count over
        // every file is exact enough: an estimate would read as a short load.
        filtering ? (plan?.exact && !chosen ? plan.rows : 0) : chosen ? chosenRows : (size?.rows ?? 0),
        onProgress,
      );
      // The unit index a few milliseconds a frame, before the first render would build it all at once.
      setLoad({ active: true, label: t('heat.sourcePanel.indexing'), fraction: null, rowsSoFar: ds.count, error: null });
      await prepareUnits(ds);
      // Each match's sides lined up a pass at a time, before the frame that shows the load (its outcome
      // columns first, as `setDataset` has them: done in the load's worker, else here, between frames).
      await deriveOutcomeSliced(ds);
      await lineUpSidesSliced(ds);
      await addRoundNumbersSliced(ds);
      // Rows instead of tiles: the rows draw the heat now.
      if (useTileHeat.getState().from === 'files') stopTileHeat();
      setTiledPick(false);
      setDataset(ds);
      // What the data is, by content, for the session and its file.
      const unread = new Set(ds.unread?.map((i) => files[i]));
      const read = files.filter((f) => !unread.has(f));
      noteDataFiles(read.flatMap(originalsOf), useSameMatch.getState().source, shownLinks(read), (some ?? units).filter((u) => !u.tables.every((p) => unread.has(p.file))).length || read.length);
      // The match documents of the matches loaded: the match tab and what sums matches up count those.
      if (some) {
        besideSubset.current = true;
        void loadMatchesBeside(besideOf(chosenRef.current, some));
      } else if (besideSubset.current) {
        besideSubset.current = false;
        void loadMatchesBeside(chosenRef.current.map((p) => p.file));
      }
      useMatchSubset.setState({
        loaded: some
          ? {
              loaded: some.length,
              total: units.length,
              ids: some.map((u) => u.id),
              order: choice.order,
              fitAtLoad: maxFit,
              allFiles: chosenRef.current.map((p) => p.file).filter((f) => !/\.(match\.json|objectives\.parquet)$/i.test(f.name)),
              key: dataKey(ds),
            }
          : null,
      });
      // Recordings the load started together (`recordingsAligned`) are watched together, not the busiest alone.
      if (ds.recordingsAligned) useStore.getState().patchTeam({ session: -1 });
      setLoad({ active: false, label: '', fraction: null, rowsSoFar: ds.count, error: null });
      setLoadedPick(true);
      usePurpose.getState().set({ shown: purpose });
    } catch (err) {
      setLoad({
        active: false,
        label: '',
        fraction: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // The same array while the preview is, so the selects keep their option lists.
  const columns = preview?.columns;
  const pickedFiles = useMemo(() => picked.map((p) => p.file), [picked]);
  const columnOptions = useMemo(() => (columns ?? []).map((c) => ({ value: c, label: c })), [columns]);
  const columnSort = useSort<string>(
    'source.columns',
    [
      { id: 'name', label: t('ui.sort.name'), key: (c) => c },
      { id: 'order', label: t('ui.sort.order'), key: null },
    ],
    'name',
  );
  const sortedColumns = useSorted(columns ?? NO_COLUMNS, columnSort);

  /**
   * Whether the native core builds this load: its rows then live in the core,
   * and only the page's thinned copy is held to the tab's wall (`checkFit`).
   */
  const [coreBuilt, setCoreBuilt] = useState(false);
  useEffect(() => {
    let live = true;
    // The last answer stands while the next is asked (a mapping edit), so the verdict does not flicker.
    if (!mapping || !pickedFiles.length || !loader.buildsInCore) setCoreBuilt(false);
    else
      void loader
        .buildsInCore(pickedFiles, mapping)
        .then((yes) => live && setCoreBuilt(yes))
        .catch(() => live && setCoreBuilt(false));
    return () => {
      live = false;
    };
  }, [pickedFiles, mapping]);
  // The page's copy of a core-built load (`ramCore`, `checkCoreFit` via `checkFit`), for `tables` of the pick's files.
  const coreFitAt = coreFitOf(coreBuilt, mapping, budgets);
  const coreFit = (rows: number, tables = picked.length) => coreFitAt(rows, tables);

  const validation = mapping ? validateMapping(mapping, preview) : null;
  const totalRows = size?.rows ?? 0;
  // What the pre-filter is expected to keep, which is what a stride then thins.
  const keptRows = mapping && activeClauses(mapping.rowFilter).length > 0 && plan ? plan.rows : totalRows;
  // Full-size fit, so the panel can propose a stride (or whole matches) before one is chosen.
  const fullFootprint = mapping && keptRows > 0 ? estimateFootprint(mapping, keptRows, picked.length, plan?.labels ?? 0, plan?.columns) : null;
  const fullCore = fullFootprint ? coreFit(fullFootprint.rows) : null;
  const fullFit = fullFootprint ? checkFit(fullFootprint, budgets, fullCore) : null;
  // What dropping columns has to save: against the machine for a core-built load, the tab otherwise.
  const fullNative = fullFootprint && fullCore && budgets.ramCore ? coreFootprint(fullFootprint, budgets, fullCore) : null;
  const excessBytes = fullNative
    ? Math.max(0, fullNative.coreBytes + fullNative.pageBytes - fullNative.budget)
    : fullFootprint
      ? Math.max(0, fullFootprint.peakBytes - budgets.ram)
      : 0;

  // Whole matches (`data/wholeMatches.ts`): some of the matches with every row, rather than every Nth row of all.
  const fitMode = useMatchSubset((s) => s.mode);
  const choice = useMatchSubset((s) => s.choice);
  const units = useMemo(() => (size ? matchUnits(picked, size.perFile, size.rows) : []), [picked, size]);
  const ordered = useMemo(() => orderMatches(units, choice), [units, choice]);
  const strideNeeded = fullFit?.verdict === 'too-big';
  // A pre-filter keeps about the same share of each match.
  const keepShare = totalRows > 0 ? keptRows / totalRows : 1;
  /** Whether matches of `rows` rows in `tables` tables fit: the same check, and budget, as everything else here. */
  const wholeFits = wholeFitsOf(mapping, budgets, coreFitAt, keepShare, plan ? plan.labels / Math.max(1, keptRows) : 0, plan?.columns);
  const wholeOffered = units.length > 1 && !!mapping;
  const maxFit = wholeOffered ? wholeMatchesThatFit(ordered, wholeFits) : 0;
  const wholeOn = wholeOffered && (fitMode === 'whole' || (fitMode === 'auto' && strideNeeded && maxFit > 0));
  const chosen: MatchUnit[] | null = wholeOn ? chosenMatches(ordered, choice, maxFit) : null;
  // Picking by hand starts from what newest first would load.
  const suggest =
    wholeOn && choice.order === 'hand'
      ? (() => {
          const newest = orderMatches(units, { ...choice, order: 'newest', balance: 'none' });
          return newest.slice(0, wholeMatchesThatFit(newest, wholeFits)).map((u) => u.id);
        })()
      : [];
  const loadPicked = chosen ? chosen.flatMap((u) => u.tables) : picked;
  const chosenRows = chosen ? chosen.reduce((n, u) => n + u.rows, 0) : totalRows;
  // Whole matches are loaded whole: no stride.
  const loadStride = chosen ? 1 : stride;
  const loadRows = Math.floor((chosen ? chosenRows * keepShare : keptRows) / Math.max(1, loadStride));
  // The file count matters to the estimate: merging more than one adds a
  // `Source file` column, four bytes a row that no mapping mentions.
  const footprint = mapping ? estimateFootprint(mapping, loadRows, loadPicked.length, plan ? (plan.labels * loadRows) / Math.max(1, keptRows) : 0, plan?.columns) : null;
  const loadCore = footprint ? coreFit(footprint.rows, loadPicked.length) : null;
  const fit = footprint ? checkFit(footprint, budgets, loadCore) : null;
  // A core-built load's memory, as the panel shows it: the core's rows and the page's copy, against the machine.
  const native = footprint && loadCore && budgets.ramCore ? coreFootprint(footprint, budgets, loadCore) : null;
  // What all of it needs against what it may take, as the whole-matches choice says it.
  const gpuBound = fullFit?.limitedBy === 'gpu';
  const allNeed = !fullFootprint ? 0 : gpuBound ? fullFootprint.gpuBytes : fullNative ? fullNative.coreBytes + fullNative.pageBytes : fullFootprint.peakBytes;
  const allBudget = gpuBound ? effectiveGpuBudget(budgets.gpu, budgets.gpuCeiling ?? budgets.gpuMax, budgets.gpuLive) : fullNative ? fullNative.budget : budgets.ram;
  // The rows a parse reads are every row, a stride thins them only afterwards; the kept columns are what each costs.
  const loadSeconds = mapping ? estimateLoadSeconds(chosen ? Math.floor(chosenRows * keepShare) : keptRows, 6 + mapping.extra.length, Math.min(budgets.cpu, loadPicked.length)) : 0;
  // Not before the load plan has settled what the load reads (`LoadPlanResult.ready`).
  const canLoad = !!validation?.ok && !loadActive && fit?.verdict !== 'too-big' && !!plan?.ready && loadPicked.length > 0;
  /**
   * Whether the columns want a look before loading: no reading instructions came
   * with the files, or the guess left something to check. Only then is the
   * mapping open; a file that says what its columns are loads with one click.
   */
  const columnsState: 'ok' | 'unsure' | 'bad' | null = !validation
    ? null
    : validation.errors.length > 0
      ? 'bad'
      : validation.warnings.length > 0 || !preview?.hints
        ? 'unsure'
        : 'ok';

  // The pick, summed up for the load card in the middle of the view (`LoadCard.tsx`).
  const goRef = useRef<() => void>(() => undefined);
  goRef.current = () => void doLoad();
  const dismissRef = useRef<() => void>(() => undefined);
  dismissRef.current = () => {
    setPicked([]);
    setPreview(null);
    setMapping(null);
    setSize(null);
    setPlan(null);
    setIdentity(null);
    baseRef.current = null;
    appliedFor.current = null;
  };
  /**
   * Heat from tiles (Stage 6): this computer's core counts every row into a
   * tile pyramid and the view asks for the tiles it shows. Parquet, CSV or
   * ACMI in the native app; on by itself when the rows would not fit (a stride needed).
   */
  // A `.3dheat` container's tables too: the core reads its members (tiletable.rs).
  const canTile = tilesPossible(inNativeApp(), preview, mapping) && !!validation?.ok && !!plan?.ready && !loadActive;
  const tooManyRows = !!fullFit && (fullFit.verdict === 'too-big' || (fullFit.suggestedStride ?? 1) > 1);
  const showTiles = async () => {
    if (!engine || !mapping) return;
    autoTiled.current = true;
    // Zoomed in, the rows of the ground in view stand in for the tiles when they fit what a load may take.
    const fitRows = fullFit && fullFit.verdict !== 'too-big' ? Math.floor(keptRows / Math.max(1, fullFit.suggestedStride ?? 1)) : 0;
    const ok = await startPickTileHeat(engine, picked.map((p) => p.file), mapping, preview, true, undefined, true, fitRows || 1e6);
    if (ok) setTiledPick(true);
  };
  useEffect(() => {
    if (canTile && tooManyRows && !autoTiled.current && !loadedPick) void showTiles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canTile, tooManyRows, loadedPick]);
  // Stopped from the status line: the pick waits for Load again.
  useEffect(() => {
    if (!tileHeatOn) setTiledPick(false);
  }, [tileHeatOn]);
  // The load card's part of whole matches: offered when everything would need a stride, or chosen.
  const wholeCard: PendingWhole | null =
    wholeOffered && size && (strideNeeded || wholeOn)
      ? {
          on: wholeOn,
          recommended: strideNeeded && (choice.order === 'hand' ? suggest.length : maxFit) > 0,
          count: chosen?.length ?? 0,
          total: units.length,
          fit: choice.order === 'hand' && wholeOn ? suggest.length : maxFit,
          need: allNeed,
          budget: allBudget,
          stride: Math.max(1, fullFit?.suggestedStride ?? 1),
          order: choice.order,
        }
      : null;
  const wholeKey = wholeCard ? JSON.stringify(wholeCard) : '';
  const pickName = picked.length ? describeSelection(picked) : '';
  // What the pick can be loaded for (`data/purpose.ts`), and its maps for "only one map?".
  const offers = useMemo(
    () => purposeOffers({ gameId: identity?.gameId ?? null, columns: preview?.columns ?? null, names: (chosenRef.current.length ? chosenRef.current : picked).map((p) => p.file.name) }),
    [identity, preview, picked],
  );
  const offersKey = offers.map((o) => (o.offered ? o.id : '')).join();
  const maps = useMemo(() => countBy(units, 'map').filter(([m]) => m), [units]);
  const hitChosen = isHitPurpose(chosenPurpose) && offers.some((o) => o.id === chosenPurpose && o.offered);
  // A choice these files cannot give (made for other files, or kills where no column says what happened): Everything.
  useEffect(() => {
    if (picked.length && !offers.some((o) => o.id === usePurpose.getState().chosen && o.offered)) usePurpose.getState().set({ chosen: 'everything' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offersKey, picked.length]);
  // The purpose changed on the card: the mapping made again for it, from Everything's.
  useEffect(() => {
    const base = baseRef.current;
    if (!preview || !base || !picked.length || appliedFor.current === chosenPurpose) return;
    appliedFor.current = chosenPurpose;
    void mappingFor(chosenPurpose, base, preview, picked[0].file).then(setMapping);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenPurpose, preview, picked]);
  // The headline counts what Load loads: the chosen matches and their files where whole matches are on.
  const pickBytes = picked.length ? totalBytes(loadPicked) : 0;
  useEffect(() => {
    // Drawn from tiles, the card stays while whole matches would load the matches' every row.
    if (!picked.length || loadedPick || (tiledPick && !wholeOn)) {
      setPendingLoad(null);
      return;
    }
    setPendingLoad(
      {
        name: pickName,
        files: picked.length,
        matches: chosen ? chosen.length : (identity?.matches ?? picked.length),
        matchesOf: chosen ? units.length : null,
        bytes: pickBytes,
        rows: size ? loadRows : null,
        // The converter's own name for its game where its hints give one (`"game": "War Thunder"`).
        game: hintedGame(preview?.hints) ?? identity?.game ?? null,
        map: identity?.map ?? null,
        // Still reading until the load plan has looked at every column.
        columns: columnsState === 'bad' || plan?.ready ? columnsState : null,
        verdict: fit?.verdict ?? null,
        stride: loadStride,
        whole: wholeCard,
        seconds: size ? loadSeconds : null,
        // A hit purpose reads the files in its own analysis: nothing here has to be settled first.
        canLoad: hitChosen ? !loadActive : canLoad,
        purposes: offers,
        hits: hitChosen,
        maps,
      },
      () => goRef.current(),
      () => dismissRef.current(),
    );
  }, [picked.length, loadedPick, tiledPick, pickName, pickBytes, chosen?.length, units.length, identity, size, loadRows, loadSeconds, preview, columnsState, plan?.ready, fit?.verdict, loadStride, wholeKey, canLoad, offersKey, hitChosen, maps, loadActive]);
  // The card goes with the panel's pick.
  useEffect(() => () => setPendingLoad(null), []);
  useEffect(() => {
    // Not before the pre-filter's rows are counted: the fit check would take every row for the filter's few.
    if (!autoLoad.current || !canLoad || !size || !plan?.counted) return;
    autoLoad.current = false;
    void doLoad();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canLoad, size, plan?.counted]);

  // Pre-fill the stride that makes an oversized selection fit, but never
  // override a value that was set deliberately.
  const suggested = fullFit?.suggestedStride ?? 1;
  useEffect(() => {
    // Back down to 1 as well, when a pre-filter or a dropped column makes the load fit.
    if (!strideTouched) setStride(Math.max(1, suggested));
  }, [suggested, strideTouched]);

  // A new pick: a choice of matches that leaves none of its matches is put back (a filter, a hand-picked list).
  useEffect(() => {
    if (!units.length) return;
    const c = useMatchSubset.getState().choice;
    if (!units.some((u) => passesFilter(u, c.filter))) useMatchSubset.getState().patchChoice({ filter: NO_FILTER });
    if (c.order === 'hand' && c.hand.length && !units.some((u) => c.hand.includes(u.id))) useMatchSubset.getState().patchChoice({ order: 'newest', hand: [] });
  }, [units]);

  // Once some matches are loaded: how many fit now (memory freed, a budget raised), and a way to choose again.
  const docks = useShell((s) => s.layout === 'docks');
  const gaps = useSessionOpen((s) => !!s.report);
  /** What the choice of how much comes to, and which memory is the tighter one for it. */
  const way: Way = chosen ? 'some' : loadStride > 1 ? 'thin' : 'all';
  const gpuNow = fit?.limitedBy === 'gpu';
  usePickStatusOf({ name: pickName, loaded: loadedPick, columns: columnsState, rules: activeClauses(mapping?.rowFilter).length, way, fit: fit?.verdict ?? null });
  // The other layout draws the panel anew: a pick that waits for Load goes along.
  const waits = useRef(false);
  waits.current = picked.length > 0 && !loadedPick && !loadActive;
  useEffect(() => {
    const layout = useShell.getState().layout;
    return () => {
      if (waits.current && useShell.getState().layout !== layout) handPicked(chosenRef.current);
    };
  }, []);
  const [goSoon, setGoSoon] = useState(0);
  useEffect(() => {
    useMatchSubset.setState({
      offer: wholeOffered
        ? {
            fit: maxFit,
            loadMore: () => {
              useMatchSubset.getState().patchChoice({ count: 0 });
              useMatchSubset.getState().setMode('whole');
              setGoSoon((n) => n + 1);
            },
            change: () => {
              useMatchSubset.getState().setMode('whole');
              showMatchChoice();
            },
          }
        : null,
    });
  }, [wholeOffered, maxFit]);
  useEffect(() => {
    if (goSoon && canLoad) void doLoad();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goSoon]);
  useEffect(() => () => useMatchSubset.setState({ offer: null }), []);

  // Over the view (ui/docks/PurposeLine.tsx): that only part of the files is loaded, and how to get the rest.
  useEffect(() => {
    usePurposeNow.setState({ current: loadedPick ? shownPurpose : null, offers, files: chosenRef.current });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedPick, shownPurpose, offersKey]);
  useEffect(() => () => usePurposeNow.setState({ current: null, offers: [], files: [] }), []);

  return (
    <>
      <Section title={t('heat.sourcePanel.title')} defaultOpen home="pieces">
        {/* What is loaded first, then the ways to open data: real data is the first step. */}
        <Home id="data.loaded">
          <DatasetSummary />
          {loadedPick && <SameMatchLines loaded />}
        </Home>
        <Home id="sheet.unload">
          <WorkspaceActions />
        </Home>
        <Home id="data.much">
          <SubsetLoadedLine />
        </Home>
        <Home id="data.loaded" at={1}>
        {loadedPick && <PurposeSwitch current={shownPurpose} offers={offers} files={chosenRef.current} />}
        <div className="row wrap">
          {/* Not the primary button: over an empty view the start screen's Open files is, and after a pick Load is. */}
          <button onClick={() => void pick(false, true)}>
            {docks && <Icon name="file" size={14} />}
            {t('heat.sourcePanel.openFiles')}
          </button>
          <button onClick={() => void pick(true, true)}>
            {docks && <Icon name="folder" size={14} />}
            {t('heat.sourcePanel.openFolder')}
          </button>
          {docks && <span className="hint">{t('docks.dw.drop')}</span>}
          <ClassicOnly in="open.menu">
          <button onClick={() => openSessionFile()} title={t('heat.sourcePanel.openSessionTitle')}>
            {t('heat.sourcePanel.openSession')}
          </button>
          <button onClick={() => void downloadSession(engine, false)} title={t('heat.sourcePanel.saveSessionTitle')}>
            {t('heat.sourcePanel.saveSession')}
          </button>
          <button data-testid="source-live" onClick={() => connect()} title={t('live.openTitle')}>
            {t('live.open')}
          </button>
          </ClassicOnly>
        </div>
        <RecentSession />
        </Home>
        {(!docks || gaps) && (
          <Home id="data.gaps">
            <div className="source-session-report">
              <SessionOpenReport />
            </div>
          </Home>
        )}
        <Home id="data.loaded" at={2}>
        <ClassicOnly in="data.loaded">
        <div
          ref={dropRef}
          className={`dropzone${hot ? ' hot' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setHot(true);
          }}
          onDragLeave={() => setHot(false)}
          onDrop={async (e) => {
            e.preventDefault();
            // Taken here: the window round it (ui/docks/DataWindow.tsx) takes what is dropped beside.
            e.stopPropagation();
            setHot(false);
            void accept(await filesFromDataTransfer(e.dataTransfer));
          }}
          onClick={() => void pick(false, true)}
        >
          {t('heat.sourcePanel.drop')}
          <br />
          <DropKinds />
        </div>
        </ClassicOnly>

        {picked.length > 0 && (
          <div className="hint">
            <b>{describeSelection(picked)}</b>
            <br />
            {size
              ? t('heat.sourcePanel.selectionRows', {
                  count: picked.length,
                  size: num(totalBytes(picked) / 1e6, 1),
                  exact: size.exact ? 'yes' : 'no',
                  rows: formatCount(size.rows),
                })
              : t('heat.sourcePanel.selection', { count: picked.length, size: num(totalBytes(picked) / 1e6, 1) })}
          </div>
        )}
        {skipped.length > 0 && (
          <div className="hint">
            {t(skipped.length > 4 ? 'heat.sourcePanel.skippedMore' : 'heat.sourcePanel.skipped', {
              count: skipped.length,
              files: list(
                skipped.slice(0, 4).map((s) => t('heat.sourcePanel.skippedFile', { name: s.name, reason: s.reason })),
                'unit',
              ),
            })}
          </div>
        )}

        <LoadProgress />
        {loadError && <div className="err">{loadError}</div>}

        {validation && validation.errors.length > 0 && (
          <div className="err">
            {validation.errors.map((e, i) => (
              <div key={i}>· {e}</div>
            ))}
          </div>
        )}
        {validation && validation.warnings.length > 0 && (
          <div className="hint" style={{ color: 'var(--warm)' }}>
            {validation.warnings.map((w, i) => (
              <div key={i}>· {w}</div>
            ))}
          </div>
        )}
        {validation && validation.notes.length > 0 && (
          <div className="hint">
            {validation.notes.map((n, i) => (
              <div key={i}>· {n}</div>
            ))}
          </div>
        )}

        </Home>

        <Home id="data.much" at={1}>
        {docks && footprint && fit && size && (
          <HowMuch
            way={way}
            fit={fit.verdict}
            need={gpuNow ? footprint.gpuBytes : native ? native.coreBytes + native.pageBytes : footprint.peakBytes}
            budget={gpuNow ? allBudget : native ? native.budget : budgets.ram}
            onGpu={gpuNow}
            someOffered={wholeOffered}
            recommended={strideNeeded && maxFit > 0}
            stride={stride}
            onWay={(w) => {
              if (w === 'some') return useMatchSubset.getState().setMode('whole');
              if (wholeOffered) useMatchSubset.getState().setMode('stride');
              setStrideTouched(true);
              setStride(w === 'all' ? 1 : Math.max(2, suggested));
            }}
            onStride={(n) => {
              setStrideTouched(true);
              setStride(n);
            }}
          />
        )}
        {footprint && fit && size && (
          <SizeDetails open={fit.verdict !== 'fits'}>
          <div className="field">
            <div className="label">
              <span>{t('heat.sourcePanel.memory')}</span>
              <span
                className="val"
                style={{
                  color:
                    fit.verdict === 'too-big'
                      ? 'var(--bad)'
                      : fit.verdict === 'tight'
                        ? 'var(--warm)'
                        : 'var(--good)',
                }}
              >
                {fit.verdict === 'fits'
                  ? t('heat.sourcePanel.fits')
                  : fit.verdict === 'tight'
                    ? t('heat.sourcePanel.tight')
                    : t('heat.sourcePanel.wontFit')}
              </span>
            </div>
            <div className="hint">
              {t('heat.sourcePanel.footprintRows', {
                rows: formatCount(loadRows),
                perRow: num(footprint.steadyPerRow, 0),
              })}
              <br />
              {t('heat.sourcePanel.footprintRam', {
                resident: formatBytes(footprint.steadyBytes),
                peak: formatBytes(native ? native.coreBytes + native.pageBytes : footprint.peakBytes),
              })}
              <br />
              {t('heat.sourcePanel.footprintGpu', {
                gpu: formatBytes(footprint.gpuBytes),
                duration: formatDuration(loadSeconds),
              })}
              {budgets.gpuName ? (
                <>
                  <br />
                  {budgets.gpuName}
                </>
              ) : null}
            </div>
            {fit.messages.map((m, i) => (
              <div
                key={i}
                className="hint"
                style={{ color: fit.verdict === 'too-big' ? 'var(--bad)' : 'var(--warm)' }}
              >
                {m}
              </div>
            ))}

            {!docks && !chosen && (
            <div className="row">
              <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>{t('heat.sourcePanel.strideBefore')}</span>
              <input
                className="narrow"
                type="number"
                min={1}
                step={1}
                value={stride}
                onChange={(e) => {
                  setStrideTouched(true);
                  setStride(Math.max(1, Math.floor(Number(e.target.value) || 1)));
                  // A stride typed in is the choice of thinning every match.
                  if (wholeOffered) useMatchSubset.getState().setMode('stride');
                }}
              />
              <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>
                {stride === 1 ? t('heat.sourcePanel.strideAll') : t('heat.sourcePanel.strideAfter')}
              </span>
            </div>
            )}

            <div className="hint">
              {t('heat.sourcePanel.budget', {
                ram: formatBytes(native ? native.budget : budgets.ram),
                gpu: formatBytes(budgets.gpu),
                place: `${t('heat.viewPanel.performance')} → ${t('heat.viewPanel.budgets')}`,
              })}
            </div>
          </div>
          </SizeDetails>
        )}

        {wholeOffered && size && (!docks || chosen) && (
          <WholeMatchesField
            units={units}
            ordered={ordered}
            chosen={chosen}
            maxFit={maxFit}
            strideNeeded={strideNeeded}
            stride={Math.max(1, fullFit?.suggestedStride ?? 1)}
            need={allNeed}
            budget={allBudget}
            suggest={suggest}
            ways={!docks}
          />
        )}

        {canTile && !tiledPick && (
          <div className="field">
            <button type="button" data-testid="source-tiles" onClick={() => void showTiles()} title={t('heat.sourcePanel.tilesTitle')}>
              {t('heat.sourcePanel.tiles')}
            </button>
            <div className="hint">{tooManyRows ? t('heat.sourcePanel.tilesTooMany') : t('heat.sourcePanel.tilesHint')}</div>
          </div>
        )}
        {tiledPick && <div className="hint">{t('heat.sourcePanel.tilesOn')}</div>}
        {tiledPick && tileSidesUnknown > 0 && <div className="hint">{t('heat.teamsList.sidesUnknownTiles', { count: tileSidesUnknown, matches: int(tileSidesUnknown) })}</div>}
        {mapping && preview && (
          <button className="primary" disabled={!canLoad} onClick={doLoad}>
            {fit?.verdict === 'too-big'
              ? t('heat.sourcePanel.tooLarge')
              : chosen
                ? t('wholeMatches.loadButton', { count: chosen.length })
                : stride > 1
                ? t('heat.sourcePanel.loadStride', { count: picked.length, stride: num(stride, 0) })
                : t('heat.sourcePanel.load', { count: picked.length })}
          </button>
        )}
        </Home>
      </Section>

      <MemoryPanel />

      {mapping && preview && size && (
        <LoadPlan
          files={pickedFiles}
          preview={preview}
          mapping={mapping}
          setMapping={setMapping}
          totalRows={totalRows}
          excessBytes={excessBytes}
          onPlan={setPlan}
        />
      )}

      {mapping && preview && (
        // Under Advanced while the files say what their columns are: opened by itself only when the guess wants a look.
        <Section
          key={columnsState === 'ok' ? 'advanced' : 'mapping'}
          title={columnsState === 'ok' ? t('heat.sourcePanel.mappingAdvanced') : t('heat.sourcePanel.mapping')}
          defaultOpen={columnsState !== 'ok'}
          home="pieces"
        >
          <Home id="cols.map" at={6}>
          {preview.format === 'csv' && (
            <div className="field">
              <div className="label">
                <span>{t('heat.sourcePanel.separator')}</span>
                <span className="val">{describeDelimiter(mapping.delimiter)}</span>
              </div>
              <select value={mapping.delimiter} onChange={(e) => void rePreview(e.target.value)}>
                {delimiterOptions().map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
                {!DELIMITERS.includes(mapping.delimiter as never) &&
                  !delimiterOptions().some((d) => d.value === mapping.delimiter) && (
                    <option value={mapping.delimiter}>
                      {t('heat.sourcePanel.customDelimiter', { delimiter: describeDelimiter(mapping.delimiter) })}
                    </option>
                  )}
              </select>
              <input
                type="text"
                maxLength={1}
                placeholder={t('heat.sourcePanel.typeDelimiter')}
                onChange={(e) => e.target.value && void rePreview(e.target.value)}
              />
            </div>
          )}

          </Home>
          <Home id="cols.map" at={0}>
          <div className="hint">
            <Rich text={t('heat.sourcePanel.positionHint')} />
          </div>
          <Select
            label={docks ? t('docks.dw.pos.east') : 'X'}
            value={mapping.x}
            options={columnOptions}
            allowEmpty
            onChange={(x) => patch({ x })}
          />
          <Select
            label={docks ? t(mapping.axes.up === 'z' ? 'docks.dw.pos.north' : 'docks.dw.pos.height') : 'Y'}
            value={mapping.y}
            options={columnOptions}
            allowEmpty
            onChange={(y) => patch({ y })}
          />
          <Select
            label={docks ? t(mapping.axes.up === 'z' ? 'docks.dw.pos.height' : 'docks.dw.pos.north') : 'Z'}
            value={mapping.z}
            options={columnOptions}
            allowEmpty
            onChange={(z) => patch({ z })}
          />

          <div className="field">
            <div className="label">
              <span>{t('heat.sourcePanel.upAxis')}</span>
            </div>
            <select
              value={mapping.axes.up}
              onChange={(e) =>
                patch({ axes: { ...mapping.axes, up: e.target.value as 'y' | 'z' } })
              }
            >
              <option value="z">{t('heat.sourcePanel.zUp')}</option>
              <option value="y">{t('heat.sourcePanel.yUp')}</option>
            </select>
            <div className="hint">{t('heat.sourcePanel.upAxisHint')}</div>
          </div>

          <div className="field">
            <div className="label">
              <span>{t('heat.sourcePanel.unitScale')}</span>
              <span className="val">×{mapping.axes.scale}</span>
            </div>
            <div className="row">
              <button onClick={() => patch({ axes: { ...mapping.axes, scale: 1 } })}>
                {t('heat.sourcePanel.scaleMetres', { value: num(1, 0) })}
              </button>
              <button onClick={() => patch({ axes: { ...mapping.axes, scale: 0.01 } })}>
                {t('heat.sourcePanel.scaleCentimetres', { value: num(0.01, 2) })}
              </button>
              <NumberBox
                className="narrow"
                step={0.01}
                digits={6}
                value={mapping.axes.scale}
                onChange={(v) => patch({ axes: { ...mapping.axes, scale: v || 1 } })}
              />
            </div>
          </div>

          <div className="row">
            <Check
              label={t('heat.sourcePanel.flip', { axis: 'X' })}
              checked={mapping.axes.flipX}
              onChange={(flipX) => patch({ axes: { ...mapping.axes, flipX } })}
            />
            <Check
              label={t('heat.sourcePanel.flip', { axis: 'Y' })}
              checked={mapping.axes.flipY}
              onChange={(flipY) => patch({ axes: { ...mapping.axes, flipY } })}
            />
            <Check
              label={t('heat.sourcePanel.flip', { axis: 'Z' })}
              checked={mapping.axes.flipZ}
              onChange={(flipZ) => patch({ axes: { ...mapping.axes, flipZ } })}
            />
          </div>

          </Home>
          <HomeHead id="cols.map" at={20} text={t('docks.dw.head.who')} />
          <Home id="cols.map" at={21}>
          <Select
            label={t('heat.sourcePanel.time')}
            value={mapping.time}
            options={columnOptions}
            allowEmpty
            onChange={(time) => patch({ time })}
          />
          {!mapping.time && (
            <div className="hint" style={{ color: 'var(--warm)' }}>
              {t('heat.sourcePanel.noTime', { all: t('heat.timeline.all') })}
            </div>
          )}
          {mapping.time && isElapsedAxis(mapping.time) && (
            <div className="hint">{t('heat.sourcePanel.elapsedTime')}</div>
          )}
          {mapping.time && (
            <div className="field">
              <div className="label">
                <span>{t('heat.sourcePanel.timeUnitLabel')}</span>
              </div>
              <select
                value={mapping.timeUnit}
                onChange={(e) => patch({ timeUnit: e.target.value as TimeUnit })}
              >
                {(Object.keys(TIME_UNIT_LABELS) as TimeUnit[]).map((u) => (
                  <option key={u} value={u}>
                    {timeUnitLabel(u)}
                  </option>
                ))}
              </select>
              {preview.format === 'parquet' &&
                /TIMESTAMP|DATE/i.test(preview.logicalTypes[mapping.time] ?? '') && (
                  <div className="hint">
                    {t('heat.sourcePanel.parquetTime', { format: 'Parquet', type: preview.logicalTypes[mapping.time] })}
                  </div>
                )}
            </div>
          )}

          <Select
            label={t('heat.sourcePanel.personId')}
            value={mapping.personId}
            options={columnOptions}
            allowEmpty
            onChange={(personId) => patch({ personId })}
          />
          <Select
            label={t('heat.sourcePanel.session')}
            value={mapping.sessionId}
            options={columnOptions}
            allowEmpty
            onChange={(sessionId) => patch({ sessionId })}
          />
          <div className="hint">{t('heat.sourcePanel.sessionHint')}</div>
          <Select
            label={t('heat.sourcePanel.team')}
            value={mapping.teamId}
            options={columnOptions}
            allowEmpty
            onChange={(teamId) => patch({ teamId })}
          />
          <div className="hint">{t('heat.sourcePanel.teamHint')}</div>

          </Home>
          <HomeHead id="cols.map" at={30} text={t('docks.dw.head.looked')} />
          <Home id="cols.map" at={31}>
          <div className="field">
            <div className="label">
              <span>{t('heat.sourcePanel.look')}</span>
            </div>
            <select
              value={mapping.lookMode}
              onChange={(e) =>
                patch({ lookMode: e.target.value as ColumnMapping['lookMode'] })
              }
            >
              <option value="none">{t('heat.sourcePanel.lookNone')}</option>
              <option value="yawPitch">{t('heat.sourcePanel.lookYawPitch')}</option>
              <option value="vector">{t('heat.sourcePanel.lookVector')}</option>
            </select>
          </div>
          {mapping.lookMode === 'yawPitch' && (
            <>
              <Select
                label={t('heat.sourcePanel.yaw')}
                value={mapping.yaw}
                options={columnOptions}
                allowEmpty
                onChange={(yaw) => patch({ yaw })}
              />
              <Select
                label={t('heat.sourcePanel.pitch')}
                value={mapping.pitch}
                options={columnOptions}
                allowEmpty
                onChange={(pitch) => patch({ pitch })}
              />
              <div className="field">
                <div className="label">
                  <span>{t('heat.sourcePanel.angleUnit')}</span>
                </div>
                <select
                  value={mapping.angleUnit}
                  onChange={(e) =>
                    patch({ angleUnit: e.target.value as 'degrees' | 'radians' })
                  }
                >
                  <option value="degrees">{t('heat.sourcePanel.degrees')}</option>
                  <option value="radians">{t('heat.sourcePanel.radians')}</option>
                </select>
              </div>
            </>
          )}
          {mapping.lookMode === 'vector' && (
            <>
              <Select
                label={t('heat.sourcePanel.dir', { axis: 'X' })}
                value={mapping.dirX}
                options={columnOptions}
                allowEmpty
                onChange={(dirX) => patch({ dirX })}
              />
              <Select
                label={t('heat.sourcePanel.dir', { axis: 'Y' })}
                value={mapping.dirY}
                options={columnOptions}
                allowEmpty
                onChange={(dirY) => patch({ dirY })}
              />
              <Select
                label={t('heat.sourcePanel.dir', { axis: 'Z' })}
                value={mapping.dirZ}
                options={columnOptions}
                allowEmpty
                onChange={(dirZ) => patch({ dirZ })}
              />
            </>
          )}

          </Home>
          <HomeHead id="cols.map" at={40} text={t('docks.dw.head.others')} />
          <Home id="cols.map" at={41}>
          <div className="field">
            <div className="label">
              <span>{t('heat.sourcePanel.keepForFiltering')}</span>
              <span className="val">{mapping.extra.length}</span>
            </div>
            <div className="hint">{t('heat.sourcePanel.keepHint', { bytes: 4 })}</div>
            {preview.columns.length > 1 && <SortControl sort={columnSort} />}
            <div className="team-list">
              {sortedColumns.map((c) => {
                const on = mapping.extra.includes(c);
                return (
                  <div className="team-row" key={c}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={(e) =>
                        patch({
                          extra: e.target.checked
                            ? [...mapping.extra, c]
                            : mapping.extra.filter((n) => n !== c),
                          byHand: e.target.checked
                            ? [...(mapping.byHand ?? []), c]
                            : (mapping.byHand ?? []).filter((n) => n !== c),
                        })
                      }
                    />
                    <span className="name" title={c}>
                      {c}
                    </span>
                    {on && (
                      <select
                        style={{ width: 88 }}
                        value={(mapping.extraNumeric[c] ?? true) ? 'number' : 'category'}
                        onChange={(e) =>
                          patch({
                            extraNumeric: {
                              ...mapping.extraNumeric,
                              [c]: e.target.value === 'number',
                            },
                          })
                        }
                      >
                        <option value="number">{t('heat.sourcePanel.range')}</option>
                        <option value="category">{t('heat.sourcePanel.category')}</option>
                      </select>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <Check label={t('heat.sourcePanel.sample')} checked={showSample} onChange={setShowSample} />
          {showSample && (
            <div
              style={{
                overflow: 'auto',
                maxHeight: 200,
                fontSize: 10,
                fontFamily: 'ui-monospace, monospace',
                border: '1px solid var(--line)',
                borderRadius: 4,
              }}
            >
              <table style={{ borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    {preview.columns.map((c) => (
                      <th
                        key={c}
                        style={{
                          padding: '3px 6px',
                          textAlign: 'left',
                          position: 'sticky',
                          top: 0,
                          background: 'var(--panel-2)',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.slice(0, 12).map((r, i) => (
                    <tr key={i}>
                      {preview.columns.map((_, ci) => (
                        <td
                          key={ci}
                          style={{
                            padding: '2px 6px',
                            whiteSpace: 'nowrap',
                            color: 'var(--text-dim)',
                            maxWidth: 160,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {r[ci] ?? ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          </Home>
        </Section>
      )}
    </>
  );
}

/** What the load takes, number by number: under one line in the docks, where the choice above says it in words. */
function SizeDetails({ open, children }: { open: boolean; children: ReactNode }) {
  const docks = useShell((s) => s.layout === 'docks');
  if (!docks) return children;
  return (
    <details key={String(open)} open={open}>
      <summary>{t('docks.dw.sizes')}</summary>
      {children}
    </details>
  );
}

/** Says the pick's state to the window's own lines (ui/docks/partLines.ts), when it changes. */
function usePickStatusOf(now: PickStatus): void {
  const key = JSON.stringify(now);
  useEffect(() => usePickStatus.setState(JSON.parse(key) as PickStatus), [key]);
  useEffect(() => () => usePickStatus.setState(NO_PICK), []);
}

/**
 * A running load: what it is doing, how far, and Cancel. Its own component so
 * the progress, which changes ten times a second, redraws this and not the
 * panel round it (a mapping of a hundred columns took over a second of the
 * main thread across a load when it redrew with every report).
 */
export function LoadProgress() {
  const load = useStore((s) => s.load);
  if (!load.active) return null;
  return (
    <>
      <div className="hint">
        {load.rowsSoFar > 0 ? t('heat.sourcePanel.progressRows', { label: load.label, rows: formatCount(load.rowsSoFar) }) : load.label}
      </div>
      <div className="bar">
        <div style={{ width: `${((load.fraction ?? 0) * 100).toFixed(1)}%` }} />
      </div>
      <button onClick={() => loader.dispose()}>{t('heat.sourcePanel.cancel')}</button>
    </>
  );
}

/** The game a file's hints name, when they name one as text. */
function hintedGame(hints: unknown): string | null {
  const g = hints && typeof hints === 'object' ? (hints as { game?: unknown }).game : null;
  return typeof g === 'string' && g.trim() ? g.trim() : null;
}

function describeDelimiter(d: string): string {
  if (d === '\t') return t('heat.sourcePanel.tab');
  if (d === ' ') return t('heat.sourcePanel.space');
  return d;
}
