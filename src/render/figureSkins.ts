/**
 * Pack models' atlases on the GPU (`figures/skinLayout.ts`), for every
 * renderer (WebGPU, WebGL2, the native viewport): asked for by the meshes a
 * frame draws that carry one (`FigureMesh.skin`: a model's builds drawn big
 * on screen; far and small figures draw their vertex colours and never ask),
 * made in a worker (`figures/skinWorker.ts`), written to the GPU a slice a
 * frame within `perFrame` bytes, and drawn from the frame they are whole.
 *
 * Within the room there is (`skinRoom.ts`: in the app what the card has free, in
 * a browser a cap), every model drawn has its atlas; where they do not all fit
 * at full size, those smaller on screen are drawn from a smaller level. An atlas
 * changes its size, or its uncompressed form for the compressed one, only once
 * the new one is whole on the card, so a figure never goes without in between.
 * Atlases not drawn for a while go first, oldest first. Nothing here reads
 * anything back from the GPU, and no frame writes more than `perFrame` bytes.
 *
 * A model with normal or metal/roughness maps has a second texture beside its
 * atlas, the surface atlas at half the size (`SkinRef.surface`): made with it,
 * written after it, counted with it, and drawn from once both are whole. It is
 * left out (the atlas made without it) where surface maps are off
 * (`setSurfaceMaps`: a weak machine), and not drawn from while frames run late
 * (`surfaceMapsFrame`).
 */

import { knownHostMemory } from '../data/hostMemory';
import { currentHeld } from '../data/memory';
import { lookSkin, nextSkinRound, SKIN_LEVELS, skinSizeOf, surfaceSize, type SkinRef } from '../figures/skinLayout';
import { lookFor, sceneLookContext } from '../figures/looks';
import type { SkinAnswer, SkinAsk } from '../figures/skinWorker';
import { appSkinRoom, FIGURE_SKIN_BUDGET, LAST_STEP, packable, shareSkins, skinStepBytes } from './skinRoom';

export { FIGURE_SKIN_BUDGET };
/** Atlases made at once (each is a model's file read, its images decoded and drawn). */
const BUILDS_AT_ONCE = 2;
/** Frames an atlas is not drawn before it may go to make room. */
const IDLE_FRAMES = 120;
/** Frames an atlas is not drawn before it goes anyway in a browser (as meshes do, `webgpu/figures.ts`); the app keeps it while there is room. */
const DROP_FRAMES = 1800;
/** Frames between two looks at how the room is shared out, and the fewest an atlas keeps its size unless the room is gone. */
const SHARE_FRAMES = 60;
const KEEP_SIZE_FRAMES = 300;
/** Frames a texture stays after another took its place: a picture on its way may still draw from it (the native viewport's own frames). */
const LEAVE_FRAMES = 10;
/** After an unload, when what nothing drew since goes, ms. */
const RELEASE_MS = 20_000;

/** What a renderer does with an atlas: makes its texture (and its surface atlas's, `surface` its size), writes rows of a level, lets it go. */
export interface SkinGpu<T> {
  create(w: number, h: number, levels: number, surface: { w: number; h: number } | null, packed: boolean): T;
  /** Rows `y` to `y + rows` of mip level `level` (its width `w >> level`), RGBA8, or for a `packed` texture BC7 blocks (`y` a multiple of 4); `layer` 1: of the surface atlas. */
  write(tex: T, level: number, y: number, rows: number, data: Uint8Array, layer: 0 | 1): void;
  destroy(tex: T): void;
  /** The card reads BC7: atlases are compressed to a quarter once they are here (`figures/bc7.ts`). */
  packs?(): boolean;
}

const inApp = () => typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis;

let budget: number | null = null;
/** Sets the atlases' GPU budget, bytes, in place of the room there is (0: no atlases; figures keep their colours); null: the room again. */
export function setFigureSkinBudget(bytes: number | null): void {
  budget = bytes === null ? null : Math.max(0, bytes);
}

