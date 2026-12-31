/**
 * The questions the vehicle-hit panel asks (docs/vehicle-hits.md), over a store of hits: its lists with their hits
 * (`facetsFrom`), the view of a vehicle (plates, marks, charts, top lists, a comparison), its hits as a table, one
 * hit's record. The analysis worker (`hitWorker.ts`) asks them of the whole load's store in a browser, and in the
 * native app of the shown vehicle's hits alone, paged from the core that holds the load (`coreHits.ts`): the same
 * code either way, so the answers are the same.
 */

import { SRC_RECORDED, type HitStore, type PlateGeometry, type PlateHits } from './store';
import { compileFilter, histogram, plateColours, plateStats, rateOver, sourceName, spansOf, topBy, twoProportion, victimsOf, type Grouping, type HitFilter, type PlateMetric, type PlateStat, type TopRow } from './analyze';
import type { Compare, Facets, HitDetail, HitRows, HitWorkerRequest, ViewRequest, ViewResult } from './hitWorker';
import { CHANNELS, CH_DAMAGE, CH_DAMAGED, CH_HITS, CH_KNOWN, CH_LETHAL, CH_THROUGH, channelsOf, edgeFor, meshOf, MOST_TRIANGLES, nearHits, planOf, scaleOf, splat, splatPlan, surfaceOf, valuesOf, type HeatHits, type HeatPlan, type HeatSurface } from './heat';
import { armourKnown, CREW_KNOWN, EFFECT_BIT, effectOf, EFFECTS, FLAG_DIR, FLAG_DIST, FLAG_LOCAL, FLAG_POSE, FLAG_WON, FLAG_RESULT_KNOWN, FLAG2_DAMAGE, FLAG2_DIR_DERIVED, FLAG2_LOCAL_EST, FLAG2_RESULT_DERIVED, distOf, localScale, NONE16, PARTS_KNOWN, RESULTS } from './types';

/** How many hits hold each code: per column the facets list (`countsOf` here, the core's in the app). */
export interface HitCounts {
  victim: ArrayLike<number>;
  attacker: ArrayLike<number>;
  ammoType: ArrayLike<number>;
  ammoName: ArrayLike<number>;
  victimTeam: ArrayLike<number>;
  match: ArrayLike<number>;
}
export const COUNTED = ['victim', 'attacker', 'ammoType', 'ammoName', 'victimTeam', 'match'] as const;

/** The counts of the store's own hits. */
export function countsOf(s: HitStore): HitCounts {
  const c = s.cols, n = s.n;
  const tally = (col: ArrayLike<number>, size: number) => {
    const out = new Float64Array(size);
    for (let i = 0; i < n; i++) out[col[i]]++;
    return out;
  };
  return {
    victim: tally(c.victim, s.vehicles.list.length),
    attacker: tally(c.attacker, s.vehicles.list.length),
    ammoType: tally(c.ammoType, s.ammoTypes.list.length),
    ammoName: tally(c.ammoName, s.ammoNames.list.length),
    victimTeam: tally(c.victimTeam, s.teams.list.length),
    match: tally(c.match, s.matches.length),
  };
}

function tallyOf(list: readonly string[], counts: ArrayLike<number>, limit = 400): [string, number][] {
  return list.map((s, k) => [s, counts[k] ?? 0] as [string, number]).filter(([s, v]) => s && v > 0).sort((a, b) => b[1] - a[1]).slice(0, limit);
}

