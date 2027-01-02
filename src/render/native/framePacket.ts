/**
 * One frame for the native viewport (Stage 5), as bytes.
 *
 * The page keeps the engine - camera, sampling plan, accumulation, exposure -
 * and the native app's renderer (`native/crates/viewport`) draws what it asks
 * for. Each frame goes over as one packet: a header, then sections, each a tag,
 * its length in words and its words. The frame's numbers are one section of
 * f32 in the order `FRAME_FIELDS` gives; the Rust side reads them by the
 * indices generated from that list (`native/crates/viewport/src/generated.rs`,
 * written by `shaderExport.test.ts`), so the two cannot drift.
 *
 * What changes seldom - the colour and curve tables, the group signs, the
 * filters, the volumes - rides along only on the frames it changed.
 */

import type { AbilityFxDraw } from '../abilityFx';
import { FX_FLOATS } from '../abilityFxShaders';
import { NO_FIGURE_CUT, NO_FOLLOW_CUT } from '../followCut';
import { NO_CUT } from '../../cut/draw';
import { SAMPLE_BLOCK, type ActiveFilter, type FrameParams, type MemberFigures, type MemberTris, type SceneStatic, type SymbolParams } from '../types';
import { INSTANCE_STRIDE, type FigureBatch } from '../../figures/instances';
import type { ViewMode } from '../../state/types';
import { PERSON_FILTER_COLUMN } from '../filterTables';
import { UNDER_COLUMN } from '../../cut/under';
import { corePairName, isPairColumn } from '../../versus/pair';
import { CURVE_LUT_SIZE } from '../../state/curve';
import { holeTexels, type HeatTileDraw } from '../heatTiles/source';
import { TILE_GRID, TILE_INST_FLOATS, tileLift } from '../webgpu/heatTilesPass';
import type { WorldHeatDraw } from '../worldHeat';
import { BARS_MAX } from '../worldBars';
import { RUN_FLOATS, colourRuns } from './keptArrays';
import type { SampleBoxes } from '../sampleBoxes';

export const PACKET_MAGIC = 0x46563348; // "H3VF"
export const PACKET_VERSION = 1;

