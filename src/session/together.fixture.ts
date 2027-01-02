/**
 * Several whole viewers in one test process, in one session, over a bad line: each has its own copy of the program's
 * modules (its own stores, its own `SessionClient`, its own clock in the engine), joined through a stand-in for the
 * session server that keeps to the real one's rules (`native/crates/session/src/session.rs`, `limits.rs`): 48 KiB of
 * JSON a view message, 64 KiB a message or the line is cut, ten view messages a second, a viewer changes nobody's view.
 *
 * Everything runs on the test's made-up time (`vi.useFakeTimers`), so minutes of a session take a second and come out
 * the same each time. The line does what TCP over the internet does: delay, jitter, a lost packet sent again after a
 * timeout with everything behind it waiting, a line that drops.
 */

import { vi } from 'vitest';
import { create as msg, fromBinary, toBinary } from '@bufbuild/protobuf';
import { ClientMsgSchema, Err, OpKind, Role, ServerMsgSchema, ViewKind, type Batch, type ClientMsg, type ServerMsg } from './proto/heat3d/session/v1/session_pb';
import type { ClockAnchor } from './viewSync';
import type { Dataset } from '../state/types';

export interface Line {
  /** One way, ms. */
  delay: number;
  jitter: number;
  /** The chance a message is lost and sent again `rto` ms later. */
  loss: number;
  rto?: number;
}

export const VIEW_JSON_BYTES = 48 * 1024;
const MESSAGE_BYTES = 64 * 1024;
const bytesOf = (s: string) => new TextEncoder().encode(s).length;

type Body = Parameters<typeof msg<typeof ServerMsgSchema>>[1];

/** The line's two ends in the test's time. */
class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static relay: Relay | null = null;
  /** Whose viewer opens the next sockets (set round each viewer's own work). */
  readyState = 0;
  binaryType = 'arraybuffer';
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  id = 0;
  private due = { up: 0, down: 0 };
  constructor(readonly url: string) {
    const r = FakeSocket.relay!;
    r.sockets.add(this);
    this.later('down', () => {
      if (r.downUntil > Date.now()) return this.drop();
      this.readyState = 1;
      this.onopen?.();
      this.toPage({ body: { case: 'challenge', value: { nonce: new Uint8Array(32) } } });
    });
  }
  later(way: 'up' | 'down', f: () => void): void {
    const l = FakeSocket.relay!.lineOf(this.url);
    const lost = FakeSocket.relay!.rand() < l.loss ? (l.rto ?? 220) * (1 + FakeSocket.relay!.rand()) : 0;
    const at = Math.max(this.due[way], Date.now() + Math.max(0, l.delay + (FakeSocket.relay!.rand() * 2 - 1) * l.jitter + lost));
    this.due[way] = at;
    setTimeout(f, at - Date.now());
  }
  send(data: Uint8Array): void {
    const copy = data.slice();
    this.later('up', () => this.readyState === 1 && FakeSocket.relay!.receive(this, copy));
  }
  toPage(body: Body): void {
    const bin = toBinary(ServerMsgSchema, msg(ServerMsgSchema, body));
    FakeSocket.relay!.sent(this, bin.length, body);
    this.later('down', () => this.readyState === 1 && this.onmessage?.({ data: bin.slice().buffer as ArrayBuffer }));
  }
  /** The line cut, from either end. */
  drop(code = 1006, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    FakeSocket.relay!.gone(this);
    setTimeout(() => this.onclose?.({ code, reason }), 0);
  }
  close(): void {
    this.drop(1000);
  }
}

interface Seat {
  id: number;
  name: string;
  role: Role;
  resume: string;
  socket: FakeSocket | null;
  budget: { left: number; at: number };
}

interface Doc {
  meta: Record<string, unknown>;
  colls: Record<string, Record<string, unknown>[]>;
}