let packs = true;
/** Compression off or on (for comparing pictures); the atlases here are made again. Also `localStorage['heat3d.figureBc7'] = 'off'` before the start. */
export function setSkinPacking(on: boolean): void {
  if (on === packs) return;
  packs = on;
  for (const s of stores) s.dropAll();
}
try {
  if (globalThis.localStorage?.getItem('heat3d.figureBc7') === 'off') packs = false;
} catch {
  // No storage: on.
}

let roomFor: unknown;
let appRoom: number | null = null;
/** Bytes all renderers' atlases may take now. In the app: worked out with each reading of the machine, against what they held then. */
function room(): number {
  if (budget !== null) return budget;
  if (!inApp()) return FIGURE_SKIN_BUDGET;
  const host = knownHostMemory();
  if (host !== roomFor) {
    roomFor = host;
    appRoom = appSkinRoom(host, currentHeld(), figureSkinBytes());
  }
  return appRoom ?? FIGURE_SKIN_BUDGET;
}

/** Whether surface atlases are made: off on a machine that says it has little memory (`navigator.deviceMemory` under 4). */
let surfaceMaps = !(typeof navigator !== 'undefined' && typeof (navigator as { deviceMemory?: number }).deviceMemory === 'number' && (navigator as { deviceMemory?: number }).deviceMemory! < 4);
/** Turns surface maps (normal and metal/roughness maps, figures and levels) on or off; atlases asked for from now on follow. */
export function setSurfaceMaps(on: boolean): void {
  surfaceMaps = on;
}
export function surfaceMapsOn(): boolean {
  return surfaceMaps;
}

/** Frames run late (`surfaceMapsFrame`): surface maps not drawn from, till frames have been on time a while. */
let late = false;
let onTimeSince = 0;
/**
 * The frame interval (ms, smoothed) at a frame's start: past 21 ms the surface maps stop being drawn from (the plain
 * atlas pipelines draw), and start again after 5 s under 16.5 ms - never on and off frame to frame. A 60 Hz display
 * never goes under that: there 5 s of frames on time whose measured work leaves `room` (`LevelGovernor.room`).
 */
export function surfaceMapsFrame(frameMs: number, now = performance.now(), room = false): void {
  if (frameMs > 21) {
    late = true;
    onTimeSince = 0;
  } else if (late) {
    if (frameMs >= 16.5 && !(room && frameMs < 18)) onTimeSince = 0;
    else if (!onTimeSince) onTimeSince = now;
    else if (now - onTimeSince > 5000) late = false;
  }
}
/** Whether a frame draws from the surface atlases it has. */
export function surfaceMapsDrawn(): boolean {
  return surfaceMaps && !late;
}

const flatRefs = new WeakMap<SkinRef, SkinRef>();
/** The ref an atlas is made for: without its surface atlas where surface maps are off. */
function effective(ref: SkinRef): SkinRef {
  if (!ref.surface || surfaceMaps) return ref;
  let f = flatRefs.get(ref);
  if (!f) flatRefs.set(ref, (f = { ...ref, key: `${ref.key}|flat`, surface: false }));
  return f;
}

interface Entry<T> {
  ref: SkinRef;
  used: number;
  /** The longest on screen since the room was last shared out, and then. */
  px: number;
  size: number;
  /** The step (`skinRoom.ts`) it is to be drawn at, and the frame it last changed. */
  want: number;
  changed: number;
  /** What it is drawn from. */
  tex?: T;
  bytes: number;
  step: number;
  packed: boolean;
  /** The compressed one could not be made: it stays as it is. */
  unpackable?: boolean;
  /** It is being made; its bytes are counted already. */
  building: number;
  /** On its way to the card: the first one, or the one to take the other's place. */
  load?: Load<T>;
}

interface Load<T> {
  tex?: T;
  packed: boolean;
  step: number;
  bytes: number;
  /** The atlas's levels from its step on, then its surface atlas's. */
  levels: Uint8Array[];
  /** How many of `levels` are the atlas's. */
  base: number;
  level: number;
  row: number;
}

let packing = false;
let worker: Worker | null | undefined;
/** Compresses, one atlas at a time, beside the one that makes them: a figure never waits for its atlas behind it. */
let packer: Worker | null | undefined;
let nextAsk = 1;
let building = 0;
const answers = new Map<number, (a: SkinAnswer) => void>();
/** Atlases that could not be made this visit: their figures keep their colours, never asked again. */
const failed = new Set<string>();
let badImages = 0;
const stores = new Set<FigureSkins<unknown>>();

