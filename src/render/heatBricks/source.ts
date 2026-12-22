/**
 * The cloud from heat bricks (Stage 6, 3D): what the engine's volume heat draws when the rows are too many to load.
 *
 * The core builds an octree of the files once per filter hash (`native/crates/core/src/bricks.rs`); this asks for
 * its bricks coarse first - all of level 0, then finer about the camera, never finer than the cloud's grid can show
 * - decodes them off the main thread and lays the set that covers every row once into the grid's sums
 * (`cloudGrid.ts`). The engine hands those to the renderer, which folds and marches them as it does the rows'.
 * Memory is the bricks' and the grid's, whatever the rows.
 */

import type { MessageInitShape } from '@bufbuild/protobuf';
import { knownHostMemory, type HostMemory } from '../../data/hostMemory';
import { currentHeld, MAX_TAB_ARRAY_BYTES, type Held } from '../../data/memory';
import { call, type CoreEndpoint } from '../../data/native/core';
import type { HeatTileQuerySchema } from '../../data/native/gen/heat3d/v1/heat3d_pb';
import type { WorldGrid } from '../worldHeat';
import { BRICK, brickId, brickKey, brickOf, bricksUp } from './brickFormat';
import type { BrickFrame, BrickPlace } from './cloudGrid';
import { BrickStoreLocal, type CloudJob, type CloudReply } from './cloudJobs';

export interface BrickInfo extends BrickFrame {
  key: string;
  leafLevel: number;
  zCells: number;
  complete: boolean;
  estimateLevels: number;
  rowsCounted: number;
  rowsTotal: number;
  fraction: number;
  how: string;
  error: string;
  /** The files' spans: x lo, x hi, y lo, y hi, z lo, z hi (statistics). */
  span: number[];
}

export interface BrickBatch {
  bricks: { id: bigint; bytes: Uint8Array }[];
  empty: bigint[];
  pending: bigint[];
  deferred: bigint[];
}

export interface BrickTransport {
  query(): Promise<BrickInfo>;
  read(key: string, ids: bigint[], budgetBytes: number): Promise<BrickBatch>;
}

export type HeatTileQueryInit = MessageInitShape<typeof HeatTileQuerySchema>;

/** The core's protocol: the tile query asked for bricks (`HeatTileQuery.bricks`). */
export function heatBrickTransport(at: CoreEndpoint, query: HeatTileQueryInit): BrickTransport {
  const q: HeatTileQueryInit = { ...query, bricks: true, time: '', cancel: '' };
  return {
    async query(): Promise<BrickInfo> {
      const p = (await call(at, { case: 'heatTileQuery', value: q }, 'heatPyramid')).body;
      return {
        key: p.key,
        x0: p.x0,
        y0: p.y0,
        z0: p.z0,
        size: p.size,
        leafLevel: p.leafLevel,
        zCells: p.zCells,
        complete: p.complete,
        estimateLevels: p.estimateLevels,
        rowsCounted: Number(p.rowsCounted),
        rowsTotal: Number(p.rowsTotal),
        fraction: p.fraction,
        how: p.how,
        error: p.error,
        span: [p.xMin, p.xMax, p.yMin, p.yMax, p.zMin, p.zMax],
      };
    },
    async read(key: string, ids: bigint[], budgetBytes: number): Promise<BrickBatch> {
      const r = await call(at, { case: 'readHeatTiles', value: { key, tiles: ids, budgetBytes: BigInt(budgetBytes) } }, 'heatTiles');
      const b = r.body;
      return {
        bricks: b.tiles.map((t) => ({ id: t.id, bytes: new Uint8Array(r.frame, r.payloadAt + Number(t.data?.offset ?? 0), Number(t.data?.length ?? 0)) })),
        empty: b.empty,
        pending: b.pending,
        deferred: b.deferred,
      };
    },
  };
}

