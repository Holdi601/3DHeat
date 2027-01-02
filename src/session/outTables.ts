/**
 * What of this viewer goes to the others in a session, and on whose word (`outRules.ts`): every slice of the view, every
 * shared document, every kind of message. A new one, or a new field of one, goes to nobody until it has a line here; the
 * compiler asks for the line where there is a type, `outGate.test.ts` for the rest.
 *
 * `free`, `typed`: the camera, the playhead, how things are drawn, what someone drew or wrote. What is taken out of a
 * recording is `data`, `laps` or `names`; the name of a map `level`; the name of a file `never`.
 */

import type { ChartFilter, ChartSpec, Measure } from '../charts/types';
import type { ExprChartData, ExprChartSide, ExprChartSpec } from '../charts/exprSpec';
import type { BinDef, CalcColumn, Dashboard, FilterDef, Hierarchy, MeasureDef, Page, Tile, TileOpts } from '../dashboards/model';
import type { LineSettings } from '../data/lines';
import type { MatchFilter, SubsetChoice } from '../data/wholeMatches';
import { anchorSubject, type Anchor, type AnchorKind, type RowSig } from '../notes/anchors';
import type { AnalysisDoc, BlockType, DataNote, DocBlock } from '../notes/model';
import type { SharedChartBlock } from '../notes/sharedChart';
import { mapKey } from '../state/madeOn';
import type { RaceView } from '../state/raceStore';
import type { DisplayAids, LabelRule } from '../state/replayStore';
import type { SavedFilter, ViewState } from '../state/savedViews';
import type { HeatSettings, TeamSettings, TimelineSettings } from '../state/store';
import type { PlanDebrief } from '../tactics/debriefModel';
import type { PlanMission } from '../tactics/missionLink';
import type { Plan, PlanArea, PlanArrow, PlanDrawing, PlanFigure, PlanLayer, PlanNote } from '../tactics/plan';
import type { GoCode, PlanTask } from '../tactics/tasks';
import type { TileHeatShare } from '../render/heatTiles/tileHeat';
import type { GlobePin } from '../globe/pins';
import type { Bookmark } from '../ui/replay/bookmarks';
import type { Sign } from '../volumes/signs/sign';
import type { Volume } from '../volumes/volume';
import type { MarkPin, MarkStroke } from './marks';
import { NO, outBy, undecided, type Ctx, type Fields, type Rule } from './outRules';
import type { Need, Offer, RoomState } from './room';

const F = 'free' as const;
const T = 'typed' as const;
/** `of`, or this in its place. */
const or = (of: Rule, held: unknown): Rule => ({ of, held });
const rec = <X>(fields: Fields<X>): Rule => ({ fields });
/** All of its fields, or none of it: half of it would mean something else. */
const whole = <X>(fields: Fields<X>): Rule => ({
  by: (v, c, at) => {
    const x = outBy({ fields }, v, c, at) as object;
    return x === v || (typeof x === 'object' && v && Object.keys(x).length === Object.keys(v).length) ? x : NO;
  },
});
const list = (each: Rule): Rule => ({ each, drop: true });

/** Drawn, driven or shown by what it is made of: everything there may name is taken as typed on the board. */
const every = <X>(fields: { [K in keyof Required<X>]: typeof F | typeof T }): Rule => ({ fields });

/** What was on screen when it was made (`state/madeOn.ts`) is what is open now: its names (and its picture) may go. */
function made(on: unknown, c: Ctx): { names: Ctx; picture: boolean } {
  if (typeof on !== 'string') return { names: c, picture: false };
  const [data, map, laps] = on.split('|');
  const names = !data || (c.data && data === c.key);
  return { names: { ...c, data: names, has: () => true, real: c.real ?? c }, picture: names && (!map || (c.level && map === mapKey(c.map))) && (!laps || (c.laps && laps === c.lapsKey)) };
}

// ------------------------------------------------------------ settings