/** The panel's lists (vehicles, shells, maps, ...) with their hits, from the store's lists and the counts. */
export function facetsFrom(s: HitStore, k: HitCounts): Facets {
  const victims = tallyOf(s.vehicles.list, k.victim, 100000);
  const byMatch = (get: (m: (typeof s.matches)[number]) => string) => {
    const m = new Map<string, number>();
    s.matches.forEach((x, i) => m.set(get(x), (m.get(get(x)) ?? 0) + (k.match[i] ?? 0)));
    return [...m.entries()].filter(([key]) => key).sort((a, b) => b[1] - a[1]);
  };
  let d0 = Infinity, d1 = -Infinity;
  for (const m of s.matches) if (Number.isFinite(m.started)) {
    d0 = Math.min(d0, m.started);
    d1 = Math.max(d1, m.started);
  }
  // The matches with the most hits, in the order every match list has: map, mode, then when it began.
  const most = s.matches.map((x, i) => ({ x, n: k.match[i] ?? 0 })).filter(({ x, n }) => x.id && n > 0).sort((a, b) => b.n - a.n).slice(0, 400);
  most.sort((a, b) => a.x.map.localeCompare(b.x.map) || a.x.mode.localeCompare(b.x.mode) || (a.x.started || 0) - (b.x.started || 0));
  const matches = most.map(({ x, n }) => [x.id, n] as [string, number]);
  const matchNames: Record<string, string> = {};
  for (const { x } of most) matchNames[x.id] = [x.map, x.mode, Number.isFinite(x.started) ? new Date(x.started).toISOString().slice(0, 16).replace('T', ' ') : ''].filter(Boolean).join(' · ');
  return {
    matches,
    matchNames,
    vehicles: victims.map(([id, hits]) => ({ id, hits })),
    ammoTypes: tallyOf(s.ammoTypes.list, k.ammoType),
    ammoNames: tallyOf(s.ammoNames.list, k.ammoName),
    maps: byMatch((m) => m.map),
    modes: byMatch((m) => m.mode),
    gameVersions: byMatch((m) => m.gameVersion),
    converterVersions: byMatch((m) => m.converterVersion),
    teams: tallyOf(s.teams.list, k.victimTeam),
    attackers: tallyOf(s.vehicles.list, k.attacker),
    dates: Number.isFinite(d0) ? [d0, d1] : null,
  };
}

/** The rows of the vehicle (grouping) in the store. */
export function rowsOf(store: HitStore, vehicle: string, grouping: Grouping): Uint32Array {
  const v = victimsOf(store, vehicle, grouping);
  const c = store.cols;
  let k = 0;
  for (let i = 0; i < store.n; i++) if (v.has(c.victim[i])) k++;
  const out = new Uint32Array(k);
  k = 0;
  for (let i = 0; i < store.n; i++) if (v.has(c.victim[i])) out[k++] = i;
  return out;
}

const viewRows = new WeakMap<HitStore, Map<string, Uint32Array>>();
/** `rowsOf`, kept per store until the catalogue's entries change (`forgetRows`). */
export function vehicleRows(store: HitStore, vehicle: string, grouping: Grouping): Uint32Array {
  const key = `${vehicle}|${grouping}|${store.n}`;
  let m = viewRows.get(store);
  if (!m) viewRows.set(store, (m = new Map()));
  let r = m.get(key);
  if (!r) {
    if (m.size > 16) m.clear();
    r = rowsOf(store, vehicle, grouping);
    m.set(key, r);
  }
  return r;
}

export function forgetRows(store: HitStore): void {
  viewRows.delete(store);
}

/** Splits a filter into the comparison's halves. */
function halves(s: HitStore, base: HitFilter, cmp: Compare): [(i: number) => boolean, (i: number) => boolean] {
  const c = s.cols;
  const side = (values: string[]): ((i: number) => boolean) => {
    const want = new Set(values);
    switch (cmp.field) {
      case 'victimTeam': {
        const t = Uint8Array.from(s.teams.list, (x) => (want.has(x) ? 1 : 0));
        return (i) => t[c.victimTeam[i]] === 1;
      }
      case 'ammoType': {
        const t = Uint8Array.from(s.ammoTypes.list, (x) => (want.has(x) ? 1 : 0));
        return (i) => t[c.ammoType[i]] === 1;
      }
      case 'kind':
        return (i) => want.has(s.kindOf(i));
      case 'won':
        return (i) => (c.flags[i] & FLAG_RESULT_KNOWN) !== 0 && want.has(c.flags[i] & FLAG_WON ? 'won' : 'lost');
      default: {
        const f = cmp.field;
        const ok = Uint8Array.from(s.matches, (m) => (want.has(String(m[f as 'map'])) ? 1 : 0));
        return (i) => ok[c.match[i]] === 1;
      }
    }
  };
  void base;
  return [side(cmp.a), side(cmp.b)];
}

const EMPTY_MARKS = () => ({ n: 0, point: new Float32Array(0), normal: new Float32Array(0), index: new Uint32Array(0), result: new Uint8Array(0), calibre: new Float32Array(0), effects: new Uint32Array(0) });

