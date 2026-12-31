/**
 * The World map's slices of the shared view (`viewSync.ts`): how the earth
 * looks and what is picked on it (`globe`), what is counted of the rows on it
 * and the charts' picks (`globedata`), and its two clocks: the recording's
 * (`globeplay`) and the flight paths' (`globepaths`).
 *
 * Flat objects, since a slice is versioned by its outer fields: two people
 * changing different things of one look do not undo each other. Every value
 * that comes is someone else's word: checked field by field, and not kept as
 * this viewer's own choice for its next visit (`globeKeep`).
 *
 * Column and word numbers mean something only on the same rows, so
 * `globedata` says which rows it is about (`rowsKey`). A viewer whose map has
 * other rows keeps the word in `waiting`, brings the rows itself where it can
 * (the loaded recording, the shipped example), and puts it in once they are
 * there. A file someone opened on the map stays theirs: its name, its
 * columns' names and what is picked in it go to nobody (`outTables.ts`); the
 * others read that it is one they do not have.
 */

import { dataFromDataset, loadPeople, setMode } from '../globe/layerActions';
import { VALUE_LOOK } from '../globe/choropleth';
import { MAX_VALUE_FILTERS, type ValueFilter } from '../globe/data';
import { pathsClock, REPLAY_SPEEDS, useGlobeLayers, type DataMode, type LayerState } from '../globe/layerStore';
import { RAMPS } from '../globe/ramps';
import { useGlobeStore } from '../globe/store';
import { SOURCES } from '../globe/traces';
import { EVERY_TRACK } from '../globe/tracks';
import { UNIT_TRAILS, unitsClock, useGlobeUnits } from '../globe/unitsStore';
import { globeKeep } from '../globe/viewShare';
import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';
import { geoFrame } from '../world/geoFrame';
import { datasetOrigin, lineClock, sharedClock, type LineClock } from './sharedTime';
import type { ClockValue, ViewSlice } from './viewSync';

type Flat = Record<string, unknown>;
type Check = (v: unknown) => boolean;

const layers = () => useGlobeLayers.getState();
const units = () => useGlobeUnits.getState();

// ------------------------------------------------------------ checks

const yes: Check = (v) => typeof v === 'boolean';
const num =
  (lo: number, hi: number): Check =>
  (v) =>
    typeof v === 'number' && v >= lo && v <= hi;
const whole =
  (lo: number, hi: number): Check =>
  (v) =>
    Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const one =
  (of: readonly unknown[]): Check =>
  (v) =>
    of.includes(v);
const text =
  (most: number): Check =>
  (v) =>
    typeof v === 'string' && v.length <= most;
const or =
  (c: Check): Check =>
  (v) =>
    v === null || c(v);
const list =
  (each: Check, most: number): Check =>
  (v) =>
    Array.isArray(v) && v.length <= most && v.every(each);
/** From, to: in order, both within. */
const span =
  (lo: number, hi: number): Check =>
  (v) =>
    list(num(lo, hi), 2)(v) && (v as number[]).length === 2 && (v as number[])[0] <= (v as number[])[1];
const ids = text(80);
const PLACE: Check = (v) => list(num(-360, 360), 2)(v) && (v as number[]).length === 2;
const record =
  (each: Check, most: number): Check =>
  (v) =>
    !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= most && Object.entries(v).every(([k, x]) => ids(k) && k !== '__proto__' && each(x));
const VALUE_ID: Check = (v) => typeof v === 'string' && /^(time|alt|[nc]\d{1,3})$/.test(v);
const FILTER: Check = (v) => {
  if (!v || typeof v !== 'object') return false;
  const f = v as Flat;
  if (!VALUE_ID(f.id) || Object.keys(f).some((k) => !['id', 'lo', 'hi', 'of'].includes(k))) return false;
  return 'of' in f ? list(whole(0, 1e7), 5000)(f.of) && !('lo' in f) : span(-1e15, 1e15)([f.lo, f.hi]);
};
const CHART: Check = (v) => VALUE_ID(v) || ['region', 'lat', 'pathType', 'pathAirline', 'pathHour', 'pathHeight', 'values', 'years'].includes(v as string);
const RAMP = one(Object.keys(RAMPS));
const MEASURE: Check = (v) => !!v && typeof v === 'object' && one(['count', 'sum', 'avg', 'max'])((v as Flat).kind) && whole(0, 999)((v as Flat).column);
const CELL: Check = (v) => !!v && typeof v === 'object' && whole(0, 40)((v as Flat).order) && num(0, Number.MAX_SAFE_INTEGER)((v as Flat).key);
const VALUES: Check = (v) => {
  if (!v || typeof v !== 'object') return false;
  const x = v as Flat;
  return (
    one(['table', 'shapes', 'rows'])(x.source) && whole(0, 9999)(x.column) && whole(0, 9999)(x.time) && (x.per === 'none' || x.per === 'area' || whole(0, 9999)(x.per)) && one(['even', 'rank'])(x.scale) && RAMP(x.ramp) && num(0, 1e5)(x.raised) && num(0, 1)(x.opacity)
  );
};

