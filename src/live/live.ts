/**
 * Live: a running game's data in the view while it is played.
 *
 * The 3DHeat Watcher records what games publish (telemetry ports, game-state
 * APIs, Tacview's real-time stream) and hands every row to this viewer the
 * moment it records it (`protocol.ts`). The rows are kept in a worker as the
 * Watcher keeps them (`table.ts`) and, a few times a second, made into the
 * dataset the recording will load as (`build.ts`). Each new dataset replaces the
 * last without moving the camera, and the playhead runs on the wall clock a
 * little behind the newest row, so figures move smoothly between samples and
 * the heat builds up as the match goes on. Scrubbing back leaves the live edge;
 * "Back to live" returns to it. Stopping keeps what was seen as an ordinary
 * replay; "Save recording" writes it as the table the Watcher writes.
 *
 * In a multiplayer session the host's live rows go to the members too
 * (`session/liveFeed.ts`), who build the same dataset from them.
 */

import { create } from 'zustand';
import { autoMap } from '../data/automap';
import { loader } from '../data/loader';
import { sayDataset } from '../data/msg';
import { deriveOutcome } from '../data/outcome';
import { addRoundNumbers } from '../match/roundNumbers';
import { GAME_IDS } from '../data/pickIdentity';
import type { Engine } from '../render/engine';
import { anchorsFromBounds, type ImageLevel } from '../render/level';
import { deriveFrom } from '../state/lineage';
import { playbackDriver } from '../state/playbackDriver';
import { useStore } from '../state/store';
import type { ColumnMapping, Dataset } from '../state/types';
import { noteWantedLevel } from '../ui/panels/autoLevel';
import { prepareUnits } from '../ui/replay/units';
import type { LiveCounts, LiveWorkerRequest, LiveWorkerResponse } from './liveWorker';
import { markLiveData } from './liveData';
import type { Packet } from './pack';
import { DEFAULT_LIVE_URL, LIVE_PROTOCOL, parseEnd, parseHello, parseSession, sessionPlace, type LiveRow, type LiveSessionInfo } from './protocol';

/** Rebuilt at most this often, ms; slower when a build takes long (`periodFor`). */
export const MIN_PERIOD_MS = 250;
export const MAX_PERIOD_MS = 10_000;
/** The playhead's distance behind the newest row at least, seconds. */
export const MIN_DELAY_S = 0.75;
/** Further behind than this, the playhead jumps to the live edge rather than catching up, seconds. */
export const JUMP_S = 5;

/** How often to rebuild after a build took `buildMs`: never more than a third of the time building. */
export function periodFor(buildMs: number): number {
  return Math.min(MAX_PERIOD_MS, Math.max(MIN_PERIOD_MS, buildMs * 3));
}

/**
 * How far behind the newest row the playhead runs: a new dataset comes every `periodMs` and is `buildMs` old when
 * it lands, rows reach this viewer `jitterMs` late at worst; the playhead stays behind all of it so it never waits.
 */
export function delayFor(periodMs: number, buildMs: number, jitterMs: number): number {
  return Math.max(MIN_DELAY_S, (periodMs + buildMs + jitterMs) / 1000 + 0.25);
}

/** Where the live edge is now: the newest row's time, moved on by the time since it was in hand. */
export function liveEdge(newest: number, newestAt: number, now: number): number {
  return newest + Math.max(0, now - newestAt) / 1000;
}

export interface LiveSessionState {
  info: LiveSessionInfo;
  received: number;
  rows: number;
  lastTime: number;
  ended: boolean;
}

export interface LiveState {
  /** The live card is open. */
  open: boolean;
  status: 'idle' | 'connecting' | 'connected' | 'down' | 'old';
  url: string;
  watcher: string;
  sessions: Record<string, LiveSessionState>;
  /** The session shown, live. */
  watching: string | null;
  /** The playhead follows the live edge (off once the person scrubs or pauses). */
  following: boolean;
  /** Seconds the playhead runs behind the newest row. */
  delay: number;
  buildMs: number;
  periodMs: number;
  /** Milliseconds from the Watcher recording a row to this viewer having it (the newest batch's). */
  arrivalMs: number | null;
  /** The newest rows without a place (kills, messages), newest last. */
  feed: LiveRow[];
  /** Rows in the shown dataset. */
  shownRows: number;
  /** A member's view of the host's live feed (session/liveFeed.ts), not a connection of its own. */
  fromHost: boolean;
  error: string | null;
}

