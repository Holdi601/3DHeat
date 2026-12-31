/**
 * The host's live game for the session's members: what the host watches live (`live/live.ts`) is watched by
 * everyone in the session, a moment later, as smoothly as on the host's screen.
 *
 * Once the host said Yes to it, its rows go as they came from its Watcher, a few times a second, deflated (`live/pack.ts`), in view
 * messages of their own key (`clock`, `k: 'live'`; passed on by the server, never kept), within the line's budget
 * (`RATE`, `BYTES_RATE`: the server's limits for one member's view messages and bytes, with room for the rest).
 * Every few seconds the host says which session it is and how far it got (`k: 'livi'`). A member builds the
 * same table from the same rows and so the same dataset (`live.test.ts`), and plays on the session's line: the
 * host's playhead, which runs far enough behind the live edge for the rows to reach everyone first
 * (`liveTuning.relayMs`).
 *
 * Rows a member lacks (it joined late, a packet was refused or lost on a dropped line) it asks for (`want`,
 * `k: 'livw'`, with the rows it has): the host sends them again from the packets it kept since its last snapshot,
 * or, further back, the table itself as it stands (`LiveTable.snapshot`, gzipped, published by its hash as
 * shared data is), and the packets since. Members never send rows.
 */

import { mayGoOut, nothingOut } from './goesOut';
import { shareTurn } from './shareTurn';
import { feedPacked, hostSession, liveTuning, packRows, restoreInto, snapshotOf, endSession, gaps, stopRelay, useLive } from '../live/live';
import type { Packet } from '../live/pack';
import type { LiveSessionInfo } from '../live/protocol';
import { parseSession } from '../live/protocol';

/** Characters of a packet's deflated rows at most (a view message is at most 48 KiB with what wraps it). */
export const PACKET_MAX = 40_000;
/** Rows are packed at most this often, ms. */
const PACK_MS = 250;
/** Live messages a second at most, and at once (the server takes ten view messages a second, all kinds). */
const RATE = 6;
const BURST = 12;
/** Bytes a second of live messages at most, and at once (the server takes 256 KiB a second, all messages). */
const BYTES_RATE = 150_000;
const BYTES_BURST = 400_000;
/** The host says where it is this often, ms. */
const INFO_MS = 3000;
/** Packets kept for resending since the last snapshot, bytes at most. */
const LOG_MAX = 3_000_000;
/** A new snapshot at most this often, ms. */
const SNAP_MS = 10_000;
/** A member asks again for the same rows after this long, ms. */
const ASK_MS = 3000;
/**
 * A member's rows are sent again as packets only up to this many (or bytes): the host's view messages are a few a
 * second for everyone, so a late joiner or a member back from a dropped line would wait minutes (and a queue that
 * long is cut, and asked for again, for ever). More than that comes from a snapshot (fetched over HTTP).
 */
export const RESEND_PACKETS = 12;
export const RESEND_BYTES = 200_000;
/** The host's playhead runs this much further behind while members watch, ms. */
export const RELAY_MS = 1500;

type Send = (json: string, to?: number[]) => void;
type Want = (json: string, to: number) => void;

interface Snap {
  h: string;
  b: number;
  n: number;
}

/** A token bucket: `rate` a second, `burst` at once. */
class Bucket {
  private level: number;
  private at = 0;
  constructor(
    private readonly rate: number,
    private readonly burst: number,
  ) {
    this.level = burst;
  }
  can(n: number, now: number): boolean {
    this.level = Math.min(this.burst, this.level + ((now - this.at) / 1000) * this.rate);
    this.at = now;
    return this.level >= n || (n > this.burst && this.level >= this.burst);
  }
  take(n: number): void {
    this.level -= n;
  }
}

// ---------------------------------------------------------------- the host

interface Relay {
  sid: string;
  info: LiveSessionInfo;
  snap: Snap | null;
  snapAt: number;
  snapping: boolean;
  /** The session it is for (`shareTurn.ts`). */
  turn: number;
  /** Packets since the snapshot, for resending; their bytes. */
  log: Packet[];
  logBytes: number;
  /** The first row the log holds (rows before it need a snapshot). */
  logFrom: number;
  packing: boolean;
  packedAt: number;
  infoAt: number;
  /** Members who asked for rows from before the log: answered once a snapshot is made. */
  waitingSnap: Map<number, { n: number; u: number }>;
}

let relay: Relay | null = null;
/** What is to be sent, in order: to everyone (`to` empty) or to one member. */
const out: { json: string; to: number[] }[] = [];
const msgs = new Bucket(RATE, BURST);
const bytes = new Bucket(BYTES_RATE, BYTES_BURST);

