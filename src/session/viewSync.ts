/**
 * View sync: everyone in a session seeing the same settings - the mode, the
 * heat, the filters, the lines, the figures, the race, match, tactics and
 * vehicle tabs - and the same moment of playback, for those who keep their
 * view in sync (on by default). The camera is not part of it: following and
 * "look here" move cameras.
 *
 * The view is cut into slices (`viewSlices.ts`), each read and set through
 * its store. Ten times a second the sync looks at each slice's references;
 * a slice whose references moved is read, and when it reads differently it
 * goes out (at most five messages a second). Each slice carries a version
 * (a Lamport clock and the member's id), so two members changing the same
 * slice at once end at the same value everywhere, and a slice applied from
 * someone else is not sent back. A slice that is an object is versioned field
 * by field: one changing the radius while another changes the falloff, both
 * hold, whichever came first where.
 *
 * A playback clock is a slice too: play, pause, speed and direction are its
 * value, the time travels beside it with the server's time it was read at
 * (`w`, by the sender's reading of the server's clock). Playing, that is one
 * line - this data time at that server time, at this speed - and everyone
 * who keeps in sync, the one who pressed Play included, shows each frame the
 * time that line says (`drive`): one clock for everyone, not one each kept
 * close by corrections, so nobody hurries or waits and a slow frame leaves
 * nobody behind. While it plays, the member whose clock it is says the line
 * again every two seconds (a member who missed it, a clock read anew).
 *
 * Everything keeps in sync by default and goes in without a question. A
 * member may keep parts of the view to itself (`own`, by slice): its changes
 * to them stay here, and someone else's change to one is asked about
 * (`pending`, unless it said not to ask) instead of going in.
 *
 * A message carries at most `VIEW_BYTES`: a view that says more (a filter
 * naming hundreds of people, a pick of thousands of matches) goes in several,
 * a slice too big for one in pieces (`viewParts.ts`), a few a second.
 *
 * What arrives is checked against what this viewer has (`shaped`): only
 * fields it knows, of the types it holds, within sizes. It never reaches the
 * render loop: slices are set through the stores, as a click would.
 */

import { BigParts, cutBig, MAX_WHOLE, utf8 } from './viewParts';

type Ver = [number, number];

/** A clock's value as it travels: play state, and the time `t` when it left. */
export interface ClockValue {
  playing: boolean;
  speed: number;
  reverse: boolean;
  t: number;
  /** When `t` was read, by the sender's reading of the server's clock (ms); absent from older senders. */
  w?: number;
}

/** A playing clock as one line: data time `t` at server time `w` (ms), `rate` data seconds a second. */
export interface ClockAnchor {
  t: number;
  w: number;
  rate: number;
}

export interface ViewSlice {
  key: string;
  /** Cheap references: while they are the same as last time, the slice has not changed. */
  deps(): readonly unknown[];
  /** The slice as JSON-able data (for a clock: without its time). */
  capture(): unknown;
  /** Puts a value from someone else in; it checks the value itself. */
  apply(v: unknown): void;
  /**
   * Whether what it takes out of the loaded recordings may go to the others now (`goesOut.ts`). While it may not,
   * nothing of the slice is said, or with `rest` only what `capture` leaves of it.
   */
  open?(): boolean;
  rest?: boolean;
  /** Slices the stores change in turn when this one is set (not this viewer's doing for a moment). */
  settles?: readonly string[];
  /** A playback clock: its time now, and setting it. */
  clock?: {
    time(): number;
    /** Puts the time (after `apply` set play state), without a word to the others. */
    seek(t: number): void;
    /** Takes `dt` seconds more (or less) over the next moment while it plays, instead of jumping there. */
    nudge?(dt: number): void;
    /** Plays from the session's one clock (`anchor`, read with `serverNow`), or by itself again (null). */
    drive?(anchor: ClockAnchor | null, serverNow: () => number): void;
    /** Paused: eases the time to `t` (someone dragging the timeline) instead of jumping there. */
    glide?(t: number): void;
    /** Playing from a line (`drive`): the line's own time now, not the moment of easing onto it; else null. */
    lineTime?(): number | null;
  };
}

export interface ViewEnv {
  slices(): ViewSlice[];
  me(): number;
  /** `performance.now()`. */
  now(): number;
  /** The server's clock, milliseconds since 1970. */
  serverNow(): number;
  send(kind: 'change' | 'state' | 'ask' | 'want' | 'clock' | 'release', json: string, to?: number[]): void;
  /** What data is loaded, said with the digest: a view is only compared on the same data (none: not compared by it). */
  dataKey?(): string;
  /**
   * The data the play clocks are compared on, when that is less than the whole of `dataKey`: a live game's rows
   * (`live/live.ts`) differ in number on each viewer at any moment, its time does not. None: `dataKey`.
   */
  clockKey?(): string;
}

/** What the host's digest said, for the slices, its clocks and the rest the viewer checks (`ViewSync.onDigest`). */
export interface Digest {
  ver: Record<string, Ver>;
  /** Each slice's value, hashed (a clock's play state, not its time). */
  h: Record<string, string>;
  /** Each clock: its play state and its time `t` at the server's time `w`. */
  c: Record<string, ClockValue>;
  data: string;
  /** The data the clocks are compared on (`ViewEnv.clockKey`); absent: `data`. */
  ck?: string;
  /** Anything else the host put in (`digestExtra`): the shared layers' sequence and hashes. */
  x: Record<string, unknown>;
}

/** A short hash of a string (FNV-1a, 32 bits, hex): equal views hash equal; it only has to tell a difference. */
export function hashText(t: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/** Changes from someone, waiting for this viewer's answer. */
export interface PendingChange {
  from: number;
  slices: Record<string, { value: unknown; ver: Ver; at: number }>;
}

/** A view to go back to: every slice's value, clocks with their time. */
interface Saved {
  at: number;
  values: Record<string, unknown>;
  times: Record<string, number>;
}

const newer = (a: Ver | undefined, b: Ver | undefined): boolean => !!a && (!b || a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]));

const sameDeps = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

function readVer(v: unknown): Ver | undefined {
  return Array.isArray(v) && v.length === 2 && Number.isSafeInteger(v[0]) && Number.isSafeInteger(v[1]) && v[0] >= 0 ? [v[0], v[1]] : undefined;
}

function readClock(v: unknown): ClockValue | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const t = o.t;
  const speed = o.speed;
  if (typeof o.playing !== 'boolean' || typeof t !== 'number' || !Number.isFinite(t) || typeof speed !== 'number' || !Number.isFinite(speed)) return null;
  return {
    playing: o.playing,
    speed: Math.max(-1000, Math.min(1000, speed)),
    reverse: o.reverse === true,
    t,
    ...(typeof o.w === 'number' && Number.isFinite(o.w) && o.w > 0 ? { w: o.w } : {}),
  };
}

/** Sends at most this often, ms (the server allows ten a second, thirty at once). */
const SEND_EVERY = 200;
/** A change of the playback alone (a drag of the timeline) goes at most this often, ms. */
const SEND_CLOCK_EVERY = 95;
/** The most a view message says, bytes: the server refuses one over 48 KiB. */
export const VIEW_BYTES = 44 * 1024;
/** Pieces of slices too big for one message: so many at once, then one every so many ticks (the server's budget is for everything a member says). */
const PIECES_AT_ONCE = 8;
const PIECE_TICKS = 2;
/** One whole view a member at most this often, ms: a member asking again and again does not take the line. */
const STATE_EVERY = 1000;
/** The playback clocks' slices. */
const CLOCK_KEYS = new Set(['play', 'raceplay', 'boardplay', 'globeplay', 'globepaths']);
/** After a view from someone else went in: changes it set off are its, not this viewer's. */
const QUIET_MS = 450;
/**
 * The slices just set from someone are the stores settling, not this viewer's
 * change, for this many of its ticks (counted, not timed: a page busy drawing
 * ticks late, and its stores react before its next tick, however late).
 */
const QUIET_TICKS = 2;
/** A clock's time said this often while it plays, ms. */
const BEAT_MS = 2000;
/** A clock's line said again that differs from the one played by more than this (ms of the server's clock) is taken. */
const REANCHOR_MS = 25;
/** Paused, a time from someone else this soon after their last one is a drag: eased there (`glide`). */
const DRAG_MS = 700;
/** Drift past which a follower of a clock catches up, seconds (times the speed). */
const DRIFT = 0.25;
/** Drift up to which a follower makes it up over a moment instead of jumping, seconds (times the speed). */
const CATCH_UP_MAX = 3;
/** Slices only a person changes (never a load): not held back while a load settles (`hold`). */
const OWN_THROUGH_HOLD = new Set(['tab']);
/** Views kept to go back to. */
const HISTORY = 20;
/** The host says what its view is (a digest) this often, ms: each member checks its own against it. */
const DIGEST_MS = 1000;
/**
 * Every this many digests the whole of it goes out (`dg: 1`); in between only what changed since the one before
 * (`dg: 2`: the slices whose version or hash moved, the shared layers' state when it moved; the clocks always),
 * laid by each member over the whole one it has. A still session's digest is then a few dozen bytes, not a
 * kilobyte and a half a second to every member (user test 2026-12-12, S9: a bad line must not block).
 */
