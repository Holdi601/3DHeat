/**
 * The browser's pre-summed heat (docs/heat-binning.md, "Pre-summed heat"): the desktop app's
 * build (`native/crates/viewport/src/presum.rs`) with the same shader (`PRESUM_WGSL`), within the
 * browser's caps - the sums take at most `PRESUM_WEB_BYTES` and half of what the page's GPU budget
 * has left. The browser's sums count rows by group and time leaf; a column filter, a value weight
 * or a split by a column keep the rows here (the desktop app sums those too).
 */

import { SAMPLE_BLOCK } from '../types';
import type { ChunkDrawPlan } from '../types';
import type { HeatSums } from '../native/nativeRenderer';
import {
  PRESUM_CELL,
  PRESUM_COST_SHARE,
  PRESUM_COUNTER_WORDS,
  PRESUM_LEAVES_MAX,
  PRESUM_MAX_CELL_SHARE,
  PRESUM_MAX_LEVELS,
  PRESUM_PARAM_BYTES,
  PRESUM_TOP_BITS,
  PRESUM_WGSL,
  cellBytes,
  cellEdge,
  chooseLevel,
  gridBits,
  groupBits,
  heldRadius,
  leafRows,
  leavesFor,
  splitWindow,
  type PresumView,
} from './presum';

/** The most GPU memory the browser's sums take. */
export const PRESUM_WEB_BYTES = 256 * 1024 * 1024;
/** Below this many rows the rows are cheap: no sums. */
export const PRESUM_MIN_ROWS = 4 << 20;
/** The least room a build needs (its hash and a level). */
const MIN_ROOM = 64 * 1024 * 1024;
/** Rows a build step reads. */
const STEP_ROWS = 16 << 20;
/** Frames with no new chunk before the build starts. */
const QUIET_FRAMES = 20;

/** What the build reads of a chunk: its packed positions, rows, first row and box. */
export interface PresumSource {
  positions: GPUBuffer;
  rows: number;
  start: number;
  aabbMin: [number, number, number];
  aabbSize: [number, number, number];
}

/** A level on the card: its cells as a chunk's positions, the frame's weights, its prefix sums. */
export interface PresumLevel {
  positions: GPUBuffer;
  weights: GPUBuffer;
  prefix: GPUBuffer;
  cells: number;
  bits: [number, number, number];
  window: [number, number] | null;
}

type Stage =
  | { k: 'idle' }
  | { k: 'keys'; i: number }
  | { k: 'count' }
  | { k: 'accum'; i: number }
  | { k: 'up'; level: number }
  | { k: 'ready' }
  | { k: 'off' };

interface Build {
  hash: GPUBuffer;
  sums: GPUBuffer | null;
  read: GPUBuffer;
  /** 'free', 'mapping', 'mapped', 'failed' (the counters' copy). */
  readState: 'free' | 'mapping' | 'mapped' | 'failed';
  readWords: Uint32Array | null;
  slots: number;
  top: number;
  groupBits: number;
  groupsMerged: boolean;
  counts: number[];
  leafCounts: GPUBuffer | null;
  positions: GPUBuffer | null;
  /** Buffers made for this build, given back with it (the levels' are kept). */
  scratch: GPUBuffer[];
}

export class GpuPresum {
  stage: Stage = { k: 'idle' };
  levels: PresumLevel[] = [];
  total = 0;
  leaves = 1;
  leafRows = 1;
  boxMin: [number, number, number] = [0, 0, 0];
  boxSize: [number, number, number] = [1, 1, 1];
  groupBits = 0;
  groupsMerged = false;
  /** The level the last frame drew, whether it did, and why not. */
  active: number | null = null;
  drew = false;
  why = '';
  /** Card bytes the levels hold, and the most a build held. */
  held = 0;
  peak = 0;
  /** Bumped when the levels change, for the bind groups' keys. */
  generation = 0;
  private build: Build | null = null;
  private quiet = 0;
  private budget = 0;
  private tries = 0;
  private pipes: Record<'keys' | 'compact' | 'accumRows' | 'accumCells' | 'finish' | 'weights', GPUComputePipeline> | null = null;
  private readonly dummy: GPUBuffer;
  private readonly dummyRw: GPUBuffer;
  /**
   * Two more for the finish pass's unused written bindings: WebGPU refuses one buffer bound to two
   * written bindings of a dispatch (the frame's whole command buffer is then invalid).
   */
  private readonly dummyRw2: GPUBuffer;
  private readonly dummyRw3: GPUBuffer;
  private params: GPUBuffer[] = [];
  /** The frame's weights' uniforms, written again when the window moves. */
  private weightParams: GPUBuffer | null = null;
  /**
   * Buffers let go, destroyed at the next step: one let go mid-frame may still be in the frame's
   * encoder, and a destroyed buffer in a submitted command buffer fails it.
   */
  private trash: GPUBuffer[] = [];

