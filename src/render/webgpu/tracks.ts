/**
 * The GPU tracks in the WebGPU renderer: the store's tracks and keys uploaded
 * once, each frame a compute pass that places every unit at the playhead and
 * fills one instance run a mesh, then one indirect draw a mesh with the
 * instanced figure pipeline. The CPU writes the uniforms and a few bytes of
 * counters; nothing per unit.
 */

import { VERTS_A_PERSON } from '../peopleThrough';
import { GPU_DEPTH_TEST } from '../depth';
import { INSTANCE_STRIDE } from '../../figures/instances';
import { KEY_U32, KEYS_PER_BUFFER, sameKeys, sameRows, type GpuTrackStore } from '../gpuTracks/store';
import { FINISH_WGSL, MARKS_WGSL, PLACE_WGSL, TRAIL_WGSL } from '../gpuTracks/shader';
import { visWords } from '../gpuTracks/visibility';
import { EVENT_F32, EVENT_VERTS, EVENT_WGSL } from '../gpuTracks/events';
import { personMeshes, TRACKS_UNIFORM_BYTES, trackRuns, writeTracksUniform } from '../gpuTracks/gpuLayout';
import { mostTrailRoom, TRAIL_VERTEX_BYTES, TrailRoom } from '../gpuTracks/trailWalk';
import type { GpuFigures } from './figures';
import type { GpuSymbols } from './symbols';
import type { SymbolParams } from '../types';

export interface GpuTracksFrame {
  store: GpuTrackStore;
  /** Playhead, dataset seconds. */
  t: number;
  viewProj: Float32Array;
  camera: ArrayLike<number>;
  /** Focal length in pixels (perspective), or 0 and the pixel size (orthographic). */
  focalPx: number;
  orthoPx: number;
  minPixels: number;
  stale: number;
  /** Data units at true size (units a metre times the figure scale). */
  scale: number;
  /** True-size length on screen from which the full figure is drawn, and below which a dart. */
  fullPx: number;
  dartPx: number;
  /** Most triangles the figures may come to; a mesh's run holds what fits in it. */
  triangleBudget: number;
  /** Seconds of trail behind each unit; 0 none. */
  trailSeconds: number;
  /** Drop lines from each unit down to this height (the data's floor); null or absent: none. */
  dropFloor?: number | null;
  /** One bit a track, set when shown; null: all. */
  visible?: Uint32Array | null;
  /** Whose shots and bursts are drawn: a match's index, or `SCOPE_ALL`, `SCOPE_NONE` (`match/together.ts`). */
  effectScope?: number;
  /** Seconds of streak behind a weapon; 0 hides weapons. */
  weapons?: number;
  /** Seconds a death stays marked; 0 none. */
  markerSeconds?: number;
  /** Far off: 0 figure, 1 arrow, 2 symbol (`symbols/lod.ts`). */
  farMode?: number;
  symbolThreshold?: number;
  symbolPx?: number;
  /** Drop lines under weapons in flight too. */
  weaponDrops?: boolean;
  /** The living people among them show through walls (`peopleThrough.ts`). */
  people?: boolean;
}

/** Groups of 64 for `n` threads, in rows of at most 65535 groups (the shader counts rows by `num_workgroups`). */
function dispatch(pass: GPUComputePassEncoder, n: number): void {
  const groups = Math.ceil(n / 64);
  if (!groups) return;
  const x = Math.min(groups, 65535);
  pass.dispatchWorkgroups(x, Math.ceil(groups / x));
}

/** Uniform bytes. */
const U_BYTES = TRACKS_UNIFORM_BYTES;
/** Bytes a write of the keys carries, and milliseconds a frame may spend on them; see `flushWrites`. */
const TRACK_WRITE_BYTES = 4 * 1024 * 1024;
const TRACK_WRITE_MS = 3;