/** Section tags. */
export const SECTION = {
  frame: 1,
  plan: 2,
  colorLut: 3,
  curveLut: 4,
  signs: 5,
  filters: 6,
  volumes: 7,
  /** The difference split's column and the value weight's (core names, '' for none). */
  values: 8,
  /**
   * The figures' instances (`FrameParams.figureBatches`), relative to `origin`: per batch its
   * mesh id (the mesh sent before by `viewport_mesh`), its count, its instances.
   */
  figures: 9,
  /** The box replay's cubes (`FrameParams.cubes`): count, then eight floats each. */
  cubes: 10,
  /**
   * The scene's own triangles and lines, seven floats a vertex (xyz, rgba), each a vertex count
   * and its floats: `sceneTris` (figures' weapons and effects, the race tab's lines), `trailVerts`,
   * `overlayVerts` (the ruler and probe, drawn without depth).
   */
  geometry: 11,
  /**
   * The far-off glyphs the CPU placed (`FrameParams.symbols`): style, mode, ticks, the 16 sides'
   * colours (64 floats), then the instance count and the instances (the atlas goes once, by
   * `viewport_glyphs`).
   */
  symbols: 12,
  /**
   * The objectives' marks and the lines over the finished picture, seven floats a vertex:
   * `topVerts` (count, floats); `topStatic` (version, count, then 1 and the floats when the
   * version is new to the viewport, else 0); the kept points (`keptArrays.ts`): 1 to forget all,
   * the sets let go (count, then two key words each), the slices on their way (count, then each
   * key lo, key hi, its total vertices, the first vertex, the vertex count, xyz a vertex);
   * `topTris` and `groundTris` (count, then 0 as before, 1 and the floats, or 2, the points' key
   * (two words), the colour runs' count and the runs: count, rgba); `objectivesUnder` (0; 1, a
   * line count, its floats; 2 the same lines; 3, the line count, the colour runs' count, the runs).
   */
  top: 13,
  /**
   * The overlays over the scene, in three parts. Zones (`objectiveZones`): 0, or 1, on the ground
   * (0/1), xray, the smallest radius in device pixels, the vertex count, the zones' state
   * (`MAX_ZONES * ZONE_STATE_FLOATS`), then 1 and the vertices when new to the viewport, else 0.
   * Spawn marks (`spawnMarks`): the count; when any, the lines (0/1), the pixel ratio, then 1 and
   * the instances when new, else 0. Volume contours (`volumeContours`, with a level): 0, or 1, the
   * volumes and outline points there are, the parts of the block they take, their colours, the inverse view.
   */
  overlays: 14,
  /**
   * The engagement ranges (`FrameParams.ranges`, `ranges/`): the shell count, where the cones
   * start, the sphere's and the cone's vertex counts; 1 and the mesh's floats (`shellMesh`) when
   * new to the viewport, else 0; the shells' uniforms (`SHELL_UNIFORM_BYTES`), the instances
   * (`SHELL_FLOATS` each); 0, or 1 and the ground's uniforms (`GROUND_UNIFORM_BYTES`); the faces
   * to take from the level this frame, each its layer and its 16 capture floats.
   */
  ranges: 15,
  /**
   * The GPU tracks' frame (`FrameParams.gpuTracks`, `nativeTracks.ts`): the store's id (sent
   * before by `viewport_tracks`), the place shader's uniform (`TRACKS_UNIFORM_BYTES`), then the
   * visibility words' count and the words when they changed (0 otherwise).
   */
  tracks: 20,
  /**
   * Heat from tiles (`FrameParams.heatTiles`, Stage 6): the pyramid's key (a string; the viewport
   * reads its tiles from the core by it), the pass's 16 numbers after the view (ground, scale,
   * kernel on, perspective, radius, least and most pixels, pixels a unit, centre, edge, falloff,
   * smooth, keep mass, neutral L, curve on, hole weight), 0 or 1 and the curve (`CURVE_LUT_SIZE`),
   * the weights' components, their key, count and floats, then the tile count and per tile its
   * level, x, y and `TILE_INST_FLOATS` floats as the WebGPU pass packs an instance (the layer 0).
   */
  heatTiles: 21,
  /**
   * A tiled terrain (`FrameParams.terrain`, `nativeTerrain.ts`): the node count, 0/1 for the
   * classes' colours, the nodes, then the placed objects' cells in view (count, ids).
   */
  terrain: 22,
  /**
   * The tactical display's screen pass (`FrameParams.post`, `post/tacticalPost.ts`): 0 when off,
   * else 1, the quality, then the shared uniform block as `packPostUniforms` packs it for the
   * render size (`POST_FLOATS`). Sent when it changes (the viewport keeps the last).
   */
  post: 23,
  /**
   * Surface or volume heat (`FrameParams.worldHeat`, render/worldHeat.ts; `writeWorldHeat`). A
   * first word of `WORLD_RELEASE` lets the grid go; else see `writeWorldHeat`.
   */
  worldHeat: 24,
  /**
   * The picture to show now (`NativeRenderer.syncDisplay`): the sequence number of the frame the
   * page's own layers are placed by in this frame. The viewport holds each drawn picture until it
   * is named here, so the page's labels and the world change on the same display refresh.
   */
  show: 25,
  /**
   * The page's in-world labels, markers and HUD marks, drawn by the viewport with the camera of
   * the picture it draws (`labels/format.ts`, `labels.rs`). The viewport keeps the last ones until
   * a packet brings new ones.
   */
  labels: 26,
  /**
   * The replay's trails kept in the viewport (`keptTrails.ts`, `trailkeep.rs`): the time, the units
   * drawn, each its person, whether it starts again, rgb, alpha and seconds, the old points to let
   * go, the new kept points and the points up to the playhead (five floats each: xyz, time, join).
   */
  trails: 27,
  /**
   * The figures as each session member watching as video sees them from its own camera
   * (`FrameParams.memberFigures`, `member_view.rs`): their builds and sizes go by that member's
   * view, not the host's. The member count, then per member its id (two words, low first), its
   * figures as `figures` writes them, its glyphs (0, or 1, style, mode, ticks, the 64 sides'
   * floats, the count and the instances) and its cubes (count, eight floats each).
   */
  memberFigures: 28,
  /**
   * Each video member's scene triangles in place of the host's (`FrameParams.memberTris`,
   * `memberEffects.ts`): the fires and hit marks built from that member's camera. The member count,
   * then per member its id (two words, low first) and one list as `geometry` writes each.
   */
  memberTris: 29,
  /**
   * The level's plants and placed models in view (`FrameParams.level.plants`, `nativePlants.ts`): 0/1 for their own
   * colours, 0/1 for their texture, the draws of kinds drawn as plants (`PlantPlan.split`; the rest are the kinds
   * drawn as structures), the draw count, then four words a draw (kind, shape, first tree, trees) as `PlantPlan`
   * lists them.
   */
  plants: 30,
  /** The people walls and floors hide (`FrameParams.people`, `peopleThrough.ts`): the count, then `PERSON_STRIDE` floats each. */
  people: 31,
  /**
   * The World map's earth (`globe/native/globePacket.ts`, `globe.rs`): the camera in double, the look, the tiles to
   * draw and the tiles let go. A packet with it shows the globe, one with a frame the level's scene again.
   */
  globe: 32,
  /**
   * The scene's triangles and lines kept in the viewport (`FrameParams.sceneStatic`): the version, the
   * two vertex counts, then 1 and both lists as `geometry` writes each when the version is new to the
   * viewport, else 0.
   */
  sceneStatic: 33,
  /**
   * The raw samples' boxes (`render/sampleBoxes.ts`, `samples.rs`): how many blocks go, come and are drawn; the ids
   * that go; per one that comes its id, its boxes and `BOX_WORDS` words each; per one drawn its id, first box, boxes.
   */
  samples: 34,
  /**
   * The heroes' abilities (`FrameParams.abilityFx`, `abilityFx.ts`): the instances on the ground, the instances over
   * the units, then `FX_FLOATS` numbers each, the ground's first. With every frame that has any.
   */
  abilityFx: 35,
} as const;

