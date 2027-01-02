/**
 * The connection to a session server (`3dheat serve`, or the one inside the
 * desktop app): one WebSocket, protobuf messages both ways
 * (`native/proto/heat3d/session/v1/session.proto`).
 *
 * What arrives goes to the session store (members, follow, requests), to
 * `presence.ts` (cameras), or to the shared layers (`shared.ts`); nothing of
 * it runs in the render loop. Presence goes out ten times a second when the
 * camera moved; edits to the shared layers go out paced, at most fifteen
 * batches a second, so a big board seeding the session never trips the
 * server's limits. A dropped connection comes back by itself with the same
 * place in the session (its resume token) and catches up on what it missed.
 */

import { appInvoke } from '../appHost';
import { create as createMsg, fromBinary, toBinary, type MessageInitShape } from '@bufbuild/protobuf';
import type { Engine } from '../render/engine';
import { playbackDriver } from '../state/playbackDriver';
import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';
import { rulerMetresPerUnit } from '../data/worldUnits';
import type { DocOp } from '../tactics/ops';
import {
  AdminKind,
  ClientMsgSchema,
  CloseReason,
  Err,
  FollowMode,
  NoticeKind,
  OpKind,
  OpSchema,
  Role,
  ServerMsgSchema,
  ViewKind,
  type Op,
  type Pose as PoseMsg,
  type ServerMsg,
} from './proto/heat3d/session/v1/session_pb';
import { capturePose, pointerTarget, poseMoved, presence, presenceClock, setPresenceClock } from './presence';
import { setLiveClock } from '../tactics/live';
import { browserKey, useMarks } from './marks';
import { useFrameHold } from './frameHold';
import { FRAME_MARK } from '../data/frames';
import { dataMayGo, dataNameOut, lapsMayGo } from './goesOut';
import { clearLacks, keepLacksOf, myLacks, noteLacks } from './lacks';
import { identity, signChallenge } from './identity';
import { channelKnown, MESSAGES } from './outGate';
import { nextShareTurn } from './shareTurn';
import { HASHES, hashesIn, readDocState, SharedSync, type DocState, type OutBatch } from './shared';
import { useSessionStore, type FollowModeName, type LookRequest, type Pose, type SessionRole, type SessionState } from './store';
import { ServerClock } from './serverClock';
import { ViewSync } from './viewSync';
import { boardLiveTick, receiveBoardLive } from './boardLive';
import { isLiveData, liveSwap } from '../live/liveData';
import { useLive } from '../live/live';
import type { Dataset } from '../state/types';
import { clearLiveFeed, liveFeedTick, receiveLiveAsk, receiveLiveFeed } from './liveFeed';
import { markLiveTick, receiveMarkLive } from './markLive';
import { clearLiveRulers, measureLiveTick, receiveMeasureLive, rulerGone, useLiveRulers, type Ruler } from './measureLive';
import { clearGlobeLive, globeLiveGone, globeLiveTick, onGlobe, receiveGlobeLive, setGlobeClock } from './globeLive';
import { placeMayGo } from './globeOwn';
import { globeInSession } from './viewSlicesGlobe';
import { clearFollowLive, followLiveGone, followLiveTick, myCamFollow, receiveFollowLive, releaseMirror, useLiveFollows } from './followLive';
import { usePlanStore } from '../state/planStore';
import { unitsPerMetre as planUnitsPerMetre } from '../tactics/timing';
import { appSlices, SLICE_WORDS } from './viewSlices';
import { onRoundCarried, passRoundEnd } from '../match/roundPlay';
import { loadedDataset } from '../ui/replay/FigureOverlay';
import { isOverlay } from '../match/overlay';
import { dropText, LinkWatch, ResyncGuard, RetryPace, RetryTimer } from './linkHealth';

type ViewKindName = 'change' | 'state' | 'ask' | 'want' | 'clock' | 'release';
const VIEW_NUM: Record<ViewKindName, ViewKind> = {
  change: ViewKind.VIEW_CHANGE,
  state: ViewKind.VIEW_STATE,
  ask: ViewKind.VIEW_ASK,
  want: ViewKind.VIEW_WANT,
  clock: ViewKind.VIEW_CLOCK,
  release: ViewKind.VIEW_RELEASE,
};
const VIEW_NAME: Partial<Record<number, ViewKindName>> = Object.fromEntries(Object.entries(VIEW_NUM).map(([k, v]) => [v, k as ViewKindName]));

export const PROTO = 1;

