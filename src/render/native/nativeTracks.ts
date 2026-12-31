/**
 * The GPU tracks in the native viewport (Stage 5): what `webgpu/tracks.ts` does
 * on the page, split between the page and the viewport (`native/crates/viewport/src/tracks.rs`).
 *
 * The store goes over once (`viewport_tracks`): a begin message with the runs,
 * the draws' arguments and the meshes' ids (`gpuLayout.ts`, as the web lays
 * them out), then the tracks, keys and attitudes in slices of 4 MB, a few a
 * frame as `flushWrites` paces them on the web. Nothing is placed or drawn
 * until all of it is over. Each frame then carries the place shader's uniform
 * (written lane for lane as the web writes it) and the visibility bits when
 * they change: the viewport places every unit in a compute pass and draws one
 * indirect instanced draw a mesh with its figure pipeline. The CPU does nothing
 * per unit.
 *
 * The trails, drop lines and weapon streaks the place shader writes, the deaths'
 * marks (their own pass, from the store's markers sent with the keys) and the
 * far-off glyphs' run are drawn as the web draws them: the trail buffer is the
 * viewport's own to size (`tracks.rs` TrailRoom), and the frame's symbol settings ride in the section.
 *
 * A load the core holds more rows of than the page (`pageStep` > 1) is drawn from the core's keys
 * over every row (`gpuTracks/coreKeys.ts`): the app builds them from the dataset handle and hands
 * them to the viewport itself (`viewport_core_tracks`), answering each person's key range, spans
 * and first and last key time; only the track table made of those goes over (`BEGIN_CORE`). The
 * page's own store, from its rows, stays what the CPU reads (picks, labels, cards).
 *
 * A new dataset of the same rows (the sides lined up anew, the figure overlay standing in) keeps the
 * store drawn until the next is whole in the viewport (`Held`): the viewport keeps it too (`tracks.rs`
 * `held`), and the units never go for the frames the new store takes to go over
 * (`tools/check-figure-flicker.mjs`).
 * `?coretracks=1` takes the core's keys at `pageStep` 1 too (probes), `?coretracks=0` never.
 */

import { INSTANCE_STRIDE, type FigureMesh } from '../../figures/instances';
import { KEY_U32, KEYS_PER_BUFFER, sameKeys, sameRows, type GpuTrackStore } from '../gpuTracks/store';
import { personMeshes, TRACKS_UNIFORM_BYTES, trackRuns, writeTracksUniform } from '../gpuTracks/gpuLayout';
import { firstTrailRoom, TRAIL_TOLERANCE_PX, TRAIL_VERTEX_BYTES } from '../gpuTracks/trailWalk';
import { bitsFor, visWords } from '../gpuTracks/visibility';
import { nativeMeshId, SECTION, type PacketWriter } from './framePacket';
import { coreTracksRequest, coreTrackTable, parseCoreKeys, type CoreKeys, type CoreTracksRequest } from '../gpuTracks/coreKeys';
import type { FrameParams } from '../types';
import { handedOver, notTaken, untilTaken, waitAfter } from '../../data/handover';

/** Bytes a slice of the store carries (a quarter after each refusal, down to the least), and milliseconds a frame may spend sending them (as the web's `flushWrites`). */
const SLICE_BYTES = 4 * 1024 * 1024;
const LEAST_SLICE_BYTES = 64 * 1024;
const SLICE_MS = 3;

/** Message kinds (`tracks.rs`). */
const BEGIN = 0;
const SLICE = 1;
const FREE = 2;
const BEGIN_CORE = 3;
/**
 * The same store with another table and mesh list (models that came late, `store.ts` `fillSteps`): the viewport
 * shares the other store's keys, attitudes, guns and events, and only the table and the marks' colours go over
 * (`tracks.rs` `RETABLE`). Begun anew, every fill sent its 357 MB of keys again (43 War Thunder battles, 2026-12-22).
 */
const RETABLE = 4;

/** A mesh's flags in the begin and re-table messages (`tracks.rs`): its turrets name their guns; people are drawn with it. */
export const MESH_GUNS = 1;
export const MESH_PEOPLE = 2;