export const DIGEST_FULL_EVERY = 10;
/** After asking for the whole view again: no new ask until it came, or this long, ms. */
const RESYNC_WAIT_MS = 3000;
/** How often a change of this viewer's own that did not reach the host is said again (each `RESYNC_WAIT_MS` later at the soonest). */
const SAY_AGAIN = 3;
/** A slice a member (not the host) changed this short ago, ms: the host may not have it yet, so that its view reads otherwise is no difference. */
const FRESH_MS = 2000;
/** A playing clock this far from the host's (ms of the server's clock) is put back on the host's line, eased. */
const CLOCK_TOL_MS = 16;
/** A playing clock still off after its view was taken again is asked for again after this long, ms. */
const CLOCK_RETRY_MS = 10_000;
/** Past this (ms of the server's clock) easing would be seen racing: the whole view is taken again. */
const CLOCK_EASE_MAX_MS = 1500;
/**
 * A playing clock put on someone's line off by up to this (seconds, times the speed) eases onto it (`lineClock`)
 * rather than being sought there: a hop of the figures everyone sees.
 */
const PUT_EASE_S = 2;
/** A line read before everyone's clock was carried on (`carry`) may still arrive this long after, ms. */
const CARRY_LATE_MS = 5000;
/** Everyone passes a round's end by its own reading of the server's clock: this far apart at most, ms. */
const CARRY_SPREAD_MS = 250;

export class ViewSync {
  /** Keeps this viewer's view in sync with everyone's (sends its changes, takes theirs). */
  enabled = true;
  /** Slices this viewer keeps to itself (by key): its changes to them stay here; others' are asked about (`askOwn`). */
  readonly own = new Set<string>();
  /** Someone else's change to a slice kept to itself is asked about (`pending`); false: it is ignored. */
  askOwn = true;
  /** Looking through a member's eyes: only theirs go in, this viewer's own go nowhere. */
  peek: number | null = null;
  /** Members looking through this viewer's eyes: they get its changes even when it is not in sync. */
  readonly watchers = new Set<number>();
  /**
   * A viewer (the role) watches: it changes nobody's view (the server refuses it too). What it changes is its own:
   * the part goes to `own` (kept to itself, `onLocalOnly` says which), so the host's digest does not take it back.
   */
  readOnly: () => boolean = () => false;
  /** Parts a viewer just changed for itself alone (slice keys), for the caller to keep them its own. */
  onLocalOnly: (keys: string[]) => void = () => {};
  /** Changes to slices this viewer keeps to itself, waiting for its answer. */
  pending: PendingChange | null = null;
  /** Calls back when `pending`, the history or what was applied changed (for the UI). */
  onChange: (what: { applied?: { from: number; keys: string[] }; pending?: boolean }) => void = () => {};
  /** The member who is host. */
  hostId: () => number | null = () => null;
  /** Said with a whole view (the data's name, for whoever looks through this viewer's eyes). */
  stateExtra: () => Record<string, unknown> = () => ({});
  /** Said with the host's digest besides the view (the shared layers' state). */
  digestExtra: () => Record<string, unknown> = () => ({});
  /** The host's digest came (after this viewer compared its view): the rest is checked by the caller. */
  onDigest: (d: Digest, from: number) => void = () => {};
  /** This viewer's view differs from the host's: the caller asks the host for the whole of it (`want`), and puts it in with `takeState`. */
  onResync: (host: number, why: string) => void = () => {};
  /** Every time this viewer found itself out of step and took the host's view again (for the probe and the console). */
  readonly resyncs: { at: number; why: string }[] = [];
  /** Clocks put back on the host's line, eased (small drift, not a resync). */
  eased = 0;
  /** Digests sent (the host) and checked (a member). */
  digests = 0;
  private lastDigest = -Infinity;
  /** The host: the last digest it sent, what the next one leaves out where it is the same. */
  private sentDigest: { ver: Record<string, Ver>; h: Record<string, string>; x: string } | null = null;
  /** A member: the host's digest as it stands (the last whole one with what changed since laid over it). */
  private hostDigest: { ver: Record<string, unknown>; h: Record<string, unknown>; x: Record<string, unknown> } | null = null;
  private resyncAt = -Infinity;
  /** What a resync was for (slice, the host's version and hash): the same again after it is not asked for again. */
  private tried = new Map<string, string>();
  private stuck = new Set<string>();
  /** When a playing clock's time was last asked for again, by key (`CLOCK_RETRY_MS`). */
  private triedAt = new Map<string, number>();

  private last = new Map<string, { deps: readonly unknown[]; json: string }>();
  /** The slices with something out of the recordings: whether it could be said at the last look. */
  private opened = new Map<string, boolean>();
  /** Each slice's value as the session has it, as this viewer last sent or took it (JSON): what a change's fields are laid over. */
  private base = new Map<string, string>();
  private ver = new Map<string, Ver>();
  /** The versions the fields of a slice's session value (`base`) are of: the whole of it, and the fields set since by themselves. */
  private fields = new Map<string, { all?: Ver; f: Map<string, Ver> }>();
  /** Each slice's reading when it was last sent or set from someone (JSON): what differs from it is this viewer's own, not sent yet. */
  private read = new Map<string, string>();
  /** Slices not yet found the same as the host's since this viewer came back: a field another set may have been lost with the line. */
  private unsure = new Set<string>();
  /** When this viewer's last change of a slice went out, and how often it was said again (`sayAgain`). */
  private told = new Map<string, { at: number; n: number }>();
  /** When a change of a slice by anyone but the host last went out or came in here (`FRESH_MS`). */
  private touched = new Map<string, number>();
  private lamport = 0;
  private quietUntil = 0;
  /** The slices just set from someone: their changes are the stores settling, until then. */
  private keyQuiet = new Map<string, number>();
  /**
   * Slices set from someone else, with the reading they were set to: a change of one of them in
   * the ticks its stores settle in is held back, not lost - once they have settled, a reading
   * that is not the one set is this viewer's own and goes out (a busy page ticks late, and a
   * person may change it again inside those ticks).
   */
  private putJson = new Map<string, string>();
  private tickNo = 0;
  private lastSend = -Infinity;
  private dirty = new Set<string>();
  private times = new Map<string, { t: number; wall: number; playing: boolean; rate: number }>();
  /** Clocks played from a session's line now (`drive`), with the line. */
  private anchors = new Map<string, ClockAnchor>();
  /** When a paused clock last took a time from someone else (`performance.now()`): a drag eases. */
  private lastRemoteSeek = new Map<string, number>();
  private lastBeat = new Map<string, number>();
  /** Clocks carried on (`carry`): the line before, by how much, and when, for what was said before and comes after. */
  private carries = new Map<string, { from: ClockAnchor; dt: number; at: number }>();
  /** The slices the last of them changed with it, and when: a digest from before that says them as they were. */
  private carriedKeys: { keys: string[]; at: number } | null = null;
  private history: Saved[] = [];
  /** `own`: this viewer's own view put back (`restore`), not someone else's. */
  private again: { at: number; values: Record<string, unknown>; own?: boolean } | null = null;
  /** Pieces of what was too big for a message, still to go (`post`): the digest waits for them, or members would ask for what is on its way. */
  private outbox: { key: string; kind: 'change' | 'state'; json: string; to?: number[] }[] = [];
  private piecesLeft = PIECES_AT_ONCE;
  private bigId = 0;
  /** Pieces from the others, until they are whole. */
  private parts = new BigParts();
  /** When each member last got the whole view, and who still has to. */
  private stated = new Map<number, number>();
  private owed = new Set<number>();
  /** A slice said more than the session carries: it stays this viewer's. */
  onTooBig: (key: string) => void = () => {};
  /** The last events, for the smoke test and the console (`window.__heat3dSession.client.view.events`). */
  readonly events: string[] = [];
  private note(e: string): void {
    this.events.push(`${Math.round(this.env.now())} ${e}`);
    if (this.events.length > 200) this.events.shift();
  }

  constructor(private env: ViewEnv) {}

  private quietFor(key: string): void {
    this.keyQuiet.set(key, Math.max(this.keyQuiet.get(key) ?? -1, this.tickNo + QUIET_TICKS));
  }

  /** For `ms`, what changes is not this viewer's doing (data loading resets settings): read, not sent. */
  hold(ms: number): void {
    this.note(`hold ${ms}`);
    this.quietUntil = Math.max(this.quietUntil, this.env.now() + ms);
  }

  /** Views there are to go back to. */
  canGoBack(): boolean {
    return this.history.length > 0;
  }

  /** Nothing of this slice is said now. */
  private shut(s: ViewSlice): boolean {
    return !!s.open && !s.rest && !s.open();
  }

