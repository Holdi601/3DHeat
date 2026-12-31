/**
 * The page's side of the vehicle-hit analysis (docs/vehicle-hits.md): the
 * worker (`hitWorker.ts`) and what the Vehicles tab asks of it. Loading
 * hands it the picked files (and, in the native app, their tokens, so the
 * core reads them); the vehicles it finds get their catalogue entries here
 * (class, nation, battle rating, the real vehicle and its family). Choosing a
 * vehicle sends its model's plates once; every change of a filter asks for
 * one view - the latest only, never on the frame path - whose plate colours
 * and marks the stage draws.
 */

import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { catalogItem } from '../../figures/unitcatalog';
import { cleanName, family, nameKey } from '../../figures/vehiclenames';
import { call, coreEndpoint, inNativeApp } from '../../data/native/core';
import { nativeTokens } from '../../data/native/files';
import { detectBudgets } from '../../data/memory';
import { probeHostMemory } from '../../data/hostMemory';
import { namesOf, packUnitOf, platesOf } from '../plates';
import { figureOfVehicle, OUTCOME_COLOURS, templateOfFigure, type Mark } from '../scene';
import { loadWholeFigure, wholePackFigure, packFigurePending } from '../../figures/figurepack';
import type { Rgb, Vec3 } from '../../race/geometry';
import type { VehicleHit } from '../hits';
import type { Grouping, HitFilter, PlateMetric } from './analyze';
import type { Compare, Facets, HitDetail, HitWorkerReply, HitWorkerRequest, LoadStats, ViewRequest, ViewResult } from './hitWorker';
import { groupIl2Reports, IL2_REPORT } from './il2Report';
import { EFFECT_BIT, R_CRIT, R_KILL, R_NONPEN, R_PEN, type Effect, type VehicleMeta } from './types';
import type { PlateGeometry } from './store';
import type { HeatLegend, HeatValue } from './heat';
import { newMesh, type FigureMesh } from '../../figures/instances';
import { makeResident } from '../../figures/residency';
import { buildColorLut } from '../../render/colors';
import { useStore } from '../../state/store';
import { sizeOf } from '../scene';
import { hosting, registerHitsSide, useSharedHits, type ChoiceKey, type SharedHits } from './sessionHits';
import { useSessionStore } from '../../session/store';
import { filesTag, mayGoOut, nothingOut } from '../../session/goesOut';
import { shareTurn } from '../../session/shareTurn';
import { sayShown, useGoesOut } from '../../session/goesOutState';

export type ChartAsk = ViewRequest['charts'][number];

export const DEFAULT_CHARTS: ChartAsk[] = [
  { field: 'angle', kind: 'rate', split: 'kind' },
  { field: 'speed', kind: 'rate', split: 'kind' },
  { field: 'distance', kind: 'rate', split: 'none' },
  { field: 'calibre', kind: 'histogram', split: 'none' },
];

export interface HitMassState {
  /** The Vehicles tab shows the mass load (not the loaded dataset's hits). */
  active: boolean;
  stats: LoadStats | null;
  facets: Facets | null;
  error: string | null;
  vehicle: string | null;
  grouping: Grouping;
  filter: HitFilter;
  metric: PlateMetric;
  /** The user has not picked a metric: the worker colours by the penetration rate where the vehicle has armour results, else by hits. */
  metricAuto: boolean;
  centre: 'overall' | 'half';
  minHits: number;
  compare: Compare | null;
  markBy: 'result' | Effect;
  marks: number;
  /** A plate picked (its own charts and card), -1 none. */
  plate: number;
  charts: ChartAsk[];
  /** The figure the vehicle is drawn as, and its plates' key in the worker. */
  figure: string | null;
  platesKey: string | null;
  /** The plates are being read or sent. */
  platesPending: boolean;
  result: ViewResult | null;
  /** The marks as the stage draws them, made once a result. */
  drawn: Mark[] | null;
  /** Plate colours as rgb, made once a result. */
  colours: Float32Array | null;
  detail: HitDetail | null;
  busy: boolean;
  /** The load keeps only the hits on these vehicles (memory was full and they were picked); null: every vehicle. */
  only: string[] | null;
  /** What the surface shows: the heat painted on it (`heat.ts`), or the plates in their metric's colours. */
  layer: 'heat' | 'plates';
  /** What the heat counts, its radius (m; 0: from the vehicle's size), the marks drawn over it or not. */
  heatValue: HeatValue;
  heatRadius: number;
  showMarks: boolean;
  /** A second filter set to compare with (null: none), and which the heat shows: A, B, or A minus B. */
  filterB: HitFilter | null;
  heatShow: 'a' | 'b' | 'diff';
  /** The filter set the panel's filters change. */
  editing: 'a' | 'b';
  /** The heat as drawn (on the GPU) and its legend, together: both change in the same frame. */
  heatMesh: FigureMesh | null;
  heatLegend: HeatLegend | null;
  set: (p: Partial<HitMassState>) => void;
}

