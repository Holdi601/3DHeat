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
 * - `LEVEL_PLANT_EDGES`: the structures' edge lines (`plantEdges.ts`), sent once they are first shown: the pairs, the
 *   index count, two words a pair (`EDGE_SPAN`: first index, count), then the line ends in the shared vertices.
 * - `LEVEL_PLANT_INDICES`: index runs written over (`plantHides.ts`: a struck part's triangles or lines, hidden or put
 *   back): 0 the shapes' indices or 1 the edges', the runs, two words a run (first index, count), then their indices.
 *
 * The viewport drops its plants with the level (`LEVEL_NONE`), so `setLevel` (after it) makes them go again.
 */
import { frustumPlanes } from '../worldTiles';
import { PLANT_FLOATS, PLANT_SPAN, PLANT_UPLOAD_BYTES, PlantPlan, plantLayout, plantPixels, plantStructures, samePlantGeometry, type LevelPlants, type PlantShape } from '../plants';
import { EDGE_SPAN, PlantEdgeFeed, type PlantEdges } from '../plantEdges';
import { PlantHides } from '../plantHides';
import type { FrameParams } from '../types';
import type { PacketWriter } from './framePacket';
import { bytesOf, type MadeBytes, type MessageBytes, type MessagePiece } from './messageParts';

export const LEVEL_PLANTS = 10;
export const LEVEL_PLANT_TREES = 11;
export const LEVEL_PLANT_INDICES = 13;
export const LEVEL_PLANT_EDGES = 14;

/** Words before a `LEVEL_PLANTS` message's arrays. */
export const PLANTS_HEAD = 11;

/** A shape's indices moved on by `by` corners, a range at a time. */
function movedIndices(indices: Uint32Array, by: number): MessagePiece {
  if (!by) return bytesOf(indices);
  return {
    byteLength: indices.byteLength,
    part(from, n) {
      const a = from >> 2;
      const out = indices.slice(a, (from + n + 3) >> 2);
      for (let i = 0; i < out.length; i++) out[i] += by;
      return new Uint8Array(out.buffer, from - a * 4, n);
    },
  } satisfies MadeBytes;
}

/** `n` 32-bit words made a range at a time by `of` (a new array of the words `a` to `b`). */
function madeWords(n: number, of: (a: number, b: number) => Uint32Array | Float32Array): MadeBytes {
  return {
    byteLength: n * 4,
    part(from, count) {
      const a = from >> 2;
      return new Uint8Array(of(a, (from + count + 3) >> 2).buffer, from - a * 4, count);
    },
  };
}

/** A shape's tiles as words, 0 where it has none. */
const tileWords = (tiles: PlantShape['tiles'], n: number) => madeWords(n, (a, b) => (tiles ? Uint32Array.from(tiles.subarray(a, b)) : new Uint32Array(b - a)));

/**
 * `LEVEL_PLANTS` for `p` (none: the empty message that lets them go), its pieces in order: the shapes' own arrays, copied
 * as the message goes out a few milliseconds a task (`messageParts.ts`), and what has to be made for it made then.
 * Joined first, a big level's 0.5 to 1.9 GB held one frame for seconds; its tiles made first, 134 ms.
 */
export function plantsMessage(p: LevelPlants | null): MessagePiece[] {
  if (!p || !p.count) return [bytesOf(new Uint32Array(PLANTS_HEAD).fill(0).fill(LEVEL_PLANTS, 0, 1))];
  // `plantShapes`' order: every shape once, one after the other, all in one numbering.
  const l = plantLayout(p, Infinity);
  const tiled = l.tiles && !!p.tileRects;
  const rects = tiled ? p.tileRects! : new Float32Array(0);
  const head = new Uint32Array(PLANTS_HEAD + l.spans.length + l.kindAt.length);
  head.set([LEVEL_PLANTS, l.spans.length / PLANT_SPAN, l.kindAt.length, l.corners * 6, l.corners * 3, l.indices, p.count * PLANT_FLOATS, l.uvs ? l.corners * 2 : 0, tiled ? l.corners : 0, rects.length, p.firstStructure]);
  head.set(l.spans, PLANTS_HEAD);
  head.set(l.kindAt, PLANTS_HEAD + l.spans.length);
  const corners = l.shapes.map((s) => s.vertices.length / 6);
  const each = (of: (s: PlantShape, corners: number) => MessagePiece) => l.shapes.map((s, i) => of(s, corners[i]));
  let at = 0;
  return [
    bytesOf(head),
    ...each((s) => bytesOf(s.vertices)),
    ...each((s, n) => bytesOf(s.colours.subarray(0, n * 3))),
    ...(l.uvs ? each((s, n) => (s.uvs ? bytesOf(s.uvs.subarray(0, n * 2)) : madeWords(n * 2, (a, b) => new Float32Array(b - a).fill(-1)))) : []),
    ...(tiled ? each((s, n) => tileWords(s.tiles, n)) : []),
    bytesOf(rects),
    ...l.shapes.map((s, i) => movedIndices(s.indices, (at += corners[i]) - corners[i])),
  ];
}