/** `v`'s fields that are there and hold what they may, over what is there now. */
function over(now: Flat, v: unknown, checks: Record<string, Check>): Flat {
  const out = { ...now };
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const k of Object.keys(checks)) if (k in v && checks[k]((v as Flat)[k])) out[k] = (v as Flat)[k];
  return out;
}

/** Someone else's view going in: none of it kept for the next visit. */
function quietly(f: () => void): void {
  globeKeep.on = false;
  try {
    f();
  } finally {
    globeKeep.on = true;
  }
}

// ------------------------------------------------------------ the look and the places picked

const LOOK: Record<string, Check> = {
  look: one(['map', 'buildings', 'terrain']),
  show: one(['spots', 'columns', 'paths', 'none']),
  base: one(['normal', 'dark', 'quiet']),
  atmosphere: yes,
  names: yes,
  colShape: one(['round', 'square', 'hexagon']),
  colHeight: num(0, 1000),
  colCurve: num(0.01, 10),
  colWidth: num(0, 1),
  colOpacity: num(0, 1),
  colRamp: RAMP,
  pathWidth: or(num(0, 1e7)),
  pathHeight: num(0, 1000),
  pathScale: one(['log', 'rank']),
  pathRamp: RAMP,
  pathOpacity: num(0, 1),
  land: yes,
  landSet: one(['countries', 'provinces', 'file']),
  landFill: num(0, 1),
  landLine: num(0, 20),
  picked: list(ids, 500),
  onlyPicked: yes,
  lat: or(span(-90, 90)),
  lon: or(PLACE),
  ring: or((v) => list(num(-1e4, 1e4), 4000)(v) && (v as number[]).length % 2 === 0),
  copies: or(one(['lat', 'free', 'view'])),
  copiesAt: record(PLACE, 500),
  units: yes,
  unitTrail: one(UNIT_TRAILS),
  unitNames: yes,
  unitShots: yes,
  match: or(text(400)),
};

function lookNow(): Flat {
  const s = layers();
  const u = units();
  const { look: c, traffic: p, countries: l } = s;
  return {
    look: useGlobeStore.getState().look,
    show: s.mode,
    base: s.base,
    atmosphere: s.atmosphere,
    names: s.names,
    colShape: c.shape,
    colHeight: c.height,
    colCurve: c.curve,
    colWidth: c.width,
    colOpacity: c.opacity,
    colRamp: c.ramp,
    pathWidth: p.width,
    pathHeight: p.height,
    pathScale: p.scale,
    pathRamp: p.ramp,
    pathOpacity: p.opacity,
    land: l.show,
    landSet: l.set,
    landFill: l.fill,
    landLine: l.lineWidth,
    picked: s.picked,
    onlyPicked: s.onlyPicked,
    lat: s.lat,
    lon: s.lon,
    ring: s.ring,
    copies: s.compare?.mode ?? null,
    copiesAt: s.compare?.at ?? {},
    units: u.on,
    unitTrail: u.trail,
    unitNames: u.names,
    unitShots: u.shots,
    match: u.session >= 0 ? (useStore.getState().dataset?.sessionLabels[u.session] ?? null) : null,
  };
}