export const useHitMass = create<HitMassState>((set) => ({
  active: false,
  stats: null,
  facets: null,
  error: null,
  vehicle: null,
  grouping: 'model',
  filter: {},
  metric: 'rate',
  metricAuto: true,
  centre: 'overall',
  minHits: 5,
  compare: null,
  markBy: 'result',
  marks: 1500,
  plate: -1,
  charts: DEFAULT_CHARTS,
  figure: null,
  platesKey: null,
  platesPending: false,
  result: null,
  drawn: null,
  colours: null,
  detail: null,
  busy: false,
  only: null,
  layer: 'heat',
  heatValue: 'hits',
  heatRadius: 0,
  showMarks: true,
  filterB: null,
  heatShow: 'a',
  editing: 'a',
  heatMesh: null,
  heatLegend: null,
  set: (p) => set(p),
}));

/** The state the panels are drawn from: without what only the view shows, so a new heat or new marks draw no panel. */
export function usePanelHits(): Omit<HitMassState, 'heatMesh' | 'drawn' | 'colours'> {
  return useHitMass(
    useShallow((s) => {
      const { heatMesh: _mesh, drawn: _drawn, colours: _colours, ...rest } = s;
      return rest;
    }),
  );
}

if (import.meta.env.DEV) (globalThis as { __hitMass?: typeof useHitMass }).__hitMass = useHitMass;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
/** The files of the load, by their index: what a click on a hit opens. */
let loaded: File[] = [];
let loadGen = 0;

function ensure(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./hitWorker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<HitWorkerReply>) => {
    const m = e.data;
    if (m.type === 'progress') {
      useHitMass.getState().set({ stats: m.stats });
      if (m.vehicles.length) sendMeta(m.vehicles);
      if (!m.stats.running) void refreshFacets();
    } else if (m.type === 'error') useHitMass.getState().set({ error: m.message });
    else {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.type === 'answer') p.resolve(m.value);
      else p.reject(new Error(m.message));
    }
  };
  return worker;
}

export type Ask = HitWorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
export function ask<T>(req: Ask): Promise<T> {
  const w = ensure();
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    w.postMessage({ ...req, id } as HitWorkerRequest);
  });
}

/** A vehicle's catalogue entry as the analysis uses it. */
export function metaOf(id: string): VehicleMeta | null {
  const it = catalogItem(id, 'warthunder') ?? catalogItem(id);
  if (!it) return null;
  const br = ((it as unknown as { br?: Partial<Record<'ab' | 'rb' | 'sb', number>> }).br ?? {}) as VehicleMeta['br'];
  const key = nameKey(cleanName(it.key || it.name)) || id.toLowerCase();
  return { name: it.name, cls: it.class ?? it.kind ?? '', nation: it.nation ?? '', br, key, family: family(key) || key };
}

function sendMeta(ids: string[]): void {
  const meta: Record<string, VehicleMeta | null> = {};
  for (const id of ids) if (id) meta[id] = metaOf(id);
  ensure().postMessage({ type: 'meta', meta } satisfies HitWorkerRequest);
}

/** The vehicles' names the panel shows. */
export function vehicleName(id: string): string {
  return catalogItem(id, 'warthunder')?.name ?? catalogItem(id)?.name ?? id;
}

/**
 * Loads the hits of `files` (containers or War Thunder tables), the turret's pose read from the victims' samples,
 * the cache used. In a browser within half the RAM budget the viewer detects, at most 3.5 GB (the worker's heap
 * holds the hits); in the native app the core holds them, within the machine's memory (`ramCore`: what is free
 * less a reserve), the page keeping only the vehicle shown.
 */
