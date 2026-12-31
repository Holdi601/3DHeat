/**
 * The viewer's view as slices for the view sync (`viewSync.ts`): what each
 * workspace shows and how, read from its store and put back through it.
 * Every value that arrives goes through `shaped` against this viewer's own
 * (fields it has, types it holds); names - a filter's values, a team, a
 * match, a unit - are matched by name, as a saved view is, so the same data
 * loaded twice means the same thing on both.
 *
 * Not here: the camera (following and "look here" move it; the parallel
 * view's cut is here, `cut`, since it is a choice of what to show), the data and
 * the level themselves (sharing them is the session's asset sharing), and
 * what the shared layers already carry (the tactics board, marks, notes).
 */

import { cutParts } from '../cut/draw';
import { spanFrom } from '../state/timeSpan';
import type { Engine } from '../render/engine';
import { toFilterSpec } from '../insights/apply';
import { useStore } from '../state/store';
import type { Dataset, FilterSpec, SplitRule, ViewMode } from '../state/types';
import { ensureColumns, useColumnStore } from '../data/columnStore';
import { rootOf } from '../state/lineage';
import { raceClock, useRaceStore, type RaceMap } from '../state/raceStore';
import { LABEL_CATEGORIES, readAids, readGeo, readLimits, readRules, useReplayStore } from '../state/replayStore';
import { readRanges } from '../ranges/settings';
import { clearHighlight, placeOf, showHighlight, useInsightHighlight, type SharedPlace } from '../insights/highlight';
import { stopCinema, useCinema } from '../ui/insights/cinemaStore';
import type { Moment } from '../insights/cast/moments';
import { useSessionStore } from './store';
import { castSource } from '../insights/cast/source';
import { matchesOf } from '../match/matches';
import { loadedDataset } from '../ui/replay/FigureOverlay';
import { useMatchStore } from '../state/matchStore';
import { useVehicleStore } from '../state/vehicleStore';
import { usePlanStore } from '../state/planStore';
import { useObjectivesStore } from '../state/objectivesStore';
import type { ObjectiveLayer } from '../match/objectives';
import { useInspectStore } from '../state/inspectStore';
import { useContourPrefs } from '../render/volumeContours';
import { filterToSaved, type SavedFilter } from '../state/savedViews';
import { shaped, type ClockValue, type ViewSlice } from './viewSync';
import { subsetNow, useMatchSubset, type FitMode } from '../state/matchSubset';
import { SPAWN_MODES, useSpawnDisplay } from '../state/spawnDisplayStore';
import type { MatchBalance, MatchOrder } from '../data/wholeMatches';
import { playedRange } from '../match/roundPlay';
import { ROUND_ENDS, useRoundStore, type RoundEnd } from '../state/roundStore';
import { datasetOrigin, lineClock, sharedClock, type LineClock } from './sharedTime';
import { playbackDriver } from '../state/playbackDriver';
import { LOOK_COLOURS, type TacticalLook } from '../render/tacticalLook';
import { hitsSide, hitsSlice } from '../vehicle/mass/sessionHits';
import { matchSlices } from './viewSlicesMatch';
import { isPairColumn, pairName, readPairRecipe } from '../versus/pair';
import { dataMayGo, lapsMayGo } from './goesOut';

const FIT_MODES: FitMode[] = ['auto', 'whole', 'stride'];
const ORDERS: MatchOrder[] = ['newest', 'oldest', 'random', 'hand'];
const BALANCES: MatchBalance[] = ['none', 'maps', 'modes'];

/** The cut as last shared: this viewer's own while in a parallel view, else the last one seen. */
let sharedCut = { depth: 0, slab: 0 };

const TIMELINE_KEYS = ['mode', 'window', 'loop', 'windowSeconds', 'fadeOut', 'defaultLifetime'] as const;

const MODES: ViewMode[] = ['heat-simple', 'heat-difference', 'heat-teams', 'heat-lines', 'team'];
const RACE_MAPS: RaceMap[] = ['none', 'where', 'why', 'mistakes', 'helps'];
const TABS = ['heat', 'race', 'match', 'plan', 'vehicle'] as const;

const pick = <T extends object, K extends keyof T>(o: T, keys: readonly K[]): Pick<T, K> => {
  const out = {} as Pick<T, K>;
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
};

/** The heat settings shared: not what the engine works out itself (the exposure it follows, the palette it picked). */
function heatOf(): Record<string, unknown> {
  const { teamPaletteActive: _p, ...h } = useStore.getState().heat;
  if (h.followExposure) delete (h as Partial<typeof h>).saturation;
  return h;
}

const HEAT_NULL = new Set(['weightBy']);
/** How the heat is shown (`HeatDisplayBar.tsx`): spots, painted on the level, a cloud, or bars (columns or peaks). */
const HEAT_DISPLAYS = ['sprites', 'surface', 'volume', 'bars'];
const BAR_STYLES = ['columns', 'hexagons'];
const LINE_NULL = new Set(['column', 'maxJump']);

/** The replay's display settings shared: labels, cards, aids, the map, the overlay, the selected unit. */
const REPLAY_KEYS = [
  'labels',
  'labelFields',
  'cardFields',
  'cardFieldsGround',
  'cardFieldsSea',
  'cardFieldsPerson',
  'graph',
  'declutter',
  'labelAi',
  'overlayLabels',
  'overlayMarkers',
  'labelRules',
  'aids',
  'map',
  'mapTrail',
  'mapNames',
  'hud',
  'labelScale',
  'subtitles',
  'geo',
  'limits',
  'buildings',
  'ranges',
  'dropLines',
  'eventKinds',
  'eventUnit',
  'overlay',
  'selected',
  'pauseOnEvent',
] as const;
const REPLAY_NULL = new Set(['dropLines', 'eventKinds', 'eventUnit', 'selected', 'groups', 'only', 'labelFields', 'fields']);

type ReplayShared = Pick<ReturnType<typeof useReplayStore.getState>, (typeof REPLAY_KEYS)[number]>;