/** The frame's numbers, in packet order, with how many floats each takes. */
export const FRAME_FIELDS: ReadonlyArray<readonly [string, number]> = [
  ['viewProj', 16],
  ['cameraPos', 3],
  ['cameraForward', 3],
  ['proj5', 1],
  ['near', 1],
  ['far', 1],
  ['perspective', 1],
  ['width', 1],
  ['height', 1],
  ['heatScale', 1],
  ['mode', 1],
  ['accum', 1],
  ['blendAlpha', 1],
  ['heatGain', 1],
  ['sampleWeight', 1],
  ['spriteTexels', 1],
  ['compositeOnly', 1],
  ['radius', 1],
  ['centre', 1],
  ['edge', 1],
  ['falloff', 1],
  ['saturation', 1],
  ['floor', 1],
  ['minPx', 1],
  ['maxPx', 1],
  ['zoomInvariant', 1],
  ['groundProjected', 1],
  ['groundY', 1],
  ['signed', 1],
  ['teamColors', 1],
  ['teamCount', 1],
  ['teamNeutral', 1],
  ['teamSlices', 1],
  ['teamBoost', 1],
  ['smoothRamp', 1],
  ['useCurve', 1],
  ['response', 1],
  ['cullNear', 1],
  ['cullFar', 1],
  ['cullPlanar', 1],
  ['cullGeometry', 1],
  ['occlusion', 1],
  ['occlusionFloor', 1],
  ['occludedExtra', 1],
  ['hideBehindGround', 1],
  ['lifeOn', 1],
  ['lifeNow', 1],
  ['lifeDefault', 1],
  ['lifeFade', 1],
  ['useTeamSign', 1],
  ['splitMode', 1],
  ['splitPositive', 2],
  ['splitNegative', 2],
  ['splitScale', 2],
  ['weightScale', 1],
  // The cut (cut/draw.ts `CUT_LANES`): whether the level is cut and its lanes, the same for the data.
  ['cutLevelOn', 1],
  ['cutLevel', 12],
  ['cutDataOn', 1],
  ['cutData', 12],
  ['palette', 1],
  ['levelOn', 1],
  ['levelOpacity', 1],
  ['levelBrightness', 1],
  ['levelWireframe', 1],
  ['levelColours', 1],
  ['reliefSlope', 1],
  ['reliefSpacing', 1],
  ['reliefStrength', 1],
  ['reliefIndexEvery', 1],
  ['reliefElevRange', 1],
  ['reliefLowY', 1],
  ['reliefHighY', 1],
  /** The model level's structures and water (`LevelDraw.structure`, `.water`). */
  ['structFaceOpacity', 1],
  ['structWireOpacity', 1],
  ['structTint', 3],
  ['structFaces', 1],
  ['structWire', 1],
  ['structFlat', 1],
  ['waterOpacity', 1],
  ['waterTint', 3],
  ['waterShow', 1],
  /** The level's atlas (`LevelDraw.texture`, `.structure.textured`) and the ground's own edges. */
  ['levelTexture', 1],
  ['structTextured', 1],
  ['groundWireOpacity', 1],
  ['groundWireFade', 2],
  /** The user's switches as they apply to the world tiles (`LevelDraw.tiles`). */
  ['tilesColours', 1],
  ['tilesTexture', 1],
  ['tilesWater', 1],
  ['tilesFaces', 1],
  ['tilesWire', 1],
  /** An image level (`LevelDraw` of kind image): the map quad, its picture sent by `viewport_level`. */
  ['mapOn', 1],
  ['mapRect', 4],
  ['mapY', 1],
  ['mapFlipV', 1],
  ['mapOpacity', 1],
  ['mapDesaturate', 1],
  ['mapBrightness', 1],
  ['rateOn', 1],
  ['directionOn', 1],
  ['lineHeat', 1],
  /** The rate map's composite settings (`HeatParams.rate`, render/rateMap.ts). */
  ['rateOverall', 1],
  ['ratePrior', 1],
  ['rateMin', 1],
  ['rateSpan', 1],
  /** Directional heat (`FrameParams.direction`): the wedge, and the field over the heat. */
  ['dirHalf', 1],
  ['dirSoft', 1],
  ['dirNorm', 1],
  ['dirCentroid', 1],
  ['dirField', 1],
  ['dirCell', 1],
  ['dirTime', 1],
  /** Line heat's playback (`FrameParams.lineTrail`): the playhead and the tail, 0 off. */
  ['lineTrailNow', 1],
  ['lineTrailTail', 1],
  ['timeLo', 1],
  ['timeHi', 1],
  /** Depth of field (`FrameParams.dof`): the largest blur in pixels (0 off), the focal distance, the sharp range. */
  ['dofBlur', 1],
  ['dofFocus', 1],
  ['dofAperture', 1],
  /** Where the canvas sits in the window, device pixels: the viewport draws there. */
  ['viewX', 1],
  ['viewY', 1],
  ['showGrid', 1],
  ['showAxes', 1],
  ['gridSpacing', 1],
  ['gridExtent', 1],
  /** The figures' view: relative to `origin` (`FrameParams.viewProjRel`). */
  ['viewProjRel', 16],
  ['origin', 3],
  /** The spinning parts' clock, seconds (the page's, so both draw the same turn). */
  ['spinTime', 1],
  ['cubeSize', 1],
  ['showLook', 1],
  ['lookLength', 1],
  /**
   * The camera's projection (`FrameParams.clockProj`) and the page's clock for this frame's camera, ms
   * wrapped at `FRAME_TIME_WRAP`: the viewport carries the camera on between the page's frames
   * (`native/crates/viewport/src/clock.rs`) when one is late.
   */
  ['clockProj', 16],
  ['frameTime', 1],
  /** The follow cut (`FrameParams.followCut`, followCut.ts): its far end x, y, z and its radius there, 0: none; the ground that stays. */
  ['followCut', 8],
  /** The figures' side of it (`FrameParams.figureCut`, followCut.ts figureCutFor): absolute, like the level's. */
  ['figureCut', 4],
];

/** Where the frame's clock wraps (ms): float32 keeps 1/16 ms below it. */
export const FRAME_TIME_WRAP = 1 << 20;

/** Each field's first float. */
export const FRAME_AT: Readonly<Record<string, number>> = (() => {
  const at: Record<string, number> = {};
  let i = 0;
  for (const [name, n] of FRAME_FIELDS) {
    at[name] = i;
    i += n;
  }
  return at;
})();

export const FRAME_WORDS = FRAME_FIELDS.reduce((a, [, n]) => a + n, 0);

const MODES: Record<ViewMode, number> = { 'heat-simple': 0, 'heat-difference': 1, 'heat-teams': 2, 'heat-lines': 3, team: 4 };
const ACCUM: Record<FrameParams['accumMode'], number> = { reset: 0, mean: 1, ema: 2, extend: 3 };

/** The core's name for a filter's column. */
export function coreColumnName(column: string): string {
  return column === PERSON_FILTER_COLUMN ? '@person' : column === UNDER_COLUMN ? '@under' : isPairColumn(column) ? corePairName(column) : column;
}

/** Growable word buffer: one packet a frame, no allocation once it has grown. */
/** `SECTION.samples`: `gone` are the blocks to let go. Nothing when there is nothing to tell. */
export function writeSampleBoxes(w: PacketWriter, s: SampleBoxes, gone: readonly number[]): void {
  if (!s.draws.length && !gone.length) return;
  const fresh = s.draws.filter((d) => d.block.data);
  w.open(SECTION.samples);
  w.words([gone.length, fresh.length, s.draws.length]);
  w.words(gone);
  for (const { block } of fresh) {
    w.words([block.id, block.count]);
    w.reserveWords(block.data!.length).set(block.data!);
  }
  for (const d of s.draws) w.words([d.block.id, d.first, d.count]);
  w.close();
}

