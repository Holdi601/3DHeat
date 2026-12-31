import { describe, expect, it } from 'vitest';
import { DEFAULT_SYNTH, generateSynthetic } from '../data/synth';
import type { Dataset } from '../state/types';
import { storeOf } from './columns';
import { catalogOf, type Catalog } from './fields';
import { finishTile, type TileData } from './finish';
import { makeDashboard, makeTile, parseBundle, parseMeasure, reid, type Dashboard, type FilterDef, type Tile, type TileKind } from './model';
import { drillDown, drillFilters, drillTargets, drillUp, expandDown, planTile, throughFilters, tileClauses, toggleSelection, type Interaction, type Selection, NO_LINK } from './plan';
import { Engine, mergePartials, popcount, runAll, type Merged, type QuerySpec } from './query';
import { queryColumns } from './columns';
import { bindRow } from '../versus/expr';
import { wilson } from './ci';
import { csvRows } from './export';
import { threats } from '../vehicle/mass/dashSource';

/** Synthetic rows: 4 teams of 3, three matches, an event, a weapon, a speed, a won flag. */
function data(rows = 24_000): Dataset {
  const ds = generateSynthetic({ ...DEFAULT_SYNTH, rows, teams: 4, playersPerTeam: 3, seed: 5 });
  const n = ds.count;
  const ev = new Uint32Array(n);
  const weapon = new Uint32Array(n);
  const speed = new Float32Array(n);
  const won = new Float32Array(n);
  const ses = new Uint32Array(n);
  const [t0, t1] = ds.timeRange;
  const third = (t1 - t0) / 3;
  for (let i = 0; i < n; i++) {
    ev[i] = i % 50 === 0 ? 1 : i % 70 === 0 ? 2 : 0;
    weapon[i] = i % 5;
    speed[i] = (i % 100) / 10;
    won[i] = ds.teamId![i] % 2 === 0 ? 1 : 0;
    ses[i] = Math.min(2, Math.floor((ds.time![i] - t0) / third));
  }
  ds.attrs.push(
    { name: 'Event type', kind: 'category', data: ev, min: 0, max: 2, categories: ['position', 'kill', 'death'] },
    { name: 'weapon', kind: 'category', data: weapon, min: 0, max: 4, categories: ['rifle', 'smg', 'shotgun', 'sniper', 'pistol'] },
    { name: 'speed', kind: 'number', data: speed, min: 0, max: 9.9 },
    { name: 'Round won', kind: 'number', data: won, min: 0, max: 1 },
  );
  ds.sessionId = ses;
  ds.sessionLabels = ['m1', 'm2', 'm3'];
  ds.sessionStart = new Float32Array([t0, t0 + third, t0 + 2 * third]);
  ds.sessionEnd = new Float32Array([t0 + third, t0 + 2 * third, t1]);
  return ds;
}

const DS = data();

interface Rig {
  ds: Dataset;
  cat: Catalog;
  dash: Dashboard;
  pageId: string;
  engines: Engine[];
}

function rig(dashPatch: Partial<Dashboard> = {}, ds = DS, shards = 1): Rig {
  const b = makeDashboard('Test');
  const dash = { ...b.dashboard, ...dashPatch, link: { followView: false, driveView: false, volume: false } };
  const cat = catalogOf(ds, dash);
  return { ds, cat, dash, pageId: b.pages[0].id, engines: Array.from({ length: shards }, () => null as unknown as Engine) };
}

const inter = (r: Rig, extra: Partial<Interaction> = {}): Interaction => ({ pageId: r.pageId, selection: null, drill: {}, through: null, ...extra });

/** Run a tile's queries over the rig's data (split across `shards` engines, as the workers split it) and finish it. */
function run(r: Rig, tile: Tile, it: Interaction = inter(r), engines?: Engine[]): { data: TileData; results: Map<string, Merged> } {
  const page = { id: r.pageId, dashId: r.dash.id, name: 'P', order: 0, filters: [] as FilterDef[] };
  const plan = planTile(r.cat, r.dash, page, tile, it, NO_LINK)!;
  const keys = queryColumns(plan.queries);
  let es = engines;
  if (!es) {
    const full = storeOf(r.ds, keys);
    // Two shards: halves of the rows, as the workers hold them.
    const half = Math.floor(full.n / 2);
    const cut = (lo: number, hi: number) => ({ ...full, n: hi - lo, cols: Object.fromEntries(Object.entries(full.cols).map(([k, v]) => [k, v.subarray(lo, hi)])) });
    es = [new Engine(cut(0, half)), new Engine(cut(half, full.n))];
  }
  const parts = es.map((e) => runAll(e.run(plan.queries)));
  const results = new Map<string, Merged>();
  plan.queries.forEach((q: QuerySpec, i) => results.set(q.id, mergePartials(q, parts.map((p) => p[i]))));
  return { data: finishTile(r.cat, tile, plan, results), results };
}

const tile = (r: Rig, kind: TileKind, extra: Partial<Tile> = {}) => makeTile(r.pageId, kind, { x: 0, y: 0 }, extra);