function skinPacker(): Worker | null {
  if (packer !== undefined) return packer;
  try {
    packer = typeof Worker === 'undefined' ? null : new Worker(new URL('../figures/skinWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    packer = null;
  }
  return packer;
}

function packAtlas(ref: SkinRef): Promise<SkinAnswer> {
  if (builder) return builder(ref, 'make');
  const w = skinPacker();
  if (!w) return Promise.resolve({ id: 0, error: 'no worker' });
  return new Promise((resolve) => {
    w.onmessage = (e: MessageEvent<SkinAnswer>) => resolve(e.data);
    w.onerror = () => {
      packer = null;
      resolve({ id: 0, error: 'atlas packer failed' });
    };
    const ask: SkinAsk = { id: 0, skin: ref, packed: 'make' };
    w.postMessage(ask);
  });
}

function skinWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = typeof Worker === 'undefined' ? null : new Worker(new URL('../figures/skinWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  if (worker) {
    worker.onmessage = (e: MessageEvent<SkinAnswer>) => {
      const done = answers.get(e.data.id);
      answers.delete(e.data.id);
      done?.(e.data);
    };
    worker.onerror = () => {
      for (const done of answers.values()) done({ id: 0, error: 'atlas worker failed' });
      answers.clear();
      worker = null;
    };
  }
  return worker;
}

/** Makes atlases in place of the worker (tests); null: the worker again. */
type SkinBuilder = (ref: SkinRef, packed?: SkinAsk['packed']) => Promise<SkinAnswer>;
let builder: SkinBuilder | null = null;
export function setSkinBuilder(b: SkinBuilder | null): void {
  builder = b;
  packing = false;
  failed.clear();
}

function buildAtlas(ref: SkinRef, packed?: SkinAsk['packed']): Promise<SkinAnswer> {
  if (builder) return builder(ref, packed);
  const w = skinWorker();
  if (!w) return Promise.resolve({ id: 0, error: 'no worker' });
  const id = nextAsk++;
  return new Promise((resolve) => {
    answers.set(id, resolve);
    const ask: SkinAsk = { id, skin: ref, ...(packed ? { packed } : {}) };
    w.postMessage(ask);
  });
}

/** Bytes every renderer's atlases take on the GPU (resident or on their way there). */
export function figureSkinBytes(): number {
  let n = 0;
  for (const s of stores) n += s.bytes;
  return n;
}

export class FigureSkins<T> {
  private readonly entries = new Map<string, Entry<T>>();
  /** Replaced, drawn from no more: let go a few frames later. */
  private leaving: { tex: T; bytes: number; at: number }[] = [];
  private frame = 0;
  private shared = -Infinity;
  private sharedRoom = -1;
  /** GPU bytes of this store's atlases (made, or being made and written). */
  bytes = 0;

  constructor(
    private readonly gpu: SkinGpu<T>,
    private readonly perFrame: number,
  ) {
    stores.add(this as FigureSkins<unknown>);
  }

  /**
   * The texture of a mesh's atlas once it is whole on the GPU; null until then (it is asked for) or for a mesh without
   * one. Call for each mesh drawn: what is drawn stays, what is not may go. A model with looks given its default ref is
   * drawn in the look the level picks (`figures/looks.ts`).
   */
  get(asked: SkinRef | undefined): T | null {
    if (!asked) return null;
    // A model with looks, drawn without one picked for the unit: the look the level picks (`figures/looks.ts`).
    const look = asked.looks ? lookFor(asked, sceneLookContext(), lookSkin)! : asked;
    const ref = effective(look);
    if (failed.has(ref.key)) return null;
    let e = this.entries.get(ref.key);
    if (!e) {
      e = { ref, used: this.frame, px: 0, size: 0, want: LAST_STEP, changed: -Infinity, bytes: 0, step: 0, packed: false, building: 0 };
      this.entries.set(ref.key, e);
      this.shared = -Infinity;
    }
    e.used = this.frame;
    e.px = Math.max(e.px, skinSizeOf(asked), skinSizeOf(look));
    return e.tex ?? null;
  }

  /** Whether this store has an atlas whole on the GPU. */
  has(key: string): boolean {
    return this.entries.get(key)?.tex !== undefined;
  }

  /** Whether atlases are on their way (asked for, being made or written), or one still has to go. */
  get busy(): boolean {
    if (this.leaving.length) return true;
    for (const e of this.entries.values()) if (e.building || e.load || (!e.tex && room() > 0 && this.frame - e.used <= 2)) return true;
    return false;
  }

  /** A frame's start: the room shared out, atlases asked for started, those on their way written within `perFrame`. */
  pump(): void {
    this.frame++;
    if (this.leaving.length) this.leave(LEAVE_FRAMES);
    // Long unused: gone, room or not (in the app only when the room is wanted: coming back into view, it is there at once).
    if (!inApp()) for (const [k, e] of this.entries) if (this.frame - e.used > DROP_FRAMES) this.drop(k, e);
    const all = room();
    if (this.frame - this.shared >= SHARE_FRAMES || all !== this.sharedRoom) this.share(all);
    if (all > 0)
      for (const e of this.entries.values()) {
        if (building >= BUILDS_AT_ONCE) break;
        // Only what the frame drew lately; an atlas asked for once and gone from view is not made.
        if (!e.tex && !e.load && !e.building && this.frame - e.used <= 2) this.start(e);
      }
    let left = this.perFrame;
    for (const e of this.entries.values()) {
      if (left <= 0) break;
      if (e.load) left = this.upload(e, e.load, left);
    }
    this.change(all);
  }

  private canPack(e: Entry<T>): boolean {
    return packs && !e.unpackable && this.gpu.packs?.() === true && packable(e.ref);
  }

  /** Bytes for this store: the room less what the other renderers' atlases take. */
  private mine(all: number): number {
    return all - (figureSkinBytes() - this.bytes);
  }

  /** Works out the step of every atlas drawn lately; those not drawn go, the oldest first, before one drawn gets smaller. */
  private share(all: number): void {
    this.shared = this.frame;
    this.sharedRoom = all;
    nextSkinRound();
    const mine = this.mine(all);
    const drawn: { key: string; bytes: number[]; side: number; px: number; now: number | null }[] = [];
    const idle: [string, Entry<T>][] = [];
    let full = 0;
    let kept = 0;
    for (const [key, e] of this.entries) {
      if (this.frame - e.used > IDLE_FRAMES) {
        idle.push([key, e]);
        kept += e.bytes + e.building + (e.load?.bytes ?? 0);
        continue;
      }
      if (e.px > 0) e.size = e.px;
      e.px = 0;
      const packed = this.canPack(e);
      const bytes = Array.from({ length: LAST_STEP + 1 }, (_, i) => skinStepBytes(e.ref, packed, i));
      full += bytes[0];
      drawn.push({ key, bytes, side: Math.max(e.ref.w, e.ref.h), px: e.size, now: e.tex ? e.step : null });
    }
    idle.sort((a, b) => a[1].used - b[1].used);
    for (const [k, e] of idle) {
      if (full + kept <= mine) break;
      kept -= e.bytes + e.building + (e.load?.bytes ?? 0);
      this.drop(k, e);
    }
    for (const [key, step] of shareSkins(drawn, Math.max(0, mine - kept))) this.entries.get(key)!.want = step;
  }

  private start(e: Entry<T>): void {
    e.building = skinStepBytes(e.ref, false, this.rawStep(e));
    this.bytes += e.building;
    building++;
    void buildAtlas(e.ref, this.canPack(e) ? 'ready' : undefined).then((a) => {
      building--;
      if (this.entries.get(e.ref.key) !== e) return;
      if (a.bad) badImages += a.bad;
      this.bytes -= e.building;
      e.building = 0;
      if (!this.whole(e, a)) {
        if (a.error) console.warn(`figure atlas ${e.ref.key}: ${a.error}`);
        failed.add(e.ref.key);
        this.drop(e.ref.key, e);
        return;
      }
      this.send(e, a, a.packed ? e.want : this.rawStep(e));
    });
  }

  /** An uncompressed atlas's step: the one it is to have, or the first below it that fits now (compressed, it grows again). */
  private rawStep(e: Entry<T>): number {
    const free = room() - figureSkinBytes();
    let step = e.want;
    while (step < LAST_STEP && skinStepBytes(e.ref, false, step) > free) step++;
    return step;
  }

  private whole(e: Entry<T>, a: SkinAnswer): boolean {
    return a.w === e.ref.w && a.h === e.ref.h && a.levels?.length === SKIN_LEVELS && (!e.ref.surface || a.surface?.length === SKIN_LEVELS);
  }

  /** An atlas that was made goes to the card from level `step` on. */
  private send(e: Entry<T>, a: SkinAnswer, step: number): void {
    const levels = a.levels!.slice(step);
    const packed = a.packed === true;
    const bytes = skinStepBytes(e.ref, packed, step);
    this.bytes += bytes;
    e.load = { packed, step, bytes, levels: e.ref.surface ? [...levels, ...a.surface!.slice(step)] : levels, base: levels.length, level: 0, row: 0 };
  }

  /** The next atlas to be compressed or drawn at another size, one at a time, the ones that give room first; it is drawn as it is until the other is whole on the card. */
  private change(all: number): void {
    if (packing || all <= 0) return;
    const inUse = figureSkinBytes();
    let next: Entry<T> | null = null;
    let gives = -Infinity;
    for (const e of this.entries.values()) {
      if (!e.tex || e.load || this.frame - e.used > IDLE_FRAMES) continue;
      const pack = this.canPack(e);
      if (e.step === e.want && e.packed === pack) continue;
      // A new size only after a while, except where the room is gone.
      if (e.packed === pack && inUse <= all && this.frame - e.changed < KEEP_SIZE_FRAMES) continue;
      const bytes = skinStepBytes(e.ref, pack, e.want);
      if (bytes > e.bytes && inUse + bytes > all) continue;
      if (e.bytes - bytes > gives) {
        gives = e.bytes - bytes;
        next = e;
      }
    }
    if (!next) return;
    const e = next;
    const pack = this.canPack(e);
    packing = true;
    void (pack ? packAtlas(e.ref) : buildAtlas(e.ref)).then((a) => {
      packing = false;
      if (this.entries.get(e.ref.key) !== e || e.load) return;
      e.changed = this.frame;
      if (!this.whole(e, a) || (pack && !a.packed)) {
        if (pack) e.unpackable = true;
        this.shared = -Infinity;
      } else this.send(e, a, e.want);
    });
  }

  /** Writes rows of an atlas on its way within `left` bytes; what is left of them. */
  private upload(e: Entry<T>, l: Load<T>, left: number): number {
    // Made here, in the frame's own work, not where the worker's answer came in.
    const s = surfaceSize(e.ref.w, e.ref.h);
    const at = (n: number) => Math.max(1, n >> l.step);
    l.tex ??= this.gpu.create(at(e.ref.w), at(e.ref.h), l.base, e.ref.surface ? { w: at(s.w), h: at(s.h) } : null, l.packed);
    // Compressed rows go four at a time, a row of blocks.
    const by = l.packed ? 4 : 1;
    while (left > 0 && l.level < l.levels.length) {
      const layer = l.level >= l.base ? 1 : 0;
      const level = l.level - (layer ? l.base : 0);
      const lw = Math.max(1, (layer ? s.w : e.ref.w) >> (l.step + level));
      const lh = Math.max(1, (layer ? s.h : e.ref.h) >> (l.step + level));
      const line = l.packed ? Math.ceil(lw / 4) * 16 : lw * 4;
      const rows = Math.min(lh - l.row, by * Math.max(1, Math.floor(left / line)));
      const data = l.levels[l.level].subarray((l.row / by) * line, Math.ceil((l.row + rows) / by) * line);
      this.gpu.write(l.tex, level, l.row, rows, data, layer);
      left -= data.byteLength;
      l.row += rows;
      if (l.row >= lh) {
        l.level++;
        l.row = 0;
      }
    }
    if (l.level >= l.levels.length) {
      // Whole: drawn from now on; the one it replaces goes a few frames later.
      if (e.tex !== undefined) this.leaving.push({ tex: e.tex, bytes: e.bytes, at: this.frame });
      Object.assign(e, { tex: l.tex, bytes: l.bytes, step: l.step, packed: l.packed, load: undefined });
    }
    return left;
  }

  /** Replaced textures let go once `after` frames have passed. */
  private leave(after: number): void {
    this.leaving = this.leaving.filter((o) => {
      if (this.frame - o.at < after) return true;
      this.bytes -= o.bytes;
      this.gpu.destroy(o.tex);
      return false;
    });
  }

  private drop(k: string, e: Entry<T>): void {
    if (e.tex !== undefined) this.gpu.destroy(e.tex);
    if (e.load?.tex !== undefined) this.gpu.destroy(e.load.tex);
    this.bytes -= e.bytes + e.building + (e.load?.bytes ?? 0);
    e.tex = undefined;
    e.load = undefined;
    this.entries.delete(k);
  }

  /** The data was unloaded: what nothing draws from now on goes after a while, as the meshes do (`meshBudget.ts` `releaseUndrawn`). */
  release(): void {
    const since = this.frame;
    setTimeout(() => {
      for (const [k, e] of this.entries) if (e.used <= since) this.drop(k, e);
      this.leave(0);
    }, RELEASE_MS);
  }

  dropAll(): void {
    for (const [k, e] of [...this.entries]) this.drop(k, e);
    this.leave(0);
  }

  /**
   * The atlases here: whole on the GPU (of them compressed; drawn lately at a smaller size than full), on their way
   * (being made, being written), asked for, and their megabytes.
   */
  state(): { ready: number; packed: number; smaller: number; coming: number; making: number; waiting: number; mb: number; surfaceMb: number } {
    const n = { ready: 0, packed: 0, smaller: 0, coming: 0, making: 0, waiting: 0 };
    let surface = 0;
    for (const e of this.entries.values()) {
      if (e.tex !== undefined) {
        n.ready++;
        if (e.packed) n.packed++;
        if (e.step > 0 && e.want > 0 && this.frame - e.used <= IDLE_FRAMES) n.smaller++;
        surface += e.bytes - skinStepBytes({ w: e.ref.w, h: e.ref.h }, e.packed, e.step);
      } else if (e.load || e.building) {
        n.coming++;
        if (e.building) n.making++;
      } else n.waiting++;
    }
    return { ...n, mb: Math.round(this.bytes / 1e5) / 10, surfaceMb: Math.round(surface / 1e5) / 10 };
  }

  dispose(): void {
    this.dropAll();
    stores.delete(this as FigureSkins<unknown>);
  }
}

/** Whether an atlas is whole on the GPU in any renderer: what draws only with its atlas (a car's decals) waits for it. */
export function figureSkinReady(ref: SkinRef): boolean {
  for (const s of stores) if (s.has(ref.key)) return true;
  return false;
}

/**
 * Every renderer's atlases together (for probes and the Memory panel): counts, megabytes (surface atlases included,
 * and on their own), the room there is, images that failed, whether surface maps are made and drawn.
 */
export function figureSkinsState(): ReturnType<FigureSkins<unknown>['state']> & { failed: number; badImages: number; budgetMb: number; surfaceMaps: boolean; surfaceDrawn: boolean } {
  const out = { ready: 0, packed: 0, smaller: 0, coming: 0, making: 0, waiting: 0, failed: failed.size, badImages, mb: 0, surfaceMb: 0, budgetMb: Math.round(room() / 1e6), surfaceMaps, surfaceDrawn: surfaceMapsDrawn() };
  for (const s of stores) {
    const x = s.state();
    out.ready += x.ready;
    out.packed += x.packed;
    out.smaller += x.smaller;
    out.coming += x.coming;
    out.making += x.making;
    out.waiting += x.waiting;
    out.mb += x.mb;
    out.surfaceMb += x.surfaceMb;
  }
  out.mb = Math.round(out.mb * 10) / 10;
  out.surfaceMb = Math.round(out.surfaceMb * 10) / 10;
  return out;
}
