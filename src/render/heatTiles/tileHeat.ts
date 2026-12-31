/**
 * Heat from tiles as the viewer offers it (Stage 6): the one switch between
 * the tile source (`source.ts`) and the rest of the app.
 *
 * Two ways in, both automatic where they can be:
 * - files: a pick of Parquet, CSV or ACMI files (or a `.3dheat` container's tables) in the native app whose rows do not fit the
 *   memory budget is drawn from the core's tile pyramid of every row instead
 *   (the Source panel also offers it for any such pick);
 * - session: a member follows the heat the host draws from tiles, read by its
 *   key through the session's gateway (the shared document `heattiles`).
 *
 * The state here is what the status line over the view says: tiles, the level
 * drawn, building and how far.
 */

import { create } from 'zustand';
import { SIDE_LABELS, type SideTable } from '../../data/teamSides';
import { probeHostMemory } from '../../data/hostMemory';
import type { ParseBudget } from '../../data/loader';
import { noteOrigin } from '../../state/dataOrigin';
import type { ColumnMapping, SplitRule } from '../../state/types';
import { orderedRange } from './channels';
import type { SourcePreview } from '../../data/sourcePreview';
import { activeClauses, type RowFilterClause } from '../../data/rowFilter';
import type { TilePlacement } from './lod';
import { RowWindow, WINDOW_MAX_ROWS, type RowWindowState } from './rowWindow';
import { HeatTileSource, type TileTransport } from './source';
import type { HeatTileQueryInit } from './transport';

export interface TileHeatState {
  on: boolean;
  /** Where the pyramid comes from: this computer's core from picked files, or the session host's. */
  from: 'files' | 'session' | null;
  /** The finest level drawn now, and the finest the pyramid has. */
  level: number;
  leaf: number;
  /** Rows counted into the pyramid (the filter's kept rows when complete). */
  rows: number;
  fraction: number;
  complete: boolean;
  bytes: number;
  error: string;
  /** The pyramid's key and square: what the session document carries. */
  key: string;
  /** Rows in place of the tiles where the view is zoomed in (`rowWindow.ts`): loading them, drawn, or going back. */
  window: RowWindowState;
  windowRows: number;
  /** The pyramid's groups when split (the last "other" when it has one), for the legend's sides. */
  channels: readonly string[];
  /** The time column's first and last value over the files (picks with a time column): the timeline's range. */
  timeRange: readonly [number, number] | null;
  /** The stretch of time drawn (null: every row); `timePending` while its pyramid is not drawn yet. */
  timeWindow: readonly [number, number] | null;
  timePending: boolean;
  /** The pick's columns a difference may split by (not the horizontal two), numbers with the sample's span. */
  columns: readonly TileColumn[];
  /** The pick's group column, if it has one. */
  groupColumn: string;
  /** The column the drawn pyramid's channels split ('' none). */
  splitColumn: string;
  /** Matches split by the data's own teams although sides are lined up: their sides could not be told (`pickSides`). */
  sidesUnknown: number;
}

/** A column of a pick drawn from tiles, as the split panel offers it. */
export interface TileColumn {
  name: string;
  numeric: boolean;
  /** The lowest and highest value in the file's sample (numbers only). */
  min: number;
  max: number;
}

/**
 * What a pyramid's channels are split by: the group column (lined up by side when the pick
 * has a line-up), a text column's values (none listed: the core takes the most common), or
 * a numeric column's two ranges (+ then -).
 */
export interface TileSplitSpec {
  column: string;
  group: boolean;
  values: string[];
  ranges: [number, number][];
}

/** Equal specs, equal keys. */
export function splitSpecKey(s: TileSplitSpec | null): string {
  return s ? JSON.stringify([s.column, s.group, s.values, s.ranges]) : '';
}

const OFF: TileHeatState = {
  on: false,
  from: null,
  level: -1,
  leaf: 0,
  rows: 0,
  fraction: 0,
  complete: false,
  bytes: 0,
  error: '',
  key: '',
  window: 'tiles',
  windowRows: 0,
  channels: [],
  timeRange: null,
  timeWindow: null,
  timePending: false,
  columns: [],
  groupColumn: '',
  splitColumn: '',
  sidesUnknown: 0,
};