  /** Ten times a second: changes out, clock beats out. */
  tick(): void {
    const now = this.env.now();
    this.tickNo++;
    const held = now < this.quietUntil;
    const readOnly = this.readOnly();
    const localOnly: string[] = [];
    for (const s of this.env.slices()) {
      // A workspace switch is a person's doing even when data loads with it (the tactics board's
      // own data, say): it goes out through the hold that keeps the load's resets in.
      const quiet = (held && !OWN_THROUGH_HOLD.has(s.key)) || this.peek !== null || this.tickNo <= (this.keyQuiet.get(s.key) ?? -1);
      const deps = s.deps();
      const prev = this.last.get(s.key);
      let changed = false;
      let json = prev?.json ?? '';
      const open = s.open?.() ?? true;
      const turned = !!s.open && !quiet && this.opened.get(s.key) !== open;
      if (!prev || turned || !sameDeps(prev.deps, deps)) {
        json = JSON.stringify(s.capture() ?? null);
        changed = !!prev && json !== prev.json;
      }
      if (turned) {
        const first = !this.opened.has(s.key);
        this.opened.set(s.key, open);
        // It may be said now: the host's goes out as it is; a member's own is not news.
        changed = !first && open && this.hostId() === this.env.me();
      }
      if (this.shut(s)) {
        this.last.set(s.key, { deps, json });
        this.read.set(s.key, json);
        this.putJson.delete(s.key);
        this.dirty.delete(s.key);
        continue;
      }
      if (s.clock) changed = this.clockJumped(s, now) || changed;
      this.last.set(s.key, { deps, json });
      if (!prev || (changed && quiet && !this.dirty.has(s.key) && !this.putJson.has(s.key))) this.read.set(s.key, json);
      if (!quiet && this.putJson.has(s.key)) {
        if (json !== this.putJson.get(s.key)) changed = true;
        this.putJson.delete(s.key);
      }
      // Out of sync (or a part kept to itself), a change is this viewer's alone: no version, so it never outranks the session's later.
      let mine = (!this.enabled || this.own.has(s.key)) && !this.watchers.size;
      // A viewer's own change: its own from now on (it watches the session, it does not set it).
      if (changed && !quiet && readOnly && this.enabled && !this.own.has(s.key)) {
        this.own.add(s.key);
        localOnly.push(s.key);
        this.dirty.delete(s.key);
        if (!this.watchers.size) mine = true;
      }
      if (changed && (quiet || mine)) this.note(`kept ${s.key}${quiet ? ' (quiet)' : ' (out of sync)'}`);
      if (s.clock && changed && !quiet && mine) this.drive(s, null);
      // A clock moved by what came in or by the stores' own reactions (a mode's range, a load putting the
      // playhead back): not a person's doing, so the session's line still holds, taken up again from here.
      if (s.clock && changed && quiet && !mine) this.redrive(s);
      if (changed && !quiet && mine) this.read.set(s.key, json);
      if (!changed || quiet || mine) continue;
      this.ver.set(s.key, [++this.lamport, this.env.me()]);
      this.dirty.add(s.key);
      // This viewer's own play, pause, seek or speed: the line everyone plays from from now on, this viewer too.
      if (s.clock) this.driveLocal(s);
    }
    if (localOnly.length) this.onLocalOnly(localOnly);
    // Out of sync, every clock plays by itself again.
    if (!this.enabled && this.peek === null) for (const s of this.env.slices()) if (s.clock && this.anchors.has(s.key)) this.drive(s, null);
    // Once the stores' own reactions to what came in have run (a tab switch picks its mode a
    // frame later, say), what came in is put again, so it is what stays.
    const again = this.again;
    if (again && this.tickNo >= again.at) {
      this.again = null;
      for (const k of Object.keys(again.values)) this.quietFor(k);
      for (const s of this.env.slices()) {
        if (s.clock || !(s.key in again.values)) continue;
        try {
          s.apply(again.values[s.key]);
        } catch {
          /* stays as it is */
        }
      }
      this.rebase(Object.keys(again.values));
      // Put again from someone else: held back like the first time (a reading since checked and let go included).
      if (this.peek === null && !again.own) for (const k of Object.keys(again.values)) this.putJson.set(k, this.last.get(k)?.json ?? '');
    }
    // Playback alone (someone dragging the timeline) goes every tick, so the others follow the drag closely.
    const clocksOnly = [...this.dirty].every((k) => CLOCK_KEYS.has(k));
    if (this.dirty.size && now - this.lastSend >= (clocksOnly ? SEND_CLOCK_EVERY : SEND_EVERY)) {
      const keys = [...this.dirty];
      this.dirty.clear();
      this.lastSend = now;
      this.note(`send ${keys.map((k) => `${k}@${this.ver.get(k)?.join('.')}`).join(',')}${this.enabled ? '' : ' (watchers)'}`);
      if (this.enabled && !readOnly) this.post('change', keys);
      else if (this.watchers.size) this.post('change', keys, {}, [...this.watchers]);
    }
    this.sendRest(now);
    this.beats(now);
    this.sendDigest(now, held);
  }

  /** The digest of this viewer's view: each slice's version and hash, each clock's line. */
  digest(): Digest {
    const ver: Record<string, Ver> = {};
    const h: Record<string, string> = {};
    const c: Record<string, ClockValue> = {};
    for (const s of this.env.slices()) {
      if (this.shut(s)) continue;
      const v = this.ver.get(s.key);
      if (v) ver[s.key] = v;
      const cap = s.capture() ?? null;
      if (s.clock) {
        const p = (cap ?? {}) as { playing?: boolean; speed?: number; reverse?: boolean };
        // Microsecond times and whole milliseconds: what a clock needs, without 17 digits each on the line.
        const value: ClockValue = { playing: !!p.playing, speed: p.speed ?? 1, reverse: !!p.reverse, t: Math.round(this.said(s) * 1e6) / 1e6, w: Math.round(this.env.serverNow()) };
        c[s.key] = value;
        h[s.key] = hashText(JSON.stringify([value.playing, value.speed, value.reverse]));
      } else h[s.key] = hashText(JSON.stringify(cap));
    }
    const data = this.env.dataKey?.() ?? '';
    const ck = this.env.clockKey?.() ?? data;
    return { ver, h, c, data, ...(ck !== data ? { ck } : {}), x: {} };
  }

  /** The host: its digest, every `DIGEST_MS`, when nothing of its own waits to go out (then it would say a view not sent yet). */
  private sendDigest(now: number, held: boolean): void {
    if (!this.enabled || this.peek !== null || this.hostId() !== this.env.me()) return;
    if (held || this.dirty.size || this.outbox.length || now - this.lastDigest < DIGEST_MS) return;
    this.lastDigest = now;
    const d = this.digest();
    const x = this.digestExtra();
    const xs = JSON.stringify(x);
    const prev = this.sentDigest;
    // Whole too when a slice is not said any more.
    const full = !prev || this.digests % DIGEST_FULL_EVERY === 0 || Object.keys(prev.h).some((k) => !(k in d.h));
    this.digests++;
    this.sentDigest = { ver: d.ver, h: d.h, x: xs };
    if (full) {
      this.env.send('clock', JSON.stringify({ dg: 1, l: this.lamport, ver: d.ver, h: d.h, c: d.c, data: d.data, ...(d.ck !== undefined ? { ck: d.ck } : {}), x }));
      return;
    }
    const ver: Record<string, Ver> = {};
    const h: Record<string, string> = {};
    for (const [k, v] of Object.entries(d.ver)) if (!prev.ver[k] || prev.ver[k][0] !== v[0] || prev.ver[k][1] !== v[1]) ver[k] = v;
    for (const [k, v] of Object.entries(d.h)) if (prev.h[k] !== v) h[k] = v;
    this.env.send('clock', JSON.stringify({ dg: 2, l: this.lamport, ...(Object.keys(ver).length ? { ver } : {}), ...(Object.keys(h).length ? { h } : {}), c: d.c, data: d.data, ...(d.ck !== undefined ? { ck: d.ck } : {}), ...(xs !== prev.x ? { x } : {}) }));
  }