/**
 * The meshes of a begin or re-table message: their ids as the viewport knows them (`nativeMeshId`), every bit the id's,
 * then a word of flags each. Never a flag
 * in an id's own bits: the model worker's ids start at 1 << 30 (`store.ts`) and the darts' are below 0, and while the
 * people's flag was bit 30 of the id (2026-12-21), the viewport took it off every id, the worker's meshes went unknown
 * there and no unit the graphics card placed was drawn in the app (2026-12-22).
 * `people`: the meshes people are drawn with (`personMeshes`).
 */
export function meshWords(meshes: readonly Pick<FigureMesh, 'id' | 'guns'>[], people: readonly number[]): Uint32Array {
  const M = meshes.length;
  const w = new Uint32Array(2 * M);
  for (let m = 0; m < M; m++) {
    w[m] = nativeMeshId(meshes[m].id);
    w[M + m] = meshes[m].guns ? MESH_GUNS : 0;
  }
  for (const m of people) if (m >= 0 && m < M) w[M + m] |= MESH_PEOPLE;
  return w;
}

/** `localStorage['heat3d.retable'] = 'off'`: late models go over as whole stores again (probes: what it did before). */
function retableOff(): boolean {
  try {
    return globalThis.localStorage?.getItem('heat3d.retable') === 'off';
  } catch {
    return false;
  }
}

/** `?coretracks=`: 1 the core's keys whatever the page holds, 0 never; null as the load says. */
function coreTracksForced(): boolean | null {
  if (typeof location === 'undefined') return null;
  const v = new URLSearchParams(location.search).get('coretracks');
  return v === null ? null : v !== '0';
}

interface Slice {
  buffer: number;
  data: Uint8Array;
  /** Where `data` starts in the buffer, and how much of it is sent. */
  base: number;
  at: number;
}

type Send = (bytes: Uint8Array) => Promise<unknown>;

/** A store whole in the viewport, drawn while the next goes over. */
interface Held {
  id: number;
  store: GpuTrackStore;
  runRoom: Uint32Array;
  core: CoreKeys | null;
  coreAimAt: number;
  visSent: Uint32Array | null | undefined;
}
/** Asks the app to build the core's keys for a store (`viewport_core_tracks`): the answer's bytes. */
type AskCore = (args: { handle: number; id: number; req: CoreTracksRequest }) => Promise<unknown>;

/** What the last store drawn from the core's keys took (for probes). */
export interface CoreTracksInfo {
  keys: number;
  pageKeys: number;
  tolerance: number;
  samples: number;
  buildMs: number;
  /** From asking to the answer, the app's IPC included. */
  answerMs: number;
  /** Tracks of persons the page has no row of. */
  extra: number;
}

export class NativeTracks {
  private store: GpuTrackStore | null = null;
  private id = Math.floor(Math.random() * 2 ** 30);
  private slices: Slice[] = [];
  private runRoom: Uint32Array = new Uint32Array(0);
  private visSent: Uint32Array | null | undefined = undefined;
  private readonly u = new ArrayBuffer(TRACKS_UNIFORM_BYTES);
  /** Bytes the store holds on the GPU, as the viewport makes its buffers. */
  bytes = 0;
  /** The core's keys the store is drawn from (null: the page's own). */
  private core: CoreKeys | null = null;
  /** A store waiting for the core's keys. */
  private asking = 0;
  /** Where the core's aim keys start in the tracks' buffer (u32). */
  private coreAimAt = 0;
  /** The last store drawn from the core's keys, for probes. */
  coreInfo: CoreTracksInfo | null = null;
  /** Whether the store's section has gone in a frame (it is whole in the viewport). */
  private drawn = false;
  /** No store is begun before this (`performance.now()`): the page's memory was refused for the last one. */
  private waitUntil = -Infinity;
  /** How often in a row a store was refused, and a slice's bytes since. */
  private tries = 0;
  private sliceBytes = SLICE_BYTES;
  /** The store drawn before a new dataset, until the next one is whole (`Held`). */
  private held: Held | null = null;
  /**
   * Frames that drew no units though the GPU places some, after units were drawn once (flicker: the probes count it,
   * `tools/probe-user-way.mjs`; it must stay 0), and frames before the first store was whole (the load's own wait).
   */
  readonly frames = { undrawn: 0, beforeFirst: 0, held: 0 };
  private everDrawn = false;