/** `SECTION.abilityFx`; nothing where no ability is on show. */
export function writeAbilityFx(w: PacketWriter, fx: AbilityFxDraw | null | undefined): void {
  if (!fx || !(fx.groundCount || fx.airCount)) return;
  w.open(SECTION.abilityFx);
  w.words([fx.groundCount, fx.airCount]);
  for (const [data, n] of [[fx.ground, fx.groundCount], [fx.air, fx.airCount]] as const) if (n) w.reserveFloats(n * FX_FLOATS).set(data.subarray(0, n * FX_FLOATS));
  w.close();
}

/** Words before a packet's first section: magic, version, number, how many sections. */
export const PACKET_HEAD_WORDS = 4;

export class PacketWriter {
  private buf = new ArrayBuffer(1 << 16);
  private u32 = new Uint32Array(this.buf);
  private f32 = new Float32Array(this.buf);
  private at = 0;
  private sections = 0;
  private sectionAt = -1;
  /**
   * Bytes written per section tag since the writer was made, and the packets begun (probes: what a frame
   * costs the channel, by part; `NativeRenderer.packetStats`). Counted on `close`, no allocation.
   */
  readonly sectionBytes = new Float64Array(64);
  packets = 0;

  begin(seq: number): void {
    this.packets++;
    this.at = 0;
    this.sections = 0;
    this.ensure(PACKET_HEAD_WORDS);
    this.u32[0] = PACKET_MAGIC;
    this.u32[1] = PACKET_VERSION;
    this.u32[2] = seq >>> 0;
    this.u32[3] = 0;
    this.at = PACKET_HEAD_WORDS;
  }

  private ensure(words: number): void {
    if ((this.at + words) * 4 <= this.buf.byteLength) return;
    let size = this.buf.byteLength;
    while ((this.at + words) * 4 > size) size *= 2;
    const next = new ArrayBuffer(size);
    new Uint32Array(next).set(this.u32.subarray(0, this.at));
    this.buf = next;
    this.u32 = new Uint32Array(next);
    this.f32 = new Float32Array(next);
  }

  open(tag: number): void {
    this.ensure(2);
    this.u32[this.at] = tag;
    this.sectionAt = this.at;
    this.at += 2;
  }

  close(): void {
    this.u32[this.sectionAt + 1] = this.at - this.sectionAt - 2;
    this.sectionBytes[this.u32[this.sectionAt] & 63] += (this.at - this.sectionAt) * 4;
    this.sections++;
    this.u32[3] = this.sections;
  }

  word(v: number): void {
    this.ensure(1);
    this.u32[this.at++] = v >>> 0;
  }

  float(v: number): void {
    this.ensure(1);
    this.f32[this.at++] = v;
  }

  words(a: ArrayLike<number>, n = a.length): void {
    this.ensure(n);
    for (let i = 0; i < n; i++) this.u32[this.at + i] = a[i] >>> 0;
    this.at += n;
  }

  floats(a: ArrayLike<number>, n = a.length): void {
    this.ensure(n);
    for (let i = 0; i < n; i++) this.f32[this.at + i] = a[i];
    this.at += n;
  }

  /** Room for `n` floats, written by the caller through the returned view (valid until the next write). */
  reserveFloats(n: number): Float32Array {
    this.ensure(n);
    const at = this.at;
    this.at += n;
    return this.f32.subarray(at, at + n);
  }

  /** `n` words to fill in place. */
  reserveWords(n: number): Uint32Array {
    this.ensure(n);
    const at = this.at;
    this.at += n;
    return this.u32.subarray(at, at + n);
  }

  /** Bytes, padded to whole words. */
  bytes(b: Uint8Array): void {
    const n = Math.ceil(b.length / 4);
    this.ensure(n);
    new Uint8Array(this.buf, this.at * 4, n * 4).fill(0).set(b);
    this.at += n;
  }

  /** A UTF-8 string: its byte length, then its bytes. */
  string(s: string): void {
    const b = new TextEncoder().encode(s);
    this.word(b.length);
    this.bytes(b);
  }

  /** The packet so far, as a view of the writer's buffer (valid until the next `begin`). */
  view(): Uint8Array {
    return new Uint8Array(this.buf, 0, this.at * 4);
  }

  /** The same as words; valid until the next write. */
  written(): Uint32Array {
    return this.u32.subarray(0, this.at);
  }
}

/** A string's 32-bit FNV-1a: a short key for the weights, sent instead of their text. */
function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** `SECTION.heatTiles` for the native viewport (see there), the section opened and closed here. */
export function writeHeatTiles(w: PacketWriter, d: HeatTileDraw, neutralL: number, cut: Float32Array | null = null): void {
  const k = d.kernel;
  w.open(SECTION.heatTiles);
  w.string(d.pyramid);
  const curve = !!k?.curve && k.curve.length === CURVE_LUT_SIZE;
  w.floats([
    d.ground,
    d.scale,
    k ? 1 : 0,
    k?.perspective ? 1 : 0,
    k?.radius ?? 0,
    k?.minPx ?? 0,
    k?.maxPx ?? 0,
    k?.pxPerUnit ?? 0,
    k?.centre ?? 0,
    k?.edge ?? 0,
    Math.max(0.01, k?.falloff ?? 1),
    k?.smoothRamp ? 1 : 0,
    k?.keepMass ? 1 : 0,
    neutralL,
    curve ? 1 : 0,
    d.hole ? d.holeWeight : 1,
  ]);
  w.floats(cut ?? NO_CUT);
  w.word(curve ? 1 : 0);
  if (curve) w.floats(k!.curve!);
  const wt = d.weights;
  w.word(wt ? wt.components : 1);
  w.word(wt ? fnv(wt.key) : 0);
  w.word(wt ? wt.w.length : 0);
  if (wt) w.floats(wt.w);
  w.word(d.tiles.length);
  // Lifted to the cells' heights: a grid of quads per tile when any drawn has them (as the WebGPU pass).
  const grid = d.sv !== 0 && d.tiles.some((t) => t.height) ? TILE_GRID : 1;
  for (const t of d.tiles) {
    const [l, x, y] = t.key.split('/').map(Number);
    w.word(l);
    w.word(x);
    w.word(y);
    const f = w.reserveFloats(TILE_INST_FLOATS);
    f.set(t.rect, 0);
    f.set(t.uv, 4);
    // With the kernel a cell's count is its rows' heat; without, density (the viewport adds the team colours' scale).
    f[8] = k ? 1 : t.perCount;
    f[9] = 0;
    f[10] = t.cell;
    f[11] = k ? t.reach : 0;
    f.set(holeTexels(t, d.hole), 12);
    f.set(tileLift(t, d.sv, grid), 16);
  }
  w.close();
}