  /** The host's digest in: this viewer's view checked against it, slice by slice and clock by clock. */
  private takeDigest(from: number, msg: Record<string, unknown>, at: number): void {
    if (from !== this.hostId() || from === this.env.me()) return;
    const ver: Record<string, Ver> = {};
    const h: Record<string, string> = {};
    const c: Record<string, ClockValue> = {};
    const rec = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
    // What changed since the last: laid over the whole one this member has (none yet: wait for the next whole one).
    if (msg.dg === 2) {
      const base = this.hostDigest;
      if (!base) return;
      Object.assign(base.ver, rec(msg.ver));
      Object.assign(base.h, rec(msg.h));
      if (msg.x !== undefined) base.x = rec(msg.x);
      msg = { ...msg, ver: base.ver, h: base.h, x: base.x };
    } else this.hostDigest = { ver: { ...rec(msg.ver) }, h: { ...rec(msg.h) }, x: rec(msg.x) };
    for (const [k, v] of Object.entries(rec(msg.ver))) {
      const r = readVer(v);
      if (r) ver[k] = r;
    }
    for (const [k, v] of Object.entries(rec(msg.h))) if (typeof v === 'string' && v.length <= 16) h[k] = v;
    for (const [k, v] of Object.entries(rec(msg.c))) {
      const r = readClock(v);
      if (r) c[k] = r;
    }
    const d: Digest = { ver, h, c, data: typeof msg.data === 'string' ? msg.data : '', ...(typeof msg.ck === 'string' ? { ck: msg.ck } : {}), x: rec(msg.x) };
    this.onDigest(d, from);
    if (!this.enabled || this.peek !== null) return;
    const now = this.env.now();
    // Data still coming, settling or asked for again already: compared next time.
    if (now < this.quietUntil || now - this.resyncAt < RESYNC_WAIT_MS) return;
    // Other data: nothing compares. The same live game with other rows in hand (each viewer builds its own, a
    // moment apart): its clocks still do - left out, a live member's clock was checked only when the row counts
    // happened to match, and played seconds from the host's meanwhile (live smoke 2026-12-13).
    const sameData = !this.env.dataKey || d.data === this.env.dataKey();
    const mine = this.digest();
    if (!sameData && !(d.ck !== undefined && d.ck === mine.ck)) return;
    this.digests++;
    const why: string[] = [];
    // Said by the host just before it passed the round's end this viewer has passed: the round before is no difference.
    const readAt = Math.min(...Object.values(d.c).map((x) => x.w ?? at));
    const passed = this.carriedKeys && readAt < this.carriedKeys.at + CARRY_SPREAD_MS ? this.carriedKeys.keys : [];
    for (const s of this.env.slices()) {
      const k = s.key;
      if (passed.includes(k)) continue;
      if (!sameData || this.own.has(k) || this.shut(s) || !(k in d.h) || this.dirty.has(k) || this.tickNo <= (this.keyQuiet.get(k) ?? -1)) continue;
      // [0, 0]: a whole view taken from someone who never changed it either - no version.
      const real = (v: Ver | undefined) => (v && v[0] > 0 ? v : undefined);
      const theirs = real(d.ver[k]);
      const have = real(this.ver.get(k));
      // A change of this viewer's own on its way (newer than the host has): not a difference yet.
      if (newer(have, theirs)) {
        this.sayAgain(s, have!, theirs, now);
        continue;
      }
      const mark = `${theirs?.join('.') ?? '-'}:${d.h[k]}`;
      const behind = !!theirs && newer(theirs, have);
      if (!behind && mine.h[k] === d.h[k]) {
        this.tried.delete(k);
        this.unsure.delete(k);
        continue;
      }
      // The latest change is this viewer's, of some fields only, and it was away since the two were last the same:
      // what others set in it meanwhile never came. The view is taken, those fields of its own stay (`unkept`).
      if (!behind && this.unsure.has(k) && have && theirs && have[0] === theirs[0] && have[1] === theirs[1] && this.partly(k, have)) {
        if (this.fresh(k)) continue;
        this.unsure.delete(k);
        why.push(`missed ${k}`);
        continue;
      }
      // This viewer's own change is the session's latest, and the host reads it otherwise (a column it has not
      // read, a name its data lacks): what this viewer typed stays. Taking the host's back put every change of
      // a member's own back again a second later - typing in a filter changed nothing.
      if (!behind && theirs && have && theirs[0] === have[0] && theirs[1] === have[1] && have[1] === this.env.me()) {
        if (!this.stuck.has(`${k}=${mark}`)) {
          this.stuck.add(`${k}=${mark}`);
          this.note(`host reads ${k} otherwise: mine stays`);
        }
        continue;
      }
      if (this.stuck.has(`${k}=${mark}`)) continue;
      if (!behind && this.fresh(k)) continue;
      // Asked for once already for this very version and it did not come out the same here (other data, a part
      // that cannot be set): left as it is, said once - asking again would loop.
      if (this.tried.get(k) === mark) {
        this.stuck.add(`${k}=${mark}`);
        this.note(`stays different ${k}`);
        continue;
      }
      this.tried.set(k, mark);
      why.push(`${behind ? 'behind' : 'differs'} ${k}`);
    }
    // The clocks: on the host's line within a frame; a little off is eased back, far off (or another play state) taken anew.
    for (const s of this.env.slices()) {
      const k = s.key;
      const hc = d.c[k] && this.carriedOn(k, d.c[k], at);
      if (!s.clock || !hc || this.own.has(k) || this.tickNo <= (this.keyQuiet.get(k) ?? -1)) continue;
      if (why.some((w) => w.endsWith(` ${k}`))) continue;
      const v = mine.c[k];
      if (!v) continue;
      // The same play state of the same version off again after a resync: it stays as it is (said once).
      const mark = `${d.ver[k]?.join('.') ?? '-'}:${hc.playing}:${hc.speed}:${hc.reverse}${hc.playing ? '' : `:${hc.t}`}`;
      // `retry`: a playing clock's time, which moves on (a live host's playhead catches up by itself, a member's data
      // came late): off again later is asked again, only not every digest. It was left off for good, and a live
      // member then played seconds from the host for the rest of the session (live smoke 2026-12-13).
      const off = (r: string, retry = false) => {
        if (this.stuck.has(`${k}=${mark}`)) return;
        if (this.tried.get(`${k}@`) === mark) {
          if (retry) {
            if (now - (this.triedAt.get(k) ?? -Infinity) < CLOCK_RETRY_MS) return;
          } else {
            this.stuck.add(`${k}=${mark}`);
            this.note(`stays different ${k}`);
            return;
          }
        }
        this.tried.set(`${k}@`, mark);
        this.triedAt.set(k, now);
        why.push(r);
      };
      if (v.playing !== hc.playing || v.speed !== hc.speed || v.reverse !== hc.reverse) {
        off(`clock ${k}`);
        continue;
      }
      const want = this.timeNow(hc, at);
      // The line played (where it eases to), not the moment of easing: a member easing onto the host's line is on it.
      const gapMs = (Math.abs(this.said(s) - want) / Math.max(1e-3, Math.abs(hc.playing ? hc.speed : 1))) * 1000;
      if (!hc.playing) {
        if (Math.abs(s.clock.time() - want) > 1e-3) off(`time ${k}`);
        else this.tried.delete(`${k}@`);
        continue;
      }
      // A clock that plays by itself (no line to play from: the race's, the board's) is made up a little at a
      // time, as its beats do.
      if (!s.clock.drive) {
        const drift = want - s.clock.time();
        const kk = Math.max(1, Math.abs(hc.speed));
        if (Math.abs(drift) <= DRIFT * kk) this.tried.delete(`${k}@`);
        else if (s.clock.nudge && Math.abs(drift) <= CATCH_UP_MAX * kk) {
          this.eased++;
          s.clock.nudge(drift);
        } else off(`time ${k} ${gapMs.toFixed(0)} ms`, true);
        continue;
      }
      if (gapMs <= CLOCK_TOL_MS) {
        this.tried.delete(`${k}@`);
        continue;
      }
      if (gapMs <= CLOCK_EASE_MAX_MS) {
        this.eased++;
        this.note(`eased ${k} ${gapMs.toFixed(0)} ms`);
        this.drive(s, this.lineOf(hc, at));
        this.rebase([k]);
        continue;
      }
      off(`time ${k} ${gapMs.toFixed(0)} ms`, true);
    }
    if (!why.length) return;
    this.resyncAt = now;
    const reason = why.join(', ');
    this.logResync(reason);
    this.onResync(from, reason);
  }

  /** A resync, counted and said (the shared layers' too: the caller takes those up again). */
  logResync(why: string): void {
    this.resyncs.push({ at: Math.round(this.env.now()), why });
    if (this.resyncs.length > 200) this.resyncs.shift();
    this.note(`resync: ${why}`);
  }

  /**
   * The time clock `s` says to others: the line it plays from, where it plays from one, not the moment of easing
   * onto it (`lineClock`). Said mid-ease, a line moved (`retime`) went out as the one before it, and the members
   * took each move one beat late (live smoke 2026-12-13: every "line play" a member took was the host's last move).
   */
  private said(s: ViewSlice): number {
    return s.clock!.lineTime?.() ?? s.clock!.time();
  }

  /**
   * This viewer's playing clock `key` as the session's line, said to everyone (as its own play would be), when it is
   * not already: a live game's host keeps the live edge by moving the line (`retime`), which only the line's owner
   * can. Its play began while the game's first rows loaded - held back as a load's, not a person's - so the host
   * never owned the line, and its catch-ups reached the members late or not at all (live smoke 2026-12-13). True
   * when the line is this viewer's; false out of sync, watching, while a load settles, or paused.
   */
  lead(key: string): boolean {
    const s = this.env.slices().find((x) => x.key === key && x.clock?.drive);
    if (!s || !this.enabled || this.peek !== null || this.readOnly() || this.own.has(key) || this.watchers.size) return false;
    if (!((s.capture() ?? {}) as { playing?: boolean }).playing) return false;
    const v = this.ver.get(key);
    if (v && v[1] === this.env.me() && this.anchors.has(key)) return true;
    if (this.env.now() < this.quietUntil || this.tickNo <= (this.keyQuiet.get(key) ?? -1)) return false;
    this.ver.set(key, [++this.lamport, this.env.me()]);
    this.dirty.add(key);
    this.driveLocal(s);
    this.rebase([key]);
    this.note(`lead ${key}`);
    return true;
  }

  /**
   * This viewer's own line of clock `key` moved on by `dt` seconds (eased where the slice can, `lineClock`), and said
   * to everyone now rather than at the next beat. Not a seek: the play state stays, members ease onto the new line
   * (`clockBeat`). False when it plays from no line, or from someone else's (only the line's owner moves it).
   */
  retime(key: string, dt: number): boolean {
    const s = this.env.slices().find((x) => x.key === key && x.clock?.drive);
    const a = this.anchors.get(key);
    const v = this.ver.get(key);
    if (!s || !a || !v || v[1] !== this.env.me() || !this.enabled || this.peek !== null || !Number.isFinite(dt)) return false;
    this.drive(s, { t: a.t + dt, w: a.w, rate: a.rate });
    // Its time moved with the line: not a seek of this viewer's.
    this.rebase([key]);
    this.lastBeat.delete(key);
    this.note(`retime ${key} ${dt.toFixed(3)}`);
    return true;
  }

  /**
   * Clock `key` ran into something every viewer passes alike at the same moment of the line - the end of a round,
   * and on in the next (`match/roundPlay.ts`): the line moves by `dt` seconds here as it does for everyone, and
   * what changed with it (`also`) is no one's doing, so nothing is sent. The time was put there already.
   */
  carry(key: string, dt: number, also: string[]): void {
    const s = this.env.slices().find((x) => x.key === key && x.clock?.drive);
    const a = this.anchors.get(key);
    if (s && a) {
      this.carries.set(key, { from: a, dt, at: this.env.serverNow() });
      this.drive(s, { t: a.t + dt, w: a.w, rate: a.rate });
      this.note(`carry ${key} ${dt.toFixed(3)}`);
    }
    this.carriedKeys = { keys: also, at: this.env.serverNow() };
    if (this.last.has(key)) this.rebase([key, ...also]);
  }

  private lineAt(a: ClockAnchor, now: number): number {
    return a.t + ((now - a.w) / 1000) * a.rate;
  }

  /** Clock `key` as someone said it, carried on like this viewer's where it was said before that and came after. */
  private carriedOn(key: string, v: ClockValue, at: number): ClockValue {
    const c = this.carries.get(key);
    const line = c && this.lineOf(v, at);
    if (!c || !line || line.rate !== c.from.rate) return v;
    const now = this.env.serverNow();
    if (now - c.at > CARRY_LATE_MS) return v;
    const off = this.lineAt(line, now) - this.lineAt(c.from, now);
    return Math.abs(off) < Math.min(1, Math.abs(c.dt) / 2) ? { ...v, t: v.t + c.dt } : v;
  }