  constructor(private readonly device: GPUDevice) {
    this.dummy = device.createBuffer({ label: 'presum none', size: 16, usage: GPUBufferUsage.STORAGE });
    this.dummyRw = device.createBuffer({ label: 'presum none (written)', size: 16, usage: GPUBufferUsage.STORAGE });
    this.dummyRw2 = device.createBuffer({ label: 'presum none (written 2)', size: 16, usage: GPUBufferUsage.STORAGE });
    this.dummyRw3 = device.createBuffer({ label: 'presum none (written 3)', size: 16, usage: GPUBufferUsage.STORAGE });
  }

  /** The load changed: the sums are dropped and built again once it settles. */
  invalidate(): void {
    this.drop();
    this.stage = { k: 'idle' };
    this.quiet = 0;
    this.tries = 0;
  }

  /** Bytes a cell of these sums takes. */
  perCell(): number {
    return cellBytes(this.leaves);
  }

  /** Card bytes the levels hold. */
  bytes(): number {
    let n = 0;
    for (const l of this.levels) n += l.cells * this.perCell();
    return n;
  }

  keepRows(why: string): void {
    this.drew = false;
    this.why = why;
    if (why !== 'building') this.active = null;
  }

  /** For the debug readout (the native snapshot's `presum`). */
  json(): HeatSums {
    return {
      stage: this.stage.k,
      levels: this.levels.map((l) => l.cells),
      leaves: this.leaves,
      cellBytes: this.perCell(),
      bytes: this.bytes(),
      buildPeak: this.peak,
      groupBits: this.groupBits,
      groupsMerged: this.groupsMerged,
      active: this.active ?? -1,
      drew: this.drew,
      why: this.why,
    };
  }

  dispose(): void {
    this.drop();
    for (const b of [...this.trash, this.dummy, this.dummyRw, this.dummyRw2, this.dummyRw3, this.weightParams]) b?.destroy();
    this.trash = [];
  }

  private drop(): void {
    this.dropBuild();
    for (const l of this.levels) this.trash.push(l.positions, l.weights, l.prefix);
    this.levels = [];
    this.held = 0;
    this.active = null;
    this.generation++;
  }

  private dropBuild(): void {
    const b = this.build;
    if (!b) return;
    for (const x of [b.hash, b.sums, ...b.scratch]) if (x) this.trash.push(x);
    // The read-back's buffer may be mapping: given back once that settles (unmapped by destroy).
    this.trash.push(b.read);
    this.trash.push(...this.params);
    this.params = [];
    this.build = null;
  }

  private off(why: string): void {
    this.drop();
    this.stage = { k: 'off' };
    this.why = why;
  }

  private pipe(name: keyof NonNullable<GpuPresum['pipes']>): GPUComputePipeline {
    if (!this.pipes) {
      const module = this.device.createShaderModule({ label: 'presum', code: PRESUM_WGSL });
      const mk = (entryPoint: string) => this.device.createComputePipeline({ label: entryPoint, layout: 'auto', compute: { module, entryPoint } });
      this.pipes = {
        keys: mk('csKeys'),
        compact: mk('csCompact'),
        accumRows: mk('csAccumRows'),
        accumCells: mk('csAccumCells'),
        finish: mk('csFinish'),
        weights: mk('csWeights'),
      };
    }
    return this.pipes[name];
  }

  private buffer(label: string, bytes: number, usage: number): GPUBuffer {
    return this.device.createBuffer({ label, size: Math.max(16, Math.ceil(bytes / 16) * 16), usage });
  }