/** The choices among a few, and numbers with an end: `shaped` knows types, not which words and sizes there are. */
function checkedReplay(cur: ReplayShared, x: ReplayShared): ReplayShared {
  const rules = readRules(x.labelRules);
  for (const c of LABEL_CATEGORIES) {
    const f = x.labelRules[c]?.fields;
    rules[c] = { ...rules[c], fields: Array.isArray(f) && f.length <= MAX_FIELDS ? f : null };
  }
  const colour = x.overlay.colour;
  return {
    ...x,
    labelFields: x.labelFields && x.labelFields.length <= MAX_FIELDS && x.labelFields.every((f) => typeof f === 'string') ? x.labelFields : null,
    labelRules: rules,
    aids: readAids(x.aids),
    geo: readGeo(x.geo),
    limits: readLimits(x.limits),
    ranges: readRanges(x.ranges),
    map: x.map === 'off' || x.map === 'pip' || x.map === 'full' ? x.map : cur.map,
    mapTrail: Math.min(3600, Math.max(0, x.mapTrail)),
    labelScale: Math.min(3, Math.max(0.5, x.labelScale)),
    buildings: x.buildings === 'solid' || x.buildings === 'seeThrough' ? x.buildings : cur.buildings,
    overlay: { ...x.overlay, colour: colour === 'team' || colour === 'group' ? colour : cur.overlay.colour },
  };
}
const MAX_FIELDS = 200;

/** The tactical display's settings shared (`look` slice): all but `quality` and `director`. */
const LOOK_SHARED = ['on', 'colour', 'bloom', 'contours', 'grid', 'edges', 'scan', 'rings', 'ladders', 'panels', 'feedAll'] as const satisfies readonly (keyof TacticalLook)[];
const lookShared = (l: TacticalLook) => pick(l, LOOK_SHARED);

const VEHICLE_KEYS = [
  'vehicle',
  'matches',
  'shooters',
  'weapons',
  'outcomes',
  'layer',
  'areaBy',
  'breakdown',
  'colourBy',
  'showPoints',
  'showHeat',
  'showArrows',
  'plates',
  'fit',
  'radius',
  'exposure',
  'turntable',
  'spin',
] as const;
const VEHICLE_NULL = new Set(['vehicle', 'matches', 'shooters', 'weapons', 'outcomes']);

interface FilterSlice {
  filters: SavedFilter[];
  hidden: string[];
  positive: string[];
  negative: string[];
  split: SplitRule;
}

function labelsOf(idx: number[], labels: string[]): string[] {
  return idx.map((i) => labels[i]).filter((v): v is string => typeof v === 'string');
}

function indicesOf(names: unknown, labels: string[]): number[] {
  return Array.isArray(names)
    ? names
        .filter((n): n is string => typeof n === 'string')
        .map((n) => labels.indexOf(n))
        .filter((i) => i >= 0)
    : [];
}

/**
 * Filters of the session's this viewer's data cannot take yet, with their places in the list: on a column still in
 * the files (asked for, then they go in), or on one or on people it does not have. Said on with its own, or a change
 * of any filter here would take them away from everyone.
 */
let unread: { rows: object; list: { at: number; f: SavedFilter }[]; mine: readonly FilterSpec[] } | null = null;

/** The filters here `unread` stands beside: another load, or all of them cleared here, ends it. */
function unreadNow(): NonNullable<typeof unread>['list'] {
  const { dataset, filters } = useStore.getState();
  if (unread && (!dataset || rootOf(dataset) !== unread.rows || (!filters.length && unread.mine.length > 0))) unread = null;
  if (unread && filters !== unread.mine) unread.mine = filters;
  return unread?.list ?? [];
}

/** Columns of `unread` came from the files: their filters in, at their places. */
function readUnread(): void {
  const list = unreadNow();
  const { dataset, filters, setFilters } = useStore.getState();
  if (!list.length || !dataset) return;
  const out = [...filters];
  const still: typeof list = [];
  for (const u of list) {
    const spec = specOf(dataset, u.f);
    if (spec) out.splice(Math.min(u.at - still.length, out.length), 0, spec);
    else still.push(u);
  }
  if (still.length === list.length) return;
  unread = still.length ? { rows: rootOf(dataset), list: still, mine: out } : null;
  setFilters(out);
}

/**
 * Filters and splits taken from the session, as they were said: said again just so, whatever order this viewer's data
 * lists the values in, and with those it does not have.
 */
const saidFilter = new WeakMap<FilterSpec, SavedFilter>();
const saidSplit = new WeakMap<SplitRule, SplitRule>();

/** The filter as this viewer's data takes it; null where it cannot. */
function specOf(ds: Dataset, f: SavedFilter): FilterSpec | null {
  if (f.by === 'range') return ds.attrs.some((a) => a.name === f.column) ? { kind: 'range', column: f.column, min: f.min, max: f.max } : null;
  const spec = toFilterSpec(ds, f);
  if (spec) saidFilter.set(spec, f);
  return spec;
}

function readFilter(f: unknown): SavedFilter | null {
  if (!f || typeof f !== 'object') return null;
  const o = f as Record<string, unknown>;
  const column = typeof o.column === 'string' && o.column.length <= 200 ? o.column : null;
  if (o.by === 'range') return column !== null && Number.isFinite(o.min) && Number.isFinite(o.max) ? { by: 'range', column, min: o.min as number, max: o.max as number } : null;
  if (!Array.isArray(o.values) || !o.values.every((x) => typeof x === 'string')) return null;
  if (o.by === 'category') return column !== null ? { by: 'category', column, values: o.values as string[] } : null;
  return o.by === 'team' || o.by === 'person' ? { by: o.by, values: o.values as string[] } : null;
}

/** Up to so many values a split names; past it, their places in the column go. */
const SPLIT_NAMES = 64;