export const useLive = create<LiveState>(() => ({
  open: false,
  status: 'idle',
  url: DEFAULT_LIVE_URL,
  watcher: '',
  sessions: {},
  watching: null,
  following: false,
  delay: 1.5,
  buildMs: 0,
  periodMs: 1000,
  arrivalMs: null,
  feed: [],
  shownRows: 0,
  fromHost: false,
  error: null,
}));

let engine: Engine | null = null;
export function setLiveEngine(e: Engine | null): void {
  engine = e;
  if (e) e.liveHold = !!useLive.getState().watching;
}

// ---------------------------------------------------------------- the worker

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, (r: LiveWorkerResponse) => void>();
/** Called with every batch's counts (the session feed of a host passes them on). */
export const liveTaps: { rows: ((sid: string, text: string) => void) | null } = { rows: null };

function liveWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./liveWorker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (ev: MessageEvent<LiveWorkerResponse>) => onWorker(ev.data);
  return worker;
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

function ask<R extends LiveWorkerResponse>(req: WithoutId<Extract<LiveWorkerRequest, { id: number }>>, transfer?: Transferable[]): Promise<R> {
  const id = nextId++;
  return new Promise((resolve) => {
    waiting.set(id, resolve as (r: LiveWorkerResponse) => void);
    liveWorker().postMessage({ ...req, id }, transfer ?? []);
  });
}

/** Rows as the stream sent them (a `rows` event's data), to the worker. */
export function feedRowsText(text: string): void {
  liveWorker().postMessage({ kind: 'rows', text } satisfies LiveWorkerRequest);
}

/** Rows from elsewhere (a session's host), to the worker. */
export function feedRows(sid: string, from: number, rows: LiveRow[]): void {
  liveWorker().postMessage({ kind: 'rowsOf', sid, from, rows } satisfies LiveWorkerRequest);
}

/** A packet of the host's rows (`pack.ts`), to the worker. */
export function feedPacked(z: string): void {
  liveWorker().postMessage({ kind: 'unpack', z } satisfies LiveWorkerRequest);
}

/**
 * A session's table as it stands, gzipped, and the rows it holds. With `relay`, the rows that come after it are
 * kept for `packRows` from then on.
 */
export async function snapshotOf(sid: string, relay = false): Promise<{ bytes: ArrayBuffer; received: number }> {
  const r = await ask<Extract<LiveWorkerResponse, { kind: 'snapshot' }>>({ kind: 'snapshot', sid, relay });
  return { bytes: r.bytes, received: r.received };
}

/** A session's table from a snapshot, when it is ahead of what is here; the rows held after. */
export async function restoreInto(sid: string, bytes: ArrayBuffer): Promise<{ ok: boolean; received: number }> {
  const r = await ask<Extract<LiveWorkerResponse, { kind: 'restored' }>>({ kind: 'restore', sid, bytes }, [bytes]);
  return { ok: r.ok, received: r.received };
}

/** The rows kept since the last pack, packed (`pack.ts`), each packet at most `max` characters. */
export async function packRows(max: number): Promise<Packet[]> {
  return (await ask<Extract<LiveWorkerResponse, { kind: 'packed' }>>({ kind: 'pack', max })).packets;
}

/** No session's rows kept for packing any more. */
export function stopRelay(): void {
  if (worker) worker.postMessage({ kind: 'relay', sid: null, from: 0 } satisfies LiveWorkerRequest);
}

/** Extra time a member's rows take to come, ms: the host's playhead runs this much further behind (`liveFeed.ts`). */
export const liveTuning = { relayMs: 0 };

/** When the newest rows of each session were in hand, ms (performance clock). */
const newestAt = new Map<string, number>();

function onWorker(r: LiveWorkerResponse): void {
  if ('id' in r) {
    const done = waiting.get(r.id);
    waiting.delete(r.id);
    done?.(r);
    return;
  }
  if (r.kind === 'counts') return void onCounts(r.counts);
  if (r.kind === 'gap') {
    // Rows were lost on the way (a member's link): the whole session again from its start.
    gaps.get(r.sid)?.(r.expected, r.got);
    return;
  }
}

/** What to do when a session's rows have a gap: a connection asks its source again. */
export const gaps = new Map<string, (have: number, aheadFrom: number) => void>();