/** What the host passed on (for the smoke and the panel): packets, bytes, resends, snapshots. */
export const liveFeedStats = { packets: 0, bytes: 0, resent: 0, snapshots: 0, asks: 0, dropped: 0 };

const liveMsg = (sid: string, p: Packet) => JSON.stringify({ k: 'live', s: sid, f: p.from, t: p.to, z: p.z });

function info(r: Relay, ended = false): string {
  const s = useLive.getState().sessions[r.sid];
  return JSON.stringify({ k: 'livi', s: r.sid, i: r.info, n: s?.received ?? 0, ...(r.snap ? { snap: r.snap } : {}), ...(ended ? { e: 1 } : {}) });
}

async function publishSnapshot(r: Relay, first: boolean): Promise<void> {
  if (r.snapping) return;
  r.snapping = true;
  try {
    const { bytes: b, received } = await snapshotOf(r.sid, first);
    if (relay !== r || !b.byteLength) return;
    const { publishBlob } = await import('./dataShare');
    const got = await publishBlob(new Blob([b]), `live-${r.sid}.h3live`, r.turn);
    if (relay !== r) return;
    r.snap = { h: got.hash, b: got.size, n: received };
    r.snapAt = performance.now();
    liveFeedStats.snapshots++;
    // Packets wholly before it are not needed again.
    r.log = r.log.filter((p) => p.to > received);
    r.logBytes = r.log.reduce((n, p) => n + p.z.length, 0);
    r.logFrom = first ? received : Math.min(received, ...r.log.map((p) => p.from));
    for (const [m, w] of r.waitingSnap) answer(r, m, w.n, w.u);
    r.waitingSnap.clear();
    out.push({ json: info(r), to: [] });
  } catch {
    // Not published (the server is gone, refused): asked for again, made again.
  } finally {
    r.snapping = false;
  }
}

/** The packets of `log` a member with rows up to `n` lacks, before `upTo`: how many, and their bytes. */
function resendCost(log: readonly Packet[], n: number, upTo: number): { packets: number; bytes: number } {
  let packets = 0;
  let bytes = 0;
  for (const p of log) {
    if (p.to <= n || p.from >= upTo) continue;
    packets++;
    bytes += p.z.length;
  }
  return { packets, bytes };
}

const cheap = (c: { packets: number; bytes: number }) => c.packets <= RESEND_PACKETS && c.bytes <= RESEND_BYTES;

/**
 * How a member with rows up to `n` (and rows kept from `upTo` on) gets what it lacks (pure: tested):
 * `packets` from `from` (the log's packets after it), `snapshot` (the one there is, then the packets after it), or
 * `newSnapshot` (none, or the one there is too old for the packets after it to be few).
 */
export function resendPlan(
  log: readonly Packet[],
  logFrom: number,
  snapN: number | null,
  n: number,
  upTo = Infinity,
): { kind: 'packets' | 'snapshot'; from: number } | { kind: 'newSnapshot' } {
  if (snapN === null) return { kind: 'newSnapshot' };
  if (n >= logFrom && cheap(resendCost(log, n, upTo))) return { kind: 'packets', from: n };
  // From the snapshot, the rows kept ahead are not kept any more: everything after it.
  if (snapN > n && snapN >= logFrom && cheap(resendCost(log, snapN, Infinity))) return { kind: 'snapshot', from: snapN };
  return { kind: 'newSnapshot' };
}

/** A member has rows up to `n`: what it lacks, sent to it alone (what was still queued for it goes: sent anew). */
function answer(r: Relay, member: number, n: number, upTo = Infinity): void {
  if (!r.snap) return;
  for (let i = out.length - 1; i >= 0; i--) if (out[i].to.length === 1 && out[i].to[0] === member) out.splice(i, 1);
  const plan = resendPlan(r.log, r.logFrom, r.snap.n, n, upTo);
  if (plan.kind === 'newSnapshot') {
    // Only after a snapshot was just made: the rest comes as packets, cut by the queue's budget if it must.
    if (n < r.snap.n) out.push({ json: info(r), to: [member] });
    n = Math.max(n, r.snap.n);
  } else if (plan.kind === 'snapshot') {
    out.push({ json: info(r), to: [member] });
    n = plan.from;
    upTo = Infinity;
  }
  for (const p of r.log) {
    if (p.to <= n || p.from >= upTo) continue;
    out.push({ json: liveMsg(r.sid, p), to: [member] });
    liveFeedStats.resent++;
  }
}