/** A model's plates and what they make of the vehicle's hits (`plates` request), by its key. */
export interface PlateSet {
  count: number;
  ph: PlateHits;
  /** Per hit of the store, its place among the vehicle's rows (`ph`'s), -1 none. */
  at: Int32Array;
  vehicle: string;
  grouping: Grouping;
  /** The plates themselves, for the surface heat. */
  plates?: PlateGeometry[];
}


/** The vehicle's hits that lie on a plate, as the heat takes them (`heat.ts` channels), and their places among its rows. */
function heatHits(store: HitStore, ps: PlateSet, rows: Uint32Array): HeatHits & { js: Uint32Array } {
  const js: number[] = [];
  for (let j = 0; j < rows.length; j++) if (ps.ph.plate[j] >= 0 && Number.isFinite(ps.ph.point[j * 3])) js.push(j);
  const n = js.length;
  const out = { n, js: Uint32Array.from(js), p: new Float32Array(n * 3), nrm: new Float32Array(n * 3), w: new Float32Array(n * CHANNELS) };
  const c = store.cols;
  for (let k = 0; k < n; k++) {
    const j = js[k];
    const i = rows[j];
    out.p.set(ps.ph.point.subarray(j * 3, j * 3 + 3), k * 3);
    out.nrm.set(ps.ph.normal.subarray(j * 3, j * 3 + 3), k * 3);
    const w = k * CHANNELS;
    out.w[w + CH_HITS] = 1;
    if (armourKnown(c, i)) {
      out.w[w + CH_KNOWN] = 1;
      if (c.result[i] >= 2) out.w[w + CH_THROUGH] = 1;
    }
    if (c.effects[i] & (EFFECT_BIT.lethal | EFFECT_BIT.killingShot)) out.w[w + CH_LETHAL] = 1;
    if (c.flags2[i] & FLAG2_DAMAGE) {
      out.w[w + CH_DAMAGE] = c.damage[i] / 1000;
      out.w[w + CH_DAMAGED] = 1;
    }
  }
  return out;
}

/** Only the hits with `keep` set, as a set of their own (a surface too large for a plan). */
function onlyKept(h: HeatHits, keep: Uint8Array): HeatHits {
  const at: number[] = [];
  for (let k = 0; k < h.n; k++) if (keep[k]) at.push(k);
  const out: HeatHits = { n: at.length, p: new Float32Array(at.length * 3), nrm: new Float32Array(at.length * 3), w: new Float32Array(at.length * CHANNELS) };
  at.forEach((k, q) => {
    out.p.set(h.p.subarray(k * 3, k * 3 + 3), q * 3);
    out.nrm.set(h.nrm.subarray(k * 3, k * 3 + 3), q * 3);
    out.w.set(h.w.subarray(k * CHANNELS, (k + 1) * CHANNELS), q * CHANNELS);
  });
  return out;
}

/** The surface cut for a vehicle's hits and where each hit goes on it (null: too many places to keep). */
interface Cut {
  s: HeatSurface;
  plan: HeatPlan | null;
}

/**
 * The surface cut for the vehicle's hits, whatever the filters: a filter dragged paints the same triangles anew
 * instead of cutting them again, and the surface does not change under the heat. The last few of each model.
 */
const cuts = new WeakMap<PlateHits, { hits: ReturnType<typeof heatHits>; cuts: Map<string, Cut> }>();
function cutFor(store: HitStore, ps: PlateSet, rows: Uint32Array, radius: number, most: number): Cut & { hits: ReturnType<typeof heatHits> } {
  let m = cuts.get(ps.ph);
  if (!m) cuts.set(ps.ph, (m = { hits: heatHits(store, ps, rows), cuts: new Map() }));
  const key = `${radius.toFixed(4)}|${most}`;
  let cut = m.cuts.get(key);
  if (!cut) {
    // Two radii at most: the fine and the coarse cut of the one shown, and of the one before.
    if (m.cuts.size > 3) m.cuts.clear();
    // Fine only where the hits reach (three radii), coarse where the surface stays bare.
    const s = surfaceOf(ps.plates!, edgeFor(radius), 14, nearHits([m.hits], radius * 3), most);
    m.cuts.set(key, (cut = { s, plan: planOf(s, m.hits, radius) }));
  }
  return { ...cut, hits: m.hits };
}