  constructor(
    private readonly send: Send,
    private readonly askCore: AskCore | null = null,
    private readonly maxKeys: () => number = () => 0,
    /** Milliseconds to wait after the n-th refusal in a row. */
    private readonly pause: (tries: number) => number = waitAfter,
  ) {}

  /** Whether the store is still on its way. */
  get uploading(): boolean {
    return this.slices.length > 0 || this.posting > 0 || this.asking > 0;
  }

  /**
   * Messages one after the other: IPC calls in flight together may arrive in any order, and a
   * slice ahead of its store's begin message was dropped (the store never whole: nothing drawn).
   */
  private chain: Promise<unknown> = Promise.resolve();
  private posting = 0;
  private post(bytes: Uint8Array, always = false): void {
    const id = this.id;
    const count = this.store?.tracks ?? 0;
    this.posting++;
    // One the app did not take goes again before any after it, for as long as its store is wanted (`always`: a store let go).
    this.chain = this.chain
      .then(() => untilTaken({ key: `tracks ${id}`, kind: 'units', bytes: this.bytes, count }, () => this.send(bytes), () => always || (this.id === id && !!this.store), this.pause))
      .finally(() => this.posting--);
  }

  /**
   * A new dataset: the next frame's store goes over again. One whole in the viewport is kept and drawn
   * until then (`Held`; the viewport keeps it through its new dataset too); any other is let go.
   */
  reset(): void {
    if (this.store && this.drawn) {
      this.free();
      this.held = { id: this.id, store: this.store, runRoom: this.runRoom, core: this.core, coreAimAt: this.coreAimAt, visSent: this.visSent };
    } else if (this.store) this.post(new Uint8Array(new Uint32Array([FREE, this.id]).buffer), true);
    handedOver('tracks');
    this.tries = 0;
    this.waitUntil = -Infinity;
    this.store = null;
    this.slices = [];
    this.bytes = 0;
    this.core = null;
    this.drawn = false;
    this.visSent = undefined;
  }

  /** The held store let go (the next one is drawn). */
  private free(): void {
    if (!this.held) return;
    this.post(new Uint8Array(new Uint32Array([FREE, this.held.id]).buffer), true);
    this.held = null;
  }

  /**
   * The store's arrays as the viewport's buffers take them, in their order (tracks, keys, keys past
   * the first buffer, attitudes, the deaths' marks and their colours, every turret's rows, the events;
   * `webgpu/tracks.ts` upload), each buffer's pieces one after the other: as they are, no copy of them made.
   */
  private arrays(s: GpuTrackStore): Uint32Array[][] {
    // The turret and gun keys after the tracks in the same buffer (`store.ts`).
    const trackWords = s.keysAim ? [s.trackData, s.keysAim] : [s.trackData];
    const keysA = s.keysA.subarray(0, Math.min(s.keys, KEYS_PER_BUFFER) * KEY_U32);
    const keysA1 = s.keys > KEYS_PER_BUFFER ? s.keysA.subarray(KEYS_PER_BUFFER * KEY_U32, s.keys * KEY_U32) : new Uint32Array(4);
    const mk = s.markers && s.markers.count ? s.markers : null;
    const marks = mk ? new Uint32Array(mk.data.buffer, mk.data.byteOffset, mk.data.length) : new Uint32Array(0);
    const rest = [keysA, keysA1, s.keysB, marks, mk ? mk.colour : new Uint32Array(0), s.guns ?? new Uint32Array(0), s.events ? new Uint32Array(s.events.data.buffer, s.events.data.byteOffset, s.events.data.length) : new Uint32Array(0)];
    return [trackWords, ...rest.map((a) => [a])];
  }