/** A split by a column's values with the values' names: two viewers' columns need not list them in the same order. */
function namedSplit(rule: SplitRule, ds: Dataset | null): SplitRule {
  const said = saidSplit.get(rule);
  if (said) return said;
  if (rule.kind !== 'categories' || rule.labels || isPairColumn(rule.column)) return rule;
  const cats = ds?.attrs.find((a) => a.name === rule.column)?.categories;
  const n = rule.positive.length + rule.negative.length;
  if (!cats || !n || n > SPLIT_NAMES) return rule;
  const names = (idx: number[]) => [...idx].sort((a, b) => a - b).map((i) => cats[i]);
  const pos = names(rule.positive);
  const labels = [...pos, ...names(rule.negative)];
  if (labels.some((l) => typeof l !== 'string' || l.length > 200)) return rule;
  return { ...rule, labels, positive: pos.map((_, i) => i), negative: rule.negative.map((_, i) => pos.length + i) };
}

/** The same back by this viewer's column, where it has every value named: its panel ticks them. */
function ownSplit(rule: SplitRule, ds: Dataset): SplitRule {
  if (rule.kind !== 'categories' || !rule.labels?.length || isPairColumn(rule.column)) return rule;
  const { labels, ...rest } = rule;
  const cats = ds.attrs.find((a) => a.name === rule.column)?.categories;
  if (!cats) return rule;
  const at = (idx: number[]) => idx.map((i) => cats.indexOf(labels[i])).sort((a, b) => a - b);
  const positive = at(rule.positive);
  const negative = at(rule.negative);
  if ([...positive, ...negative].some((i) => i < 0)) return rule;
  const own = { ...rest, positive, negative };
  saidSplit.set(own, rule);
  return own;
}

/** The split last taken from the session: by its names until its column is read here, then by this viewer's own places. */
let named: SplitRule | null = null;
function settleSplit(): void {
  const { split, dataset } = useStore.getState();
  if (!named || split !== named || split.kind !== 'categories' || !split.labels || !dataset) return;
  const own = ownSplit(split, dataset);
  if (own !== split) useStore.getState().setSplit((named = own));
}

/** What of the session's filters and colours this viewer's data cannot show: the column it lacks, or whose values it has none of. */
export type FilterGap = { what: 'column' | 'values' | 'split'; column: string } | { what: 'team' | 'person' };

/** None while a column is still on its way from the files. */
export function filterGaps(): FilterGap[] {
  const { dataset, split } = useStore.getState();
  if (!dataset) return [];
  const lacks = (c: string) => !dataset.attrs.some((a) => a.name === c);
  const coming = (c: string) => {
    const e = useColumnStore.getState().entries[c];
    return !!e && e.state !== 'error';
  };
  const out: FilterGap[] = [];
  for (const { f } of unreadNow()) {
    if (f.by === 'team' || f.by === 'person') out.push({ what: f.by });
    else if (!lacks(f.column)) out.push({ what: 'values', column: f.column });
    else if (!coming(f.column)) out.push({ what: 'column', column: f.column });
  }
  if (named && named === split && named.kind !== 'teams' && !(named.kind === 'categories' && named.pair) && lacks(named.column) && !coming(named.column)) out.push({ what: 'split', column: named.column });
  return out;
}

const inOrder = (f: FilterSpec): FilterSpec => (f.kind === 'range' ? f : { ...f, allowed: [...f.allowed].sort((a, b) => a - b) });

function captureFilters(): FilterSlice {
  const s = useStore.getState();
  const ds = s.dataset;
  const labels = {
    categories: (c: string) => ds?.attrs.find((a) => a.name === c)?.categories,
    teams: ds?.teamLabels ?? [],
    persons: ds?.personLabels ?? [],
  };
  const filters = s.filters.map((f) => saidFilter.get(f) ?? filterToSaved(inOrder(f), labels)).filter((f): f is SavedFilter => !!f);
  for (const u of unreadNow()) filters.splice(Math.min(u.at, filters.length), 0, u.f);
  return {
    filters,
    hidden: Object.entries(s.teamVisibility)
      .filter(([, v]) => v === false)
      .map(([k]) => labels.teams[Number(k)])
      .filter((v): v is string => v !== undefined),
    positive: labelsOf(s.positiveTeams, labels.teams),
    negative: labelsOf(s.negativeTeams, labels.teams),
    split: namedSplit(s.split, ds),
  };
}

function readSplit(v: unknown): SplitRule | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.kind === 'teams') return { kind: 'teams' };
  if (typeof o.column !== 'string' || o.column.length > 200) return null;
  const nums = (x: unknown, n?: number) => Array.isArray(x) && x.length <= 4000 && x.every((y) => typeof y === 'number' && Number.isFinite(y)) && (n === undefined || x.length === n);
  // Two groups of the Compare window: the name is made here from what they are, never taken as sent.
  const pair = o.kind === 'categories' && isPairColumn(o.column) ? readPairRecipe(o.pair) : null;
  if (o.kind === 'categories' && isPairColumn(o.column) && !pair) return null;
  if (o.kind === 'categories' && nums(o.positive) && nums(o.negative))
    return {
      kind: 'categories',
      column: pair ? pairName(pair) : o.column,
      positive: o.positive as number[],
      negative: o.negative as number[],
      // The values a split on heat from tiles names (its indices are into them).
      ...(Array.isArray(o.labels) && o.labels.length <= 64 && o.labels.every((l) => typeof l === 'string' && l.length <= 200) ? { labels: o.labels as string[] } : {}),
      ...(pair ? { pair } : {}),
    };
  if (o.kind === 'range' && nums(o.positive, 2) && nums(o.negative, 2))
    return {
      kind: 'range',
      column: o.column,
      positive: o.positive as [number, number],
      negative: o.negative as [number, number],
    };
  return null;
}