/** A brick is split into its children while the camera is within this many of its sides. */
export const REFINE_RING = 6;
/** Bricks asked for in one request, and its reply's bytes at most. */
const IDS_PER_READ = 128;
const READ_BYTES = 4 << 20;
/** Bricks kept at most in a browser (decoded, sparse); past it the farthest go. The app keeps them by `brickRoom`. */
export const MAX_BRICKS = 6000;

const inApp = () => typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis;

/**
 * The bytes the decoded bricks may hold in the app (bound by its hardware only): a quarter of the machine's free
 * memory with the bricks held counted as free, as the other caches have it, within what the page's arrays leave of
 * its wall (`MAX_TAB_ARRAY_BYTES` less the rows' columns; the bricks are decoded in the page's worker). Null in a
 * browser or before the machine is read: `MAX_BRICKS` bricks.
 */
export function brickRoom(mine: number, host: HostMemory | null = knownHostMemory(), held: Held = currentHeld(), app = inApp()): number | null {
  if (!app || !host || host.freeBytes === null) return null;
  const free = Math.min(host.totalBytes, host.freeBytes) + mine;
  return Math.max(0, Math.min(free / 4, MAX_TAB_ARRAY_BYTES - held.ram));
}

/**
 * How many of `order` (the bricks that may go, farthest first) go: past `MAX_BRICKS` bricks, or in the app (`room`)
 * past the room's bytes - never fewer kept than a browser keeps.
 */
export function bricksOver(count: number, bytes: number, order: readonly { bytes: number }[], room: number | null): number {
  if (count <= MAX_BRICKS) return 0;
  if (room === null) return Math.min(order.length, count - MAX_BRICKS);
  let n = 0;
  for (; n < order.length && bytes > room && count - n > MAX_BRICKS; n++) bytes -= order[n].bytes;
  return n;
}
/** The sums are laid again at most this often while bricks arrive, ms. */
const SUMS_EVERY_MS = 250;

/** The finest level worth reading for a grid: its cells no smaller than half the grid's. */
export function levelFor(info: BrickFrame & { leafLevel: number }, worldScale: number, gridCell: number): number {
  for (let l = 0; l <= info.leafLevel; l++) if ((info.size * worldScale) / (BRICK * 2 ** l) <= gridCell) return l;
  return info.leafLevel;
}

interface Slot {
  level: number;
  x: number;
  y: number;
  z: number;
  state: 'asked' | 'loaded' | 'empty' | 'pending';
  rows: number;
  /** Bytes decoded (loaded only). */
  bytes?: number;
}

export interface BrickFrameInput {
  cameraPos: ArrayLike<number>;
  grid: WorldGrid;
  gridKey: string;
  /** A row's weight in the sums (the frame gain times the fixed-point scale). */
  scale: number;
  now: number;
  /** The renderer lays the sums itself from the bricks' ids (the native viewport): none laid here. */
  idsOnly?: boolean;
}

/** The sums for the renderer: a new `version` when they change. */
export interface BrickSums {
  sums: Uint32Array;
  version: number;
  gridKey: string;
  bricks: number;
  rows: number;
  /** Every brick the camera wants is in them. */
  settled: boolean;
  /** The octree and the bricks they were laid from, and a row's weight in them. */
  key: string;
  ids: bigint[];
  scale: number;
}

type Runner = (job: CloudJob) => Promise<CloudReply>;

/** The worker where there are workers (the page), in place otherwise (tests). */
function workerRunner(): Runner {
  if (typeof Worker === 'undefined') {
    const local = new BrickStoreLocal();
    return async (job) => local.run(job);
  }
  const worker = new Worker(new URL('./cloudWorker.ts', import.meta.url), { type: 'module' });
  const waiting = new Map<number, (r: CloudReply) => void>();
  worker.onmessage = (e: MessageEvent<CloudReply>) => {
    const done = waiting.get(e.data.seq);
    waiting.delete(e.data.seq);
    done?.(e.data);
  };
  return (job) =>
    new Promise((ok) => {
      waiting.set(job.seq, ok);
      const transfer = job.kind === 'decode' ? job.items.map((i) => i.bytes.buffer as ArrayBuffer) : [];
      worker.postMessage(job, transfer);
    });
}