  private queue(buffer: number, pieces: Uint32Array[]): void {
    let base = 0;
    for (const a of pieces) {
      if (a.byteLength > 0) this.slices.push({ buffer, data: new Uint8Array(a.buffer, a.byteOffset, a.byteLength), base, at: 0 });
      base += a.byteLength;
    }
  }

  /**
   * Whether store `s` is drawn from the core's keys: a load the core holds more rows of than the
   * page, in the app (turret, gun and gear keys too, built by the core over every row).
   */
  private wantsCore(s: GpuTrackStore): boolean {
    const n = s.dataset.native;
    const force = coreTracksForced();
    return !!this.askCore && !!n && force !== false && (n.pageStep > 1 || (force === true && s.extraFrom === undefined)) && s.tracks > 0 && this.maxKeys() > 0;
  }

  /** A new store: the begin message now (or once the core's keys are built), its arrays a slice at a time from there on. */
  private begin(s: GpuTrackStore, triangleBudget: number): void {
    this.id = (this.id + 1) >>> 0;
    this.store = s;
    this.slices = [];
    this.visSent = undefined;
    this.core = null;
    this.drawn = false;
    if (!this.wantsCore(s)) {
      this.begun(s, triangleBudget, null);
      return;
    }
    const id = this.id;
    const t0 = performance.now();
    this.asking++;
    void this.askCore!({ handle: s.dataset.native!.handle, id, req: coreTracksRequest(s.dataset, this.maxKeys(), s) })
      .then((got) => {
        if (this.store !== s || this.id !== id) return;
        const buf = got as ArrayBuffer;
        const k = buf && buf.byteLength > 0 ? parseCoreKeys(buf) : null;
        if (k) this.coreInfo = { keys: k.keys, pageKeys: s.keys, tolerance: k.tolerance, samples: k.samples, buildMs: k.buildMs, answerMs: performance.now() - t0, extra: 0 };
        this.begun(s, triangleBudget, k);
      })
      .catch((e: unknown) => {
        console.warn('native viewport: core tracks', e);
        if (this.store === s && this.id === id) this.begun(s, triangleBudget, null);
      })
      .finally(() => this.asking--);
  }

  /**
   * `beginWith`, and what follows where the page has no memory for it (its arrays end at about 15.75 GB, `pageRoom.ts`):
   * room is made and the store begun again a little later, in smaller slices. Taken as sent, 43 battles showed not one unit, and nothing
   * said why (2026-12-21).
   */
  private begun(s: GpuTrackStore, triangleBudget: number, k: CoreKeys | null): void {
    try {
      this.beginWith(s, triangleBudget, k);
    } catch (e) {
      this.refused(e);
      this.store = null;
      this.post(new Uint8Array(new Uint32Array([FREE, this.id]).buffer), true);
      this.slices = [];
      this.bytes = 0;
      this.core = null;
    }
  }

  /** An allocation refused: counted, said, and nothing sent for a while, then in smaller slices. Anything else is thrown on. */
  private refused(e: unknown): void {
    if (!(e instanceof RangeError)) throw e;
    this.tries++;
    this.sliceBytes = Math.max(LEAST_SLICE_BYTES, this.sliceBytes >> 2);
    const left = this.slices.reduce((n, sl) => n + sl.data.byteLength - sl.at, 0);
    notTaken('tracks', { kind: 'units', count: this.store?.tracks ?? 0, bytes: this.bytes, sent: this.slices.length ? Math.max(0, this.bytes - left) : 0, tries: this.tries }, e);
    this.waitUntil = performance.now() + this.pause(this.tries);
  }