function applyFilters(v: unknown): void {
  if (!v || typeof v !== 'object') return;
  const o = v as Partial<FilterSlice>;
  const st = useStore.getState();
  const ds = st.dataset;
  if (!ds) return;
  const out: FilterSpec[] = [];
  const list: { at: number; f: SavedFilter }[] = [];
  const wanted: string[] = [];
  const all = (Array.isArray(o.filters) ? o.filters.slice(0, 64) : []).map(readFilter).filter((f): f is SavedFilter => !!f);
  all.forEach((f, at) => {
    const spec = specOf(ds, f);
    if (spec) out.push(spec);
    else {
      list.push({ at, f });
      if ('column' in f && f.column && !ds.attrs.some((a) => a.name === f.column) && useColumnStore.getState().entries[f.column]) wanted.push(f.column);
    }
  });
  unread = list.length ? { rows: rootOf(ds), list, mine: out } : null;
  st.setFilters(out);
  if (wanted.length) void ensureColumns(wanted).then(readUnread, () => {});
  const hidden = new Set(indicesOf(o.hidden, ds.teamLabels));
  ds.teamLabels.forEach((_, i) => {
    const hide = hidden.has(i);
    if ((useStore.getState().teamVisibility[i] === false) !== hide) useStore.getState().toggleTeam(i, !hide);
  });
  const pos = indicesOf(o.positive, ds.teamLabels);
  const neg = indicesOf(o.negative, ds.teamLabels);
  if (pos.length || neg.length) useStore.getState().setTeamSplit(pos, neg);
  const split = readSplit(o.split);
  if (split) useStore.getState().setSplit((named = ownSplit(split, ds)));
}