export class HeatBrickSource {
  info: BrickInfo | null = null;
  private slots = new Map<string, Slot>();
  private reading = false;
  private summing = false;
  private seq = 1;
  private disposed = false;
  private poll: ReturnType<typeof setTimeout> | null = null;
  private latest: BrickSums | null = null;
  private lastSig = '';
  private lastSumsAt = -Infinity;
  private version = 0;
  /** Bricks the camera wants that are not here yet (for the status line). */
  missing = 0;
  /** Bricks decoded and kept, and their bytes. */
  loadedCount = 0;
  loadedBytes = 0;
  private wantAll = new Set<string>();
  private readonly run: Runner;

  constructor(
    private transport: BrickTransport,
    readonly place: BrickPlace,
    private onChange: () => void,
    runner?: Runner,
  ) {
    this.run = runner ?? workerRunner();
  }

  /** Asks for the octree, and again until it is whole. */
  start(): void {
    const ask = async () => {
      if (this.disposed) return;
      try {
        const i = await this.transport.query();
        if (this.disposed) return;
        const was = this.info;
        this.info = i;
        // Whole now, or another octree: the estimate's bricks go, the whole one's are read.
        if (was && (was.key !== i.key || (!was.complete && i.complete))) this.reset();
        if (i.error) return this.onChange();
        // Bricks not built yet are asked again once more levels are.
        if (was && i.estimateLevels !== was.estimateLevels) for (const [k, s] of this.slots) if (s.state === 'pending') this.slots.delete(k);
        this.onChange();
        if (!i.complete) this.poll = setTimeout(ask, 250);
      } catch (e) {
        if (this.info) this.info = { ...this.info, error: String((e as Error).message ?? e) };
        this.onChange();
      }
    };
    void ask();
  }

  private reset(): void {
    const keys = [...this.slots.keys()];
    this.slots.clear();
    this.loadedCount = 0;
    this.loadedBytes = 0;
    this.lastSig = '';
    if (keys.length) void this.run({ kind: 'drop', seq: this.seq++, keys });
  }

  dispose(): void {
    this.disposed = true;
    if (this.poll) clearTimeout(this.poll);
    this.reset();
    this.latest = null;
  }

  /** The renderer has the sums of `version` on the GPU: their copy here goes. */
  uploaded(version: number): void {
    if (this.latest && this.latest.version === version) this.latest = { ...this.latest, sums: new Uint32Array(0) };
  }

  /** Readable now: complete, or an estimate level. */
  private readable(level: number): boolean {
    const i = this.info;
    return !!i && !i.error && (i.complete || level < i.estimateLevels);
  }

  /** Whether brick (l, x, y, z) is worth splitting into its children for this camera and grid. */
  private refine(l: number, x: number, y: number, z: number, target: number, cam: ArrayLike<number>): boolean {
    if (l >= target) return false;
    const i = this.info!;
    const side = i.size / 2 ** l;
    // Its box in the world (the placement's flips and scale), and the camera's distance to it.
    const box = (lo: number, s: number) => (s >= 0 ? [lo * s, (lo + side) * s] : [(lo + side) * s, lo * s]);
    const bx = box(i.x0 + x * side, this.place.sx);
    const bz = box(i.y0 + y * side, this.place.sz);
    const by = box(i.z0 + z * side, this.place.sv);
    const d = (v: number, r: number[]) => Math.max(0, r[0] - v, v - r[1]);
    const dist = Math.hypot(d(cam[0], bx), d(cam[1], by), d(cam[2], bz));
    return dist < REFINE_RING * side * Math.abs(this.place.sx);
  }