/** The frame's numbers (`FRAME_FIELDS`), into an open section. */
export function writeFrame(w: PacketWriter, p: FrameParams, palette: number, viewX = 0, viewY = 0, spinTime = 0, frameTime = 0): void {
  const f = new Float32Array(FRAME_WORDS);
  const set = (name: string, v: number | boolean) => {
    f[FRAME_AT[name]] = typeof v === 'boolean' ? (v ? 1 : 0) : v;
  };
  f.set(p.viewProj, FRAME_AT.viewProj);
  f.set(p.cameraPos.subarray(0, 3), FRAME_AT.cameraPos);
  f.set(p.cameraForward.subarray(0, 3), FRAME_AT.cameraForward);
  set('proj5', p.proj[5]);
  set('near', p.near);
  set('far', p.far);
  set('perspective', p.perspective);
  set('width', p.width);
  set('height', p.height);
  set('heatScale', p.heatScale);
  set('mode', MODES[p.mode] ?? 0);
  set('accum', ACCUM[p.accumMode] ?? 0);
  set('blendAlpha', p.blendAlpha);
  set('heatGain', p.heatGain);
  set('sampleWeight', p.sampleWeight);
  set('spriteTexels', p.spriteTexels ?? 0);
  set('compositeOnly', p.compositeOnly);
  const h = p.heat;
  set('radius', h.radius);
  set('centre', h.centerIntensity);
  set('edge', h.edgeIntensity);
  set('falloff', h.falloff);
  set('saturation', h.saturation);
  set('floor', h.floor);
  set('minPx', h.minPixelRadius);
  set('maxPx', h.maxPixelRadius);
  set('zoomInvariant', h.zoomInvariant);
  set('groundProjected', h.groundProjected);
  set('groundY', h.groundY);
  set('signed', h.signed);
  set('teamColors', h.teamColors);
  set('teamCount', h.teamCount);
  set('teamNeutral', h.teamNeutral);
  set('teamSlices', h.teamSlices);
  set('teamBoost', h.teamBoost);
  set('smoothRamp', h.smoothRamp);
  set('useCurve', h.useCurve);
  set('response', h.response);
  set('cullNear', h.cullNear);
  set('cullFar', h.cullFar);
  set('cullPlanar', h.cullPlanar);
  set('cullGeometry', h.cullGeometry);
  set('occlusion', h.occlusion);
  set('occlusionFloor', h.occlusionFloor);
  set('occludedExtra', h.occludedExtra);
  set('hideBehindGround', h.hideBehindGround);
  set('lifeOn', p.lifetime !== null);
  set('lifeNow', p.lifetime?.now ?? 0);
  set('lifeDefault', p.lifetime?.defaultLifetime ?? 0);
  set('lifeFade', p.lifetime?.fadeOut ?? 0);
  set('useTeamSign', p.useTeamSign);
  set('splitMode', p.splitMode);
  f[FRAME_AT.splitPositive] = p.splitPositive[0];
  f[FRAME_AT.splitPositive + 1] = p.splitPositive[1];
  f[FRAME_AT.splitNegative] = p.splitNegative[0];
  f[FRAME_AT.splitNegative + 1] = p.splitNegative[1];
  f[FRAME_AT.splitScale] = p.splitScale[0];
  f[FRAME_AT.splitScale + 1] = p.splitScale[1];
  set('weightScale', p.weightScale);
  set('cutLevelOn', !!p.cut?.level);
  f.set(p.cut?.level ?? NO_CUT, FRAME_AT.cutLevel);
  set('cutDataOn', !!p.cut?.data);
  f.set(p.cut?.data ?? NO_CUT, FRAME_AT.cutData);
  set('palette', palette);
  const lv = p.level?.kind === 'model' ? p.level : null;
  set('levelOn', lv !== null);
  if (lv) {
    set('levelOpacity', lv.opacity);
    set('levelBrightness', lv.brightness);
    set('levelWireframe', lv.wireframe);
    set('levelColours', lv.vertexColours);
    set('reliefSlope', lv.relief.slope);
    set('reliefSpacing', lv.relief.contourSpacing);
    set('reliefStrength', lv.relief.contourStrength);
    set('reliefIndexEvery', lv.relief.contourIndexEvery);
    set('reliefElevRange', lv.relief.elevationRange);
    set('reliefLowY', lv.relief.lowY);
    set('reliefHighY', lv.relief.highY);
    set('structFaceOpacity', lv.structure.faceOpacity);
    set('structWireOpacity', lv.structure.wireOpacity);
    f.set(lv.structure.tint, FRAME_AT.structTint);
    set('structFaces', lv.structure.showFaces);
    set('structWire', lv.structure.showWire);
    set('structFlat', lv.structure.flat);
    set('waterOpacity', lv.water.opacity);
    f.set(lv.water.tint, FRAME_AT.waterTint);
    set('waterShow', lv.water.show);
    set('levelTexture', lv.texture);
    set('structTextured', lv.structure.textured);
    set('groundWireOpacity', lv.groundWireOpacity);
    f[FRAME_AT.groundWireFade] = lv.groundWireFade[0];
    f[FRAME_AT.groundWireFade + 1] = lv.groundWireFade[1];
    set('tilesColours', lv.tiles.colours);
    set('tilesTexture', lv.tiles.texture);
    set('tilesWater', lv.tiles.water);
    set('tilesFaces', lv.tiles.faces);
    set('tilesWire', lv.tiles.wire);
  }
  const map = p.level?.kind === 'image' ? p.level : null;
  set('mapOn', map !== null);
  if (map) {
    f.set(map.rect, FRAME_AT.mapRect);
    set('mapY', map.y);
    set('mapFlipV', map.flipV);
    set('mapOpacity', map.opacity);
    set('mapDesaturate', map.desaturate);
    set('mapBrightness', map.brightness);
  }
  set('rateOn', h.rate !== null);
  set('directionOn', !!p.direction && p.direction.half < Math.PI);
  set('lineHeat', p.lineHeat);
  set('rateOverall', h.rate?.overall ?? 0.5);
  set('ratePrior', h.rate?.prior ?? 0);
  set('rateMin', h.rate?.minSamples ?? 0);
  set('rateSpan', h.rate?.span ?? 1);
  const dir = p.direction ?? null;
  set('dirHalf', dir ? dir.half : Math.PI);
  set('dirSoft', dir?.soft ?? 0);
  set('dirNorm', dir?.norm ?? 1);
  set('dirCentroid', dir?.centroid ?? 0);
  set('dirField', dir?.field ?? 0);
  set('dirCell', dir?.cell ?? 0);
  set('dirTime', dir?.time ?? -1);
  set('lineTrailNow', p.lineTrail?.now ?? 0);
  set('lineTrailTail', p.lineTrail?.tail ?? 0);
  set('timeLo', p.timeLo);
  set('timeHi', p.timeHi);
  set('dofBlur', p.dof ? p.dof.maxBlur : 0);
  set('dofFocus', p.dof?.focus ?? 1);
  set('dofAperture', p.dof?.aperture ?? 1);
  set('viewX', viewX);
  set('viewY', viewY);
  set('showGrid', p.showGrid);
  set('showAxes', p.showAxes);
  set('gridSpacing', p.gridSpacing);
  set('gridExtent', p.gridExtent);
  f.set(p.viewProjRel, FRAME_AT.viewProjRel);
  f.set(p.origin.slice(0, 3), FRAME_AT.origin);
  set('spinTime', spinTime);
  set('cubeSize', p.cubeSize);
  set('showLook', p.showLookDirection);
  set('lookLength', p.lookLength);
  if (p.clockProj) f.set(p.clockProj.subarray(0, 16), FRAME_AT.clockProj);
  set('frameTime', frameTime % FRAME_TIME_WRAP);
  f.set(p.followCut ?? NO_FOLLOW_CUT, FRAME_AT.followCut);
  f.set(p.figureCut ?? NO_FIGURE_CUT, FRAME_AT.figureCut);
  w.floats(f);
}