  /**
   * One step of the build, encoded into the frame. `chunks`: the load's chunks (all on the card, else
   * nothing is built); `groups`: the frame's group count; `room`: bytes the sums may take.
   */
  step(encoder: GPUCommandEncoder, chunks: (PresumSource | null)[], groups: number, room: number): void {
    for (const b of this.trash) b.destroy();
    this.trash = [];
    this.quiet = Math.min(this.quiet + 1, 1 << 30);
    const s = this.stage;
    switch (s.k) {
      case 'off':
      case 'ready':
        return;
      case 'idle': {
        if (this.quiet < QUIET_FRAMES || chunks.length === 0) return;
        let total = 0;
        for (const c of chunks) total += c?.rows ?? 0;
        if (chunks.some((c) => !c) || total < PRESUM_MIN_ROWS || total > 0xffffffff) return this.off('load not whole or too small');
        if (room < MIN_ROOM) return this.off('memory');
        const gb = groupBits(Math.max(1, groups));
        this.begin(chunks as PresumSource[], total, gb ?? 0, gb === null, PRESUM_TOP_BITS);
        return;
      }
      case 'keys': {
        const list = chunks as PresumSource[];
        if (s.i < list.length) {
          const n = this.chunksThisStep(list, s.i);
          for (const c of list.slice(s.i, s.i + n)) {
            if (!c) return this.off('a chunk went');
            this.rowsPass(encoder, c, true);
          }
          this.stage = { k: 'keys', i: s.i + n };
        } else {
          this.compact(encoder, 0);
          const b = this.build!;
          encoder.copyBufferToBuffer(b.hash, this.counterAt(0), b.read, 0, PRESUM_COUNTER_WORDS * 4);
          this.stage = { k: 'count' };
        }
        return;
      }
      case 'count': {
        const w = this.readBack();
        if (!w) return;
        const [cells, failed, maxGroup] = [w[0], w[1], w[2]];
        const b = this.build!;
        if (!b.groupsMerged && maxGroup >= 1 << b.groupBits) {
          const gb2 = groupBits(maxGroup);
          return this.begin(chunks as PresumSource[], this.total, gb2 ?? 0, gb2 === null, b.top);
        }
        if (failed !== 0 || cells * 10 > b.slots * 7 || cells > this.total * PRESUM_MAX_CELL_SHARE) {
          if (b.top <= 4 || this.tries > 8) return this.off('cells too many for the hash');
          return this.begin(chunks as PresumSource[], this.total, b.groupBits, b.groupsMerged, b.top - 1);
        }
        const budget = Math.min(PRESUM_WEB_BYTES, Math.max(0, room - this.peak));
        if (cells * cellBytes(1) > budget) return this.off('memory');
        this.budget = budget;
        this.leaves = leavesFor(cells, budget, 0);
        this.leafRows = leafRows(this.total, this.leaves);
        this.levelBuffers(cells);
        b.counts.push(cells);
        this.stage = { k: 'accum', i: 0 };
        return;
      }
      case 'accum': {
        const list = chunks as PresumSource[];
        if (s.i < list.length) {
          const n = this.chunksThisStep(list, s.i);
          for (const c of list.slice(s.i, s.i + n)) {
            if (!c) return this.off('a chunk went');
            this.rowsPass(encoder, c, false);
          }
          this.stage = { k: 'accum', i: s.i + n };
        } else {
          this.finishLevel(encoder, 0);
          this.up(encoder, 1);
        }
        return;
      }
      case 'up': {
        const w = this.readBack();
        if (!w) return;
        const k = s.level;
        const cells = w[0];
        if (w[1] !== 0 || cells === 0) return this.off('a level did not build');
        if (this.bytes() + cells * this.perCell() > this.budget) return this.done();
        this.levelBuffers(cells);
        const b = this.build!;
        b.counts.push(cells);
        encoder.clearBuffer(b.sums!, 0, Math.ceil((cells * 24) / 4) * 4);
        this.levelPass(encoder, k, false);
        this.finishLevel(encoder, k);
        this.up(encoder, k + 1);
        return;
      }
    }
  }

  /** After the frame's submit: a counter copy waiting is mapped (never waited for). */
  submitted(): void {
    const b = this.build;
    if (!b || (this.stage.k !== 'count' && this.stage.k !== 'up') || b.readState !== 'free') return;
    b.readState = 'mapping';
    b.read.mapAsync(GPUMapMode.READ).then(
      () => {
        if (this.build !== b) return;
        b.readWords = new Uint32Array(b.read.getMappedRange().slice(0));
        b.read.unmap();
        b.readState = 'mapped';
      },
      () => {
        if (this.build === b) b.readState = 'failed';
      },
    );
  }

