/**
 * Pack models' atlases on the GPU (`figures/skinLayout.ts`), for every
 * renderer (WebGPU, WebGL2, the native viewport): asked for by the meshes a
 * frame draws that carry one (`FigureMesh.skin`: a model's builds drawn big
 * on screen; far and small figures draw their vertex colours and never ask),
 * made in a worker (`figures/skinWorker.ts`), written to the GPU a slice a
 * frame within `perFrame` bytes, and drawn from the frame they are whole.
 *
 * Within a budget (`FIGURE_SKIN_BUDGET`, about a dozen of the largest
 * atlases): past it, atlases not drawn for a while go first, oldest first; one
 * drawn lately is never let go for another, which then waits (and its figure
 * keeps its colours). Nothing here reads anything back from the GPU, and no
 * frame writes more than `perFrame` bytes of atlases.
 *
 * A model with normal or metal/roughness maps has a second texture beside its
 * atlas, the surface atlas at half the size (`SkinRef.surface`): made with it,
 * written after it, counted with it, and drawn from once both are whole. It is
 * left out (the atlas made without it) where surface maps are off
 * (`setSurfaceMaps`: a weak machine), and not drawn from while frames run late
 * (`surfaceMapsFrame`).
 */

import { lookSkin, skinBytes, SKIN_LEVELS, surfaceSize, type SkinRef } from '../figures/skinLayout';
import { lookFor, sceneLookContext } from '../figures/looks';
import type { SkinAnswer, SkinAsk } from '../figures/skinWorker';
import { bc7Bytes } from '../figures/bc7';

/** GPU bytes all renderers' figure atlases may take together (RGBA8 with mip levels; a 2048 x 2048 atlas is 22 MB). */
export const FIGURE_SKIN_BUDGET = 256 * 1024 * 1024;
/** Atlases made at once (each is a model's file read, its images decoded and drawn). */
const BUILDS_AT_ONCE = 2;
/** Frames an atlas is not drawn before it may go to make room. */
const IDLE_FRAMES = 120;
/** Frames an atlas is not drawn before it goes anyway (as meshes do, `webgpu/figures.ts`). */
const DROP_FRAMES = 1800;

/** What a renderer does with an atlas: makes its texture (and its surface atlas's, `surface` its size), writes rows of a level, lets it go. */
export interface SkinGpu<T> {
  create(w: number, h: number, levels: number, surface: { w: number; h: number } | null, packed: boolean): T;
  /** Rows `y` to `y + rows` of mip level `level` (its width `w >> level`), RGBA8, or for a `packed` texture BC7 blocks (`y` a multiple of 4); `layer` 1: of the surface atlas. */
  write(tex: T, level: number, y: number, rows: number, data: Uint8Array, layer: 0 | 1): void;
  destroy(tex: T): void;
  /** The card reads BC7: atlases are compressed to a quarter once they are here (`figures/bc7.ts`). */
  packs?(): boolean;
}

let budget = FIGURE_SKIN_BUDGET;
/** Sets the atlases' GPU budget, bytes (0: no atlases; figures keep their colours). */
export function setFigureSkinBudget(bytes: number): void {
  budget = Math.max(0, bytes);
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
 * atlas pipelines draw), and start again after 5 s under 16.5 ms - never on and off frame to frame.
 */