  /** The begin message for `s`, drawn from the core's keys `k` or (null) the page's own. */
  private beginWith(s: GpuTrackStore, triangleBudget: number, k: CoreKeys | null): void {
    this.core = k;
    const arrays = this.arrays(s);
    // What the runs are laid out for: the page's tracks, or the core's with those the page has no row of.
    let laid = s;
    if (k) {
      // The table only; the core's chunk spans follow it, its keys and attitudes are the viewport's already.
      const ct = coreTrackTable(s, k);
      arrays[0] = [ct.table];
      arrays[1] = arrays[2] = arrays[3] = [];
      laid = { ...s, tracks: ct.tracks, meshTracks: ct.meshTracks };
      k.tracks = ct.tracks;
      this.coreAimAt = ct.table.length + k.chunkU32;
      if (this.coreInfo) this.coreInfo.extra = ct.extra;
    }
    const bytesIn = (pieces: Uint32Array[]) => pieces.reduce((n, a) => n + a.byteLength, 0);
    const r = trackRuns(laid, triangleBudget);
    this.bytes = arrays.reduce((n, a) => n + bytesIn(a), 0) + (k ? (k.keys * 3 + k.chunkU32) * 4 : 0) + r.total * INSTANCE_STRIDE * 4 + firstTrailRoom(s.tracks, Infinity) * TRAIL_VERTEX_BYTES;
    this.runRoom = r.runRoom;
    const M = s.meshes.length;
    const head = 5 + arrays.length;
    const w = new Uint32Array(head + 2 * M + r.runsData.length + r.argsInit.length);
    w.set([k ? BEGIN_CORE : BEGIN, this.id, laid.tracks, M, Math.max(4, 2 * visWords(laid))], 0);
    arrays.forEach((a, i) => (w[5 + i] = bytesIn(a)));
    // The meshes' ids, then their flags: guns named, people drawn with it (their blobs behind walls, `peopleThrough.ts`).
    w.set(meshWords(s.meshes, personMeshes(laid)), head);
    w.set(r.runsData, head + 2 * M);
    w.set(r.argsInit, head + 2 * M + r.runsData.length);
    this.post(new Uint8Array(w.buffer));
    arrays.forEach((a, i) => this.queue(i, a));
  }

  /**
   * `s`, the drawn store with another table and mesh list: held and drawn while the viewport makes the new one over
   * the same keys (`RETABLE`), only its table and the marks' colours sent. Sent as a whole store where the page has no
   * memory for the message (`begun`).
   */
  private retable(s: GpuTrackStore, triangleBudget: number): void {
    const was = this.store!;
    this.free();
    this.held = { id: this.id, store: was, runRoom: this.runRoom, core: this.core, coreAimAt: this.coreAimAt, visSent: this.visSent };
    const from = this.id;
    this.id = (this.id + 1) >>> 0;
    this.store = s;
    this.slices = [];
    this.visSent = undefined;
    this.drawn = false;
    try {
      const k = this.core;
      const table = k ? coreTrackTable(s, k) : null;
      const laid = table ? { ...s, tracks: table.tracks, meshTracks: table.meshTracks } : s;
      const r = trackRuns(laid, triangleBudget);
      this.runRoom = r.runRoom;
      const tableWords = table ? table.table : s.trackData;
      const mk = s.markers && s.markers.count ? s.markers : null;
      const colours = mk ? mk.colour : new Uint32Array(0);
      const sizes = [tableWords.byteLength, 0, 0, 0, 0, colours.byteLength, 0, 0];
      const M = s.meshes.length;
      const head = 6 + sizes.length;
      const w = new Uint32Array(head + 2 * M + r.runsData.length + r.argsInit.length);
      w.set([RETABLE, this.id, laid.tracks, M, Math.max(4, 2 * visWords(laid)), ...sizes, from], 0);
      w.set(meshWords(s.meshes, personMeshes(laid)), head);
      w.set(r.runsData, head + 2 * M);
      w.set(r.argsInit, head + 2 * M + r.runsData.length);
      this.bytes = tableWords.byteLength + colours.byteLength + r.total * INSTANCE_STRIDE * 4;
      this.post(new Uint8Array(w.buffer));
      this.queue(0, [tableWords]);
      this.queue(5, [colours]);
      this.retables++;
    } catch (e) {
      this.refused(e);
      this.store = null;
      this.post(new Uint8Array(new Uint32Array([FREE, this.id]).buffer), true);
      this.slices = [];
      this.bytes = 0;
    }
  }