/** The stand-in server. */
export class Relay {
  sockets = new Set<FakeSocket>();
  seats: Seat[] = [];
  docs = new Map<string, Doc>();
  log: { seq: number; author: number; batch: Batch }[] = [];
  seq = 0;
  downUntil = 0;
  /** What was refused, and why: a test expects none. */
  refused: string[] = [];
  /** Bytes the host sent up, by what it was. */
  up = new Map<number, Record<string, { n: number; bytes: number }>>();
  private seed: number;
  constructor(
    readonly line: Line,
    seed = 7,
  ) {
    this.seed = seed;
  }
  rand(): number {
    return (this.seed = (this.seed * 16807) % 2147483647) / 2147483647;
  }
  /** The host's page talks to a server on its own computer; the members come over the internet. */
  lineOf(url: string): Line {
    return url.includes('host.test') ? { delay: 1, jitter: 0, loss: 0 } : this.line;
  }
  sent(_s: FakeSocket, _n: number, _b: Body): void {}
  private seatOf(s: FakeSocket): Seat | undefined {
    return this.seats.find((x) => x.socket === s);
  }
  gone(s: FakeSocket): void {
    this.sockets.delete(s);
    const seat = this.seatOf(s);
    if (!seat) return;
    seat.socket = null;
    this.roster();
  }
  private roster(): void {
    const members = this.seats.map((x) => ({ id: x.id, name: x.name, role: x.role, connected: !!x.socket, frame: 'right' }));
    for (const x of this.seats) x.socket?.toPage({ body: { case: 'roster', value: { members } } });
  }
  /** Every member's line cut for `ms`; `who`: only that member's. */
  cut(ms: number, who?: number): void {
    if (who === undefined) this.downUntil = Date.now() + ms;
    for (const x of this.seats) if (x.socket && (who === undefined ? x.role !== Role.HOST : x.id === who)) x.socket.drop();
  }
  receive(s: FakeSocket, bin: Uint8Array): void {
    if (bin.length > MESSAGE_BYTES) {
      this.refused.push(`message of ${bin.length} bytes: line cut`);
      s.drop(1009, 'too big');
      return;
    }
    const m: ClientMsg = fromBinary(ClientMsgSchema, bin);
    const b = m.body;
    if (b.case === 'hello') return this.hello(s, b.value);
    const me = this.seatOf(s);
    if (!me) return;
    const up = this.up.get(me.id) ?? {};
    this.up.set(me.id, up);
    const what = b.case === 'view' ? `view:${ViewKind[b.value.kind]}` : (b.case ?? '?');
    const c = (up[what] ??= { n: 0, bytes: 0 });
    c.n++;
    c.bytes += bin.length;
    const ack = (code: Err) => {
      if (code !== Err.OK) this.refused.push(`${me.name} ${what}: ${Err[code]}`);
      if (code !== Err.OK || m.rid) s.toPage({ body: { case: 'ack', value: { rid: m.rid, code } } });
    };
    switch (b.case) {
      case 'ping':
        s.toPage({ body: { case: 'pong', value: { t: b.value.t, serverMs: BigInt(Date.now()) } } });
        return;
      case 'presence':
        for (const x of this.seats) if (x !== me) x.socket?.toPage({ body: { case: 'presence', value: { items: [{ member: me.id, presence: b.value }] } } });
        return;
      case 'view': {
        const v = b.value;
        if (bytesOf(v.json) > VIEW_JSON_BYTES) return ack(Err.INVALID);
        const now = Date.now();
        me.budget.left = Math.min(30, me.budget.left + ((now - me.budget.at) / 1000) * 10);
        me.budget.at = now;
        if (me.budget.left < 1) return ack(Err.RATE_LIMITED);
        me.budget.left--;
        if (me.role === Role.VIEWER && (v.kind === ViewKind.VIEW_CHANGE || (v.kind === ViewKind.VIEW_CLOCK && !/"k":"(meas|cam)"/.test(v.json)))) return ack(Err.OK);
        for (const x of this.seats)
          if (x !== me && (!v.to.length || v.to.includes(x.id))) x.socket?.toPage({ body: { case: 'view', value: { from: me.id, fromName: me.name, kind: v.kind, json: v.json, at: BigInt(now) } } });
        return ack(Err.OK);
      }
      case 'batch': {
        // Sent again after a cut: applied once, as the server does.
        if (this.log.some((o) => o.batch.id === b.value.id)) return ack(Err.OK);
        this.apply(b.value);
        this.log.push({ seq: ++this.seq, author: me.id, batch: b.value });
        for (const x of this.seats) x.socket?.toPage({ body: { case: 'op', value: { seq: BigInt(this.seq), author: me.id, authorName: me.name, batch: b.value } } });
        return ack(Err.OK);
      }
      default:
        return ack(Err.OK);
    }
  }
  private hello(s: FakeSocket, h: { name: string; resume: string; hostToken: string; sinceSeq: bigint }): void {
    let seat = this.seats.find((x) => h.resume && x.resume === h.resume);
    if (!seat) {
      const id = this.seats.length + 1;
      seat = { id, name: h.name, role: h.hostToken ? Role.HOST : Role.ELEVATED, resume: `place-${id}`, socket: null, budget: { left: 30, at: Date.now() } };
      this.seats.push(seat);
    }
    seat.socket?.drop();
    seat.socket = s;
    s.toPage({ body: { case: 'welcome', value: { you: seat.id, role: seat.role, resume: seat.resume, seq: BigInt(this.seq) } } });
    const since = Number(h.sinceSeq);
    if (h.resume && since > 0) {
      for (const o of this.log) if (o.seq > since) s.toPage({ body: { case: 'op', value: { seq: BigInt(o.seq), author: o.author, batch: o.batch } } });
    } else {
      s.toPage({ body: { case: 'snapshot', value: { seq: BigInt(this.seq), docs: [...this.docs].map(([doc, d]) => ({ doc, json: JSON.stringify(d) })) } } });
    }
    this.roster();
  }
  private apply(b: Batch): void {
    const d = this.docs.get(b.doc) ?? { meta: {}, colls: {} };
    this.docs.set(b.doc, d);
    for (const o of b.ops) {
      const v = o.json ? (JSON.parse(o.json) as Record<string, unknown>) : {};
      const list = o.kind === OpKind.META ? [] : (d.colls[o.coll] ??= []);
      const i = list.findIndex((e) => e.id === o.id);
      if (o.kind === OpKind.META) {
        Object.assign(d.meta, v);
        for (const k of o.unset) delete d.meta[k];
      } else if (o.kind === OpKind.DEL) {
        if (i >= 0) list.splice(i, 1);
      } else if (o.kind === OpKind.ADD) {
        if (i >= 0) list.splice(i, 1);
        list.splice(o.index ?? list.length, 0, { ...v, id: o.id });
      } else if (i >= 0) {
        list[i] = { ...list[i], ...v };
        for (const k of o.unset) delete list[i][k];
      }
    }
  }
}