/** Brute force over the rows. */
function brute(ds: Dataset, keep: (i: number) => boolean) {
  const speed = ds.attrs.find((a) => a.name === 'speed')!.data as Float32Array;
  let n = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  const persons = new Set<number>();
  const vals: number[] = [];
  for (let i = 0; i < ds.count; i++) {
    if (!keep(i)) continue;
    n++;
    sum += speed[i];
    min = Math.min(min, speed[i]);
    max = Math.max(max, speed[i]);
    persons.add(ds.personId![i]);
    vals.push(speed[i]);
  }
  vals.sort((a, b) => a - b);
  return { n, sum, mean: sum / n, min, max, persons: persons.size, median: vals[Math.floor(vals.length / 2)] };
}

const kpi = (d: TileData) => {
  if (d.kind !== 'kpi') throw new Error(`not a kpi: ${JSON.stringify(d).slice(0, 200)}`);
  return d;
};

describe('dashboard measures', () => {
  const r = rig();
  const all = brute(DS, () => true);
  it('count, distinct, sum, mean, min, max over every row', () => {
    const v = (values: Tile['values']) => kpi(run(r, tile(r, 'kpi', { values, opts: { compare: 'none', spark: false } })).data).value;
    expect(v([{ agg: 'count' }])).toBe(DS.count);
    expect(v([{ agg: 'distinct', field: 'person' }])).toBe(all.persons);
    expect(v([{ agg: 'sum', field: 'c:speed' }])).toBeCloseTo(all.sum, 0);
    expect(v([{ agg: 'mean', field: 'c:speed' }])).toBeCloseTo(all.mean, 4);
    expect(v([{ agg: 'min', field: 'c:speed' }])).toBeCloseTo(all.min, 5);
    expect(v([{ agg: 'max', field: 'c:speed' }])).toBeCloseTo(all.max, 5);
  });
  it('median and percentiles from fine bins, to a bin', () => {
    const med = kpi(run(r, tile(r, 'kpi', { values: [{ agg: 'median', field: 'c:speed' }], opts: { compare: 'none', spark: false } })).data).value;
    expect(Math.abs(med - all.median)).toBeLessThan(0.1);
    const p90 = kpi(run(r, tile(r, 'kpi', { values: [{ agg: 'pct', field: 'c:speed', p: 90 }], opts: { compare: 'none', spark: false } })).data).value;
    expect(p90).toBeGreaterThan(8.5);
    expect(p90).toBeLessThan(9.4);
  });
  it('share, rate, per minute, ratio and calculated measures', () => {
    const kills = brute(DS, (i) => i % 50 === 0).n;
    const deaths = brute(DS, (i) => i % 50 !== 0 && i % 70 === 0).n;
    const rd: Rig = { ...r, dash: { ...r.dash, measures: [
      { id: 'k', name: 'Kills', agg: 'count', where: 'event == "kill"' },
      { id: 'd', name: 'Deaths', agg: 'count', where: 'event == "death"' },
      { id: 'kd', name: 'KD', agg: 'ratio', num: 'k', den: 'd' },
      { id: 'c', name: 'Calc', agg: 'calc', expr: '`Kills` / `Deaths` * 100' },
      { id: 'c2', name: 'Calc2', agg: 'calc', expr: 'countIf(event == "kill") / count()' },
      { id: 'c3', name: 'Calc3', agg: 'calc', expr: 'kills() + deaths()' },
    ] } };
    const v = (values: Tile['values']) => kpi(run(rd, tile(rd, 'kpi', { values, opts: { compare: 'none', spark: false } })).data).value;
    expect(v([{ m: 'k' }])).toBe(kills);
    expect(v([{ m: 'kd' }])).toBeCloseTo(kills / deaths, 6);
    expect(v([{ m: 'c' }])).toBeCloseTo((kills / deaths) * 100, 4);
    expect(v([{ m: 'c2' }])).toBeCloseTo(kills / DS.count, 6);
    expect(v([{ m: 'c3' }])).toBe(kills + deaths);
    expect(v([{ agg: 'rate', where: 'event == "kill"' }])).toBeCloseTo(kills / DS.count, 6);
    expect(v([{ agg: 'share' }])).toBe(1);
    const pm = v([{ agg: 'perMin' }]);
    expect(pm).toBeGreaterThan(0);
  });
  it('a bar chart by team: per-team counts adding up to the rows, team colours', () => {
    const d = run(r, tile(r, 'bar', { axis: ['team'] })).data;
    if (d.kind !== 'chart') throw new Error(d.kind);
    expect(d.chart.groups.length).toBe(4);
    expect(d.chart.values[0].reduce((a, b) => a + b, 0)).toBe(DS.count);
    expect(d.chart.groups.every((g) => g.team !== undefined)).toBe(true);
  });
  it('folds past "most" into Other, exactly for counts', () => {
    const d = run(r, tile(r, 'bar', { axis: ['person'], opts: { top: 5 } })).data;
    if (d.kind !== 'chart') throw new Error(d.kind);
    expect(d.chart.groups.length).toBe(5);
    expect(d.chart.groups[4].key).toBe('other');
    expect(d.chart.values[0].reduce((a, b) => a + b, 0)).toBe(DS.count);
  });
  it('stacked to 100 %: each bar sums to one', () => {
    const d = run(r, tile(r, 'bar', { axis: ['team'], legend: 'c:weapon', opts: { stack: 'percent' } })).data;
    if (d.kind !== 'chart') throw new Error(d.kind);
    for (let g = 0; g < d.chart.groups.length; g++) expect(d.chart.values.reduce((s, row) => s + (row[g] || 0), 0)).toBeCloseTo(1, 6);
  });
  it('tables, pivots, box plots, bands, treemaps, the mini map and bubbles come out whole', () => {
    const tb = run(r, tile(r, 'table', { axis: ['team', 'c:weapon'], values: [{ agg: 'count' }, { agg: 'mean', field: 'c:speed' }] })).data;
    expect(tb.kind === 'table' && tb.rows.length === 20 && tb.rows.reduce((s, x) => s + x.values[0], 0) === DS.count).toBe(true);
    const pv = run(r, tile(r, 'pivot', { axis: ['team'], legend: 'c:weapon' })).data;
    expect(pv.kind === 'pivot' && pv.rows.length === 4 && pv.cols.length === 5).toBe(true);
    const bx = run(r, tile(r, 'box', { axis: ['team'], values: [{ agg: 'median', field: 'c:speed' }] })).data;
    expect(bx.kind === 'box' && bx.groups.length === 4 && bx.groups.every((g) => g.q[0] <= g.q[2] && g.q[2] <= g.q[4])).toBe(true);
    const bd = run(r, tile(r, 'bands', { values: [{ agg: 'median', field: 'c:speed' }] })).data;
    expect(bd.kind === 'bands' && bd.bins.length >= 8).toBe(true);
    const tm = run(r, tile(r, 'treemap', { axis: ['c:weapon'] })).data;
    expect(tm.kind === 'items' && tm.items.length === 5).toBe(true);
    const mm = run(r, tile(r, 'minimap')).data;
    expect(mm.kind === 'map' && mm.counts.reduce((a, b) => a + b, 0) === DS.count).toBe(true);
    const sc = run(r, tile(r, 'scatter', { axis: ['person'], values: [{ agg: 'mean', field: 'c:speed' }, { agg: 'count' }] })).data;
    expect(sc.kind === 'bubble' && sc.points.length === 12).toBe(true);
  });
});