export async function loadHits(files: File[], opts: { add?: boolean; pose?: boolean; cache?: boolean; only?: string[] | null; budget?: number } = {}): Promise<void> {
  const st = useHitMass.getState();
  if (!files.length) {
    st.set({ active: true, error: 'No matches among the files picked: War Thunder or DCS World (.3dheat or tables), IL-2 mission reports (missionReport(...)[n].txt).' });
    return;
  }
  st.set({ active: true, error: null, busy: true, only: opts.add ? st.only : (opts.only ?? null), ...(opts.add ? {} : { result: null, drawn: null, colours: null, detail: null, facets: null, platesKey: null }) });
  loadGen++;
  loaded = opts.add ? [...loaded, ...files] : files;
  const budgets = detectBudgets(null, await probeHostMemory().catch(() => null));
  // A ceiling given by the caller (a probe that fills memory on purpose) stands in.
  const budget = opts.budget ?? Math.min(budgets.ram * 0.5, TAB_HIT_BYTES);
  const coreBudget = opts.budget ?? budgets.ramCore ?? null;
  let names = namesOf('warthunder');
  for (let k = 0; names === undefined && k < 100; k++) {
    await new Promise((r) => setTimeout(r, 50));
    names = namesOf('warthunder');
  }
  const native = inNativeApp();
  const core = native ? await coreEndpoint().catch(() => null) : null;
  const tokens = core ? await nativeTokens(files).catch(() => null) : null;
  const jobs = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 2));
  const gen = loadGen;
  const w = ensure();
  const part = (i: number) => ({ files: files.slice(i, i + FILES_PER_MESSAGE), tokens: tokens ? tokens.slice(i, i + FILES_PER_MESSAGE) : null });
  w.postMessage({ type: 'load', ...part(0), total: files.length, core, partNames: names ?? null, pose: opts.pose ?? true, cache: opts.cache ?? true, budget, coreBudget: core ? coreBudget : null, jobs, add: !!opts.add, only: opts.add ? st.only : (opts.only ?? null) } satisfies HitWorkerRequest);
  // The rest in parts, a task each: the readers start on the first part meanwhile.
  for (let i = FILES_PER_MESSAGE; i < files.length; i += FILES_PER_MESSAGE) {
    await nextTask();
    if (gen !== loadGen || worker !== w) return;
    w.postMessage({ type: 'files', ...part(i) } satisfies HitWorkerRequest);
  }
  st.set({ busy: false });
}

/** The most a browser tab's hit load may take: the worker's heap shares Chromium's 4 GB cage with the page's other workers. */
export const TAB_HIT_BYTES = 3.5 * 1024 ** 3;

/**
 * Files handed to the worker in one message: copying files to a worker costs the page's main thread (17,600 in one
 * message: a 2.8 s frame at the load's start; in parts, none; tools/smoke-vehicle-hits.mjs).
 */
export const FILES_PER_MESSAGE = 500;