/** The engine as far as a session needs one: a camera, and the playhead moved as `Engine.frame` moves it. */
function engineOf(m: Mods) {
  let at = { position: { x: 0, y: 50, z: 0 }, forward: { x: 0, y: -1, z: 0 } };
  const e = {
    live: { playhead: 0 },
    seekShown: -1,
    sessionClock: null as (() => number | null) | null,
    sessionLine: null as (() => number | null) | null,
    raceSessionClock: null as (() => number | null) | null,
    boardSessionClock: null as (() => number | null) | null,
    boardPlayTime: null as number | null,
    glideTarget: null as number | null,
    catchUp: 0,
    measureEnabled: false,
    camera: { orthoHeight: 0 },
    invalidate: () => {},
    viewSize: () => [800, 600],
    cameraPose: () => at,
    setCameraPose: (position: typeof at.position, forward: typeof at.forward) => void (at = { position, forward }),
    frame(dt: number) {
      const s = m.store.useStore.getState();
      const tl = s.timeline;
      if (tl.seekNonce !== e.seekShown) {
        e.seekShown = tl.seekNonce;
        e.live.playhead = tl.playhead;
        e.glideTarget = null;
      }
      const range = () => m.rounds.playedRange(s.dataset, m.store.useStore.getState().mode, m.store.useStore.getState().team.session);
      const [lo, hi] = range();
      if (tl.playing && s.dataset) {
        const c = e.sessionClock?.() ?? null;
        e.live.playhead = c ?? e.live.playhead + dt * tl.speed * (tl.reverse ? -1 : 1);
        const line = c === null ? e.live.playhead : (e.sessionLine?.() ?? c);
        if (m.rounds.roundOn(s.dataset, s.mode, s.team.session) && line > hi) {
          const on = m.rounds.runOutOfRound(s.dataset, s.mode, s.team.session, line, false);
          if (typeof on === 'number') {
            e.live.playhead = on;
            e.seekShown = m.store.useStore.getState().timeline.seekNonce;
            return;
          }
        }
      } else if (e.glideTarget !== null) {
        e.live.playhead += (e.glideTarget - e.live.playhead) * 0.3;
        if (Math.abs(e.glideTarget - e.live.playhead) < 1e-3) {
          e.live.playhead = e.glideTarget;
          e.glideTarget = null;
        }
      }
      e.live.playhead = Math.min(hi, Math.max(lo, e.live.playhead));
    },
  };
  return e;
}

async function modules() {
  const [client, session, store, rounds, roundStore, docs, plan, race, replay, signs, bar, volumes, columns, nearMiss, debrief, marks, place, highlight, roundInfo, ghost, versus, people, laps, subset, notes, origin, units, layers, globe, globeView, globeLive, globeOwn] = await Promise.all([
    import('./client'),
    import('./store'),
    import('../state/store'),
    import('../match/roundPlay'),
    import('../state/roundStore'),
    import('./docs'),
    import('../state/planStore'),
    import('../state/raceStore'),
    import('../state/replayStore'),
    import('../volumes/signs/store'),
    import('../volumes/signs/bar'),
    import('../volumes/store'),
    import('../data/columnStore'),
    import('../state/nearMissStore'),
    import('../state/debriefStore'),
    import('./marks'),
    import('../ui/chartsBar/place'),
    import('../insights/highlight'),
    import('../match/roundInfo'),
    import('../ui/docks/ghost'),
    import('../ui/versus/VersusPanel'),
    import('../ui/peopleMove'),
    import('./lapShare'),
    import('../state/matchSubset'),
    import('../notes/store'),
    import('../state/dataOrigin'),
    import('../globe/unitsStore'),
    import('../globe/layerStore'),
    import('../globe/store'),
    import('../globe/viewShare'),
    import('./globeLive'),
    import('./globeOwn'),
  ]);
  return { client, session, store, rounds, roundStore, docs, plan, race, replay, signs, bar, volumes, columns, nearMiss, debrief, marks, place, highlight, roundInfo, ghost, versus, people, laps, subset, notes, origin, units, layers, globe, globeView, globeLive, globeOwn };
}
type Mods = Awaited<ReturnType<typeof modules>>;