function putLook(v: unknown): void {
  const now = lookNow();
  const n = over(now, v, LOOK) as Record<string, never>;
  // Shapes of someone's own file are only on its map.
  if (n.landSet === 'file' && !layers().shapes) Object.assign(n, { landSet: now.landSet, picked: now.picked });
  const changed = (...keys: string[]) => keys.some((k) => JSON.stringify(n[k]) !== JSON.stringify(now[k]));
  quietly(() => {
    // Not `setLook`: that tips the camera, which is each one's own.
    if (changed('look')) useGlobeStore.setState({ look: n.look });
    if (changed('show')) setMode(n.show as DataMode);
    const p: Partial<LayerState> = {};
    if (changed('base', 'atmosphere', 'names')) Object.assign(p, { base: n.base, atmosphere: n.atmosphere, names: n.names });
    if (changed('colShape', 'colHeight', 'colCurve', 'colWidth', 'colOpacity', 'colRamp')) p.look = { shape: n.colShape, height: n.colHeight, curve: n.colCurve, width: n.colWidth, opacity: n.colOpacity, ramp: n.colRamp };
    if (changed('pathWidth', 'pathHeight', 'pathScale', 'pathRamp', 'pathOpacity')) p.traffic = { width: n.pathWidth, height: n.pathHeight, scale: n.pathScale, ramp: n.pathRamp, opacity: n.pathOpacity };
    if (changed('land', 'landSet', 'landFill', 'landLine')) p.countries = { show: n.land, set: n.landSet, fill: n.landFill, lineWidth: n.landLine };
    for (const k of ['picked', 'onlyPicked', 'lat', 'lon', 'ring'] as const) if (changed(k)) p[k] = n[k];
    if (changed('copies', 'copiesAt')) p.compare = n.copies === null ? null : { mode: n.copies, at: n.copiesAt };
    if (Object.keys(p).length) layers().set(p);
    if (changed('units', 'unitTrail', 'unitNames', 'unitShots')) units().set({ on: n.units, trail: n.unitTrail, names: n.unitNames, shots: n.unitShots });
    if (changed('match')) {
      const labels = useStore.getState().dataset?.sessionLabels ?? [];
      const at = n.match === null ? -1 : labels.indexOf(n.match);
      if (at >= 0) units().set({ session: at });
    }
  });
  if (waiting) bring(waiting);
}

// ------------------------------------------------------------ the rows, what is counted of them, and the charts

const DATA: Record<string, Check> = {
  rows: text(40),
  source: one(['recording', 'sample', 'file', 'none']),
  height: MEASURE,
  colour: or(MEASURE),
  order: or(whole(0, 40)),
  charts: or(list(CHART, 60)),
  filters: list(FILTER, MAX_VALUE_FILTERS),
  cell: or(CELL),
  values: or(VALUES),
  bands: or(span(0, 100)),
  gap: num(0, 1e7),
  trackAlt: or(span(-1e5, 1e6)),
  trackGround: yes,
  trackTypes: list(text(200), 500),
  trackAirlines: list(text(200), 500),
  trackHours: or((v) => list(num(0, 24), 2)(v) && (v as number[]).length === 2),
  trackSources: list(one(SOURCES), 20),
  trackText: text(200),
  replayTrail: or(num(0, 1e7)),
};