/**
 * The figures' instances into an open section, as they are: the figure replay writes them
 * relative to the frame's origin already (`FrameParams.viewProjRel`). `sent` says which
 * meshes the viewport has whole; the others are left out this frame, as the web leaves out a
 * mesh still on its way. A batch drawn with one of its model's looks (`FigureBatch.skin`) has
 * the top bit of its mesh id set and the look's atlas id after it (`lookSkin` gives it: the
 * viewport's id, or `NO_SKIN` while the atlas is on its way: drawn in its colours till then, as
 * the web draws it).
 */
export const LOOK_SKIN = 0x8000_0000;
export const NO_SKIN = 0xffff_ffff;
/**
 * A batch of one part of its mesh (`FigureBatch.first` / `verts`: one turret of a ship) has this bit of its mesh id
 * set, and the part's first vertex and vertex count after the id (and after the look's atlas id, where it has one).
 */
export const MESH_PART = 0x4000_0000;

/** Where the darts' meshes (ids below 0, `symbols/darts.ts`) are in the viewport's ids: this plus the dart's number. */
export const DART_IDS = 0x2000_0000;

/**
 * A mesh's id as the viewport knows it (`viewport_mesh`, the frame's figures, the tracks' meshes): the page's own, a
 * dart's moved to `DART_IDS` and up. As a word a dart's id ran into the headers that are no mesh (`0xffffffff` every
 * mesh let go, `SKIN_SLICE`, `MESH_SKIN`, `POSE_SLICE` in `figures.rs`) and into the flag bits beside the ids
 * (2026-12-22: dart -4 was read as rows of poses; a dart let go would have let every mesh go).
 */
export function nativeMeshId(id: number): number {
  return id < 0 ? DART_IDS + Math.min(-id, DART_IDS - 1) : id >>> 0;
}

export function writeFigures(w: PacketWriter, batches: readonly FigureBatch[], sent: (id: number) => boolean, lookSkin?: (b: FigureBatch) => number): void {
  let n = 0;
  for (const b of batches) if (b.count > 0 && sent(b.mesh.id)) n++;
  w.word(n);
  for (const b of batches) {
    if (!(b.count > 0) || !sent(b.mesh.id)) continue;
    const look = b.skin && lookSkin ? lookSkin(b) : 0;
    const part = b.verts !== undefined ? MESH_PART : 0;
    const id = nativeMeshId(b.mesh.id);
    if (look) {
      w.word((LOOK_SKIN | part | id) >>> 0);
      w.word(look);
    } else w.word((part | id) >>> 0);
    if (part) {
      w.word(b.first ?? 0);
      w.word(b.verts!);
    }
    w.word(b.count);
    w.reserveFloats(b.count * INSTANCE_STRIDE).set(b.data.subarray(0, b.count * INSTANCE_STRIDE));
  }
}

/**
 * `SECTION.memberFigures`, the section opened and closed here (see there): each video member's
 * figures, glyphs (with `symbols`' style, mode, ticks and sides) and cubes. Nothing without members.
 */