/** The surface heat of the view (`ViewRequest.heat`): its mesh and its legend. */
function heatOf(store: HitStore, q: ViewRequest, ps: PlateSet, rows: Uint32Array, keep: (i: number) => boolean): ViewResult['heat'] {
  const h = q.heat;
  if (!h || !ps.plates?.length) return null;
  const radius = Math.max(0.005, Math.min(2, h.radius));
  const { s, plan, hits } = cutFor(store, ps, rows, radius, h.maxTriangles ?? MOST_TRIANGLES);
  const channels = channelsOf(h.value);
  const side = (test: (i: number) => boolean) => {
    const on = new Uint8Array(hits.n);
    for (let k = 0; k < hits.n; k++) on[k] = test(rows[hits.js[k]]) ? 1 : 0;
    if (plan) return splatPlan(s, plan, hits, on, channels);
    const some = onlyKept(hits, on);
    return { ...splat(s, some, radius), n: some.n };
  };
  const A = side(keep);
  const B = h.b ? side(compileFilter(store, h.b, { ph: ps.ph, at: ps.at })) : null;
  const a = { n: A.n }, bn = B?.n ?? 0;
  const values = valuesOf(s.V, A.acc, B ? B.acc : null, h.value, radius, q.minHits, { a: a.n - A.off, b: bn - (B?.off ?? 0) });
  const diverging = !!B;
  const scale = scaleOf(s, values, diverging, h.value);
  let peak = -Infinity, peakAt: [number, number, number] | null = null;
  for (let v = 0; v < s.V; v++) {
    const x = diverging ? Math.abs(values[v]) : values[v];
    if (Number.isFinite(x) && x > peak) {
      peak = x;
      peakAt = [s.pos[v * 3], s.pos[v * 3 + 1], s.pos[v * 3 + 2]];
    }
  }
  const mesh = meshOf(s, values, scale, diverging, h.lut);
  return {
    mesh,
    count: s.T * 3,
    legend: { value: h.value, diff: diverging, lo: scale.lo, hi: scale.hi, diverging, hits: a.n - A.off, off: A.off, hitsB: bn - (B?.off ?? 0), radius, edge: edgeFor(radius), peak: Number.isFinite(peak) ? peak : 0, peakAt },
  };
}

/** The view of the panel's choice over `store`'s hits, with the model's plates `set` (by the request's key). */
/** The filter numbers' spans, worked out once a vehicle and model. */
const spanCache = new WeakMap<Uint32Array, { ph: PlateHits | null; spans: ViewResult['spans'] }>();
function spansFor(store: HitStore, rows: Uint32Array, ph: PlateHits | null): ViewResult['spans'] {
  const had = spanCache.get(rows);
  if (had && had.ph === ph) return had.spans;
  const spans = spansOf(store, rows, ph);
  spanCache.set(rows, { ph, spans });
  return spans;
}