/** How 3DHeat draws: words of its own, numbers, yes and no. */
const HEAT: Fields<HeatSettings> = {
  radius: F, centerIntensity: F, edgeIntensity: F, falloff: F, saturation: F, floor: F, minPixelRadius: F, maxPixelRadius: F, zoomInvariant: F, followExposure: F, exposureLocked: F, showLegend: F,
  splitShares: F, splitPer: F, splitRate: F, rateMinSamples: F, ratePrior: F, rateSpan: F, groundProjected: F, smoothRamp: F, useCurve: F, curve: F, response: F, cullNear: F, cullFar: F, cullPlanar: F,
  cullGeometry: F, occlusion: F, hideBehindGround: F, teamBoost: F, teamPalette: F, teamPaletteActive: F, scheme: F, dirSource: F, wedgeOpening: F, wedgeSoftness: F, dirField: F, dirFieldAnimate: F,
  dirFieldSpacing: F, dirOnClick: F, money: F, display: F, surfaceOpacity: F, projectDown: F, volumeOpacity: F, volumeBand: F, barStyle: F, barSize: F, barHeight: F, barSharpness: F, barHeightScale: F,
  barGlowFrom: F, barGlow: F,
  // Columns of the data.
  dirSourceBy: 'data', weightBy: 'data',
};
const FIGURES: Fields<TeamSettings & { match: string | null }> = {
  cubeSize: F, showLookDirection: F, lookLength: F, trailSeconds: F, interpolate: F, showRawSamples: F, figures: F, figureScale: F, figurePixels: F, modelDetail: F, farMode: F, symbolStyle: F, symbolPx: F,
  mySide: F, symbolOthers: F, symbolTicks: F, weaponMarks: F, weapons: F, abilities: F, abilityNames: F, abilityTargets: F, abilityRings: F, abilitySigns: F, abilityEffects: F, abilityRanges: F, shots: F,
  explosions: F, gadgets: F, effects: F, fires: F, hitMarks: F, hitMarkSeconds: F, hitMarkFloat: F, hitMarkHide: F, fogMode: F, hitMarkScale: F, aimLines: F, unitsHidden: 'data', session: 'data', match: 'data',
};
const LINES: Fields<LineSettings> = { column: 'data', starts: 'data', ends: 'data', points: 'data', maxJump: F, view: F };
const AIDS: Fields<DisplayAids> = {
  vectors: F, vectorSeconds: F, pathAhead: F, attitudeLines: F, radar: F, locks: F, links: F, engagement: F, lineOfSight: F, pilotSight: F, lockLabels: F, engagements: F, engageBy: F, engageBefore: F,
  engageAfter: F, engagementRange: F, look: F, lookFov: F, lookFull: F, aim: F, salvos: F, salvoKeep: F, camera: F,
};
const TIMELINE: Fields<Omit<TimelineSettings, 'seekNonce' | 'playing'>> = { mode: F, window: F, playhead: F, speed: F, loop: F, reverse: F, windowSeconds: F, span: F, fadeOut: F, defaultLifetime: F };
const RACE_VIEW: Fields<RaceView> = {
  lines: F, map: F, cars: F, carShapes: F, carLook: F, carScale: F, telemetry: F, labels: F, charts: F, surface: F, hudDetails: F,
  // Channels of the laps.
  graphs: 'laps',
};
const CLOCK: Rule = { fields: { playing: F, speed: F, reverse: F, n: F } };

