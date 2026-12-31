/**
 * The hit analysis in a session (docs/vehicle-hits.md, "In a session"): what the Vehicles tab's hit analysis shows
 * follows the session like every other tab - the same hits, the same vehicle, the same filters, heat and marks on
 * every member's screen; each keeps their own camera unless they follow.
 *
 * The hits: once the host said Yes to it (`session/goesOut.ts`), its analysis publishes the hits on the vehicle shown (`hitPack.ts`, every hit of its grouping,
 * unfiltered, a few dozen bytes a hit) through the session's data sharing (`publishBlob`, by hash); the slice
 * names the pack, and a member fetches it (from the browser's cache when it had it), checks its hash and loads it
 * into its own analysis worker. A member who picks another vehicle sends the choice; the host publishes that
 * vehicle's hits in turn. The choices (vehicle, filters, the colouring, the heat, the comparison, the marks) are
 * the slice's value, checked field by field (`cleanChoice`) before they go in.
 */

import { create } from 'zustand';
import type { ViewSlice } from '../../session/viewSync';
import { useSessionStore } from '../../session/store';
import { RANGE_FIELDS, type Grouping, type HitFilter, type PlateMetric } from './analyze';
import type { Compare } from './hitWorker';
import { HEAT_VALUES, type HeatValue } from './heat';
import { EFFECTS, RESULTS, type Effect } from './types';

/** The pack the session's hit analysis shows: its hash, size, and whose hits it holds. */
export interface SharedHits {
  hash: string;
  size: number;
  vehicle: string;
  grouping: Grouping;
  hits: number;
}

/** What this viewer shares or follows: the pack published (host) or loaded (member), and one on its way. */
export const useSharedHits = create<{ pack: SharedHits | null; loading: SharedHits | null; error: string | null }>(() => ({ pack: null, loading: null, error: null }));

/** The choices that travel (`HitMassState` fields and the heat's). */
export const CHOICE_KEYS = ['vehicle', 'grouping', 'filter', 'filterB', 'metric', 'metricAuto', 'centre', 'minHits', 'compare', 'markBy', 'marks', 'plate', 'layer', 'heatValue', 'heatRadius', 'heatShow', 'showMarks'] as const;
export type ChoiceKey = (typeof CHOICE_KEYS)[number];

const RANGE_KEYS = ['calibre', 'speed', 'angle', 'descent', 'distance', 'effMm', 'br', 'dates', 'time', 'damage'] as const;
const LIST_KEYS = ['ammoTypes', 'ammoNames', 'attackers', 'attackerClasses', 'attackerNations', 'victims', 'maps', 'modes', 'gameVersions', 'converterVersions', 'attackerPlayers', 'victimPlayers', 'victimTeams', 'matches', 'calibres'] as const;
const MAX_LIST = 2000;
const MAX_TEXT = 300;

const isText = (x: unknown): x is string => typeof x === 'string' && x.length <= MAX_TEXT;
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** A filter from someone else, only the fields a filter has, of their types and sizes. */
export function cleanFilter(v: unknown): HitFilter {
  const out: Record<string, unknown> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const o = v as Record<string, unknown>;
  for (const k of RANGE_KEYS) {
    const r = o[k];
    if (Array.isArray(r) && r.length === 2) out[k] = [num(r[0]), num(r[1])];
  }
  for (const k of LIST_KEYS) {
    const l = o[k];
    if (l === null) out[k] = null;
    else if (Array.isArray(l) && l.length <= MAX_LIST) {
      if (k === 'calibres') {
        if (l.every((x) => num(x) !== null)) out[k] = l;
      } else if (l.every(isText)) out[k] = l;
    }
  }
  const res = o.results;
  if (res === null) out.results = null;
  else if (Array.isArray(res) && res.every((x) => (RESULTS as readonly unknown[]).includes(x))) out.results = res;
  for (const k of ['effects', 'noEffects'] as const) {
    const e = o[k];
    if (e === null) out[k] = null;
    else if (Array.isArray(e) && e.every((x) => (EFFECTS as readonly unknown[]).includes(x))) out[k] = e as Effect[];
  }
  if (o.unknown === null) out.unknown = null;
  else if (Array.isArray(o.unknown) && o.unknown.every((x) => (RANGE_FIELDS as readonly unknown[]).includes(x))) out.unknown = o.unknown;
  if (o.won === null || o.won === 'won' || o.won === 'lost') out.won = o.won;
  for (const k of ['shooters', 'victimsBy'] as const) if (o[k] === null || o[k] === 'players' || o[k] === 'ai') out[k] = o[k];
  const plates = o.plates;
  if (plates === null) out.plates = null;
  else if (Array.isArray(plates) && plates.length <= MAX_LIST && plates.every((x) => Number.isInteger(x) && (x as number) >= 0)) out.plates = plates;
  return out as HitFilter;
}