interface Uploaded {
  store: GpuTrackStore;
  tracks: GPUBuffer;
  keysA: GPUBuffer;
  keysA1: GPUBuffer;
  keysB: GPUBuffer;
  runs: GPUBuffer;
  runFirst: Uint32Array;
  runRoom: Uint32Array;
  counts: GPUBuffer;
  args: GPUBuffer;
  argsInit: Uint32Array;
  /** The meshes people are drawn with, and a draw each of their instances as blobs (`peopleThrough.ts`), once asked for. */
  people: number[];
  peopleArgs: GPUBuffer | null;
  instances: GPUBuffer;
  trail: GPUBuffer;
  /** How big the trail buffer is and how fine the trails are, by what the last frames needed. */
  trailRoom: TrailRoom;
  trailArgs: GPUBuffer;
  vis: GPUBuffer;
  /** Every turret's rows, bound to the figures' own shader for them; null: none. */
  gunGroup: GPUBindGroup | null;
  guns: GPUBuffer | null;
  events: GPUBuffer | null;
  eventGroup: GPUBindGroup | null;
  /** The visibility bits last sent, to send them again only when they change. */
  visSent: Uint32Array | null | undefined;
  marks: GPUBuffer | null;
  markColour: GPUBuffer | null;
  markGroup: GPUBindGroup | null;
  placeGroup: GPUBindGroup;
  finishGroup: GPUBindGroup;
  bytes: number;
}

export class GpuTracks {
  private readonly place: GPUComputePipeline;
  private readonly finish: GPUComputePipeline;
  private readonly marks: GPUComputePipeline;
  private readonly uniform: GPUBuffer;
  private readonly meshCountBuf: GPUBuffer;
  private readonly u = new ArrayBuffer(U_BYTES);
  private readonly trailPipeline: GPURenderPipeline;
  private readonly eventPipeline: GPURenderPipeline;
  /** This frame's events under way: the first and how many. */
  private events: [number, number] = [0, 0];
  private trailsOn = false;
  private peopleOn = false;
  private up: Uploaded | null = null;
  /** Where the glyphs' run starts in the instances. */
  private glyphFirst = 0;
  /** The trails' vertex count of a frame before, on its way back (never waited for), and whether a buffer of another size is being made. */
  private readonly trailRead: { buffer: GPUBuffer; state: 'free' | 'copied' | 'mapping'; of: Uploaded | null };
  private trailComing = false;
  /** GPU bytes held, for the stats. */
  bytes = 0;