/** `LEVEL_PLANT_EDGES` for the edges of the plants last sent. */
export function plantEdgesMessage(e: PlantEdges): Uint8Array {
  const out = new Uint32Array(3 + e.spans.length + e.indices.length);
  out.set([LEVEL_PLANT_EDGES, e.spans.length / EDGE_SPAN, e.indices.length]);
  out.set(e.spans, 3);
  out.set(e.indices, 3 + e.spans.length);
  return new Uint8Array(out.buffer);
}

type PlantRun = [first: number, indices: Uint32Array];

/** `LEVEL_PLANT_INDICES`: `runs` (first index, its indices) of the shapes' indices (0) or the edges' (1). */
export function plantIndicesMessage(which: 0 | 1, runs: readonly PlantRun[]): Uint8Array {
  let n = 0;
  for (const [, d] of runs) n += d.length;
  const out = new Uint32Array(3 + runs.length * 2 + n);
  out.set([LEVEL_PLANT_INDICES, which, runs.length]);
  let head = 3;
  let at = 3 + runs.length * 2;
  for (const [first, d] of runs) {
    out.set([first, d.length], head);
    out.set(d, at);
    head += 2;
    at += d.length;
  }
  return new Uint8Array(out.buffer);
}

export class NativePlants {
  /** The level's plants (`setLevel`), and those the viewport has been sent. */
  private want: LevelPlants | null = null;
  private sent: LevelPlants | null = null;
  /** Tree bytes sent so far; drawn once all are. */
  private written = 0;
  /** The structures' edge lines: built when first shown, sent once for the plants sent. */
  private readonly feed = new PlantEdgeFeed();
  private edgesSent: PlantEdges | null = null;
  private readonly hides = new PlantHides();
  private readonly planner = new PlantPlan();
  private readonly planes = new Float32Array(24);

  constructor(private readonly send: (bytes: MessageBytes) => void) {}

  /** A new level (after `LEVEL_NONE`, which let the old plants go): its plants go with the next frames. */
  setLevel(plants: LevelPlants | null): void {
    this.want = plants && plants.count ? plants : null;
    this.sent = null;
    this.written = 0;
    this.edgesSent = null;
    this.hides.reset();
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
      this.edgesSent = null;
      this.hides.reset();
      if (this.sent || had) this.send(plantsMessage(this.sent));
    }
    const s = this.sent;
    if (!s) return;
    if (this.written >= s.instances.byteLength) return this.hide(s);
    const n = Math.min(PLANT_UPLOAD_BYTES, s.instances.byteLength - this.written);
    const out = new Uint8Array(8 + n);
    new Uint32Array(out.buffer, 0, 2).set([LEVEL_PLANT_TREES, this.written]);
    out.set(new Uint8Array(s.instances.buffer, s.instances.byteOffset + this.written, n), 8);
    this.send(out);
    this.written += n;
  }

  /** What a replay struck of the plants sent, hidden or put back in the viewport's buffers (`plantHides.ts`). */
  private hide(p: LevelPlants): void {
    // In the order they are to be written: a part put back, then another over it hidden.
    const runs: PlantRun[][] = [[], []];
    this.hides.apply(p, this.edgesSent?.indices.length ? this.edgesSent : null, {
      tree: (i, rows) => {
        const out = new Uint8Array(8 + rows.byteLength);
        new Uint32Array(out.buffer, 0, 2).set([LEVEL_PLANT_TREES, i * PLANT_FLOATS * 4]);
        new Float32Array(out.buffer, 8).set(rows);
        this.send(out);
      },
      indices: (first, data) => void runs[0].push([first, data]),
      edges: (first, data) => void runs[1].push([first, data]),
    });
    runs.forEach((r, which) => {
      if (r.length) this.send(plantIndicesMessage(which as 0 | 1, r));
    });
  }

  /** Whether trees are still on their way (another frame is wanted). */
  get pending(): boolean {
    return !!this.sent && this.written < this.sent.instances.byteLength;
  }

  /** Whether edge lines asked for are still being built (another frame is wanted). */
  get edgesPending(): boolean {
    return this.feed.building;
  }

  /** The edge lines are shown: sent once they are built, after the plants they belong to. */
  private wantEdges(plants: LevelPlants): void {
    if (this.edgesSent) return;
    const e = this.feed.want(plants);
    if (!e) return;
    this.edgesSent = e;
    if (e.indices.length) this.send(plantEdgesMessage(e));
  }

  /**
   * The draws in view, once every tree has gone: the kinds drawn as plants with the plants switch, those drawn as
   * structures while their faces or edges are shown (the viewport draws the faces by `F_STRUCT_FACES`). The section: their own colours or the level's grey, from their texture
   * or not, the draws of plant kinds (`PlantPlan.split`, those after are structures'), the draw count, then four
   * words a draw.
   */
  write(w: PacketWriter, p: FrameParams, section: number): void {
    const level = p.level?.kind === 'model' ? p.level : null;
    const look = level?.plants;
    const plants = this.sent;
    if (!plants || !look || this.pending) return;
    const s = level?.structure;
    const want = { plants: look.show, structures: (!!s?.showFaces || !!s?.showWire) && plantStructures(plants) };
    if (s?.showWire && want.structures) this.wantEdges(plants);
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