export function view(store: HitStore, q: ViewRequest, set: PlateSet | undefined): ViewResult {
  const t0 = performance.now();
  const rows = vehicleRows(store, q.vehicle, q.grouping);
  const ps = set && set.vehicle === q.vehicle && set.grouping === q.grouping ? set : undefined;
  const keep = compileFilter(store, q.filter, ps ? { ph: ps.ph, at: ps.at } : null);
  const c = store.cols;
  let kept = 0, known = 0, through = 0, armour = 0;
  const cov = { plate: 0, angle: 0, dir: 0, speed: 0, speedRecorded: 0, parts: 0, distance: 0, pose: 0 };
  const keptRows: number[] = [];
  // The calibres that struck this vehicle (the column's tenth of a millimetre), the most hits first: the calibre list.
  const cal = new Map<number, number>();
  for (let j = 0; j < rows.length; j++) {
    const i = rows[j];
    const ak = armourKnown(c, i);
    if (ak) armour++;
    if (!q.draft && c.calibre[i]) cal.set(c.calibre[i], (cal.get(c.calibre[i]) ?? 0) + 1);
    if (!keep(i)) continue;
    kept++;
    keptRows.push(j);
    if (ak) {
      known++;
      if (c.result[i] >= 2) through++;
    }
    if (c.flags[i] & FLAG_DIR) cov.dir++;
    if (c.flags[i] & FLAG_DIST) cov.distance++;
    if (c.flags[i] & FLAG_POSE) cov.pose++;
    if (store.speedSrc[i]) cov.speed++;
    if (store.speedSrc[i] === SRC_RECORDED) cov.speedRecorded++;
    if (c.effects[i] & (PARTS_KNOWN | CREW_KNOWN)) cov.parts++;
    if (ps) {
      if (ps.ph.plate[j] >= 0) cov.plate++;
      if (Number.isFinite(ps.ph.angle[j])) cov.angle++;
    }
  }
  // No armour result on any of the vehicle's hits (DCS World, IL-2 record none): a penetration rate says nothing, the hits do.
  const metric: PlateMetric = q.metricAuto && !q.compare ? (armour > 0 ? 'rate' : 'density') : q.metric;
  let stats: PlateStat[] | null = null;
  let colours: ViewResult['colours'] = null;
  let compare: ViewResult['compare'] = null;
  // A slider held over the heat: the plates' numbers and colours wait until it is let go.
  const heatOnly = !!q.draft && !!q.heat;
  if (ps && !heatOnly) {
    stats = plateStats(store, ps.ph, ps.count, keep);
    let diff: number[] | null = null;
    if (q.compare) {
      const [ha, hb] = halves(store, q.filter, q.compare);
      const a = plateStats(store, ps.ph, ps.count, (i) => keep(i) && ha(i));
      const b = plateStats(store, ps.ph, ps.count, (i) => keep(i) && hb(i));
      diff = a.map((x, k) => (x.known >= q.minHits && b[k].known >= q.minHits ? x.rate - b[k].rate : NaN));
      const z = a.map((x, k) => twoProportion(x.through, x.known, b[k].through, b[k].known).z);
      compare = { a, b, diff, z, aHits: a.reduce((s, x) => s + x.hits, 0), bHits: b.reduce((s, x) => s + x.hits, 0) };
    }
    colours = plateColours(stats, q.compare ? 'diff' : metric, q.minHits, diff, q.centre);
  }
  // Marks: an even sample of the kept hits that lie on a plate.
  let marks = EMPTY_MARKS();
  if (ps && q.marks > 0) {
    const on = keptRows.filter((j) => ps.ph.plate[j] >= 0 && Number.isFinite(ps.ph.point[j * 3]));
    const step = Math.max(1, on.length / q.marks);
    const n = Math.min(on.length, q.marks);
    marks = { n, point: new Float32Array(n * 3), normal: new Float32Array(n * 3), index: new Uint32Array(n), result: new Uint8Array(n), calibre: new Float32Array(n), effects: new Uint32Array(n) };
    for (let k = 0; k < n; k++) {
      const j = on[Math.floor(k * step)];
      const i = rows[j];
      marks.point.set(ps.ph.point.subarray(j * 3, j * 3 + 3), k * 3);
      marks.normal.set(ps.ph.normal.subarray(j * 3, j * 3 + 3), k * 3);
      marks.index[k] = i;
      marks.result[k] = c.result[i];
      marks.calibre[k] = c.calibre[i] / 10;
      marks.effects[k] = c.effects[i];
    }
  }
  // Charts and tables over the kept hits (of the plate asked, when one is).
  const onPlate = ps && q.plate >= 0 ? (i: number) => ps.at[i] >= 0 && ps.ph.plate[ps.at[i]] === q.plate : null;
  const keepChart = onPlate ? (i: number) => keep(i) && onPlate(i) : keep;
  const charts = q.charts.map((ch) => (ch.kind === 'rate' ? rateOver(store, rows, ch.field, keepChart, ps?.ph ?? null, ch.split) : histogram(store, rows, ch.field, keepChart, ps?.ph ?? null)));
  const top: Record<string, TopRow[]> = {};
  for (const by of q.top) top[by] = topBy(store, rows, by, keepChart, 20);
  const heat = ps ? heatOf(store, q, ps, rows, keep) : null;
  return { key: `${q.vehicle}|${q.grouping}`, hits: rows.length, kept, known, through, metric, stats, colours, compare, marks, charts, top, coverage: cov, heat, spans: q.draft ? {} : spansFor(store, rows, ps?.ph ?? null), calibres: [...cal.entries()].sort((a, b) => b[1] - a[1]).slice(0, 200).map(([v, n]) => [String(v / 10), n] as [string, number]), ms: performance.now() - t0 };
}