describe('totals and rates that do not simply add up', () => {
  // Matches of 1, 3 and 6 parts of the time.
  const L: Dataset = (() => {
    const ds = data();
    const [t0, t1] = [ds.sessionStart![0], ds.sessionEnd![2]];
    const at = [0, 0.1, 0.4, 1].map((k) => t0 + (t1 - t0) * k);
    ds.sessionStart = Float32Array.from(at.slice(0, 3));
    ds.sessionEnd = Float32Array.from(at.slice(1));
    ds.sessionId = Uint32Array.from(ds.time!, (t) => (t < at[1] ? 0 : t < at[2] ? 1 : 2));
    return ds;
  })();
  const minutes = Array.from(L.sessionStart!, (a, m) => (L.sessionEnd![m] - a) / 60);
  const rows = (keep: (i: number) => boolean) => brute(L, keep).n;
  const inMatch = (m: number) => rows((i) => L.sessionId![i] === m);
  const r = rig({}, L);
  const noSpark = { compare: 'none' as const, spark: false };

  it('a distinct count in a total counts each once, not once a row of the table', () => {
    const all = brute(L, () => true).persons;
    const t = run(r, tile(r, 'table', { axis: ['c:weapon'], values: [{ agg: 'distinct', field: 'person' }] })).data;
    if (t.kind !== 'table') throw new Error(t.kind);
    expect(t.totals[0]).toBe(all);
    const p = run(r, tile(r, 'pivot', { axis: ['team'], legend: 'c:weapon', values: [{ agg: 'distinct', field: 'person' }] })).data;
    if (p.kind !== 'pivot') throw new Error(p.kind);
    p.rows.forEach((x, k) => expect(p.rowTotals[0][k]).toBe(brute(L, (i) => L.teamId![i] === x.cell).persons));
    const weapon = L.attrs.find((a) => a.name === 'weapon')!.data;
    p.cols.forEach((c, k) => expect(p.colTotals[0][k]).toBe(brute(L, (i) => weapon[i] === c.index).persons));
  });

  it('a share of all in a pivot: the rows\' totals are their own share', () => {
    const rd: Rig = { ...r, dash: { ...r.dash, measures: [{ id: 's', name: 'S', agg: 'calc', expr: 'ofAll(count())' }] } };
    const p = run(rd, tile(rd, 'pivot', { axis: ['team'], legend: 'c:weapon', values: [{ m: 's' }] })).data;
    if (p.kind !== 'pivot') throw new Error(p.kind);
    p.rows.forEach((x, k) => expect(p.rowTotals[0][k]).toBeCloseTo(rows((i) => L.teamId![i] === x.cell) / L.count, 6));
  });

  it('a condition over a saved measure holds inside it', () => {
    const rd: Rig = { ...r, dash: { ...r.dash, measures: [
      { id: 'k', name: 'Kills', agg: 'count', where: 'event == "kill"' },
      { id: 'n', name: 'Rows', agg: 'count' },
      { id: 'q', name: 'Rate', agg: 'rate', where: 'event == "kill"' },
      { id: 'c', name: 'C', agg: 'calc', expr: '`Kills` where speed > 5' },
      { id: 'c2', name: 'C2', agg: 'calc', expr: '`Rows` where speed > 5' },
      { id: 'c3', name: 'C3', agg: 'calc', expr: '`Rate` where speed > 5' },
    ] } };
    const v = (m: string) => kpi(run(rd, tile(rd, 'kpi', { values: [{ m }], opts: noSpark })).data).value;
    const speed = L.attrs.find((a) => a.name === 'speed')!.data;
    const [k, n] = [rows((i) => i % 50 === 0 && speed[i] > 5), rows((i) => speed[i] > 5)];
    expect(v('c')).toBe(k);
    expect(v('c2')).toBe(n);
    expect(v('c3')).toBeCloseTo(k / n, 6);
  });

  it('a minute is one of the time shown: of matches of different lengths, of the match picked, of the stretch of time', () => {
    const v = (extra: Partial<Tile>) => kpi(run(r, tile(r, 'kpi', { values: [{ agg: 'perMin' }], opts: noSpark, ...extra })).data).value;
    const all = minutes.reduce((a, b) => a + b, 0);
    expect(v({})).toBeCloseTo(L.count / all, 3);
    expect(v({ filters: [{ id: 'f', field: 'session', op: 'in', values: ['m2'] }] })).toBeCloseTo(inMatch(1) / minutes[1], 3);
    expect(v({ filters: [{ id: 'f', field: 'session', op: 'out', values: ['m2'] }] })).toBeCloseTo((inMatch(0) + inMatch(2)) / (minutes[0] + minutes[2]), 3);
    // The first half minute of each match, one of them shorter or not.
    const half = rows((i) => L.time![i] - L.sessionStart![L.sessionId![i]] <= 30);
    expect(v({ filters: [{ id: 'f', field: 'mtime', op: 'range', lo: 0, hi: 30 }] })).toBeCloseTo(half / minutes.reduce((s, m) => s + Math.min(0.5, m), 0), 2);
  });

  it('by match and along the time each mark is a minute of its own', () => {
    const t = run(r, tile(r, 'table', { axis: ['session'], values: [{ agg: 'perMin' }] })).data;
    if (t.kind !== 'table') throw new Error(t.kind);
    for (const x of t.rows) expect(x.values[0]).toBeCloseTo(inMatch(x.cell) / minutes[x.cell], 3);
    expect(t.totals[0]).toBeCloseTo(L.count / minutes.reduce((a, b) => a + b, 0), 3);
    const l = run(r, tile(r, 'line', { values: [{ agg: 'perMin' }], opts: { bins: 10, clock: 'real' } })).data;
    if (l.kind !== 'chart') throw new Error(l.kind);
    const span = (L.timeRange[1] - L.timeRange[0]) / 60 / 10;
    const n = L.time!.filter((t) => t >= L.timeRange[0] + span * 60 * 4 && t < L.timeRange[0] + span * 60 * 5).length;
    expect(l.chart.values[0][4]).toBeCloseTo(n / span, 0);
  });
});