function onCounts(c: LiveCounts): void {
  const st = useLive.getState();
  const s = st.sessions[c.sid];
  if (!s) return;
  newestAt.set(c.sid, performance.now());
  shapes.set(c.sid, c.shape);
  const patch: Partial<LiveState> = {
    sessions: { ...st.sessions, [c.sid]: { ...s, received: c.received, rows: c.rows, lastTime: c.lastTime } },
  };
  if (c.sid === st.watching && c.feed.length) patch.feed = [...st.feed, ...c.feed].slice(-12);
  useLive.setState(patch);
  if (c.sid === st.watching) schedule();
}

// ---------------------------------------------------------------- the connection

let source: EventSource | null = null;

/** Look for the Watcher's live server and keep reading it. */
export function connect(url = useLive.getState().url): void {
  disconnect();
  if (useLive.getState().fromHost) {
    stopWatching(true);
    useLive.setState({ sessions: {} });
  }
  useLive.setState({ open: true, status: 'connecting', url, error: null, fromHost: false });
  const es = new EventSource(`${url.replace(/\/+$/, '')}/live/stream`);
  source = es;
  es.addEventListener('hello', (ev) => {
    const h = parseHello((ev as MessageEvent<string>).data);
    if (!h) return;
    if (Math.floor(h.v) !== LIVE_PROTOCOL) {
      useLive.setState({ status: 'old', watcher: h.watcher });
      es.close();
      return;
    }
    useLive.setState({ status: 'connected', watcher: h.watcher });
  });
  es.addEventListener('session', (ev) => {
    const info = parseSession((ev as MessageEvent<string>).data);
    if (info) addSession(info);
  });
  es.addEventListener('rows', (ev) => {
    const text = (ev as MessageEvent<string>).data;
    feedRowsText(text);
    liveTaps.rows?.(sidOf(text), text);
    noteArrival(text);
  });
  es.addEventListener('end', (ev) => {
    const id = parseEnd((ev as MessageEvent<string>).data);
    if (id) endSession(id);
  });
  es.onerror = () => {
    // EventSource tries again by itself; the stream then starts with every row so far, and rows already had are skipped.
    if (source === es) useLive.setState({ status: 'down' });
  };
}

export function disconnect(): void {
  source?.close();
  source = null;
}

/** A rows event's session id, without parsing its rows (they are parsed in the worker). */
function sidOf(text: string): string {
  const m = /^\{"id":("(?:[^"\\]|\\.)*")/.exec(text);
  try {
    return m ? (JSON.parse(m[1]) as string) : '';
  } catch {
    return '';
  }
}

/** How late the newest rows came: their `ms` (the Watcher's clock when it recorded them) against now. */
function noteArrival(text: string): void {
  const at = text.lastIndexOf('"ms":');
  if (at < 0) return;
  const ms = Number.parseInt(text.slice(at + 5, at + 25), 10);
  if (!Number.isFinite(ms) || ms < 1e12) return;
  const late = Date.now() - ms;
  if (late > -5000 && late < 600_000) useLive.setState({ arrivalMs: late });
}

export function addSession(info: LiveSessionInfo): void {
  const st = useLive.getState();
  const had = st.sessions[info.id];
  useLive.setState({
    sessions: { ...st.sessions, [info.id]: had ? { ...had, info } : { info, received: 0, rows: 0, lastTime: -Infinity, ended: false } },
  });
  if (!had && !st.watching && autoWatch.on) void watch(info.id);
  if (info.id === st.watching && info.mapImage && !mapShown) void showMapImage(info);
}

/**
 * The host's live session, for a member (`session/liveFeed.ts`): shown as a session of the member's own, its
 * rows from the host. False while this viewer watches a game of its own.
 */
export function hostSession(info: LiveSessionInfo): boolean {
  const st = useLive.getState();
  if (!st.fromHost && st.watching) return false;
  if (!st.fromHost || !st.open) useLive.setState({ open: true, status: 'connected', watcher: '', fromHost: true, error: null });
  addSession(info);
  return true;
}

/** Watch the first session that starts (the Live button with nothing running yet). */
export const autoWatch = { on: true };

export function endSession(id: string): void {
  const st = useLive.getState();
  const s = st.sessions[id];
  if (!s) return;
  useLive.setState({ sessions: { ...st.sessions, [id]: { ...s, ended: true } } });
  if (id === st.watching) void finish();
}

// ---------------------------------------------------------------- watching