/** What the rows on the map are, the same on everyone who has the same ones. */
export function rowsKey(s: Pick<LayerState, 'data' | 'tracks'> = layers()): string {
  const d = s.data;
  if (!d) return '';
  // Names the program gives itself are in each one's language.
  const columns = s.tracks?.places ? [d.columns.length] : d.columns.map((c) => c.name);
  const words = [d.rows, d.skipped, ...columns, '|', ...d.categories.map((c) => `${c.is ?? c.name} ${c.labels.length}`), '|', s.tracks ? `${s.tracks.info.from} ${s.tracks.info.to}` : ''].join(';');
  // Not in words: they are somebody's columns.
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < words.length; i++) {
    const x = words.charCodeAt(i);
    a = Math.imul(a ^ x, 0x01000193);
    b = Math.imul(b ^ x, 0x85ebca6b) ^ (b >>> 13);
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

/** The people of the world, shipped with the program, are the only rows with a credit that are no flights. */
const sourceNow = (s: LayerState): string => (!s.data ? 'none' : s.from && s.from === useStore.getState().dataset ? 'recording' : s.data.credit && !s.tracks && !s.days ? 'sample' : 'file');

function dataNow(): Flat {
  const s = layers();
  const f = s.trackFilter;
  return {
    rows: rowsKey(s),
    source: sourceNow(s),
    height: s.height,
    colour: s.colour,
    order: s.order,
    charts: s.charts.list,
    filters: s.charts.filters,
    cell: s.charts.cell,
    values: s.values,
    bands: s.bands,
    gap: s.gap,
    trackAlt: f.alt,
    trackGround: f.ground,
    trackTypes: f.types,
    trackAirlines: f.airlines,
    trackHours: f.hours,
    trackSources: f.sources,
    trackText: f.text,
    replayTrail: s.replay?.trail ?? null,
  };
}

/** What the others count, on rows this viewer's map does not have (yet). */
let waiting: Flat | null = null;
/** The rows the last word asked for are being brought. */
let bringing = false;

function putData(v: unknown): void {
  const n = over(waiting ?? dataNow(), v, DATA);
  if (n.rows === rowsKey()) {
    waiting = null;
    if (layers().missing) layers().set({ missing: false });
    return fill(n);
  }
  waiting = n;
  layers().set({ missing: n.source === 'file' });
  bring(n);
}

/** The counting put in; the rows are the ones it is about. */
function fill(n: Flat): void {
  const now = dataNow();
  const changed = (...keys: string[]) => keys.some((k) => JSON.stringify(n[k]) !== JSON.stringify(now[k]));
  const s = layers();
  const words = s.data?.categories.length ?? 0;
  const numbers = s.data?.columns.length ?? 0;
  const there = (id: string) => (id[0] === 'c' && id !== 'c' ? Number(id.slice(1)) < words : /^n\d/.test(id) ? Number(id.slice(1)) < numbers : true);
  const measure = (m: unknown) => (m as { kind: string; column: number }).kind === 'count' || (m as { column: number }).column < numbers;
  const p: Partial<LayerState> = {};
  if (changed('height') && measure(n.height)) p.height = n.height as LayerState['height'];
  if (changed('colour') && (n.colour === null || measure(n.colour))) p.colour = n.colour as LayerState['colour'];
  if (changed('order')) p.order = n.order as number | null;
  if (changed('charts', 'filters', 'cell'))
    p.charts = { ...s.charts, list: n.charts && (n.charts as string[]).every(there) ? (n.charts as never) : null, filters: (n.filters as ValueFilter[]).filter((f) => there(f.id)), cell: n.cell as never };
  if (changed('values')) {
    const x = n.values as LayerState['values'];
    if (!x || x.source === 'rows' || (x.source === 'table' ? s.table : s.shapes)) p.values = x && { ...VALUE_LOOK, ...x };
  }
  if (changed('bands')) p.bands = n.bands as never;
  if (changed('gap')) p.gap = n.gap as number;
  if (changed('trackAlt', 'trackGround', 'trackTypes', 'trackAirlines', 'trackHours', 'trackSources', 'trackText'))
    p.trackFilter = { ...EVERY_TRACK, alt: n.trackAlt, ground: n.trackGround, types: n.trackTypes, airlines: n.trackAirlines, hours: n.trackHours, sources: n.trackSources, text: n.trackText } as LayerState['trackFilter'];
  if (changed('replayTrail')) {
    const { info } = s.tracks ?? {};
    if (n.replayTrail === null || !info) p.replay = null;
    // Begun where the others' clock is: `pathsSaid`.
    else p.replay = s.replay ? { ...s.replay, trail: n.replayTrail as number } : { at: Math.max(info.from, Math.min(info.to, pathsClock.session?.() ?? pathsSaid.t)), playing: pathsSaid.playing, speed: pathsSaid.speed, trail: n.replayTrail as number };
  }
  if (Object.keys(p).length) quietly(() => layers().set(p));
}

/** The rows the others look at, brought here where this viewer has them itself. */
function bring(n: Flat): void {
  if (bringing) return;
  const s = layers();
  // Read only for someone's charts, and nothing picked in them: nothing of it is to be seen here.
  if (s.mode === 'none' && !(n.filters as unknown[]).length && !n.cell) return;
  const d = useStore.getState().dataset;
  let load: Promise<void> | null = null;
  if (n.source === 'recording' && d && geoFrame(d) && s.from !== d) load = dataFromDataset(d, { fly: false, hidden: s.mode === 'none' });
  else if (n.source === 'sample' && sourceNow(s) !== 'sample') load = loadPeople(false);
  if (!load) return;
  bringing = true;
  const show = s.mode;
  void load.finally(() => {
    bringing = false;
    // The way they are shown is the others' too (new rows choose one of their own).
    quietly(() => layers().mode !== show && setMode(show));
    if (waiting && waiting.rows === rowsKey()) putData(waiting);
  });
}

useGlobeLayers.subscribe((s, p) => {
  if (s.data === p.data || !waiting || bringing || s.busy) return;
  // Other rows opened here by hand: this viewer's map is its own word again.
  const mine = waiting;
  if (rowsKey(s) === mine.rows) queueMicrotask(() => waiting === mine && putData(mine));
  else {
    waiting = null;
    if (s.missing) queueMicrotask(() => layers().set({ missing: false }));
  }
});
// The recording came after the word about it.
useStore.subscribe((s, p) => {
  if (s.dataset !== p.dataset && waiting) bring(waiting);
});

// ------------------------------------------------------------ the clocks

const readable = (v: unknown): v is ClockValue => !!v && typeof v === 'object' && typeof (v as ClockValue).playing === 'boolean' && Number.isFinite((v as ClockValue).speed);

/** The paths' clock as last said, for a map without the paths (yet). */
let pathsSaid = { playing: false, speed: 60, t: 0 };
const paths = () => {
  const { replay } = layers();
  return replay ? { playing: replay.playing, speed: replay.speed } : { playing: pathsSaid.playing, speed: pathsSaid.speed };
};

interface Watch {
  time: number;
  told: number;
  seeks: number;
  session: (() => number | null) | null;
}

/** The clock of a replay on the map as a slice's clock: `origin`, its time 0 in everyone's own time; `is`, its play state. */
function clockOf(w: Watch, is: () => { playing: boolean; speed: number }, origin: () => number, tell: (t: number) => void): NonNullable<ViewSlice['clock']> {
  let driven: { clock: () => number | null; line: LineClock } | null = null;
  return {
    time: () => origin() + (w.session?.() ?? w.time),
    seek: (t) => {
      w.time = w.told = t - origin();
      w.seeks++;
      tell(w.time);
    },
    drive: (a, serverNow) => {
      if (!a) {
        w.session = null;
        driven = null;
        return;
      }
      const made = { n: w.seeks, speed: is().speed };
      const prev = is().playing ? sharedClock(w.session ?? (() => w.time), origin) : null;
      const line = lineClock(a, serverNow, prev, () => is().playing && w.seeks === made.n && is().speed === made.speed);
      w.session = sharedClock(line, () => -origin());
      driven = { clock: w.session, line };
    },
    lineTime: () => (driven && w.session === driven.clock ? driven.line.line() : null),
  };
}

const origin = () => datasetOrigin(useStore.getState().dataset);

/** The map was opened here because the others went to it. */
let brought = false;
export const broughtToGlobe = (is: boolean) => {
  brought = is;
};
useRaceStore.subscribe((s, p) => {
  if (s.tab !== p.tab && s.tab !== 'globe') brought = false;
});

/** What the map asks about the session (`unitsClock`): whether the others are on the map already, and whether this viewer goes its own way. */
export function globeInSession(others: () => boolean, apart: () => boolean): void {
  unitsClock.held = () => brought || others();
  unitsClock.apart = apart;
}

export const globeSlices = (): ViewSlice[] => [
  {
    key: 'globe',
    settles: ['globedata', 'globeplay', 'globepaths'],
    deps: () => {
      const s = layers();
      const u = units();
      return [useGlobeStore.getState().look, s.mode, s.base, s.atmosphere, s.names, s.look, s.traffic, s.countries, s.picked, s.onlyPicked, s.lat, s.lon, s.ring, s.compare, u.on, u.trail, u.names, u.shots, u.session, useStore.getState().dataset];
    },
    capture: lookNow,
    apply: putLook,
  },
  {
    key: 'globedata',
    settles: ['globe', 'globepaths'],
    deps: () => {
      const s = layers();
      return [waiting, s.data, s.from, s.height, s.colour, s.order, s.charts.list, s.charts.filters, s.charts.cell, s.values, s.bands, s.gap, s.trackFilter, s.replay?.trail];
    },
    // While rows are being read the map is between two pictures: what was last said still holds.
    capture: () => waiting ?? dataNow(),
    apply: putData,
  },
  {
    key: 'globeplay',
    deps: () => [units().playing, units().speed, unitsClock.seeks],
    capture: () => ({ playing: units().playing, speed: units().speed, reverse: false, n: unitsClock.seeks }),
    apply: (v) => {
      if (!readable(v)) return;
      const speed = Math.max(0.01, Math.min(1000, Math.abs(v.speed)));
      if (units().playing !== v.playing || units().speed !== speed) units().set({ playing: v.playing, speed });
    },
    clock: clockOf(unitsClock, units, origin, (at) => units().set({ at })),
  },
  {
    key: 'globepaths',
    deps: () => [paths().playing, paths().speed, pathsClock.seeks],
    capture: () => ({ ...paths(), reverse: false, n: pathsClock.seeks }),
    apply: (v) => {
      if (!readable(v)) return;
      const speed = Math.max(0.01, Math.min(10 * REPLAY_SPEEDS[REPLAY_SPEEDS.length - 1], Math.abs(v.speed)));
      pathsSaid = { ...pathsSaid, playing: v.playing, speed };
      const { replay } = layers();
      if (replay && (replay.playing !== v.playing || replay.speed !== speed)) layers().set({ replay: { ...replay, playing: v.playing, speed } });
    },
    clock: clockOf(pathsClock, paths, () => 0, (at) => {
      pathsSaid = { ...pathsSaid, t: at };
      const { replay } = layers();
      if (replay) layers().set({ replay: { ...replay, at } });
    }),
  },
];