export function surfaceMapsFrame(frameMs: number, now = performance.now()): void {
  if (frameMs > 21) {
    late = true;
    onTimeSince = 0;
  } else if (late) {
    if (frameMs >= 16.5) onTimeSince = 0;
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

type State = 'wanted' | 'building' | 'uploading' | 'ready';

interface Entry<T> {
  ref: SkinRef;
  state: State;
  bytes: number;
  used: number;
  tex?: T;
  /** It is drawn compressed, or never will be (`no`: the compressed one could not be made). */
  packed?: boolean | 'no';
  /** What is on its way to the card: the atlas itself, or (while that is drawn) the compressed one to take its place. */
  load?: Load<T>;
  /** Bytes of the surface atlas (counted in `bytes`). */
  surfaceBytes: number;
  /** Asked for, and no room for it at the last frame's start (it waits for an atlas to go). */
  blocked?: boolean;
}

interface Load<T> {
  tex?: T;
  packed: boolean;
  /** The atlas's levels, then its surface atlas's. */
  levels: Uint8Array[];
  /** How many of `levels` are the atlas's. */
  base: number;
  level: number;
  row: number;
}

/** Bytes of an atlas as BC7, its surface atlas with it. */
export function packedBytes(ref: SkinRef): number {
  const of = (w: number, h: number) => Array.from({ length: SKIN_LEVELS }, (_, l) => bc7Bytes(Math.max(1, w >> l), Math.max(1, h >> l))).reduce((a, b) => a + b, 0);
  const s = surfaceSize(ref.w, ref.h);
  return of(ref.w, ref.h) + (ref.surface ? of(s.w, s.h) : 0);
}

/** Blocks are 4 x 4: an atlas whose sides are no multiple of it stays as it is. */
const packable = (ref: SkinRef) => {
  const s = surfaceSize(ref.w, ref.h);
  return ref.w % 4 === 0 && ref.h % 4 === 0 && (!ref.surface || (s.w % 4 === 0 && s.h % 4 === 0));
};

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
function bytesInUse(): number {
  let n = 0;
  for (const s of stores) n += s.bytes;
  return n;
}

export class FigureSkins<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private frame = 0;
  /** GPU bytes of this store's atlases (made, or being written). */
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
    const ref = effective(asked.looks ? lookFor(asked, sceneLookContext(), lookSkin)! : asked);
    if (failed.has(ref.key)) return null;
    let e = this.entries.get(ref.key);
    if (!e) {
      const s = surfaceSize(ref.w, ref.h);
      const surfaceBytes = ref.surface ? skinBytes(s.w, s.h) : 0;
      e = { ref, state: 'wanted', bytes: skinBytes(ref.w, ref.h) + surfaceBytes, surfaceBytes, used: this.frame };
      this.entries.set(ref.key, e);
    }
    e.used = this.frame;
    return e.state === 'ready' ? e.tex! : null;
  }

  /** Whether this store has an atlas whole on the GPU. */
  has(key: string): boolean {
    return this.entries.get(key)?.state === 'ready';
  }

  /** Whether atlases are on their way (asked for, being made or written). */
  get busy(): boolean {
    for (const e of this.entries.values()) if (e.state === 'building' || e.state === 'uploading' || (e.state === 'wanted' && !e.blocked && this.frame - e.used <= 2)) return true;
    return false;
  }

  /** A frame's start: atlases asked for started within the budget, atlases on their way written within `perFrame`. */
  pump(): void {
    this.frame++;
    // Long unused: gone, budget or not.
    for (const [k, e] of this.entries) if (this.frame - e.used > DROP_FRAMES) this.drop(k, e);
    for (const e of this.entries.values()) {
      if (e.state !== 'wanted' || building >= BUILDS_AT_ONCE) continue;
      // Only what the frame drew lately; an atlas asked for once and gone from view is not made.
      if (this.frame - e.used > 2) continue;
      e.blocked = bytesInUse() + e.bytes > budget && !this.makeRoom(e.bytes);
      if (e.blocked) continue;
      this.start(e);
    }
    let room = this.perFrame;
    for (const e of this.entries.values()) {
      if (room <= 0) break;
      if (e.load) room = this.upload(e, e.load, room);
    }
    this.packNext();
  }

  private start(e: Entry<T>): void {
    e.state = 'building';
    this.bytes += e.bytes;
    building++;
    void buildAtlas(e.ref, this.gpu.packs?.() && packable(e.ref) ? 'ready' : undefined).then((a) => {
      building--;
      if (this.entries.get(e.ref.key) !== e) return;
      if (a.bad) badImages += a.bad;
      if (!a.levels || a.w !== e.ref.w || a.h !== e.ref.h || a.levels.length !== SKIN_LEVELS || (e.ref.surface && a.surface?.length !== SKIN_LEVELS)) {
        if (a.error) console.warn(`figure atlas ${e.ref.key}: ${a.error}`);
        failed.add(e.ref.key);
        this.drop(e.ref.key, e);
        return;
      }
      if (a.packed) this.weigh(e, packedBytes(e.ref));
      e.load = this.loadOf(e, a);
      e.state = 'uploading';
    });
  }

  private loadOf(e: Entry<T>, a: SkinAnswer): Load<T> {
    return { packed: a.packed === true, levels: e.ref.surface ? [...a.levels!, ...a.surface!] : a.levels!, base: a.levels!.length, level: 0, row: 0 };
  }

  /** An atlas counted at another size from now on: a compressed one. */
  private weigh(e: Entry<T>, bytes: number): void {
    this.bytes += bytes - e.bytes;
    e.surfaceBytes = Math.round((e.surfaceBytes * bytes) / e.bytes);
    e.bytes = bytes;
  }

  /** The next atlas drawn lately is compressed, one at a time; it is drawn as it is until the other is whole on the card. */
  private packNext(): void {
    if (!this.gpu.packs?.() || packing) return;
    for (const e of this.entries.values()) {
      if (e.state !== 'ready' || e.packed || e.load || this.frame - e.used > IDLE_FRAMES) continue;
      if (!packable(e.ref)) {
        e.packed = 'no';
        continue;
      }
      packing = true;
      void packAtlas(e.ref).then((a) => {
        packing = false;
        if (this.entries.get(e.ref.key) !== e) return;
        if (!a.packed || a.levels?.length !== SKIN_LEVELS || (e.ref.surface && a.surface?.length !== SKIN_LEVELS)) e.packed = 'no';
        else e.load = this.loadOf(e, a);
      });
      return;
    }
  }

  /** Writes rows of an atlas on its way within `room` bytes; what is left of the room. */
  private upload(e: Entry<T>, l: Load<T>, room: number): number {
    // Made here, in the frame's own work, not where the worker's answer came in.
    const s = surfaceSize(e.ref.w, e.ref.h);
    l.tex ??= this.gpu.create(e.ref.w, e.ref.h, SKIN_LEVELS, e.ref.surface ? s : null, l.packed);
    // Compressed rows go four at a time, a row of blocks.
    const by = l.packed ? 4 : 1;
    while (room > 0 && l.level < l.levels.length) {
      const layer = l.level >= l.base ? 1 : 0;
      const level = l.level - (layer ? l.base : 0);
      const lw = Math.max(1, (layer ? s.w : e.ref.w) >> level);
      const lh = Math.max(1, (layer ? s.h : e.ref.h) >> level);
      const line = l.packed ? Math.ceil(lw / 4) * 16 : lw * 4;
      const rows = Math.min(lh - l.row, by * Math.max(1, Math.floor(room / line)));
      const data = l.levels[l.level].subarray((l.row / by) * line, Math.ceil((l.row + rows) / by) * line);
      this.gpu.write(l.tex, level, l.row, rows, data, layer);
      room -= data.byteLength;
      l.row += rows;
      if (l.row >= lh) {
        l.level++;
        l.row = 0;
      }
    }
    if (l.level >= l.levels.length) {
      // Whole: drawn from now on, the one it replaces let go.
      const was = e.tex;
      e.tex = l.tex;
      e.load = undefined;
      e.state = 'ready';
      if (l.packed) {
        if (was) this.weigh(e, packedBytes(e.ref));
        e.packed = true;
      }
      if (was) this.gpu.destroy(was);
    }
    return room;
  }

  /** Lets atlases not drawn lately go, oldest first, until `need` more bytes fit; whether they do. */
  private makeRoom(need: number): boolean {
    const idle = [...this.entries].filter(([, e]) => e.state === 'ready' && this.frame - e.used > IDLE_FRAMES).sort((a, b) => a[1].used - b[1].used);
    for (const [k, e] of idle) {
      if (bytesInUse() + need <= budget) break;
      this.drop(k, e);
    }
    return bytesInUse() + need <= budget;
  }

  private drop(k: string, e: Entry<T>): void {
    if (e.tex) this.gpu.destroy(e.tex);
    if (e.load?.tex) this.gpu.destroy(e.load.tex);
    if (e.state !== 'wanted') this.bytes -= e.bytes;
    e.tex = undefined;
    e.load = undefined;
    this.entries.delete(k);
  }

  /** The atlases here: whole on the GPU, on their way (being made, being written), waiting for room, and their megabytes. */
  state(): { ready: number; coming: number; making: number; waiting: number; mb: number; surfaceMb: number } {
    let ready = 0;
    let coming = 0;
    let making = 0;
    let waiting = 0;
    let surface = 0;
    for (const e of this.entries.values()) {
      if (e.state !== 'wanted') surface += e.surfaceBytes;
      if (e.state === 'ready') ready++;
      else if (e.state === 'wanted') waiting++;
      else {
        coming++;
        if (e.state === 'building') making++;
      }
    }
    return { ready, coming, making, waiting, mb: Math.round(this.bytes / 1e5) / 10, surfaceMb: Math.round(surface / 1e5) / 10 };
  }

  dispose(): void {
    for (const [k, e] of [...this.entries]) this.drop(k, e);
    stores.delete(this as FigureSkins<unknown>);
  }
}

/** Whether an atlas is whole on the GPU in any renderer: what draws only with its atlas (a car's decals) waits for it. */
export function figureSkinReady(ref: SkinRef): boolean {
  for (const s of stores) if (s.has(ref.key)) return true;
  return false;
}

/**
 * Every renderer's atlases together (for probes and the resources view): counts, megabytes (surface atlases included,
 * and on their own), the budget, images that failed, whether surface maps are made and drawn.
 */
export function figureSkinsState(): { ready: number; coming: number; making: number; waiting: number; failed: number; badImages: number; mb: number; surfaceMb: number; budgetMb: number; surfaceMaps: boolean; surfaceDrawn: boolean } {
  const out = { ready: 0, coming: 0, making: 0, waiting: 0, failed: failed.size, badImages, mb: 0, surfaceMb: 0, budgetMb: Math.round(budget / 1e6), surfaceMaps, surfaceDrawn: surfaceMapsDrawn() };
  for (const s of stores) {
    const x = s.state();
    out.ready += x.ready;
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