describe('the last seconds of a match', () => {
  it('are those of each match, not of the longest one', () => {
    const ds = data();
    const [t0, t1] = [ds.sessionStart![0], ds.sessionEnd![2]];
    const at = [0, 0.1, 0.4, 1].map((k) => t0 + (t1 - t0) * k);
    ds.sessionStart = Float32Array.from(at.slice(0, 3));
    ds.sessionEnd = Float32Array.from(at.slice(1));
    ds.sessionId = Uint32Array.from(ds.time!, (t) => (t < at[1] ? 0 : t < at[2] ? 1 : 2));
    const r = rig({}, ds);
    const secs = ((at[1] - at[0]) / 2) | 0;
    const last = { id: 'f', field: 'mtime', op: 'relative' as const, n: secs, unit: 'sec' as const };
    const by = run(r, tile(r, 'table', { axis: ['session'], values: [{ agg: 'count' }, { agg: 'perMin' }], filters: [last] })).data;
    if (by.kind !== 'table') throw new Error(by.kind);
    const want = [0, 1, 2].map((m) => brute(ds, (i) => ds.sessionId![i] === m && ds.time![i] >= ds.sessionEnd![m] - secs).n);
    expect([...by.rows].sort((a, b) => a.cell - b.cell).map((x) => x.values[0])).toEqual(want);
    // And a minute of it is a minute of those.
    for (const x of by.rows) expect(x.values[1]).toBeCloseTo(want[x.cell] / (secs / 60), 1);
  });
});