/** A member asks for rows (`want`, `k: 'livw'`): true when it was such an ask. */
export function receiveLiveAsk(from: number, json: string, isHost: boolean): boolean {
  if (!json.startsWith('{"k":"livw"')) return false;
  const r = relay;
  if (!isHost || !r) return true;
  let m: { s?: unknown; n?: unknown; u?: unknown };
  try {
    m = JSON.parse(json) as typeof m;
  } catch {
    return true;
  }
  if (m.s !== r.sid || typeof m.n !== 'number' || !Number.isFinite(m.n) || m.n < 0) return true;
  liveFeedStats.asks++;
  const n = m.n;
  const upTo = typeof m.u === 'number' && m.u > n ? m.u : Infinity;
  // From before the log, or more than a few packets back and the snapshot too old to help: a new snapshot, then
  // the packets since.
  if (resendPlan(r.log, r.logFrom, r.snap?.n ?? null, n, upTo).kind === 'newSnapshot') {
    r.waitingSnap.set(from, { n, u: Infinity });
    if (!r.snapping && performance.now() - r.snapAt >= SNAP_MS) void publishSnapshot(r, false);
    return true;
  }
  answer(r, from, n, upTo);
  return true;
}

function hostTick(now: number, members: number): void {
  const st = useLive.getState();
  // Only once the host said the others may see it (`goesOut.ts`).
  const own = members > 0 && !st.fromHost ? st.watching : null;
  const sid = own && mayGoOut({ kind: 'live', key: `live|${own}`, n: 1 }) ? own : null;
  if (!own) nothingOut('live');
  if (relay && relay.sid !== sid) {
    // Stopped (or another session): the members keep what they saw, as a replay.
    out.push({ json: info(relay, true), to: [] });
    relay = null;
    liveTuning.relayMs = 0;
    stopRelay();
  }
  if (!sid) return;
  const s = st.sessions[sid];
  if (!s) return;
  if (!relay) {
    relay = { sid, info: s.info, snap: null, snapAt: -Infinity, snapping: false, turn: shareTurn(), log: [], logBytes: 0, logFrom: 0, packing: false, packedAt: 0, infoAt: 0, waitingSnap: new Map() };
    liveTuning.relayMs = RELAY_MS;
    void publishSnapshot(relay, true);
  }
  const r = relay;
  r.info = s.info;
  if (s.ended) return;
  if (r.snap && !r.packing && now - r.packedAt >= PACK_MS) {
    r.packing = true;
    r.packedAt = now;
    void packRows(PACKET_MAX)
      .then((packets) => {
        if (relay !== r) return;
        for (const p of packets) {
          out.push({ json: liveMsg(r.sid, p), to: [] });
          r.log.push(p);
          r.logBytes += p.z.length;
        }
        // The log kept small: older rows come from a snapshot.
        while (r.logBytes > LOG_MAX && r.log.length > 1) {
          const gone = r.log.shift()!;
          r.logBytes -= gone.z.length;
          r.logFrom = r.log[0].from;
        }
      })
      .finally(() => {
        r.packing = false;
      });
  }
  // Members waiting for a snapshot that could not be made yet (one was made a moment ago): made now.
  if (r.waitingSnap.size && !r.snapping && now - r.snapAt >= SNAP_MS) void publishSnapshot(r, false);
  if (now - r.infoAt >= INFO_MS && r.snap) {
    r.infoAt = now;
    out.push({ json: info(r), to: [] });
  }
}

/** The queue sent within the budget; a queue that cannot drain (a very busy game) is cut, the members ask again. */
function drain(now: number, send: Send): void {
  while (out.length) {
    const m = out[0];
    if (!msgs.can(1, now) || !bytes.can(m.json.length, now)) break;
    msgs.take(1);
    bytes.take(m.json.length);
    out.shift();
    send(m.json, m.to.length ? m.to : undefined);
    if (m.json.startsWith('{"k":"live"')) {
      liveFeedStats.packets++;
      liveFeedStats.bytes += m.json.length;
    }
  }
  if (out.length > 200) {
    const keep = out.filter((m) => m.json.startsWith('{"k":"livi"'));
    liveFeedStats.dropped += out.length - keep.length;
    out.length = 0;
    out.push(...keep.slice(-2));
  }
}

// ---------------------------------------------------------------- a member

interface Following {
  sid: string;
  /** The host's rows so far, as it last said. */
  hostRows: number;
  /** The snapshot being fetched, or taken. */
  snap: string | null;
  fetching: boolean;
  askedAt: number;
  askedN: number;
  ended: boolean;
}