  /** Stores sent as a new table over kept keys (`retable`), for probes. */
  retables = 0;

  /** Slices while this frame's time lasts (at least one). */
  private flush(): void {
    const until = performance.now() + SLICE_MS;
    let sent = 0;
    while (this.slices.length > 0 && (sent === 0 || performance.now() < until)) {
      const sl = this.slices[0];
      const n = Math.min(this.sliceBytes, sl.data.byteLength - sl.at);
      const msg = new Uint8Array(16 + n);
      new Uint32Array(msg.buffer, 0, 4).set([SLICE, this.id, sl.buffer, sl.base + sl.at]);
      msg.set(sl.data.subarray(sl.at, sl.at + n), 16);
      this.post(msg);
      sl.at += n;
      sent += n;
      if (sl.at >= sl.data.byteLength) this.slices.shift();
    }
  }

  /**
   * The frame's `tracks` section, once the store is whole in the viewport; `meshFor` sends what
   * the meshes still lack (and keeps the ones there from being let go). `all`: the last packet
   * was not sent, so the visibility bits go again.
   */
  write(w: PacketWriter, p: FrameParams, meshFor: (m: FigureMesh) => boolean, all: boolean): void {
    const drew = this.writeTracks(w, p, meshFor, all);
    if (drew === 'none') return;
    if (drew === 'held') this.frames.held++;
    if (drew !== 'nothing') this.everDrawn = true;
    else if (p.gpuTracks!.store.tracks > 0) {
      if (this.everDrawn) {
        this.frames.undrawn++;
        this.undrawnWhy[this.why] = (this.undrawnWhy[this.why] ?? 0) + 1;
      } else this.frames.beforeFirst++;
    }
  }

  /** Frames that drew no units after the first had, by what they waited for (probes). */
  readonly undrawnWhy: Record<string, number> = {};
  private why = '';

  /** `write`'s work: what the frame drew - the store, the held one, nothing though units are placed, or none asked for. */
  private writeTracks(w: PacketWriter, p: FrameParams, meshFor: (m: FigureMesh) => boolean, all: boolean): 'store' | 'held' | 'nothing' | 'none' {
    if (all) {
      this.visSent = undefined;
      if (this.held) this.held.visSent = undefined;
    }
    const g = p.gpuTracks;
    if (!g) {
      // No units placed by the GPU any more (another mode, the figures off): the held store is not needed.
      this.free();
      handedOver('tracks');
      return 'none';
    }
    const s = g.store;
    let h = this.held;
    // The engine still on the held store (the new one is being built): drawn from it as before.
    if (h && s === h.store && this.store === null) {
      h.visSent = this.section(w, p, g, meshFor, h.id, h.store, h.runRoom, h.core, h.coreAimAt, h.visSent);
      return 'held';
    }
    if (this.store && this.store !== s && sameKeys(this.store, s) && this.slices.length === 0 && this.asking === 0) {
      // Recoloured: only the tracks' table (and the marks' colours) again, not the keys.
      this.store = s;
      const a = this.arrays(s);
      this.queue(0, this.core ? [coreTrackTable(s, this.core).table] : a[0]);
      this.queue(5, a[5]);
    }
    if (this.store && this.store !== s && this.drawn && sameRows(this.store, s) && !retableOff()) {
      // Models that came late: the table and the mesh list anew, the keys the viewport has kept. While the last
      // messages are still on their way the store there is drawn on, and the new table goes after them.
      if (this.slices.length > 0 || this.asking > 0 || this.posting > 0) {
        const cur = this.store;
        this.visSent = this.section(w, p, { ...g, store: cur }, meshFor, this.id, cur, this.runRoom, this.core, this.coreAimAt, this.visSent);
        return 'store';
      }
      this.retable(s, g.triangleBudget);
    }
    if (this.store !== s) {
      // Another store of the same dataset (models came late): the one drawn is held as over a new dataset.
      if (this.store && this.drawn) this.reset();
      if (performance.now() >= this.waitUntil) this.begin(s, g.triangleBudget);
    }
    h = this.held;
    if (this.slices.length > 0 && performance.now() >= this.waitUntil) {
      try {
        this.flush();
      } catch (e) {
        this.refused(e);
      }
    }
    // Not until every message is taken: a frame's IPC call is not in the chain, and a section ahead
    // of its store lost its visibility bits (sent once) - nothing was drawn.
    // A store whole and drawn already (its colours go again) is drawn on while a refused slice waits.
    // A store whole and drawn takes what goes again (its table recoloured, a refused slice) in place, drawn on meanwhile:
    // waiting for it drew no unit for those frames (43 War Thunder battles, 2026-12-22).
    const ready = this.slices.length === 0 && this.posting === 0 && this.asking === 0;
    if (this.store !== s || (!this.drawn && !ready)) {
      // Meanwhile the held store, placed for this frame (its own visibility bits: the new store's may be laid out otherwise).
      if (!h) {
        this.why = this.store !== s ? (this.store ? 'other store' : 'no store') : this.asking > 0 ? 'core keys' : this.slices.length > 0 ? 'slices' : 'posting';
        if (performance.now() < this.waitUntil) this.why += ', no memory';
        return 'nothing';
      }
      h.visSent = this.section(w, p, { ...g, store: h.store, visible: s.tracks === h.store.tracks ? g.visible : null }, meshFor, h.id, h.store, h.runRoom, h.core, h.coreAimAt, h.visSent);
      return 'held';
    }
    this.free();
    this.drawn = true;
    if (this.tries > 0 && this.slices.length === 0) {
      this.tries = 0;
      this.sliceBytes = SLICE_BYTES;
      handedOver('tracks');
    }
    this.visSent = this.section(w, p, g, meshFor, this.id, s, this.runRoom, this.core, this.coreAimAt, this.visSent);
    return 'store';
  }