/** The app's view slices. `engine` gives the live playhead. */
export function appSlices(engine: () => Engine | null): ViewSlice[] {
  /** The play clock's line the engine plays from (`lineClock`), and the engine's clock made from it. */
  let driven: { clock: () => number | null; line: LineClock } | null = null;
  return [
    {
      key: 'tab',
      // A workspace picks its mode, the figure overlay comes and goes.
      settles: ['mode', 'figures', 'filters', 'play'],
      deps: () => [useRaceStore.getState().tab],
      capture: () => useRaceStore.getState().tab,
      apply: (v) => {
        if (typeof v === 'string' && (TABS as readonly string[]).includes(v) && useRaceStore.getState().tab !== v) useRaceStore.getState().setTab(v as (typeof TABS)[number]);
      },
    },
    {
      key: 'mode',
      // The figure overlay (team mode on the heatmap) puts its own data, match and time in.
      settles: ['figures', 'filters', 'play'],
      deps: () => [useStore.getState().mode],
      capture: () => useStore.getState().mode,
      apply: (v) => {
        if (typeof v === 'string' && (MODES as string[]).includes(v) && useStore.getState().mode !== v) useStore.getState().setMode(v as ViewMode);
      },
    },
    {
      key: 'heat',
      deps: () => [useStore.getState().heat],
      capture: heatOf,
      apply: (v) => {
        const cur = heatOf();
        const next = shaped(cur, v, {
          nullable: HEAT_NULL,
          records: new Set(['dirSourceBy']),
        }) as Record<string, unknown>;
        // A choice the viewer does not know is not taken (a string is not yet one of the choices).
        if (!HEAT_DISPLAYS.includes(next.display as string)) next.display = cur.display;
        if (next.barStyle === 'peaks' || next.barStyle === 'spikes') next.barStyle = 'hexagons';
        if (!BAR_STYLES.includes(next.barStyle as string)) next.barStyle = cur.barStyle;
        if (next.barHeightScale !== 'linear' && next.barHeightScale !== 'log') next.barHeightScale = cur.barHeightScale;
        useStore.getState().patchHeat(next as never);
      },
    },
    {
      key: 'figures',
      deps: () => [useStore.getState().team, useStore.getState().dataset],
      capture: () => {
        const s = useStore.getState();
        const { session, ...team } = s.team;
        // Which match by its name: only where that may go (left out, the others keep theirs).
        return { ...team, ...(dataMayGo() ? { match: session >= 0 ? (s.dataset?.sessionLabels[session] ?? null) : null } : {}) };
      },
      open: dataMayGo,
      rest: true,
      apply: (v) => {
        const s = useStore.getState();
        const { session: _s, ...team } = s.team;
        const next = shaped(team, v);
        const name = v && typeof v === 'object' ? (v as { match?: unknown }).match : undefined;
        const session = name === null ? -1 : typeof name === 'string' ? (s.dataset?.sessionLabels.indexOf(name) ?? -1) : s.team.session;
        s.patchTeam({
          ...next,
          session: name === undefined || (typeof name === 'string' && session < 0) ? s.team.session : session,
        });
      },
    },
    {
      key: 'lines',
      deps: () => [useStore.getState().lines],
      // With the fields it may lack filled in as `apply` fills them: the same lines read the same everywhere.
      capture: () => ({ maxJump: null, view: 'heat', ...useStore.getState().lines }),
      apply: (v) => useStore.getState().patchLines(shaped({ maxJump: null, view: 'heat', ...useStore.getState().lines }, v, { nullable: LINE_NULL })),
    },
    {
      key: 'timeline',
      deps: () => {
        const t = useStore.getState().timeline;
        const r = useRoundStore.getState();
        return [t.mode, t.window, t.loop, t.windowSeconds, t.fadeOut, t.defaultLifetime, t.span, r.end, r.skip];
      },
      // With what happens at a round's end and whether its preparation is skipped: everyone passes the ends alike.
      capture: () => ({ ...pick(useStore.getState().timeline, TIMELINE_KEYS), span: useStore.getState().timeline.span ?? null, roundEnd: useRoundStore.getState().end as string, roundSkip: useRoundStore.getState().skip }),
      apply: (v) => {
        useStore.getState().patchTimeline({ ...shaped(pick(useStore.getState().timeline, TIMELINE_KEYS), v), span: spanFrom((v as { span?: unknown } | null)?.span) });
        const r = useRoundStore.getState();
        const x = shaped({ roundEnd: r.end as string, roundSkip: r.skip }, v);
        // Not kept as this viewer's own choice.
        useRoundStore.setState({ end: ROUND_ENDS.includes(x.roundEnd as RoundEnd) ? (x.roundEnd as RoundEnd) : r.end, skip: x.roundSkip });
      },
    },
    {
      key: 'filters',
      deps: () => {
        settleSplit();
        const s = useStore.getState();
        return [s.filters, s.teamVisibility, s.positiveTeams, s.negativeTeams, s.split, s.dataset];
      },
      capture: captureFilters,
      open: dataMayGo,
      apply: applyFilters,
    },
    {
      // The parallel view's cut (`FlyCamera.cut`): how deep past the front of what is in view, and the slice.
      // Only a parallel view has one: a viewer not in one keeps it for when it is, and leaving
      // the parallel view (which ends this viewer's cut) is not news for the others.
      key: 'cut',
      deps: () => [useStore.getState().camera.cut, useStore.getState().camera.projection],
      capture: () => {
        const c = useStore.getState().camera;
        if (c.projection === 'orthographic') sharedCut = { depth: c.cut.depth, slab: c.cut.slab };
        return sharedCut;
      },
      apply: (v) => {
        const c = useStore.getState().camera;
        const x = (v ?? {}) as { depth?: unknown; slab?: unknown };
        const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 1e9;
        if (!ok(x.depth) || !ok(x.slab)) return;
        sharedCut = { depth: x.depth, slab: x.slab };
        if (c.projection === 'orthographic') useStore.getState().patchCamera({ cut: sharedCut });
      },
    },
    {
      key: 'slice',
      deps: () => [useStore.getState().slice],
      capture: () => useStore.getState().slice,
      apply: (v) => useStore.getState().patchSlice({ ...shaped(useStore.getState().slice, v), ...cutParts(v) }),
    },
    {
      key: 'layers',
      deps: () => {
        const o = useObjectivesStore.getState();
        const c = useContourPrefs.getState();
        const i = useInspectStore.getState();
        return [o.on, o.labels, o.layers, o.allModes, c.on, c.width, i.heatLabels, i.heatLabelCount];
      },
      capture: () => {
        const o = useObjectivesStore.getState();
        const c = useContourPrefs.getState();
        const i = useInspectStore.getState();
        return {
          objectives: o.on,
          objectiveLabels: o.labels,
          // Which kinds of objectives show, and battles of several modes at once: the same objectives everywhere.
          objectiveLayers: o.layers,
          objectiveAllModes: o.allModes,
          contours: c.on,
          contourWidth: c.width,
          heatLabels: i.heatLabels,
          heatLabelCount: i.heatLabelCount,
        };
      },
      apply: (v) => {
        const o = useObjectivesStore.getState();
        const c = useContourPrefs.getState();
        const i = useInspectStore.getState();
        const x = shaped(
          {
            objectives: o.on,
            objectiveLabels: o.labels,
            objectiveLayers: o.layers,
            objectiveAllModes: o.allModes,
            contours: c.on,
            contourWidth: c.width,
            heatLabels: i.heatLabels,
            heatLabelCount: i.heatLabelCount,
          },
          v,
        );
        if (o.on !== x.objectives) o.setOn(x.objectives);
        if (o.labels !== x.objectiveLabels) o.setLabels(x.objectiveLabels);
        for (const [layer, on] of Object.entries(x.objectiveLayers) as [ObjectiveLayer, boolean][]) if (o.layers[layer] !== on) o.setLayer(layer, on);
        if (o.allModes !== x.objectiveAllModes) o.setAllModes(x.objectiveAllModes);
        if (c.on !== x.contours || c.width !== x.contourWidth) c.set({ on: x.contours, width: x.contourWidth });
        if (i.heatLabels !== x.heatLabels || i.heatLabelCount !== x.heatLabelCount)
          i.patch({
            heatLabels: x.heatLabels,
            heatLabelCount: x.heatLabelCount,
          });
      },
    },
    {
      key: 'replay',
      deps: () => {
        const r = useReplayStore.getState();
        return REPLAY_KEYS.map((k) => r[k]);
      },
      capture: () => pick(useReplayStore.getState(), REPLAY_KEYS),
      apply: (v) => {
        const cur = pick(useReplayStore.getState(), REPLAY_KEYS);
        useReplayStore.setState(checkedReplay(cur, shaped(cur, v, { nullable: REPLAY_NULL })));
      },
    },
    {
      // The tactical display ("Show as tactical display"): on or off and how it looks, the same for everyone.
      // Not its quality (what this device's GPU affords) nor its director (it moves the camera, which stays each one's own).
      key: 'look',
      deps: () => [useReplayStore.getState().look],
      capture: () => lookShared(useReplayStore.getState().look),
      apply: (v) => {
        const cur = useReplayStore.getState().look;
        const next = shaped(lookShared(cur), v) as Partial<TacticalLook>;
        if (next.colour !== undefined && !LOOK_COLOURS.includes(next.colour)) delete next.colour;
        if (LOOK_SHARED.some((k) => next[k] !== undefined && next[k] !== cur[k])) useReplayStore.getState().setLook(next);
      },
    },
    // Not here: the unit followed in the replay and the car chased in the race view. They are the camera's (until
    // 2026-12-12 the host following a unit locked every member's camera onto it, S5): they travel with the camera
    // (`followLive.ts`), and only a member following that camera takes them up.
    {
      // The finding picked in Insights: its place outlined and its events marked, for everyone
      // (its filters go with `filters`, the camera framed on it with the host's camera).
      key: 'insight',
      deps: () => [useInsightHighlight.getState().id, useInsightHighlight.getState().place],
      capture: () => {
        const h = useInsightHighlight.getState();
        return h.id && h.place ? { id: h.id, place: h.place } : null;
      },
      open: dataMayGo,
      apply: (v) => {
        const redraw = () => engine()?.invalidate(2);
        const o = (v ?? null) as { id?: unknown; place?: Partial<SharedPlace> } | null;
        const p = o?.place;
        const n = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
        const pts = (x: unknown, k: number) => Array.isArray(x) && x.length <= 4000 && x.every((q) => Array.isArray(q) && q.length === k && q.every(n));
        if (!o || typeof o.id !== 'string' || o.id.length > 200 || !p || ![p.x, p.z, p.radius, p.floor, p.ceil].every(n) || !pts(p.points, 3) || (p.hull !== undefined && !pts(p.hull, 2))) {
          if (useInsightHighlight.getState().id) clearHighlight(redraw);
          return;
        }
        const cur = useInsightHighlight.getState();
        if (cur.id === o.id && JSON.stringify(cur.place) === JSON.stringify(p)) return;
        showHighlight(o.id, placeOf(p as SharedPlace), null, redraw);
      },
    },
    {
      // The caster filming a moment: the same moment for everyone, with its subtitles and the subjects ringed
      // (the playhead goes with `play`; a member who follows someone's camera keeps that camera, the caster's waits).
      key: 'caster',
      deps: () => {
        const c = useCinema.getState();
        return [c.moment, c.on, c.subtitles];
      },
      // Not whether this viewer took the camera over: that is its own.
      capture: () => {
        const c = useCinema.getState();
        return { on: c.on, subtitles: c.subtitles, moment: c.moment, match: c.moment ? (c.src?.match.id ?? null) : null };
      },
      open: dataMayGo,
      apply: (v) => {
        if (!v || typeof v !== 'object') return;
        const o = v as { on?: unknown; subtitles?: unknown; moment?: unknown; match?: unknown };
        const c = useCinema.getState();
        const on = typeof o.on === 'boolean' ? o.on : c.on;
        const subtitles = typeof o.subtitles === 'boolean' ? o.subtitles : c.subtitles;
        if (on !== c.on || subtitles !== c.subtitles) c.set({ on, subtitles });
        const m = o.moment as Moment | null;
        const ok = !!m && typeof m === 'object' && typeof m.id === 'string' && [m.time, m.from, m.to, m.x, m.y, m.z, m.round, m.actor, m.other].every((x) => typeof x === 'number' && Number.isFinite(x));
        if (!ok) {
          if (c.moment) stopCinema();
          return;
        }
        // Someone's camera followed here (full sync, follow): the caster's own camera waits, its words and rings show.
        const held = useSessionStore.getState().followPeer !== null;
        if (c.moment?.id === m.id && c.src) {
          if (held && !c.held) c.set({ held });
          return;
        }
        // The moment's players are numbered in the loaded data, as the caster that found it counts them (not in the
        // figure overlay's that stands in for it on the heatmap in the replay: that one names each player per match),
        // in the match the caster named.
        const st = useStore.getState();
        const ds = loadedDataset();
        const match = ds && typeof o.match === 'string' ? (matchesOf(ds).entries.find((e) => e.id === o.match) ?? null) : null;
        const src = ds && match ? castSource(ds, match) : null;
        if (!src) return;
        // The caster films in the replay: this viewer goes there too (out of it, its film would stop at once, and
        // that stop would reach the others as a change of this viewer's).
        if (st.mode !== 'team') st.setMode('team');
        const s = useCinema.getState();
        s.set({ moment: m, src, held, shot: s.shot + 1, pendingPlay: false });
      },
    },
    {
      key: 'race',
      deps: () => {
        const r = useRaceStore.getState();
        return [r.view, r.hidden, r.referenceId, r.focusId, r.selected, r.replay.mode, r.replay.anchorS, r.replay.loop];
      },
      capture: () => {
        const r = useRaceStore.getState();
        return {
          view: r.view,
          // The laps by their ids, which name them: only where those may go (left out, the others keep theirs).
          ...(lapsMayGo() ? { hidden: r.hidden, referenceId: r.referenceId, focusId: r.focusId, selected: r.selected } : {}),
          mode: r.replay.mode,
          anchorS: r.replay.anchorS,
          loop: r.replay.loop,
        };
      },
      open: lapsMayGo,
      rest: true,
      apply: (v) => {
        const r = useRaceStore.getState();
        const cur = {
          view: r.view,
          hidden: r.hidden,
          referenceId: r.referenceId,
          focusId: r.focusId,
          selected: r.selected,
          mode: r.replay.mode,
          anchorS: r.replay.anchorS,
          loop: r.replay.loop,
        };
        const x = shaped(cur, v, {
          nullable: new Set(['referenceId', 'focusId', 'selected', 'graphs']),
          records: new Set(['hidden']),
        });
        const mode = (['start', 'anchor', 'locked'] as const).includes(x.mode) ? x.mode : r.replay.mode;
        const view = { ...x.view, map: RACE_MAPS.includes(x.view.map) ? x.view.map : r.view.map, carLook: x.view.carLook === 'game' || x.view.carLook === 'laps' ? x.view.carLook : r.view.carLook };
        r.followRace({ view, hidden: x.hidden, referenceId: x.referenceId, focusId: x.focusId, selected: x.selected, replay: { mode, anchorS: x.anchorS, loop: x.loop } });
      },
    },
    {
      key: 'match',
      deps: () => [useMatchStore.getState().open, useMatchStore.getState().round],
      capture: () => ({
        open: useMatchStore.getState().open,
        round: useMatchStore.getState().round,
      }),
      apply: (v) => {
        const m = useMatchStore.getState();
        const x = shaped({ open: m.open, round: m.round }, v, {
          nullable: new Set(['round']),
        });
        if (x.open !== m.open) m.setOpen(x.open);
        if (x.round !== useMatchStore.getState().round && (x.round === null || Number.isInteger(x.round))) useMatchStore.getState().setRound(x.round);
      },
    },
    {
      key: 'vehicle',
      deps: () => {
        const s = useVehicleStore.getState();
        return VEHICLE_KEYS.map((k) => s[k]);
      },
      capture: () => pick(useVehicleStore.getState(), VEHICLE_KEYS),
      open: dataMayGo,
      apply: (v) =>
        useVehicleStore.getState().patch(
          shaped(pick(useVehicleStore.getState(), VEHICLE_KEYS), v, {
            nullable: VEHICLE_NULL,
          }),
        ),
    },
    // The Vehicles tab's hit analysis: the same hits (the host's pack), vehicle, filters and heat (`sessionHits.ts`).
    hitsSlice(hitsSide, () => import('../vehicle/mass/client')),
    {
      key: 'board',
      deps: () => {
        const p = usePlanStore.getState();
        return [p.step, p.routesActiveOnly];
      },
      capture: () => ({
        step: usePlanStore.getState().step,
        routesActiveOnly: usePlanStore.getState().routesActiveOnly,
      }),
      apply: (v) => {
        const p = usePlanStore.getState();
        const x = shaped({ step: p.step, routesActiveOnly: p.routesActiveOnly }, v);
        if (x.step !== p.step && !p.playing) p.setStep(Math.round(x.step));
        if (x.routesActiveOnly !== p.routesActiveOnly) usePlanStore.setState({ routesActiveOnly: x.routesActiveOnly });
      },
    },
    {
      // Which of a pick's matches load whole (`data/wholeMatches.ts`): members pick the same ones by name from their files.
      key: 'matches',
      deps: () => [useMatchSubset.getState().mode, useMatchSubset.getState().choice, useMatchSubset.getState().loaded, useStore.getState().dataset],
      // Matches picked by hand by their names: only once all of them are loaded and may go (left out, the others keep theirs).
      capture: () => {
        const { mode, choice } = useMatchSubset.getState();
        const ids = subsetNow()?.ids;
        if (!choice.hand.length || (dataMayGo() && choice.hand.every((h) => ids?.includes(h)))) return { mode, choice };
        const { hand: _hand, ...rest } = choice;
        return { mode, choice: rest };
      },
      open: dataMayGo,
      rest: true,
      apply: (v) => {
        const s = useMatchSubset.getState();
        const x = shaped({ mode: s.mode, choice: s.choice }, v);
        const c = x.choice;
        const choice = {
          ...c,
          order: ORDERS.includes(c.order) ? c.order : s.choice.order,
          balance: BALANCES.includes(c.balance) ? c.balance : s.choice.balance,
          hand: Array.isArray(c.hand) ? c.hand.filter((h): h is string => typeof h === 'string') : s.choice.hand,
          seed: Math.max(1, Math.floor(c.seed)) || 1,
          count: Math.max(0, Math.floor(c.count)) || 0,
        };
        useMatchSubset.setState({ mode: FIT_MODES.includes(x.mode) ? x.mode : s.mode, choice });
      },
    },
    {
      // The scene around the data: the axes mirrored (where everything stands), the grid and axes, and how a
      // layout's spawns show (which, and lines to what they belong to): the same picture for everyone.
      key: 'scene',
      deps: () => {
        const s = useStore.getState();
        const sp = useSpawnDisplay.getState();
        return [s.camera.mirror, s.showGrid, s.showAxes, sp.mode, sp.lines, sp.owner, sp.team, sp.stage];
      },
      capture: () => {
        const s = useStore.getState();
        const sp = useSpawnDisplay.getState();
        return { mirror: s.camera.mirror, grid: s.showGrid, axes: s.showAxes, spawns: sp.mode, spawnLines: sp.lines, spawnOwner: sp.owner, spawnTeam: sp.team, spawnStage: sp.stage };
      },
      apply: (v) => {
        const s = useStore.getState();
        const sp = useSpawnDisplay.getState();
        const x = shaped(
          { mirror: s.camera.mirror, grid: s.showGrid, axes: s.showAxes, spawns: sp.mode as string, spawnLines: sp.lines, spawnOwner: sp.owner, spawnTeam: sp.team, spawnStage: sp.stage },
          v,
          { nullable: new Set(['spawnOwner', 'spawnTeam', 'spawnStage']) },
        );
        if (JSON.stringify(x.mirror) !== JSON.stringify(s.camera.mirror)) s.patchCamera({ mirror: x.mirror });
        if (x.grid !== s.showGrid) s.toggle('showGrid');
        if (x.axes !== s.showAxes) s.toggle('showAxes');
        if (x.spawns !== sp.mode && (SPAWN_MODES as string[]).includes(x.spawns)) sp.setMode(x.spawns as (typeof SPAWN_MODES)[number]);
        if (x.spawnLines !== sp.lines) sp.setLines(x.spawnLines);
        const num = (n: unknown) => (n === null || (typeof n === 'number' && Number.isInteger(n)) ? (n as number | null) : undefined);
        const owner = x.spawnOwner === null || typeof x.spawnOwner === 'string' ? x.spawnOwner : sp.owner;
        const team = num(x.spawnTeam) === undefined ? sp.team : num(x.spawnTeam)!;
        const stage = num(x.spawnStage) === undefined ? sp.stage : num(x.spawnStage)!;
        if (owner !== sp.owner || team !== sp.team || stage !== sp.stage) sp.setFilter({ owner, team, stage });
      },
    },
    ...matchSlices(),
    // ---------------------------------------------------------------- the clocks
    {
      key: 'play',
      deps: () => {
        const t = useStore.getState().timeline;
        return [t.playing, t.speed, t.reverse, t.seekNonce];
      },
      capture: () => {
        const t = useStore.getState().timeline;
        return {
          playing: t.playing,
          speed: t.speed,
          reverse: !!t.reverse,
          n: t.seekNonce,
        };
      },
      apply: (v) => {
        const c = v as ClockValue;
        const st = useStore.getState();
        if (st.timeline.speed !== c.speed || !!st.timeline.reverse !== c.reverse)
          st.patchTimeline({
            speed: Math.max(0.01, Math.abs(c.speed)),
            reverse: c.reverse,
          });
        if (st.timeline.playing !== c.playing) useStore.getState().setPlaying(c.playing);
      },
      clock: {
        // Paused and easing to where someone dragged the timeline: that is its time already. Playing from the
        // session's clock: the time it says now (the frame's playhead is up to a frame old). Sought but not
        // drawn yet: the time sought (a seek and a play in one go made the line from the place left).
        time: () => {
          const e = engine();
          const st = useStore.getState();
          const tl = st.timeline;
          // A seek the engine has not drawn yet (a slow frame): the time sought, not the frame before's, and
          // inside the range played, as the frame will show it.
          // In the data's own time (`sharedTime.ts`): viewers whose datasets begin at different rows share it.
          const origin = datasetOrigin(st.dataset);
          if (!e || e.seekShown !== tl.seekNonce) {
            const [lo, hi] = playedRange(st.dataset, st.mode, st.team.session);
            return origin + (hi > lo ? Math.min(hi, Math.max(lo, tl.playhead)) : tl.playhead);
          }
          return origin + (e.glideTarget ?? e.sessionClock?.() ?? e.live.playhead);
        },
        seek: (t) => useStore.getState().seek(t - playOrigin()),
        nudge: (dt) => {
          const e = engine();
          if (e) e.catchUp = dt;
          else useStore.getState().seek(useStore.getState().timeline.playhead + dt);
        },
        drive: (a, serverNow) => {
          const e = engine();
          if (!e) return;
          playbackDriver.session = !!a;
          if (!a) {
            e.sessionClock = null;
            e.sessionLine = null;
            driven = null;
            return;
          }
          // The line holds while the play state it was made for does (a seek, pause or new speed here ends it
          // at once: this viewer's own until the sync says the new line).
          const tl = useStore.getState().timeline;
          const made = { n: tl.seekNonce, speed: tl.speed, reverse: !!tl.reverse };
          // The line in the data's own time, read in this viewer's dataset time on each frame (its time 0 may move).
          // Playing by itself (no line yet, a member whose first rows came before the session's line): eased over
          // from its own playhead, unless a seek of its own waits to be drawn (that is where it is, not eased to).
          const own = e.seekShown === tl.seekNonce ? () => e.live.playhead + playOrigin() : null;
          const prev = tl.playing ? (e.sessionClock ? sharedClock(e.sessionClock, playOrigin) : own) : null;
          const line = lineClock(a, serverNow, prev, () => {
            const t = useStore.getState().timeline;
            return t.playing && t.seekNonce === made.n && t.speed === made.speed && !!t.reverse === made.reverse;
          });
          e.sessionClock = sharedClock(line, () => -playOrigin());
          e.sessionLine = sharedClock(line.line, () => -playOrigin());
          driven = { clock: e.sessionClock, line };
        },
        // The line itself while the engine plays from it (not the moment of easing onto it): the data's own time.
        lineTime: () => {
          const e = engine();
          return e && driven && e.sessionClock === driven.clock ? driven.line.line() : null;
        },
        glide: (t) => {
          const e = engine();
          if (e) {
            e.glideTarget = t - playOrigin();
            e.invalidate(1);
          } else useStore.getState().seek(t - playOrigin());
        },
      },
    },
    {
      key: 'raceplay',
      deps: () => {
        const r = useRaceStore.getState().replay;
        return [r.playing, r.speed, raceClock.seeks];
      },
      capture: () => {
        const r = useRaceStore.getState().replay;
        return { playing: r.playing, speed: r.speed, reverse: false, n: raceClock.seeks };
      },
      apply: (v) => {
        const c = v as ClockValue;
        const r = useRaceStore.getState().replay;
        if (r.playing !== c.playing || r.speed !== c.speed)
          useRaceStore.getState().patchReplay({
            playing: c.playing,
            speed: Math.max(0.01, Math.abs(c.speed)),
          });
      },
      clock: {
        // Playing from the session's clock: the time it says now (the frame's is up to a frame old).
        time: () => engine()?.raceSessionClock?.() ?? raceClock.time,
        seek: (t) => raceClock.set(Math.max(0, t)),
        // As the data's playback: one line for everyone, until a seek, a pause or a new speed here.
        drive: (a, serverNow) => {
          const e = engine();
          if (!e) return;
          if (!a) {
            e.raceSessionClock = null;
            return;
          }
          const r = useRaceStore.getState().replay;
          const made = { n: raceClock.seeks, speed: r.speed };
          e.raceSessionClock = lineClock(a, serverNow, r.playing ? e.raceSessionClock : null, () => {
            const x = useRaceStore.getState().replay;
            return x.playing && raceClock.seeks === made.n && x.speed === made.speed;
          });
        },
      },
    },
    {
      key: 'boardplay',
      deps: () => {
        const p = usePlanStore.getState();
        return [p.playing, p.scrub];
      },
      capture: () => ({
        playing: usePlanStore.getState().playing,
        speed: 1,
        reverse: false,
      }),
      apply: (v) => {
        const c = v as ClockValue;
        const p = usePlanStore.getState();
        if (p.playing !== c.playing) p.play(c.playing);
      },
      clock: {
        time: () => {
          const p = usePlanStore.getState();
          const e = engine();
          return p.playing ? (e?.boardSessionClock?.() ?? e?.boardPlayTime ?? p.playTime) : (p.scrub ?? p.playTime);
        },
        // One line for everyone while the plan plays (a pause or a new start here ends it).
        drive: (a, serverNow) => {
          const e = engine();
          if (!e) return;
          if (!a) {
            e.boardSessionClock = null;
            return;
          }
          const p = usePlanStore.getState();
          e.boardSessionClock = lineClock(a, serverNow, p.playing ? e.boardSessionClock : null, () => usePlanStore.getState().playing);
        },
        seek: (t) => {
          const p = usePlanStore.getState();
          const at = Math.max(0, t);
          if (p.playing) {
            p.setPlayTime(at);
            const e = engine();
            if (e) e.boardPlayTime = at;
          } else p.setScrub(at);
        },
      },
    },
  ];
}

/** What a slice is called in the UI: a message key under `session.sync.what.`. */
export const SLICE_WORDS: Record<string, string> = {
  tab: 'tab',
  mode: 'mode',
  heat: 'heat',
  figures: 'figures',
  lines: 'lines',
  timeline: 'timeline',
  filters: 'filters',
  slice: 'slice',
  cut: 'cut',
  layers: 'layers',
  replay: 'replay',
  look: 'replay',
  insight: 'insight',
  caster: 'caster',
  race: 'race',
  match: 'match',
  vehicle: 'vehicle',
  hits: 'vehicle',
  board: 'board',
  matches: 'match',
  scene: 'layers',
  misses: 'heat',
  areas: 'filters',
  second: 'match',
  people: 'figures',
  debrief: 'board',
  groups: 'compare',
  bar: 'compare',
  racemass: 'race',
  play: 'play',
  raceplay: 'play',
  boardplay: 'play',
};

/** The loaded data's time 0 in its source's own time: the play clock's offset (`sharedTime.ts`). */
function playOrigin(): number {
  return datasetOrigin(useStore.getState().dataset);
}