describe('calculated columns', () => {
  it('may be worked out from the time into the match and from each other, whatever their order', () => {
    const b = makeDashboard('Test').dashboard;
    const columns = [
      { id: 'half', name: 'Half', expr: 'Minutes / 2' },
      { id: 'min', name: 'Minutes', expr: 'matchTime / 60' },
      { id: 'loop', name: 'Loop', expr: 'Loop + 1' },
    ];
    const cat = catalogOf(DS, { ...b, columns });
    const calc = new Map(columns.map((c) => [`k:${c.id}`, bindRow(c.expr, cat.schema)]));
    const want = Array.from(DS.time!, (t, i) => (t - DS.sessionStart![DS.sessionId![i]]) / 60);
    // Asked for alone: nothing else on the page brings the columns it needs.
    const s = storeOf(DS, ['k:half'], calc);
    for (const i of [0, 7, DS.count - 1]) expect(s.cols['k:half'][i]).toBeCloseTo(want[i] / 2, 3);
    // One of itself has no number, and hangs nothing.
    expect(storeOf(DS, ['k:loop'], calc).cols['k:loop'][5]).toBeNaN();
  });
});

describe('dashboard filters', () => {
  const r = rig();
  const count = (filters: FilterDef[]) => kpi(run(r, tile(r, 'kpi', { filters, opts: { compare: 'none', spark: false } })).data).value;
  const f = (x: Partial<FilterDef>): FilterDef => ({ id: 'f', field: 'team', op: 'in', ...x });
  it('in, out, range, search, relative and expression filters keep the rows they say', () => {
    const teamOf = DS.teamId!;
    const label0 = DS.teamLabels[0];
    expect(count([f({ values: [label0] })])).toBe(brute(DS, (i) => teamOf[i] === 0).n);
    expect(count([f({ op: 'out', values: [label0] })])).toBe(brute(DS, (i) => teamOf[i] !== 0).n);
    expect(count([f({ field: 'c:speed', op: 'range', lo: 2, hi: 4 })])).toBe(brute(DS, (i) => (i % 100) / 10 >= 2 && (i % 100) / 10 <= 4).n);
    expect(count([f({ field: 'c:weapon', op: 'search', text: 'SN' })])).toBe(brute(DS, (i) => i % 5 === 3).n);
    expect(count([f({ field: 'session', op: 'relative', n: 1, unit: 'matches' })])).toBe(brute(DS, (i) => DS.sessionId![i] === 2).n);
    expect(count([f({ op: 'expr', expr: 'weapon == "rifle" and speed > 5' })])).toBe(brute(DS, (i) => i % 5 === 0 && (i % 100) / 10 > 5).n);
    expect(count([f({ values: [] })])).toBe(DS.count);
  });
  it('stack dashboard, page and tile filters', () => {
    const rd: Rig = { ...r, dash: { ...r.dash, filters: [f({ field: 'c:weapon', values: ['rifle', 'smg'] })] } };
    const page = { id: r.pageId, dashId: rd.dash.id, name: 'P', order: 0, filters: [f({ field: 'c:speed', op: 'range', lo: 0, hi: 5 })] };
    const t = tile(rd, 'kpi', { filters: [f({ values: [DS.teamLabels[1]] })] });
    const cs = tileClauses(rd.cat, rd.dash, page, t, inter(rd), NO_LINK);
    expect(cs.main.length).toBe(3);
    expect(cs.baseline.length).toBe(1);
  });
  it('a KPI compares with the filter-off baseline', () => {
    const rd: Rig = { ...r, dash: { ...r.dash, filters: [f({ values: [DS.teamLabels[0]], slicer: 's1' })] } };
    const d = kpi(run(rd, tile(rd, 'kpi', { opts: { compare: 'baseline', spark: true } })).data);
    expect(d.value).toBe(brute(DS, (i) => DS.teamId![i] === 0).n);
    expect(d.compare?.value).toBe(DS.count);
    expect(d.spark?.length).toBe(24);
  });
});