/** A time window that moves asks the core again at most this often (of where it is by then). */
export const TIME_WINDOW_DEBOUNCE_MS = 150;
/** A window asked for and without a first picture this long is replaced by where the window is now. */
const WINDOW_WAIT_MS = 1000;

export const useTileHeat = create<TileHeatState>(() => ({ ...OFF }));

/** What the session's `heattiles` document holds: the host's pyramid and where it lies. */
export interface TileHeatShare {
  key: string;
  sx: number;
  sz: number;
  ground: number;
  /** The vertical axis's scale: the tiles' heights to world heights (absent: flat at `ground`). */
  sv?: number;
}

/** The engine side this needs (`render/engine.ts`). */
export interface TileEngine {
  setHeatTiles(s: HeatTileSource | null): void;
  heatTiles(): HeatTileSource | null;
  invalidate(n?: number): void;
  frameAround(x: number, y: number, z: number, radius: number): void;
}

/** A pick drawn from tiles: what its query is made of, so a mode that tells groups apart can ask again split. */
interface Pick {
  files: File[];
  mapping: ColumnMapping;
  preview: SourcePreview | null;
  share: boolean;
  split: TileSplitSpec | null;
}

/** How a pick's time window asks the core again: its query, where, and the window's clause. */
interface Requery {
  transport: (q: HeatTileQueryInit) => TileTransport;
  query: HeatTileQueryInit;
  /** The time column. */
  time: string;
  clause: (c: RowFilterClause) => unknown;
  /** The first source, every row's pyramid: never cancelled, its build keeps the time buckets. */
  base: HeatTileSource;
  timer: ReturnType<typeof setTimeout> | null;
}

let current: {
  src: HeatTileSource;
  engine: TileEngine;
  timer: ReturnType<typeof setInterval>;
  share: TileHeatShare | null;
  following: string;
  from: 'files' | 'session';
  pick?: Pick;
  unsubscribe?: () => void;
  rowWindow?: RowWindow;
  requery?: Requery;
  timeWindow: readonly [number, number] | null;
} | null = null;

/** Heat modes that draw each group in its own way: they want a pyramid split by the group column. */
export function modeWantsSplit(mode: string): boolean {
  return mode === 'heat-teams' || mode === 'heat-difference';
}

/**
 * The split a pick's pyramid needs for this heat mode and difference split, or null when
 * any pyramid draws it (the plain heat; a split pyramid summed is that too). A difference
 * by a text column splits by it with the core's most common values, unless a value on a
 * side is not among `drawn`'s channels (then by the sides' values); by a numeric column, by
 * its two ranges. `categories` names a rule's values when it has no `labels` (loaded rows).
 */
export function tileSplitOf(
  mode: string,
  rule: SplitRule,
  mapping: ColumnMapping,
  drawn: { spec: TileSplitSpec | null; names: readonly string[] } | null,
  categories: readonly string[] | null = null,
): TileSplitSpec | null {
  if (mode === 'heat-difference' && rule.kind === 'range') {
    return { column: rule.column, group: false, values: [], ranges: [orderedRange(rule.positive), orderedRange(rule.negative)] };
  }
  if (mode === 'heat-difference' && rule.kind === 'categories') {
    const labels = rule.labels ?? categories ?? [];
    const chosen = [...new Set([...rule.positive, ...rule.negative].map((i) => labels[i]).filter((v): v is string => v !== undefined && v !== ''))];
    const same = drawn?.spec && !drawn.spec.group && drawn.spec.column === rule.column && drawn.spec.ranges.length === 0 ? drawn : null;
    if (same && chosen.every((v) => same.names.includes(v))) return same.spec;
    const discovered: TileSplitSpec = { column: rule.column, group: false, values: [], ranges: [] };
    if (!same) return discovered;
    // A side's value the channels lack: the sides' values, then the most common ones drawn, at most 15.
    const keep = same.names.filter((v) => v !== '' && !chosen.includes(v));
    return { ...discovered, values: [...chosen, ...keep].slice(0, 15).sort() };
  }
  if (modeWantsSplit(mode) && mapping.teamId) return { column: mapping.teamId, group: true, values: [], ranges: [] };
  return null;
}

