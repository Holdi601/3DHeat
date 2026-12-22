/**
 * The page's figure models kept between uses, within a byte budget (FB12-R stability): pack models
 * (`packModels.ts` adopted), figures built by the builder worker (`built`), the GPU tracks' kinds
 * (`render/gpuTracks/store.ts` kindJobs) and the finest builds. Kept by last use; over the budget the
 * least recently used go, a few at a time when the page is idle (never all at once on a frame).
 *
 * Never let go: one drawn in the last `idleMs` (renderers stamp each mesh they draw, `noteDrawn`),
 * one asked for in that time, and one whose meshes a live holder still draws from (a GPU tracks store's
 * mesh list, `registerMeshHolder`): its memory would stay anyway, and asked again it would be built twice.
 * One let go comes back when it is asked for again (built again by its worker). Its GPU copy goes on its
 * own (each renderer frees meshes not drawn for 600 frames, `render/webgpu/figures.ts`).
 */

import { knownHostMemory } from '../data/hostMemory';
import { cardRoomBeside, currentHeld } from '../data/memory';
import type { FigureMesh } from './instances';
import { hasVertices, meshBytes } from './meshVertices';
import type { Template } from './kit';

/** A mesh as renderers stamp it: the frame clock (ms) it was last drawn at. */
type Stamped = FigureMesh & { drawn?: number };

let frameNow = 0;

/** The frame's clock (`residency.ts` notePlayback, each engine frame). */
export function noteFrameTime(now: number): void {
  frameNow = now;
}

/** A renderer drew `m` this frame (cheap: a field on the mesh, no lookup). */
export function noteDrawn(m: FigureMesh): void {
  (m as Stamped).drawn = frameNow;
}

/** When `m` was last drawn (frame clock, ms); -Infinity: never. */
export function drawnAt(m: FigureMesh): number {
  return (m as Stamped).drawn ?? -Infinity;
}

/** Something that draws from meshes for as long as it lives (a GPU tracks store's mesh list). */
export interface MeshHolder {
  holdsMesh(m: FigureMesh): boolean;
}

const holders = new Set<WeakRef<MeshHolder>>();

/** Keeps the meshes `h` holds from being let go while `h` lives (held weakly: a holder gone unpins by itself). */
export function registerMeshHolder(h: MeshHolder): void {
  if (typeof WeakRef === 'undefined') return;
  holders.add(new WeakRef(h));
}

/** Whether a live holder draws from `m`. */
export function meshHeld(m: FigureMesh): boolean {
  for (const r of holders) {
    const h = r.deref();
    if (!h) {
      holders.delete(r);
      continue;
    }
    if (h.holdsMesh(m)) return true;
  }
  return false;
}

/** For tests: no holders. */
export function clearMeshHolders(): void {
  holders.clear();
}

/** Something that keeps templates for itself (a `FigureReplay`'s builds): told when one is let go, so it lets go too. */
export interface TemplateHolder {
  dropTemplate(t: Template): void;
}

const templateHolders = new Set<WeakRef<TemplateHolder>>();

/** `h` is told of every template let go from now on (held weakly). */
export function registerTemplateHolder(h: TemplateHolder): void {
  if (typeof WeakRef === 'undefined') return;
  templateHolders.add(new WeakRef(h));
}

/** A template was let go: every holder forgets it (built again from the source when it is drawn next). */
export function templateEvicted(t: Template): void {
  for (const r of templateHolders) {
    const h = r.deref();
    if (!h) templateHolders.delete(r);
    else h.dropTemplate(t);
  }
}

/** A figure's meshes are let go: their copies on the GPU go once no frame draws them (`gpuEvictions`). */
function markDropped(meshes: readonly FigureMesh[]): void {
  for (const m of meshes) (m as { dropped?: boolean }).dropped = true;
}

/** How long after an unload what is still in use then is looked at again (`MeshLru.clear`), ms. */
const CLEAR_MS = 60_000;