describe('incremental folding', () => {
  it('a filter change folded as a difference gives the numbers a fresh count gives', () => {
    const r = rig();
    const t = tile(r, 'table', { axis: ['team'], values: [{ agg: 'count' }, { agg: 'mean', field: 'c:speed' }, { agg: 'distinct', field: 'person' }, { agg: 'median', field: 'c:speed' }] });
    const keys = new Set(['@team', '@person', 'a:speed', 'a:weapon', '@time']);
    const eng = new Engine(storeOf(DS, keys));
    const page = { id: r.pageId, dashId: r.dash.id, name: 'P', order: 0 };
    const step = (filters: FilterDef[]) => {
      const tt = { ...t, filters };
      const plan = planTile(r.cat, r.dash, page, tt, inter(r), NO_LINK)!;
      const parts = runAll(eng.run(plan.queries));
      const inc = finishTile(r.cat, tt, plan, new Map([[plan.queries[0].id, mergePartials(plan.queries[0], [parts[0]])]]));
      const fresh = run(r, tt).data;
      return { inc, fresh };
    };
    step([]);
    const a = step([{ id: 'w', field: 'c:weapon', op: 'out', values: ['rifle'] }]);
    expect(eng.stats.delta).toBeGreaterThan(0);
    expect(JSON.stringify(a.inc)).toBe(JSON.stringify(a.fresh));
    // Taken off again: recalled, no fold.
    const before = eng.stats.recalled;
    const b = step([]);
    expect(eng.stats.recalled).toBe(before + 1);
    expect(JSON.stringify(b.inc)).toBe(JSON.stringify(b.fresh));
  });
  it('tiles with the same filters share one mask', () => {
    const eng = new Engine(storeOf(DS, ['@team', 'a:weapon']));
    const spec = (id: string): QuerySpec => ({ id, dims: [{ k: 'cat', key: '@team', size: 4 }], accs: [{ k: 'count' }], clauses: [{ k: 'in', key: 'a:weapon', values: [1] }] });
    runAll(eng.run([spec('a'), spec('b'), spec('c')]));
    expect(eng.masks.size).toBe(1);
    expect(eng.stats.scans).toBe(1);
    expect(popcount(eng.masks.values().next().value!)).toBe(brute(DS, (i) => i % 5 === 1).n);
  });
});

describe('cross-filtering and highlighting', () => {
  const r = rig();
  const page = () => ({ id: r.pageId, dashId: r.dash.id, name: 'P', order: 0 });
  const sel = (cells: number[]): Selection => ({ tileId: 'src', pageId: r.pageId, dims: [{ k: 'cat', key: '@team', size: 4 }], fields: ['team'], cells, labels: cells.map((c) => [DS.teamLabels[c]]) });
  it('Ctrl adds and takes away marks; a plain click on the only one clears', () => {
    let s = toggleSelection(null, sel([0]), false);
    s = toggleSelection(s, sel([2]), true);
    expect(s?.cells).toEqual([0, 2]);
    s = toggleSelection(s, sel([0]), true);
    expect(s?.cells).toEqual([2]);
    expect(toggleSelection(s, sel([2]), false)).toBeNull();
  });
  it('filters the tiles set to filter, highlights the others, leaves the source alone', () => {
    const it2 = inter(r, { selection: sel([1]) });
    const k = tile(r, 'kpi', { opts: { compare: 'none', spark: false } });
    expect(kpi(run(r, k, it2).data).value).toBe(brute(DS, (i) => DS.teamId![i] === 1).n);
    const bar = tile(r, 'bar', { axis: ['c:weapon'] });
    const d = run(r, bar, it2).data;
    if (d.kind !== 'chart') throw new Error(d.kind);
    expect(d.chart.series.map((s) => s.key)).toEqual(['hl', 'other']);
    const total = d.chart.values[0].reduce((a, b) => a + b, 0) + d.chart.values[1].reduce((a, b) => a + b, 0);
    expect(total).toBe(DS.count);
    expect(d.chart.values[0].reduce((a, b) => a + b, 0)).toBe(brute(DS, (i) => DS.teamId![i] === 1).n);
    const self = { ...k, id: 'src' };
    expect(tileClauses(r.cat, r.dash, page(), self, it2, NO_LINK).main.length).toBe(0);
  });
});

describe('drilling', () => {
  const r = rig({ hierarchies: [{ id: 'h1', name: 'Team › Player', levels: ['team', 'person'] }] });
  it('drills down into a mark, up again, and expands a level', () => {
    const d1 = drillDown(r.cat, 'h:h1', undefined, DS.teamLabels[2])!;
    expect(d1).toEqual({ level: 1, path: [DS.teamLabels[2]], expand: false });
    const fs = drillFilters(r.cat, 'h:h1', d1);
    expect(fs[0].field).toBe('team');
    expect(drillDown(r.cat, 'h:h1', d1, 'x')).toBeNull();
    expect(drillUp(d1)).toEqual({ level: 0, path: [], expand: false });
    const ex = expandDown(r.cat, 'h:h1', undefined)!;
    expect(ex.expand).toBe(true);
    const t = tile(r, 'bar', { axis: ['h:h1'] });
    const d = run(r, t, inter(r, { drill: { [t.id]: d1 } })).data;
    if (d.kind !== 'chart') throw new Error(d.kind);
    expect(d.chart.groups.length).toBe(3);
    const e = run(r, t, inter(r, { drill: { [t.id]: ex } })).data;
    if (e.kind !== 'chart') throw new Error(e.kind);
    expect(e.chart.groups[0].label).toContain(' › ');
  });
  it('drills through to a detail page with the mark as its filter', () => {
    const pages = [
      { id: 'a', dashId: r.dash.id, name: 'A', order: 0 },
      { id: 'b', dashId: r.dash.id, name: 'Detail', order: 1, drillThrough: ['team'] },
    ];
    const s: Selection = { tileId: 't', pageId: 'a', dims: [{ k: 'cat', key: '@team', size: 4 }], fields: ['team'], cells: [3], labels: [[DS.teamLabels[3]]] };
    const targets = drillTargets(pages, s.fields, 'a');
    expect(targets.map((p) => p.id)).toEqual(['b']);
    expect(throughFilters(targets[0], s, r.cat)).toEqual([{ id: 'thr0', field: 'team', op: 'in', values: [DS.teamLabels[3]] }]);
  });
});