export interface Viewer extends Mods {
  name: string;
  engine: ReturnType<typeof engineOf>;
  /** The playhead drawn at each step while recording (`Together.watch`). */
  seen: number[];
}

export interface Together {
  relay: Relay;
  viewers: Viewer[];
  /** One more viewer in the session, its data loaded; `old`: as an app of before `without` were known; `before`: what they do before they join. */
  add(name: string, opts?: { host?: boolean; data?: Dataset | null; mods?: Mods; without?: Record<string, string[]>; before?: (v: Viewer) => Promise<void> }): Promise<Viewer>;
  /** The session goes on for `ms`. */
  run(ms: number): Promise<void>;
  /** Every viewer's view slices named, as JSON, the first viewer's first. */
  views(key: string, of?: Viewer[]): string[];
  close(): void;
}

const FRAME = 20;

/**
 * An older app: it does not know the slices named with no fields, and reads and says the others without the fields
 * named (as its own `capture` and `shaped` do: a field it does not have is neither sent nor taken).
 */
function olden(v: Viewer, without: Record<string, string[]>): void {
  const view = v.client.session.view as unknown as { env: { slices: () => { key: string; capture: () => unknown; apply: (x: unknown) => void }[] } };
  const all = view.env.slices();
  const strip = (x: unknown, drop: string[]) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).filter(([k]) => !drop.includes(k))) : x);
  const mine = all
    .filter((s) => !(s.key in without) || without[s.key].length)
    .map((s) => (without[s.key] ? { ...s, capture: () => strip(s.capture(), without[s.key]), apply: (x: unknown) => s.apply(strip(x, without[s.key])) } : s));
  view.env.slices = () => mine;
}

export function together(line: Line = { delay: 160, jitter: 80, loss: 0.03 }, seed = 7): Together {
  const relay = new Relay(line, seed);
  FakeSocket.relay = relay;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('CloseEvent', class {});
  vi.stubGlobal('location', { href: 'http://127.0.0.1/' });
  // The page's window: the test's own timers, and events nobody sends.
  const extra: Record<string, unknown> = { addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true, matchMedia: () => ({ matches: false, addEventListener: () => {} }) };
  vi.stubGlobal('window', new Proxy(globalThis, { get: (t, k) => (k in extra ? extra[k as string] : (t as never)[k]), has: (t, k) => k in extra || k in t }));
  const viewers: Viewer[] = [];
  const run = async (ms: number) => {
    for (let t = 0; t < ms; t += FRAME) {
      await vi.advanceTimersByTimeAsync(FRAME);
      // What is really read (a module on demand) takes real time.
      await new Promise((r) => setImmediate(r));
      for (const v of viewers) {
        v.engine.frame(FRAME / 1000);
        v.seen.push(v.engine.live.playhead);
      }
    }
  };
  return {
    relay,
    viewers,
    run,
    async add(name, o = {}) {
      vi.resetModules();
      const mods = o.mods ?? (await modules());
      const v: Viewer = { ...mods, name, engine: engineOf(mods), seen: [] };
      mods.docs.registerBuiltInDocs();
      mods.columns.installColumnDemand(v.store.useStore);
      v.client.session.setEngine(v.engine as never);
      if (o.data) {
        v.origin.noteOrigin(o.data, { kind: 'made' });
        v.store.useStore.getState().setDataset(o.data);
        v.roundInfo.roundPlan(o.data);
      }
      if (o.without) olden(v, o.without);
      await o.before?.(v);
      v.client.session.join({ url: `http://${o.host ? 'host.test' : `${viewers.length}.test`}/`, name, ...(o.host ? { hostToken: 'h' } : { invite: 'i' }) });
      viewers.push(v);
      return v;
    },
    views: (key, of = viewers) => of.map((v) => JSON.stringify(JSON.parse(v.client.session.view.state()).s[key] ?? null)),
    close() {
      for (const v of viewers) v.client.session.leave();
      vi.unstubAllGlobals();
    },
  };
}

/** The line everyone plays from, as a test reads it. */
export type { ClockAnchor };
export type { ServerMsg };