  /** The `tracks` section for store `s` of id `id`; the visibility bits it sent (they go again only when they change). */
  private section(
    w: PacketWriter,
    p: FrameParams,
    g: NonNullable<FrameParams['gpuTracks']>,
    meshFor: (m: FigureMesh) => boolean,
    id: number,
    s: GpuTrackStore,
    runRoom: Uint32Array,
    core: CoreKeys | null,
    coreAimAt: number,
    visSent: Uint32Array | null | undefined,
  ): Uint32Array | null {
    for (let m = 0; m < s.meshes.length; m++) if (runRoom[m] > 0) meshFor(s.meshes[m]);
    writeTracksUniform(this.u, g, p.viewProjRel, p.origin, { trailRoom: 0 /* the viewport's own (`tracks.rs`) */, trailTolerance: TRAIL_TOLERANCE_PX, marks: (s.markers?.count ?? 0) > 0 });
    // Drawn from the core's keys: its aim keys follow its chunk spans after the table (`tracks.rs`).
    const tracks = core?.tracks ?? s.tracks;
    if (core) {
      const ui = new Uint32Array(this.u);
      ui[41] = coreAimAt;
      // With the tracks the page has no row of: they were in the table and never drawn.
      ui[28] = tracks;
      if (ui[42]) ui[42] = visWords({ tracks });
    }
    w.open(SECTION.tracks);
    w.word(id);
    w.words(new Uint32Array(this.u));
    const vis = g.visible ?? null;
    if (vis && vis !== visSent) {
      const bits = tracks === s.tracks ? vis : bitsFor(vis, visWords(s), visWords({ tracks }));
      const n = Math.min(bits.length, 2 * visWords({ tracks }));
      w.word(n);
      w.words(bits, n);
    } else {
      w.word(0);
    }
    // The far-off glyphs' run, drawn with the frame's symbol settings when there are any (`drawGlyphs`).
    const sym = p.symbols ?? null;
    w.word(sym ? 1 : 0);
    if (sym) {
      w.float(sym.style);
      w.float(sym.mode);
      w.float(sym.ticks ? 1 : 0);
      w.reserveFloats(64).set(sym.sides.subarray(0, 64));
    }
    w.close();
    return vis;
  }
}