describe('rate intervals on tiles', () => {
  const r = rig();
  const weapon = DS.attrs.find((a) => a.name === 'weapon')!.data as Uint32Array;
  const rate = { agg: 'rate' as const, where: 'weapon == "rifle"', ci: { method: 'wilson' as const, minN: 6000 } };
  const byTeam = () => {
    const k = [0, 0, 0, 0];
    const n = [0, 0, 0, 0];
    for (let i = 0; i < DS.count; i++) {
      n[DS.teamId![i]]++;
      if (weapon[i] === 0) k[DS.teamId![i]]++;
    }
    return { k, n };
  };
  it('bars: each mark with its Wilson interval, its rows, greyed below the minimum n', () => {
    const d = run(r, tile(r, 'bar', { axis: ['team'], values: [rate], opts: { sort: 'label' } })).data;
    if (d.kind !== 'chart') throw new Error(d.kind);
    const c = d.chart;
    expect(c.ci?.method).toBe('wilson');
    expect(c.ci?.level).toBe(0.95);
    const { k, n } = byTeam();
    c.groups.forEach((g, gi) => {
      const team = DS.teamLabels.indexOf(g.label);
      const iv = wilson(k[team], n[team])!;
      expect(c.values[0][gi]).toBeCloseTo(k[team] / n[team], 9);
      expect(c.ci!.lo[0][gi]).toBeCloseTo(iv[0], 9);
      expect(c.ci!.hi[0][gi]).toBeCloseTo(iv[1], 9);
      expect(c.counts![0][gi]).toBe(n[team]);
      expect(c.low![0][gi]).toBe(n[team] < 6000);
    });
    expect(c.minN).toBe(6000);
  });
  it('KPI cards, tables and their CSV carry the interval', () => {
    const k = kpi(run(r, tile(r, 'kpi', { values: [{ ...rate, ci: { method: 'bootstrap', level: 0.9 } }], opts: { compare: 'none', spark: false } })).data);
    const rifles = weapon.reduce((s, w) => s + (w === 0 ? 1 : 0), 0);
    expect(k.ci?.method).toBe('bootstrap');
    expect(k.ci?.n).toBe(DS.count);
    expect(k.ci!.lo).toBeLessThan(rifles / DS.count);
    expect(k.ci!.hi).toBeGreaterThan(rifles / DS.count);
    expect(k.ci?.low).toBe(false);
    const tb = run(r, tile(r, 'table', { axis: ['team'], values: [{ agg: 'count' }, rate] })).data;
    if (tb.kind !== 'table') throw new Error(tb.kind);
    expect(tb.ci?.[0]).toBeNull();
    expect(tb.ci?.[1]?.method).toBe('wilson');
    expect(tb.rows[0].ci?.[1]?.n).toBe(tb.rows[0].values[0]);
    const csv = csvRows(tb);
    expect(csv[0].slice(-4)).toEqual([csv[0].at(-4), `${csv[0].at(-4)} low`, `${csv[0].at(-4)} high`, `${csv[0].at(-4)} n`]);
  });
  it('a sampled pool: the interval of the rows read, not the rows they stand for', () => {
    const t = tile(r, 'kpi', { values: [rate], opts: { compare: 'none', spark: false } });
    const page = { id: r.pageId, dashId: r.dash.id, name: 'P', order: 0, filters: [] as FilterDef[] };
    const plan = planTile(r.cat, r.dash, page, t, inter(r), NO_LINK)!;
    const { results } = run(r, t);
    const one = kpi(finishTile(r.cat, t, plan, results, 1));
    const four = kpi(finishTile(r.cat, t, plan, results, 4));
    expect(four.ci!.n).toBe(one.ci!.n / 4);
    expect(four.ci!.hi - four.ci!.lo).toBeGreaterThan(one.ci!.hi - one.ci!.lo);
  });
  it('the starters\' rates count over the rows whose file says it: an unknown result is not a no', () => {
    const none = generateSynthetic({ ...DEFAULT_SYNTH, rows: 1000, teams: 2, playersPerTeam: 2, seed: 5 });
    // Of ten hits: four with no result, two that went through, four that did not.
    const through = Float32Array.from({ length: none.count }, (_, i) => (i % 10 < 4 ? NaN : i % 10 < 6 ? 1 : 0));
    none.attrs.push({ name: 'penetrated', kind: 'number', data: through, min: 0, max: 1 });
    const pen = threats().dashboard.measures!.find((m) => m.id === 'vh-pen')!;
    const q = rig({ measures: [pen] }, none);
    const card = () => kpi(run(q, tile(q, 'kpi', { values: [{ m: 'vh-pen' }], opts: { compare: 'none', spark: false } })).data);
    const known = through.filter((v) => !Number.isNaN(v)).length;
    expect(card().value).toBeCloseTo(through.filter((v) => v === 1).length / known, 9);
    expect(card().ci!.n).toBe(known);
    // Recordings that hold no result at all have no rate.
    through.fill(NaN);
    const empty = rig({ measures: [pen] }, { ...none, id: 'none' });
    expect(kpi(run(empty, tile(empty, 'kpi', { values: [{ m: 'vh-pen' }], opts: { compare: 'none', spark: false } })).data).value).toBeNaN();
    // A dashboard made from the starter before: its rate takes the condition on, another one's does not.
    expect(parseMeasure({ ...pen, of: undefined })!.of).toBe('penetrated >= 0');
    expect(parseMeasure({ ...pen, of: undefined, where: 'penetrated == 0' })!.of).toBeUndefined();
    expect(parseMeasure({ ...pen, id: 'm1' })!.of).toBe('penetrated >= 0');
  });
  it('the interval is kept in the file, clamped', () => {
    const b = makeDashboard('CI');
    b.dashboard.measures = [{ id: 'm1', name: 'Rifle rate', agg: 'rate', where: 'weapon == "rifle"', ci: { method: 'bootstrap', level: 2, minN: 30 } }];
    b.tiles.push(makeTile(b.pages[0].id, 'bar', { x: 0, y: 0 }, { axis: ['team'], values: [{ agg: 'rate', where: 'x > 0', ci: { method: 'wilson' } }] }));
    const back = parseBundle(JSON.parse(JSON.stringify(b)))!;
    expect(back.dashboard.measures?.[0].ci).toEqual({ method: 'bootstrap', level: 0.999, minN: 30 });
    expect(back.tiles[0].values?.[0]).toMatchObject({ ci: { method: 'wilson' } });
    const bad = JSON.parse(JSON.stringify(b));
    bad.dashboard.measures[0].ci = { method: 'magic' };
    expect(parseBundle(bad)!.dashboard.measures?.[0].ci).toBeUndefined();
  });
});