const METRICS: PlateMetric[] = ['rate', 'density', 'lethal', 'fire', 'crew', 'ammo', 'angle', 'speed', 'diff'];
const GROUPINGS: Grouping[] = ['model', 'vehicle', 'family'];
const COMPARE_FIELDS: Compare['field'][] = ['victimTeam', 'gameVersion', 'ammoType', 'kind', 'won', 'map', 'mode', 'converterVersion'];

/** The choices from someone else, each checked; a field that does not fit is left out (this viewer's stays). */
export function cleanChoice(v: unknown): Partial<Record<ChoiceKey, unknown>> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const o = v as Record<string, unknown>;
  const out: Partial<Record<ChoiceKey, unknown>> = {};
  if (o.vehicle === null || isText(o.vehicle)) out.vehicle = o.vehicle;
  if (GROUPINGS.includes(o.grouping as Grouping)) out.grouping = o.grouping;
  if ('filter' in o) out.filter = cleanFilter(o.filter);
  if (o.filterB === null) out.filterB = null;
  else if (o.filterB && typeof o.filterB === 'object') out.filterB = cleanFilter(o.filterB);
  if (METRICS.includes(o.metric as PlateMetric)) out.metric = o.metric;
  if (typeof o.metricAuto === 'boolean') out.metricAuto = o.metricAuto;
  if (o.centre === 'overall' || o.centre === 'half') out.centre = o.centre;
  const minHits = num(o.minHits);
  if (minHits !== null && minHits >= 1 && minHits <= 1000) out.minHits = Math.round(minHits);
  if (o.compare === null) out.compare = null;
  else if (o.compare && typeof o.compare === 'object') {
    const c = o.compare as Record<string, unknown>;
    if (COMPARE_FIELDS.includes(c.field as Compare['field']) && Array.isArray(c.a) && Array.isArray(c.b) && c.a.length <= MAX_LIST && c.b.length <= MAX_LIST && [...c.a, ...c.b].every(isText))
      out.compare = { field: c.field, a: c.a, b: c.b };
  }
  if (o.markBy === 'result' || (EFFECTS as readonly unknown[]).includes(o.markBy)) out.markBy = o.markBy;
  const marks = num(o.marks);
  if (marks !== null && marks >= 0 && marks <= 100_000) out.marks = Math.round(marks);
  const plate = num(o.plate);
  if (plate !== null && Number.isInteger(plate) && plate >= -1 && plate < 100_000) out.plate = plate;
  if (o.layer === 'heat' || o.layer === 'plates') out.layer = o.layer;
  if (HEAT_VALUES.includes(o.heatValue as HeatValue)) out.heatValue = o.heatValue;
  const radius = num(o.heatRadius);
  if (radius !== null && radius >= 0 && radius <= 2) out.heatRadius = radius;
  if (o.heatShow === 'a' || o.heatShow === 'b' || o.heatShow === 'diff') out.heatShow = o.heatShow;
  if (typeof o.showMarks === 'boolean') out.showMarks = o.showMarks;
  return out;
}