  /** A new connection: what changed in the host's digests meanwhile may be lost, so the next whole one is waited for; pieces half sent or half come too. */
  forgetDigest(): void {
    this.unsure = new Set(this.fields.keys());
    this.hostDigest = null;
    this.outbox = [];
    this.parts.clear();
    this.stated.clear();
    this.owed.clear();
  }

  /** The whole view asked for again came: in, as it is, nothing kept to go back to. */
  resynced(): void {
    this.resyncAt = this.env.now();
  }

  /** Whether a clock's time went where its play state does not take it (a seek); its reading kept. */
  private clockJumped(s: ViewSlice, now: number): boolean {
    const c = s.clock!;
    const t = c.time();
    const v = (s.capture() ?? {}) as {
      playing?: boolean;
      speed?: number;
      reverse?: boolean;
    };
    const rate = (v.playing ? (v.speed ?? 1) : 0) * (v.reverse ? -1 : 1);
    const prev = this.times.get(s.key);
    this.times.set(s.key, { t, wall: now, playing: !!v.playing, rate });
    if (!prev || !Number.isFinite(t)) return false;
    const dt = (now - prev.wall) / 1000;
    const expect = prev.t + prev.rate * dt;
    // Paused, any move is a seek; playing, only a jump past what slow frames could explain.
    const slack = prev.playing && v.playing ? 1.5 + Math.abs(prev.rate) * dt : 1e-3;
    return Math.abs(t - expect) > slack;
  }

  private beats(now: number): void {
    const me = this.env.me();
    for (const s of this.env.slices()) {
      if (!s.clock) continue;
      const v = this.ver.get(s.key);
      const tm = this.times.get(s.key);
      if (!v || v[1] !== me || !tm?.playing) continue;
      if (now - (this.lastBeat.get(s.key) ?? -Infinity) < BEAT_MS) continue;
      this.lastBeat.set(s.key, now);
      this.out(
        'clock',
        JSON.stringify({
          k: s.key,
          ver: v,
          v: { ...(s.capture() as object), t: this.said(s), w: this.env.serverNow() },
        }),
      );
    }
  }

  /** Plays clock `s` from line `a` (null: by itself), where the slice can. */
  private drive(s: ViewSlice, a: ClockAnchor | null): void {
    if (!s.clock?.drive) return;
    if (a) this.anchors.set(s.key, a);
    else if (!this.anchors.delete(s.key)) return;
    s.clock.drive(a, () => this.env.serverNow());
  }

  /** The line clock `s` plays from, held again after a change here that was not a person's (it plays on). */
  private redrive(s: ViewSlice): void {
    const a = this.anchors.get(s.key);
    if (!a || !(s.capture() as { playing?: boolean } | null)?.playing) return;
    this.note(`line ${s.key} held`);
    this.drive(s, a);
  }

  /** This viewer's own clock as the line from now on: its time now, at the server's time now. */
  private driveLocal(s: ViewSlice): void {
    const v = (s.capture() ?? {}) as { playing?: boolean; speed?: number; reverse?: boolean };
    if (!v.playing) return this.drive(s, null);
    this.drive(s, { t: s.clock!.time(), w: this.env.serverNow(), rate: (v.speed ?? 1) * (v.reverse ? -1 : 1) });
  }

  /** The line a clock's value says, or null while it is paused. */
  private lineOf(v: ClockValue, at: number): ClockAnchor | null {
    if (!v.playing) return null;
    return { t: v.t, w: v.w ?? at, rate: v.speed * (v.reverse ? -1 : 1) };
  }

  /**
   * The slices named (all of them when none are), as they travel. A change (`delta`) of a slice that is an object
   * goes as the fields that changed (`p`) where that is much smaller: laid by the others over the session's value
   * they have (`base`). A heat slider dragged then sends its one number, not the whole heat settings each time.
   */
  private payload(keys?: string[], extra: Record<string, unknown> = {}, delta = false): string {
    const s: Record<string, unknown> = {};
    const p: Record<string, Record<string, unknown>> = {};
    const ver: Record<string, Ver> = {};
    for (const sl of this.env.slices()) {
      if ((keys && !keys.includes(sl.key)) || this.shut(sl)) continue;
      const v = sl.capture();
      const vv = this.ver.get(sl.key);
      if (vv) ver[sl.key] = vv;
      if (sl.clock) {
        s[sl.key] = { ...(v as object), t: this.said(sl), w: this.env.serverNow() };
        continue;
      }
      const json = JSON.stringify(v ?? null);
      // A whole view is for whoever asked: what the others have yet to get still differs from what they were told.
      if (!delta) {
        s[sl.key] = v;
        // The host's first change to it can go as its fields then: whoever is here was told the rest with the view.
        if (!this.base.has(sl.key) && this.hostId() === this.env.me()) this.base.set(sl.key, this.read.get(sl.key) ?? json);
        continue;
      }
      this.touched.set(sl.key, this.env.now());
      this.told.set(sl.key, { at: this.env.now(), n: 0 });
      const was = this.base.get(sl.key);
      this.base.set(sl.key, json);
      this.read.set(sl.key, json);
      const patch = was !== undefined ? patchOf(was, v) : null;
      if (patch && JSON.stringify(patch).length * 2 < json.length) {
        p[sl.key] = patch;
        const of = this.fields.get(sl.key) ?? { f: new Map<string, Ver>() };
        if (vv) for (const f of Object.keys(patch)) of.f.set(f, vv);
        this.fields.set(sl.key, of);
      } else {
        s[sl.key] = v;
        this.fields.set(sl.key, { all: vv, f: new Map() });
      }
    }
    return JSON.stringify({ l: this.lamport, s, ...(Object.keys(p).length ? { p } : {}), ver, ...extra });
  }

  /**
   * The slices named, or the whole view (`state`, `ask`), in as many messages as it takes. A whole view is one `state`
   * with what fits, the rest after it as changes that say they are of it (`st`): a member of an older app takes them
   * as any change. What fits in no message goes in pieces, which an older app leaves alone.
   */
  private post(kind: 'change' | 'state' | 'ask', keys?: string[], extra: Record<string, unknown> = {}, to?: number[]): void {
    const json = this.payload(keys, extra, kind === 'change');
    if (utf8(json) <= VIEW_BYTES) return this.env.send(kind, json, to);
    if (kind === 'ask') return this.pieces('ask', 'ask', json, to);
    const { s = {}, p = {}, ver = {}, l, ...rest } = JSON.parse(json) as { s?: Record<string, unknown>; p?: Record<string, unknown>; ver?: Record<string, Ver>; l: number };
    let first = true;
    let msg = { l, s: {} as Record<string, unknown>, p: {} as Record<string, unknown>, ver: {} as Record<string, Ver> };
    let size = utf8(JSON.stringify(rest)) + 200;
    // A viewer changes nobody's view: to someone looking through its eyes the rest is of its state all the same.
    const after = kind === 'change' || !this.readOnly() ? ('change' as const) : ('state' as const);
    const mark = kind === 'state' ? { st: 1 } : {};
    const flush = () => {
      if (first && kind === 'state') this.env.send('state', JSON.stringify({ ...msg, ...rest }), to);
      else if (Object.keys(msg.s).length + Object.keys(msg.p).length) this.env.send(after, JSON.stringify({ ...msg, ...mark }), to);
      first = false;
      msg = { l, s: {}, p: {}, ver: {} };
      size = 200;
    };
    const big: [string, string][] = [];
    for (const [where, from] of [['s', s], ['p', p]] as const)
      for (const [k, v] of Object.entries(from)) {
        const one = { [where]: { [k]: v }, ver: k in ver ? { [k]: ver[k] } : {} };
        const n = utf8(JSON.stringify(one));
        if (n > VIEW_BYTES - 400) {
          big.push([k, JSON.stringify({ l, ...one, ...mark })]);
          continue;
        }
        if (size + n > VIEW_BYTES) flush();
        msg[where][k] = v;
        if (k in ver) msg.ver[k] = ver[k];
        size += n;
      }
    flush();
    for (const [k, whole] of big) this.pieces(k, after, whole, to);
  }

  /** A message too big for one, in pieces: those of an earlier one of the same that have not gone are not sent any more. */
  private pieces(key: string, kind: 'change' | 'state' | 'ask', json: string, to?: number[]): void {
    const same = `${key}>${to?.join(',') ?? ''}`;
    this.outbox = this.outbox.filter((x) => x.key !== same);
    if (json.length > MAX_WHOLE) {
      this.note(`too big ${key}: ${json.length}`);
      this.onTooBig(key);
      return;
    }
    const id = ++this.bigId;
    // A watcher's request too: the server keeps back what it says as a change.
    const as = kind === 'state' || (kind === 'ask' && this.readOnly()) ? 'state' : 'change';
    for (const part of cutBig(json, id, kind, VIEW_BYTES)) this.outbox.push({ key: same, kind: as, json: part, to });
    this.note(`pieces ${key}: ${this.outbox.length}`);
  }