export function writeMemberFigures(
  w: PacketWriter,
  members: readonly MemberFigures[],
  symbols: SymbolParams | null | undefined,
  sent: (id: number) => boolean,
  lookSkin?: (b: FigureBatch) => number,
): void {
  if (!members.length) return;
  w.open(SECTION.memberFigures);
  w.word(members.length);
  for (const m of members) {
    const id = BigInt.asUintN(64, BigInt(/^\d+$/.test(m.id) ? m.id : '0'));
    w.word(Number(id & 0xffff_ffffn));
    w.word(Number(id >> 32n));
    writeFigures(w, m.batches, sent, lookSkin);
    const g = m.glyphs && m.glyphs.count > 0 && symbols ? m.glyphs : null;
    w.word(g ? 1 : 0);
    if (g && symbols) {
      w.float(symbols.style);
      w.float(symbols.mode);
      w.float(symbols.ticks ? 1 : 0);
      w.reserveFloats(64).set(symbols.sides.subarray(0, 64));
      w.word(g.count);
      w.reserveFloats(g.count * INSTANCE_STRIDE).set(g.data.subarray(0, g.count * INSTANCE_STRIDE));
    }
    const n = m.cubes ? m.cubeCount : 0;
    w.word(n);
    if (n > 0) w.reserveFloats(n * 8).set(m.cubes!.subarray(0, n * 8));
  }
  w.close();
}

/** `SECTION.memberTris`, the section opened and closed here (see there). */
export function writeMemberTris(w: PacketWriter, members: readonly MemberTris[]): void {
  if (!members.length) return;
  w.open(SECTION.memberTris);
  w.word(members.length);
  for (const m of members) {
    const id = BigInt.asUintN(64, BigInt(/^\d+$/.test(m.id) ? m.id : '0'));
    w.word(Number(id & 0xffff_ffffn));
    w.word(Number(id >> 32n));
    const n = Math.max(0, m.count);
    w.word(n);
    if (n > 0) writeGeometry(w, m.data, n);
  }
  w.close();
}

/**
 * The sampling plan: per entry its chunk, row bounds and block starts. Starts
 * a block apart are sent as runs (first, count), which is every plan that
 * draws all rows, else one by one, whichever is shorter.
 */
export function writePlan(w: PacketWriter, plan: FrameParams['plan'], maxBlocks: number): void {
  w.word(plan.length);
  let budget = maxBlocks;
  for (const e of plan) {
    const n = Math.max(0, Math.min(e.blockCount, budget));
    budget -= n;
    w.word(e.chunk);
    w.word(e.minRow);
    w.word(e.maxRow);
    w.word(n);
    let runs = 0;
    for (let b = 0; b < n; b++) if (b === 0 || e.blockStarts[b] !== e.blockStarts[b - 1] + SAMPLE_BLOCK) runs++;
    if (runs * 2 < n) {
      w.word(1);
      w.word(runs);
      let b = 0;
      while (b < n) {
        let k = 1;
        while (b + k < n && e.blockStarts[b + k] === e.blockStarts[b + k - 1] + SAMPLE_BLOCK) k++;
        w.word(e.blockStarts[b]);
        w.word(k);
        b += k;
      }
    } else {
      w.word(0);
      w.word(n);
      w.words(e.blockStarts, n);
    }
  }
}

/** `SECTION.worldHeat`'s first word when the grid is let go (`releaseWorldHeat`). */
export const WORLD_RELEASE = 0xffffffff;
/** Bits of the section's flags word. */
export const WORLD_RESET = 1;
export const WORLD_STAMP = 2;
export const WORLD_PUBLISH = 4;
export const WORLD_UNIFORM_Y = 8;
export const WORLD_PROJECT_DOWN = 16;
export const WORLD_NO_LEVEL = 32;
export const WORLD_SPRITES = 64;
export const WORLD_RATE = 128;

/**
 * `SECTION.worldHeat`, the section opened and closed here: the kind (0 surface, 1 volume), the
 * channels, the flags (`WORLD_*`), the grid's id (new when its size does: the viewport makes its
 * buffers again), its corner x and z, cell, nx, ny, nz; the radius, the row weight, the kernel's
 * centre, edge and falloff, how far the field has faded in over the sprites; the layers' edges (count, floats; 0 when the viewport has this grid's),
 * the fold's weights (0, or 1, T, TY, the across and the up weights each a count and floats); the
 * cloud's opacity, altitude band (on, low, high) and the cut its rows are taken by (12 lanes); then the rows to
 * add this frame as `writePlan` writes a plan.
 */
export function writeWorldHeat(w: PacketWriter, d: WorldHeatDraw, o: { gridId: number; edges: boolean; fold: boolean; noLevel: boolean; plan: WorldHeatDraw['plan']; reset: boolean; publish: boolean }, maxBlocks: number): void {
  // The cloud from heat bricks (`WorldHeatDraw.bricks`), after the plan: the viewport lays the sums itself from the
  // core's octree. 0 when there are none.
  const g = d.grid;
  w.open(SECTION.worldHeat);
  w.word(d.kind === 'volume' ? 1 : d.kind === 'bars' ? 2 : 0);
  w.word(d.channels);
  w.word(
    (o.reset ? WORLD_RESET : 0) |
      (d.stamp ? WORLD_STAMP : 0) |
      (o.publish ? WORLD_PUBLISH : 0) |
      (g.uniformY ? WORLD_UNIFORM_Y : 0) |
      (g.projectDown ? WORLD_PROJECT_DOWN : 0) |
      (o.noLevel ? WORLD_NO_LEVEL : 0) |
      (d.sprites ? WORLD_SPRITES : 0) |
      (d.rate ? WORLD_RATE : 0),
  );
  w.word(o.gridId);
  w.floats([g.minX, g.minZ, g.cell]);
  w.words([g.nx, g.ny, g.nz]);
  w.floats([d.radius, d.weight, d.kernel.centre, d.kernel.edge, Math.max(0.01, d.kernel.falloff), d.fade ?? 1]);
  w.word(o.edges ? g.ny + 1 : 0);
  if (o.edges) w.floats(g.yEdges, g.ny + 1);
  w.word(o.fold ? 1 : 0);
  if (o.fold) {
    w.word(d.fold.T);
    w.word(d.fold.TY);
    w.word(d.fold.xz.length);
    w.floats(d.fold.xz);
    w.word(d.fold.y.length);
    w.floats(d.fold.y);
  }
  const v = d.volume;
  w.floats([v.opacity, v.band ? 1 : 0, v.band ? v.band[0] : 0, v.band ? v.band[1] : 0]);
  w.floats(d.cut ?? NO_CUT);
  writePlan(w, o.plan, maxBlocks);
  const b = d.bricks;
  w.word(b ? 1 : 0);
  if (b) {
    w.string(b.key);
    w.word(b.version);
    w.floats([b.scale, b.place.sx, b.place.sz, b.place.sv]);
    w.word(b.ids.length);
    for (const id of b.ids) w.words([Number(id & 0xffffffffn), Number(id >> 32n)]);
  }
  // The bars' look (render/worldBars.ts), after the bricks: shape (1 hexagons), height, sharpness, 1 to stand on the
  // ground and its height, 1 for a log height, where the glow starts and its strength, the heat of a bar of one row, what the tallest is measured against,
  // and the bars the grid may have (`barsMaxFor`, a power of two: exact as a float).
  if (d.kind === 'bars') {
    const l = d.bars;
    w.floats([l?.style === 'columns' ? 0 : 1, l?.height ?? 1, l?.sharpness ?? 2.5, l && l.ground !== null ? 1 : 0, l?.ground ?? 0, l?.log ? 1 : 0, l?.glowFrom ?? 0.9, l?.glow ?? 1, l?.oneRow ?? 0, l?.span ?? 0, l?.max ?? BARS_MAX]);
  }
  w.close();
}