/** A pack named by someone else, checked. */
export function cleanPack(v: unknown): SharedHits | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.hash !== 'string' || !/^[0-9a-f]{64}$/.test(o.hash)) return null;
  const size = num(o.size), hits = num(o.hits);
  if (size === null || size < 0 || hits === null || hits < 0 || !isText(o.vehicle) || !GROUPINGS.includes(o.grouping as Grouping)) return null;
  return { hash: o.hash, size, hits, vehicle: o.vehicle, grouping: o.grouping as Grouping };
}

/** What the slice needs of the hit analysis (`client.ts` gives it; tests give their own). */
export interface HitsSide {
  state(): Record<string, unknown> & { active: boolean };
  /** Whether what is chosen in it (vehicles, players: names out of the hits) may go to the others (`session/goesOut.ts`). */
  mayGo?(): boolean;
  /** Puts choices from someone else in (and asks for the view again). */
  apply(p: Partial<Record<ChoiceKey, unknown>>): void;
  /** A member: the session's pack, fetched and loaded (in place of whatever this viewer had). */
  loadPack(p: SharedHits): Promise<void>;
  /** The analysis closed by the one who leads: closed here too. */
  close(): void;
}

/** Whether this viewer hosts the session (the one who publishes the hits). */
export function hosting(): boolean {
  const s = useSessionStore.getState();
  return s.state === 'joined' && s.role === 'host';
}

let sideImpl: HitsSide | null = null;
/** The hit analysis's side of the slice (`client.ts` registers it when it loads). */
export function registerHitsSide(h: HitsSide | null): void {
  sideImpl = h;
}
export function hitsSide(): HitsSide | null {
  return sideImpl;
}

/**
 * The slice `hits` (`session/viewSlices.ts`): the analysis open or not, the pack, the choices. `load` brings the
 * analysis in when a value arrives before this viewer ever opened it.
 */
export function hitsSlice(side: () => HitsSide | null = hitsSide, load?: () => Promise<unknown>, isHost: () => boolean = hosting, shared = useSharedHits): ViewSlice {
  /** The newest choices received (put in once a pack on its way has loaded). */
  let latest: Partial<Record<ChoiceKey, unknown>> = {};
  const slice: ViewSlice = {
    key: 'hits',
    open: () => side()?.mayGo?.() ?? true,
    deps: () => {
      const s = side()?.state();
      if (!s) return [null];
      return [s.active, shared.getState().pack, ...CHOICE_KEYS.map((k) => s[k])];
    },
    capture: () => {
      const h = side();
      const s = h?.state();
      if (!s) return null;
      // Closed, it says only that.
      if (!s.active) return { active: false };
      const choice: Record<string, unknown> = {};
      for (const k of CHOICE_KEYS) choice[k] = s[k] ?? null;
      return { active: s.active, pack: shared.getState().pack, ...choice };
    },
    apply: (v) => {
      if (!v || typeof v !== 'object') return;
      const h = side();
      if (!h) {
        // Not loaded here yet: brought in, then the value put in.
        if (load && (v as { active?: unknown }).active === true) void load().then(() => side() && slice.apply(v));
        return;
      }
      const o = v as Record<string, unknown>;
      const choice = cleanChoice(o);
      if (o.active === false) {
        if (h.state().active && !isHost()) h.close();
        return;
      }
      const pack = cleanPack(o.pack);
      latest = choice;
      // A member takes the host's pack: the same hits, then the newest choices on them (those that came meanwhile too).
      if (pack && !isHost()) {
        const mine = shared.getState();
        if (mine.pack?.hash !== pack.hash && mine.loading?.hash !== pack.hash) {
          void h.loadPack(pack).then(() => h.apply(latest));
          return;
        }
        if (mine.loading?.hash === pack.hash) return;
      }
      h.apply(choice);
    },
  };
  return slice;
}