/** Frames a mesh is not drawn before its copy on the GPU may go. */
export const GPU_IDLE_FRAMES = 600;

/**
 * Which of a renderer's meshes go now, of those no frame drew for `GPU_IDLE_FRAMES`: a mesh whose vertices are on the
 * page (sent again when it is drawn next) and one of a figure let go; a mesh that is on the GPU only
 * (`meshVertices.ts`) stays there, and goes, the longest undrawn first, while all of them are over `room` bytes.
 */
export function gpuEvictions(meshes: Iterable<[number, { mesh: FigureMesh; used: number }]>, frame: number, room = gpuFigureRoom()): number[] {
  const out: number[] = [];
  const only: { id: number; used: number; bytes: number }[] = [];
  let total = 0;
  for (const [id, m] of meshes) {
    const bytes = meshBytes(m.mesh);
    const idle = frame - m.used >= GPU_IDLE_FRAMES;
    if (idle && (hasVertices(m.mesh) || m.mesh.dropped)) {
      out.push(id);
      continue;
    }
    total += bytes;
    if (idle) only.push({ id, used: m.used, bytes });
  }
  if (total > room) {
    only.sort((a, b) => a.used - b.used);
    for (const m of only) {
      if (total <= room) break;
      out.push(m.id);
      total -= m.bytes;
    }
  }
  return out;
}

/** After an unload, when a renderer looks for the figures nothing draws any more: at once, and after the page let its own go (`MeshLru.clear`), ms. */
const RELEASE_MS = [2_000, 20_000];

/**
 * The data was unloaded: the meshes drawn in no frame after `frame` go, by `drop`. An idle view draws no frames, so
 * waiting for `GPU_IDLE_FRAMES` of them held a match's models, vertices and all, for as long as nothing else was
 * loaded. What the board or the next match draws stays; a mesh on the GPU only goes once the page let its figure go.
 */
export function releaseUndrawn(meshes: ReadonlyMap<number, { mesh: FigureMesh; used: number }>, frame: number, drop: (id: number) => void): void {
  if (!meshes.size) return;
  const look = () => {
    for (const id of undrawnSince(meshes, frame)) drop(id);
  };
  for (const ms of RELEASE_MS) setTimeout(look, ms);
}

/** Those of `meshes` drawn in no frame after `frame` that the page can send again, or let go itself. */
export function undrawnSince(meshes: Iterable<[number, { mesh: FigureMesh; used: number }]>, frame: number): number[] {
  const out: number[] = [];
  for (const [id, m] of meshes) if (m.used <= frame && (hasVertices(m.mesh) || m.mesh.dropped)) out.push(id);
  return out;
}

/**
 * The figures' shapes' room on the card, bytes. In the app: by the one account of the card (`cardRoomBeside`), what
 * the system gives this program less everything else of ours there, the shapes held now counted as theirs. In a
 * browser, which says nothing of the card: a quarter of what the machine says, else 1 GB.
 */
export function gpuFigureRoom(host = knownHostMemory(), app = inApp(), held = currentHeld(), shapes = heldByCaches()): number {
  const room = app ? cardRoomBeside(host, held, shapes) : null;
  if (room !== null) return Math.max(FIGURE_MIN, room);
  const card = host?.vramBytes ?? 0;
  return Math.max(FIGURE_MIN, card > 0 ? card / 4 : 1e9);
}

interface Entry {
  bytes: number;
  meshes: readonly FigureMesh[];
  used: number;
  drop: () => void;
}

export interface LruOptions {
  /** Not let go within this long of its last use or draw, ms. */
  idleMs?: number;
  /** Let go per step at most. */
  perStep?: number;
  /** Entries looked at per step at most (those in use are passed over). */
  lookPerStep?: number;
  /** Whether a mesh is held elsewhere (default: a live holder, `meshHeld`). */
  held?: (m: FigureMesh) => boolean;
  /** The clock, ms (default `performance.now`). */
  now?: () => number;
}