interface Shown {
  sid: string;
  info: LiveSessionInfo;
  mapping: ColumnMapping;
  columns: string[];
  /** The table's column shape the mapping was made for. */
  shape: number;
  root: Dataset | null;
  last: Dataset | null;
  /** Rows received when the shown dataset was built. */
  builtAt: number;
  building: boolean;
  nextAt: number;
  /** The time of the shown dataset's newest row, and when (performance clock) those rows were in hand. */
  newest: number;
  newestAt: number;
  /** Seek nonce of the last seek this made (any other seek is the person's: following stops). */
  ownSeek: number;
}

let shown: Shown | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let followTimer: ReturnType<typeof setInterval> | null = null;
let mapShown = false;

function gameIdOf(game: string): string | null {
  const low = game.toLowerCase();
  return GAME_IDS[low] ?? null;
}

/** The mapping for the table as it is now: as a picked file of it would be read (its preview, `autoMap`). */
async function mappingFor(sid: string, info: LiveSessionInfo): Promise<{ mapping: ColumnMapping; columns: string[] } | null> {
  const r = await ask<Extract<LiveWorkerResponse, { kind: 'parquet' }>>({ kind: 'parquet', sid, hints: info.hints });
  if (!r.rows) return null;
  const file = new File([r.bytes], 'live.parquet');
  const p = await loader.preview(file);
  const mapping = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, logicalTypes: p.logicalTypes, hints: p.hints, constant: p.constant });
  return { mapping, columns: p.columns };
}

/** Show a session live. */
export async function watch(sid: string): Promise<void> {
  const s = useLive.getState().sessions[sid];
  if (!s) return;
  stopWatching(false);
  mapShown = false;
  lastSid = sid;
  shown = { sid, info: s.info, mapping: null as unknown as ColumnMapping, columns: [], shape: -1, root: null, last: null, builtAt: 0, building: false, nextAt: 0, newest: 0, newestAt: 0, ownSeek: -1 };
  useLive.setState({ watching: sid, following: true, feed: [], shownRows: 0, error: null });
  if (engine) engine.liveHold = true;
  followTimer = setInterval(follow, 250);
  schedule();
}

function schedule(): void {
  if (!shown || shown.building || timer) return;
  const wait = Math.max(0, shown.nextAt - performance.now());
  timer = setTimeout(() => {
    timer = null;
    void build();
  }, wait);
}

async function build(): Promise<void> {
  const sh = shown;
  if (!sh || sh.building) return;
  const s = useLive.getState().sessions[sh.sid];
  if (!s || s.rows === 0 || s.received === sh.builtAt) return;
  sh.building = true;
  const started = performance.now();
  try {
    // The columns changed (a new one, one that turned to text): read as a file of them would be.
    if (sh.shape !== tableShape(sh.sid)) {
      const m = await mappingFor(sh.sid, sh.info);
      if (!m || shown !== sh) return;
      sh.mapping = m.mapping;
      sh.columns = m.columns;
      sh.shape = tableShape(sh.sid);
    }
    const inHand = newestAt.get(sh.sid) ?? performance.now();
    const r = await ask<Extract<LiveWorkerResponse, { kind: 'dataset' }>>({
      kind: 'build',
      sid: sh.sid,
      hints: sh.info.hints,
      mapping: sh.mapping,
      columns: sh.columns,
      name: liveName(sh.info),
    });
    if (shown !== sh) return;
    if (!r.dataset) {
      if (r.error) useLive.setState({ error: r.error });
      return;
    }
    const first = !sh.root;
    await show(sh, r.dataset, r.received, inHand);
    // The first build is no measure (the worker starting, the columns read): its time made the playhead run 9 s
    // behind for one build, then jump 6 s ahead, everyone in a session with it (live smoke 2026-12-13). Built
    // again soon; the distance from the next.
    if (first) {
      useLive.setState({ shownRows: r.dataset.count });
      sh.nextAt = performance.now() + MIN_PERIOD_MS;
      return;
    }
    const buildMs = performance.now() - started;
    const periodMs = periodFor(buildMs);
    const jitter = useLive.getState().fromHost ? 600 : 100 + liveTuning.relayMs;
    useLive.setState({ buildMs, periodMs, delay: delayFor(periodMs, buildMs, jitter), shownRows: r.dataset.count });
    sh.nextAt = started + periodMs;
  } finally {
    sh.building = false;
    if (shown === sh) schedule();
  }
}

/** The table's shape as last counted (`LiveTable.shape`). */
const shapes = new Map<string, number>();
function tableShape(sid: string): number {
  return shapes.get(sid) ?? 0;
}