  /**
   * A change of this viewer's own (version `have`) the host still has not got (`theirs`) well after it went out: the
   * line was cut with it on the way. Said again, only what this viewer set. Left alone, this viewer's view stayed
   * different from everyone else's for the rest of the session: its version is the newest, so nothing mends it.
   */
  private sayAgain(s: ViewSlice, have: Ver, theirs: Ver | undefined, now: number): void {
    const k = s.key;
    const told = this.told.get(k);
    if (s.clock || have[1] !== this.env.me() || this.readOnly() || !told || told.n >= SAY_AGAIN || now - told.at < RESYNC_WAIT_MS) return;
    if (this.outbox.some((x) => x.key.startsWith(`${k}>`))) return;
    const of = this.fields.get(k);
    const json = this.base.get(k);
    if (!of || json === undefined) return;
    told.at = now;
    told.n++;
    const lost = (v: Ver | undefined) => !!v && v[1] === have[1] && newer(v, theirs);
    const value: unknown = JSON.parse(json);
    let what: Record<string, unknown>;
    if (lost(of.all) || !isObj(value)) what = { s: { [k]: value } };
    else {
      const p: Record<string, unknown> = {};
      for (const [f, v] of of.f) if (lost(v) && f in value) p[f] = value[f];
      if (!Object.keys(p).length) return;
      for (const f of Object.keys(p)) of.f.set(f, have);
      what = { s: {}, p: { [k]: p } };
    }
    this.note(`said again ${k}@${have.join('.')}`);
    const one = JSON.stringify({ l: this.lamport, ...what, ver: { [k]: have } });
    if (utf8(one) <= VIEW_BYTES) this.env.send('change', one);
    else this.pieces(k, 'change', one);
  }

  /** The fields of slice `k` this viewer set with its change `ver`, where that change set only some of them, or null. */
  private partly(k: string, ver: Ver): Record<string, unknown> | null {
    const of = this.fields.get(k);
    const same = (v: Ver | undefined) => !!v && v[0] === ver[0] && v[1] === ver[1];
    if (!of || ver[1] !== this.env.me() || same(of.all)) return null;
    const value: unknown = JSON.parse(this.base.get(k) ?? 'null');
    if (!isObj(value)) return null;
    const out: Record<string, unknown> = {};
    for (const [f, v] of of.f) if (same(v) && f in value) out[f] = value[f];
    return Object.keys(out).length ? out : null;
  }

  /** What still has to go: whole views asked for again too soon, and pieces, a few a second. */
  private sendRest(now: number): void {
    for (const to of [...this.owed]) if (now - (this.stated.get(to) ?? -Infinity) >= STATE_EVERY) this.sayState(to, now);
    if (this.piecesLeft < PIECES_AT_ONCE && this.tickNo % PIECE_TICKS === 0) this.piecesLeft++;
    while (this.outbox.length && this.piecesLeft > 0) {
      this.piecesLeft--;
      const x = this.outbox.shift()!;
      this.env.send(x.kind, x.json, x.to);
    }
  }

  private sayState(to: number, now: number): void {
    this.owed.delete(to);
    this.stated.set(to, now);
    this.post('state', undefined, this.stateExtra(), [to]);
  }

  /** A change goes to everyone when in sync (not a viewer's), else to those looking through this viewer's eyes only. */
  private out(kind: 'change' | 'clock', json: string): void {
    if (this.enabled && !this.readOnly()) this.env.send(kind, json);
    else if (this.watchers.size) this.env.send(kind, json, [...this.watchers]);
  }

  // ------------------------------------------------------------ in

  /** A view message from member `from`, passed on by the server at `at` (its clock). */
  receive(from: number, kind: 'change' | 'state' | 'ask' | 'want' | 'clock' | 'release', json: string, at: number): 'ask' | null {
    const whole = this.whole(from, kind, json);
    if (!whole) return null;
    json = whole.json;
    let msg: Record<string, unknown>;
    try {
      const v: unknown = json ? JSON.parse(json) : {};
      if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
      msg = v as Record<string, unknown>;
    } catch {
      return null;
    }
    if (typeof msg.l === 'number' && Number.isSafeInteger(msg.l) && msg.l > this.lamport) this.lamport = msg.l;
    switch (kind) {
      case 'want':
        if (msg.stop === true) this.watchers.delete(from);
        else {
          if (msg.watch === true) this.watchers.add(from);
          const now = this.env.now();
          if (now - (this.stated.get(from) ?? -Infinity) >= STATE_EVERY) this.sayState(from, now);
          else this.owed.add(from);
        }
        return null;
      case 'change':
        // The rest of the whole view this viewer asked for: as that is, its versions as they are.
        if (msg.st === 1 && this.took?.from === from && this.peek === null) {
          if (this.enabled) this.put(this.unkept(this.entries(msg, at), this.took.all, this.took.mend), from, false, true);
          return null;
        }
        this.change(from, msg, at);
        return null;
      case 'clock':
        if (msg.dg === 1 || msg.dg === 2) this.takeDigest(from, msg, at);
        else this.clockBeat(from, msg, at);
        return null;
      case 'state':
      case 'ask':
      case 'release':
        // The caller decides (a request card, a peek, joining).
        return kind === 'ask' ? 'ask' : null;
    }
  }

  /** The message as it is, or the one its pieces make once the last of them came; null until then. */
  whole<K extends string>(from: number, kind: K, json: string): { kind: K | 'change' | 'state' | 'ask'; json: string } | null {
    if (kind !== 'change' && kind !== 'state') return { kind, json };
    const w = this.parts.take(from, json, this.env.now());
    // The server lets a member who only watches say its view and ask, not change: its pieces make no change either.
    if (w?.kind === 'change' && kind !== 'change') return null;
    return w === undefined ? { kind, json } : w;
  }

  /** Whose whole view was last taken (`takeState`): what comes after it as its rest goes in the same way. */
  private took: { from: number; all: boolean; mend: boolean } | null = null;

  private unkept(entries: PendingChange['slices'], all: boolean, mend: boolean): PendingChange['slices'] {
    if (all || this.peek !== null) return entries;
    // The parts this viewer keeps to itself stay as they are (unless it asked for the whole view).
    for (const k of this.own) delete entries[k];
    // The view taken again to mend a difference: what changed here since it was said stays (still different once
    // things are calm, it is asked for again).
    if (mend)
      for (const [k, e] of Object.entries(entries)) {
        // A play or a pause of this viewer's own the host never got (the line was cut) is over: the clock everyone has.
        if (!this.fresh(k) && (CLOCK_KEYS.has(k) || !newer(this.ver.get(k), e.ver))) {
          const mine = this.partly(k, e.ver);
          if (mine && isObj(e.value)) e.value = { ...e.value, ...mine };
          continue;
        }
        delete entries[k];
        this.tried.delete(k);
        this.tried.delete(`${k}@`);
      }
    return entries;
  }

  /** The slices a message carries, with their versions; fields that changed (`p`) laid over the session's value this viewer has. */
  private entries(msg: Record<string, unknown>, at: number): PendingChange['slices'] {
    const out: PendingChange['slices'] = {};
    const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
    const s = obj(msg.s);
    const p = obj(msg.p);
    const ver = obj(msg.ver);
    const slices = this.env.slices();
    const known = new Set(slices.map((x) => x.key));
    for (const [k, value] of Object.entries(s)) {
      if (!known.has(k)) continue;
      out[k] = { value, ver: readVer(ver[k]) ?? [0, 0], at };
    }
    for (const [k, patch] of Object.entries(p)) {
      if (!known.has(k) || k in out || !patch || typeof patch !== 'object' || Array.isArray(patch)) continue;
      let was: unknown = null;
      try {
        was = JSON.parse(this.base.get(k) ?? 'null');
      } catch {
        /* none */
      }
      const base = was && typeof was === 'object' && !Array.isArray(was) ? was : slices.find((x) => x.key === k)?.capture();
      if (!base || typeof base !== 'object' || Array.isArray(base)) continue;
      out[k] = { value: { ...(base as object), ...(patch as object) }, ver: readVer(ver[k]) ?? [0, 0], at };
    }
    return out;
  }

  /**
   * What came for slice `k` (`e`; `patch`: only these fields of it) taken into the session's value here, field by
   * field: each field is of the latest change that set it, so everyone ends with the same whatever order two
   * members' changes came in. The value to put in, or null when all of it is older than what is here.
   */
  private merged(k: string, e: PendingChange['slices'][string], patch: unknown): PendingChange['slices'][string] | null {
    const mine = this.ver.get(k);
    const clock = this.env.slices().find((x) => x.key === k)?.clock;
    let was: unknown;
    try {
      was = JSON.parse(this.base.get(k) ?? 'null');
    } catch {
      was = null;
    }
    if (clock || !isObj(e.value) || (this.base.has(k) && !isObj(was))) {
      if (!newer(e.ver, mine)) return null;
      if (!clock) this.base.set(k, JSON.stringify(e.value ?? null));
      return e;
    }
    const of = this.fields.get(k) ?? { all: undefined, f: new Map<string, Ver>() };
    const base = isObj(was) ? was : null;
    let value: Record<string, unknown>;
    let next: { all?: Ver; f: Map<string, Ver> };
    if (isObj(patch)) {
      const taken = Object.keys(patch).filter((x) => newer(e.ver, of.f.get(x) ?? of.all));
      if (!taken.length) return null;
      value = { ...(base ?? e.value) };
      next = { all: of.all, f: new Map(of.f) };
      for (const x of taken) {
        value[x] = patch[x];
        next.f.set(x, e.ver);
      }
    } else {
      if (!newer(e.ver, of.all)) return null;
      value = { ...e.value };
      next = { all: e.ver, f: new Map() };
      for (const [x, v] of of.f)
        if (base && x in base && newer(v, e.ver)) {
          value[x] = base[x];
          next.f.set(x, v);
        }
    }
    const json = JSON.stringify(value);
    // Fields nobody has, one message after another: no slice says that much.
    if (json.length > MAX_WHOLE || Object.keys(value).length > MAX_ITEMS) return null;
    this.base.set(k, json);
    this.fields.set(k, next);
    return { value, ver: newer(e.ver, mine) ? e.ver : mine!, at: e.at };
  }