function nextTask(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

export function cancelHits(): void {
  ensure().postMessage({ type: 'cancel' } satisfies HitWorkerRequest);
}

/** The files of the last load (what a switch to another view hands on). */
export function loadedHitFiles(): File[] {
  return loaded;
}

/**
 * Gives the hits' memory back (the worker and its readers end): another view is loaded from the same
 * files instead (`data/purpose.ts`). The panel goes back to its start.
 */
export function releaseHits(): void {
  // The core's store goes too (the native app): its memory is the next view's.
  const held = useHitMass.getState().stats?.core ?? 0;
  if (held && inNativeApp()) void coreEndpoint().then((at) => call(at, { case: 'hitStoreRelease', value: { handle: BigInt(held) } }, 'hitStoreInfo')).catch(() => null);
  worker?.terminate();
  worker = null;
  for (const p of pending.values()) p.reject(new Error('released'));
  pending.clear();
  loadGen++;
  loaded = [];
  useHitMass.getState().set({ active: false, stats: null, facets: null, result: null, drawn: null, colours: null, detail: null, platesKey: null, only: null, heatMesh: null, heatLegend: null, busy: false });
}

/** Of the files picked, those the hit analysis reads: containers and tables (not their side files), IL-2 reports grouped by mission. */
export function hitFilesOf(list: readonly File[]): File[] {
  return groupIl2Reports(list.filter((x) => (/\.(3dheat|parquet)$/i.test(x.name) && !/\.(flight|messages|events|chat|objectives|effects)\.parquet$/i.test(x.name)) || IL2_REPORT.test(x.name)));
}

async function refreshFacets(): Promise<void> {
  const f = await ask<Facets>({ type: 'facets' });
  const st = useHitMass.getState();
  st.set({ facets: f });
  // The most-hit ground vehicle with plates first, until one is picked.
  if (!st.vehicle || !f.vehicles.some((v) => v.id === st.vehicle)) {
    const ground = f.vehicles.find((v) => /tank|armou?r|spaa|tank_destroyer|spg/i.test(metaOf(v.id)?.cls ?? ''));
    st.set({ vehicle: (ground ?? f.vehicles[0])?.id ?? null });
  }
  await selectVehicle();
}

/** Sends the shown vehicle's plates (its model's) once they are here; then the view. */
/**
 * A unit without armour plates as plates of its figure's own surface (the template's triangles, model frame): a long
 * unit (a ship) in three, bow, midship and stern by its length (as World of Warships names a hit's place), else one.
 * The surface heat and the counts per part then work as on armour; no thickness, so no armour along the way.
 */
export function figurePlates(figure: string | null): PlateGeometry[] | null {
  const t = figure ? templateOfFigure(figure) : null;
  if (!t) return null;
  let lo = Infinity, hi = -Infinity;
  for (const d of [t.fixed, t.team]) for (let i = 0; i < d.length; i += 7) {
    lo = Math.min(lo, d[i]);
    hi = Math.max(hi, d[i]);
  }
  if (!(hi > lo)) return null;
  const long = hi - lo > 40;
  const names = long ? ['bow', 'midship', 'stern'] : ['hull'];
  const out: number[][] = names.map(() => []);
  for (const d of [t.fixed, t.team]) for (let i = 0; i + 21 <= d.length; i += 21) {
    const cx = (d[i] + d[i + 7] + d[i + 14]) / 3;
    const k = !long ? 0 : cx > lo + ((hi - lo) * 2) / 3 ? 0 : cx > lo + (hi - lo) / 3 ? 1 : 2;
    for (const v of [0, 7, 14]) out[k].push(d[i + v], d[i + v + 1], d[i + v + 2]);
  }
  return names.map((name, k) => ({ name, part: 'hull', mm: null, tris: Float32Array.from(out[k]) })).filter((p) => p.tris.length > 0);
}

export async function selectVehicle(): Promise<void> {
  const st = useHitMass.getState();
  if (!st.vehicle) return;
  const id = st.vehicle;
  const meta = metaOf(id);
  let figure = figureOfVehicle({ id, name: meta?.name ?? id, kind: meta?.cls ?? '' });
  if (packFigurePending(figure) || wholePackFigure(figure) === undefined) await loadWholeFigure(figure).catch(() => null);
  const key = `${figure}|${id}|${st.grouping}|${loadGen}|${useHitMass.getState().stats?.hits ?? 0}`;
  st.set({ figure, platesPending: true });
  let list = platesOf(figure);
  for (let k = 0; list === undefined && k < 200; k++) {
    await new Promise((r) => setTimeout(r, 50));
    list = platesOf(figure);
  }
  if (useHitMass.getState().vehicle !== id) return;
  // No armour plates (a ship, a unit without a damage model): the figure's own surface takes their place.
  const own = !list || !list.length || !packUnitOf(figure);
  const geometry: PlateGeometry[] | null = own ? figurePlates(figure) : list!;
  if (!geometry || !geometry.length) {
    useHitMass.getState().set({ platesKey: null, platesPending: false });
    figure = figure ?? null;
    void refreshView();
    return;
  }
  const t = templateOfFigure(figure);
  const turret = (t?.joints?.find((j) => j.kind === 'yaw' && j.parent < 0)?.pivot ?? null) as Vec3 | null;
  const gun = (t?.joints?.find((j) => j.kind === 'pitch')?.pivot ?? null) as Vec3 | null;
  const unit = own ? null : packUnitOf(figure);
  await ask({ type: 'plates', key, vehicle: id, grouping: st.grouping, plates: geometry.map((p) => ({ name: p.name, part: p.part, mm: p.mm, tris: p.tris })), names: unit ? (namesOf(unit.game) ?? null) : null, turret, gun });
  if (useHitMass.getState().vehicle !== id) return;
  useHitMass.getState().set({ platesKey: key, platesPending: false });
  void refreshView();
}

const viewListeners = new Set<() => void>();
/** Calls back after each new view (the dashboards' source follows the choice); returns the removal. */
export function onView(cb: () => void): () => void {
  viewListeners.add(cb);
  return () => viewListeners.delete(cb);
}

let asking = false;
let again = false;
/** Asks the worker for the view of the current choice: one at a time, the latest choice when it answers. */
export async function refreshView(): Promise<void> {
  if (asking) {
    again = true;
    return;
  }
  const st = useHitMass.getState();
  if (!st.vehicle) return;
  asking = true;
  // While a slider is held only what the view shows is worked out, the heat on a coarser cut: it follows the hand.
  const draft = holding;
  try {
    const r = await ask<ViewResult>({
      type: 'view',
      vehicle: st.vehicle,
      grouping: st.grouping,
      platesKey: st.platesKey,
      filter: shownFilter(st),
      metric: st.metric,
      metricAuto: st.metricAuto,
      minHits: st.minHits,
      centre: st.centre,
      compare: st.compare,
      marks: st.marks,
      markBy: st.markBy,
      charts: draft ? [] : st.charts,
      top: draft ? [] : ['attacker', 'ammoName', 'kind'],
      draft,
      plate: st.plate,
      heat: heatAsk(st, draft),
    });
    const now = useHitMass.getState();
    const view = ++views;
    // The heat goes on the GPU a slice a frame; shown with its legend once all of it is there, the last one until then.
    if (r.heat) {
      const mesh = newMesh(r.heat.mesh, r.heat.count, undefined, draft);
      const legend = r.heat.legend;
      const mine = ++heatGen;
      // A newer one asked for does not hold this one back: the heat follows a slider step by step.
      const before = uploading;
      uploading = new Promise((done) => makeResident([mesh], () => {
        if (mine > heatShown) {
          heatShown = mine;
          // Under a hand the numbers and marks come with the heat they belong to, in one step: the panel is drawn once.
          useHitMass.getState().set({ heatMesh: mesh, heatLegend: legend, ...(draft && view === views ? { drawn: drawnMarks(r, now.markBy), result: draftResult(r), error: null } : {}) });
        }
        done();
      }));
      if (draft) {
        // One heat on its way to the GPU while the next is worked out, not more: they would queue up behind the hand.
        await Promise.race([before, new Promise((res) => setTimeout(res, 500))]);
        return;
      }
    } else if (now.layer !== 'heat' || !now.platesKey) {
      heatShown = ++heatGen;
      if (now.heatMesh) useHitMass.getState().set({ heatMesh: null, heatLegend: null });
    }
    // The view's new colours and marks this frame, the panel's numbers and charts the next: two short frames, not one long.
    useHitMass.getState().set({ drawn: drawnMarks(r, now.markBy), colours: plateRgb(r, now.compare ? 'diff' : r.metric), error: null, ...(now.metricAuto && !now.compare && r.metric !== now.metric ? { metric: r.metric } : {}) });
    await new Promise((res) => requestAnimationFrame(() => setTimeout(res, 0)));
    useHitMass.getState().set({ result: draft ? draftResult(r) : r });
    if (!draft) for (const cb of viewListeners) cb();
  } catch (e) {
    useHitMass.getState().set({ error: (e as Error).message });
  } finally {
    asking = false;
    if (again) {
      again = false;
      void refreshView();
    }
  }
}

/** A draft's answer with what a draft leaves out (charts, spans, plate numbers) kept from the last whole one. */
function draftResult(r: ViewResult): ViewResult {
  const last = useHitMass.getState().result;
  if (!last || last.key !== r.key) return r;
  return { ...r, charts: last.charts, top: last.top, spans: last.spans, calibres: last.calibres, ...(r.heat ? { stats: last.stats, colours: last.colours, compare: last.compare } : {}) };
}

/** Answers come so far: a draft's numbers that reach the page after a newer answer are not shown. */
let views = 0;
/** The heat mesh asked last: an older one that reaches the GPU later is not shown. */
let heatGen = 0;
/** The newest of them shown (or let go). */
let heatShown = 0;
/** The heat mesh last sent on its way to the GPU: done once it is there. */
let uploading: Promise<void> = Promise.resolve();
/** The triangles the heat's surface is cut to while a slider is held. */
const DRAFT_TRIANGLES = 10_000;
let holding = false;
/** A filter slider taken (true) or let go: held, the view follows with less worked out; let go, all of it is. */
export function holdFilter(on: boolean): void {
  if (holding === on) return;
  holding = on;
  if (!on) void refreshView();
}

/** The filter the view (plates, marks, charts) shows: set B while the heat shows B, else A. */
export function shownFilter(st: Pick<HitMassState, 'filter' | 'filterB' | 'heatShow'>): HitFilter {
  return st.heatShow === 'b' && st.filterB ? st.filterB : st.filter;
}

/** The heat's radius, m: the one set, else a hundredth of the vehicle's longest side (3 cm to 0.5 m). */
export function heatRadiusOf(st: Pick<HitMassState, 'heatRadius' | 'figure'>): number {
  if (st.heatRadius > 0) return st.heatRadius;
  const t = st.figure ? templateOfFigure(st.figure) : null;
  return t ? Math.max(0.03, Math.min(0.5, sizeOf(t) * 0.012)) : 0.12;
}

let lut: { scheme: unknown; data: Uint8Array } | null = null;
function heatAsk(st: HitMassState, draft = false): ViewRequest['heat'] {
  if (st.layer !== 'heat') return null;
  const scheme = useStore.getState().heat.scheme;
  if (!lut || lut.scheme !== scheme) lut = { scheme, data: buildColorLut(scheme) };
  return { value: st.heatValue, radius: heatRadiusOf(st), b: st.heatShow === 'diff' ? st.filterB : null, lut: lut.data, ...(draft ? { maxTriangles: DRAFT_TRIANGLES } : {}) };
}

/** Sets part of the choice and asks again; a new vehicle or grouping sends its plates first. */
export function patchHits(p: Partial<Pick<HitMassState, 'vehicle' | 'grouping' | 'filter' | 'filterB' | 'metric' | 'centre' | 'minHits' | 'compare' | 'markBy' | 'marks' | 'plate' | 'charts' | 'layer' | 'heatValue' | 'heatRadius' | 'heatShow' | 'showMarks' | 'editing' | 'metricAuto'>>): void {
  const st = useHitMass.getState();
  const plates = (p.vehicle !== undefined && p.vehicle !== st.vehicle) || (p.grouping !== undefined && p.grouping !== st.grouping);
  st.set({ ...p, ...(p.metric !== undefined ? { metricAuto: false } : {}), ...(plates ? { platesKey: null, plate: -1, detail: null } : {}) });
  if (plates) void selectVehicle();
  else void refreshView();
}

/** The filter with one field changed (null or an empty list clears it): the set the panel edits, A or B. */
export function patchFilter(p: Partial<HitFilter>): void {
  const st = useHitMass.getState();
  if (st.editing === 'b' && st.filterB) patchHits({ filterB: { ...st.filterB, ...p } });
  else patchHits({ filter: { ...st.filter, ...p } });
}

/** The filter the panel's controls show and change. */
export function editedFilter(st: Pick<HitMassState, 'filter' | 'filterB' | 'editing'>): HitFilter {
  return st.editing === 'b' && st.filterB ? st.filterB : st.filter;
}

/** Starts comparing two filter sets: B begins as a copy of A; the panel edits B, the heat shows A minus B. */
export function startCompareSets(): void {
  const st = useHitMass.getState();
  patchHits({ filterB: { ...st.filter }, editing: 'b', heatShow: 'diff', layer: 'heat' });
}

export function stopCompareSets(): void {
  patchHits({ filterB: null, editing: 'a', heatShow: 'a' });
}

// The colours: dataviz's diverging pair (blue, a neutral grey, red) and a single-hue ramp, in the dark steps the 3D view sits in.
const BLUE: Rgb = [0x39 / 255, 0x87 / 255, 0xe5 / 255];
const RED: Rgb = [0xe6 / 255, 0x67 / 255, 0x67 / 255];
const MID: Rgb = [0.56, 0.56, 0.55];
const SEQ_LO: Rgb = [0x25 / 255, 0x46 / 255, 0x6f / 255];
const SEQ_HI: Rgb = [0x9c / 255, 0xc8 / 255, 0xff / 255];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** A metric's colour at t ([-1, 1] diverging: blue below the midpoint, red above; [0, 1] sequential). */
export function metricColour(t: number, diverging: boolean): Rgb {
  if (diverging) return t < 0 ? mix(MID, BLUE, Math.min(1, -t)) : mix(MID, RED, Math.min(1, t));
  return mix(SEQ_LO, SEQ_HI, Math.max(0, Math.min(1, t)));
}

/** The legend's ramp as CSS stops. */
export function legendStops(diverging: boolean): string {
  const css = (c: Rgb) => `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;
  return diverging ? `${css(BLUE)}, ${css(MID)}, ${css(RED)}` : `${css(SEQ_LO)}, ${css(SEQ_HI)}`;
}

export const NO_DATA_CSS = 'rgb(77,79,84)';

function plateRgb(r: ViewResult, metric: PlateMetric): Float32Array | null {
  const c = r.colours;
  if (!c) return null;
  const out = new Float32Array(c.t.length * 3).fill(NaN);
  const div = c.diverging || metric === 'diff';
  for (let i = 0; i < c.t.length; i++) {
    if (!Number.isFinite(c.t[i])) continue;
    out.set(metricColour(c.t[i], div), i * 3);
  }
  return out;
}

/** A result's colour on the marks, as the hit card names it (the single-match view's outcome colours). */
export const RESULT_COLOURS: Rgb[] = [OUTCOME_COLOURS.hit, OUTCOME_COLOURS.nodamage, OUTCOME_COLOURS.damage, OUTCOME_COLOURS.critical, OUTCOME_COLOURS.kill];
const EFFECT_ON: Rgb = [0xfa / 255, 0xb2 / 255, 0x19 / 255];
const EFFECT_OFF: Rgb = [0.4, 0.42, 0.45];
const OUTCOME_OF = ['hit', 'nodamage', 'damage', 'critical', 'kill'] as const;

function drawnMarks(r: ViewResult, by: 'result' | Effect): Mark[] {
  const m = r.marks;
  let most = 0;
  for (let k = 0; k < m.n; k++) if (m.calibre[k] > most) most = m.calibre[k];
  const out: Mark[] = new Array(m.n);
  for (let k = 0; k < m.n; k++) {
    const res = m.result[k];
    const hit = { id: m.index[k], outcome: OUTCOME_OF[res] ?? 'hit', killingShot: (m.effects[k] & EFFECT_BIT.killingShot) !== 0, damage: null, exit: null, dir: null, local: null } as unknown as VehicleHit;
    const colour = by === 'result' ? RESULT_COLOURS[res] : m.effects[k] & EFFECT_BIT[by] ? EFFECT_ON : EFFECT_OFF;
    const scale = most > 0 && m.calibre[k] > 0 ? 0.55 + 0.9 * Math.sqrt(m.calibre[k] / most) : 0.7;
    // The round's own size (its calibre's radius), at least 6 mm so a rifle round still shows; 2 cm when not known.
    const r = m.calibre[k] > 0 ? Math.max(0.006, m.calibre[k] / 2000) : 0.02;
    out[k] = { hit, p: [m.point[k * 3], m.point[k * 3 + 1], m.point[k * 3 + 2]], n: [m.normal[k * 3], m.normal[k * 3 + 1], m.normal[k * 3 + 2]], colour, scale, r };
  }
  return out;
}

/** A hit's whole record, for its card. */
export async function showHit(index: number): Promise<void> {
  const d = await ask<HitDetail | null>({ type: 'hit', index, platesKey: useHitMass.getState().platesKey });
  useHitMass.getState().set({ detail: d });
}

/** The picked file a hit came from (to open its match at its moment). */
export function fileOfHit(d: HitDetail): File | null {
  return loaded[d.match.file] ?? null;
}

export const RESULT_CODES = { R_NONPEN, R_PEN, R_CRIT, R_KILL };

// ------------------------------------------------------------ in a session (`sessionHits.ts`)

/** Choices from the session put in: as the panel would, the vehicle's plates first when the vehicle changed. */
function applyChoice(p: Partial<Record<ChoiceKey, unknown>>): void {
  const st = useHitMass.getState();
  const next = { ...p } as Partial<HitMassState>;
  if (!st.active) next.active = true;
  const plates = (next.vehicle !== undefined && next.vehicle !== st.vehicle) || (next.grouping !== undefined && next.grouping !== st.grouping);
  // The filter set a member edits is its own business: B stays edited where it is being edited.
  st.set({ ...next, ...(next.filterB === null ? { editing: 'a' as const } : {}), ...(plates ? { platesKey: null, detail: null } : {}) });
  if (plates) void selectVehicle();
  else void refreshView();
}

/** A member: the session's hits fetched (checked by hash; the browser's cache first) and loaded in place of its own. */
async function loadSharedPack(p: SharedHits): Promise<void> {
  useSharedHits.setState({ loading: p, error: null });
  try {
    const { fetchVerified } = await import('../../session/assets');
    const buf = await (await fetchVerified(p.hash)).arrayBuffer();
    if (useSharedHits.getState().loading?.hash !== p.hash) return;
    loadGen++;
    loaded = [];
    useHitMass.getState().set({ active: true, busy: false, error: null, result: null, drawn: null, colours: null, detail: null, facets: null, platesKey: null, heatMesh: null, heatLegend: null, only: null });
    await ask({ type: 'pack', data: buf });
    useSharedHits.setState({ pack: p, loading: null });
  } catch (e) {
    useSharedHits.setState({ loading: null, error: (e as Error).message });
  }
}

registerHitsSide({
  state: () => useHitMass.getState() as unknown as Record<string, unknown> & { active: boolean },
  mayGo: () => {
    const st = useHitMass.getState();
    // Nothing chosen in it yet: only that it is not open (`hitsSlice`).
    if (!st.stats) return !st.active;
    return hosting() ? hitsMayGo(st.stats.matches) : !!useSharedHits.getState().pack;
  },
  apply: applyChoice,
  loadPack: loadSharedPack,
  close: () => {
    useSharedHits.setState({ pack: null, loading: null });
    releaseHits();
  },
});

/** The host: the vehicle shown's hits published for the members (a new pack when the vehicle or the load changes). */
let publishing: string | null = null;
let publishTimer: ReturnType<typeof setTimeout> | null = null;
function wantPublish(): void {
  if (publishTimer) clearTimeout(publishTimer);
  publishTimer = setTimeout(() => void publishShown(), 300);
}
async function publishShown(): Promise<void> {
  publishTimer = null;
  const st = useHitMass.getState();
  if (!hosting() || !st.active || !st.vehicle || !st.stats || st.stats.running) return;
  // Only once the host said the others may see the hits of these files (`session/goesOut.ts`).
  if (!hitsMayGo(st.stats.matches)) return;
  const key = `${st.vehicle}|${st.grouping}|${loadGen}|${st.stats.hits}`;
  const had = useSharedHits.getState().pack;
  if (publishing === key || (had && sharedKey === key)) return;
  publishing = key;
  const turn = shareTurn();
  try {
    const buf = await ask<ArrayBuffer>({ type: 'packOut', vehicle: st.vehicle, grouping: st.grouping });
    const hits = buf.byteLength ? (JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, new DataView(buf).getUint32(4, true)))) as { n: number }).n : 0;
    const { publishBlob } = await import('../../session/dataShare');
    const r = await publishBlob(new Blob([buf], { type: 'application/octet-stream' }), 'vehicle-hits', turn);
    if (publishing !== key) return;
    sharedKey = key;
    useSharedHits.setState({ pack: { hash: r.hash, size: r.size, vehicle: st.vehicle, grouping: st.grouping, hits }, error: null });
  } catch (e) {
    useSharedHits.setState({ error: (e as Error).message });
  } finally {
    if (publishing === key) publishing = null;
  }
}
/** The host: whether the loaded hits may go to the others; asked about once someone is here. */
const hitsMayGo = (matches: number): boolean => mayGoOut({ kind: 'hits', key: `hits|${filesTag(loaded)}`, n: matches }, loaded);
let sharedKey = '';
// The hits in the view are part of what the view as video shows.
sayShown(() => (useHitMass.getState().active && loaded.length ? `hits:${filesTag(loaded)}` : ''));
useGoesOut.subscribe((s, prev) => hosting() && s.answers !== prev.answers && wantPublish());
useHitMass.subscribe((s, prev) => {
  if (!hosting()) return;
  if (!s.active) nothingOut('hits');
  if (s.vehicle !== prev.vehicle || s.grouping !== prev.grouping || s.active !== prev.active || s.stats?.running !== prev.stats?.running || s.stats?.hits !== prev.stats?.hits) wantPublish();
});
useSessionStore.subscribe((s, prev) => {
  if (s.state === 'joined' && s.role === 'host' && (prev.state !== 'joined' || prev.role !== 'host')) {
    sharedKey = '';
    wantPublish();
  }
  // Someone came, or the host's data went out: asked about now, or covered by that.
  if (hosting() && (s.members !== prev.members || s.info?.dataset !== prev.info?.dataset)) wantPublish();
  if (s.state !== 'joined' && prev.state === 'joined') useSharedHits.setState({ pack: null, loading: null });
});
// The heatmap's colours changed (Settings): the surface heat is painted again with them.
useStore.subscribe((s, prev) => {
  const st = useHitMass.getState();
  if (s.heat.scheme !== prev.heat.scheme && st.active && st.layer === 'heat') void refreshView();
});