function liveName(info: LiveSessionInfo): string {
  const { map } = sessionPlace(info);
  return map ? `${info.game} · ${map} (live)` : `${info.game} (live)`;
}

async function show(sh: Shown, ds: Dataset, received: number, inHand: number): Promise<void> {
  sayDataset(ds);
  await prepareUnits(ds, true);
  if (shown !== sh) return;
  deriveOutcome(ds);
  addRoundNumbers(ds);
  const st = useStore.getState();
  const first = !sh.root;
  if (sh.root) deriveFrom(ds, sh.root);
  markLiveData(ds, sh.info.id, useLive.getState().fromHost);
  if (first) {
    sh.root = ds;
    const place = sessionPlace(sh.info);
    noteWantedLevel(gameIdOf(sh.info.game) ?? (ds.geo ? 'dcs' : null), place.map);
    st.setDataset(ds);
    st.patchTimeline({ mode: 'play', window: 'cumulative', loop: false, speed: 1, reverse: false });
    if (sh.info.mapImage) void showMapImage(sh.info);
  } else {
    st.setDataset(ds, { keepView: true });
  }
  sh.last = ds;
  sh.builtAt = received;
  sh.newest = ds.timeRange[1];
  sh.newestAt = inHand;
  if (first) {
    const target = Math.max(ds.timeRange[0], liveEdge(sh.newest, sh.newestAt, performance.now()) - useLive.getState().delay);
    seekOwn(target);
    useStore.getState().setPlaying(true);
  }
}

function seekOwn(t: number): void {
  const st = useStore.getState();
  st.seek(t);
  if (shown) shown.ownSeek = useStore.getState().timeline.seekNonce;
}

/** Off the set distance behind the live edge by more than this, a session's line is moved (`follow`), seconds. */
export const RETIME_S = 0.1;
/**
 * A session's line moved by at most this at a time, seconds: a distance that grew at once (one slow build) is
 * made up over seconds, played a little slower or faster (`lineClock`), not wound back in a blink.
 */
export const RETIME_MAX_S = 0.5;
/** A session's line moved at most this often, ms. */
const RETIME_MS = 1000;
let lastRetime = -Infinity;

/** Four times a second: the playhead kept the set distance behind the live edge, by catching up, not hopping. */
function follow(): void {
  const sh = shown;
  if (!sh || !sh.root) return;
  const live = useLive.getState();
  const tl = useStore.getState().timeline;
  // A member in sync plays on the session's line (the host's playhead, which runs behind for the members).
  if (live.fromHost && playbackDriver.session) return;
  if (live.following) {
    // The person paused or sought: they left the live edge.
    if (!tl.playing || (tl.seekNonce !== sh.ownSeek && sh.ownSeek >= 0) || tl.speed !== 1) {
      useLive.setState({ following: false });
      return;
    }
    const e = engine;
    if (!e) return;
    const target = liveEdge(sh.newest, sh.newestAt, performance.now()) - live.delay;
    const err = target - e.live.playhead;
    if (Math.abs(err) > JUMP_S) seekOwn(target);
    else if (playbackDriver.lead?.()) {
      // The session's line is this host's (taken once its load settled: `ViewSync.lead`). A catch-up of the playhead
      // alone the line undoes, so the line is moved, eased, everyone with it. At most once a second, by at most
      // `RETIME_MAX_S`: the last move eases for up to that second.
      const now = performance.now();
      const dt = Math.max(-RETIME_MAX_S, Math.min(RETIME_MAX_S, err));
      if (Math.abs(err) > RETIME_S && now - lastRetime >= RETIME_MS && playbackDriver.retime?.(dt)) lastRetime = now;
    } else if (!playbackDriver.session && Math.abs(err) > 0.05) e.catchUp = err;
  }
}

/** Back to the live edge after scrubbing or pausing. */
export function backToLive(): void {
  const sh = shown;
  if (!sh) return;
  useStore.getState().patchTimeline({ speed: 1, reverse: false, loop: false });
  useLive.setState({ following: true });
  seekOwn(liveEdge(sh.newest, sh.newestAt, performance.now()) - useLive.getState().delay);
  useStore.getState().setPlaying(true);
}

/** The session ended: its last rows shown, read as the recording will be read, and the view left as a replay. */
async function finish(): Promise<void> {
  const sh = shown;
  if (!sh) return;
  sh.shape = -1;
  sh.builtAt = -1;
  sh.nextAt = 0;
  await build();
  stopWatching(true);
}