/** The rows of a vehicle that pass the filter, as a table (at most `limit`, an even sample past it). */
export function hitRows(s: HitStore, q: Extract<HitWorkerRequest, { type: 'rows' }>, set: PlateSet | undefined): HitRows {
  const c = s.cols;
  const rows = vehicleRows(s, q.vehicle, q.grouping);
  const ps = set && set.vehicle === q.vehicle && set.grouping === q.grouping ? set : undefined;
  const keep = compileFilter(s, q.filter, ps ? { ph: ps.ph, at: ps.at } : null);
  const js: number[] = [];
  for (let j = 0; j < rows.length; j++) if (keep(rows[j])) js.push(j);
  const step = Math.max(1, js.length / Math.max(1, q.limit));
  const n = Math.min(js.length, q.limit);
  const pick = (k: number) => js[Math.floor(k * step)];
  /** Codes into a list of their own, made as they come. */
  const coder = () => {
    const m = new Map<string, number>();
    const labels: string[] = [];
    return { labels, code: (v: string) => {
      let k = m.get(v);
      if (k === undefined) m.set(v, (k = labels.push(v) - 1));
      return k;
    } };
  };
  const catNames = ['vehicle', 'attacker', 'attacker class', 'attacker nation', 'shell type', 'shell', 'shell kind', 'result', 'plate', 'map', 'mode', 'version', 'converter', 'shooter'];
  const coders = catNames.map(() => coder());
  const codes = catNames.map(() => new Uint32Array(n));
  const numNames = ['angle', 'speed', 'descent', 'distance', 'effMm', 'calibre', 'damage', 'penetrated', 'won', ...EFFECTS];
  const nums = numNames.map(() => new Float32Array(n));
  const out: HitRows = { n, total: js.length, time: new Float32Array(n), x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), match: new Uint32Array(n), matchLabels: [], player: new Uint32Array(n), playerLabels: [], team: new Uint32Array(n), teamLabels: [], cats: [], nums: [] };
  const mc = coder(), pc = coder(), tc = coder();
  for (let k = 0; k < n; k++) {
    const j = pick(k);
    const i = rows[j];
    const m = s.matches[c.match[i]];
    out.time[k] = c.time[i];
    const pj = ps ? ps.at[i] : -1;
    if (ps && pj >= 0 && Number.isFinite(ps.ph.point[pj * 3])) {
      out.x[k] = ps.ph.point[pj * 3];
      out.y[k] = ps.ph.point[pj * 3 + 1];
      out.z[k] = ps.ph.point[pj * 3 + 2];
    } else if (c.flags[i] & FLAG_LOCAL) {
      const u = localScale(c, i);
      out.x[k] = c.lx[i] / u;
      out.y[k] = c.ly[i] / u;
      out.z[k] = c.lz[i] / u;
    }
    out.match[k] = mc.code(m.id);
    out.player[k] = pc.code(s.players.list[c.attackerPlayer[i]]);
    out.team[k] = tc.code(s.teams.list[c.victimTeam[i]]);
    const meta = s.meta[c.attacker[i]];
    const plate = ps && pj >= 0 ? ps.ph.plate[pj] : -1;
    const vals = [
      s.vehicles.list[c.victim[i]],
      s.vehicles.list[c.attacker[i]],
      meta?.cls ?? '',
      meta?.nation ?? '',
      s.ammoTypes.list[c.ammoType[i]],
      s.ammoNames.list[c.ammoName[i]],
      s.kindOf(i),
      RESULTS[c.result[i]],
      plate >= 0 && q.plateNames ? (q.plateNames[plate] ?? '') : '',
      m.map,
      m.mode,
      m.gameVersion,
      m.converterVersion,
      s.players.list[c.attackerPlayer[i]],
    ];
    for (let a = 0; a < vals.length; a++) codes[a][k] = coders[a].code(vals[a]);
    const flag = c.flags[i];
    const v = [
      ps && pj >= 0 ? ps.ph.angle[pj] : NaN,
      s.speedSrc[i] ? s.speed[i] : NaN,
      s.descent[i] !== NONE16 ? s.descent[i] / 100 : NaN,
      distOf(c, i),
      ps && pj >= 0 ? ps.ph.effMm[pj] : NaN,
      c.calibre[i] ? c.calibre[i] / 10 : NaN,
      c.flags2[i] & FLAG2_DAMAGE ? c.damage[i] / 10 : NaN,
      armourKnown(c, i) ? (c.result[i] >= 2 ? 1 : 0) : NaN,
      flag & FLAG_RESULT_KNOWN ? (flag & FLAG_WON ? 1 : 0) : NaN,
      ...EFFECTS.map((_, b) => effectOf(c.effects[i], 1 << b)),
    ];
    for (let a = 0; a < v.length; a++) nums[a][k] = v[a];
  }
  out.matchLabels = mc.labels;
  out.playerLabels = pc.labels;
  out.teamLabels = tc.labels;
  out.cats = catNames.map((name, a) => ({ name, codes: codes[a], labels: coders[a].labels }));
  out.nums = numNames.map((name, a) => ({ name, data: nums[a] }));
  return out;
}