/** The columns of a pick a difference may split by: every column but the horizontal two, numbers with their span in the sample. */
export function tileColumns(preview: SourcePreview | null, x: string, y: string): TileColumn[] {
  if (!preview) return [];
  return preview.columns.flatMap((name, i) => {
    if (name === x || name === y) return [];
    const numeric = !!preview.numeric[i];
    let min = Infinity;
    let max = -Infinity;
    if (numeric) {
      for (const r of preview.rows) {
        const v = Number(r[i]);
        if (r[i] === '' || !Number.isFinite(v)) continue;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    return [{ name, numeric, min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 0 }];
  });
}

/** The shared document's state: the host's pyramid while it draws one, else nothing. */
export const useTileHeatShare = create<{ doc: Partial<TileHeatShare> }>(() => ({ doc: {} }));

/** `next` unless it holds what `prev` holds: the store keeps one array while the names stay. */
const sameList = (prev: readonly string[], next: readonly string[]) => (prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next);

function publish(src: HeatTileSource, from: 'files' | 'session'): void {
  // A time window asked for and not drawn yet: its count is what the status line follows.
  const i = src.pending?.info ?? src.info;
  const was = useTileHeat.getState();
  const tr = src.info?.tRange ?? was.timeRange;
  const next: TileHeatState = {
    on: true,
    from,
    level: src.stats.drawnLevel,
    leaf: i?.leafLevel ?? 0,
    rows: i?.rowsCounted ?? 0,
    fraction: i?.fraction ?? 0,
    complete: !!i?.complete,
    bytes: src.stats.bytes,
    error: i?.error ?? '',
    key: src.info?.key ?? '',
    window: current?.rowWindow?.state ?? 'tiles',
    windowRows: current?.rowWindow?.rows ?? 0,
    channels: sameList(was.channels, i?.channelNames ?? []),
    timeRange: tr && was.timeRange && tr[0] === was.timeRange[0] && tr[1] === was.timeRange[1] ? was.timeRange : (tr ?? null),
    timeWindow: current?.timeWindow ?? null,
    timePending: !!src.pending || !!current?.requery?.timer,
    columns: was.columns,
    groupColumn: was.groupColumn,
    splitColumn: src.info?.splitColumn ?? '',
    sidesUnknown: was.sidesUnknown,
  };
  if ((Object.keys(next) as (keyof TileHeatState)[]).some((k) => next[k] !== was[k])) useTileHeat.setState(next);
}

/** A successor (`HeatTileSource.requery`) drawing now: in the old one's place everywhere. */
function adopt(next: HeatTileSource): void {
  const c = current;
  if (!c) return;
  const old = c.src;
  c.src = next;
  next.onSwap = adopt;
  old.onSwap = null;
  c.engine.setHeatTiles(next);
  c.rowWindow?.retarget(next, windowClauses(c));
  old.dispose();
  publish(next, c.from);
}

/** The row filter clause of the current time window (none for every row). */
function windowClauses(c: NonNullable<typeof current>): RowFilterClause[] {
  const w = c.timeWindow;
  const t = c.requery?.time;
  return w && t ? [{ column: t, kind: 'range', min: w[0], max: w[1] }] : [];
}

/**
 * Draws only the rows of a stretch of time (`null`: every row) for heat from
 * a pick's files that has a time column: the core is asked again at most
 * every `TIME_WINDOW_DEBOUNCE_MS` while it moves - its first picture comes
 * from the pyramid's time buckets at once - and the old heat stays drawn until
 * the new one can be drawn whole. A window still being counted is stopped when
 * another takes its place.
 */
export function setTileTimeWindow(win: readonly [number, number] | null): void {
  const c = current;
  const r = c?.requery;
  if (!c || !r) return;
  c.timeWindow = win;
  // At most one query per `TIME_WINDOW_DEBOUNCE_MS` while the window moves, always of where it is by then.
  if (r.timer) {
    publish(c.src, c.from);
    return;
  }
  const ask = () => {
    r.timer = null;
    if (current !== c) return;
    // The last window not drawn yet: it is drawn first (a moving window shows as fast as it can be counted),
    // unless it has not even a first picture after a while.
    const waiting = c.src.pending;
    const hasView = !!waiting?.info && (waiting.info.complete || waiting.info.estimateLevels > 0);
    if (waiting && (hasView || performance.now() - waiting.stats.startedAt < WINDOW_WAIT_MS)) {
      r.timer = setTimeout(ask, 40);
      return;
    }
    const pending = waiting?.info;
    const shown = c.src.info;
    const baseKey = r.base.info?.key ?? '';
    // The window this one takes over from, while it is still counted (never every row's pyramid).
    const stale = pending && !pending.complete ? pending.key : shown && !shown.complete && c.src !== r.base ? shown.key : '';
    const query = {
      ...r.query,
      filter: [...(r.query.filter ?? []), ...windowClauses(c).map(r.clause)],
      cancel: stale && stale !== baseKey ? stale : '',
    } as HeatTileQueryInit;
    c.src.requery(r.transport(query));
    publish(c.src, c.from);
  };
  r.timer = setTimeout(ask, TIME_WINDOW_DEBOUNCE_MS);
  publish(c.src, c.from);
}

/**
 * Draws heat from `transport`'s pyramid, replacing any tile heat before; the
 * camera frames the pyramid once its square is known. `share` puts it in the
 * session document for the members (files only).
 */
export function startTileHeat(engine: TileEngine, transport: TileTransport, place: TilePlacement, from: 'files' | 'session', share = false, frame = true, sv?: number): HeatTileSource {
  stopTileHeat();
  // Tiles with their cells' heights lie at them (the vertical axis's scale and flip).
  if (sv !== undefined) place.sv = sv;
  const src = new HeatTileSource(transport, place, {}, () => engine.invalidate(1));
  src.onSwap = adopt;
  let framed = !frame;
  let grounded = sv === undefined;
  const tick = () => {
    if (!current || current.timer !== timer) return;
    // The source drawing now (a time window's takes the first one's place).
    const src = current.src;
    const i = src.info;
    // The ground from every row's height (`sv` the vertical axis's scale and flip), before the camera frames it.
    if (!grounded && i?.zRange) {
      grounded = true;
      place.ground = Math.min(i.zRange[0] * sv!, i.zRange[1] * sv!);
      if (current.share) current.share.ground = place.ground;
      engine.invalidate(1);
    }
    if (!framed && i && i.key && i.size > 0) {
      framed = true;
      const cx = place.sx * (i.x0 + i.size / 2);
      const cz = place.sz * (i.y0 + i.size / 2);
      engine.frameAround(cx, place.ground, cz, (Math.abs(place.sx) * i.size) / 2);
    }
    if (current.share && i?.key && useTileHeatShare.getState().doc.key !== i.key) useTileHeatShare.setState({ doc: { ...current.share, key: i.key } });
    current.rowWindow?.tick();
    publish(src, from);
  };
  // A quarter second is often enough for a status line, and costs nothing on the frame path.
  const timer = setInterval(tick, 250);
  current = { src, engine, timer, share: share ? { key: '', sx: place.sx, sz: place.sz, ground: place.ground, ...(sv !== undefined ? { sv } : {}) } : null, following: '', from, timeWindow: null };
  engine.setHeatTiles(src);
  src.start();
  useTileHeat.setState({ ...OFF, on: true, from });
  return src;
}

/** The files the heat on screen is made of, when it is for the members too; null without. */
export const tilePickFiles = (): File[] | null => (current?.share ? (current.pick?.files ?? []) : null);

export function stopTileHeat(): void {
  if (!current) return;
  if (current.from === 'files') void import('../heatBricks/cloud').then((m) => m.stopBrickCloud());
  clearInterval(current.timer);
  if (current.requery?.timer) clearTimeout(current.requery.timer);
  current.unsubscribe?.();
  current.rowWindow?.dispose();
  current.src.dispose();
  if (current.engine.heatTiles() === current.src) current.engine.setHeatTiles(null);
  if (current.share) useTileHeatShare.setState({ doc: {} });
  current = null;
  useTileHeat.setState({ ...OFF });
}

/** The two horizontal columns, and where the data's plane lies in the world (as `remapAxesInPlace` puts rows). */
export function tilePlacement(mapping: ColumnMapping, preview: SourcePreview | null): { x: string; y: string; place: TilePlacement; vertical: string | null; sv: number } | null {
  const a = mapping.axes;
  const s = a.scale || 1;
  const upZ = a.up === 'z';
  const x = mapping.x;
  const y = upZ ? mapping.y : mapping.z;
  const vertical = upZ ? mapping.z : mapping.y;
  if (!x || !y) return null;
  const sx = (a.flipX ? -1 : 1) * s;
  const sz = (upZ ? (a.flipY ? -1 : 1) : (a.flipZ ? -1 : 1)) * s;
  const sv = (upZ ? (a.flipZ ? -1 : 1) : (a.flipY ? -1 : 1)) * s;
  // The ground under the heat until the core answers the vertical column's span over every row
  // group (`zRange`): the lowest height in the file's sample.
  let ground = 0;
  const col = vertical && preview ? preview.columns.indexOf(vertical) : -1;
  if (col >= 0 && preview) {
    let lo = Infinity;
    for (const r of preview.rows) {
      const v = Number(r[col]) * sv;
      if (Number.isFinite(v) && v < lo) lo = v;
    }
    if (Number.isFinite(lo)) ground = lo;
  }
  return { x, y, place: { sx, sz, ground }, vertical: vertical || null, sv };
}

/** Whether a pick can be drawn from tiles: the native app's core, Parquet, CSV or ACMI files (a `.3dheat` container's tables too), both horizontal columns. */
export function tilesPossible(native: boolean, preview: SourcePreview | null, mapping: ColumnMapping | null): boolean {
  const format = preview?.format;
  return native && (format === 'parquet' || format === 'csv' || format === 'acmi') && !!mapping && !!tilePlacement(mapping, preview);
}

/**
 * The core's query for a pick: its files by token, the horizontal columns, the
 * load's pre-filter; with `split`, a channel per value of its column (`TileSplitSpec`:
 * the group column's, a text column's or a numeric column's ranges; the rest in an
 * "other" channel).
 */
export async function pickQuery(
  files: File[],
  mapping: ColumnMapping,
  preview: SourcePreview | null,
  share: boolean,
  split: TileSplitSpec | null = null,
  sides: SideTable | null = null,
): Promise<{ query: HeatTileQueryInit; place: TilePlacement; sv?: number } | null> {
  const p = tilePlacement(mapping, preview);
  if (!p) return null;
  const { nativeRefs } = await import('../../data/native/files');
  const { clauseOf } = await import('../../data/native/readers');
  const refs = await nativeRefs(files);
  if (refs.some((r) => !r)) return null;
  return {
    query: {
      files: refs.map((r) => ({ source: { case: 'token' as const, value: r!.token }, member: r!.member })),
      x: p.x,
      y: p.y,
      filter: activeClauses(mapping.rowFilter).map(clauseOf),
      share,
      z: p.vertical ?? '',
      // The timeline's range, and time buckets kept for its windows.
      time: mapping.time ?? '',
      ...(split ? { split: split.column, splitValues: split.values, splitRanges: split.ranges.map(([min, max]) => ({ min, max })) } : {}),
      // Lined-up sides: channels 1 and 2 by each match's (and round's) side, as the rows' line-up numbers them.
      ...(split?.group && sides
        ? { splitValues: [...SIDE_LABELS], splitSides: { session: mapping.sessionId ?? '', round: sides.round, roundNumeric: sides.roundNumeric, sides: sides.sides } }
        : {}),
    },
    place: p.place,
    sv: p.vertical ? p.sv : undefined,
  };
}

/**
 * Heat from tiles for a pick, on this computer's core. False when it cannot be.
 * Split as the heat mode and the difference split need (`split`, else from the
 * store: `tileSplitOf`) - by group while the mode tells groups apart, by another
 * column for a difference split by it; a later change that needs another split
 * asks again, the camera left where it is. A split pyramid stays when the mode
 * no longer needs one: summed, it is the plain heat.
 */
export async function startPickTileHeat(
  engine: TileEngine,
  files: File[],
  mapping: ColumnMapping,
  preview: SourcePreview | null,
  share: boolean,
  split?: TileSplitSpec | null,
  frame = true,
  maxRows = WINDOW_MAX_ROWS,
): Promise<boolean> {
  const { useStore } = await import('../../state/store');
  const { heatModeFor } = await import('../../data/lines');
  const specNow = (drawn: { spec: TileSplitSpec | null; names: readonly string[] } | null): TileSplitSpec | null => {
    const s = useStore.getState();
    const rule = s.split;
    const cats = rule.kind === 'categories' ? (s.dataset?.attrs.find((a) => a.name === rule.column)?.categories ?? null) : null;
    return tileSplitOf(heatModeFor(s.mode, s.lines), rule, mapping, drawn, cats);
  };
  const spec = split === undefined ? specNow(null) : split;
  // Split by group with the sides lined up (on by default): the line-up from a sample of the rows first.
  const { table: sides, unknown: sidesUnknown } = spec?.group ? await pickSides(files, mapping, preview) : NO_SIDES;
  const q = await pickQuery(files, mapping, preview, share, spec, sides);
  if (!q) return false;
  const { coreEndpoint } = await import('../../data/native/core');
  const { heatTileTransport } = await import('./transport');
  const endpoint = await coreEndpoint();
  const keepWindow = frame ? null : (current?.timeWindow ?? null);
  const src = startTileHeat(engine, heatTileTransport(endpoint, q.query), q.place, 'files', share, frame, q.sv);
  if (current?.src !== src) return true;
  const pick: Pick = { files, mapping, preview, share, split: spec };
  current.pick = pick;
  const axesNow = tilePlacement(mapping, preview);
  useTileHeat.setState({ columns: axesNow ? tileColumns(preview, axesNow.x, axesNow.y) : [], groupColumn: mapping.teamId ?? '', sidesUnknown });
  // A height column: the cloud from the core's octree of every row too, built once the heat is shown as a cloud.
  if (q.query.z && q.sv !== undefined && 'setHeatBricks' in engine) {
    const [{ startBrickCloud }, { heatBrickTransport }] = await Promise.all([import('../heatBricks/cloud'), import('../heatBricks/source')]);
    if (current?.src !== src) return true;
    // The cloud's leaf: 1024 cells across where the memory allows (the core gives up levels where not).
    const bricks = heatBrickTransport(endpoint, { ...q.query, split: '', splitValues: [], splitSides: undefined, splitRanges: [], leafLevel: 4 });
    startBrickCloud(
      engine as unknown as import('../heatBricks/cloud').BrickEngine,
      bricks,
      { sx: q.place.sx, sz: q.place.sz, sv: q.sv },
      () => useStore.getState().heat.display,
      (on) => useStore.subscribe((s, prev) => s.heat.display !== prev.heat.display && on()),
    );
  }
  if (mapping.time) {
    const { clauseOf } = await import('../../data/native/readers');
    if (current?.src !== src) return true;
    current.requery = { transport: (qq) => heatTileTransport(endpoint, qq), query: q.query, time: mapping.time, clause: clauseOf, base: src, timer: null };
    // A split asked for again (a mode that tells groups apart): the stretch of time drawn stays.
    if (keepWindow) setTileTimeWindow(keepWindow);
  }
  // Zoomed in past the leaf: the rows of the ground in view instead (rowWindow.ts).
  const axes = tilePlacement(mapping, preview);
  if (axes && preview) {
    const { loader } = await import('../../data/loader');
    if (current?.src !== src) return true;
    // A pyramid split by another column: the window's rows carry it too, to be split the same way.
    const splitColumn = spec && !spec.group ? { name: spec.column, numeric: spec.ranges.length > 0 } : null;
    current.rowWindow = new RowWindow(src, { files, mapping, columns: preview.columns, x: axes.x, y: axes.y, maxRows, sides, splitColumn }, {
      ingest: (f, m, columns, expected) => loader.ingest(f, m, columns, files[0]?.name ?? '', 1, expected),
      discard: (d) => loader.discard?.(d),
      dataset: () => useStore.getState().dataset,
      setDataset: (d) => {
        if (d) noteOrigin(d, { kind: 'tiles', files });
        useStore.getState().setDataset(d, { keepView: true });
      },
    });
  }
  // Another split needed (the mode, the difference's column or its ranges): asked again, once the
  // changes rest a moment (ranges are typed).
  let again: ReturnType<typeof setTimeout> | null = null;
  const unsubscribe = useStore.subscribe((s, prev) => {
    if (s.mode === prev.mode && s.lines === prev.lines && s.split === prev.split) return;
    if (current?.pick !== pick) return;
    if (again) clearTimeout(again);
    again = setTimeout(() => {
      again = null;
      if (current?.pick !== pick) return;
      const next = specNow({ spec: pick.split, names: current.src.info?.channelNames ?? [] });
      if (!next || splitSpecKey(next) === splitSpecKey(pick.split)) return;
      current.unsubscribe?.();
      current.unsubscribe = undefined;
      void startPickTileHeat(engine, files, mapping, preview, share, next, false, maxRows);
    }, SPLIT_REASK_MS);
  });
  current.unsubscribe = () => {
    if (again) clearTimeout(again);
    unsubscribe();
  };
  return true;
}

/** A change of split rests this long before the core is asked for the pyramid it needs. */
export const SPLIT_REASK_MS = 400;

/** Rows of a pick read first to line its sides up (`pickSides`); the page keeps twice as many when every row is. */
export const SIDES_SAMPLE_ROWS = 2e6;

/** Bytes a row of the line-up's few columns takes in the core while it is built and sorted. */
const SIDES_ROW_BYTES = 90;

const NO_SIDES: { table: SideTable | null; unknown: number } = { table: null, unknown: 0 };

/**
 * The pick's line-up (`data/teamSides.ts`), when this viewer lines sides up and the pick has persons and teams: from
 * the columns the spawns need, the round column and a converter's map side columns (`mapSide`, `mapSideFrom`). Every
 * k-th row first (about `SIDES_SAMPLE_ROWS`), which is enough where the converter wrote the sides. Where it did not,
 * the first rows of everybody are needed: every row is read then, held by the core, if this computer has the memory.
 * `unknown`: the matches left with the data's own teams because it has not.
 */
export async function pickSides(files: File[], mapping: ColumnMapping, preview: SourcePreview | null): Promise<{ table: SideTable | null; unknown: number }> {
  const { teamSidesSaved, sideTableWithCheck, lineUpColumns } = await import('../../data/teamSides');
  if (!teamSidesSaved() || !mapping.personId || !mapping.teamId || !preview) return NO_SIDES;
  const total = Math.max(1, preview.rowCount) * files.length;
  const stride = Math.max(1, Math.ceil(total / SIDES_SAMPLE_ROWS));
  // The round column and a converter's map side columns: the rows' line-up reads them, so the pyramid's must too.
  const m: ColumnMapping = { ...mapping, ...lineUpColumns(preview.columns, mapping.extraNumeric), onDemand: [], byHand: [] };
  const [{ loader }, { useStore }] = await Promise.all([import('../../data/loader'), import('../../state/store')]);
  const read = async (every: number, budget?: ParseBudget) => {
    const ds = await loader.ingest(files, m, preview.columns, 'sides', every, total, undefined, budget);
    try {
      return sideTableWithCheck(ds);
    } finally {
      // Read for the line-up only: the core's copy goes back now, not with the app.
      loader.discard?.(ds);
    }
  };
  let sampled = NO_SIDES;
  try {
    sampled = await read(stride);
    if (stride === 1 || !sampled.unknown || !(await loader.buildsInCore?.(files, m))) return sampled;
    const free = (await probeHostMemory(true))?.freeBytes ?? 0;
    if (total * SIDES_ROW_BYTES > free / 2) return sampled;
    const { cpu, ram } = useStore.getState().budgets;
    return await read(1, { threads: cpu, ram, pageRows: 2 * SIDES_SAMPLE_ROWS });
  } catch {
    return sampled;
  }
}

/**
 * A session member: follows the host's tile heat (the `heattiles` document) by
 * its key through the session's gateway, or stops when the host does. The
 * host's own window draws from its files and is left alone.
 */
export async function followSessionTiles(engine: TileEngine, doc: Partial<TileHeatShare>, at: { origin: string; token: string } | null): Promise<void> {
  if (current?.share) return;
  if (!doc.key || !at) {
    if (current && useTileHeat.getState().from === 'session') stopTileHeat();
    return;
  }
  if (current && current.following === doc.key) return;
  const { heatTileTransport } = await import('./transport');
  const endpoint = { url: `${at.origin}/v1`, key: '', bearer: at.token };
  if (current?.share) return;
  // The host's next pyramid (another time window): drawn in place of the last once whole, never a blank.
  if (current && current.from === 'session' && current.following) {
    current.following = doc.key;
    current.src.requery(heatTileTransport(endpoint, { key: doc.key }));
    return;
  }
  startTileHeat(engine, heatTileTransport(endpoint, { key: doc.key }), { sx: doc.sx ?? 1, sz: doc.sz ?? 1, ground: doc.ground ?? 0, sv: doc.sv ?? 0 }, 'session');
  if (current) current.following = doc.key;
}

export function tileHeatSource(): HeatTileSource | null {
  return current?.src ?? null;
}