  /** The bricks drawn: every row covered once, by the finest bricks the camera wants that are all here. */
  private drawn(target: number, cam: ArrayLike<number>, want: Map<string, [number, number, number, number, number]>): string[] {
    const i = this.info!;
    const out: string[] = [];
    const visit = (l: number, x: number, y: number, z: number, d: number): void => {
      const k = brickKey(l, x, y, z);
      const s = this.slots.get(k);
      if (!s) {
        if (this.readable(l)) want.set(k, [l, x, y, z, d]);
        return;
      }
      if (s.state !== 'loaded') return;
      if (!this.refine(l, x, y, z, target, cam)) {
        out.push(k);
        return;
      }
      const up = bricksUp(i.zCells, i.leafLevel, l + 1);
      const kids: [number, number, number][] = [];
      for (let dz = 0; dz < 2; dz++) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) if (z * 2 + dz < up) kids.push([x * 2 + dx, y * 2 + dy, z * 2 + dz]);
      let all = true;
      for (const [cx, cy, cz] of kids) {
        const st = this.slots.get(brickKey(l + 1, cx, cy, cz))?.state;
        if (st !== 'loaded' && st !== 'empty') {
          all = false;
          if (st === undefined && this.readable(l + 1)) want.set(brickKey(l + 1, cx, cy, cz), [l + 1, cx, cy, cz, d + 1]);
        }
      }
      if (!all) {
        out.push(k);
        return;
      }
      for (const [cx, cy, cz] of kids) visit(l + 1, cx, cy, cz, d + 1);
    };
    for (let z = 0; z < bricksUp(i.zCells, i.leafLevel, 0); z++) visit(0, 0, 0, z, 0);
    return out;
  }

  /** This frame's bookkeeping: bricks asked for, the set drawn, its sums laid when it changed. */
  frame(f: BrickFrameInput): BrickSums | null {
    const i = this.info;
    if (!i || !i.key || i.error || i.size <= 0) return this.latest;
    const target = levelFor(i, Math.abs(this.place.sx), f.grid.cell);
    const want = new Map<string, [number, number, number, number, number]>();
    const set = this.drawn(target, f.cameraPos, want);
    this.missing = want.size;
    this.wantAll = new Set(want.keys());
    if (want.size > 0 && !this.reading) void this.read([...want.values()]);
    const sig = `${f.gridKey}|${f.scale}|${set.join(',')}`;
    if (sig !== this.lastSig && !this.summing && set.length > 0 && f.now - this.lastSumsAt >= (want.size > 0 ? SUMS_EVERY_MS : 0)) {
      this.lastSig = sig;
      this.lastSumsAt = f.now;
      this.summing = true;
      const settled = want.size === 0;
      const ids = set.map((k) => {
        const [l, x, y, z] = k.split('/').map(Number);
        return brickId(l, x, y, z);
      });
      if (f.idsOnly) {
        const rows = set.reduce((a, k) => a + (this.slots.get(k)?.rows ?? 0), 0);
        this.summing = false;
        this.latest = { sums: new Uint32Array(0), version: ++this.version, gridKey: f.gridKey, bricks: set.length, rows, settled, key: i.key, ids, scale: f.scale };
        this.onChange();
        this.evict(f.cameraPos);
        return this.latest;
      }
      const job: CloudJob = { kind: 'sums', seq: this.seq++, keys: set, grid: f.grid, frame: { x0: i.x0, y0: i.y0, z0: i.z0, size: i.size }, place: this.place, scale: f.scale };
      void this.run(job).then((r) => {
        this.summing = false;
        if (this.disposed || r.kind !== 'sums') return;
        this.latest = { sums: r.sums, version: ++this.version, gridKey: f.gridKey, bricks: r.bricks, rows: r.rows, settled, key: i.key, ids, scale: f.scale };
        this.onChange();
      });
    }
    this.evict(f.cameraPos);
    return this.latest;
  }

  /** Every brick the camera wants is drawn. */
  get settled(): boolean {
    return !!this.info?.complete && this.missing === 0 && !this.summing && !!this.latest?.settled;
  }

  private async read(items: [number, number, number, number, number][]): Promise<void> {
    const i = this.info!;
    this.reading = true;
    try {
      // Coarse first, then the nearest.
      items.sort((a, b) => a[0] - b[0] || a[4] - b[4]);
      const take = items.slice(0, IDS_PER_READ);
      for (const [l, x, y, z] of take) this.slots.set(brickKey(l, x, y, z), { level: l, x, y, z, state: 'asked', rows: 0 });
      const got = await this.transport.read(i.key, take.map(([l, x, y, z]) => brickId(l, x, y, z)), READ_BYTES);
      if (this.disposed || this.info?.key !== i.key) return;
      const mark = (ids: bigint[], state: Slot['state'] | null) => {
        for (const id of ids) {
          const b = brickOf(id);
          const k = brickKey(b.level, b.x, b.y, b.z);
          if (state) this.slots.set(k, { ...b, state, rows: 0 });
          else this.slots.delete(k);
        }
      };
      mark(got.empty, 'empty');
      mark(got.pending, 'pending');
      mark(got.deferred, null);
      if (got.bricks.length) {
        const items = got.bricks.map((b) => {
          const o = brickOf(b.id);
          return { key: brickKey(o.level, o.x, o.y, o.z), bytes: b.bytes.slice() };
        });
        const r = await this.run({ kind: 'decode', seq: this.seq++, items });
        if (this.disposed || r.kind !== 'decoded') return;
        for (const h of r.heads) {
          const s = this.slots.get(h.key);
          if (s) {
            if (s.state === 'loaded') {
              this.loadedCount--;
              this.loadedBytes -= s.bytes ?? 0;
            }
            s.state = h.ok ? 'loaded' : 'empty';
            s.rows = h.rows;
            s.bytes = h.bytes ?? 0;
            if (h.ok) {
              this.loadedCount++;
              this.loadedBytes += s.bytes;
            }
          }
        }
      }
    } catch {
      // Asked again on a later frame.
      for (const [k, s] of this.slots) if (s.state === 'asked') this.slots.delete(k);
    } finally {
      this.reading = false;
      this.onChange();
    }
  }

  /**
   * Past `MAX_BRICKS` in a browser, past the bricks' room in the app (`brickRoom`): the finest bricks farthest from the
   * camera go (never level 0, never one wanted now).
   */
  private evict(cam: ArrayLike<number>): void {
    if (this.loadedCount <= MAX_BRICKS) return;
    const room = brickRoom(this.loadedBytes);
    if (room !== null && this.loadedBytes <= room) return;
    const loaded = [...this.slots.entries()].filter(([, s]) => s.state === 'loaded');
    const i = this.info!;
    const far = (s: Slot) => {
      const side = i.size / 2 ** s.level;
      const c = [(i.x0 + (s.x + 0.5) * side) * this.place.sx, (i.z0 + (s.z + 0.5) * side) * this.place.sv, (i.y0 + (s.y + 0.5) * side) * this.place.sz];
      return Math.hypot(c[0] - cam[0], c[1] - cam[1], c[2] - cam[2]) / side;
    };
    const order = loaded.filter(([k, s]) => s.level > 0 && !this.wantAll.has(k)).sort((a, b) => far(b[1]) - far(a[1]));
    const drop = order.slice(0, bricksOver(this.loadedCount, this.loadedBytes, order.map(([, s]) => ({ bytes: s.bytes ?? 0 })), room)).map(([k]) => k);
    for (const k of drop) {
      const s = this.slots.get(k)!;
      this.loadedCount--;
      this.loadedBytes -= s.bytes ?? 0;
      this.slots.delete(k);
    }
    if (drop.length) {
      this.lastSig = '';
      void this.run({ kind: 'drop', seq: this.seq++, keys: drop });
    }
  }
}