/** Stop watching: the data stays as a replay of what was seen. */
export function stopWatching(keep = true): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (followTimer) clearInterval(followTimer);
  followTimer = null;
  if (engine) engine.liveHold = false;
  if (shown && keep) useStore.getState().patchTimeline({ loop: true });
  shown = null;
  useLive.setState({ watching: null, following: false });
}

/** Stop everything: the connection too. */
export function closeLive(): void {
  stopWatching(true);
  disconnect();
  useLive.setState({ open: false, status: 'idle', sessions: {} });
}

/** The watched session as the table the Watcher writes, to save. */
export async function recordingBytes(sid = useLive.getState().watching ?? shownSid()): Promise<{ bytes: ArrayBuffer; name: string } | null> {
  const s = sid ? useLive.getState().sessions[sid] : null;
  if (!s) return null;
  const r = await ask<Extract<LiveWorkerResponse, { kind: 'parquet' }>>({ kind: 'parquet', sid: s.info.id, hints: s.info.hints });
  if (!r.rows) return null;
  const when = new Date(s.info.started * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}_${pad(when.getHours())}-${pad(when.getMinutes())}`;
  const slug = s.info.game.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'live';
  return { bytes: r.bytes, name: `${slug}_${stamp}_live.parquet` };
}

let lastSid: string | null = null;
function shownSid(): string | null {
  return lastSid;
}

/** Save the watched (or last watched) session's recording. */
export async function saveRecording(): Promise<boolean> {
  const rec = await recordingBytes();
  if (!rec) return false;
  const { saveSink } = await import('../volumes/export');
  const sink = await saveSink(rec.name, 'application/vnd.apache.parquet');
  if (!sink) return false;
  await sink.write(new Uint8Array(rec.bytes));
  await sink.close();
  return true;
}

/** The minimap picture the game gave (War Thunder's web map) under the data, placed by the map's extent. */
async function showMapImage(info: LiveSessionInfo): Promise<void> {
  const st = useStore.getState();
  if (st.level || mapShown || useLive.getState().fromHost) return;
  const min = info.meta.map_min as number[] | undefined;
  const max = info.meta.map_max as number[] | undefined;
  if (!Array.isArray(min) || !Array.isArray(max) || min.length < 2 || max.length < 2) return;
  mapShown = true;
  try {
    const res = await fetch(`${useLive.getState().url}/live/map.img?id=${encodeURIComponent(info.id)}`);
    if (!res.ok) return void (mapShown = false);
    const bitmap = await createImageBitmap(await res.blob());
    const level = mapImageLevel(bitmap, info, [Number(min[0]), Number(min[1])], [Number(max[0]), Number(max[1])], useStore.getState().dataset?.bounds.minY ?? 0);
    if (!useStore.getState().level) useStore.getState().setLevel(level);
  } catch {
    mapShown = false;
  }
}

/**
 * The map's picture as a level: its corners are the map's extent (east min..max, north max..min top to bottom, as
 * the web map draws it), said in the viewer's world by the session's axes (`hints.axes`).
 */
export function mapImageLevel(bitmap: ImageBitmap, info: LiveSessionInfo, min: [number, number], max: [number, number], y: number): ImageLevel {
  const axes = (info.hints.axes ?? {}) as { flipX?: boolean; flipZ?: boolean; scale?: number };
  const s = axes.scale && axes.scale > 0 ? axes.scale : 1;
  const wx = (e: number) => (axes.flipX ? -e : e) * s;
  const wz = (n: number) => (axes.flipZ ? -n : n) * s;
  const top = wz(max[1]);
  const bottom = wz(min[1]);
  const bounds = { minX: Math.min(wx(min[0]), wx(max[0])), maxX: Math.max(wx(min[0]), wx(max[0])), minY: y, maxY: y, minZ: Math.min(top, bottom), maxZ: Math.max(top, bottom) };
  // The picture's top row is north: at the larger world z when north is +z, else at the smaller.
  const flipZ = top > bottom;
  return {
    kind: 'image',
    name: `${info.game} map`,
    bitmap,
    width: bitmap.width,
    height: bitmap.height,
    anchors: anchorsFromBounds(bitmap.width, bitmap.height, bounds, flipZ),
    elevation: y,
    opacity: 1,
    desaturate: 0.6,
    brightness: 0.8,
    flipZ,
  };
}