/** The slices of the view (`viewSlices.ts`). `own`: one that asks for a yes of its own (`goesOut.ts`, `mayGoOut`). */
export const SLICES: Record<string, Rule | 'own'> = {
  tab: F,
  mode: F,
  heat: { fields: HEAT },
  figures: { fields: FIGURES },
  lines: { fields: LINES },
  timeline: { fields: { mode: F, window: F, loop: F, windowSeconds: F, fadeOut: F, defaultLifetime: F, span: F, roundEnd: F, roundSkip: F } },
  filters: 'data',
  cut: F,
  slice: F,
  layers: { fields: { objectives: F, objectiveLabels: F, objectiveLayers: F, objectiveAllModes: F, contours: F, contourWidth: F, heatLabels: F, heatLabelCount: F } },
  replay: {
    fields: {
      labels: F, declutter: F, labelAi: F, overlayLabels: F, overlayMarkers: F, aids: { fields: AIDS }, map: F, mapTrail: F, mapNames: F, hud: F, labelScale: F, subtitles: F, geo: F, limits: F, buildings: F,
      ranges: F, dropLines: F, pauseOnEvent: F,
      // Columns and values of the data, and players.
      labelFields: 'data', cardFields: 'data', cardFieldsGround: 'data', cardFieldsSea: 'data', cardFieldsPerson: 'data', graph: 'data', eventKinds: 'data', eventUnit: 'data', selected: 'data',
      labelRules: { each: rec<LabelRule>({ show: F, fields: 'data', priority: F }) },
      overlay: { fields: { groups: F, colour: F, only: 'data' } },
    },
  },
  look: F,
  insight: 'data',
  caster: 'data',
  race: { fields: { view: { fields: RACE_VIEW }, hidden: 'laps', referenceId: 'laps', focusId: 'laps', selected: 'laps', mode: F, anchorS: F, loop: F } },
  match: { fields: { open: F, round: F } },
  vehicle: 'data',
  hits: 'own',
  board: { fields: { step: F, routesActiveOnly: F } },
  matches: {
    fields: {
      mode: F,
      choice: rec<SubsetChoice>({ order: F, seed: F, balance: F, filter: rec<MatchFilter>({ map: 'data', mode: 'data', from: F, to: F, player: 'data', name: 'data' }), hand: 'names', count: F }),
    },
  },
  // (`spawnOwner`: of the map's layout.)
  scene: { fields: { mirror: F, grid: F, axes: F, spawns: F, spawnLines: F, spawnOwner: { by: (v, c) => (v === null || c.level ? v : NO) }, spawnTeam: F, spawnStage: F } },
  misses: { fields: { on: F, place: F, closer: F, count: F, show: F, bystanders: F, unitShow: F, unitRange: F, groupBy: F, matchMarks: F } },
  areas: F,
  bar: F,
  second: 'data',
  people: { fields: { roofs: F, moves: F, tint: F, damage: F } },
  debrief: F,
  // Which finding is picked: counted from the recording.
  teamwork: 'data',
  racemass: 'laps',
  groups: 'data',
  globe: {
    // The shapes of a file of one's own are named by that file.
    by: (v, c, at) => {
      const file = (v as { landSet?: unknown }).landSet === 'file';
      const own = file ? 'never' : F;
      return outBy({
        fields: {
          look: F, show: F, base: F, atmosphere: F, names: F, colShape: F, colHeight: F, colCurve: F, colWidth: F, colOpacity: F, colRamp: F, pathWidth: F, pathHeight: F, pathScale: F, pathRamp: F, pathOpacity: F,
          land: F, landSet: F, landFill: F, landLine: F, onlyPicked: F, lat: 'place', lon: 'place', ring: 'place', copies: F, units: F, unitTrail: F, unitNames: F, unitShots: F, picked: own, copiesAt: file ? 'never' : 'place', match: 'data',
        },
      }, v, c, at);
    },
  },
  globedata: {
    // The rows on the World map: of the recording, with the yes to it; the example that comes with 3DHeat; else of a file
    // of one's own: that it is one, which columns by number and how they are drawn, but nothing picked in it.
    by: (v, c, at) => {
      const { source } = v as { source?: unknown };
      const of: Rule = source === 'recording' ? 'data' : F;
      const picks: Rule = source === 'recording' ? 'data' : source === 'sample' || source === 'none' ? F : 'never';
      return outBy({
        fields: {
          source: F, rows: of, height: of, colour: of, order: of, charts: of, values: of, bands: of, gap: of, replayTrail: of,
          filters: picks, cell: picks, trackAlt: picks, trackGround: picks, trackTypes: picks, trackAirlines: picks, trackHours: picks, trackSources: picks, trackText: picks,
        },
      }, v, c, at);
    },
  },
  play: CLOCK,
  globeplay: CLOCK,
  globepaths: CLOCK,
  raceplay: CLOCK,
  boardplay: CLOCK,
};

// ------------------------------------------------------------ parts of the documents