export function hit(s: HitStore, index: number, ps: PlateSet | undefined): HitDetail | null {
  const c = s.cols;
  if (index < 0 || index >= s.n) return null;
  const m = s.matches[c.match[index]];
  const j = ps ? ps.at[index] : -1;
  const effects = EFFECTS.filter((_, b) => c.effects[index] & (1 << b));
  const flag = c.flags[index];
  return {
    index,
    match: { id: m.id, file: m.file, map: m.map, mode: m.mode, started: m.started, gameVersion: m.gameVersion },
    time: c.time[index],
    victim: s.vehicles.list[c.victim[index]],
    attacker: s.vehicles.list[c.attacker[index]],
    victimPlayer: s.players.list[c.victimPlayer[index]],
    attackerPlayer: s.players.list[c.attackerPlayer[index]],
    victimTeam: s.teams.list[c.victimTeam[index]],
    attackerTeam: s.teams.list[c.attackerTeam[index]],
    won: flag & FLAG_RESULT_KNOWN ? (flag & FLAG_WON) !== 0 : null,
    result: RESULTS[c.result[index]],
    resultSource: c.result[index] ? (c.flags2[index] & FLAG2_RESULT_DERIVED ? 'derived' : 'recorded') : 'unknown',
    calibre: c.calibre[index] ? c.calibre[index] / 10 : null,
    ammoType: s.ammoTypes.list[c.ammoType[index]],
    ammoName: s.ammoNames.list[c.ammoName[index]],
    kind: s.kindOf(index),
    part: c.part[index],
    speed: s.speedSrc[index] ? s.speed[index] : null,
    speedSource: sourceName(s.speedSrc[index]),
    descent: s.descent[index] !== NONE16 ? s.descent[index] / 100 : null,
    descentSource: sourceName(s.descentSrc[index]),
    distance: flag & FLAG_DIST ? distOf(c, index) : null,
    distanceSource: flag & FLAG_DIST ? 'derived' : 'unknown',
    angle: ps && j >= 0 && Number.isFinite(ps.ph.angle[j]) ? ps.ph.angle[j] : null,
    angleSource: ps && j >= 0 ? sourceName(ps.ph.angleSrc[j]) : 'unknown',
    effMm: ps && j >= 0 && Number.isFinite(ps.ph.effMm[j]) ? ps.ph.effMm[j] : null,
    plate: ps && j >= 0 ? ps.ph.plate[j] : -1,
    effects,
    partsKnown: (c.effects[index] & PARTS_KNOWN) !== 0,
    damage: c.flags2[index] & FLAG2_DAMAGE ? c.damage[index] / 1000 : null,
    pointSource: flag & FLAG_LOCAL ? (c.flags2[index] & FLAG2_LOCAL_EST ? 'estimate' : 'recorded') : 'unknown',
    dirSource: flag & FLAG_DIR ? (c.flags2[index] & FLAG2_DIR_DERIVED ? 'derived' : 'recorded') : 'unknown',
    local: flag & FLAG_LOCAL ? [c.lx[index] / localScale(c, index), c.ly[index] / localScale(c, index), c.lz[index] / localScale(c, index)] : null,
    dir: flag & FLAG_DIR ? [c.dx[index] / 127, c.dy[index] / 127, c.dz[index] / 127] : null,
    pose: (flag & FLAG_POSE) !== 0,
  };
}