describe('a registered source linked to its own view', () => {
  it('its view mask narrows every tile, by the mask column the workers keep', () => {
    const r = rig({ source: 'hits' });
    const dash = { ...r.dash, link: { followView: true, driveView: false, volume: false } };
    const page = { id: r.pageId, dashId: dash.id, name: 'P', order: 0, filters: [] as FilterDef[] };
    const t = tile(r, 'kpi', { values: [{ agg: 'count' }], opts: { compare: 'baseline', spark: false } });
    const plan = planTile(r.cat, dash, page, t, inter(r), { ...NO_LINK, mask: '@mask:v1' })!;
    expect(plan.queries.every((q) => q.clauses.some((c) => c.k === 'in' && c.key === '@mask:v1'))).toBe(true);
    const keys = queryColumns(plan.queries);
    expect(keys.has('@mask:v1')).toBe(true);
    const store = storeOf(DS, keys);
    const mask = new Uint16Array(DS.count);
    let kept = 0;
    for (let i = 0; i < DS.count; i++) if (i % 3 === 0) (mask[i] = 1), kept++;
    store.cols['@mask:v1'] = mask;
    const e = new Engine(store);
    const parts = runAll(e.run(plan.queries));
    const results = new Map<string, Merged>();
    plan.queries.forEach((q, i) => results.set(q.id, mergePartials(q, [parts[i]])));
    const d = kpi(finishTile(r.cat, t, plan, results));
    expect(d.value).toBe(kept);
    // The baseline (every slicer off) still keeps to the view: the link is not the user's to switch off on the page.
    expect(d.compare?.value).toBe(kept);
  });
});

describe('dashboard files', () => {
  it('read back what they wrote, and refuse what is not one', () => {
    const b = makeDashboard('File');
    b.tiles.push(makeTile(b.pages[0].id, 'bar', { x: 2, y: 3 }, { axis: ['team'], values: [{ agg: 'count' }] }));
    const back = parseBundle(JSON.parse(JSON.stringify(b)));
    expect(back?.tiles[0].axis).toEqual(['team']);
    expect(parseBundle({ schema: 'x' })).toBeNull();
    const tampered = JSON.parse(JSON.stringify(b));
    tampered.tiles[0].src = 'javascript:alert(1)';
    tampered.tiles[0].kind = 'script';
    expect(parseBundle(tampered)?.tiles.length).toBe(0);
    const copy = reid(b);
    expect(copy.dashboard.id).not.toBe(b.dashboard.id);
    expect(copy.tiles[0].pageId).toBe(copy.pages[0].id);
  });
});