let following: Following | null = null;
/** Rows asked for: from `n` (the rows had) up to `u` (the first kept ahead; Infinity: all since). */
let wanted: { n: number; u: number } | null = null;

function received(sid: string): number {
  return useLive.getState().sessions[sid]?.received ?? 0;
}

async function fetchSnapshot(f: Following, snap: Snap): Promise<void> {
  if (f.fetching || f.snap === snap.h) return;
  f.fetching = true;
  f.snap = snap.h;
  try {
    const { fetchResumable } = await import('./dataShare');
    const blob = await fetchResumable(snap.h, snap.b, () => undefined, () => undefined);
    if (following !== f) return;
    await restoreInto(f.sid, await blob.arrayBuffer());
    // The rows since the snapshot: asked for now, rather than at the next gap.
    if (following === f) wanted = { n: received(f.sid), u: Infinity };
  } catch {
    f.snap = null;
  } finally {
    f.fetching = false;
  }
}

/** A view message from the host that is its live feed: taken, and true; anything else: false. */
export function receiveLiveFeed(from: number, json: string, hostId: number | null): boolean {
  if (!json.startsWith('{"k":"live"') && !json.startsWith('{"k":"livi"')) return false;
  if (from !== hostId) return true;
  let m: { k?: unknown; s?: unknown; z?: unknown; i?: unknown; n?: unknown; snap?: unknown; e?: unknown; f?: unknown };
  try {
    m = JSON.parse(json) as typeof m;
  } catch {
    return true;
  }
  if (typeof m.s !== 'string') return true;
  if (m.k === 'live') {
    if (typeof m.z === 'string' && following?.sid === m.s) feedPacked(m.z);
    return true;
  }
  if (m.k !== 'livi') return true;
  const info = parseSession(JSON.stringify(m.i ?? null));
  if (!info || info.id !== m.s) return true;
  if (!following || following.sid !== info.id) {
    if (m.e) return true;
    if (!hostSession(info)) return true;
    following = { sid: info.id, hostRows: 0, snap: null, fetching: false, askedAt: -Infinity, askedN: -1, ended: false };
    const f = following;
    gaps.set(info.id, (have, aheadFrom) => {
      if (following === f) wanted = { n: have, u: aheadFrom };
    });
  } else hostSession(info);
  const f = following;
  if (typeof m.n === 'number' && Number.isFinite(m.n)) f.hostRows = Math.max(f.hostRows, m.n);
  const snap = m.snap as Snap | undefined;
  if (snap && typeof snap.h === 'string' && /^[0-9a-f]{64}$/.test(snap.h) && typeof snap.b === 'number' && typeof snap.n === 'number' && received(f.sid) < snap.n) void fetchSnapshot(f, snap);
  if (m.e && !f.ended) {
    f.ended = true;
    endSession(f.sid);
  }
  return true;
}

function memberTick(now: number, hostId: number | null, want: Want): void {
  const f = following;
  if (!f || hostId === null) return;
  if (f.ended) {
    gaps.delete(f.sid);
    following = null;
    wanted = null;
    return;
  }
  // The host is further than this member and nothing fills it (the last packet was lost): asked for.
  const have = received(f.sid);
  if (!wanted && !f.fetching && f.hostRows > have && now - f.askedAt > ASK_MS * 2) wanted = { n: have, u: Infinity };
  if (wanted && !f.fetching && (now - f.askedAt > ASK_MS || wanted.n !== f.askedN)) {
    f.askedAt = now;
    f.askedN = wanted.n;
    want(JSON.stringify({ k: 'livw', s: f.sid, n: wanted.n, ...(Number.isFinite(wanted.u) ? { u: wanted.u } : {}) }), hostId);
    wanted = null;
  }
}

/** Ten times a second (the session client's tick): the host's rows out, a member's asks. */
export function liveFeedTick(now: number, role: string | null, members: number, hostId: number | null, send: Send, want: Want): void {
  if (role === 'host') hostTick(now, members);
  else if (relay) hostTick(now, 0);
  memberTick(now, role === 'host' ? null : hostId, want);
  drain(now, send);
}

/** The session ended (left, closed): nothing passed on, nothing followed. */
export function clearLiveFeed(): void {
  if (relay) stopRelay();
  relay = null;
  liveTuning.relayMs = 0;
  out.length = 0;
  if (following) gaps.delete(following.sid);
  following = null;
  wanted = null;
}