  private readBack(): Uint32Array | null {
    const b = this.build;
    if (!b) return null;
    if (b.readState === 'failed') {
      this.off('a read-back failed');
      return null;
    }
    if (b.readState !== 'mapped' || !b.readWords) return null;
    const w = b.readWords;
    b.readWords = null;
    b.readState = 'free';
    return w;
  }

  private chunksThisStep(chunks: PresumSource[], i: number): number {
    let rows = 0;
    let n = 0;
    while (i + n < chunks.length && (n === 0 || rows + chunks[i + n].rows <= STEP_ROWS)) {
      rows += chunks[i + n].rows;
      n++;
    }
    return n;
  }

  private counterAt(k: number): number {
    return (this.build!.slots * 3 + k * PRESUM_COUNTER_WORDS) * 4;
  }

  private begin(chunks: PresumSource[], total: number, gb: number, merged: boolean, top: number): void {
    this.tries++;
    this.drop();
    this.total = total;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const c of chunks) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], c.aabbMin[k]);
        hi[k] = Math.max(hi[k], c.aabbMin[k] + c.aabbSize[k]);
      }
    }
    this.boxMin = [lo[0], lo[1], lo[2]];
    this.boxSize = [0, 1, 2].map((k) => Math.max(1e-6, hi[k] - lo[k])) as [number, number, number];
    this.groupBits = gb;
    this.groupsMerged = merged;
    const limits = this.device.limits;
    const maxWords = Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize) / 4;
    const pow2 = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(1, n)));
    const cap = Math.max(1 << 12, Math.min(pow2(total * 2), 1 << 23, pow2(maxWords / 4 + 1) / 2));
    const hash = this.buffer('presum hash', (cap * 3 + PRESUM_MAX_LEVELS * PRESUM_COUNTER_WORDS) * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
    const read = this.buffer('presum read', PRESUM_COUNTER_WORDS * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    this.build = { hash, sums: null, read, readState: 'free', readWords: null, slots: cap, top, groupBits: gb, groupsMerged: merged, counts: [], leafCounts: null, positions: null, scratch: [] };
    this.peak = Math.max(this.peak, cap * 12);
    this.stage = { k: 'keys', i: 0 };
  }

  private bitsAt(level: number): [number, number, number] {
    const top = this.build?.top ?? PRESUM_TOP_BITS;
    return gridBits(this.boxSize, top, 31 - this.groupBits).map((x) => Math.max(0, x - level)) as [number, number, number];
  }

  /** The pass's uniforms (`Params` in the shader). */
  private paramsFor(level: number, src: PresumSource | null, srcCount: number, firstRow: number, window: [number, number], into: GPUBuffer | null = null): GPUBuffer {
    const bits = this.bitsAt(level);
    const buf = new ArrayBuffer(PRESUM_PARAM_BYTES);
    const f = new Float32Array(buf);
    const u = new Uint32Array(buf);
    const cmin = src ? src.aabbMin : this.boxMin;
    const csize = src ? src.aabbSize : this.boxSize;
    for (let k = 0; k < 3; k++) {
      f[k] = cmin[k];
      f[4 + k] = csize[k];
      f[8 + k] = this.boxMin[k];
      f[12 + k] = 65535 / this.boxSize[k];
      u[16 + k] = 16 - bits[k];
      u[20 + k] = bits[k];
    }
    u[19] = this.groupBits;
    u[23] = (1 << this.groupBits) - 1;
    const slots = this.build?.slots ?? 1;
    u.set([slots - 1, this.leaves, srcCount, firstRow >>> 0], 24);
    u.set([Math.min(this.leafRows, 0xffffffff), src ? 0 : 1, window[0], window[1]], 28);
    u[32] = slots * 3 + level * PRESUM_COUNTER_WORDS;
    u[33] = slots * 3 + Math.max(0, level - 1) * PRESUM_COUNTER_WORDS;
    // No lane, counted not weighed (lane.x, lane.y 0); the scale 1.
    f[38] = 1;
    u[39] = srcCount;
    const p = into ?? this.buffer('presum params', PRESUM_PARAM_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.device.queue.writeBuffer(p, 0, buf);
    if (!into) this.params.push(p);
    return p;
  }

  private run(encoder: GPUCommandEncoder, pipe: GPUComputePipeline, entries: [number, GPUBuffer][], n: number, label: string): void {
    const group = this.device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: entries.map(([binding, buffer]) => ({ binding, resource: { buffer } })),
    });
    const pass = encoder.beginComputePass({ label });
    pass.setPipeline(pipe);
    pass.setBindGroup(0, group);
    const groups = Math.max(1, Math.ceil(n / 256));
    const x = Math.min(groups, 32768);
    pass.dispatchWorkgroups(x, Math.ceil(groups / x));
    pass.end();
  }

  private rowsPass(encoder: GPUCommandEncoder, c: PresumSource, keys: boolean): void {
    const p = this.paramsFor(0, c, c.rows, c.start, [0, 0]);
    const b = this.build!;
    const d = this.dummy;
    if (keys) this.run(encoder, this.pipe('keys'), [[0, p], [1, c.positions], [3, b.hash], [11, d], [12, d], [15, d]], c.rows, 'presum keys');
    else this.run(encoder, this.pipe('accumRows'), [[0, p], [1, c.positions], [3, b.hash], [7, b.sums!], [8, b.leafCounts!], [11, d], [12, d], [14, this.dummyRw]], c.rows, 'presum accum');
  }

  private levelPass(encoder: GPUCommandEncoder, k: number, keys: boolean): void {
    const src = this.levels[k - 1];
    const p = this.paramsFor(k, null, src.cells, 0, [0, 0]);
    const b = this.build!;
    const d = this.dummy;
    if (keys) this.run(encoder, this.pipe('keys'), [[0, p], [1, src.positions], [3, b.hash], [11, d], [12, d], [15, d]], src.cells, 'presum level keys');
    else
      this.run(
        encoder,
        this.pipe('accumCells'),
        [[0, p], [1, src.positions], [2, src.prefix], [3, b.hash], [7, b.sums!], [8, b.leafCounts!], [13, d], [14, this.dummyRw], [15, d]],
        src.cells,
        'presum level',
      );
  }

  private compact(encoder: GPUCommandEncoder, k: number): void {
    const p = this.paramsFor(k, null, 0, 0, [0, 0]);
    const b = this.build!;
    this.run(encoder, this.pipe('compact'), [[0, p], [3, b.hash]], b.slots, 'presum compact');
  }

  private levelBuffers(cells: number): void {
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    const b = this.build!;
    b.leafCounts = this.buffer('presum leaves', cells * this.leaves * 4, usage);
    b.positions = this.buffer('presum cells', cells * 8, usage);
    if (!b.sums || b.sums.size < cells * 24) {
      if (b.sums) this.trash.push(b.sums);
      b.sums = this.buffer('presum sums', cells * 24, usage);
    }
  }

  private finishLevel(encoder: GPUCommandEncoder, k: number): void {
    const b = this.build!;
    const cells = b.counts[b.counts.length - 1];
    const p = this.paramsFor(k, null, cells, 0, [0, 0]);
    const weights = this.buffer('presum weights', cells * 4, GPUBufferUsage.STORAGE);
    this.run(encoder, this.pipe('finish'), [[0, p], [3, b.hash], [7, b.sums!], [8, b.leafCounts!], [9, b.positions!], [10, weights], [14, this.dummyRw], [16, this.dummyRw2], [17, this.dummyRw3]], cells, 'presum finish');
    this.levels.push({ positions: b.positions!, weights, prefix: b.leafCounts!, cells, bits: this.bitsAt(k), window: null });
    b.positions = b.leafCounts = null;
    this.held = this.bytes();
    this.peak = Math.max(this.peak, this.held);
    this.generation++;
  }

  private up(encoder: GPUCommandEncoder, k: number): void {
    const prev = this.levels[k - 1];
    if (k >= PRESUM_MAX_LEVELS || prev.bits.every((x) => x === 0) || prev.cells <= 64) return this.done();
    const b = this.build!;
    encoder.clearBuffer(b.hash, 0, b.slots * 4);
    this.levelPass(encoder, k, true);
    this.compact(encoder, k);
    encoder.copyBufferToBuffer(b.hash, this.counterAt(k), b.read, 0, PRESUM_COUNTER_WORDS * 4);
    this.stage = { k: 'up', level: k };
  }

  private done(): void {
    this.dropBuild();
    this.stage = { k: 'ready' };
  }

  /** The frame's weights on level `k`: each cell's rows in leaves [a, b), made where they changed. */
  weights(encoder: GPUCommandEncoder, k: number, a: number, b: number): void {
    const l = this.levels[k];
    if (l.window && l.window[0] === a && l.window[1] === b) return;
    this.weightParams ??= this.buffer('presum weights params', PRESUM_PARAM_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const p = this.paramsFor(k, null, l.cells, 0, [a, b], this.weightParams);
    this.run(encoder, this.pipe('weights'), [[0, p], [8, l.prefix], [10, l.weights]], l.cells, 'presum weights');
    l.window = [a, b];
  }

  /**
   * The frame's plan from the sums: the level's cells as one entry (chunk `cellsChunk`) and the rows
   * of the leaves the window cuts, or null (`why`) where the rows are drawn.
   */
  plan(
    plan: ChunkDrawPlan[],
    chunkAt: (chunk: number) => { start: number; rows: number } | null,
    view: PresumView,
    cellsChunk: number,
    encoder: GPUCommandEncoder,
  ): ChunkDrawPlan[] | null {
    if (this.stage.k !== 'ready') {
      this.keepRows(this.stage.k === 'off' ? this.why : this.stage.k === 'idle' ? 'waiting' : 'building');
      return null;
    }
    let lo = Infinity;
    let hi = 0;
    let rows = 0;
    for (const e of plan) {
      const c = chunkAt(e.chunk);
      if (c === null) {
        this.keepRows('a chunk not in');
        return null;
      }
      const a = c.start + e.minRow;
      const b = c.start + Math.min(e.maxRow, c.rows);
      if (b > a) {
        lo = Math.min(lo, a);
        hi = Math.max(hi, b);
        rows += b - a;
      }
    }
    if (rows === 0 || rows !== hi - lo) {
      this.keepRows('plan not one window');
      return null;
    }
    const boxMax = [0, 1, 2].map((k) => this.boxMin[k] + this.boxSize[k]);
    const radius = heldRadius(view, this.boxMin, boxMax);
    if (radius === null) {
      this.keepRows('close in');
      return null;
    }
    const edges = this.levels.map((l) => cellEdge(this.boxSize, l.bits, view.ground));
    const k = chooseLevel(edges, radius, PRESUM_CELL, this.active);
    if (k === null) {
      this.keepRows('cells too coarse for the sprite');
      return null;
    }
    const w = splitWindow(lo, hi, this.leafRows, this.leaves, this.total);
    if (!w) {
      this.keepRows('window inside one time leaf');
      return null;
    }
    let cut = 0;
    for (const [a, b] of w.edges) cut += b - a;
    const cells = this.levels[k].cells;
    if (cells + cut > rows * PRESUM_COST_SHARE) {
      this.keepRows('rows cost less');
      return null;
    }
    this.active = k;
    this.weights(encoder, k, w.a, w.b);
    const out: ChunkDrawPlan[] = [{ chunk: cellsChunk, blockStarts: blockStartsFor(cells), blockCount: Math.ceil(cells / SAMPLE_BLOCK), minRow: 0, maxRow: cells }];
    out.push(...edgePlan(plan, (i) => chunkAt(i)?.start ?? null, w.edges));
    this.drew = true;
    this.why = '';
    return out;
  }
}