/** The filters: each one's column (the core's name) and key, then the packed table. */
export function writeFilters(w: PacketWriter, filters: readonly ActiveFilter[], table: Uint32Array, generation: number): void {
  w.word(generation);
  w.word(filters.length);
  for (const f of filters) {
    w.string(coreColumnName(f.column));
    w.string(f.key);
  }
  w.word(table.length);
  w.words(table);
}

/**
 * One of the frame's geometry lists (`SECTION.geometry`), seven floats a vertex: as they are (0), or
 * where its colours come in long runs - the figures' marks and fires, a colour a triangle and more -
 * as its points and the runs (1): about half the bytes. A replay's figures carry 30-60 thousand
 * vertices a frame (1-1.6 MB as they are), which took the channel 8-15 ms a frame. Where the colours
 * change from vertex to vertex (the weapons' shell bursts and smoke, lit and fading: up to 100 thousand
 * vertices a frame while scrubbing), as the points, the colours' top value and a colour of four bytes a vertex
 * (2), a byte per channel as the screen keeps them (in steps of the top value over 255 where a glow goes past
 * 1): 16 bytes a vertex instead of 28.
 */
export function writeGeometry(w: PacketWriter, data: Float32Array, n: number): void {
  if (geometryRunsPay(data, n)) {
    const runs = colourRuns(data, n);
    w.word(1);
    const xyz = w.reserveFloats(n * 3);
    for (let v = 0, i = 0; v < n; v++, i += 3) {
      const at = v * 7;
      xyz[i] = data[at];
      xyz[i + 1] = data[at + 1];
      xyz[i + 2] = data[at + 2];
    }
    w.word(runs.length / RUN_FLOATS);
    w.floats(runs);
    return;
  }
  const top = n >= 64 ? colourTop(data, n) : 0;
  if (top > 0) {
    w.word(2);
    w.floats([top]);
    const k = 255 / top;
    // Both at once: room made for the colours after the points were asked for moved the packet, and the points were lost.
    const rgba = w.reserveWords(n * 4).subarray(n * 3);
    const xyz = new Float32Array(rgba.buffer, rgba.byteOffset - n * 12, n * 3);
    for (let v = 0, i = 0; v < n; v++, i += 3) {
      const at = v * 7;
      xyz[i] = data[at];
      xyz[i + 1] = data[at + 1];
      xyz[i + 2] = data[at + 2];
      rgba[v] = (Math.round(data[at + 3] * k) | (Math.round(data[at + 4] * k) << 8) | (Math.round(data[at + 5] * k) << 16) | (Math.round(data[at + 6] * k) << 24)) >>> 0;
    }
    return;
  }
  w.word(0);
  w.reserveFloats(n * 7).set(data.subarray(0, n * 7));
}

/** The top of `data`'s colour values, at least 1: what a byte a channel spans; 0 where one is below 0, past 16 or not a number. */
function colourTop(data: Float32Array, n: number): number {
  let top = 1;
  for (let v = 0; v < n; v++) {
    for (let a = v * 7 + 3, e = a + 4; a < e; a++) {
      const c = data[a];
      if (!(c >= 0 && c <= 16)) return 0;
      if (c > top) top = c;
    }
  }
  return top;
}

/** Whether `data`'s colours come in runs long enough to send it as points and runs (one run in four vertices at most). */
function geometryRunsPay(data: Float32Array, n: number): boolean {
  if (n < 64) return false;
  const most = n >> 2;
  let runs = 1;
  for (let v = 1; v < n; v++) {
    const a = v * 7 + 3;
    if (data[a] !== data[a - 7] || data[a + 1] !== data[a - 6] || data[a + 2] !== data[a - 5] || data[a + 3] !== data[a - 4]) {
      if (++runs > most) return false;
    }
  }
  return true;
}

/**
 * `SECTION.sceneStatic`, the section opened and closed here (see there). `sent` is the version the
 * viewport holds; returns the one it holds once this packet is taken.
 */
export function writeSceneStatic(w: PacketWriter, k: SceneStatic, sent: number): number {
  w.open(SECTION.sceneStatic);
  w.word(k.version >>> 0);
  w.word(k.triCount);
  w.word(k.lineCount);
  w.word(k.version !== sent ? 1 : 0);
  if (k.version !== sent) {
    for (const [data, n] of [[k.tris, k.triCount], [k.lines, k.lineCount]] as const) {
      w.word(n);
      if (n > 0) writeGeometry(w, data, n);
    }
  }
  w.close();
  return k.version;
}