/** A view message as the traffic counts it: its kind, and for a `clock` what rides in it (a digest, a ruler, a drag). */
function viewLabel(kind: number, json: string): string {
  const k = VIEW_NAME[kind] ?? '?';
  if (k !== 'clock') return `view:${k}`;
  const m = /^\{"(?:dg":\d|k":"(\w+)")/.exec(json);
  return m ? `view:${m[1] ?? 'digest'}` : 'view:clock';
}

function count(to: Record<string, { n: number; bytes: number }>, what: string, bytes: number): void {
  const c = (to[what] ??= { n: 0, bytes: 0 });
  c.n++;
  c.bytes += bytes;
}

const ROLE_NAME: Record<number, SessionRole> = { [Role.VIEWER]: 'viewer', [Role.DRAW]: 'draw', [Role.ELEVATED]: 'elevated', [Role.ADMIN]: 'admin', [Role.HOST]: 'host' };
const ROLE_NUM: Record<SessionRole, Role> = { viewer: Role.VIEWER, draw: Role.DRAW, elevated: Role.ELEVATED, admin: Role.ADMIN, host: Role.HOST };
const FOLLOW_NAME: Record<number, FollowModeName> = { [FollowMode.FOLLOW_OFF]: 'off', [FollowMode.FOLLOW]: 'follow', [FollowMode.ENFORCE]: 'enforce' };
const FOLLOW_NUM: Record<FollowModeName, FollowMode> = { off: FollowMode.FOLLOW_OFF, follow: FollowMode.FOLLOW, enforce: FollowMode.ENFORCE };

/** Why the server refused or closed, as a message key under `session.error.`. */
function errKey(code: Err): string {
  switch (code) {
    case Err.BAD_PASSWORD:
      return 'badPassword';
    case Err.LOCKED_OUT:
      return 'lockedOut';
    case Err.BANNED:
      return 'banned';
    case Err.FULL:
      return 'full';
    case Err.DENIED:
      return 'denied';
    case Err.FORBIDDEN:
      return 'forbidden';
    case Err.RATE_LIMITED:
      return 'rateLimited';
    case Err.MUTED:
      return 'muted';
    case Err.PROTOCOL:
      return 'protocol';
    default:
      return 'refused';
  }
}

export interface JoinOptions {
  /** The server: an http(s) or ws(s) address; the page's own server when absent. */
  url?: string;
  name: string;
  password?: string;
  invite?: string;
  hostToken?: string;
  /** This browser's place in the session from before (a reloaded page, `rejoinAfterReload`). */
  resume?: string;
  /** In the app, another machine's session reached through the app's bridge (`url` is the bridge's): its own address
   * and the certificate's fingerprint, so a restarted app makes the bridge again and takes its place up. */
  remote?: { url: string; fp: string | null };
}

/** Where this tab's place in a session is kept while it is in one: a reload takes it up again. */
const RESUME_KEY = 'heat3d.session.resume';
/** A place kept longer than this is not taken up again (the server forgets members away for long). */
const RESUME_MS = 10 * 60_000;
/** How long a connection to the server may take to open. */
const OPEN_MS = 8_000;

/**
 * The app's window keeps its place for its next start too (its own storage; one window): a member whose app was
 * closed, crashed or restarted rejoins by itself (2026-12-20). A browser tab keeps it for the tab only.
 */
const inApp = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
/** How long the app takes its place up again: the invite (kept with it) lets it back past the resume's grace. */
const APP_RESUME_MS = 24 * 3600_000;

function keepPlace(v: { url: string; name: string; resume: string; invite?: string; remote?: { url: string; fp: string | null } } | null): void {
  try {
    if (v) sessionStorage.setItem(RESUME_KEY, JSON.stringify({ ...v, at: Date.now() }));
    else sessionStorage.removeItem(RESUME_KEY);
  } catch {
    /* not kept: a reload asks to join again */
  }
  if (!inApp()) return;
  try {
    if (v) localStorage.setItem(RESUME_KEY, JSON.stringify({ ...v, at: Date.now() }));
    else localStorage.removeItem(RESUME_KEY);
  } catch {
    /* not kept: the next start asks to join again */
  }
}

/** The place kept from before: this tab's, else (in the app) the window's from its last run. */
export function keptPlace(now = Date.now(), app = inApp()): { url?: string; name: string; resume: string; invite?: string; remote?: { url: string; fp: string | null } } | null {
  const read = (s: Storage | null, maxMs: number) => {
    try {
      const k = JSON.parse(s?.getItem(RESUME_KEY) ?? 'null') as { url?: unknown; name?: unknown; resume?: unknown; invite?: unknown; remote?: { url?: unknown; fp?: unknown }; at?: unknown } | null;
      if (!k || typeof k.resume !== 'string' || !k.resume || typeof k.name !== 'string' || typeof k.at !== 'number' || now - k.at > maxMs) return null;
      const remote = k.remote && typeof k.remote.url === 'string' ? { url: k.remote.url, fp: typeof k.remote.fp === 'string' ? k.remote.fp : null } : undefined;
      return { url: typeof k.url === 'string' && k.url ? k.url : undefined, name: k.name, resume: k.resume, invite: typeof k.invite === 'string' && k.invite ? k.invite : undefined, ...(remote ? { remote } : {}) };
    } catch {
      return null;
    }
  };
  const store = (n: 'sessionStorage' | 'localStorage') => {
    try {
      return typeof globalThis[n] === 'undefined' ? null : globalThis[n];
    } catch {
      return null;
    }
  };
  return read(store('sessionStorage'), RESUME_MS) ?? (app ? read(store('localStorage'), APP_RESUME_MS) : null);
}

/** The WebSocket address of a server address (or of this page's own server). */
export function wsUrl(url?: string): string {
  const base = url ? new URL(url, location.href) : new URL(location.href);
  const proto = base.protocol === 'https:' || base.protocol === 'wss:' ? 'wss:' : 'ws:';
  return `${proto}//${base.host}/ws`;
}

/** The http(s) address of the same server. */
export function httpUrl(url?: string): string {
  const base = url ? new URL(url, location.href) : new URL(location.href);
  const proto = base.protocol === 'wss:' || base.protocol === 'https:' ? 'https:' : 'http:';
  return `${proto}//${base.host}`;
}

const v3 = (v: { x: number; y: number; z: number }) => ({ x: v.x, y: v.y, z: v.z });

function poseMsg(p: Pose) {
  return { position: v3(p.position), forward: v3(p.forward), fov: p.fov, aspect: p.aspect, ortho: p.ortho, orthoHeight: p.orthoHeight };
}

function poseOf(m: PoseMsg | undefined): Pose | null {
  if (!m?.position || !m.forward) return null;
  return { position: v3(m.position), forward: v3(m.forward), fov: m.fov, aspect: m.aspect, ortho: m.ortho, orthoHeight: m.orthoHeight };
}

function opMsg(o: DocOp): MessageInitShape<typeof OpSchema> {
  switch (o.op) {
    case 'add':
      return { kind: OpKind.ADD, coll: o.coll, id: o.id, json: JSON.stringify(o.value), ...(o.index !== undefined ? { index: o.index } : {}) };
    case 'set':
      return { kind: OpKind.SET, coll: o.coll, id: o.id, json: JSON.stringify(o.fields), unset: o.unset ?? [] };
    case 'del':
      return { kind: OpKind.DEL, coll: o.coll, id: o.id };
    case 'meta':
      return { kind: OpKind.META, json: JSON.stringify(o.fields), unset: o.unset ?? [] };
  }
}

function opOf(m: Op): DocOp | null {
  try {
    const json = m.json ? (JSON.parse(m.json) as Record<string, unknown>) : {};
    if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
    switch (m.kind) {
      case OpKind.ADD:
        return { op: 'add', coll: m.coll, id: m.id, value: { ...json, id: m.id }, ...(m.index !== undefined ? { index: m.index } : {}) };
      case OpKind.SET:
        return { op: 'set', coll: m.coll, id: m.id, fields: json, ...(m.unset.length ? { unset: m.unset } : {}) };
      case OpKind.DEL:
        return { op: 'del', coll: m.coll, id: m.id };
      case OpKind.META:
        return { op: 'meta', fields: json, ...(m.unset.length ? { unset: m.unset } : {}) };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

type Body = NonNullable<MessageInitShape<typeof ClientMsgSchema>['body']>;
type Pending = { kind: 'batch'; batch: OutBatch } | { kind: 'other'; what: string };

/** Batches sent a second, at most (the server allows twenty). */
const BATCHES_PER_SEC = 15;

/** While the host's 3DHeat is older and shows a game it draws in mirror image, only its room is read (which map, which data): no places. */
const takesDoc = (doc: string) => !useFrameHold.getState().held || doc === 'host-room';

class SessionClient {
  private ws: WebSocket | null = null;
  private opts: JoinOptions | null = null;
  private resume = '';
  private rid = 1;
  private acks = new Map<number, Pending>();
  private queue: OutBatch[] = [];
  private sentAt: number[] = [];
  private timers: number[] = [];
  private engine: Engine | null = null;
  private lastPose: Pose | null = null;
  private lastPoseSent = 0;
  private pointer: { x: number; y: number } | null = null;
  private pace = new RetryPace();
  /** When this connection joined. */
  private joinedAt: number | null = null;
  /** Why this viewer closes its connection itself (for a fresh copy of what is shared); '': on purpose, nothing to say. */
  private closing: string | null = null;
  private leaving = false;
  /** The one pending reconnect (`linkHealth.ts`): Leave and Join cancel it. */
  private retry = new RetryTimer();
  /** Silence on a joined connection: given up and reconnected (`linkHealth.ts`). */
  private link = new LinkWatch();
  /** Reconnects for fresh shared layers, at most two in a row (`linkHealth.ts`). */
  private resyncDocs = new ResyncGuard();
  sync: SharedSync | null = null;
  /** The server's clock as this viewer reads it: smooth, never going back (the session's one playback clock reads it). */
  readonly clock = new ServerClock();
  /**
   * What this viewer sent (`up`) and got (`down`), by message (a view message by its kind): how many and how many
   * bytes, as the WebSocket carries them (`window.__heat3dSession.client.traffic`; `tools/smoke-session-roles.mjs`
   * holds them to a budget).
   */
  readonly traffic: { up: Record<string, { n: number; bytes: number }>; down: Record<string, { n: number; bytes: number }> } = { up: {}, down: {} };
  /** Asks the host for the session's view once the roster says who the host is (joining, sync turned on, data loaded). */
  private wantState = false;
  /** Whose whole view is awaited (joining, sync turned on): taken when it comes. */
  private awaiting: number | null = null;
  /** The camera from before looking through someone's eyes. */
  private peekPose: Pose | null = null;
  private lastData: unknown = null;
  private dataAt = 0;
  private askSeq = 0;
  readonly view: ViewSync = new ViewSync({
    slices: () => this.slices(),
    me: () => useSessionStore.getState().me ?? 0,
    now: () => performance.now(),
    serverNow: () => this.clock.now(),
    send: (kind, json, to) => {
      this.send({ case: 'view', value: { kind: VIEW_NUM[kind], json, to: to ?? [] } });
    },
    // The data a view is compared on: its rows and matches (the same pick loaded the same everywhere).
    dataKey: () => {
      const d = loadedDataset();
      return d ? `${d.count}:${d.sessionLabels.length}` : '';
    },
    // A live game's play clock compares on the game, whatever rows each viewer has built so far (`live/live.ts`).
    clockKey: () => {
      const d = loadedDataset();
      const l = useLive.getState();
      return d && isLiveData(d) && l.watching ? `live:${l.watching}` : d ? `${d.count}:${d.sessionLabels.length}` : '';
    },
  });
  /** A whole view asked for because this viewer found itself out of step (taken without keeping the view before). */
  private resyncing = false;
  /** The shared layers' sequence number fell behind the host's at the last digest (a second time: caught up by a reconnect). */
  private docsBehind = 0;
  /** When the seat was last asked for again (`seat.ts`). */
  private seatSentAt = -Infinity;
  /** The next connection asks for the shared layers whole (they differed from the host's), not only what came after. */
  private freshDocs = false;
  private sliceList: ReturnType<typeof appSlices> | null = null;

  /**
   * The shared layers (marks, the board, notes) against the host's digest: at the same sequence number they
   * must be the same; behind it twice running, ops went missing. Either way the connection is made again and
   * the server sends them (what came after, or all of them when they differ).
   */
  private checkDocs(x: Record<string, unknown>): void {
    const st = useSessionStore.getState();
    const sync = this.sync;
    if (!sync || st.role === 'host' || st.state !== 'joined' || !this.ws) return;
    const seq = typeof x.seq === 'number' && Number.isSafeInteger(x.seq) ? x.seq : null;
    const docs = hashesIn(x);
    if (seq === null || !docs) return;
    if (st.seq < seq) {
      if (++this.docsBehind < 2) return;
      this.docsBehind = 0;
      this.view.logResync(`behind shared layers ${st.seq} < ${seq}`);
      this.closing = 'shared layers behind the host';
      this.ws.close();
      return;
    }
    this.docsBehind = 0;
    if (st.seq !== seq || sync.pendingCount()) return;
    const mine = sync.confirmedHashes();
    const differ = Object.keys(docs).filter((k) => k in mine && typeof docs[k] === 'string' && docs[k] !== mine[k]);
    if (!differ.length) {
      this.resyncDocs.same();
      return;
    }
    // Still different after fresh snapshots: staying beats reconnecting every second for ever (FB12-R1).
    if (!this.resyncDocs.differs()) {
      if (this.resyncDocs.giveUpNotice()) {
        this.view.logResync(`shared ${differ.join(',')} still differ after fresh copies: not reconnecting again`);
        console.warn(`session: shared layers ${differ.join(',')} still differ from the host's after fresh copies`);
      }
      return;
    }
    this.view.logResync(`differs shared ${differ.join(',')}`);
    this.closing = `shared layers differ from the host's: ${differ.join(', ')}`;
    this.freshDocs = true;
    this.ws.close();
  }

  /** What is shared is held back from this viewer from now on, or no longer (`frameHold.ts`): the shared layers read again, without it or whole. */
  private onHold(): void {
    presence.clear();
    presenceClock.v++;
    useSessionStore.getState().patch({ followPeer: null, followSource: null, peek: null });
    this.wantState = true;
    if (!this.ws) return;
    this.freshDocs = true;
    this.closing = '';
    this.ws.close();
  }

  private slices() {
    return (this.sliceList ??= appSlices(() => this.engine));
  }

  /** On in the next round when the session's line is past the end of the one on (`match/roundPlay.ts`). */
  private passRound(): void {
    const line = this.engine?.sessionLine?.() ?? null;
    if (line !== null) passRoundEnd(line);
  }

  constructor() {
    setPresenceClock(() => this.clock.now());
    setLiveClock(() => this.clock.now());
    setGlobeClock(() => this.clock.now());
    globeInSession(
      () => {
        const st = useSessionStore.getState();
        return st.state === 'joined' && st.sync.on && !st.sync.own.includes('play') && onGlobe().length > 0;
      },
      () => {
        const st = useSessionStore.getState();
        return st.state === 'joined' && (!st.sync.on || st.sync.own.includes('tab')) && st.members.some((m) => m.connected && m.id !== st.me);
      },
    );
    this.view.stateExtra = () => ({ data: dataNameOut() });
    this.view.hostId = () => useSessionStore.getState().members.find((m) => m.role === 'host' && m.connected)?.id ?? null;
    // Self-healing: the host says what its view is every second; a member out of step takes the whole of it again.
    this.view.digestExtra = () => ({ seq: useSessionStore.getState().seq, [HASHES]: this.sync?.confirmedHashes() ?? {} });
    this.view.onResync = (host) => {
      this.awaiting = host;
      this.resyncing = true;
      this.view.want(host);
    };
    this.view.onDigest = (d) => this.checkDocs(d.x);
    this.view.onTooBig = (key) => useSessionStore.getState().patch({ notice: 'tooBig', noticeFor: `the view (${key})` });
    useFrameHold.subscribe((s, p) => s.held !== p.held && this.onHold());
    // A round's end passed: everyone's line moves on alike, nobody says so.
    onRoundCarried({ before: () => useSessionStore.getState().state === 'joined' && this.view.tick(), after: (dt) => this.view.carry('play', dt, ['figures', 'match']) });
    // The host keeping the live edge moves the session's line, not only its own playhead (`live/live.ts`).
    playbackDriver.retime = (dt) => this.view.retime('play', dt);
    // ...which it can once the line is its own: its play began while the game's first rows loaded (`ViewSync.lead`).
    playbackDriver.lead = () => {
      const st = useSessionStore.getState();
      return st.state === 'joined' && st.role === 'host' && this.view.lead('play');
    };
    // A viewer watches: what it changes stays its own (the server passes none of it on either).
    this.view.readOnly = () => useSessionStore.getState().role === 'viewer';
    this.view.onLocalOnly = (keys) => {
      const st = useSessionStore.getState();
      const words = keys.map((k) => SLICE_WORDS[k]).filter((w): w is string => !!w && !st.sync.own.includes(w));
      if (!words.length) return;
      this.setSync({ own: [...st.sync.own, ...words] });
      useSessionStore.getState().patch({ notice: 'viewerOwn' });
    };
    this.view.onChange = (w) => {
      const st = useSessionStore.getState();
      const p = this.view.pending;
      const patch: Partial<SessionState> = { syncBack: this.view.canGoBack(), syncPending: p ? { from: p.from, keys: Object.keys(p.slices) } : null };
      if (w.applied && st.peek === null) patch.syncApplied = { from: w.applied.from, keys: w.applied.keys, at: Date.now() };
      st.patch(patch);
    };
  }

  setEngine(e: Engine | null): void {
    this.engine = e;
  }

  /** Where the pointer is over the view (CSS pixels), for the cursor others see; null when off it. */
  setPointer(p: { x: number; y: number } | null): void {
    this.pointer = p;
  }

  join(opts: JoinOptions): void {
    this.leave(false);
    this.leaving = false;
    this.opts = opts;
    this.resume = opts.resume ?? '';
    this.pace.reset();
    this.joinedAt = null;
    this.closing = null;
    this.resyncDocs.same();
    const st = useSessionStore.getState();
    st.patch({
      state: 'connecting',
      error: null,
      url: wsUrl(opts.url),
      name: opts.name,
      members: [],
      waiting: [],
      bans: [],
      invites: [],
      looks: [],
      lastInvite: null,
      followPeer: null,
      followSource: null,
      followAsk: null,
      followAnswered: null,
      syncPending: null,
      syncApplied: null,
      syncAsks: [],
      peek: null,
    });
    this.view.enabled = st.sync.on;
    this.ownParts(st.sync);
    this.view.peek = null;
    this.view.pending = null;
    this.view.watchers.clear();
    this.wantState = st.sync.on;
    this.awaiting = null;
    this.clock.reset();
    this.sync = new SharedSync(
      (b) => this.enqueue(b),
      (n) => useSessionStore.getState().patch({ notice: n ? 'tooBig' : null }),
    );
    // The key is made (the first time) while the connection opens.
    void identity();
    this.open();
    this.timers.push(window.setInterval(() => this.tick(), 100));
    this.timers.push(window.setInterval(() => this.ping(), 5_000));
  }

  /** Leaves the session; a member's own layers come back (the host's stay as the session left them). */
  leave(say = true): void {
    this.leaving = true;
    // What was shared in this session, or is still going up, is not of the next.
    nextShareTurn();
    this.retry.clear();
    if (say) keepPlace(null);
    for (const t of this.timers) window.clearInterval(t);
    this.timers = [];
    const role = useSessionStore.getState().role;
    this.ws?.close(1000);
    this.ws = null;
    this.sync?.close(role !== 'host');
    this.sync = null;
    this.queue = [];
    this.acks.clear();
    presence.clear();
    useFrameHold.setState({ held: false, game: null });
    clearLiveRulers();
    clearLiveFeed();
    clearFollowLive();
    clearGlobeLive();
    clearLacks();
    this.view.pending = null;
    this.view.peek = null;
    this.view.watchers.clear();
    if (say) useSessionStore.getState().patch({ state: 'off', me: null, role: null, members: [], looks: [], pending: 0, followPeer: null, followSource: null, followAsk: null, syncPending: null, syncAsks: [], peek: null });
  }

  private open(): void {
    if (!this.opts) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl(this.opts.url));
    } catch {
      useSessionStore.getState().patch({ state: 'closed', error: 'unreachable' });
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.link.heard(performance.now());
    // An address that never answers (one this network does not reach) is given up on, not waited on
    // in silence: the try counts as failed, and after the last one the panel says so.
    const opening = window.setTimeout(() => this.ws === ws && ws.readyState === WebSocket.CONNECTING && ws.close(), OPEN_MS);
    ws.onopen = () => window.clearTimeout(opening);
    // The server speaks first: a challenge the hello signs with this browser's key.
    ws.onmessage = (e) => {
      // Only the current connection speaks (an old one still closing never mixes in).
      if (this.ws !== ws || !(e.data instanceof ArrayBuffer)) return;
      this.link.heard(performance.now());
      let m: ServerMsg;
      try {
        m = fromBinary(ServerMsgSchema, new Uint8Array(e.data));
      } catch {
        return;
      }
      count(this.traffic.down, m.body.case === 'view' ? viewLabel(m.body.value.kind, m.body.value.json) : (m.body.case ?? '?'), e.data.byteLength);
      this.receive(m);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = null;
      const now = performance.now();
      const why = dropText({ code: e.code, reason: e.reason, heldMs: this.joinedAt === null ? null : now - this.joinedAt, silentMs: this.link.silentFor(now) });
      const drop = this.closing === null ? { own: false, why } : { own: true, why: this.closing };
      this.closing = null;
      this.joinedAt = null;
      const st = useSessionStore.getState();
      if (this.leaving || st.state === 'closed') return;
      // Dropped: back with the same place, a little later each time.
      if (st.state === 'joined' || st.state === 'reconnecting' || (st.state === 'connecting' && this.pace.tries < 3)) {
        const ms = this.pace.dropped(now);
        st.patch({ state: st.state === 'connecting' ? 'connecting' : 'reconnecting', retryMs: ms, tries: this.pace.tries, drop });
        this.retry.set(() => !this.leaving && this.open(), ms);
      } else if (st.state === 'waiting') {
        st.patch({ state: 'closed', error: 'dropped' });
      } else {
        st.patch({ state: 'closed', error: st.error ?? 'unreachable' });
      }
    };
  }

  /** The hello, signed for this connection's challenge with the browser's key (none where it has none). */
  private async hello(nonce: Uint8Array): Promise<void> {
    const o = this.opts;
    const ws = this.ws;
    if (!o || !ws) return;
    const { keyPub, keySig } = await signChallenge(nonce);
    if (this.ws !== ws) return;
    const seq = useSessionStore.getState().seq;
    this.send({
      case: 'hello',
      value: {
        proto: PROTO,
        name: o.name,
        password: this.resume ? '' : (o.password ?? ''),
        invite: this.resume ? '' : (o.invite ?? ''),
        resume: this.resume,
        hostToken: o.hostToken ?? '',
        clientKey: keyPub.length ? '' : browserKey(),
        keyPub,
        keySig,
        sinceSeq: BigInt(this.resume && !this.freshDocs ? seq : 0),
        frame: FRAME_MARK,
      },
    });
  }

  /** When this member's last view messages went out: the server takes ten a second of them, of every kind together. */
  private said: number[] = [];
  /** Whether a view message that can wait may go out now: the changes of the view come first. */
  private viewRoom(): boolean {
    const now = performance.now();
    this.said = this.said.filter((t) => now - t < 1000);
    return this.said.length < 7;
  }

  private send(body: Body, pending?: Pending): number {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return 0;
    // Nothing that nobody decided on (`outGate.ts`).
    if (!body.case || !Object.hasOwn(MESSAGES, body.case)) return 0;
    if (body.case === 'view' && !channelKnown(VIEW_NAME[body.value.kind ?? 0] ?? '', body.value.json ?? '')) return 0;
    // An older host's world is in mirror image: where this viewer looks and points is another place there.
    if (useFrameHold.getState().held && (body.case === 'presence' || body.case === 'view' || body.case === 'look')) return 0;
    if (body.case === 'view') this.said.push(performance.now());
    const rid = pending ? this.rid++ : 0;
    if (pending) this.acks.set(rid, pending);
    const msg = createMsg(ClientMsgSchema, { rid, body });
    const bin = toBinary(ClientMsgSchema, msg);
    count(this.traffic.up, body.case === 'view' ? viewLabel(body.value.kind ?? 0, body.value.json ?? '') : (body.case ?? '?'), bin.byteLength);
    ws.send(bin);
    return rid;
  }

  /** Sends a request that the server answers with an ack. */
  request(body: Body, what: string): void {
    this.send(body, { kind: 'other', what });
  }

  private enqueue(b: OutBatch): void {
    if (useFrameHold.getState().held) {
      this.sync?.refused(b.id);
      return;
    }
    this.queue.push(b);
    this.drain();
  }

  private drain(): void {
    if (useSessionStore.getState().state !== 'joined') return;
    const now = performance.now();
    this.sentAt = this.sentAt.filter((t) => now - t < 1000);
    while (this.queue.length && this.sentAt.length < BATCHES_PER_SEC) {
      const b = this.queue.shift()!;
      this.sentAt.push(now);
      this.send({ case: 'batch', value: { doc: b.doc, id: b.id, at: Date.now(), ops: b.ops.map(opMsg) } }, { kind: 'batch', batch: b });
    }
    useSessionStore.getState().patch({ pending: this.sync?.pendingCount() ?? 0 });
  }

  /** This viewer's ruler while one is out: the Measure panel's (with the point under the mouse), else the board's. */
  private ruler(): Ruler | null {
    const e = this.engine;
    if (e?.measureEnabled && e.measure.points.length) {
      const pts = e.measure.cursor ? [...e.measure.points, e.measure.cursor] : e.measure.points;
      if (pts.length >= 2) return { points: pts, u: 1 / rulerMetresPerUnit(useStore.getState().dataset) };
    }
    const b = usePlanStore.getState();
    if (b.tool === 'measure' && b.measure && b.measure.points.length >= 2) return { points: b.measure.points, u: planUnitsPerMetre(b.plan) };
    return null;
  }

  private ping(): void {
    const ws = this.ws;
    // A joined connection nothing came back on for a while (pings are answered): closed, so it reconnects.
    if (ws && ws.readyState === WebSocket.OPEN && useSessionStore.getState().state === 'joined' && this.link.dead(performance.now())) {
      console.warn('session: no answer from the server for 20 s; reconnecting');
      ws.close();
      // A dead link may take long to say it closed: reconnected now (its own close event is then ignored).
      ws.onclose?.(new CloseEvent('close'));
      return;
    }
    this.send({ case: 'ping', value: { t: performance.now() } });
  }

  /** Ten times a second: edits out, the view's changes out, presence out when the camera moved, the queue drained. */
  private tick(): void {
    const st = useSessionStore.getState();
    if (st.state !== 'joined') return;
    this.sync?.tick();
    this.drain();
    // Data loaded or swapped: what loading reset is not a change of this viewer's to send,
    // and the session's view is asked for again once the data is in (filters go by name).
    // The data loaded, not the figure overlay standing in for it (a mode, not a load).
    const shown = useStore.getState().dataset;
    const data = isOverlay(shown) ? this.lastData : loadedDataset();
    // A live view's newer dataset (`live/live.ts`) is more of the same data, not data loaded.
    if (data !== this.lastData && liveSwap(this.lastData as Dataset | null, data as Dataset | null)) this.lastData = data;
    if (data !== this.lastData) {
      this.lastData = data;
      this.dataAt = performance.now();
      this.view.hold(1000);
      if (data && st.sync.on && st.role !== 'host') this.wantState = true;
    }
    if (this.wantState && performance.now() - this.dataAt > 1200) {
      const host = this.view.hostId();
      if (host !== null) {
        this.wantState = false;
        if (host !== st.me && st.sync.on && st.peek === null) {
          this.awaiting = host;
          this.view.want(host);
          // Asked for already: the digest does not ask again meanwhile.
          this.view.resynced();
        }
      }
    }
    // The rounds' ends are passed here too: a page in the background draws no frames (`match/roundPlay.ts`).
    this.passRound();
    this.view.tick();
    // Figures this viewer drags on the tactics board: the others watch them move.
    boardLiveTick(performance.now(), (json) => this.send({ case: 'view', value: { kind: VIEW_NUM.clock, json, to: [] } }), this.clock.now());
    // A line this viewer is drawing: the others watch it grow.
    markLiveTick(performance.now(), (json) => this.send({ case: 'view', value: { kind: VIEW_NUM.clock, json, to: [] } }));
    // A ruler this viewer holds up: the others see its line and length.
    measureLiveTick(performance.now(), this.ruler(), (json) => this.send({ case: 'view', value: { kind: VIEW_NUM.clock, json, to: [] } }));
    // The game the host watches live: its rows to the members (live/live.ts, liveFeed.ts).
    liveFeedTick(
      performance.now(),
      st.role,
      st.members.filter((m) => m.connected && m.id !== st.me).length,
      this.view.hostId(),
      (json, to) => this.send({ case: 'view', value: { kind: VIEW_NUM.clock, json, to: to ?? [] } }),
      (json, to) => this.send({ case: 'view', value: { kind: VIEW_NUM.want, json, to: [to] } }),
    );
    // What this viewer's camera follows (a unit, a car): those who follow its camera take it up (`followLive.ts`).
    followLiveTick(performance.now(), myCamFollow(dataMayGo(), lapsMayGo()), (json) => this.send({ case: 'view', value: { kind: VIEW_NUM.clock, json, to: [] } }));
    // Where its camera on the World map is.
    globeLiveTick(performance.now(), this.clock.now(), this.viewRoom(), dataMayGo(), placeMayGo(), (json) => this.send({ case: 'view', value: { kind: VIEW_NUM.clock, json, to: [] } }));
    // Full sync moves the camera with the host's too (looking around stays free), until it is turned off.
    if (st.sync.on && st.sync.camera && st.role !== 'host' && st.peek === null && st.followPeer === null) {
      const host = this.view.hostId();
      if (host !== null && host !== st.me) st.patch({ followPeer: host, followSource: 'sync', followAsk: null });
    }
    const e = this.engine;
    if (!e) return;
    const pose = capturePose(e);
    const now = performance.now();
    const cursor = this.pointer ? pointerTarget(e, this.pointer.x, this.pointer.y) : null;
    // Moved, or a second of nothing (so a late joiner's view of this one settles).
    if (poseMoved(this.lastPose, pose) || cursor || now - this.lastPoseSent > 1000) {
      this.lastPose = pose;
      this.lastPoseSent = now;
      this.send({
        case: 'presence',
        value: {
          pose: poseMsg(pose),
          hasCursor: !!cursor,
          ...(cursor ? { cursor: v3(cursor) } : {}),
          tab: useRaceStore.getState().tab.slice(0, 24),
          mode: useStore.getState().mode.slice(0, 24),
          // What of the host's room this viewer lacks (room.ts): the host is asked to share it.
          lacks: myLacks(),
          // When this was taken, by the server's clock: the others show it moving from these times.
          sentAt: this.clock.now(),
        },
      });
    }
  }

  private receive(m: ServerMsg): void {
    const st = useSessionStore.getState();
    const b = m.body;
    switch (b.case) {
      case 'welcome': {
        const w = b.value;
        this.resume = w.resume;
        this.joinedAt = performance.now();
        this.pace.joined(this.joinedAt);
        const role = ROLE_NAME[w.role] ?? 'viewer';
        // A member's place, for this tab after a reload (the host comes back by its token).
        keepPlace(role === 'host' ? null : { url: this.opts?.url ?? '', name: this.opts?.name ?? '', resume: w.resume, ...(this.opts?.invite ? { invite: this.opts.invite } : {}), ...(this.opts?.remote ? { remote: this.opts.remote } : {}) });
        st.patch({ state: 'joined', me: w.you, role, error: null, seq: Number(w.seq), tries: 0 });
        this.view.forgetDigest();
        // A few pings at once: the playback clock everyone shares reads the server's clock from their answers.
        this.ping();
        for (const ms of [300, 700, 1200, 2000, 3500]) window.setTimeout(() => this.ping(), ms);
        // The host of `3dheat serve`: its server keeps the usage statistics for the host's browser (by its token).
        if (role === 'host') void import('../usage/recorder').then((u) => u.probeLocal()).catch(() => undefined);
        // The batches not yet numbered go again (the server applies each once).
        if (this.sync) for (const x of this.sync.unconfirmed()) if (!this.queue.includes(x)) this.queue.push(x);
        this.drain();
        break;
      }
      case 'waiting':
        st.patch({ state: 'waiting', me: b.value.you });
        break;
      case 'denied': {
        const code = b.value.code;
        if (code === Err.NOT_FOUND && this.resume) {
          // Away too long: a fresh hello (the waiting room again, unless an invite or the password lets in).
          this.resume = '';
          keepPlace(null);
          return;
        }
        this.leaving = true;
        keepPlace(null);
        // An invite link or a host address the server does not know (any more) is no wrong password: nobody typed one.
        st.patch({ state: 'closed', error: code !== Err.BAD_PASSWORD ? errKey(code) : this.opts?.hostToken ? 'hostGone' : this.opts?.invite ? 'inviteGone' : 'badPassword', retryMs: b.value.retryMs });
        break;
      }
      case 'closed': {
        const r = b.value.reason;
        this.leaving = true;
        keepPlace(null);
        const error = r === CloseReason.KICKED ? 'kicked' : r === CloseReason.BANNED_NOW ? 'bannedNow' : r === CloseReason.REPLACED ? 'replaced' : 'ended';
        st.patch({ state: 'closed', error });
        this.sync?.close(st.role !== 'host');
        this.sync = null;
        break;
      }
      case 'roster':
        st.patch({
          members: b.value.members.map((x) => ({
            id: x.id,
            name: x.name,
            role: ROLE_NAME[x.role] ?? 'viewer',
            muted: x.muted,
            mutedUntil: Number(x.mutedUntil),
            connected: x.connected,
            side: x.side,
            maker: x.maker,
            fogOwner: x.fogOwner,
            frame: x.frame,
          })),
        });
        {
          const mine = b.value.members.find((x) => x.id === st.me);
          if (mine && ROLE_NAME[mine.role] !== st.role) st.patch({ role: ROLE_NAME[mine.role] ?? 'viewer' });
          // The seat asked for, again after a fresh join (the server keeps it across a resume).
          const want = useSessionStore.getState().wantSeat;
          if (mine && want && (mine.side !== want.side || mine.maker !== want.maker) && performance.now() - this.seatSentAt > 2000) {
            this.seatSentAt = performance.now();
            this.request({ case: 'seat', value: want }, 'seat');
          }
          // Presence of members no longer here.
          const here = new Set(b.value.members.filter((x) => x.connected).map((x) => x.id));
          for (const id of [...presence.keys()]) if (!here.has(id)) presence.delete(id);
          for (const id of useLiveRulers.getState().rulers.keys()) if (!here.has(id)) rulerGone(id);
          for (const id of useLiveFollows.getState().follows.keys()) if (!here.has(id)) followLiveGone(id);
          for (const id of onGlobe()) if (!here.has(id)) globeLiveGone(id);
          keepLacksOf(here);
          presenceClock.v++;
          for (const id of [...this.view.watchers]) if (!here.has(id)) this.view.gone(id);
          if (this.view.pending && !here.has(this.view.pending.from)) this.view.gone(this.view.pending.from);
          const s2 = useSessionStore.getState();
          if (s2.followPeer !== null && !here.has(s2.followPeer)) {
            if (s2.peek === s2.followPeer) this.endPeek();
            else s2.patch({ followPeer: null, followSource: null });
          }
          if (s2.syncAsks.some((a) => !here.has(a.from))) s2.patch({ syncAsks: s2.syncAsks.filter((a) => here.has(a.from)) });
        }
        break;
      case 'presence': {
        const now = performance.now();
        for (const it of useFrameHold.getState().held ? [] : b.value.items) {
          if (it.member === st.me || !it.presence) continue;
          const pose = poseOf(it.presence.pose);
          if (!pose) continue;
          const cursor = it.presence.hasCursor && it.presence.cursor ? v3(it.presence.cursor) : null;
          const before = presence.get(it.member);
          const moved = !before?.cursor || !cursor || Math.hypot(cursor.x - before.cursor.x, cursor.y - before.cursor.y, cursor.z - before.cursor.z) > 1e-3;
          presence.set(it.member, {
            pose,
            cursor,
            cursorMoved: moved ? now : before.cursorMoved,
            tab: it.presence.tab,
            mode: it.presence.mode,
            at: now,
            sentAt: Number.isFinite(it.presence.sentAt) && it.presence.sentAt > 0 ? it.presence.sentAt : 0,
          });
          noteLacks(it.member, it.presence.lacks);
        }
        for (const id of b.value.gone) presence.delete(id);
        presenceClock.v++;
        break;
      }
      case 'op': {
        const s = b.value;
        const batch = s.batch;
        if (!batch || !this.sync) break;
        const ops = batch.ops.map(opOf);
        if (ops.every((o): o is DocOp => !!o) && takesDoc(batch.doc)) this.sync.remote(batch.doc, batch.id, ops);
        st.patch({ seq: Number(s.seq), pending: this.sync.pendingCount() });
        break;
      }
      case 'snapshot': {
        if (!this.sync) break;
        const states: Record<string, DocState> = {};
        for (const d of b.value.docs) {
          if (!takesDoc(d.doc)) continue;
          try {
            const ds = readDocState(JSON.parse(d.json));
            if (ds) states[d.doc] = ds;
          } catch {
            /* a document that does not parse is left out */
          }
        }
        this.sync.snapshot(states, st.role === 'host');
        st.patch({ seq: Number(b.value.seq) });
        this.freshDocs = false;
        this.docsBehind = 0;
        break;
      }
      case 'look': {
        const e = b.value;
        const pose = poseOf(e.look?.pose);
        if (!pose || !e.look || useFrameHold.getState().held) break;
        const req: LookRequest = {
          id: Number(e.id),
          from: e.from,
          fromName: e.fromName,
          pose,
          point: e.look.hasPoint && e.look.point ? v3(e.look.point) : null,
          note: e.look.note,
          follow: e.look.follow,
          at: Date.now(),
        };
        st.patch({ looks: [...st.looks.slice(-4), req] });
        break;
      }
      case 'follow': {
        // A request, never forced: "enforce" from an older viewer is asked about as well.
        const mode = FOLLOW_NAME[b.value.mode] ?? 'off';
        const leader = b.value.leader;
        if (mode === 'off' || leader === 0) {
          st.patch({ follow: { mode: 'off', leader: 0 }, followAsk: null, followAnswered: null, ...(st.followSource === 'session' ? { followPeer: null, followSource: null } : {}) });
        } else {
          // The same request again (a reconnect) is not asked twice; a stop is never undone by it.
          const ask = leader !== st.me && st.followAnswered !== leader && st.followPeer !== leader;
          st.patch({ follow: { mode: 'follow', leader }, followAsk: ask ? leader : null });
        }
        break;
      }
      case 'view': {
        const said = VIEW_NAME[b.value.kind];
        if (!said || b.value.from === st.me || useFrameHold.getState().held) break;
        // What was too big for one message comes in pieces (`viewParts.ts`): read once whole, by what it is then.
        const whole = this.view.whole(b.value.from, said, b.value.json);
        if (!whole) break;
        const { kind } = whole;
        const v = { from: b.value.from, fromName: b.value.fromName, json: whole.json };
        const at = Number(b.value.at);
        if (kind === 'state') {
          if (st.peek === v.from) {
            this.view.takeState(v.from, v.json, at, false, true);
            try {
              const o = JSON.parse(v.json) as { data?: unknown; st?: unknown };
              const d = o.data;
              if (o.st !== 1) st.patch({ peekData: typeof d === 'string' ? d.slice(0, 200) : '' });
            } catch {
              /* no name */
            }
          } else if (this.awaiting === v.from && st.sync.on && st.peek === null) {
            this.awaiting = null;
            this.view.takeState(v.from, v.json, at, !this.resyncing);
            this.resyncing = false;
            this.view.resynced();
          }
          break;
        }
        if (kind === 'release') {
          if (st.followPeer === v.from && st.followSource !== 'peek') {
            st.patch({ followPeer: null, followSource: null, notice: 'released' });
            if (st.follow.leader === v.from) st.patch({ followAnswered: v.from });
          }
          break;
        }
        if (kind === 'ask') {
          if (st.peek !== null) break;
          const name = st.members.find((m) => m.id === v.from)?.name ?? v.fromName;
          st.patch({ syncAsks: [...st.syncAsks.filter((a) => a.from !== v.from).slice(-3), { id: ++this.askSeq, from: v.from, fromName: name, json: v.json, at }] });
          break;
        }
        // A figure dragged on the tactics board, as it moves (not a view change).
        // The host's live game, and a member asking for rows it lacks.
        if (kind === 'clock' && receiveLiveFeed(v.from, v.json, this.view.hostId())) break;
        if (kind === 'want' && receiveLiveAsk(v.from, v.json, st.role === 'host')) break;
        if (kind === 'clock' && (receiveBoardLive(v.from, v.json) || receiveMarkLive(v.from, v.json) || receiveMeasureLive(v.from, v.json) || receiveFollowLive(v.from, v.json) || receiveGlobeLive(v.from, v.json))) break;
        // A round's end this page has not drawn yet comes before what others said after it.
        this.passRound();
        this.view.receive(v.from, kind, v.json, at);
        break;
      }
      case 'ack': {
        const a = b.value;
        const p = this.acks.get(a.rid);
        this.acks.delete(a.rid);
        if (!p) {
          if (a.code !== Err.OK && a.rid === 0) st.patch({ notice: errKey(a.code), noticeFor: 'something sent without asking for an answer' });
          break;
        }
        if (p.kind === 'batch') {
          if (a.code === Err.RATE_LIMITED) {
            // Not refused, only early: again in a moment.
            window.setTimeout(() => this.enqueue(p.batch), Math.max(100, a.retryMs));
          } else if (a.code !== Err.OK) {
            // Refused whole: it falls away. (Refused in part, the part let through has come back numbered already.)
            this.sync?.refused(p.batch.id);
            st.patch({ notice: errKey(a.code), noticeFor: `an edit of ${p.batch.doc}` });
          } else this.sync?.acked(p.batch.id);
          st.patch({ pending: this.sync?.pendingCount() ?? 0 });
        } else if (a.code !== Err.OK) {
          st.patch({ notice: errKey(a.code), noticeFor: p.what, retryMs: a.retryMs });
          // A seat refused (the sides are locked, no mission maker view for this member): not asked for again.
          if (p.what === 'seat') st.patch({ wantSeat: null });
        }
        break;
      }
      case 'info': {
        const i = b.value;
        st.patch({
          info: {
            name: i.name,
            waitingRoom: i.waitingRoom,
            passwordSet: i.passwordSet,
            tls: i.tls,
            exposed: i.exposed,
            maxClients: i.maxClients,
            // A host that unloaded its data says so with an empty one (`session/unload.ts`): none.
            dataset: i.dataset && (i.dataset.hash || i.dataset.name)
              ? { name: i.dataset.name, hash: i.dataset.hash, size: Number(i.dataset.size), levelName: i.dataset.levelName, levelHash: i.dataset.levelHash, published: i.dataset.published }
              : null,
          },
        });
        break;
      }
      case 'waitingList':
        st.patch({ waiting: b.value.waiting.map((w) => ({ id: w.id, name: w.name, since: Number(w.since) })) });
        break;
      case 'bans':
        st.patch({ bans: b.value.bans.map((x) => ({ id: Number(x.id), name: x.name, until: Number(x.until) })) });
        break;
      case 'invites':
        st.patch({
          invites: b.value.invites.map((x) => ({ id: Number(x.id), token: '', role: ROLE_NAME[x.role] ?? 'viewer', expires: Number(x.expires), uses: x.uses, label: x.label })),
        });
        break;
      case 'invite': {
        const x = b.value;
        st.patch({ lastInvite: { id: Number(x.id), token: x.token, role: ROLE_NAME[x.role] ?? 'viewer', expires: Number(x.expires), uses: x.uses, label: x.label } });
        break;
      }
      case 'challenge':
        void this.hello(b.value.nonce);
        break;
      case 'notice':
        // TOKEN_ROTATED needs nothing here: the welcome before it carried the new token.
        if (b.value.kind === NoticeKind.TOKEN_ROTATED) break;
        st.patch({ notice: b.value.kind === NoticeKind.LOGIN_FLOOD ? 'loginFlood' : b.value.kind === NoticeKind.STATE_REPLACED ? 'stateReplaced' : b.value.kind === NoticeKind.YOU_CHANGED ? 'youChanged' : null });
        break;
      case 'pong': {
        this.clock.sample(Number(b.value.serverMs), b.value.t, performance.now());
        break;
      }
    }
  }

  // ------------------------------------------------------------ actions

  lookHere(opts: { to?: number[]; note?: string; follow?: boolean; point?: { x: number; y: number; z: number } | null }): void {
    const e = this.engine;
    if (!e) return;
    const pose = capturePose(e);
    this.request(
      {
        case: 'look',
        value: { to: opts.to ?? [], pose: poseMsg(pose), hasPoint: !!opts.point, ...(opts.point ? { point: v3(opts.point) } : {}), note: opts.note ?? '', follow: !!opts.follow },
      },
      'look',
    );
  }

  setFollow(mode: FollowModeName, leader = 0): void {
    // Nobody is forced: what used to lock cameras is a request like the other.
    this.request({ case: 'follow', value: { mode: FOLLOW_NUM[mode === 'enforce' ? 'follow' : mode], leader } }, 'follow');
  }

  /** Follows member `id`'s camera (null stops); `source` says why. */
  followMember(id: number | null, source: 'session' | 'peer' = 'peer'): void {
    const st = useSessionStore.getState();
    if (st.peek !== null) this.endPeek();
    // Stopping the camera that full sync moves turns that part of sync off (the panel shows it).
    if (st.followSource === 'sync' && st.followPeer !== id) this.setSync({ camera: false });
    // What the follow set (the leader's unit or car followed here) goes with it: the camera stays where it is, free.
    if (st.followPeer !== id) releaseMirror();
    if (id === null) {
      // Stopping the session's "follow me" is an answer to it: it is not asked again.
      st.patch({ followPeer: null, followSource: null, ...(st.followSource === 'session' ? { followAnswered: st.follow.leader } : {}) });
    } else st.patch({ followPeer: id, followSource: source, followAsk: null, ...(source === 'session' ? { followAnswered: id } : {}) });
  }

  /**
   * This viewer takes its camera back, whatever followed (a "follow me" taken, a member chosen, full sync's camera,
   * looking through someone's eyes): the follow lets go, the camera stays where it is. Looking through someone's
   * eyes keeps their view (filters, mode) until "Back to my view"; only the camera is this viewer's again.
   * Any camera input, "Free camera" and Esc come here (`followFree.ts`). True when something was followed.
   */
  freeCamera(): boolean {
    const st = useSessionStore.getState();
    if (st.followPeer === null) return false;
    if (st.peek !== null && st.followSource === 'peek') {
      releaseMirror();
      st.patch({ followPeer: null, followSource: null, notice: 'followFreed' });
      return true;
    }
    this.followMember(null);
    useSessionStore.getState().patch({ notice: 'followFreed' });
    return true;
  }

  /** The session's "follow me" answered. */
  answerFollow(yes: boolean): void {
    const st = useSessionStore.getState();
    const leader = st.followAsk;
    if (leader === null) return;
    if (yes) this.followMember(leader, 'session');
    else st.patch({ followAsk: null, followAnswered: leader });
  }

  /** Everyone following this viewer stops (and the session's "follow me", if it was this viewer's). */
  releaseFollowers(): void {
    const st = useSessionStore.getState();
    if (st.follow.mode !== 'off' && st.follow.leader === st.me) this.setFollow('off');
    this.send({ case: 'view', value: { kind: ViewKind.VIEW_RELEASE, json: '{}', to: [] } });
  }

  // ------------------------------------------------------------ view sync

  /** Keeps this viewer's view in sync with everyone's, or not; turned on, it takes the session's view. */
  setSync(p: { on?: boolean; own?: string[]; ask?: boolean; camera?: boolean }): void {
    const st = useSessionStore.getState();
    const sync = { ...st.sync, ...('on' in p ? { on: p.on! } : {}), ...('own' in p ? { own: [...new Set(p.own)] } : {}), ...('ask' in p ? { ask: p.ask! } : {}), ...('camera' in p ? { camera: p.camera! } : {}) };
    // A part back in sync takes the session's view of it.
    const back = st.sync.own.some((w) => !sync.own.includes(w));
    st.patch({ sync });
    if ((!sync.on || !sync.camera) && st.followSource === 'sync') st.patch({ followPeer: null, followSource: null });
    this.view.enabled = sync.on;
    this.ownParts(sync);
    if (p.on === false && this.view.pending) this.view.answer(false);
    if ((p.on === true || (back && sync.on)) && st.state === 'joined' && st.role !== 'host') this.wantState = true;
  }

  /** The parts kept to this viewer (words) as slice keys, and whether others' changes to them are asked about. */
  private ownParts(sync: { own: string[]; ask: boolean }): void {
    this.view.own.clear();
    for (const [key, word] of Object.entries(SLICE_WORDS)) if (sync.own.includes(word)) this.view.own.add(key);
    this.view.askOwn = sync.ask;
    // Nothing kept any more, or no questions: nothing waits for an answer.
    if (this.view.pending && (!sync.ask || !Object.keys(this.view.pending.slices).some((k) => this.view.own.has(k)))) this.view.answer(false);
  }

  /** The waiting changes to parts kept to itself: 'take', 'ignore', or 'never' (ignore, and do not ask again). */
  answerSync(a: 'take' | 'ignore' | 'never'): void {
    this.view.answer(a === 'take');
    if (a === 'never') this.setSync({ ask: false });
  }

  /** "Switch to my view" for the members named (everyone when none are). */
  askSync(to: number[] = []): void {
    this.view.ask(to);
  }

  /** A "switch to my view" answered. */
  answerAsk(id: number, take: boolean): void {
    const st = useSessionStore.getState();
    const a = st.syncAsks.find((x) => x.id === id);
    st.patch({ syncAsks: st.syncAsks.filter((x) => x.id !== id) });
    if (a && take) {
      if (st.peek !== null) this.endPeek();
      this.view.takeState(a.from, a.json, a.at, true, true);
    }
  }

  /** Back to the view before the last change from someone else. */
  syncBack(): void {
    if (useSessionStore.getState().peek !== null) this.endPeek();
    else this.view.back();
    useSessionStore.getState().patch({ syncApplied: null, syncBack: this.view.canGoBack() });
  }

  /** Looks through member `id`'s eyes for a while: their camera, view and data; `endPeek` comes back. */
  peek(id: number): void {
    const st = useSessionStore.getState();
    if (st.peek === id) return;
    if (st.peek !== null) this.endPeek();
    const e = this.engine;
    this.peekPose = e ? capturePose(e) : null;
    this.view.startPeek(id);
    st.patch({ peek: id, peekData: '', followPeer: id, followSource: 'peek', syncApplied: null });
  }

  endPeek(): void {
    const st = useSessionStore.getState();
    if (st.peek === null) return;
    this.view.endPeek();
    if (st.followSource === 'peek') releaseMirror();
    st.patch({ peek: null, peekData: '', ...(st.followSource === 'peek' ? { followPeer: null, followSource: null } : {}), syncBack: this.view.canGoBack() });
    const e = this.engine;
    const pose = this.peekPose;
    this.peekPose = null;
    if (e && pose) e.setCameraPose(pose.position, pose.forward);
  }

  admin(kind: 'mute' | 'unmute' | 'kick' | 'ban' | 'unban' | 'setRole' | 'admit' | 'deny' | 'revokeInvite', target: number, extra: { durationMs?: number; role?: SessionRole; ref?: number } = {}): void {
    const k = {
      mute: AdminKind.MUTE,
      unmute: AdminKind.UNMUTE,
      kick: AdminKind.KICK,
      ban: AdminKind.BAN,
      unban: AdminKind.UNBAN,
      setRole: AdminKind.SET_ROLE,
      admit: AdminKind.ADMIT,
      deny: AdminKind.DENY,
      revokeInvite: AdminKind.REVOKE_INVITE,
    }[kind];
    this.request(
      {
        case: 'admin',
        value: { kind: k, target, durationMs: BigInt(Math.round(extra.durationMs ?? 0)), role: extra.role ? ROLE_NUM[extra.role] : Role.ROLE_UNSPECIFIED, refId: BigInt(extra.ref ?? 0) },
      },
      kind,
    );
  }

  invite(role: SessionRole, uses: number, ttlMs: number, label: string): void {
    this.request({ case: 'invite', value: { role: ROLE_NUM[role], uses, ttlMs: BigInt(ttlMs), label } }, 'invite');
  }

  settings(p: { waitingRoom?: boolean; password?: string; clearPassword?: boolean; name?: string }): void {
    this.request(
      {
        case: 'settings',
        value: { ...(p.waitingRoom !== undefined ? { waitingRoom: p.waitingRoom } : {}), password: p.password ?? '', clearPassword: !!p.clearPassword, sessionName: p.name ?? '' },
      },
      'settings',
    );
  }

  dataset(d: { name: string; hash: string; size: number; levelName?: string; levelHash?: string; published?: boolean }): void {
    this.request(
      { case: 'dataset', value: { name: d.name, hash: d.hash, size: BigInt(d.size), levelName: d.levelName ?? '', levelHash: d.levelHash ?? '', published: !!d.published } },
      'dataset',
    );
  }

  /** A reloaded tab takes its place in the session up again (kept for ten minutes); whether it does. */
  rejoinAfterReload(): boolean {
    const kept = keptPlace();
    if (!kept) {
      keepPlace(null);
      return false;
    }
    const opts = { name: kept.name, resume: kept.resume, ...(kept.invite ? { invite: kept.invite } : {}) };
    const invoke = kept.remote ? appInvoke() : null;
    if (!kept.remote || !invoke) {
      this.join({ url: kept.url, ...opts });
      return true;
    }
    // The app's bridge to that machine went with the last run: made again (the same certificate only), then the place taken up.
    const remote = kept.remote;
    useSessionStore.getState().patch({ state: 'connecting', error: null });
    void invoke('session_bridge', { url: remote.url, fingerprint: remote.fp })
      .then((r) => {
        const b = JSON.parse(String(r)) as { url: string };
        this.join({ url: b.url, remote, ...opts });
      })
      .catch(() => useSessionStore.getState().patch({ state: 'closed', error: 'unreachable' }));
    return true;
  }

  /** The host's token, for the host's own HTTP calls (saving, opening a session file, publishing). */
  hostToken(): string {
    return this.opts?.hostToken ?? '';
  }

  /** This member's token, for fetching published files. */
  token(): string {
    return this.resume;
  }

  serverUrl(): string | undefined {
    return this.opts?.url;
  }
}

export const session = new SessionClient();

// For the multi-client smoke test and the console.
declare global {
  interface Window {
    __heat3dSession?: { client: SessionClient; store: typeof useSessionStore; presence: typeof presence; marks: typeof useMarks };
  }
}
if (typeof window !== 'undefined') window.__heat3dSession = { client: session, store: useSessionStore, presence, marks: useMarks };
