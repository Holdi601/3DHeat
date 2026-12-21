/**
 * A level's plants and placed models for the native viewport: what `GpuPlants` uploads on WebGPU (`../plants.ts`),
 * sent over `viewport_level` (one after the other with the level's messages), and what a frame draws, in the
 * packet's `SECTION.plants` - planned here with the same `PlantPlan` the web engines use, so every engine draws the
 * same shapes of the same trees.
 *
 * - `LEVEL_PLANTS`: the kinds' shape pairs, vertex floats (6 a vertex), colour floats (3 a vertex), index count and
 *   tree floats (`PLANT_FLOATS` a tree), then the spans (two words a pair: first index, index count), the kinds'
 *   first pair, the vertices, colours and indices. Pairs 0: no plants (the viewport lets them go).
 * - `LEVEL_PLANT_TREES`: a byte offset into the trees, then that slice of them (`PLANT_UPLOAD_BYTES` a frame).
 *
 * The viewport drops its plants with the level (`LEVEL_NONE`), so `setLevel` (after it) makes them go again.
 */
import { frustumPlanes } from '../worldTiles';
import { PLANT_FLOATS, PLANT_UPLOAD_BYTES, PlantPlan, plantPixels, plantShapes, type LevelPlants } from '../plants';
import type { FrameParams } from '../types';
import type { PacketWriter } from './framePacket';

export const LEVEL_PLANTS = 10;
export const LEVEL_PLANT_TREES = 11;

/** `LEVEL_PLANTS` for `p` (none: the empty message that lets them go). */
export function plantsMessage(p: LevelPlants | null): Uint8Array {
  if (!p || !p.count) return new Uint8Array(new Uint32Array([LEVEL_PLANTS, 0, 0, 0, 0, 0, 0]).buffer);
  const s = plantShapes(p);
  const head = 7;
  const words = head + s.spans.length + s.kindAt.length + s.vertices.length + s.colours.length + s.indices.length;
  const buf = new ArrayBuffer(words * 4);
  const u = new Uint32Array(buf);
  const f = new Float32Array(buf);
  u.set([LEVEL_PLANTS, s.spans.length / 2, s.kindAt.length, s.vertices.length, s.colours.length, s.indices.length, p.count * PLANT_FLOATS]);
  let at = head;
  u.set(s.spans, at);
  at += s.spans.length;
  u.set(s.kindAt, at);
  at += s.kindAt.length;
  f.set(s.vertices, at);
  at += s.vertices.length;
  f.set(s.colours, at);
  at += s.colours.length;
  u.set(s.indices, at);
  return new Uint8Array(buf);
}

export class NativePlants {
  /** The level's plants (`setLevel`), and those the viewport has been sent. */
  private want: LevelPlants | null = null;
  private sent: LevelPlants | null = null;
  /** Tree bytes sent so far; drawn once all are. */
  private written = 0;
  private readonly planner = new PlantPlan();
  private readonly planes = new Float32Array(24);

  constructor(private readonly send: (bytes: Uint8Array) => void) {}

  /** A new level (after `LEVEL_NONE`, which let the old plants go): its plants go with the next frames. */
  setLevel(plants: LevelPlants | null): void {
    this.want = plants && plants.count ? plants : null;
    this.sent = null;
    this.written = 0;
  }

  /** Before the frame's packet: new plants sent, then their trees a slice a frame. */
  prepare(): void {
    const plants = this.want;
    if (plants !== this.sent) {
      const had = this.sent !== null;
      this.sent = plants && plants.count ? plants : null;
      this.written = 0;
      if (this.sent || had) this.send(plantsMessage(this.sent));
    }
    const s = this.sent;
    if (!s || this.written >= s.instances.byteLength) return;
    const n = Math.min(PLANT_UPLOAD_BYTES, s.instances.byteLength - this.written);
    const out = new Uint8Array(8 + n);
    new Uint32Array(out.buffer, 0, 2).set([LEVEL_PLANT_TREES, this.written]);
    out.set(new Uint8Array(s.instances.buffer, s.instances.byteOffset + this.written, n), 8);
    this.send(out);
    this.written += n;
  }

  /** Whether trees are still on their way (another frame is wanted). */
  get pending(): boolean {
    return !!this.sent && this.written < this.sent.instances.byteLength;
  }

  /** The draws in view, once every tree has gone. */
  write(w: PacketWriter, p: FrameParams, section: number): void {
    const look = p.level?.kind === 'model' ? p.level.plants : undefined;
    const plants = this.sent;
    if (!plants || !look?.show || this.pending) return;
    frustumPlanes(p.viewProj, this.planes);
    this.planner.plan(plants, this.planes, { camera: p.cameraPos, ...plantPixels(p.proj, p.height, p.perspective), bias: look.bias ?? 1 });
    if (!this.planner.draws) return;
    w.open(section);
    w.word(look.colour ? 1 : 0);
    w.word(this.planner.draws);
    for (let i = 0; i < this.planner.draws * 4; i++) w.word(this.planner.list[i]);
    w.close();
  }

  /** This frame's plan (for the counts the page shows), or null. */
  get plan(): PlantPlan {
    return this.planner;
  }
}