/** A predicate or an expression: columns of the data, and values of it in quotes. */
const EXPR: Rule = { by: (v, c) => (typeof v === 'string' && (!v || (c.data && [...v.matchAll(/"([^"]*)"|'([^']*)'/g)].every((m) => c.has(m[1] ?? m[2])))) ? v : NO) };
/** `col:<a column>`, else a word of 3DHeat's. */
const GROUP: Rule = { by: (v, c) => (typeof v === 'string' && v.startsWith('col:') && !c.data ? NO : v) };

const SAVED_FILTER: Rule = {
  by: (v, c, at) => {
    const range = (v as SavedFilter | null)?.by === 'range';
    return outBy(range ? whole<Extract<SavedFilter, { by: 'range' }>>({ by: F, column: 'names', min: F, max: F }) : whole<{ by: string; column: string; values: string[] }>({ by: F, column: 'names', values: 'names' }), v, c, at);
  },
};
const SIGN: Rule = rec<Sign>({
  id: F, private: F, volumeId: F, title: T, mode: F, px: F, offset: F, yaw: F, scale: F, collapsed: F, upToNow: F, table: F, bar: F, from: F, at: F,
  spec: rec<ChartSpec>({
    kind: F, group: GROUP, stack: GROUP, x: 'data', y: 'data', time: F, diff: F, teams: 'names', sort: F, bins: F, top: F,
    measure: rec<Measure>({ kind: F, column: 'data', p: F }),
    filter: whole<ChartFilter>({ outcome: F, column: 'data', values: 'names' }),
  }),
});
const VOLUME: Rule = every<Volume>({ id: F, name: T, color: F, visible: F, op: F, shape: F });

const VIEW_FIELDS: Fields<ViewState> = {
  frame: F, on: F, mode: F, camera: F, timeline: rec(TIMELINE), slice: F, layers: F,
  filters: or({ each: SAVED_FILTER }, []),
  hiddenTeams: or('names', []),
  session: or('names', null),
  heat: { fields: HEAT },
  lines: { fields: LINES },
  volumes: { fields: { list: { each: VOLUME }, filter: F, selected: F } },
  signs: { each: SIGN },
  selection: { fields: { unit: or('names', null), follow: or('names', null), followMode: F } },
};
/** A view kept: of what was on screen then, wherever it is put in since. */
const VIEW: Rule = { by: (v, c, at) => outBy({ fields: VIEW_FIELDS }, v, made((v as { on?: unknown } | null)?.on, c.real ?? c).names, at) };

const DEBRIEF = rec<PlanDebrief>({ replay: or('never', ''), session: 'names', offset: F, units: or('names', {}), how: F, tolerance: F });
const LAYER = every<PlanLayer>({ id: F, name: T, visible: F, locked: F });
const FIGURE = every<PlanFigure>({ id: F, kind: F, team: F, label: T, layer: F, tracks: F, aims: F, keys: F, from: F, to: F, profile: F, speeds: F, vis: F });
const ARROW = every<PlanArrow>({ id: F, step: F, team: F, style: F, points: F, figure: F, lands: F, weapon: F, modes: F, mode: F, pauses: F, at: F, layer: F, legs: F, straight: F, look: F, group: F, formation: F, vis: F });
const AREA = every<PlanArea>({ id: F, step: F, team: F, centre: F, radius: F, label: T, layer: F, vis: F, expected: T });
const PLAN_NOTE = every<PlanNote>({ id: F, step: F, at: F, text: T, layer: F, color: F, size: F, show: F, start: F, duration: F, vis: F });
const DRAWING = every<PlanDrawing>({ id: F, step: F, kind: F, points: F, color: F, width: F, always: F, layer: F, vis: F });
const TASK = every<PlanTask>({
  id: F, kind: F, team: F, figures: F, step: F, layer: F, start: F, duration: F, on: F, points: F, bearing: F, arc: F, range: F, pattern: F, loops: F, dwell: F, spacing: F, speed: F, altitude: F, target: F,
  offset: F, trigger: F, state: F, label: T, game: F, vis: F,
});
const CODE = every<GoCode>({ id: F, name: T, at: F });
/** The mission a plan was read from: its units and its briefing are the board's; which file, and which map, are not. */
const MISSION = rec<PlanMission>({
  format: F, source: or('never', ''), map: { by: (v, c) => (c.level ? v : '') }, info: T, placesLayer: F, groups: T, placement: F, visibility: F,
});
const PLAN: Fields<Plan> = {
  version: F, title: T, game: F, level: or('level', ''), frame: F, teams: T, steps: T, savedBy: T, savedAt: F, figureScale: F, unitsPerMetre: F, realTime: F, arrowLook: F, fog: F, avoidContact: F,
  layers: { each: LAYER }, figures: { each: FIGURE }, arrows: { each: ARROW }, areas: { each: AREA }, notes: { each: PLAN_NOTE }, drawings: { each: DRAWING }, tasks: { each: TASK }, codes: { each: CODE },
  mission: MISSION, debrief: DEBRIEF,
};

const SIG = rec<RowSig>({ person: or('names', null), session: or('names', null), t: F, x: F, y: F, z: F });
const REF: Rule = { fields: { key: F, name: or('never', '') } };
type Of<K extends AnchorKind> = Extract<Anchor, { kind: K }>;
const ANCHORS: { [K in AnchorKind]: Fields<Of<K>> } = {
  data: { kind: F, data: REF },
  row: { kind: F, data: REF, row: F, sig: SIG },
  event: { kind: F, data: REF, row: F, sig: SIG, event: or('data', '') },
  unit: { kind: F, data: REF, key: or('names', ''), name: or('names', ''), t: F },
  match: { kind: F, data: REF, id: or('names', '') },
  round: { kind: F, data: REF, session: or('names', '') },
  time: { kind: F, data: REF, from: F, to: F, session: or('names', null) },
  place: { kind: F, data: REF, point: F, t: F, volume: { fields: { id: F, name: T, shape: F } } },
  heat: {
    kind: F, data: REF, point: F, t: F,
    heat: { fields: { value: or('data', 0), place: or('data', null), rows: or('data', null), percentile: or('data', null), places: or('data', null), ofMedian: or('data', null), ofPeak: or('data', null), mode: F } },
  },
  insight: { kind: F, data: REF, id: or('data', ''), insightKind: F, text: or('data', ''), place: or('data', null), time: or('data', null), filters: or('data', []) },
  view: { kind: F, id: F, name: T, view: VIEW },
  plan: { kind: F, title: T, game: F, level: or('level', ''), plan: { fields: PLAN } },
};
/** The data an anchor is on: with the yes to that very data its names may go. */
function onIts(a: unknown, now: Ctx): Ctx {
  const c = now.real ?? now;
  const key = (a as { data?: { key?: unknown } } | null)?.data?.key;
  return key === undefined ? c : { ...c, data: c.data && key === c.key, has: () => true, real: c };
}
const ANCHOR: Rule = {
  by: (v, c, at) => {
    const kind = (v as { kind?: unknown } | null)?.kind;
    if (typeof kind !== 'string' || !Object.hasOwn(ANCHORS, kind)) {
      undecided.add(`${at}.${String(kind)}`);
      return NO;
    }
    return outBy({ fields: ANCHORS[kind as AnchorKind] }, v, onIts(v, c), `${at}.${kind}`);
  },
};

/** Nothing, as a picture. */
const BLANK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
/** A part made on `on` of its own: its fields by the rules `of` gives for what is open of that. */
const on = (of: (picture: Rule, o: Record<string, unknown>, c: Ctx) => Record<string, Rule>): Rule => ({
  by: (v, c, at) => {
    const o = (v ?? {}) as Record<string, unknown>;
    const m = made(o.on, c);
    return outBy({ fields: of({ by: (x) => (m.picture ? x : NO) }, o, m.names) }, v, m.names, at);
  },
});

const SIDE = rec<ExprChartSide>({ label: or('data', ''), filter: or(EXPR, '') });
const EXPR_CHART = rec<ExprChartSpec>({
  v: F, kind: F, title: T, scope: F, anchor: ANCHOR, filter: EXPR,
  measure: { fields: { expr: or(EXPR, 'count()'), name: T, unit: F } },
  groupBy: or({ by: (v, c) => ((v as { by?: unknown } | null)?.by === 'column' && !c.data ? NO : v) }, null),
  diff: or({ fields: { a: SIDE, b: SIDE } }, null),
});
const NUMBERS = or(whole<ExprChartData>({ labels: 'names', series: 'names', unit: F, rows: F, at: F, dataset: { by: () => '' } }), null);
const CHART_BLOCK = rec<SharedChartBlock>({
  schema: F, type: F, id: F, title: T, at: F, spec: or('data', null),
  source: { fields: { dataset: or('never', ''), volumeName: T, scope: F } },
  data: or('names', { groups: [], series: [], values: [] }),
});

type Block<K extends BlockType> = Extract<DocBlock, { type: K }>;
const BLOCKS: { [K in BlockType]: (picture: Rule) => Fields<Block<K>> } = {
  view: (p) => ({ id: F, type: F, name: T, view: VIEW, viewId: F, thumb: p, on: F }),
  insight: () => ({ id: F, type: F, anchor: ANCHOR, strength: F, evidence: 'data', view: VIEW }),
  heat: (p) => ({ id: F, type: F, anchor: ANCHOR, view: VIEW, thumb: p, on: F }),
  chart: () => ({ id: F, type: F, spec: EXPR_CHART, data: NUMBERS, on: F }),
  note: () => ({ id: F, type: F, noteId: F }),
  plan: (p) => ({ id: F, type: F, anchor: ANCHOR, thumb: p, on: F }),
  image: (p) => ({ id: F, type: F, src: or(p, BLANK), caption: T, on: F }),
  chartBlock: () => ({ id: F, type: F, block: CHART_BLOCK, on: F }),
  dashboard: (p) => ({ id: F, type: F, dashId: F, pageId: F, name: T, thumb: p, on: F }),
};
const BLOCK: Rule = {
  by: (v, c, at) => {
    const type = (v as { type?: unknown } | null)?.type;
    if (typeof type !== 'string' || !Object.hasOwn(BLOCKS, type)) {
      undecided.add(`${at}.${String(type)}`);
      return NO;
    }
    const o = v as { on?: unknown; anchor?: unknown };
    const m = made(o.on, c);
    // A finding's numbers are of the data it is anchored to.
    return outBy({ fields: BLOCKS[type as BlockType]({ by: (x) => (m.picture ? x : NO) }) as Record<string, Rule> }, v, type === 'insight' ? onIts(o.anchor ?? { data: { key: null } }, c) : m.names, `${at}.${type}`);
  },
};
const DOC = rec<AnalysisDoc>({ id: F, private: F, title: T, body: T, author: T, created: F, updated: F, blocks: { each: BLOCK } });
const NOTE = on((picture, o, c) => {
  const a = o.anchor as Anchor | undefined;
  const fields: Fields<DataNote> = {
    id: F, private: F, text: T, tags: T, color: F, author: T, created: F, updated: F, tab: F, on: F, anchor: ANCHOR, view: VIEW, shot: picture,
    // Nothing typed: the title is what the note is on (`NoteEditor.tsx`), names and all.
    title: {
      by: (v) => {
        const auto = (x: Anchor) => anchorSubject(x).slice(0, 80).trim();
        if (!a || typeof v !== 'string' || v.trim() !== auto(a)) return v;
        const out = outBy(ANCHOR, a, c);
        return out !== NO && v.trim() === auto(out as Anchor) ? v : '';
      },
    },
  };
  return fields;
});

const FILTER = whole<FilterDef>({ id: F, field: 'data', op: F, values: 'names', lo: F, hi: F, text: 'data', n: F, unit: F, expr: EXPR, slicer: F });
const MEASURE = whole<MeasureDef>({ id: F, name: T, agg: F, field: 'data', p: F, where: EXPR, of: EXPR, num: F, den: F, expr: EXPR, format: F, ci: F });
const VALUE = { by: (v, c, at) => ('m' in (v as object) ? outBy({ fields: { m: F } }, v, c, at) : outBy(whole<Record<'agg' | 'field' | 'p' | 'where' | 'name' | 'ci', unknown>>({ agg: F, field: 'data', p: F, where: EXPR, name: T, ci: F }), v, c, at)) } satisfies Rule;
const DASHBOARD = rec<Dashboard>({
  id: F, private: F, name: T, theme: F, link: F, source: 'data', workspace: F, at: F,
  filters: list(FILTER), measures: list(MEASURE),
  columns: list(whole<CalcColumn>({ id: F, name: T, expr: EXPR })),
  bins: list(whole<BinDef>({ id: F, name: T, field: 'data', size: F, count: F })),
  hierarchies: list(whole<Hierarchy>({ id: F, name: T, levels: 'data' })),
});
const PAGE = rec<Page>({ id: F, dashId: F, name: T, order: F, filters: list(FILTER), drillThrough: 'data', hidden: F });
const TILE = rec<Tile>({
  id: F, pageId: F, kind: F, x: F, y: F, w: F, h: F, title: T, text: T, axis: 'data', legend: 'data', values: list(VALUE), size: VALUE, filters: list(FILTER),
  // A picture its maker put in from a file.
  src: T,
  opts: rec<TileOpts>({
    stack: F, top: F, sort: F, bins: F, interact: F, compare: F, compareFilters: list(FILTER), compareLabel: T, spark: F, dataBars: F, colorScale: F, slicer: F, allPages: F, clock: F, size: F, whiskers: F,
  }),
});

const BOOKMARK = rec<Bookmark>({
  id: F, time: F, label: T, camera: F, frame: F, made: F,
  follow: or(whole<NonNullable<Bookmark['follow']>>({ unit: 'names', mode: F, distance: F }), null),
  target: or('names', null),
});

/** The shared documents, by their key: their own fields and their collections. */
export const DOCS: Record<string, Rule> = {
  tactics: { fields: PLAN },
  marks: { fields: { pins: { each: every<MarkPin>({ id: F, at: F, text: T, color: F, author: T, key: F, created: F, on: F, match: F, t: F }) }, strokes: { each: every<MarkStroke>({ id: F, points: F, color: F, width: F, author: T, key: F, created: F, shape: F, on: F, match: F, t: F }) } } },
  // Places marked by hand on the World map.
  globepins: { fields: { pins: { each: every<GlobePin>({ id: F, lat: F, lon: F, text: T, color: F, author: T, key: F, created: F }) } } },
  notes: { fields: { notes: { each: NOTE }, docs: { each: DOC } } },
  volumes: { fields: { volumes: { each: VOLUME } } },
  bookmarks: { fields: { bookmarks: { each: BOOKMARK } } },
  dashboards: { fields: { dashboards: { each: DASHBOARD }, pages: { each: PAGE }, tiles: { each: TILE } } },
  signs: { fields: { signs: { each: SIGN } } },
  // Nothing in it before a yes of its own (`docs.ts`).
  heattiles: rec<TileHeatShare>({ key: F, sx: F, sz: F, ground: F, sv: F }),
  // Made of what may go (`room.ts`).
  'host-room': rec<RoomState>({
    level: F, models: F, modelsGame: F, notSharing: F, withdrawn: F, open: F, standIns: F, turned: F, version: F,
    needs: { each: rec<Need>({ id: F, kind: F, name: F, game: F, size: F, files: F, units: F, tag: F }) },
    offers: { each: rec<Offer>({ id: F, need: F, kind: F, name: F, game: F, size: F, files: F, manifest: F, confidential: F, units: F, of: F }) },
  }),
};

// ------------------------------------------------------------ messages

/** The short messages beside the clock, by their `k`: what each carries, and by whose word. */
export const CHANNELS: Record<string, string> = {
  mdraw: 'a mark being drawn',
  meas: 'a ruler',
  cam: 'the camera: whom it follows, with the yes to the data and the laps (`followLive.ts`)',
  globe: 'the camera on the World map and where it points, unless something of one\'s own is on it (`globeOwn.ts`); the units it goes along with, with the yes to the data (`globeLive.ts`)',
  live: 'a figure of the board being dragged; a live match, with the yes to it (`liveFeed.ts`)',
  livi: 'which live match, with the yes to it (`liveFeed.ts`)',
  livw: 'what a member has of it',
};