/** Figure memory by last use, within `budget()` bytes (see the file's comment). */
export class MeshLru {
  /** In order of last use, the oldest first. */
  private readonly entries = new Map<string, Entry>();
  private total = 0;
  private readonly idleMs: number;
  private readonly perStep: number;
  private readonly lookPerStep: number;
  private readonly held: (m: FigureMesh) => boolean;
  private readonly now: () => number;
  private scheduled = false;
  /** Until when everything not in use goes (`clear`), ms. */
  private clearUntil = -Infinity;
  /** Let go so far (for probes). */
  evicted = 0;

  constructor(
    readonly name: string,
    readonly budget: () => number,
    o: LruOptions = {},
  ) {
    this.idleMs = o.idleMs ?? 10_000;
    this.perStep = o.perStep ?? 4;
    this.lookPerStep = o.lookPerStep ?? 48;
    this.held = o.held ?? meshHeld;
    this.now = o.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  }

  get bytes(): number {
    return this.total;
  }

  get size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** Kept from now on; `drop` lets it go (called on eviction only). Over the budget, a step is scheduled. */
  add(key: string, bytes: number, meshes: readonly FigureMesh[], drop: () => void): void {
    const had = this.entries.get(key);
    if (had) {
      this.total -= had.bytes;
      this.entries.delete(key);
      if (had.meshes !== meshes) markDropped(had.meshes);
    }
    this.entries.set(key, { bytes, meshes, used: this.now(), drop });
    this.total += bytes;
    if (this.total > this.budget()) this.schedule();
  }

  /** Used now: the last to go. */
  touch(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    e.used = this.now();
    // Moved to the end (newest) only when it is not there already: a Map keeps insertion order.
    this.entries.delete(key);
    this.entries.set(key, e);
  }

  /** Forgotten without `drop` (its owner let it go itself). */
  remove(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    this.total -= e.bytes;
    this.entries.delete(key);
    markDropped(e.meshes);
  }

  /** Lets go of everything not in use, whatever the budget (the data was unloaded), a step at a time while idle. */
  clear(): void {
    this.clearUntil = this.now() + CLEAR_MS;
    this.schedule();
  }

  private inUse(e: Entry, now: number): boolean {
    if (now - e.used < this.idleMs) return true;
    for (const m of e.meshes) if (now - drawnAt(m) < this.idleMs) return true;
    for (const m of e.meshes) if (this.held(m)) return true;
    return false;
  }