  private fresh(k: string): boolean {
    return this.env.now() - (this.touched.get(k) ?? -Infinity) < FRESH_MS;
  }

  /** The fields of slice `s` this viewer changed that the others have not been told yet, or null. */
  private unsent(s: ViewSlice): Record<string, unknown> | null {
    const k = s.key;
    if (s.clock || !this.enabled || this.peek !== null || this.own.has(k) || this.readOnly() || this.shut(s)) return null;
    if (!this.dirty.has(k) && (this.env.now() < this.quietUntil || this.tickNo < (this.keyQuiet.get(k) ?? -1))) return null;
    const was = this.read.get(k);
    const mine = was === undefined ? null : patchOf(was, s.capture());
    return mine && Object.keys(mine).length ? mine : null;
  }

  private change(from: number, msg: Record<string, unknown>, at: number): void {
    if (this.peek !== null) {
      if (from === this.peek) this.put(this.entries(msg, at), from, false);
      return;
    }
    if (!this.enabled) {
      this.note(`from ${from}: out of sync`);
      return;
    }
    const all = this.entries(msg, at);
    const patches = isObj(msg.p) ? msg.p : {};
    const fresh: PendingChange['slices'] = {};
    // The session's value now, kept or not here (the next change's fields are laid over it).
    for (const [k, e] of Object.entries(all)) {
      const m = this.merged(k, e, isObj(msg.s) && k in msg.s ? undefined : patches[k]);
      if (!m) continue;
      fresh[k] = m;
      if (from !== this.hostId()) this.touched.set(k, this.env.now());
    }
    this.note(
      `from ${from}: ${Object.entries(all)
        .map(([k, e]) => `${k}@${e.ver.join('.')}${k in fresh ? '' : ` old(${this.ver.get(k)?.join('.')})`}`)
        .join(',')}`,
    );
    if (!Object.keys(fresh).length) return;
    // Parts this viewer keeps to itself: asked about (or ignored); everything else goes in as it is.
    const asked: PendingChange['slices'] = {};
    for (const k of Object.keys(fresh)) {
      if (!this.own.has(k)) continue;
      if (this.askOwn) asked[k] = fresh[k];
      delete fresh[k];
    }
    if (Object.keys(asked).length) {
      // The newest of each slice waits; the answer takes them all.
      const p = this.pending ?? { from, slices: {} };
      p.from = from;
      for (const [k, e] of Object.entries(asked)) p.slices[k] = e;
      this.pending = p;
      this.onChange({ pending: true });
    }
    this.put(fresh, from, true);
  }

  private clockBeat(from: number, msg: Record<string, unknown>, at: number): void {
    const key = typeof msg.k === 'string' ? msg.k : '';
    const s = this.env.slices().find((x) => x.key === key && x.clock);
    const said = readClock(msg.v);
    if (!s || !said) return;
    const v = this.carriedOn(key, said, at);
    const mine = this.ver.get(key);
    // Only the clock this viewer took from that member (or the one it looks through).
    if (this.peek !== null ? from !== this.peek : !this.enabled || this.own.has(key) || !mine || mine[1] !== from) return;
    const local = (s.capture() ?? {}) as { playing?: boolean };
    if (!local.playing || !v.playing) return;
    // Played from one line: the line said again is taken when it is not the one played (a clock read anew),
    // eased over by the slice; the same line (the usual) changes nothing.
    if (s.clock!.drive) {
      const line = this.lineOf(v, at)!;
      const cur = this.anchors.get(key);
      const now = this.env.serverNow();
      const off = cur ? Math.abs(cur.t + ((now - cur.w) / 1000) * cur.rate - (line.t + ((now - line.w) / 1000) * line.rate)) : Infinity;
      if (!cur || cur.rate !== line.rate || off > (REANCHOR_MS / 1000) * Math.max(1e-3, Math.abs(line.rate))) {
        this.note(`line ${key} ${Number.isFinite(off) ? off.toFixed(3) : 'new'}`);
        this.drive(s, line);
        // Its time moved with the line: not a seek of this viewer's.
        this.rebase([key]);
      }
      return;
    }
    const want = this.timeNow(v, at);
    const drift = want - s.clock!.time();
    const k = Math.max(1, Math.abs(v.speed));
    if (Math.abs(drift) <= DRIFT * k) return;
    // A small drift is made up over a moment (the figures hurry or wait a little); a seek would make them hop.
    if (s.clock!.nudge && Math.abs(drift) <= CATCH_UP_MAX * k) {
      s.clock!.nudge(drift);
      return;
    }
    this.quietFor(key);
    s.clock!.seek(want);
    this.rebase([key]);
  }

  /** A clock's time now, from its value and when it was read (`w`), else when the server passed it on. */
  private timeNow(v: ClockValue, at: number): number {
    if (!v.playing) return v.t;
    const late = (v.w !== undefined ? Math.max(-2000, Math.min(3_600_000, this.env.serverNow() - v.w)) : Math.max(0, Math.min(10_000, this.env.serverNow() - at))) / 1000;
    return v.t + late * v.speed * (v.reverse ? -1 : 1);
  }

  /** Slices from someone else in: the view before them kept to go back to (`remember`); `adopt` takes their versions as they are. */
  private put(entries: PendingChange['slices'], from: number, remember: boolean, adopt = false): void {
    const keys = Object.keys(entries);
    if (!keys.length) return;
    if (remember) this.remember();
    const slices = this.env.slices();
    // This viewer's own changes on their way out stay on top of what comes in (a whole view taken: that, as it is).
    const own = new Map<string, Record<string, unknown>>();
    if (!adopt)
      for (const k of keys) {
        const s = slices.find((x) => x.key === k);
        const mine = s && isObj(entries[k].value) ? this.unsent(s) : null;
        if (mine) own.set(k, mine);
      }
    // One slice by itself that sets no other (a slider someone drags): nothing settles, so what this viewer changes
    // in it meanwhile is its own at once, not held back or put back as the stores' doing.
    const values = keys.filter((k) => !CLOCK_KEYS.has(k));
    const lone =
      !adopt && this.peek === null && values.length === 1 && !slices.find((x) => x.key === values[0])?.settles && this.tickNo > (this.keyQuiet.get(values[0]) ?? -1) && !(this.again && values[0] in this.again.values) ? values[0] : null;
    // The slices set, and those the stores set in turn when these change (a tab picks its mode).
    for (const k of keys) {
      if (k === lone) continue;
      this.quietFor(k);
      for (const x of slices.find((y) => y.key === k)?.settles ?? []) this.quietFor(x);
    }
    for (const k of keys) {
      const s = slices.find((x) => x.key === k);
      if (!s) continue;
      const e = entries[k];
      try {
        if (s.clock) {
          const said = readClock(e.value);
          if (!said) continue;
          const v = this.carriedOn(k, said, e.at);
          const was = (s.capture() ?? {}) as { playing?: boolean; speed?: number; reverse?: boolean };
          const wasPlaying = !!was.playing;
          const before = s.clock.time();
          s.apply(v);
          const now = this.env.now();
          const drag = !v.playing && !wasPlaying && now - (this.lastRemoteSeek.get(k) ?? -Infinity) < DRAG_MS;
          this.lastRemoteSeek.set(k, now);
          const want = this.timeNow(v, e.at);
          // Playing on at the same speed, a little off: eased onto the line (`lineClock`), not sought there - a seek
          // made the figures hop by the gap (live smoke 2026-12-13: a 6 s hop as the host's line came in).
          const ease =
            !!s.clock.drive &&
            (this.peek !== null || this.enabled) &&
            wasPlaying &&
            v.playing &&
            (was.speed ?? 1) === v.speed &&
            !!was.reverse === v.reverse &&
            Math.abs(before - want) <= PUT_EASE_S * Math.max(1, Math.abs(v.speed));
          // Paused, someone dragging the timeline: eased from step to step. Else the time, and playing, the line.
          if (drag && s.clock.glide) s.clock.glide(v.t);
          else if (!ease) s.clock.seek(want);
          if (this.peek !== null || this.enabled) this.drive(s, this.lineOf(v, e.at));
        } else s.apply(own.has(k) ? { ...(e.value as object), ...own.get(k) } : e.value);
      } catch {
        continue;
      }
      if (adopt || newer(e.ver, this.ver.get(k))) this.ver.set(k, e.ver);
      if (!s.clock) this.base.set(k, JSON.stringify(e.value ?? null));
      if (adopt && !s.clock) this.fields.set(k, { all: e.ver, f: new Map() });
      this.dirty.delete(k);
      if (own.has(k)) {
        this.ver.set(k, [++this.lamport, this.env.me()]);
        this.dirty.add(k);
      }
      if (!s.clock && k !== lone) {
        if (this.again?.own) this.again = null;
        this.again ??= { at: this.tickNo + QUIET_TICKS, values: {} };
        this.again.values[k] = own.has(k) ? { ...(e.value as object), ...own.get(k) } : e.value;
        this.again.at = this.tickNo + QUIET_TICKS;
      }
    }
    this.rebase(keys);
    // What it read before this viewer's own: those still differ from it, so the next to come in leaves them on top too.
    for (const [k, mine] of own) {
      const now = slices.find((x) => x.key === k)?.capture() as Record<string, unknown>;
      const said = entries[k].value as Record<string, unknown>;
      const was = { ...now };
      for (const f of Object.keys(mine)) was[f] = said[f] ?? null;
      this.read.set(k, JSON.stringify(was));
    }
    if (this.peek === null) for (const k of keys) if (k !== lone && !slices.find((x) => x.key === k)?.clock) this.putJson.set(k, this.last.get(k)?.json ?? '');
    this.onChange({ applied: { from, keys } });
  }