const startsCache = new Map<number, Uint32Array>();
/** Every block of `rows` rows. */
function blockStartsFor(rows: number): Uint32Array {
  let s = startsCache.get(rows);
  if (!s) {
    if (startsCache.size > 32) startsCache.clear();
    s = new Uint32Array(Math.ceil(rows / SAMPLE_BLOCK)).map((_, i) => i * SAMPLE_BLOCK);
    startsCache.set(rows, s);
  }
  return s;
}

/** The plan's entries cut to `edges` (global rows): each entry's blocks that touch them, its rows narrowed. */
export function edgePlan(plan: ChunkDrawPlan[], startOf: (chunk: number) => number | null, edges: [number, number][]): ChunkDrawPlan[] {
  const out: ChunkDrawPlan[] = [];
  for (const e of plan) {
    const s = startOf(e.chunk);
    if (s === null) continue;
    for (const [g0, g1] of edges) {
      const lo = Math.max(g0 - s, e.minRow, 0);
      const hi = Math.min(g1 - s, e.maxRow);
      if (hi <= lo) continue;
      const starts = e.blockStarts.subarray(0, e.blockCount);
      let first = 0;
      while (first < starts.length && starts[first] + SAMPLE_BLOCK <= lo) first++;
      let last = first;
      while (last < starts.length && starts[last] < hi) last++;
      if (last > first) out.push({ chunk: e.chunk, blockStarts: starts.slice(first, last), blockCount: last - first, minRow: lo, maxRow: hi });
    }
  }
  return out;
}

export { PRESUM_LEAVES_MAX };