  /**
   * Lets go of the least recently used while over the budget: `perStep` at most, after looking at
   * `lookPerStep` entries at most. Returns how many went.
   */
  step(): number {
    const budget = this.now() < this.clearUntil ? 0 : this.budget();
    if (this.total <= budget) return 0;
    const now = this.now();
    let gone = 0;
    let looked = 0;
    for (const [key, e] of this.entries) {
      if (this.total <= budget || gone >= this.perStep || looked >= this.lookPerStep) break;
      looked++;
      if (this.inUse(e, now)) continue;
      this.entries.delete(key);
      this.total -= e.bytes;
      gone++;
      this.evicted++;
      markDropped(e.meshes);
      try {
        e.drop();
      } catch (err) {
        console.warn(`figure cache ${this.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return gone;
  }

  /** A step when the page is idle; again until within the budget (later, when all that is over it is in use). */
  schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    const run = () => {
      this.scheduled = false;
      const gone = this.step();
      if (this.total > this.budget() || (this.total > 0 && this.now() < this.clearUntil)) {
        if (gone > 0) this.schedule();
        // All of what is over is in use now: looked at again in a while.
        else setTimeout(() => this.schedule(), this.idleMs / 2);
      }
    };
    const idle = (globalThis as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (idle) idle(run, { timeout: 2000 });
    else setTimeout(run, 200);
  }
}

/**
 * Bytes of memory this machine has: read from the machine where the app (or the dev server) says it
 * (`hostMemory.ts`), else what the browser says (`navigator.deviceMemory`, GB, capped at 8); 8 GB when unsaid.
 */
function deviceBytes(): number {
  const host = knownHostMemory();
  if (host && host.totalBytes > 0) return host.totalBytes;
  const gb = typeof navigator !== 'undefined' ? Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory) : NaN;
  return (Number.isFinite(gb) && gb > 0 ? gb : 8) * 1e9;
}

/** `localStorage['heat3d.figureCacheMB']`: the whole budget, for probes. */
function overrideBytes(): number | null {
  try {
    const v = Number(globalThis.localStorage?.getItem('heat3d.figureCacheMB'));
    return Number.isFinite(v) && v > 0 ? v * 1e6 : null;
  } catch {
    return null;
  }
}

/** The most the figure caches take in a browser (one WT match's models in view came to 1.4 GB). */
const FIGURE_BROWSER_MAX = 2e9;
/** The least they take anywhere: below it a match's models are built again and again. */
export const FIGURE_MIN = 512e6;

const inApp = () => typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis;

/**
 * The figure models' whole budget. In the app (bound by its hardware only, FB12-D1): a quarter of the
 * machine's free memory, the figures already held counted as free, no ceiling. In a browser: a quarter of
 * the memory it says the machine has, at most 2 GB. At least `FIGURE_MIN` either way. The finest builds
 * (tens of MB each) take a third of it, the rest the other builds.
 */
export function figureBudgetBytes(
  device = deviceBytes(),
  override = overrideBytes(),
  app = inApp(),
  free: number | null = freeBytes(),
  card = knownHostMemory()?.vramBytes ? gpuFigureRoom() : Infinity,
): { models: number; fine: number } {
  // Drawn from the card: past the figures' room there (where it is known), more of them only push each other out.
  const share = Math.min(app && free !== null ? free / 4 : device / 4, card);
  const all = override ?? Math.max(FIGURE_MIN, app ? share : Math.min(FIGURE_BROWSER_MAX, share));
  const fine = Math.round(all / 3);
  return { models: all - fine, fine };
}

/** Free memory from the machine's reading, with what the figure caches hold counted as free; null unread. */
function freeBytes(): number | null {
  const host = knownHostMemory();
  if (!host || host.freeBytes === null) return null;
  return Math.min(host.totalBytes, host.freeBytes) + heldByCaches();
}

let heldByCaches = (): number => 0;

// Worked out again with each reading of the machine (the app reads it every few seconds).
let budgets = figureBudgetBytes();
let budgetsFor: unknown = knownHostMemory();
const current = () => {
  const host = knownHostMemory();
  if (host !== budgetsFor) {
    budgetsFor = host;
    budgets = figureBudgetBytes();
  }
  return budgets;
};

/** Pack models, builder-worker figures and the GPU tracks' kinds. */
export const modelLru = new MeshLru('models', () => current().models);
/** The finest builds (`Template.fine`): kept while drawn, a few seconds at least. */
export const fineLru = new MeshLru('fine', () => current().fine, { idleMs: 3000 });
heldByCaches = () => modelLru.bytes + fineLru.bytes;

/** Bytes the figures' shapes take (both caches): part of what the viewer holds on the card (`Held.gpuOther`). */
export function figureShapeBytes(): number {
  return heldByCaches();
}

/** The caches' state, for probes. */
export function figureCacheState(): { models: { n: number; mb: number; budgetMb: number; evicted: number }; fine: { n: number; mb: number; budgetMb: number; evicted: number } } {
  const s = (l: MeshLru) => ({ n: l.size, mb: Math.round(l.bytes / 1e6), budgetMb: Math.round(l.budget() / 1e6), evicted: l.evicted });
  return { models: s(modelLru), fine: s(fineLru) };
}