  /** What was just set is this viewer's reading now: not a change of its own. */
  private rebase(keys: string[]): void {
    const now = this.env.now();
    for (const s of this.env.slices()) {
      if (!keys.includes(s.key)) continue;
      this.last.set(s.key, {
        deps: s.deps(),
        json: JSON.stringify(s.capture() ?? null),
      });
      this.read.set(s.key, this.last.get(s.key)!.json);
      if (s.clock) {
        const v = (s.capture() ?? {}) as {
          playing?: boolean;
          speed?: number;
          reverse?: boolean;
        };
        this.times.set(s.key, {
          t: s.clock.time(),
          wall: now,
          playing: !!v.playing,
          rate: (v.playing ? (v.speed ?? 1) : 0) * (v.reverse ? -1 : 1),
        });
      }
    }
  }

  /** Puts a whole view in (an answer to "send me your view", a request taken): every slice, with its versions. */
  takeState(from: number, json: string, at: number, remember = true, all = false): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(json) as Record<string, unknown>;
      if (!msg || typeof msg !== 'object') return;
    } catch {
      return;
    }
    if (typeof msg.l === 'number' && Number.isSafeInteger(msg.l) && msg.l > this.lamport) this.lamport = msg.l;
    const entries = this.unkept(this.entries(msg, at), all, !remember);
    this.took = { from, all, mend: !remember };
    // Its versions as they are: this viewer takes the session's view, and what it changed
    // meanwhile on its own does not outrank the next change anyone makes.
    this.put(entries, from, remember, true);
  }

  /** The waiting changes (to parts kept to itself): in, or dropped. */
  answer(take: boolean): void {
    const p = this.pending;
    this.pending = null;
    if (take && p) {
      const fresh: PendingChange['slices'] = {};
      for (const [k, e] of Object.entries(p.slices)) if (newer(e.ver, this.ver.get(k)) || e.ver[0] === 0) fresh[k] = e;
      this.put(fresh, p.from, true);
    }
    this.onChange({ pending: false });
  }

  // ------------------------------------------------------------ going back

  private capture(): Saved {
    const values: Record<string, unknown> = {};
    const times: Record<string, number> = {};
    for (const s of this.env.slices()) {
      values[s.key] = s.capture();
      if (s.clock) times[s.key] = s.clock.time();
    }
    return { at: this.env.now(), values, times };
  }

  /** Keeps the view as it is to go back to; changes close together are one step. */
  remember(): void {
    const top = this.history[this.history.length - 1];
    if (top && this.env.now() - top.at < 1500) return;
    this.history.push(this.capture());
    if (this.history.length > HISTORY) this.history.shift();
  }

  /** Back to the view before the last one from someone else: this viewer's alone, not sent. */
  back(): boolean {
    const h = this.history.pop();
    if (!h) return false;
    this.restore(h);
    return true;
  }

  /** Every view kept dropped, back to the oldest (where this viewer was before the others changed it). */
  backToStart(): boolean {
    const h = this.history[0];
    if (!h) return false;
    this.history = [];
    this.restore(h);
    return true;
  }

  private restore(h: Saved): void {
    this.quietUntil = this.env.now() + QUIET_MS;
    this.putJson.clear();
    for (const s of this.env.slices()) {
      if (!(s.key in h.values)) continue;
      try {
        if (s.clock) {
          const v = h.values[s.key] as Omit<ClockValue, 't'>;
          s.apply({ ...v, t: h.times[s.key] ?? 0 });
          s.clock.seek(h.times[s.key] ?? 0);
        } else s.apply(h.values[s.key]);
      } catch {
        /* that slice stays as it is */
      }
    }
    this.rebase(this.env.slices().map((s) => s.key));
    const values: Record<string, unknown> = {};
    for (const s of this.env.slices()) if (!s.clock && s.key in h.values) values[s.key] = h.values[s.key];
    this.again = { at: this.tickNo + QUIET_TICKS, values, own: true };
    this.onChange({});
  }

  // ------------------------------------------------------------ requests out

  /** "Send me your view" to `to`; `watch` keeps their changes coming (looking through their eyes). */
  want(to: number, watch = false): void {
    this.env.send('want', JSON.stringify(watch ? { watch: true } : {}), [to]);
  }

  stopWatching(to: number): void {
    this.env.send('want', JSON.stringify({ stop: true }), [to]);
  }

  /** "Switch to my view", to the members named (everyone when none are). */
  ask(to: number[] = []): void {
    this.post('ask', undefined, {}, to);
  }

  /** The whole view as it travels (for the session file, a test). */
  state(): string {
    return this.payload();
  }

  /** Starts looking through member `id`'s eyes: this view kept to come back to. */
  startPeek(id: number): void {
    if (this.peek === null) this.history.push(this.capture());
    this.peek = id;
    this.want(id, true);
  }

  /** Back from looking through someone's eyes: the view from before. */
  endPeek(): void {
    const id = this.peek;
    if (id === null) return;
    this.peek = null;
    this.stopWatching(id);
    this.back();
  }

  /** Someone left: they look through no one's eyes here, nothing of theirs is waiting. */
  gone(id: number): void {
    this.watchers.delete(id);
    this.owed.delete(id);
    this.stated.delete(id);
    this.parts.drop(id);
    if (this.pending?.from === id) {
      this.pending = null;
      this.onChange({ pending: false });
    }
  }
}

/**
 * The fields of `v` (an object) that differ from `was` (JSON of an object), or null when a field went away or
 * either is not an object: then the whole value travels.
 */
export function patchOf(was: string, v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  let old: unknown;
  try {
    old = JSON.parse(was);
  } catch {
    return null;
  }
  if (!old || typeof old !== 'object' || Array.isArray(old)) return null;
  const o = old as Record<string, unknown>;
  const n = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!(k in n) || n[k] === undefined) return null;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(n)) {
    if (x === undefined) continue;
    if (!(k in o) || JSON.stringify(x) !== JSON.stringify(o[k])) out[k] = x;
  }
  return out;
}

// ---------------------------------------------------------------- checking what arrives

export interface ShapeOpts {
  /** Field names that may also be null (null means "all", say), and so may change between null and a value. */
  nullable?: ReadonlySet<string>;
  /** Field names that hold records (any keys) of plain values. */
  records?: ReadonlySet<string>;
}

const MAX_ITEMS = 10_000;
const MAX_TEXT = 400;

function plain(v: unknown): boolean {
  return v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= MAX_TEXT);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Whether `v` has the shape of `like` (the same types, objects with only its fields). */
function fits(like: unknown, v: unknown, opts: ShapeOpts, depth: number): boolean {
  if (depth > 8) return false;
  if (like === null || like === undefined) return plain(v) || (Array.isArray(v) && v.length <= MAX_ITEMS && v.every(plain));
  if (typeof like === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (typeof like === 'boolean') return typeof v === 'boolean';
  if (typeof like === 'string') return typeof v === 'string' && v.length <= MAX_TEXT;
  if (Array.isArray(like)) return Array.isArray(v) && v.length <= MAX_ITEMS && (like.length ? v.every((x) => fits(like[0], x, opts, depth + 1)) : v.every(plain));
  if (isObj(like)) return isObj(v) && Object.keys(v).every((k) => k in like && fits(like[k], v[k], opts, depth + 1));
  return false;
}

/**
 * `incoming` laid over `current`: only the fields `current` has, each only
 * when it has the same type (numbers finite, text and lists bounded, objects
 * field by field); anything else keeps the current value. What a member
 * sends can so never put a field, a type or a size here this viewer would
 * not have made itself.
 */
export function shaped<T>(current: T, incoming: unknown, opts: ShapeOpts = {}, depth = 0, name = ''): T {
  if (depth > 8) return current;
  const cur = current as unknown;
  if (name && opts.nullable?.has(name) && incoming === null) return null as T;
  if (name && opts.records?.has(name)) {
    if (!isObj(incoming)) return current;
    const keys = Object.keys(incoming);
    if (keys.length > MAX_ITEMS || !keys.every((k) => k.length <= MAX_TEXT && plain(incoming[k]))) return current;
    return { ...incoming } as T;
  }
  if (cur === null || cur === undefined) {
    if (plain(incoming)) return (name && opts.nullable?.has(name)) || incoming !== null ? (incoming as T) : current;
    if (name && opts.nullable?.has(name) && Array.isArray(incoming) && incoming.length <= MAX_ITEMS && incoming.every(plain)) return incoming as T;
    return current;
  }
  if (typeof cur === 'number') return (typeof incoming === 'number' && Number.isFinite(incoming) ? incoming : cur) as T;
  if (typeof cur === 'boolean') return (typeof incoming === 'boolean' ? incoming : cur) as T;
  if (typeof cur === 'string') return (typeof incoming === 'string' && incoming.length <= MAX_TEXT ? incoming : cur) as T;
  if (Array.isArray(cur)) {
    if (!Array.isArray(incoming) || incoming.length > MAX_ITEMS) return current;
    if (!cur.length) return (incoming.every(plain) ? incoming : cur) as T;
    // Each item as the first one here is; a list with one that is not stays as it was.
    return (incoming.every((x) => fits(cur[0], x, opts, depth + 1)) ? incoming.map((x) => shaped(cur[0], x, opts, depth + 1)) : cur) as T;
  }
  if (isObj(cur)) {
    if (!isObj(incoming)) return current;
    const out: Record<string, unknown> = { ...cur };
    for (const k of Object.keys(cur)) if (k in incoming && typeof cur[k] !== 'function') out[k] = shaped(cur[k], incoming[k], opts, depth + 1, k);
    return out as T;
  }
  return current;
}
