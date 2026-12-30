/**
 * A level's plants and placed models for the native viewport: what `GpuPlants` uploads on WebGPU (`../plants.ts`),
 * sent over `viewport_level` (one after the other with the level's messages), and what a frame draws, in the
 * packet's `SECTION.plants` - planned here with the same `PlantPlan` the web engines use, so every engine draws the
 * same shapes of the same trees.
 *
 * - `LEVEL_PLANTS`: the kinds' shape pairs, kinds, vertex floats (6 a vertex), colour floats (3 a vertex), index
 *   count, tree floats (`PLANT_FLOATS` a tree), UV floats (2 a vertex, 0 when no shape has a texture), tile words (1
 *   a vertex, 0 when none tiles), tile-rectangle floats (4 a tile) and the first kind drawn as a structure
 *   (`LevelPlants.firstStructure`); then the spans (`PLANT_SPAN` words a pair: first index, solid indices, glass
 *   indices), the kinds' first pair, the vertices, colours, UVs, tiles, tile rectangles and indices. Pairs 0: no
 *   plants (the viewport lets them go).
 * - `LEVEL_PLANT_TREES`: a byte offset into the trees, then that slice of them (`PLANT_UPLOAD_BYTES` a frame).
 *
 * The viewport drops its plants with the level (`LEVEL_NONE`), so `setLevel` (after it) makes them go again.
 */
import { frustumPlanes } from '../worldTiles';
import { PLANT_FLOATS, PLANT_SPAN, PLANT_UPLOAD_BYTES, PlantPlan, plantPixels, plantShapes, plantStructures, samePlantGeometry, type LevelPlants } from '../plants';
import type { FrameParams } from '../types';
import type { PacketWriter } from './framePacket';

export const LEVEL_PLANTS = 10;
export const LEVEL_PLANT_TREES = 11;

/** `LEVEL_PLANTS` for `p` (none: the empty message that lets them go). */
/** Words before a `LEVEL_PLANTS` message's arrays. */
export const PLANTS_HEAD = 11;

export function plantsMessage(p: LevelPlants | null): Uint8Array {
  if (!p || !p.count) return new Uint8Array(new Uint32Array(PLANTS_HEAD).fill(0).fill(LEVEL_PLANTS, 0, 1).buffer);
  const s = plantShapes(p);
  const uvs = s.uvs ?? new Float32Array(0);
  const tiles = s.tiles && p.tileRects ? s.tiles : new Uint32Array(0);
  const rects = tiles.length && p.tileRects ? p.tileRects : new Float32Array(0);
  const words = PLANTS_HEAD + s.spans.length + s.kindAt.length + s.vertices.length + s.colours.length + uvs.length + tiles.length + rects.length + s.indices.length;
  const buf = new ArrayBuffer(words * 4);
  const u = new Uint32Array(buf);
  const f = new Float32Array(buf);
  u.set([LEVEL_PLANTS, s.spans.length / PLANT_SPAN, s.kindAt.length, s.vertices.length, s.colours.length, s.indices.length, p.count * PLANT_FLOATS, uvs.length, tiles.length, rects.length, p.firstStructure]);
  let at = PLANTS_HEAD;
  u.set(s.spans, at);
  at += s.spans.length;
  u.set(s.kindAt, at);
  at += s.kindAt.length;
  f.set(s.vertices, at);
  at += s.vertices.length;
  f.set(s.colours, at);
  at += s.colours.length;
  f.set(uvs, at);
  at += uvs.length;
  u.set(tiles, at);
  at += tiles.length;
  f.set(rects, at);
  at += rects.length;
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

  /**
   * The same shapes and trees drawn from another atlas: the viewport puts the tiles' places in with the level's own
   * (`LEVEL_TILES`), nothing goes again here.
   */
  retile(plants: LevelPlants | null | undefined): void {
    if (!plants || !this.want || !samePlantGeometry(this.want, plants)) return;
    if (this.sent === this.want) this.sent = plants;
    this.want = plants;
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

  /**
   * The draws in view, once every tree has gone: the kinds drawn as plants with the plants switch, those drawn as
   * structures with the "Shell faces" one. The section: their own colours or the level's grey, from their texture
   * or not, the draws of plant kinds (`PlantPlan.split`, those after are structures'), the draw count, then four
   * words a draw.
   */
  write(w: PacketWriter, p: FrameParams, section: number): void {
    const level = p.level?.kind === 'model' ? p.level : null;
    const look = level?.plants;
    const plants = this.sent;
    if (!plants || !look || this.pending) return;
    const want = { plants: look.show, structures: !!level?.structure.showFaces && plantStructures(plants) };
    if (!want.plants && !want.structures) return;
    frustumPlanes(p.viewProj, this.planes);
    this.planner.plan(plants, this.planes, { camera: p.cameraPos, ...plantPixels(p.proj, p.height, p.perspective), bias: look.bias ?? 1, ...want });
    if (!this.planner.draws) return;
    w.open(section);
    w.word(look.colour ? 1 : 0);
    w.word(look.texture ? 1 : 0);
    w.word(this.planner.split);
    w.word(this.planner.draws);
    for (let i = 0; i < this.planner.draws * 4; i++) w.word(this.planner.list[i]);
    w.close();
  }

  /** This frame's plan (for the counts the page shows), or null. */
  get plan(): PlantPlan {
    return this.planner;
  }
}