  private constructor(
    private readonly device: GPUDevice,
    p: { place: GPUComputePipeline; finish: GPUComputePipeline; marks: GPUComputePipeline; trail: GPURenderPipeline; events: GPURenderPipeline },
  ) {
    this.place = p.place;
    this.finish = p.finish;
    this.marks = p.marks;
    this.trailPipeline = p.trail;
    this.uniform = device.createBuffer({ label: 'tracks uniforms', size: U_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.eventPipeline = p.events;
    this.trailRead = { buffer: device.createBuffer({ label: 'track trails needed', size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), state: 'free', of: null };
    this.meshCountBuf = device.createBuffer({ label: 'tracks mesh count', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /**
   * The GPU tracks with their pipelines compiled off the frame: the place shader alone took the GPU process 200 ms
   * to compile, and made on the frame the tracks were first drawn (while a recording played) it held that frame as
   * long. Asked for as soon as a dataset may want tracks (`Renderer.gpuTracksReady`), ready long before they are.
   */
  static async create(device: GPUDevice, colorFormat: GPUTextureFormat, depthFormat: GPUTextureFormat): Promise<GpuTracks> {
    const compute = (label: string, code: string, entryPoint: string) =>
      device.createComputePipelineAsync({ label, layout: 'auto', compute: { module: device.createShaderModule({ label, code }), entryPoint } });
    const tm = device.createShaderModule({ label: 'tracks trail', code: TRAIL_WGSL });
    const em = device.createShaderModule({ label: 'tracks events', code: EVENT_WGSL });
    const blend: GPUBlendState = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } };
    const [place, finish, marks, trail, events] = await Promise.all([
      compute('tracks place', PLACE_WGSL, 'place'),
      compute('tracks finish', FINISH_WGSL, 'finish'),
      compute('tracks marks', MARKS_WGSL, 'marks'),
      device.createRenderPipelineAsync({
        label: 'tracks trail',
        layout: 'auto',
        vertex: { module: tm, entryPoint: 'vsTrail', buffers: [{ arrayStride: 32, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }, { shaderLocation: 1, offset: 16, format: 'float32x4' }] }] },
        fragment: { module: tm, entryPoint: 'fsTrail', targets: [{ format: colorFormat, blend: { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } } }] },
        primitive: { topology: 'line-list' },
        depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: GPU_DEPTH_TEST },
      }),
      device.createRenderPipelineAsync({
        label: 'tracks events',
        layout: 'auto',
        vertex: { module: em, entryPoint: 'vsEvent', buffers: [{ arrayStride: EVENT_F32 * 4, stepMode: 'instance', attributes: [0, 1, 2].map((k) => ({ shaderLocation: k, offset: k * 16, format: 'float32x4' as const })) }] },
        fragment: { module: em, entryPoint: 'fsEvent', targets: [{ format: colorFormat, blend }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: GPU_DEPTH_TEST },
      }),
    ]);
    return new GpuTracks(device, { place, finish, marks, trail, events });
  }

  /**
   * Writes still to make, a few megabytes a frame; see `flushWrites`.
   *
   * Gigabytes of keys written in one go held the page for seconds, and past
   * 2 GiB of them in one frame the GPU process gave out: the device was lost
   * right after the upload of a 279 M-key overlay. Nothing is placed or drawn
   * until every write is made.
   */
  private writes: { buffer: GPUBuffer; data: ArrayBufferView; offset: number }[] = [];

  /** Whether the tracks are still on their way to the GPU. */
  get uploading(): boolean {
    return this.writes.length > 0;
  }

  private flushWrites(): void {
    const until = performance.now() + TRACK_WRITE_MS;
    while (this.writes.length > 0 && performance.now() < until) {
      const w = this.writes[0];
      const n = Math.min(TRACK_WRITE_BYTES, w.data.byteLength - w.offset);
      this.device.queue.writeBuffer(w.buffer, w.offset, w.data.buffer, w.data.byteOffset + w.offset, n);
      w.offset += n;
      if (w.offset >= w.data.byteLength) this.writes.shift();
    }
  }

  /** `from`: the upload of a store of the same rows (`sameRows`: models that came late), whose keys, guns, events and marks are taken as they are. */
  private upload(s: GpuTrackStore, triangleBudget: number, from: Uploaded | null = null): Uploaded {
    const dev = this.device;
    const buf = (label: string, data: ArrayBufferView, usage: number) => {
      const b = dev.createBuffer({ label, size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST });
      if (data.byteLength > TRACK_WRITE_BYTES) this.writes.push({ buffer: b, data, offset: 0 });
      else dev.queue.writeBuffer(b, 0, data.buffer, data.byteOffset, data.byteLength);
      return b;
    };
    const S = GPUBufferUsage.STORAGE;
    // The turret and gun keys, where there are any, after the tracks in the same buffer (`store.ts`): the place shader finds them there.
    const aimBytes = s.keysAim ? s.trackData.byteLength + s.keysAim.byteLength : 0;
    let trackWords: Uint32Array = s.trackData;
    if (s.keysAim && aimBytes <= dev.limits.maxStorageBufferBindingSize) {
      trackWords = new Uint32Array(s.trackData.length + s.keysAim.length);
      trackWords.set(s.trackData);
      trackWords.set(s.keysAim, s.trackData.length);
    }
    const tracks = buf('tracks', trackWords, S);
    // The keys in two buffers when there are more than one may hold.
    const keysA = from?.keysA ?? buf('track keys', s.keysA.subarray(0, Math.min(s.keys, KEYS_PER_BUFFER) * KEY_U32), S);
    // Only the keys there are: the array past them is room the load did not use.
    const keysA1 = from?.keysA1 ?? buf('track keys (2)', s.keys > KEYS_PER_BUFFER ? s.keysA.subarray(KEYS_PER_BUFFER * KEY_U32, s.keys * KEY_U32) : new Uint32Array(4), S);
    const keysB = from?.keysB ?? buf('track attitudes', s.keysB, S);
    // A run per mesh, then the glyphs' run (`gpuLayout.ts`).
    const M = s.meshes.length;
    const { runFirst, runRoom, runsData, argsInit, glyphFirst, total } = trackRuns(s, triangleBudget);
    this.glyphFirst = glyphFirst;
    const runs = buf('track runs', runsData, S);
    const counts = dev.createBuffer({ label: 'track counts', size: Math.max(16, (M + 2) * 4), usage: S | GPUBufferUsage.COPY_DST });
    const args = buf('track draws', argsInit, S | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC);
    const instances = dev.createBuffer({ label: 'track instances', size: Math.max(64, total * INSTANCE_STRIDE * 4), usage: S | GPUBufferUsage.VERTEX });
    const trailRoom = new TrailRoom(s.tracks, mostTrailRoom(dev.limits.maxStorageBufferBindingSize));
    const trail = this.trailBuffer(trailRoom.room);
    const trailArgs = buf('track trail draw', new Uint32Array([0, 1, 0, 0, 0, 0, 0, 0]), S | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC);
    // The shown bits, and as many again for the greyed ones (`visibility.ts` withHidden).
    const vis = dev.createBuffer({ label: 'track visibility', size: Math.max(16, 2 * visWords(s) * 4), usage: S | GPUBufferUsage.COPY_DST });
    const mk = s.markers && s.markers.count ? s.markers : null;
    const marks = mk ? (from?.marks ?? buf('track marks', mk.data, S)) : null;
    const markColour = mk ? buf('track mark colours', mk.colour, S) : null;
    const trailGroups = this.trailGroups({ tracks, keysA, keysA1, keysB, runs, counts, instances, vis, marks, markColour }, trail);
    const finishGroup = dev.createBindGroup({
      layout: this.finish.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: runs } },
        { binding: 1, resource: { buffer: counts } },
        { binding: 2, resource: { buffer: args } },
        { binding: 3, resource: { buffer: this.meshCountBuf } },
        { binding: 4, resource: { buffer: trailArgs } },
      ],
    });
    const guns = from ? from.guns : s.guns ? buf('track guns', s.guns, S) : null;
    const events = from ? from.events : s.events ? buf('track events', s.events.data, GPUBufferUsage.VERTEX) : null;
    const eventGroup = events ? dev.createBindGroup({ label: 'tracks events', layout: this.eventPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: { buffer: vis } }] }) : null;
    const bytes = (guns?.size ?? 0) + (events?.size ?? 0) + tracks.size + keysA.size + keysA1.size + keysB.size + runs.size + counts.size + args.size + instances.size + trail.size + vis.size + (marks?.size ?? 0) + (markColour?.size ?? 0);
    return { store: s, tracks, keysA, keysA1, keysB, runs, runFirst, runRoom, counts, args, argsInit, people: personMeshes(s), peopleArgs: null, instances, trail, trailRoom, trailArgs, vis, guns, gunGroup: null, events, eventGroup, visSent: undefined, marks, markColour, ...trailGroups, finishGroup, bytes };
  }

  private trailBuffer(vertices: number): GPUBuffer {
    return this.device.createBuffer({ label: 'track trails', size: vertices * TRAIL_VERTEX_BYTES, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX });
  }

  /** What writes into the trail buffer `trail`: the place pass's bindings and the marks'. */
  private trailGroups(b: Pick<Uploaded, 'tracks' | 'keysA' | 'keysA1' | 'keysB' | 'runs' | 'counts' | 'instances' | 'vis' | 'marks' | 'markColour'>, trail: GPUBuffer): Pick<Uploaded, 'placeGroup' | 'markGroup'> {
    const group = (p: GPUComputePipeline, buffers: GPUBuffer[]) =>
      this.device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
    return {
      placeGroup: group(this.place, [this.uniform, b.tracks, b.keysA, b.keysB, b.runs, b.counts, b.instances, trail, b.vis, b.keysA1]),
      markGroup: b.marks && b.markColour ? group(this.marks, [this.uniform, b.marks, b.markColour, b.counts, trail]) : null,
    };
  }

  /**
   * What the trails of a frame before needed, read back without waiting, and a buffer of another size once that asks for
   * one: made beside the old one, which stays until the card has it. Written anew each frame, nothing is copied.
   */
  private followTrails(up: Uploaded): void {
    const r = this.trailRead;
    if (r.state === 'copied') {
      r.state = 'mapping';
      r.buffer.mapAsync(GPUMapMode.READ).then(
        () => {
          const need = new Uint32Array(r.buffer.getMappedRange())[0];
          r.buffer.unmap();
          r.state = 'free';
          if (this.up === r.of) r.of!.trailRoom.needed(need);
        },
        () => (r.state = 'free'),
      );
    }
    const t = up.trailRoom;
    if (t.want === t.room || this.trailComing) return;
    this.trailComing = true;
    const dev = this.device;
    const want = t.want;
    dev.pushErrorScope('out-of-memory');
    const next = this.trailBuffer(want);
    dev.popErrorScope().then((refused) => {
      this.trailComing = false;
      if (refused || this.up !== up) {
        next.destroy();
        if (refused) t.refused();
        return;
      }
      Object.assign(up, this.trailGroups(up, next));
      this.bytes += next.size - up.trail.size;
      up.trail.destroy();
      up.trail = next;
      t.want = want;
      t.took();
    }, () => (this.trailComing = false));
  }

  /** Lets the upload go, but for the buffers `next` took over from it. */
  private release(next: Uploaded | null = null): void {
    const u = this.up;
    if (!u) return;
    const taken = new Set<GPUBuffer | null>(next ? [next.keysA, next.keysA1, next.keysB, next.marks, next.guns, next.events] : []);
    for (const b of [u.tracks, u.keysA, u.keysA1, u.keysB, u.runs, u.counts, u.args, u.peopleArgs, u.instances, u.trail, u.trailArgs, u.vis, u.marks, u.markColour, u.guns, u.events]) {
      if (!b || taken.has(b)) continue;
      b.destroy();
      this.writes = this.writes.filter((w) => w.buffer !== b);
    }
    this.up = null;
    this.bytes = 0;
  }

  /** Places every unit: a compute pass into `encoder`, before the scene pass that draws them. */
  compute(encoder: GPUCommandEncoder, f: GpuTracksFrame, timestampWrites?: GPUComputePassTimestampWrites): void {
    if (this.up && this.up.store !== f.store && sameKeys(this.up.store, f.store)) {
      // Recoloured: only the tracks' table again, not gigabytes of keys.
      this.device.queue.writeBuffer(this.up.tracks, 0, f.store.trackData.buffer, f.store.trackData.byteOffset, f.store.trackData.byteLength);
      if (this.up.markColour && f.store.markers) this.device.queue.writeBuffer(this.up.markColour, 0, f.store.markers.colour.buffer, f.store.markers.colour.byteOffset, f.store.markers.colour.byteLength);
      this.up.store = f.store;
    }
    if (this.up && this.up.store !== f.store && sameRows(this.up.store, f.store)) {
      // Models came late: the table, the runs and the instances anew, over the keys that are there. Sent again, every unit was gone meanwhile.
      const next = this.upload(f.store, f.triangleBudget, this.up);
      this.release(next);
      this.up = next;
      this.bytes = next.bytes;
    }
    if (!this.up || this.up.store !== f.store) {
      this.release();
      this.up = this.upload(f.store, f.triangleBudget);
      this.bytes = this.up.bytes;
    }
    if (this.writes.length > 0) {
      this.flushWrites();
      if (this.writes.length > 0) return;
    }
    const up = this.up;
    const s = f.store;
    this.followTrails(up);
    const { markSeconds, trailsOn, events } = writeTracksUniform(this.u, f, f.viewProj, f.camera, { trailRoom: up.trailRoom.room, trailTolerance: up.trailRoom.tolerance, marks: !!up.markGroup });
    if (f.visible && f.visible !== up.visSent) this.device.queue.writeBuffer(up.vis, 0, f.visible.buffer, f.visible.byteOffset, Math.min(f.visible.byteLength, up.vis.size));
    up.visSent = f.visible ?? null;
    this.trailsOn = trailsOn;
    this.events = events;
    this.device.queue.writeBuffer(this.uniform, 0, this.u);
    this.device.queue.writeBuffer(this.meshCountBuf, 0, new Uint32Array([s.meshes.length, up.trailRoom.room, 0, 0]));
    // Counters to zero, and the draws' instance counts with them.
    this.device.queue.writeBuffer(up.counts, 0, new Uint32Array(Math.max(4, s.meshes.length + 2)));
    this.device.queue.writeBuffer(up.args, 0, up.argsInit);
    const pass = encoder.beginComputePass({ label: 'tracks', timestampWrites });
    pass.setPipeline(this.place);
    pass.setBindGroup(0, up.placeGroup);
    dispatch(pass, s.tracks);
    if (up.markGroup && markSeconds > 0) {
      pass.setPipeline(this.marks);
      pass.setBindGroup(0, up.markGroup);
      dispatch(pass, s.markers?.count ?? 0);
    }
    pass.setPipeline(this.finish);
    pass.setBindGroup(0, up.finishGroup);
    pass.dispatchWorkgroups(Math.ceil((s.meshes.length + 2) / 64));
    pass.end();
    this.peopleOn = !!f.people && up.people.length > 0;
    if (this.peopleOn) this.peopleDraws(encoder, up);
    if (this.trailRead.state === 'free') {
      encoder.copyBufferToBuffer(up.trailArgs, 16, this.trailRead.buffer, 0, 4);
      encoder.clearBuffer(up.trailArgs, 16, 4);
      this.trailRead.state = 'copied';
      this.trailRead.of = up;
    }
  }

  /** The draws, inside the scene pass: one indirect instanced draw a mesh. */
  draw(pass: GPURenderPassEncoder, figures: GpuFigures, bindGroup: GPUBindGroup): void {
    const up = this.up;
    if (!up || this.writes.length > 0) return;
    if (up.guns && !up.gunGroup)
      up.gunGroup = this.device.createBindGroup({ label: 'track guns', layout: figures.gunLayout, entries: [{ binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: { buffer: up.guns } }] });
    figures.drawIndirect(pass, up.store.meshes, up.instances, up.runFirst, up.runRoom, up.args, bindGroup, up.gunGroup);
  }

  /** The shots, flashes and bursts under way (`gpuTracks/events.ts`), inside the scene pass after everything solid and the see-through level: one instanced draw. */
  drawEvents(pass: GPURenderPassEncoder): void {
    const up = this.up;
    if (!up?.events || !up.eventGroup || !this.events[1] || this.writes.length > 0) return;
    pass.setPipeline(this.eventPipeline);
    pass.setBindGroup(0, up.eventGroup);
    pass.setVertexBuffer(0, up.events);
    pass.draw(EVENT_VERTS, this.events[1], 0, this.events[0]);
  }

  /** The people's meshes' instance counts into the draws of their blobs. */
  private peopleDraws(encoder: GPUCommandEncoder, up: Uploaded): void {
    if (!up.peopleArgs) {
      const init = new Uint32Array(up.people.length * 4);
      for (let i = 0; i < up.people.length; i++) init[i * 4] = VERTS_A_PERSON;
      up.peopleArgs = this.device.createBuffer({ label: 'track people draws', size: init.byteLength, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(up.peopleArgs, 0, init);
    }
    for (let i = 0; i < up.people.length; i++) encoder.copyBufferToBuffer(up.args, up.people[i] * 16 + 4, up.peopleArgs, i * 16 + 4, 4);
  }

  /** The people as blobs, from the instances their figures are drawn from: `GpuPeople`'s pipeline and group are set. */
  drawPeople(pass: GPURenderPassEncoder): void {
    const up = this.up;
    if (!up?.peopleArgs || !this.peopleOn || this.writes.length > 0) return;
    for (let i = 0; i < up.people.length; i++) {
      const m = up.people[i];
      if (!up.runRoom[m]) continue;
      pass.setVertexBuffer(0, up.instances, up.runFirst[m] * INSTANCE_STRIDE * 4);
      pass.drawIndirect(up.peopleArgs, i * 16);
    }
  }

  /** The glyphs (symbols, weapons, decoys), inside the scene pass after the trails: one indirect quad draw. */
  drawGlyphs(pass: GPURenderPassEncoder, glyphs: GpuSymbols, p: SymbolParams, viewProj: Float32Array, camera: ArrayLike<number>, w: number, h: number): void {
    const up = this.up;
    if (!up || this.writes.length > 0) return;
    glyphs.drawIndirect(pass, p, viewProj, camera, w, h, up.instances, this.glyphFirst, up.args, up.store.meshes.length * 16);
  }

  /** The trails, inside the scene pass after the figures: one indirect line draw. */
  drawTrails(pass: GPURenderPassEncoder, bindGroup: GPUBindGroup): void {
    const up = this.up;
    if (!up || !this.trailsOn || this.writes.length > 0) return;
    pass.setPipeline(this.trailPipeline);
    pass.setBindGroup(0, bindGroup);
    pass.setVertexBuffer(0, up.trail);
    pass.drawIndirect(up.trailArgs, 0);
  }

  get trailLayout(): GPUBindGroupLayout {
    return this.trailPipeline.getBindGroupLayout(0);
  }

  dispose(): void {
    this.release();
    this.uniform.destroy();
    this.trailRead.buffer.destroy();
    this.meshCountBuf.destroy();
  }
}
