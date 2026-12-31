import { NO_FOLLOW_CUT, relativeCut } from '../followCut';
import { spinSeconds } from '../spinClock';
import { CUT_LANES, NO_CUT, solidCut } from '../../cut/draw';
import { CaptureTarget } from './captureTarget';
import { GpuZones } from './zones';
import { GpuSpawnMarks } from './spawnMarks';
import { GpuAbilityFx } from './abilityFx';
import { GpuVolumeContours } from './volumeContours';
import { GPU_DEPTH_CLEAR, GPU_DEPTH_FORMAT, GPU_DEPTH_TEST, PEEL_EPSILON_REVERSE } from '../depth';
import { GpuRanges } from './ranges';
import { GpuPost } from './post';
import { GpuDirField } from './dirField';
import { GPU_VOLUMES, VOL_TEX_ROWS, VOL_TEX_WIDTH, volumeTexels } from '../../volumes/gpu';
import { GpuFigures } from './figures';
import { GpuPeople } from './people';
import { GpuTracks } from './tracks';
import { GpuSymbols } from './symbols';
import { KEY_BUFFERS, KEYS_PER_BUFFER } from '../gpuTracks/store';
import { GpuProfiler } from './profiler';
import { BIN_RMAX, BIN_SLOTS, GpuHeatBin, listMaxRows, rampFlags, type BinFrame } from './heatBin';
import { PRESUM_CHUNK } from './presum';
import { GpuPresum, PRESUM_WEB_BYTES } from './presumGpu';
import type { HeatSums } from '../native/nativeRenderer';
import { HEAT_LEVEL_MAX_TEXELS } from '../sampling';
import { ATLAS_MIP_LEVELS, isRawAtlas, readRawAtlas } from '../../data/atlas';
import { peaksOf } from '../exposure';
import { packLineStarts, type LineData } from '../../data/lines';
import { CURVE_LUT_SIZE } from '../../state/curve';
import type { Bounds, Dataset } from '../../state/types';
import { LUT_HEIGHT, LUT_WIDTH, teamPaletteIndex } from '../colors';
import { GROUND_LINES } from '../quietGround';
import { withWorldLook, worldLookOf, type WorldHeatDraw } from '../worldHeat';
import { GpuWorldHeat, WORLD_BIN_BINDINGS, type WorldBinKind } from './worldHeat';
import { floatToHalf, halfToFloat } from '../half';
import { forcedHeatPrecision } from '../webgl2/glutil';
import { LEVEL_GLASS_OPACITY, levelAtlas, solidStructureCount, structuresOcclude, type Level, type ModelLevel } from '../level';
import { groundEdges, groundEdgesInRange } from '../groundEdges';
import { boxOutsideFrustum, diffWorldTiles, frustumPlanes, textureBytes, TileSwap, worldTileBufferBytes } from '../worldTiles';
import type { WorldTile } from '../../world/tileSet';
import { GpuTerrain } from './terrain';
import { GpuSampleBoxes } from './sampleBoxes';
import { PipelinesAhead } from './ahead';
import { SceneGroups } from './sceneGroups';
import { GpuBoxes, type BoxCell } from './boxes';
import { GpuPlants, type PlantAtlas, type PlantIndices } from './plants';
import type { PlantPlan } from '../plants';
import { filterColumnData, packFilterTable, packSignTables, PERSON_FILTER_COLUMN, secondTable, signTableWidth } from '../filterTables';
import { UNDER_COLUMN } from '../../cut/under';
import { isPairColumn } from '../../versus/pair';
import { FilterStaging, type StageOps } from '../filterStaging';
import {
  CHUNK_ROWS,
  FILTER_MASK_WIDTH,
  GpuInitError,
  HEAT_DEPTH_LAYERS,
  MAX_PLAN_BLOCKS,
  SAMPLE_BLOCK,
  type ActiveFilter,
  type BackendKind,
  type CapturedFrame,
  type ChunkDrawPlan,
  type FrameParams,
  type SceneStatic,
  type FrameResult,
  type GpuLimits,
  type LevelDraw,
  type Renderer,
} from '../types';
import {
  COMPOSITE_WGSL,
  CUBE_WGSL,
  DECAY_WGSL,
  MERGE_WGSL,
  FLAG_GROUND_PROJECTED,
  FLAG_PERSPECTIVE,
  FLAG_SMOOTH_RAMP,
  FLAG_TEAM_COLORS,
  FLAG_RATE,
  FLAG_CONSERVE,
  FLAG_HAS_DIRS,
  FLAG_USE_CURVE,
  FLAG_USE_LIFETIME,
  FLAG_USE_TEAM_SIGN,
  COMPOSITE_UNIFORM_BYTES,
  HEAT_UNIFORM_BYTES,
  FILTER_PASS_WGSL,
  HEAT_WGSL,
  LINE_HEAT_WGSL,
  LINE_WGSL,
  LOOK_WGSL,
  MAP_UNIFORM_BYTES,
  MAP_WGSL,
  MESH_WGSL,
  PEEL_UNIFORM_BYTES,
  PEEL_WGSL,
  WIRE_WGSL,
} from './shaders';
import { t } from '../../i18n';
import type { LevelIndexSets, LevelTextureUploader } from '../levelIndices';
import { CULL_SLAB_BYTES, SLAB_BYTES, SlabRuns, TOUCH_INDICES, beyondReach, glassCounts, objectReach, slabBounds, slabPlan, slabVertices, splitEdges, splitIndices, splitLevel, touchDraws, type IndexList, type SetSplit, type SlabPlan } from '../levelSlabs';
import type { NativeChunk } from '../../state/types';
import { leastUsedChunk } from '../evict';
import { GpuHeatTiles } from './heatTilesPass';


/** Largest block index texture we size the per-frame buffer for. */
const MAX_BLOCKS = MAX_PLAN_BLOCKS;
const BLOCK_SHIFT = Math.log2(SAMPLE_BLOCK);
/** Milliseconds a frame spends making queued world tiles; see `flushTiles`. */
const TILE_UPLOAD_MS = 3;
/**
 * Bytes of world tiles made a frame, at most (one tile always). Time alone let
 * a dozen megabytes through in a frame when many small tiles came at once - a
 * tiled terrain's buildings - and the copies, done after the page's part of the
 * frame, cost the next vsync.
 */
const TILE_UPLOAD_BYTES = 1024 * 1024;
/** Milliseconds a frame spends packing and writing a dataset that is arriving; see `flushDataUpload`. */
const DATA_UPLOAD_MS = 3;
/** Rows read or packed between checks of the clock: small, as the first slices run before the code is optimised. */
const DATA_SLICE_ROWS = 16_384;
/** Geometry bytes written to the GPU per frame while a level arrives, to start with; see `flushUploads`. */
const UPLOAD_SLICE_BYTES = 8 * 1024 * 1024;
/**
 * Bytes of a level's buffers made in one frame (`stepLevelJobs`), past its first: one slab's (levelSlabs.ts) - each
 * big buffer costs the GPU process its making and the clearing of its memory.
 */
const BUILD_BYTES_PER_FRAME = SLAB_BYTES;
/** Milliseconds a frame spends cutting a big level into slabs (`stepLevelJobs`). */
const LEVEL_WORK_MS = 4;
/** The least and most a frame's writes grow or shrink to (`flushUploads`). */
const UPLOAD_MIN_BYTES = 2 * 1024 * 1024;
const UPLOAD_MAX_BYTES = 48 * 1024 * 1024;
/** Bytes in one write, so the clock is read between them. */
const UPLOAD_WRITE_BYTES = 1024 * 1024;
/** Milliseconds a frame's writes may take: past it the rest waits for the next frame. */
const UPLOAD_MS = 3;
/** Heat target sets kept across resolution changes: the levels in use and their neighbours. */
const HEAT_SETS_KEPT = 8;
const SCENE_FORMAT: GPUTextureFormat = 'rgba8unorm';
/** Reverse-Z (render/depth.ts). */
const DEPTH_FORMAT: GPUTextureFormat = GPU_DEPTH_FORMAT;
/** Bytes in a scene uniform buffer: mat4 + 2 vec4. */
// mat4 + camera vec4 + cfg vec4 + tint vec4 + relief vec4 + elevation vec4 +
// the cut's low corner + the distance cull's axis and bounds + the cut's other two
// (cut/draw.ts) + the follow cut (followCut.ts). Shared by the line, cube, look, mesh and wire shaders; the ones
// that do not declare the later fields simply never read them.
const SCENE_UNIFORM_BYTES = 64 + 16 * 12;

/** A chunk on its way to the GPU, a slice a frame; see `flushDataUpload`. */
interface PendingChunk {
  start: number;
  rows: number;
  hasTime: boolean;
  /** The next row to read: bounds first, then packing. */
  cursor: number;
  packing: boolean;
  min: [number, number, number];
  max: [number, number, number];
  positions: GPUBuffer | null;
  times: GPUBuffer | null;
  /**
   * A chunk the native core packed (`Dataset.native`): its bytes are fetched,
   * then written a slice a frame as they are, with nothing packed here.
   */
  native?: NativePending;
}

/** A packed chunk on its way from the core to the GPU. */
interface NativePending {
  chunk: NativeChunk;
  /** The parts as they arrive; `done` gives their CPU bytes back once written. */
  positions: { words: Uint32Array; done: () => void } | null;
  times: { words: Uint32Array; done: () => void } | null;
  asked: boolean;
  failed: boolean;
  /** Bytes of both parts written so far. */
  written: number;
}

/** Bytes written to the GPU between checks of the clock, for a chunk the core packed. */
const NATIVE_SLICE_BYTES = 8 * 1024 * 1024;
/** Chunks fetched from the core ahead of the one being written. */
const NATIVE_AHEAD = 2;

interface GpuChunk {
  positions: GPUBuffer;
  /** First dataset row in this chunk. */
  start: number;
  /**
   * Line heat: where each row's segment starts and its flags, two u32 per row
   * like `positions`. Only while line heat has routes; see `setLines`.
   */
  lineStarts: GPUBuffer | null;
  times: GPUBuffer | null;
  rows: number;
  aabbMin: [number, number, number];
  aabbSize: [number, number, number];
  timeMin: number;
  timeScale: number;
  lifeScale: number;
  /**
   * The difference split's and the value weight's columns packed end to end,
   * one chunk's rows apiece. Filters do not ride here: they are folded into
   * `passBits`, so filtering never repacks this.
   */
  filterValues: GPUBuffer | null;
  filterKey: string;
  filterSlots: number;
  /** Slot holding the difference split's column, or -1 when there is none. */
  splitSlot: number;
  /** Slot holding the value column the heat is weighed by, or -1 (`RenderParams.weightColumn`). */
  weightSlot: number;
  /** One bearing byte a row, four to a word (`setDirections`); made when the heat pass first wants it. */
  dirs: GPUBuffer | null;
  /**
   * Every active filter folded into one bit a row (`buildPassBits`), and the
   * filter keys it holds; empty when it holds nothing usable.
   */
  passBits: GPUBuffer | null;
  passKeys: string[];
  /** The frame it was last drawn in (`leastUsedChunk`). */
  drawnFrame: number;
  /**
   * Given back to a budget that dropped (`shrinkToBudget`): its buffers are gone
   * and nothing draws it; it keeps its place, since chunks are known by index.
   */
  evicted: boolean;
}

/** The scene pass's background; the tactical display swaps exactly this for its own. */
const SCENE_CLEAR = [0.086, 0.09, 0.102] as const;
/**
 * Rows a heat texel below which the splat stays: binning costs a fixed pass
 * over the grid on top of its atomics, which only pays where the rows are many.
 */
const BIN_MIN_ROWS_PER_TEXEL = 0.25;
/**
 * The typical sprite radius, in heat texels, past which the heat splats. The
 * heat's level lets a sprite grow to about 29 texels before it halves the
 * resolution, and binning folds 32 at most (BIN_RMAX). At 12 a first frame of
 * a huge load at full resolution splatted every row (1.4 s at 200M rows).
 */
const BIN_TYPICAL_MAX = HEAT_LEVEL_MAX_TEXELS;
/** Drawn heat frames without binning after which its grid is given back. */
const BIN_RELEASE_FRAMES = 120;

/** `?heatbin=0` / `?heatbin=1`, for comparing the two heat paths. */
function heatBinForced(): 'auto' | 'on' | 'off' {
  if (typeof location === 'undefined') return 'auto';
  const v = new URLSearchParams(location.search).get('heatbin');
  return v === null ? 'auto' : v === '0' ? 'off' : 'on';
}

/**
 * WebGPU backend.
 *
 * Chosen over the WebGL2 path when available, for two concrete reasons rather
 * than novelty. Rows live in storage buffers, so a row index is an array
 * subscript instead of a texture coordinate — which removes the 8192-wide
 * row-store gymnastics and the per-sprite texture fetches. And `float32-blendable`,
 * where the adapter offers it, gives exact 32-bit additive accumulation as a
 * fixed-function blend rather than something emulated.
 *
 * The heat buffer format is the one real constraint: WebGPU does not permit
 * blending into `r32float` without that feature, so this falls back to
 * `r16float` exactly as the WebGL2 backend falls back without `EXT_float_blend`.
 */
export class WebgpuRenderer implements Renderer, LevelTextureUploader {
  readonly kind: BackendKind = 'webgpu';

  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly canvasFormat: GPUTextureFormat;
  /**
   * Accumulation format for the current mode: one channel, or four for team
   * colours.
   *
   * Not fixed at construction, because the four-channel target is only wanted in
   * the one mode that has something to put in the extra channels. The heat pass is
   * the hottest in the program and it is blend-bound — a full-screen splat reads
   * and writes the target once per fragment, which at 4K with real overdraw is
   * already the frame's largest single cost — so paying four times the bandwidth
   * for three channels of zeroes is not a rounding error.
   */
  private heatFormat: GPUTextureFormat;
  /** Bytes per heat texel, for the readback paths. Derived from `heatFormat`. */
  private heatTexelBytes = 4;
  /** Whether 32-bit accumulation is available; decides both format variants. */
  private readonly heatF32: boolean;
  readonly gpuName: string | null;
  readonly gpuLimits: GpuLimits;
  readonly heatPrecision: 'f16' | 'f32';
  /** Always: depth32float is core WebGPU (render/depth.ts). */
  readonly reverseZ = true;

  gpuBudgetBytes = 2 * 1024 ** 3;
  gpuBytesUsed = 0;
  residentRows = 0;
  droppedRows = 0;
  /** The level's own GPU footprint: its map, or its mesh and atlas. */
  private levelOwnBytes = 0;

  /** Background geometry's GPU footprint, the world tiles included. */
  /** Whether the engagement ranges still have views to take (`ranges/viewshed.ts`): the engine keeps drawing frames until they are. */
  get rangesPending(): boolean {
    return this.ranges?.pending ?? false;
  }

  get levelBytes(): number {
    return this.levelOwnBytes + this.tileBytes + (this.terrain?.bytes ?? 0) + (this.boxes?.bytes ?? 0) + (this.plants?.bytes ?? 0);
  }

  private dataset: Dataset | null = null;
  private chunks: GpuChunk[] = [];

  private width = 1;
  private height = 1;
  private heatWidth = 1;
  private heatHeight = 1;

  private sceneTex: GPUTexture | null = null;
  private sceneView: GPUTextureView | null = null;
  private depthTex: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private heatTex: GPUTexture | null = null;
  private heatView: GPUTextureView | null = null;
  /**
   * Depth for the heat pass.
   *
   * WebGPU requires every attachment in a pass to be the same size, so once the
   * throttle drops the heat buffer below canvas resolution it can no longer share
   * the scene's depth. At matching sizes it does share it, which is what lets
   * geometry occlude heat behind it; at reduced sizes this is a private,
   * never-written depth and that occlusion is given up.
   */
  private heatScratchView: GPUTextureView | null = null;
  /** Bumped whenever the scene depth texture is recreated, to key bind groups. */
  private depthGeneration = 0;
  /** Peeled depth layers, nearest first. See HEAT_DEPTH_LAYERS. */
  private peelTex: GPUTexture[] = [];
  private peelViews: GPUTextureView[] = [];
  /**
   * The nearest *structure* surface, kept apart from the scene's depth.
   *
   * The scene depth is the nearest surface of any kind, so on its own it cannot
   * say whether what stands in front of a datapoint is a wall — which you look
   * through on purpose — or terrain, which you never do. See renderStructureDepth.
   */
  private structDepthTex: GPUTexture | null = null;
  private structDepthView: GPUTextureView | null = null;

  // Pipelines
  /**
   * The three heat-target pipelines, one set per accumulation format.
   *
   * A render pipeline names its target's format, so switching the heat buffer
   * between one and four channels needs a second set. Cached rather than rebuilt
   * on each toggle: `layout: 'auto'` ties every bind group to the pipeline that
   * produced its layout, so discarding a pipeline invalidates the bind-group cache
   * with it, and mode switching would then cost a full rebuild each way.
   */
  private readonly heatPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  /** Line heat's splat per format, built the first time it is drawn. */
  private readonly lineHeatPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  /** The routes `setLines` was given, for the box their starts are quantised to. */
  private lines: LineData | null = null;
  private readonly decayPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  private readonly mergePipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  private readonly compositePipeline: GPURenderPipeline;
  private readonly linePipeline: GPURenderPipeline;
  /** The ruler: over everything, as on WebGL2, or a level above its plane hides it. */
  private readonly overlayPipeline: GPURenderPipeline;
  /** The line shader over a triangle list: the race tab's coloured geometry. */
  private readonly triPipeline: GPURenderPipeline;
  /** The scene triangles' see-through ones (smoke, fire, blasts, glows), not writing depth. */
  private readonly triSeePipeline: GPURenderPipeline;
  private readonly cubePipeline: GPURenderPipeline;
  private readonly lookPipeline: GPURenderPipeline;
  private readonly mapPipeline: GPURenderPipeline;
  private readonly meshPipeline: GPURenderPipeline;
  private readonly meshWirePipeline: GPURenderPipeline;
  private readonly structPipeline: GPURenderPipeline;
  private readonly structDepthPipeline: GPURenderPipeline;
  private readonly peelPipeline: GPURenderPipeline;
  private readonly wirePipeline: GPURenderPipeline;

  // Shared resources
  private readonly uniforms: UniformRing;
  private readonly bindCache = new Map<string, GPUBindGroup>();
  private readonly sceneGroups: SceneGroups;
  private readonly blockBuffer: GPUBuffer;
  /** The filters' table (`packFilterTable`); replaced by a larger one when it outgrows it. */
  private filterMaskBuffer: GPUBuffer;
  private readonly emptyStorage: GPUBuffer;
  private teamSignBuffer: GPUBuffer;
  /** The volumes filter's uniform block (volumes/gpu.ts), rewritten when it changes. */
  /** The volumes filter's block as a texture (`volumes/gpu.ts`: a uniform block that size slowed the shader compiler). */
  private volumeTexture: GPUTexture;
  private volumeView: GPUTextureView;
  private volumeKey = '';
  private readonly lutTexture: GPUTexture;
  private readonly curveTexture: GPUTexture;
  /** Cached, because a fresh view per frame would defeat the bind-group cache. */
  private readonly curveView: GPUTextureView;
  private readonly curveHalf = new Uint16Array(CURVE_LUT_SIZE);
  /** Both sign tables, groups then categories; see `packSignTables`. */
  private signScratch = new Float32Array(FILTER_MASK_WIDTH * 2);
  /** The tables `teamSignBuffer` holds (`frameSignTables`: another choice is another array). */
  private signsHeld: [Int8Array | null, Int8Array | null] = [null, null];
  /** The filter keys the mask buffer was last written for. */
  private filterMaskKeys: string[] = [];
  /**
   * Per-row values of each filtered column, per chunk (`chunk:column`), uploaded
   * the first time the column is filtered and read only while the pass bits are
   * built, so the budget may take them back.
   */
  private readonly filterColumns = new Map<string, GPUBuffer>();
  /** Filter columns on their way to the GPU a slice a frame, and the filters drawn meanwhile (`prepareFilters`). */
  private readonly filterStaging = new FilterStaging<GPUBuffer>();
  /** The column the stager is writing now (`StageOps.write` names the chunk, not the column). */
  private stagingColumn = '';
  private filterScratch = new Float32Array(0);
  private readonly filterOps: StageOps<GPUBuffer> = {
    chunkCount: () => this.chunks.length,
    chunkRows: (c) => this.chunks[c].rows,
    // A chunk given back has nothing to stage.
    resident: (c, column) => !!this.chunks[c]?.evicted || this.filterColumns.has(`${c}:${column}`),
    source: (column) => (this.dataset ? filterColumnData(this.dataset, column) : null),
    passReady: () => {
      this.prepareFilterPass();
      return !!this.filterPassPipeline;
    },
    ready: (c, column) => !this.fullNative || column === UNDER_COLUMN || isPairColumn(column) || this.coreColumnReady(c, column),
    reserve: (c) => {
      const bytes = Math.max(4, this.chunks[c].rows * 4);
      if (this.gpuBytesUsed + bytes > this.gpuBudgetBytes) this.evictFilterColumns(new Set(), bytes);
      if (this.gpuBytesUsed + bytes > this.gpuBudgetBytes) return false;
      this.gpuBytesUsed += bytes;
      return true;
    },
    select: (column) => {
      this.stagingColumn = column;
    },
    allocate: (c, column) =>
      this.device.createBuffer({
        label: `filter column ${column}`,
        size: Math.max(4, this.chunks[c].rows * 4),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    write: (buf, c, src, from, to) => {
      const n = to - from;
      if (this.fullNative) {
        // The core's rows of this chunk, as floats already.
        const v = this.coreColumns.get(`${c}:${this.stagingColumn}`)?.got?.values;
        if (v) this.device.queue.writeBuffer(buf, from * 4, v.buffer, v.byteOffset + from * 4, n * 4);
        return;
      }
      const start = this.chunks[c].start + from;
      if (src instanceof Float32Array) {
        this.device.queue.writeBuffer(buf, from * 4, src.buffer, src.byteOffset + start * 4, n * 4);
        return;
      }
      if (this.filterScratch.length < n) this.filterScratch = new Float32Array(n);
      const data = this.filterScratch;
      for (let i = 0; i < n; i++) data[i] = src[start + i];
      this.device.queue.writeBuffer(buf, from * 4, data.buffer, 0, n * 4);
    },
    land: (c, column, buf) => {
      if (this.chunks[c]?.evicted) {
        // Given back while its column was on its way.
        buf.destroy();
        this.gpuBytesUsed -= Math.max(4, this.chunks[c].rows * 4);
        return;
      }
      this.filterColumns.set(`${c}:${column}`, buf);
      // On the GPU: the core's bytes of it go back.
      const e = this.coreColumns.get(`${c}:${column}`);
      if (e) {
        e.got?.done();
        this.coreColumns.delete(`${c}:${column}`);
      }
    },
    discard: (c, _column, buf) => {
      buf?.destroy();
      this.gpuBytesUsed -= Math.max(4, (this.chunks[c]?.rows ?? 0) * 4);
    },
  };
  private filterPassPipeline: GPUComputePipeline | null = null;
  /** Per filter two 256-byte slots of `{ k, first }`, for the pass-bit dispatches. */
  private filterPassParams: GPUBuffer | null = null;
  private readonly sampler: GPUSampler;

  /**
   * Bumped whenever the render targets are recreated, so cached bind groups
   * referencing the old texture views are not reused.
   */
  private targetGeneration = 0;
  /** Same idea for the map texture, which changes independently. */
  private mapTextureId = 0;

  // Geometry
  private readonly cubeVertexBuffer: GPUBuffer;
  private readonly cubeIndexBuffer: GPUBuffer;
  private readonly lookVertexBuffer: GPUBuffer;
  private cubeInstanceBuffer: GPUBuffer | null = null;
  private lineBuffer: GPUBuffer | null = null;
  private lineVertexCount = 0;
  private lineSignature = '';
  private trailBuffer: GPUBuffer | null = null;
  private overlayBuffer: GPUBuffer | null = null;
  /** The lines over the picture (`FrameParams.topVerts`) and their pipeline, made when first asked for. */
  private topBuffer: GPUBuffer | null = null;
  /** `FrameParams.topStatic` on the GPU, and the version written. */
  private topStaticBuffer: GPUBuffer | null = null;
  private topStaticVersion = -1;
  /** `FrameParams.sceneStatic` on the GPU, and the version written. */
  private sceneStatic: { version: number; tris: GPUBuffer; lines: GPUBuffer } | null = null;
  private topPipeline: GPURenderPipeline | null = null;
  /** The triangles over the picture (`FrameParams.topTris`), their pipeline, and which array they last were. */
  private topTriBuffer: GPUBuffer | null = null;
  private topTriPipeline: GPURenderPipeline | null = null;
  private topTriData: Float32Array | null = null;
  private topTriCount = 0;
  /** The capture zones' discs (`FrameParams.objectiveZones`), made on first use. */
  private zones: GpuZones | null = null;
  /** The layout's spawn points one by one (`FrameParams.spawnMarks`), made on first use. */
  private spawnMarks: GpuSpawnMarks | null = null;
  /** The heroes' abilities (`FrameParams.abilityFx`), compiled ahead; none are drawn until they are. */
  private abilityFx: GpuAbilityFx | null = null;
  /** The volumes' lines on the level (`FrameParams.volumeContours`), made on first use. */
  private volumeContours: GpuVolumeContours | null = null;
  /**
   * The replay's objectives under the units (`FrameParams.objectivesUnder`): triangles
   * through the ground in the scene, not tested nor written, made when first asked
   * for; and their lines' buffer.
   */
  private underTriPipeline: GPURenderPipeline | null = null;
  private underLineBuffer: GPUBuffer | null = null;
  /** The engagement ranges (`FrameParams.ranges`), made on first use. */
  private ranges: GpuRanges | null = null;
  /** The see-through triangles on the ground (`FrameParams.groundTris`) and which array they last were. */
  private groundTriBuffer: GPUBuffer | null = null;
  private groundTriData: Float32Array | null = null;
  private groundTriCount = 0;
  private triBuffer: GPUBuffer | null = null;
  /** Instanced figures, made on first use. */
  private figures: GpuFigures | null = null;
  /** The tactical display's screen pass; made the first time it is asked for. */
  private post: GpuPost | null = null;
  /** Units placed by the GPU, made on first use. */
  private tracks: GpuTracks | null = null;
  private symbols: GpuSymbols | null = null;
  /** The glyphs' pipeline being compiled (`makeSymbols`). */
  private symbolsMaking = false;
  /** The heat by compute binning where it matches the splat (heatBin.ts); made at prewarm. */
  private heatBin: GpuHeatBin | null = null;
  /**
   * The load's rows pre-summed into cells (presumGpu.ts): an overview frame bins a level's cells,
   * not every row. Made with the binning (it draws through it); `presumChunk` is the active level
   * as a chunk (`PRESUM_CHUNK` in a plan), `presumSources` the chunks it was built from.
   */
  private presum: GpuPresum | null = null;
  private presumChunk: GpuChunk | null = null;
  private presumSources: GPUBuffer[] = [];
  /** Surface and volume heat (worldHeat.ts), made when first asked for. */
  private world: GpuWorldHeat | null = null;
  /** The world bin's block starts: its plan is not the sprites'. */
  private worldBlocks: GPUBuffer | null = null;
  private heatTiles: GpuHeatTiles | null = null;
  /** `?heatbin=0` keeps every frame on the splat, `?heatbin=1` bins whenever it can; probes set it too. */
  heatBinMode: 'auto' | 'on' | 'off' = heatBinForced();
  /** Whether the last heat pass was binned: its cost then does not grow with the sprites' size. */
  heatBinned = false;
  private binIdle = 0;
  /** GPU time a pass, with ?gpuprof where the device can. */
  private profiler: GpuProfiler | null | undefined;
  private get prof(): GpuProfiler | null {
    if (this.profiler === undefined) this.profiler = this.device.features.has('timestamp-query') ? new GpuProfiler(this.device) : null;
    return this.profiler;
  }

  /** Milliseconds of GPU time a pass, averaged; empty where the device cannot time them. */
  get gpuPassMs(): Record<string, number> {
    return this.prof?.ms ?? {};
  }

  /** Whole frames' GPU time read so far (first timed pass to last), milliseconds; null where the device cannot time. */
  get gpuFrames(): { n: number; ms: Float32Array } | null {
    return this.prof?.frames ?? null;
  }

  private mapTexture: GPUTexture | null = null;
  /** The model level's geometry; null for an image level or none. */
  /** The model level's meshes: one, or a big level's slabs and spills (levelSlabs.ts). */
  private levelMeshes: GpuMesh[] = [];
  /**
   * The streamed world tiles' geometry, by tile id, with the tile object each
   * was uploaded from - identity is what says a tile is unchanged. See
   * `setWorldTiles`.
   */
  private tileMeshes = new Map<string, GpuMesh>();
  private readonly tileSources = new Map<string, WorldTile>();
  /** Tiles out of the set, drawn until their replacements are uploaded. */
  private readonly tileSwap = new TileSwap<GpuMesh>();
  /** What the tiles hold on the GPU, buffers and images together. */
  private tileBytes = 0;
  /**
   * The meshes this frame draws: the level's, then every tile in view. Decided
   * once per frame in `drawScene`, so the colour pass and every depth pass after
   * it draw exactly the same geometry - a tile in the colour but not in the depth
   * would show heat through a hill that is plainly there.
   */
  private frameMeshes: GpuMesh[] = [];
  /** A tiled terrain's ground (`terrain.ts`), made with the first one. */
  private terrain: GpuTerrain | null = null;
  private frameTerrain: FrameParams['terrain'] | null = null;
  /** A tiled terrain's placed objects (`boxes.ts`), and the cells of them in view this frame. */
  private boxes: GpuBoxes | null = null;
  /** Makes a pass whose pipelines were compiled ahead (`passesAhead`). */
  private later: ReturnType<WebgpuRenderer['passesAhead']> | null = null;
  /** The raw samples' boxes (`sampleBoxes.ts`). */
  private samples: GpuSampleBoxes | null = null;
  /** The level's plants (`plants.ts`), made when a level has any, and this frame's draws of them. */
  private plants: GpuPlants | null = null;
  /** Whether the structures' faces are shown this frame: the plan holds the placed ones for their edges alone too. */
  private plantFaces = false;
  private framePlants: PlantPlan | null = null;
  private frameBoxes: BoxCell[] = [];
  /** The figures' follow cut moved to the camera-relative view (`followCut.ts` relativeCut). */
  private readonly relFigureCut = new Float32Array(4);
  /** The terrain's (empty) texture group: it draws nothing textured. */
  private readonly boxPlanes = new Float32Array(20);
  private readonly plainAtlas = new Map<GPURenderPipeline, GPUBindGroup>();
  private readonly planes = new Float32Array(20);
  /** The level's slabs are culled by view and reach (`ModelLevel.cullStructures`). */
  private levelCull = false;
  private tilePlaceholder: GPUBuffer | null = null;
  /** Bumped per level so a late atlas is not uploaded onto the next level. */
  private atlasToken = 0;
  private atlasPlaceholder: GPUTexture | null = null;
  /** The level's stand-in surface atlas (1 x 1: the mesh shader then reads none), and the pipelines whose shader has one. */
  private surfacePlaceholder: GPUTexture | null = null;
  private readonly surfaceReaders = new WeakSet<GPURenderPipeline>();
  private atlasSamplerCache: GPUSampler | null = null;

  // Heat probe: WebGPU readback is asynchronous, so a probe returns the most
  // recent completed value and schedules the next.
  private probeBuffer: GPUBuffer;
  private probePending = false;
  private fieldPending = false;
  private fieldBuffer: GPUBuffer | null = null;
  private probeValue: number | null = null;
  private probeFrames = 1;

  private scratch = new Float32Array(64);
  private scratchU32 = new Uint32Array(this.scratch.buffer);

  /**
   * Counters for diagnosing a blank frame.
   *
   * A WebGPU frame that produces nothing usually does so silently — no
   * exception, no validation error, correct-looking stats — so these make the
   * difference between "the pass never ran" and "the pass ran and drew nothing"
   * observable from outside.
   */
  readonly debug = {
    frames: 0,
    composites: 0,
    submits: 0,
    compositeTarget: '',
    /** When set, the composite clears to magenta and draws nothing. */
    clearProbe: false,
  };

  /**
   * WebGPU initialisation is asynchronous, so construction goes through here
   * rather than a constructor.
   */
  static async create(canvas: HTMLCanvasElement): Promise<WebgpuRenderer> {
    if (!navigator.gpu) throw new GpuInitError(t('render.backend.unavailable', { api: 'WebGPU' }));
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new GpuInitError(t('render.webgpu.noAdapter', { api: 'WebGPU' }));

    // 32-bit float accumulation needs two optional features, and both, because
    // the heat target has to be blended into *and* sampled from: `r32float` is
    // neither blendable nor filterable in core WebGPU. Without both, this falls
    // back to `r16float` — which is blendable and filterable by default — exactly
    // as the WebGL2 path falls back without EXT_float_blend.
    const wanted: GPUFeatureName[] = [];
    const want = (name: string) => {
      if (adapter.features.has(name as GPUFeatureName)) {
        wanted.push(name as GPUFeatureName);
        return true;
      }
      return false;
    };
    // `?heat=f16` forces the half-float accumulation path, which is what a device
    // without `float32-blendable` actually gets. Its arithmetic behaves
    // differently enough — 11 bits of mantissa instead of 24 — that bugs live
    // there and nowhere else, so it needs to be selectable rather than only ever
    // reached by users on weaker hardware.
    const forceF16 = forcedHeatPrecision() === 'f16';
    const blendable = !forceF16 && want('float32-blendable');
    // GPU time a pass (GpuProfiler), wherever the device can: the heat's own
    // time is what the engine sizes the heat by, since the display's refresh
    // hides any headroom from the frame time.
    want('timestamp-query');
    // Figures' atlases at a quarter of the size (`figureSkins.ts`).
    want('texture-compression-bc');
    const filterable = want('float32-filterable');
    // Storage buffers default to a 128MiB binding limit, which is below one
    // chunk's worth on a wide dataset; ask for whatever the adapter allows.
    const limits: Record<string, number> = {};
    const requestLimit = (name: keyof GPUSupportedLimits) => {
      const v = adapter.limits[name];
      if (typeof v === 'number') limits[name] = v;
    };
    requestLimit('maxStorageBufferBindingSize');
    requestLimit('maxBufferSize');
    requestLimit('maxStorageBuffersPerShaderStage');

    const device = await adapter.requestDevice({
      requiredFeatures: wanted,
      requiredLimits: limits,
    });
    // `adapter.info` is the current spelling; older builds exposed an async
    // `requestAdapterInfo()`. Neither is guaranteed, and the name is only used
    // for display, so an absent one is fine.
    const legacy = adapter as GPUAdapter & {
      requestAdapterInfo?: () => Promise<GPUAdapterInfo>;
    };
    const info = adapter.info ?? (await legacy.requestAdapterInfo?.().catch(() => undefined));
    const name = info
      ? [info.vendor, info.architecture, info.device].filter(Boolean).join(' ') || null
      : null;
    return new WebgpuRenderer(canvas, device, name, blendable && filterable);
  }

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    device: GPUDevice,
    gpuName: string | null,
    canUseF32Heat: boolean,
  ) {
    this.device = device;
    this.gpuName = gpuName;
    this.gpuLimits = {
      maxTextureSize: device.limits.maxTextureDimension2D,
      maxBufferBytes: device.limits.maxBufferSize,
    };

    const ctx = canvas.getContext('webgpu');
    if (!ctx) throw new GpuInitError(t('render.webgpu.noContext', { api: 'WebGPU' }));
    this.context = ctx;
    this.canvasFormat = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({
      device,
      format: this.canvasFormat,
      alphaMode: 'opaque',
    });

    // `float32-blendable` covers rgba32float as well as r32float, so the
    // four-channel path inherits the same precision the mode-independent one gets
    // and there is no case where team colours quietly drop to half floats while
    // plain heat does not.
    this.heatF32 = canUseF32Heat;
    this.heatFormat = canUseF32Heat ? 'r32float' : 'r16float';
    this.heatTexelBytes = canUseF32Heat ? 4 : 2;
    this.heatPrecision = canUseF32Heat ? 'f32' : 'f16';

    // Enough slots for every draw in a frame: a handful of scene passes plus one
    // per resident chunk in the heat pass.
    this.uniforms = new UniformRing(device, 512, 'uniform ring', HEAT_UNIFORM_BYTES);
    this.sceneGroups = new SceneGroups(device, (offset) => this.uniforms.binding(offset, SCENE_UNIFORM_BYTES));

    // Validation errors here produce a plausible-looking wrong picture rather
    // than an exception, so they are surfaced rather than left to be discovered.
    device.addEventListener('uncapturederror', (ev) => {
      const e = ev as GPUUncapturedErrorEvent;
      // eslint-disable-next-line no-console
      console.error(`WebGPU: ${e.error.message}`);
      // A shader, pipeline or validation failure: a crash report of kind gpu (`crash/capture.ts`).
      window.dispatchEvent(new CustomEvent('heat3d:gpu-error', { detail: { type: e.error.constructor?.name ?? 'GPUError', message: e.error.message } }));
    });

    // Nothing else says so: a lost device goes on answering every call and draws nothing,
    // and the page keeps its last picture at a perfect frame rate.
    // Said as `lost`, so the engine moves everything to a fresh device (`Engine.recoverRenderer`);
    // not when the device went because this renderer was let go (`dispose`).
    void device.lost.then((info) => {
      if (this.disposed) return;
      // eslint-disable-next-line no-console
      console.error(`WebGPU device lost (${info.reason}): ${info.message}`);
      this.lost = `WebGPU device lost (${info.reason})${info.message ? `: ${info.message}` : ''}`;
    });

    this.blockBuffer = device.createBuffer({
      label: 'block starts',
      size: MAX_BLOCKS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.filterMaskBuffer = device.createBuffer({
      label: 'filter masks',
      // Grown to fit when the filters need more (`writeFilterTable`).
      size: 4096,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.volumeTexture = device.createTexture({
      label: 'volumes',
      size: [VOL_TEX_WIDTH, VOL_TEX_ROWS],
      format: 'rgba32uint',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.volumeView = this.volumeTexture.createView();
    this.emptyStorage = device.createBuffer({
      label: 'empty storage',
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.teamSignBuffer = this.signBuffer(FILTER_MASK_WIDTH);
    device.queue.writeBuffer(this.teamSignBuffer, 0, packSignTables(null, null, FILTER_MASK_WIDTH) as unknown as BufferSource);

    this.lutTexture = device.createTexture({
      label: 'colour ramp',
      size: [LUT_WIDTH, LUT_HEIGHT],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.curveTexture = device.createTexture({
      label: 'sprite ramp curve',
      size: [CURVE_LUT_SIZE, 1],
      format: 'r16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.curveView = this.curveTexture.createView();
    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    this.probeBuffer = device.createBuffer({
      label: 'heat probe',
      size: 256,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const cube = buildCubeGeometry();
    this.cubeVertexBuffer = this.makeBuffer(cube.vertices, GPUBufferUsage.VERTEX, 'cube verts');
    this.cubeIndexBuffer = this.makeBuffer(cube.indices, GPUBufferUsage.INDEX, 'cube indices');
    this.lookVertexBuffer = this.makeBuffer(
      new Float32Array([0, 1]),
      GPUBufferUsage.VERTEX,
      'look verts',
    );

    // ---- pipelines
    // The single-channel set eagerly, since every mode but one uses it; the
    // four-channel set is built the first time team colours are asked for.
    this.heatPipelines.set(this.heatFormat, this.buildHeatPipeline(this.heatFormat));
    this.decayPipelines.set(this.heatFormat, this.buildDecayPipeline(this.heatFormat));
    this.mergePipelines.set(this.heatFormat, this.buildMergePipeline(this.heatFormat));
    this.compositePipeline = this.buildCompositePipeline();
    this.linePipeline = this.buildLinePipeline();
    this.overlayPipeline = this.buildLinePipeline('line-list', 'always');
    this.triPipeline = this.buildLinePipeline('triangle-list', GPU_DEPTH_TEST, 1);
    this.triSeePipeline = this.buildLinePipeline('triangle-list', GPU_DEPTH_TEST, 2);
    this.cubePipeline = this.buildCubePipeline();
    this.lookPipeline = this.buildLookPipeline();
    this.mapPipeline = this.buildMapPipeline();
    this.meshPipeline = this.buildMeshPipeline('triangle-list', true);
    this.meshWirePipeline = this.buildMeshPipeline('line-list', true);
    this.structPipeline = this.buildMeshPipeline('triangle-list', false);
    // Depth only. See `sealStructureDepth` on the WebGL2 renderer for why the
    // structures have to reach the depth texture even though they must not
    // reach the depth *test* of anything drawn in colour.
    this.structDepthPipeline = this.buildMeshPipeline('triangle-list', true, false);
    this.peelPipeline = this.buildPeelPipeline();
    this.wirePipeline = this.buildWirePipeline();
    // Compiled in the background from the start (`makeAhead`).
    this.makeAhead();
  }

  private makeBuffer(data: ArrayBufferView | SlabRuns, usage: number, label: string, spread = false): GPUBuffer {
    const buf = this.device.createBuffer({
      label,
      size: Math.max(4, align4(data.byteLength)),
      usage: usage | GPUBufferUsage.COPY_DST,
    });
    if (spread && data.byteLength > UPLOAD_SLICE_BYTES) {
      this.uploads.push({ buf, data, offset: 0 });
      this.uploading.add(buf);
    } else if (data instanceof SlabRuns) {
      this.device.queue.writeBuffer(buf, 0, data.all() as unknown as BufferSource);
    } else {
      this.device.queue.writeBuffer(buf, 0, data as unknown as BufferSource);
    }
    return buf;
  }

  /**
   * `count` uint32s widened from `from` (zero past its end). A level's are widened a slice at a time as they are
   * written (`flushUploads`): the whole of a 38M-vertex level's at once was 25 ms of one frame, and 150 MB more.
   */
  private makeWidenedBuffer(from: Uint16Array, count: number, usage: number, label: string): GPUBuffer {
    if (count * 4 <= UPLOAD_SLICE_BYTES) return this.makeBuffer(widen(new Uint32Array(count), from), usage, label);
    const buf = this.device.createBuffer({ label, size: count * 4, usage: usage | GPUBufferUsage.COPY_DST });
    this.uploads.push({ buf, data: from, offset: 0, fill: count * 4, widen: from });
    this.uploading.add(buf);
    return buf;
  }

  /**
   * What a mesh without colours, UVs or tile numbers binds in their place: a few bytes, never read - the
   * shader takes white, -1 and 0 instead (`backed` in ATLAS_WGSL). An indexed draw does not check its
   * per-vertex buffers' length; a read past this one's end is the GPU's bounds-checked read, its value unused.
   */
  private standInBuffer: GPUBuffer | null = null;

  private standIn(): GPUBuffer {
    return (this.standInBuffer ??= this.device.createBuffer({ label: 'no attribute', size: 16, usage: GPUBufferUsage.VERTEX }));
  }

  /** The `backed` uniform of the atlas group, one per combination of attributes a mesh has. */
  private readonly backedBuffers = new Map<number, GPUBuffer>();

  private backedBuffer(m: GpuMesh): GPUBuffer {
    const key = (m.backed[0] ? 1 : 0) | (m.backed[1] ? 2 : 0) | (m.backed[2] ? 4 : 0) | (m.backed[3] ? 8 : 0);
    let buf = this.backedBuffers.get(key);
    if (!buf) {
      buf = this.device.createBuffer({ label: `backed ${key}`, size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(buf, 0, new Uint32Array([key & 1, (key >> 1) & 1, (key >> 2) & 1, (key >> 3) & 1]));
      this.backedBuffers.set(key, buf);
    }
    return buf;
  }

  /**
   * Geometry waiting to reach the GPU, a slice a frame.
   *
   * A level is hundreds of megabytes, and `writeBuffer` copies it on the calling
   * thread: in one go that was a quarter of a second without a frame, the
   * moment the level appeared. Spread, the level arrives over a second or so
   * and is drawn once all of it is there.
   */
  private readonly uploads: { buf: GPUBuffer; data: ArrayBufferView | SlabRuns; offset: number; fill?: number; widen?: Uint16Array }[] = [];
  /**
   * Bytes the next frame may write (`flushUploads`): grown while the writes go quickly, halved when one waits
   * (the GPU process still busy with the last ones), so a level arrives as fast as the frame allows and never
   * holds one.
   */
  private uploadBudget = UPLOAD_SLICE_BYTES;
  /** The scratch a `widen` upload's slice is widened into. */
  private widenScratch: Uint32Array | null = null;
  private readonly uploading = new Set<GPUBuffer>();

  /**
   * Raw atlases on their way (`loadRawAtlas`): rows of each mip level written
   * within the same per-frame budget as geometry, the texture put on the mesh
   * once its last row is in.
   */
  private readonly textureUploads: {
    texture: GPUTexture;
    levels: Uint8Array[];
    width: number;
    height: number;
    level: number;
    row: number;
    stale: () => boolean;
    done: () => void;
  }[] = [];

  private flushUploads(): void {
    if (this.textureUploads.length === 0 && this.uploads.length === 0) return;
    let budget = this.uploadBudget;
    const t0 = performance.now();
    let waited = false;
    // One write at a time, the clock read after each: a write that waits (Chrome copies it to the GPU process,
    // which may still be busy with the last frame's) ends the frame's writes and halves the next frame's.
    const wrote = (bytes: number, t: number) => {
      budget -= bytes;
      const now = performance.now();
      if (now - t > 1.5) waited = true;
      if (waited || now - t0 > UPLOAD_MS) budget = 0;
    };
    while (budget > 0 && this.textureUploads.length > 0) {
      const t = this.textureUploads[0];
      if (t.stale()) {
        t.texture.destroy();
        this.textureUploads.shift();
        continue;
      }
      const w = Math.max(1, t.width >> t.level);
      const h = Math.max(1, t.height >> t.level);
      const rows = Math.min(h - t.row, Math.max(1, Math.floor(Math.min(budget, UPLOAD_WRITE_BYTES) / (w * 4))));
      const at = performance.now();
      this.device.queue.writeTexture(
        { texture: t.texture, mipLevel: t.level, origin: [0, t.row] },
        t.levels[t.level] as Uint8Array<ArrayBuffer>,
        { offset: t.row * w * 4, bytesPerRow: w * 4, rowsPerImage: rows },
        [w, rows],
      );
      wrote(rows * w * 4, at);
      t.row += rows;
      if (t.row >= h) {
        t.row = 0;
        t.level++;
        if (t.level >= t.levels.length) {
          this.textureUploads.shift();
          t.done();
        }
      }
    }
    while (budget > 0 && this.uploads.length > 0) {
      const u = this.uploads[0];
      if (!this.uploading.has(u.buf)) {
        // Freed before it finished arriving.
        this.uploads.shift();
        continue;
      }
      // A fill (`makeFilledBuffer`) writes its one slice over and over: every float in it is the same.
      const end = u.fill ?? u.data.byteLength;
      const n = Math.min(budget, UPLOAD_WRITE_BYTES, end - u.offset, u.fill !== undefined && !u.widen ? u.data.byteLength : Infinity);
      const at = performance.now();
      if (u.widen) {
        // Tile numbers widened a slice at a time, never the whole level's at once.
        const count = align4(n) / 4;
        if (!this.widenScratch || this.widenScratch.length < count) this.widenScratch = new Uint32Array(UPLOAD_WRITE_BYTES / 4);
        const from = u.offset / 4;
        const slice = this.widenScratch.subarray(0, count);
        slice.set(u.widen.subarray(from, from + count));
        if (from + count > u.widen.length) slice.fill(0, Math.max(0, u.widen.length - from));
        this.device.queue.writeBuffer(u.buf, u.offset, slice);
      } else if (u.data instanceof SlabRuns) {
        // A slab's stretches of the level's indices, numbered for it as they go.
        this.widenScratch ??= new Uint32Array(UPLOAD_WRITE_BYTES / 4);
        const slice = this.widenScratch.subarray(0, n / 4);
        u.data.write(u.offset / 4, slice);
        this.device.queue.writeBuffer(u.buf, u.offset, slice);
      } else {
        this.device.queue.writeBuffer(u.buf, u.offset, u.data.buffer as ArrayBuffer, u.data.byteOffset + (u.fill !== undefined ? 0 : u.offset), align4(n));
      }
      u.offset += n;
      wrote(n, at);
      if (u.offset >= end) {
        this.uploads.shift();
        this.uploading.delete(u.buf);
      }
    }
    // Whole megabytes: a write's offset and size stay multiples of four.
    const MB = 1024 * 1024;
    this.uploadBudget = waited
      ? Math.max(UPLOAD_MIN_BYTES, Math.floor(this.uploadBudget / 2 / MB) * MB)
      : performance.now() - t0 < UPLOAD_MS / 2
        ? Math.min(UPLOAD_MAX_BYTES, Math.ceil((this.uploadBudget * 1.25) / MB) * MB)
        : this.uploadBudget;
  }

  /**
   * A level's new index sets on their way (`setLevelIndices`): per mesh the buffers (null for an empty set), the
   * sets and how many structure indices at their end are glass; on a slabbed level also the new spill mesh, and the
   * whole ground and edges the slabs' wires come from.
   */
  private levelIndices: {
    parts: { mesh: GpuMesh; buffers: (GPUBuffer | null)[]; sets: IndexList[]; edges: Uint32Array; glass: number }[];
    spill?: GpuMesh | null;
    ground?: Uint32Array;
    edges?: Uint32Array;
  } | null = null;

  /** The level's placed structures with others of them hidden (`plantHides.ts`): written into the buffers held. */
  setLevelPlants(plants: ModelLevel['plants']): void {
    this.plants?.retile(plants);
  }

  /**
   * The loaded level's ground, structure and edge indices replaced over frames
   * (src/render/levelIndices.ts): written a slice a frame like any spread
   * upload, the old ones drawn until all of the new have arrived. A slabbed
   * level's are cut first (levelSlabs.ts), over frames too.
   */
  setLevelIndices(sets: LevelIndexSets): void {
    this.dropLevelIndices();
    if (this.levelMeshes.length === 0) return;
    const sl = this.levelSlabs;
    if (!sl) {
      const list = [sets.ground, sets.structure, sets.edges];
      const what = ['ground', 'structures', 'edges'];
      // The edges as the level's own: sent when the wire is shown (`ensureStructureWire`).
      const buffers = list.map((d, i) => (d.length && i < 2 ? this.makeBuffer(d, GPUBufferUsage.INDEX, `level ${what[i]}`, true) : null));
      this.levelIndices = { parts: [{ mesh: this.levelMeshes[0], buffers, sets: [sets.ground, sets.structure], edges: sets.edges, glass: sets.glass }] };
      return;
    }
    this.levelJobs.push({ kind: 'indices', made: [], steps: this.slabIndexSteps(sl, sets) });
  }

  /** A new simplification on a slabbed level: cut, each slab's buffers made, the spill made anew. */
  private *slabIndexSteps(sl: LevelSlabs, sets: LevelIndexSets): Generator<GPUBuffer | null | void, void, void> {
    const cut = yield* splitIndices(sl.src, sl.plan, { ground: sets.ground, structure: sets.structure, edges: EMPTY_INDICES }, sl.water);
    const glass = glassCounts(sets.structure, sets.glass, sl.plan);
    const parts: { mesh: GpuMesh; buffers: (GPUBuffer | null)[]; sets: IndexList[]; edges: Uint32Array; glass: number }[] = [];
    for (const mesh of this.levelMeshes) {
      if (mesh.slab === undefined || mesh.slab < 0) continue;
      const c = cut.slabs[mesh.slab];
      const buffers: (GPUBuffer | null)[] = [];
      for (const [d, what] of [
        [c.indices, 'ground'],
        [c.structureIndices, 'structures'],
      ] as const) {
        const b = d.length ? this.makeBuffer(d, GPUBufferUsage.INDEX, `level ${mesh.slab} ${what}`, true) : null;
        buffers.push(b);
        yield b;
      }
      parts.push({ mesh, buffers, sets: [c.indices, c.structureIndices], edges: EMPTY_INDICES, glass: glass[mesh.slab] });
    }
    const spill = cut.spill ? yield* this.meshSteps({ ...cut.spill, structureGlass: glass[sl.plan.count] }, null, false, 'level spill') : null;
    this.levelIndices = { parts, spill, ground: sets.ground, edges: sets.edges };
  }

  private dropLevelIndices(): void {
    this.dropLevelJobs('indices');
    const job = this.levelIndices;
    if (!job) return;
    for (const p of job.parts) {
      for (const b of p.buffers) {
        if (!b) continue;
        this.uploading.delete(b);
        b.destroy();
      }
    }
    if (job.spill) this.freeMesh(job.spill);
    this.levelIndices = null;
  }

  /** The level's new indices put in place of the old once all of them have arrived. */
  private settleLevelIndices(): void {
    const job = this.levelIndices;
    if (!job) return;
    if (this.levelMeshes.length === 0) return this.dropLevelIndices();
    if (job.parts.some((p) => p.buffers.some((b) => b && this.uploading.has(b)))) return;
    if (job.spill && !this.meshReady(job.spill)) return;
    this.levelIndices = null;
    for (const { mesh: m, buffers, sets, edges, glass } of job.parts) {
      const [ground, struct] = buffers;
      const [g, st] = sets;
      const w = edges;
      for (const b of [m.groundBuffer, m.structBuffer, m.wireBuffer, m.groundWireBuffer]) {
        if (!b) continue;
        this.uploading.delete(b);
        b.destroy();
      }
      const was = (m.groundCount + m.structCount + m.glassCount + (m.wireBuffer ? m.wireCount : 0) + m.groundWireCount) * 4;
      const now = g.byteLength + st.byteLength;
      m.bytes += now - was;
      this.levelOwnBytes += now - was;
      m.groundBuffer = ground;
      m.structBuffer = struct;
      m.wireBuffer = null;
      m.wireSource = w.length ? w : null;
      m.groundCount = g.length;
      m.structCount = solidStructureCount(st.length, glass);
      m.glassCount = st.length - m.structCount;
      m.wireCount = w.length;
      m.groundIndices = m.groundRange || g instanceof SlabRuns ? EMPTY_INDICES : g;
      if (m.groundRange && job.ground) m.groundRange.global = job.ground;
      m.groundWireBuffer = null;
      m.groundWireCount = 0;
    }
    const sl = this.levelSlabs;
    if (!sl) return;
    // The spills of the old sets go, the new one comes in with the level's texture; the edges are cut anew when
    // the wire is next shown.
    this.dropLevelJobs('edges');
    const { texture, surface } = this.levelMeshes[0];
    for (const m of this.levelMeshes) {
      if (m.slab !== -1 && !m.late) continue;
      this.levelOwnBytes -= m.bytes;
      // Shared with the slabs: not the spill's to destroy.
      if (m.texture === texture) m.texture = null;
      if (m.surface === surface) m.surface = null;
      this.freeMesh(m);
    }
    this.levelMeshes = this.levelMeshes.filter((m) => !m.freed);
    if (job.spill) {
      job.spill.slab = -1;
      job.spill.texture = texture;
      job.spill.surface = surface;
      this.levelOwnBytes += job.spill.bytes;
      this.levelMeshes.push(job.spill);
    }
    sl.edges = job.edges && job.edges.length ? job.edges : null;
  }

  /** Whether any of the level's or its tiles' geometry is still on its way: figures, atlases and plants do not count (`levelDamage.ts` waits for its tiles only). */
  get geometryUploading(): boolean {
    return this.tileQueue.length > 0 || this.levelIndices !== null || this.levelJobs.length > 0 || this.uploading.size > 0;
  }

  /** Whether geometry is still on its way; the engine redraws the scene when it lands. */
  get uploadsPending(): boolean {
    return this.levelIndices !== null || this.levelJobs.length > 0 || this.uploading.size > 0 || this.textureUploads.length > 0 || this.tileQueue.length > 0 || (this.tracks?.uploading ?? false) || (this.figures?.uploading ?? false) || (this.plants?.pending ?? false) || (this.plants?.edgesPending ?? false);
  }

  /** Whether all of a mesh's geometry has arrived. */
  private meshReady(m: GpuMesh): boolean {
    if (this.uploading.size === 0) return true;
    // Not the structure edges: the wire is drawn once they are all there (`ensureStructureWire`), the rest before.
    for (const b of [m.vertexBuffer, m.colourBuffer, m.uvBuffer, m.tileBuffer, m.groundBuffer, m.structBuffer, m.waterBuffer]) {
      if (b && this.uploading.has(b)) return false;
    }
    return true;
  }

  // -------------------------------------------------------------- pipelines

  /**
   * The heat, decay and merge pipelines for one accumulation format.
   *
   * Built on demand and kept, so the first frame after switching into or out of
   * team colours pays a shader compile and no frame after it does.
   */
  /**
   * Make the heat pipelines of every accumulation format ahead of need.
   *
   * Built on first use, a switch into team colours or line heat paid the
   * shader compile on the frame it happened. Asked for once, off the frame,
   * the browser compiles them in the background meanwhile.
   */
  private prewarmed = false;
  private prewarm(): void {
    if (this.prewarmed) return;
    this.prewarmed = true;
    this.prepareFilterPass();
    setTimeout(() => {
      const formats: GPUTextureFormat[] = this.heatF32 ? ['r32float', 'rgba32float'] : ['r16float', 'rgba16float'];
      try {
        for (const f of formats) {
          this.heatPipelineFor(f);
          this.lineHeatPipelineFor(f);
          this.decayPipelineFor(f);
          this.mergePipelineFor(f);
        }
      } catch {
        // A device lost meanwhile: the pipelines are built on use as before.
      }
    }, 0);
    // The binning pipelines, compiled in the background; the heat splats until they are there.
    // Not on a software adapter: its "GPU" memory is the tab's, the grid's few
    // hundred megabytes took the page down there, and it is no faster than the
    // splat on a CPU.
    if (this.device.limits.maxStorageBuffersPerShaderStage >= 8 && !/swiftshader|llvmpipe|basic render|software/i.test(this.gpuName ?? '')) {
      this.heatBin = new GpuHeatBin(this.device, this.curveView, this.sampler);
      // `?presum=0` draws every row (the benchmark's before).
      if (typeof location === 'undefined' || new URLSearchParams(location.search).get('presum') !== '0') this.presum = new GpuPresum(this.device);
      void this.heatBin.prewarm(this.heatF32 ? ['r32float', 'rgba32float'] : ['r16float', 'rgba16float']);
    }
    // The figures' pipeline too, a task of its own: made on first use, it took part of the frame a load ends in.
    setTimeout(() => {
      try {
        this.figures ??= new GpuFigures(this.device, SCENE_FORMAT, DEPTH_FORMAT, alphaBlend());
      } catch {
        // As above.
      }
    }, 0);
  }

  private lineHeatPipelineFor(format: GPUTextureFormat): GPURenderPipeline {
    let p = this.lineHeatPipelines.get(format);
    if (!p) {
      p = this.buildHeatPipeline(format, true);
      this.lineHeatPipelines.set(format, p);
    }
    return p;
  }

  private heatPipelineFor(format: GPUTextureFormat): GPURenderPipeline {
    let p = this.heatPipelines.get(format);
    if (!p) {
      p = this.buildHeatPipeline(format);
      this.heatPipelines.set(format, p);
    }
    return p;
  }

  private decayPipelineFor(format: GPUTextureFormat): GPURenderPipeline {
    let p = this.decayPipelines.get(format);
    if (!p) {
      p = this.buildDecayPipeline(format);
      this.decayPipelines.set(format, p);
    }
    return p;
  }

  private mergePipelineFor(format: GPUTextureFormat): GPURenderPipeline {
    let p = this.mergePipelines.get(format);
    if (!p) {
      p = this.buildMergePipeline(format);
      this.mergePipelines.set(format, p);
    }
    return p;
  }

  private buildHeatPipeline(format: GPUTextureFormat, lines = false): GPURenderPipeline {
    const module = this.device.createShaderModule({
      label: lines ? 'line heat' : 'heat',
      code: lines ? LINE_HEAT_WGSL : HEAT_WGSL,
    });
    return this.device.createRenderPipeline({
      label: `${lines ? 'line heat' : 'heat'} ${format}`,
      layout: 'auto',
      vertex: { module, entryPoint: 'vsHeat' },
      fragment: {
        module,
        entryPoint: 'fsHeat',
        targets: [
          {
            format,
            // Additive, so overlapping sprites sum exactly as overlapping
            // translucent sprites would — but in a float target, so it never
            // clips at 1.0 and can go negative for the difference mode.
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
      // No depth attachment. Occlusion used to be the hardware depth test
      // against the scene's depth buffer, which meant it silently did nothing
      // whenever the heat target was throttled below canvas size (it then got its
      // own empty depth) or the frame was a partial one accumulating into the
      // scratch target (which had no depth at all) — so most frames had none, and
      // the rest culled outright instead of dimming.
      //
      // The splat shader reads the depth as a texture instead, which works at any
      // resolution and can attenuate. Sampling a texture that is also an
      // attachment is invalid, so the attachment has to go.
    });
  }

  private buildDecayPipeline(format: GPUTextureFormat): GPURenderPipeline {
    const module = this.device.createShaderModule({ label: 'decay', code: DECAY_WGSL });
    return this.device.createRenderPipeline({
      label: `decay ${format}`,
      layout: 'auto',
      vertex: { module, entryPoint: 'vsFullscreen' },
      fragment: {
        module,
        entryPoint: 'fsDecay',
        targets: [
          {
            format,
            // result = 0*src + dst*src, i.e. dst *= src.
            blend: {
              color: { srcFactor: 'zero', dstFactor: 'src', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'src', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
    });
  }

  private buildMergePipeline(format: GPUTextureFormat): GPURenderPipeline {
    const module = this.device.createShaderModule({ label: 'merge', code: MERGE_WGSL });
    return this.device.createRenderPipeline({
      label: `merge ${format}`,
      layout: 'auto',
      vertex: { module, entryPoint: 'vsFullscreen' },
      fragment: {
        module,
        entryPoint: 'fsMerge',
        targets: [
          {
            format,
            // Plain addition: the shader has already scaled the source.
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
    });
  }

  private buildCompositePipeline(): GPURenderPipeline {
    const module = this.device.createShaderModule({ label: 'composite', code: COMPOSITE_WGSL });
    return this.device.createRenderPipeline({
      label: 'composite',
      layout: 'auto',
      vertex: { module, entryPoint: 'vsFullscreen' },
      fragment: { module, entryPoint: 'fsComposite', targets: [{ format: this.canvasFormat }] },
      primitive: { topology: 'triangle-list' },
    });
  }

  /**
   * Lines, or with `triangle-list` the scene triangles: `alphaPass` 1 the solid
   * ones, writing depth, 2 the see-through ones, not (`SEE_THROUGH_BELOW`).
   */
  private buildLinePipeline(
    topology: GPUPrimitiveTopology = 'line-list',
    depthCompare: GPUCompareFunction = GPU_DEPTH_TEST,
    alphaPass = 0,
    /** Triangles write depth unless they are the see-through pass; false keeps any from writing. */
    depthWrite = true,
  ): GPURenderPipeline {
    const module = this.device.createShaderModule({ label: 'line', code: LINE_WGSL });
    const tris = topology === 'triangle-list';
    return this.device.createRenderPipeline({
      label: tris ? (alphaPass === 2 ? 'tris see-through' : 'tris') : 'line',
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vsLine',
        buffers: [
          {
            arrayStride: 28,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fsLine',
        constants: { alphaPass },
        targets: [{ format: SCENE_FORMAT, blend: alphaBlend() }],
      },
      primitive: { topology },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: depthWrite && tris && alphaPass !== 2, depthCompare },
    });
  }

  private buildCubePipeline(): GPURenderPipeline {
    const module = this.device.createShaderModule({ label: 'cube', code: CUBE_WGSL });
    return this.device.createRenderPipeline({
      label: 'cube',
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vsCube',
        buffers: [
          {
            arrayStride: 24,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
            ],
          },
          {
            arrayStride: 32,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 2, offset: 0, format: 'float32x3' },
              { shaderLocation: 3, offset: 12, format: 'float32x3' },
              { shaderLocation: 4, offset: 24, format: 'float32x2' },
            ],
          },
        ],
      },
      fragment: { module, entryPoint: 'fsCube', targets: [{ format: SCENE_FORMAT }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: GPU_DEPTH_TEST },
    });
  }

  private buildLookPipeline(): GPURenderPipeline {
    const module = this.device.createShaderModule({ label: 'look', code: LOOK_WGSL });
    return this.device.createRenderPipeline({
      label: 'look',
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vsLook',
        buffers: [
          {
            arrayStride: 4,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32' }],
          },
          {
            arrayStride: 32,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 1, offset: 0, format: 'float32x3' },
              { shaderLocation: 2, offset: 12, format: 'float32x3' },
              { shaderLocation: 3, offset: 24, format: 'float32x2' },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fsLook',
        targets: [{ format: SCENE_FORMAT, blend: alphaBlend() }],
      },
      primitive: { topology: 'line-list' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: GPU_DEPTH_TEST },
    });
  }

  private buildMapPipeline(): GPURenderPipeline {
    const module = this.device.createShaderModule({ label: 'map', code: MAP_WGSL });
    return this.device.createRenderPipeline({
      label: 'map',
      layout: 'auto',
      vertex: { module, entryPoint: 'vsMap' },
      fragment: {
        module,
        entryPoint: 'fsMap',
        targets: [{ format: SCENE_FORMAT, blend: alphaBlend() }],
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: GPU_DEPTH_TEST },
    });
  }

  /**
   * @param topology `line-list` for a wireframe pass.
   * @param depthWrite false for the translucent structure pass: writing depth
   *   there would make a building's front faces hide its own interior, and the
   *   heat inside it, which is what the transparency exists to show.
   */
  private buildMeshPipeline(
    topology: GPUPrimitiveTopology,
    depthWrite: boolean,
    colourWrite = true,
  ): GPURenderPipeline {
    const module = this.device.createShaderModule({ label: 'mesh', code: MESH_WGSL });
    const pipeline = this.device.createRenderPipeline({
      label: `mesh ${topology} ${depthWrite ? 'depth' : 'nodepth'}${colourWrite ? '' : ' depthonly'}`,
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vsMesh',
        buffers: [
          {
            arrayStride: 24,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
            ],
          },
          {
            arrayStride: 12,
            attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x3' }],
          },
          {
            arrayStride: 8,
            attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x2' }],
          },
          {
            arrayStride: 4,
            attributes: [{ shaderLocation: 4, offset: 0, format: 'uint32' }],
          },
          {
            // Painted ground's layer weights (`ModelLevel.uvBlend`), or the stand-in.
            arrayStride: 4,
            attributes: [{ shaderLocation: 5, offset: 0, format: 'unorm8x4' }],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fsMesh',
        targets: [
          {
            format: SCENE_FORMAT,
            blend: alphaBlend(),
            // A zero write mask keeps the attachment bound and the fragment
            // shader running — the slice's `discard` still has to be evaluated —
            // while touching only depth.
            writeMask: colourWrite ? GPUColorWrite.ALL : 0,
          },
        ],
      },
      primitive: { topology },
      depthStencil: {
        format: DEPTH_FORMAT,
        depthWriteEnabled: depthWrite,
        depthCompare: GPU_DEPTH_TEST,
      },
    });
    this.surfaceReaders.add(pipeline);
    return pipeline;
  }

  /**
   * Depth-only pipeline for one peel layer.
   *
   * No colour targets at all: `fragment.targets` is empty, which WebGPU allows
   * for a pipeline whose pass has only a depth attachment. The fragment stage
   * still has to exist, because the discard that rejects the already-recorded
   * surface is the entire mechanism.
   */
  private buildPeelPipeline(): GPURenderPipeline {
    const module = this.device.createShaderModule({ label: 'peel', code: PEEL_WGSL });
    return this.device.createRenderPipeline({
      label: 'depth peel',
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vsPeel',
        buffers: [
          {
            // The level's interleaved position+normal; only the position is read.
            arrayStride: 24,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
          {
            // The UVs and their tiles, for the cut-out test. See PEEL_WGSL.
            arrayStride: 8,
            attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x2' }],
          },
          {
            arrayStride: 4,
            attributes: [{ shaderLocation: 2, offset: 0, format: 'uint32' }],
          },
        ],
      },
      fragment: { module, entryPoint: 'fsPeel', targets: [] },
      primitive: { topology: 'triangle-list' },
      depthStencil: {
        format: DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: GPU_DEPTH_TEST,
      },
    });
  }

  private buildWirePipeline(): GPURenderPipeline {
    const module = this.device.createShaderModule({ label: 'wire', code: WIRE_WGSL });
    return this.device.createRenderPipeline({
      label: 'structure wire',
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vsWire',
        buffers: [
          {
            arrayStride: 24,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fsWire',
        targets: [{ format: SCENE_FORMAT, blend: alphaBlend() }],
      },
      primitive: { topology: 'line-list' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: GPU_DEPTH_TEST },
    });
  }

  // ----------------------------------------------------------------- dataset

  /**
   * A newer dataset of the same data going up while the one before is still drawn (`setDataset(d, { hold: true })`,
   * a live view's next dataset a few times a second): its chunks land here, and once all have, it takes the old
   * one's place in one frame, so the heat and the trails never blink or thin out while it uploads.
   */
  private staged: {
    dataset: Dataset;
    pending: PendingChunk[];
    landed: GpuChunk[];
    residentRows: number;
    bytes: number;
    /** Routes set meanwhile (for the new dataset's rows), applied when it takes over; undefined: none set. */
    lines: LineData | null | undefined;
  } | null = null;

  /** Whether a newer dataset is uploading behind the one drawn. */
  get stagedPending(): boolean {
    return !!this.staged;
  }

  private dropStaged(): void {
    const s = this.staged;
    if (!s) return;
    this.staged = null;
    for (const j of s.pending) {
      j.positions?.destroy();
      j.times?.destroy();
    }
    for (const c of s.landed) {
      c.positions.destroy();
      c.times?.destroy();
      c.lineStarts?.destroy();
    }
  }

  /** The new dataset's chunks, planned beside the drawn ones; null when both do not fit the budget at once. */
  private planStaged(dataset: Dataset): NonNullable<typeof this.staged> | null {
    const hasTime = !!(dataset.time && dataset.lifetime);
    const bytesPerRow = 8 + (hasTime ? 4 : 0);
    const bindingCap = Math.floor(this.device.limits.maxStorageBufferBindingSize / 8);
    if (dataset.count * bytesPerRow > this.gpuBudgetBytes - this.gpuBytesUsed) return null;
    const pending: PendingChunk[] = [];
    for (let start = 0; start < dataset.count; ) {
      const rows = Math.min(CHUNK_ROWS, dataset.count - start, bindingCap);
      pending.push({ start, rows, hasTime, cursor: start, packing: false, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], positions: null, times: null });
      start += rows;
    }
    return { dataset, pending, landed: [], residentRows: dataset.count, bytes: dataset.count * bytesPerRow, lines: undefined };
  }

  setDataset(dataset: Dataset | null, opts?: { hold?: boolean }): void {
    this.dropStaged();
    // The same data with more rows while the drawn one is all there: it goes up behind it.
    if (opts?.hold && dataset && dataset.count > 0 && !dataset.native && this.dataset && this.chunks.length > 0 && this.pendingChunks.length === 0 && !this.fullNative) {
      const staged = this.planStaged(dataset);
      if (staged) {
        this.staged = staged;
        return;
      }
    }
    this.teardownData();
    this.dataset = dataset;
    if (!dataset) this.figures?.release();
    if (!dataset || dataset.count === 0) return;
    this.planDataset(dataset);
  }

  /** Every buffer of the dataset drawn, gone. */
  private teardownData(): void {
    // Cached bind groups reference these buffers; destroying a buffer that a
    // cached group still points at makes every later command buffer invalid, and
    // the symptom is a black canvas rather than an error at the call site.
    // Only the heat passes' groups hold them; the rest stay, rather than all
    // being made again on the frame a dataset arrives.
    this.dropChunkBindGroups();
    // Before the chunks go: what is staged is sized by them.
    this.filterStaging.reset(this.filterOps);
    for (const c of this.chunks) {
      c.positions.destroy();
      c.times?.destroy();
      c.filterValues?.destroy();
      c.passBits?.destroy();
      c.lineStarts?.destroy();
      c.dirs?.destroy();
    }
    this.chunks = [];
    for (const b of this.filterColumns.values()) b.destroy();
    this.filterColumns.clear();
    this.dropDirJobs();
    this.dirAngles = null;
    for (const j of this.pendingChunks) {
      j.positions?.destroy();
      j.times?.destroy();
      j.native?.positions?.done();
      j.native?.times?.done();
    }
    this.pendingChunks = [];
    this.dataGeneration++;
    // The frame a dataset arrives on has the rest of its arrival to carry.
    this.uploadIdle = true;
    this.lines = null;
    this.filterMaskKeys = [];
    this.gpuBytesUsed = 0;
    this.residentRows = 0;
    this.droppedRows = 0;
    this.fullNative = false;
    for (const c of this.coreColumns.values()) c.got?.done();
    this.coreColumns.clear();
  }

  /** The chunks of a dataset just set, queued for upload. */
  private planDataset(dataset: Dataset): void {
    if (dataset.native && dataset.native.pageStep > 1) {
      this.planNativeChunks(dataset);
      return;
    }

    const hasTime = !!(dataset.time && dataset.lifetime);
    const bytesPerRow = 8 + (hasTime ? 4 : 0);
    const chunkCount = Math.ceil(dataset.count / CHUNK_ROWS);
    const maxBinding = this.device.limits.maxStorageBufferBindingSize;
    // Chunks the core packed, taken as they are; one that does not fit whole is packed here from the page's rows.
    const packed = dataset.native && dataset.native.pageStep === 1 && dataset.native.chunks.length === chunkCount ? dataset.native.chunks : null;

    for (let ci = 0; ci < chunkCount; ci++) {
      const start = ci * CHUNK_ROWS;
      let rows = Math.min(CHUNK_ROWS, dataset.count - start);
      // A chunk must fit both the GPU budget and one storage binding.
      const bindingCap = Math.floor(maxBinding / 8);
      rows = Math.min(rows, bindingCap);
      const remaining = this.gpuBudgetBytes - this.gpuBytesUsed;
      const affordable = Math.floor(remaining / bytesPerRow);
      if (affordable < 1024) {
        this.droppedRows = dataset.count - start;
        break;
      }
      if (affordable < rows) rows = affordable;
      const pre = packed?.[ci];
      const whole = !!pre && pre.start === start && pre.rows === rows;

      // Queued rather than packed here: packing and writing 100 million rows in
      // one go held the page for two seconds. See `flushDataUpload`.
      this.pendingChunks.push({
        start,
        rows,
        hasTime,
        cursor: start,
        packing: false,
        min: [Infinity, Infinity, Infinity],
        max: [-Infinity, -Infinity, -Infinity],
        positions: null,
        times: null,
        ...(whole ? { native: { chunk: pre!, positions: null, times: null, asked: false, failed: false, written: 0 } } : {}),
      });
      this.gpuBytesUsed += rows * bytesPerRow;
      this.residentRows += rows;
      if (start + rows < dataset.count && rows < Math.min(CHUNK_ROWS, dataset.count - start)) {
        this.droppedRows = dataset.count - start - rows;
        break;
      }
    }
  }

  /**
   * Every row of a load the core built, when the page keeps only every k-th
   * (`Dataset.native.pageStep`): the GPU holds them all, whole chunks as the
   * core packed them, as far as the budget goes. The page's rows then index
   * nothing here; what a chunk needs per row (a filter's column) comes from the
   * core too (`coreColumns`).
   */
  private planNativeChunks(dataset: Dataset): void {
    const info = dataset.native!;
    const hasTime = !!(dataset.time && dataset.lifetime);
    const bytesPerRow = 8 + (hasTime ? 4 : 0);
    const bindingCap = Math.floor(this.device.limits.maxStorageBufferBindingSize / 8);
    this.fullNative = true;
    for (const c of info.chunks) {
      const bytes = c.rows * bytesPerRow;
      if (c.rows > bindingCap || this.gpuBytesUsed + bytes > this.gpuBudgetBytes) {
        this.droppedRows += c.rows;
        continue;
      }
      this.pendingChunks.push({
        start: c.start,
        rows: c.rows,
        hasTime,
        cursor: c.start,
        packing: false,
        min: [Infinity, Infinity, Infinity],
        max: [-Infinity, -Infinity, -Infinity],
        positions: null,
        times: null,
        native: { chunk: c, positions: null, times: null, asked: false, failed: false, written: 0 },
      });
      this.gpuBytesUsed += bytes;
      this.residentRows += c.rows;
    }
  }

  /**
   * Whether the chunks hold every row of a load the core built while the page
   * holds every k-th: rows here are then the core's, not the page's.
   */
  fullNative = false;

  /** Filter columns of the core's rows, a chunk at a time, on their way (`fullNative`). */
  private readonly coreColumns = new Map<string, { asked: boolean; got: { values: Float32Array; done: () => void } | null; failed: boolean }>();

  /** The core's name for a filter column. */
  private coreName(column: string): string {
    return column === PERSON_FILTER_COLUMN ? '@person' : column;
  }

  /** Whether chunk `c`'s rows of `column` have come from the core, asking for them if not. */
  private coreColumnReady(c: number, column: string): boolean {
    const key = `${c}:${column}`;
    let e = this.coreColumns.get(key);
    if (!e) {
      e = { asked: false, got: null, failed: false };
      this.coreColumns.set(key, e);
    }
    if (e.got) return true;
    if (e.asked || e.failed) return false;
    const ds = this.dataset;
    const info = ds?.native;
    const chunk = this.chunks[c];
    if (!info || !chunk) return false;
    e.asked = true;
    const index = info.chunks.findIndex((x) => x.start === chunk.start);
    const entry = e;
    void (async () => {
      const [{ readChunkColumn }, { coreEndpoint }] = await Promise.all([import('../../data/native/build'), import('../../data/native/core')]);
      const got = await readChunkColumn(await coreEndpoint(), info, index, this.coreName(column));
      if (this.dataset !== ds || this.coreColumns.get(key) !== entry) {
        got?.done();
        return;
      }
      if (got) entry.got = got;
      else entry.failed = true;
    })().catch(() => {
      entry.failed = true;
    });
    return false;
  }

  /** Each row's bearing, or null; see `Renderer.setDirections`. */
  setDirections(angles: Uint8Array | null): void {
    this.dropChunkBindGroups();
    for (const c of this.chunks) {
      if (c.dirs) {
        c.dirs.destroy();
        this.gpuBytesUsed -= align4(c.rows);
      }
      c.dirs = null;
    }
    this.dropDirJobs();
    // Bearings are the page's rows: none while the chunks hold the core's (`fullNative`).
    this.dirAngles = angles && this.dataset && !this.fullNative && angles.length === this.dataset.count ? angles : null;
  }

  private dirAngles: Uint8Array | null = null;
  private dirUploads = 0;
  private dirField: GpuDirField | null = null;

  /** This chunk's bearings, uploaded now if the frame still has room for them. */
  private chunkDirs(chunk: GpuChunk): GPUBuffer | null {
    if (chunk.dirs || !this.dirAngles) return chunk.dirs;
    // A slice a frame, so bearings arriving for a large load never cost a frame.
    const SLICE = 1 << 19;
    if (this.dirUploads >= SLICE) return null;
    const bytes = align4(Math.max(4, chunk.rows));
    let job = this.dirJobs.get(chunk);
    if (!job) {
      job = {
        buf: this.device.createBuffer({ label: `chunk ${chunk.start} bearings`, size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }),
        done: 0,
      };
      this.dirJobs.set(chunk, job);
      this.gpuBytesUsed += bytes;
    }
    const band = Math.min(SLICE, bytes - job.done);
    const data = new Uint8Array(band).fill(255);
    data.set(this.dirAngles.subarray(chunk.start + job.done, chunk.start + Math.min(chunk.rows, job.done + band)));
    this.device.queue.writeBuffer(job.buf, job.done, data as unknown as BufferSource);
    job.done += band;
    this.dirUploads += band;
    if (job.done < bytes) return null;
    this.dirJobs.delete(chunk);
    chunk.dirs = job.buf;
    // The heat drawn meanwhile took this chunk's rows as discs: start it over.
    this.dataGeneration++;
    return chunk.dirs;
  }

  /** Bearing buffers still arriving, and how far. */
  private dirJobs = new Map<GpuChunk, { buf: GPUBuffer; done: number }>();

  private dropDirJobs(): void {
    for (const [c, j] of this.dirJobs) {
      j.buf.destroy();
      this.gpuBytesUsed -= align4(Math.max(4, c.rows));
    }
    this.dirJobs.clear();
  }

  setLines(lines: LineData | null): void {
    // The routes of a dataset still going up behind the drawn one: theirs once it takes over; the drawn routes stay.
    if (this.staged) {
      this.staged.lines = lines;
      return;
    }
    // Cached bind groups hold the buffers about to be destroyed.
    this.dropChunkBindGroups();
    for (const c of this.chunks) {
      if (c.lineStarts) {
        c.lineStarts.destroy();
        this.gpuBytesUsed -= c.rows * 12;
      }
      c.lineStarts = null;
    }
    const dataset = this.dataset;
    // Routes are the page's rows: none while the chunks hold the core's (`fullNative`).
    if (!lines || !dataset || this.fullNative || lines.flags.length !== dataset.count) {
      this.lines = null;
      return;
    }
    this.lines = lines;
    for (const c of this.chunks) {
      if (c.evicted) continue;
      // Three u32 per row: x | y<<16, z | flags<<16, the segment's seconds.
      const packed = packLineStarts(dataset, lines, c.start, c.rows, 3);
      c.lineStarts = this.makeBuffer(packed, GPUBufferUsage.STORAGE, `chunk ${c.start} line starts`);
      this.gpuBytesUsed += c.rows * 12;
    }
  }

  /** Chunks still on their way to the GPU, in order. */
  private pendingChunks: PendingChunk[] = [];
  /** Bumped when a dataset is set and as each of its chunks lands, so the engine redraws with it. */
  dataGeneration = 0;
  private packScratch = new Uint32Array(0);
  private timeScratch = new Uint32Array(0);

  /** Skip the upload for a frame: set on the frame a dataset arrives. */
  private uploadIdle = false;

  /** Whether some of the dataset is still on its way to the GPU. */
  get dataPending(): boolean {
    return this.pendingChunks.length > 0;
  }

  /**
   * Pack and write the dataset a slice at a time, for a few milliseconds a frame.
   *
   * A chunk's bounds are read first, since its positions are quantised against
   * them, then it is packed and written in slices. It is drawn once all of it is
   * there; the chunks before it draw meanwhile. Done in one call on the frame the
   * dataset arrived, the same work was a stall that grew with the row count: two
   * seconds without a frame for 100 million rows.
   */
  private flushDataUpload(): void {
    if (this.staged) {
      this.flushStaged();
      return;
    }
    this.uploadChunks();
  }

  /**
   * The staged dataset's chunks go up as any dataset's do (the same packing, the same few milliseconds a frame),
   * landing beside the drawn ones; when the last has landed it takes over.
   */
  private flushStaged(): void {
    const s = this.staged!;
    const drawn = { chunks: this.chunks, pending: this.pendingChunks, dataset: this.dataset, lines: this.lines, bytes: this.gpuBytesUsed, idle: this.uploadIdle, gen: this.dataGeneration };
    this.chunks = s.landed;
    this.pendingChunks = s.pending;
    this.dataset = s.dataset;
    this.lines = null;
    this.uploadIdle = false;
    try {
      this.uploadChunks();
    } finally {
      s.landed = this.chunks;
      s.pending = this.pendingChunks;
      this.chunks = drawn.chunks;
      this.pendingChunks = drawn.pending;
      this.dataset = drawn.dataset;
      this.lines = drawn.lines;
      this.gpuBytesUsed = drawn.bytes;
      this.uploadIdle = drawn.idle;
      this.dataGeneration = drawn.gen;
    }
    if (s.pending.length > 0) return;
    // All there: the new chunks in, the old ones gone, in this one frame.
    this.staged = null;
    this.teardownData();
    this.uploadIdle = false;
    this.dataset = s.dataset;
    this.chunks = s.landed;
    this.residentRows = s.residentRows;
    this.gpuBytesUsed = s.bytes;
    this.dataGeneration++;
    if (s.lines !== undefined) this.setLines(s.lines);
  }

  private uploadChunks(): void {
    const ds = this.dataset;
    if (!ds || this.pendingChunks.length === 0) return;
    if (this.uploadIdle) {
      this.uploadIdle = false;
      return;
    }
    const { px, py, pz, teamId } = ds;
    const until = performance.now() + DATA_UPLOAD_MS;
    this.askNative(ds);
    while (this.pendingChunks.length > 0 && performance.now() < until) {
      const j = this.pendingChunks[0];
      if (j.native && !j.native.failed) {
        if (!this.writeNative(ds, j, until)) break;
        continue;
      }
      if (this.fullNative) {
        // A chunk of the core's rows that could not be read: the page has no rows to pack it from.
        this.pendingChunks.shift();
        this.residentRows -= j.rows;
        this.droppedRows += j.rows;
        continue;
      }
      const end = j.start + j.rows;
      const stop = Math.min(end, j.cursor + DATA_SLICE_ROWS);
      if (!j.packing) {
        const mn = j.min;
        const mx = j.max;
        for (let i = j.cursor; i < stop; i++) {
          const x = px[i];
          const y = py[i];
          const z = pz[i];
          if (x < mn[0]) mn[0] = x;
          if (x > mx[0]) mx[0] = x;
          if (y < mn[1]) mn[1] = y;
          if (y > mx[1]) mx[1] = y;
          if (z < mn[2]) mn[2] = z;
          if (z > mx[2]) mx[2] = z;
        }
        j.cursor = stop;
        if (stop >= end) {
          j.packing = true;
          j.cursor = j.start;
          j.positions = this.device.createBuffer({
            label: `chunk ${j.start} pos`,
            size: Math.max(4, j.rows * 8),
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
          });
          if (j.hasTime) {
            j.times = this.device.createBuffer({
              label: `chunk ${j.start} time`,
              size: Math.max(4, j.rows * 4),
              usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
            });
          }
        }
        continue;
      }
      // Two u32 per row: x | y<<16, then z | team<<16.
      const n = stop - j.cursor;
      if (this.packScratch.length < DATA_SLICE_ROWS * 2) this.packScratch = new Uint32Array(DATA_SLICE_ROWS * 2);
      const packed = this.packScratch;
      const sx = 65535 / Math.max(1e-6, j.max[0] - j.min[0]);
      const sy = 65535 / Math.max(1e-6, j.max[1] - j.min[1]);
      const sz = 65535 / Math.max(1e-6, j.max[2] - j.min[2]);
      const [x0, y0, z0] = j.min;
      for (let i = 0; i < n; i++) {
        const r = j.cursor + i;
        packed[i * 2] = clampU16((px[r] - x0) * sx) | (clampU16((py[r] - y0) * sy) << 16);
        packed[i * 2 + 1] = clampU16((pz[r] - z0) * sz) | ((teamId ? teamId[r] : 0) << 16);
      }
      this.device.queue.writeBuffer(j.positions!, (j.cursor - j.start) * 8, packed as unknown as BufferSource, 0, n * 2);
      if (j.times && ds.time && ds.lifetime) {
        const q = this.timeQuantum(ds, j.start, j.rows);
        if (this.timeScratch.length < DATA_SLICE_ROWS) this.timeScratch = new Uint32Array(DATA_SLICE_ROWS);
        const tl = this.timeScratch;
        for (let i = 0; i < n; i++) {
          const r = j.cursor + i;
          const t = clampU16((ds.time[r] - q.timeMin) * q.invTime);
          const life = ds.lifetime[r];
          const l = life < 0 ? 65535 : Math.min(65534, clampU16(life * q.invLife));
          tl[i] = t | (l << 16);
        }
        this.device.queue.writeBuffer(j.times, (j.cursor - j.start) * 4, tl as unknown as BufferSource, 0, n);
      }
      j.cursor = stop;
      if (stop >= end) {
        this.pendingChunks.shift();
        this.chunks.push(this.landChunk(ds, j));
        this.dataGeneration++;
      }
    }
  }

  /** Asks the core for the next few packed chunks, so their bytes are there when their turn comes. */
  private askNative(ds: Dataset): void {
    const info = ds.native;
    if (!info) return;
    let ahead = 0;
    for (const j of this.pendingChunks) {
      if (!j.native || j.native.failed) continue;
      if (++ahead > NATIVE_AHEAD) return;
      const n = j.native;
      if (n.asked) continue;
      n.asked = true;
      const index = info.chunks.indexOf(n.chunk);
      void (async () => {
        const [{ readChunk, coreTeamMap }, { coreEndpoint }] = await Promise.all([import('../../data/native/build'), import('../../data/native/core')]);
        const core = await coreEndpoint();
        // Groups as the page shows them (its sides lined up), not the data's own.
        const teamMap = await coreTeamMap(ds);
        const pos = await readChunk(core, info, index, 'positions', teamMap);
        const times = j.hasTime ? await readChunk(core, info, index, 'times') : null;
        // A dataset set meanwhile has dropped this chunk: its bytes go straight back.
        if (!this.pendingChunks.includes(j)) {
          pos.done();
          times?.done();
          return;
        }
        n.positions = pos;
        n.times = times;
      })().catch((err) => {
        // Packed here instead, from the page's rows, as any chunk the core did not pack.
        console.warn(`[3dheat native] chunk ${index} packed in the page: ${err instanceof Error ? err.message : String(err)}`);
        n.failed = true;
      });
    }
  }

  /**
   * Writes slices of a chunk the core packed until `until`. Returns false when
   * its bytes have not arrived yet: the frame goes on without it.
   */
  private writeNative(ds: Dataset, j: PendingChunk, until: number): boolean {
    const n = j.native!;
    if (!n.positions || (j.hasTime && !n.times)) return false;
    const posBytes = j.rows * 8;
    const timeBytes = j.hasTime ? j.rows * 4 : 0;
    if (!j.positions) {
      j.positions = this.device.createBuffer({ label: `chunk ${j.start} pos`, size: Math.max(4, posBytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      if (j.hasTime) j.times = this.device.createBuffer({ label: `chunk ${j.start} time`, size: Math.max(4, timeBytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      return true;
    }
    const total = posBytes + timeBytes;
    while (n.written < total && performance.now() < until) {
      const at = n.written;
      if (at < posBytes) {
        const len = Math.min(NATIVE_SLICE_BYTES, posBytes - at);
        const w = n.positions.words;
        this.device.queue.writeBuffer(j.positions, at, w.buffer, w.byteOffset + at, len);
        n.written += len;
      } else {
        const off = at - posBytes;
        const len = Math.min(NATIVE_SLICE_BYTES, timeBytes - off);
        const w = n.times!.words;
        this.device.queue.writeBuffer(j.times!, off, w.buffer, w.byteOffset + off, len);
        n.written += len;
      }
    }
    if (n.written < total) return true;
    // On the GPU: the CPU bytes go back now, not when collected.
    n.positions.done();
    n.times?.done();
    n.positions = null;
    n.times = null;
    const c = n.chunk;
    j.min = [c.aabbMin[0], c.aabbMin[1], c.aabbMin[2]];
    j.max = [c.aabbMin[0] + c.aabbSize[0], c.aabbMin[1] + c.aabbSize[1], c.aabbMin[2] + c.aabbSize[2]];
    this.pendingChunks.shift();
    const landed = this.landChunk(ds, j);
    // The core's own quanta, exactly as it packed with them.
    landed.aabbSize = [c.aabbSize[0], c.aabbSize[1], c.aabbSize[2]];
    if (j.times) {
      landed.timeMin = c.timeMin;
      landed.timeScale = c.timeScale;
      landed.lifeScale = c.lifeScale;
    }
    this.chunks.push(landed);
    this.dataGeneration++;
    return true;
  }

  /** How a chunk's times and lifetimes are quantised: from its first and last row. */
  private timeQuantum(ds: Dataset, start: number, rows: number) {
    const timeMin = ds.time![start];
    const span = Math.max(1e-6, ds.time![start + rows - 1] - timeMin);
    const lifeCap = Math.max(1e-6, ds.maxLifetimeGap);
    return { timeMin, span, lifeCap, invTime: 65535 / span, invLife: 65534 / lifeCap };
  }

  /** A chunk whose rows have all arrived, as the passes draw it. */
  private landChunk(ds: Dataset, j: PendingChunk): GpuChunk {
    const sizeX = Math.max(1e-6, j.max[0] - j.min[0]);
    const sizeY = Math.max(1e-6, j.max[1] - j.min[1]);
    const sizeZ = Math.max(1e-6, j.max[2] - j.min[2]);
    let timeMin = 0;
    let timeScale = 1;
    let lifeScale = 1;
    if (j.times && ds.time && ds.lifetime) {
      const q = this.timeQuantum(ds, j.start, j.rows);
      timeMin = q.timeMin;
      timeScale = q.span / 65535;
      lifeScale = q.lifeCap / 65534;
    }
    const chunk: GpuChunk = {
      positions: j.positions!,
      start: j.start,
      lineStarts: null,
      times: j.times,
      dirs: null,
      rows: j.rows,
      aabbMin: [j.min[0], j.min[1], j.min[2]],
      aabbSize: [sizeX, sizeY, sizeZ],
      timeMin,
      timeScale,
      lifeScale,
      filterValues: null,
      passBits: null,
      passKeys: [],
      filterKey: '',
      filterSlots: 0,
      splitSlot: -1,
      weightSlot: -1,
      drawnFrame: this.drawFrame,
      evicted: false,
    };
    // Routes set while it was on its way get their starts now.
    if (this.lines) {
      chunk.lineStarts = this.makeBuffer(packLineStarts(ds, this.lines, chunk.start, chunk.rows, 3), GPUBufferUsage.STORAGE, `chunk ${chunk.start} line starts`);
      this.gpuBytesUsed += chunk.rows * 12;
    }
    return chunk;
  }

  /**
   * Pack the active filter columns for one chunk into a single storage buffer.
   *
   * Returns the number of slots that actually resolved to a real column; the
   * caller switches off any slot beyond that rather than letting it read
   * whatever happens to be at that offset.
   */
  /**
   * Pack the per-row values this chunk needs into one storage buffer.
   *
   * One buffer rather than one per column because the vertex stage is limited to
   * eight storage bindings and this pass already uses six. The difference split's
   * column rides along in the slot after the filters, and its index is reported
   * back rather than fixed, because a filter naming a column the dataset does not
   * have resolves to nothing and would otherwise shift the split's slot.
   */
  private ensureFilterValues(
    chunkIndex: number,
    filters: ActiveFilter[],
    splitColumn: string | null,
    weightColumn: string | null = null,
  ): { slots: number; splitSlot: number } {
    // The sums' cells: their weights in slot 0, never a split's column (a split by column keeps the rows).
    if (chunkIndex === PRESUM_CHUNK) return { slots: 1, splitSlot: -1 };
    const chunk = this.chunks[chunkIndex];
    const ds = this.dataset;
    if (!chunk || !ds) return { slots: 0, splitSlot: -1 };
    // The split's and the weight's columns are the page's rows: not while the chunks hold the core's.
    if (this.fullNative) return { slots: 0, splitSlot: -1 };

    const columns = filters.map((f) => f.column);
    const key = `${columns.join('|')}#${splitColumn ?? ''}#${weightColumn ?? ''}`;
    if (chunk.filterKey === key) {
      return { slots: chunk.filterSlots, splitSlot: chunk.splitSlot };
    }

    chunk.filterKey = key;
    chunk.filterSlots = 0;
    chunk.splitSlot = -1;
    chunk.weightSlot = -1;

    // A retained column, or the person ids for the person filter's slot.
    const resolved = columns
      .map((name) => filterColumnData(ds, name))
      .filter((a): a is NonNullable<typeof a> => !!a);
    const filterCount = resolved.length;
    const splitData = splitColumn ? filterColumnData(ds, splitColumn) : null;
    // Appended even when it duplicates a filtered column: one extra column is
    // cheaper than making the slot mapping depend on which columns coincide.
    if (splitData) resolved.push(splitData);
    // The value weight after it, the same way.
    const weightData = weightColumn ? filterColumnData(ds, weightColumn) : null;
    const weightSlot = weightData ? resolved.length : -1;
    if (weightData) resolved.push(weightData);
    // The same size as the old values: written over them, with no new buffer or bind group.
    const old = chunk.filterValues;
    const bytes = resolved.length * chunk.rows * 4;
    const reuse = old && old.size === Math.max(4, align4(bytes));
    if (old && !reuse) {
      // Same hazard as setDataset: a cached bind group still points at this.
      this.dropChunkBindGroups();
      this.gpuBytesUsed -= old.size;
      old.destroy();
      chunk.filterValues = null;
    }
    if (resolved.length === 0) return { slots: 0, splitSlot: -1 };

    const cost = reuse ? 0 : bytes;
    if (this.gpuBytesUsed + cost > this.gpuBudgetBytes) {
      // Not remembered as this chunk's answer: the budget may have room next
      // frame (a level freed, another chunk's values shrunk), and a cached
      // failure kept the split's column off this chunk for good.
      chunk.filterKey = '';
      return { slots: 0, splitSlot: -1 };
    }

    const start = chunkIndex * CHUNK_ROWS;
    const packed = new Float32Array(resolved.length * chunk.rows);
    resolved.forEach((data, slot) => {
      const base = slot * chunk.rows;
      for (let i = 0; i < chunk.rows; i++) packed[base + i] = data[start + i];
    });
    if (reuse && old) this.device.queue.writeBuffer(old, 0, packed as unknown as BufferSource);
    else chunk.filterValues = this.makeBuffer(packed, GPUBufferUsage.STORAGE, 'filter values');
    this.gpuBytesUsed += cost;
    chunk.filterSlots = filterCount;
    chunk.splitSlot = splitData ? filterCount : -1;
    chunk.weightSlot = weightSlot;
    return { slots: filterCount, splitSlot: chunk.splitSlot };
  }

  setLevel(level: Level | null): void {
    this.dropLevelIndices();
    this.dropLevelJobs();
    this.mapTexture?.destroy();
    this.mapTexture = null;
    // Invalidate any cached bind group that held a view of the old map.
    this.mapTextureId++;
    this.atlasToken++;
    for (const m of this.levelMeshes) this.freeMesh(m);
    this.levelMeshes = [];
    this.levelSlabs = null;
    this.levelOwnBytes = 0;
    // The plants: their shapes and their trees a slice a frame (`GpuPlants.pump`).
    const plants = level?.kind === 'model' ? (level.plants ?? null) : null;
    if (plants || this.plants) (this.plants ??= new GpuPlants(this.device, SCENE_FORMAT, DEPTH_FORMAT, GPU_DEPTH_TEST, alphaBlend())).set(plants);
    if (!level) return;

    if (level.kind === 'image') {
      const tex = this.device.createTexture({
        label: 'map',
        size: [level.width, level.height],
        format: 'rgba8unorm',
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.device.queue.copyExternalImageToTexture(
        { source: level.bitmap },
        { texture: tex },
        [level.width, level.height],
      );
      this.mapTexture = tex;
      this.levelOwnBytes = level.width * level.height * 4;
      return;
    }

    const src: MeshSource = {
      vertices: level.vertices,
      colours: level.colours,
      uvs: level.uvs,
      indices: level.indices,
      // Structure arrays are optional: a level may have no buildings, or come
      // from a library entry saved before the split existed.
      structureIndices: level.structureIndices ?? EMPTY_INDICES,
      structureGlass: level.structureGlass,
      structureEdges: level.structureEdges ?? EMPTY_INDICES,
      waterIndices: level.waterIndices ?? EMPTY_INDICES,
      uvTiles: level.uvs && level.tileRects ? level.uvTiles : null,
      tileRects: level.tileRects,
      uvBlend: level.uvs && level.tileRects && level.uvTiles ? level.uvBlend : null,
    };
    // Its buffers made over frames (`stepLevelJobs`), then the meshes are the level's: one, or a big level's slabs.
    // The level's own UVs or a placed kind's shapes (their images packed into the same atlas: `levelAtlas`).
    const atlas = levelAtlas(level);
    const surface = atlas && level.surface ? level.surface : null;
    // A tiled terrain's placed objects: small slabs, each with its box, culled by view and reach (`meshesInView`).
    this.levelCull = !!level.cullStructures;
    const plan = slabPlan(src, this.levelCull ? CULL_SLAB_BYTES : SLAB_BYTES);
    this.levelJobs.push({ kind: 'build', made: [], steps: plan ? this.slabLevelSteps(src, plan, atlas, surface) : this.wholeLevelSteps(src, atlas, surface) });
    this.stepLevelJobs();
  }

  /** A level that fits in one buffer each: one mesh. */
  private *wholeLevelSteps(src: MeshSource, atlas: Blob | null, surface: Blob | null): Generator<GPUBuffer | null | void, void, void> {
    const mesh = yield* this.meshSteps(src, null, false, 'level');
    this.putLevel([mesh], atlas, surface);
  }

  /**
   * A big level in slabs of at most `SLAB_BYTES` a buffer (levelSlabs.ts): the browser's GPU process spent
   * 70-120 ms of a frame on each near-gigabyte buffer, ~110 MB ones made one a frame stayed under 21 ms. The
   * slabs' vertices first (views of the level's arrays, uploading meanwhile), then the index sets cut a slice at
   * a time, each slab's index buffers, and the spill of the triangles across slabs. The structure edges are cut
   * when the wire is first shown (`cutLevelEdges`).
   */
  private *slabLevelSteps(src: MeshSource, plan: SlabPlan, atlas: Blob | null, surface: Blob | null): Generator<GPUBuffer | null | void, void, void> {
    const verts: MeshVertices[] = [];
    for (let k = 0; k < plan.count; k++) verts.push(yield* this.vertexSteps(slabVertices(src, plan, k), `level ${k}`));
    const cut = yield* splitLevel(src, plan, { ground: src.indices, structure: src.structureIndices, edges: EMPTY_INDICES, water: src.waterIndices });
    // The glass at the end of the structures stays at the end of each slab's (`glassCounts`).
    const glass = glassCounts(src.structureIndices, src.structureGlass ?? 0, plan);
    const meshes: GpuMesh[] = [];
    for (let k = 0; k < plan.count; k++) {
      const m = yield* this.indexSteps(verts[k], { ...cut.slabs[k], structureGlass: glass[k] }, this.levelCull ? slabBounds(src.vertices, plan, k) : null, false, `level ${k}`);
      m.slab = k;
      // Not kept: the slab's ground wire is cut from the level's ground in the edge worker when asked for.
      m.groundIndices = EMPTY_INDICES;
      m.groundRange = { global: src.indices, lo: k * plan.slabVerts, hi: Math.min(plan.vertexCount, (k + 1) * plan.slabVerts) };
      meshes.push(m);
    }
    if (cut.spill) {
      const spill = yield* this.meshSteps({ ...cut.spill, structureGlass: glass[plan.count] }, null, false, 'level spill');
      spill.slab = -1;
      meshes.push(spill);
    }
    this.levelSlabs = { src, plan, water: cut.water, edges: src.structureEdges.length ? src.structureEdges : null };
    this.putLevel(meshes, atlas, surface);
  }

  /**
   * The level drawn with other textures (`LevelTextureUploader`): its atlas and surface atlas made beside the ones
   * drawn, a slice a frame, then put on every mesh together with the tiles' new places, the old ones let go.
   */
  setLevelTextures(level: ModelLevel): void {
    const atlas = levelAtlas(level);
    if (!atlas || this.levelMeshes.length === 0) return this.setLevel(level);
    this.atlasToken++;
    const token = this.atlasToken;
    const surface = level.surface ?? null;
    const got: { atlas?: [GPUTexture, number]; surface?: [GPUTexture, number] } = {};
    const swap = () => {
      if (token !== this.atlasToken || !got.atlas || (surface && !got.surface)) return;
      const meshes = this.levelMeshes;
      const old = new Set<GPUTexture>();
      let gone = 0;
      for (const m of meshes) {
        for (const t of [m.texture, m.surface]) {
          if (!t || old.has(t)) continue;
          old.add(t);
          gone += textureBytes(t.width, t.height, t.mipLevelCount > 1);
        }
        if (m.tileTable && level.tileRects) {
          const rects = level.tileRects;
          if (m.tileTable.size === rects.byteLength) this.device.queue.writeBuffer(m.tileTable, 0, rects.buffer, rects.byteOffset, rects.byteLength);
          else {
            m.bytes -= m.tileTable.size;
            m.tileTable.destroy();
            m.tileTable = this.makeBuffer(rects, GPUBufferUsage.STORAGE, 'level tile table');
            m.bytes += m.tileTable.size;
          }
        }
        m.texture = got.atlas[0];
        m.textureLevels = null;
        m.surface = got.surface?.[0] ?? null;
        m.atlasGroups.clear();
      }
      this.plants?.retile(level.plants);
      const now = got.atlas[1] + (got.surface?.[1] ?? 0);
      meshes[0].bytes += now - Math.min(gone, meshes[0].bytes);
      this.levelOwnBytes += now - Math.min(gone, this.levelOwnBytes);
      // Let go after this frame's commands, which may still name them.
      void this.device.queue.onSubmittedWorkDone().then(() => {
        for (const t of old) t.destroy();
      });
    };
    this.loadAtlas(atlas, (t, b) => {
      got.atlas = [t, b];
      swap();
    });
    if (surface)
      this.loadSurface(surface, (t, b) => {
        got.surface = [t, b];
        swap();
      });
  }

  /** The level's meshes made: drawn once their buffers are up, the atlas and the surface atlas on their way. */
  private putLevel(meshes: GpuMesh[], atlas: Blob | null, surface: Blob | null): void {
    this.levelMeshes = meshes;
    this.levelOwnBytes = meshes.reduce((a, m) => a + m.bytes, 0);
    if (atlas) this.loadAtlas(atlas);
    if (surface) this.loadSurface(surface);
  }

  /**
   * The level's structure edges cut into its slabs, the first time the wire is shown: each slab's buffer made,
   * one a step, and a mesh of the edges across slabs.
   */
  private cutLevelEdges(): void {
    const sl = this.levelSlabs;
    if (!sl?.edges || this.levelJobs.some((j) => j.kind === 'edges')) return;
    this.levelJobs.push({ kind: 'edges', made: [], steps: this.edgeSteps(sl, sl.edges) });
  }

  private *edgeSteps(sl: LevelSlabs, edges: Uint32Array): Generator<GPUBuffer | null | void, void, void> {
    const cut = yield* splitEdges(sl.src, sl.plan, edges);
    for (const m of this.levelMeshes) {
      if (m.slab === undefined || m.slab < 0) continue;
      const e = cut.slabs[m.slab];
      if (!e.length) continue;
      const b = this.makeBuffer(e, GPUBufferUsage.INDEX, `level ${m.slab} structure edges`, true);
      m.wireBuffer = b;
      m.wireSource = null;
      m.wireCount = e.length;
      m.bytes += e.byteLength;
      this.levelOwnBytes += e.byteLength;
      yield b;
    }
    if (cut.spill) {
      const spill = yield* this.meshSteps(cut.spill, null, false, 'level edge spill');
      spill.late = true;
      spill.texture = this.levelMeshes[0]?.texture ?? null;
      spill.surface = this.levelMeshes[0]?.surface ?? null;
      this.levelOwnBytes += spill.bytes;
      this.levelMeshes.push(spill);
    }
    sl.edges = null;
  }

  /** A slabbed level (levelSlabs.ts): its arrays and cut, for a new simplification and the edges; null otherwise. */
  private levelSlabs: LevelSlabs | null = null;

  /** Work on the level spread over frames, first first (`stepLevelJobs`). */
  private levelJobs: LevelJob[] = [];

  /**
   * The level's work for this frame: buffers made up to `BUILD_BYTES_PER_FRAME` (one at least), slices of cutting
   * up to `LEVEL_WORK_MS`.
   */
  private stepLevelJobs(): void {
    let bytes = 0;
    const until = performance.now() + LEVEL_WORK_MS;
    while (this.levelJobs.length > 0) {
      const job = this.levelJobs[0];
      const r = job.steps.next();
      if (r.done) {
        this.levelJobs.shift();
        continue;
      }
      if (r.value) {
        job.made.push(r.value);
        bytes += r.value.size;
      }
      if (bytes >= BUILD_BYTES_PER_FRAME || performance.now() > until) return;
    }
  }

  /** Level work given up half done (all, or of one kind): the buffers it made let go. */
  private dropLevelJobs(kind?: LevelJob['kind']): void {
    this.levelJobs = this.levelJobs.filter((j) => {
      if (kind && j.kind !== kind) return true;
      for (const buf of j.made) {
        this.uploading.delete(buf);
        buf.destroy();
      }
      return false;
    });
  }

  /**
   * Upload one mesh: the level's, or a world tile's.
   *
   * One vertex buffer, up to four index buffers: ground triangles, structure
   * triangles, structure edges, water. Sharing vertices is what keeps the memory
   * the decimation saved.
   */
  private uploadMesh(src: MeshSource, bounds: Bounds | null, tile: boolean, label: string): GpuMesh {
    const steps = this.meshSteps(src, bounds, tile, label);
    for (;;) {
      const r = steps.next();
      if (r.done) return r.value;
    }
  }

  /** `uploadMesh` a buffer at a time: each yielded as it is made (`stepLevelJobs` spreads a level's over frames). */
  private *meshSteps(src: MeshSource, bounds: Bounds | null, tile: boolean, label: string): Generator<GPUBuffer | null, GpuMesh, void> {
    const v = yield* this.vertexSteps(src, label);
    return yield* this.indexSteps(v, src, bounds, tile, label);
  }

  /** A mesh's per-vertex buffers, each yielded as it is made (`meshSteps`; a slabbed level's before its cut). */
  private *vertexSteps(src: MeshVertexSource, label: string): Generator<GPUBuffer | null, MeshVertices, void> {
    const vertexBuffer = this.makeBuffer(src.vertices, GPUBufferUsage.VERTEX, `${label} verts`, true);
    yield vertexBuffer;
    // Interleaved position+normal is 24 bytes; colour rides in its own buffer.
    const vertexCount = src.vertices.length / 6;
    // A mesh without colours or UVs binds the stand-in in their place and the shader reads white and -1
    // (`backed`): buffers of them were 740 MB on a 37M-vertex theatre, uploaded for nothing. The stand-in keeps
    // the pipeline's vertex layout the same, so there is one mesh shader rather than two, and no location is
    // left unbound (a validation error here, not the driver-dependent garbage it would be in WebGL).
    const hasColours = !!src.colours && src.colours.length >= vertexCount * 3;
    const colourBuffer = hasColours ? this.makeBuffer(src.colours!, GPUBufferUsage.VERTEX, `${label} colours`, true) : this.standIn();
    if (hasColours) yield colourBuffer;
    const hasUvs = !!src.uvs && src.uvs.length >= vertexCount * 2;
    const uvBuffer = hasUvs ? this.makeBuffer(src.uvs!, GPUBufferUsage.VERTEX, `${label} uvs`, true) : this.standIn();
    if (hasUvs) yield uvBuffer;
    // Per-vertex tile numbers as uint32 - a vertex attribute here is at least
    // four bytes wide - and the tiles' rectangles as a storage buffer the vertex
    // shader reads by number (see ATLAS_WGSL). A mesh with no repeating texture
    // binds the stand-in (read as tile 0) and the one-entry placeholder table.
    let tileBuffer: GPUBuffer;
    let tileTable: GPUBuffer | null = null;
    const hasTiles = !!src.uvTiles && src.uvTiles.length >= vertexCount && !!src.tileRects;
    if (hasTiles) {
      tileBuffer = this.makeWidenedBuffer(src.uvTiles!, vertexCount, GPUBufferUsage.VERTEX, `${label} tiles`);
      yield tileBuffer;
      tileTable = this.makeBuffer(src.tileRects!, GPUBufferUsage.STORAGE, `${label} tile table`);
      yield tileTable;
    } else tileBuffer = this.standIn();
    // Painted ground's layer weights, only with the tiles that name its blend sets.
    const hasBlend = hasTiles && !!src.uvBlend && src.uvBlend.length >= vertexCount;
    const blendBuffer = hasBlend ? this.makeBuffer(src.uvBlend!.subarray(0, vertexCount), GPUBufferUsage.VERTEX, `${label} layer weights`, true) : this.standIn();
    if (hasBlend) yield blendBuffer;
    const bytes = src.vertices.byteLength + (hasColours ? colourBuffer.size : 0) + (hasUvs ? uvBuffer.size : 0) + (hasTiles ? tileBuffer.size : 0) + (tileTable ? tileTable.size : 0) + (hasBlend ? blendBuffer.size : 0);
    return { vertexBuffer, colourBuffer, uvBuffer, tileBuffer, blendBuffer, tileTable, backed: [hasColours, hasUvs, hasTiles, hasBlend], bytes };
  }

  /** A mesh's index buffers on its vertex buffers (`vertexSteps`), then the mesh. */
  private *indexSteps(v: MeshVertices, src: MeshSource<IndexList>, bounds: Bounds | null, tile: boolean, label: string): Generator<GPUBuffer | null, GpuMesh, void> {
    const index = (data: IndexList, what: string) =>
      data.length > 0 ? this.makeBuffer(data, GPUBufferUsage.INDEX, `${label} ${what}`, true) : null;
    const lazyWire = !tile && src.structureEdges.byteLength > UPLOAD_SLICE_BYTES;
    const groundBuffer = index(src.indices, 'ground indices');
    yield groundBuffer;
    const structBuffer = index(src.structureIndices, 'structure indices');
    yield structBuffer;
    const wireBuffer = lazyWire ? null : index(src.structureEdges, 'structure edges');
    yield wireBuffer;
    const waterBuffer = index(src.waterIndices, 'water indices');
    yield waterBuffer;
    return {
      ...v,
      texture: null,
      textureLevels: null,
      surface: null,
      groundBuffer,
      structBuffer,
      // A big level's structure edges wait until the wire is shown (`ensureStructureWire`): off by default on
      // a dense level, and they were half a gigabyte of a 47M-triangle theatre's uploads.
      wireBuffer,
      wireSource: lazyWire ? src.structureEdges : null,
      waterBuffer,
      groundCount: src.indices.length,
      // The glass at the structures' end is drawn on its own, see-through (`drawLevelGlass`).
      structCount: solidStructureCount(src.structureIndices.length, src.structureGlass),
      glassCount: src.structureIndices.length - solidStructureCount(src.structureIndices.length, src.structureGlass),
      wireCount: src.structureEdges.length,
      waterCount: src.waterIndices.length,
      groundWireBuffer: null,
      groundWireCount: 0,
      groundIndices: src.indices instanceof SlabRuns ? EMPTY_INDICES : src.indices,
      bytes: v.bytes + src.indices.byteLength + src.structureIndices.byteLength + (lazyWire ? 0 : src.structureEdges.byteLength) + src.waterIndices.byteLength,
      bounds,
      tile,
      atlasGroups: new Map(),
      freed: false,
    };
  }

  private freeMesh(mesh: GpuMesh): void {
    for (const b of [mesh.vertexBuffer, mesh.colourBuffer, mesh.uvBuffer, mesh.tileBuffer, mesh.blendBuffer, mesh.groundBuffer, mesh.structBuffer, mesh.wireBuffer, mesh.waterBuffer]) {
      if (b) this.uploading.delete(b);
    }
    for (const b of [
      mesh.vertexBuffer,
      mesh.backed[0] ? mesh.colourBuffer : null,
      mesh.backed[1] ? mesh.uvBuffer : null,
      mesh.backed[2] ? mesh.tileBuffer : null,
      mesh.backed[3] ? mesh.blendBuffer : null,
      mesh.tileTable,
      mesh.groundBuffer,
      mesh.structBuffer,
      mesh.wireBuffer,
      mesh.waterBuffer,
      mesh.groundWireBuffer,
    ]) {
      b?.destroy();
    }
    mesh.texture?.destroy();
    mesh.texture = null;
    mesh.textureLevels = null;
    mesh.surface?.destroy();
    mesh.surface = null;
    mesh.atlasGroups.clear();
    mesh.freed = true;
  }

  /**
   * The streamed world tiles to draw with a model level (src/world/tileSet).
   *
   * Uploads the tiles it has not seen and frees the ones that are gone, by id and
   * by object - a tile is never changed in place. Each is a small model level in
   * itself and goes through the same draw code as the level: see `frameMeshes`.
   */
  setWorldTiles(tiles: WorldTile[]): void {
    const { added, removed } = diffWorldTiles(this.tileSources, tiles);
    // New content under a known id: the old one goes at once.
    const kept = new Set(added.map((t) => t.id));
    for (const id of removed) {
      const mesh = this.tileMeshes.get(id);
      const tile = this.tileSources.get(id);
      if (mesh && tile) {
        // One not drawn yet covers nothing; any other stays until its replacements are there.
        if (this.tileSwap.isHidden(mesh) || kept.has(id)) this.freeTile(mesh);
        else this.tileSwap.retire(tile, mesh);
      }
      this.tileMeshes.delete(id);
      this.tileSources.delete(id);
    }
    // Queued, and made a few at a time between frames: a streaming burst of
    // tiles, each with its geometry and a full-size image copy, was a frame
    // lost whenever the view moved over new ground.
    for (const tile of added) {
      this.tileSources.set(tile.id, tile);
      const back = this.tileSwap.takeBack(tile);
      if (back) this.tileMeshes.set(tile.id, back);
      else this.tileQueue.push(tile);
    }
    this.settleTiles();
    if (this.tileMeshes.size === 0 && this.tileQueue.length === 0) this.tileBytes = 0;
  }

  private freeTile(mesh: GpuMesh): void {
    this.tileBytes -= mesh.bytes;
    this.freeMesh(mesh);
  }

  /** The old tiles whose replacements are all uploaded go, and those are drawn from now on. */
  private settleTiles(): void {
    const waiting = this.tileQueue.filter((t) => this.tileSources.get(t.id) === t && !this.tileMeshes.has(t.id));
    const made: Array<[WorldTile, GpuMesh]> = [];
    if (this.tileSwap.retired.size) for (const [id, m] of this.tileMeshes) made.push([this.tileSources.get(id)!, m]);
    for (const m of this.tileSwap.settle(waiting, made)) this.freeTile(m);
  }

  /** Tiles set but not yet made; see `flushTiles`. */
  private tileQueue: WorldTile[] = [];

  /** Make queued tiles for up to `TILE_UPLOAD_MS` a frame, at least one. */
  private flushTiles(): void {
    const until = performance.now() + TILE_UPLOAD_MS;
    let made = 0;
    let bytes = 0;
    while (this.tileQueue.length > 0 && (made === 0 || (performance.now() < until && bytes < TILE_UPLOAD_BYTES))) {
      const tile = this.tileQueue.shift()!;
      // Removed or replaced while it waited.
      if (this.tileSources.get(tile.id) !== tile || this.tileMeshes.has(tile.id)) continue;
      bytes += worldTileBufferBytes(tile);
      const mesh = this.uploadMesh(tile, tile.bounds, true, `tile ${tile.id}`);
      this.tileMeshes.set(tile.id, mesh);
      this.tileBytes += mesh.bytes;
      if (tile.image && tile.uvs) this.uploadTileImage(tile.image, mesh, tile.id);
      made++;
    }
    if (made) this.settleTiles();
  }

  /**
   * A tile's own imagery as a texture: its full size at once, its smaller mip
   * levels once the browser has scaled them.
   *
   * WebGPU has no generateMipmap, and the scaled levels come from
   * `createImageBitmap`, which is asynchronous - so the tile is drawn textured
   * from the first frame, through a view of the top level only, and the view
   * widens to the whole chain when the rest is filled in. One texture and one
   * full-size copy per tile: a second, mipmapped texture swapped in later
   * doubled the copies and allocations of a streaming burst, which is when
   * frames are already at their tightest. The bitmap belongs to the tile set
   * and is left open: the same tile may be uploaded again by a recreated
   * renderer.
   */
  private uploadTileImage(image: ImageBitmap, mesh: GpuMesh, id: string): void {
    const limit = this.device.limits.maxTextureDimension2D;
    // A closed bitmap reports 0 x 0, and copying it would fail validation; the
    // tile is then drawn untextured. One past the device's limit likewise.
    if (image.width < 1 || image.height < 1 || image.width > limit || image.height > limit) return;
    const mips = Math.floor(Math.log2(Math.max(image.width, image.height))) + 1;
    const texture = this.device.createTexture({
      label: `tile ${id} image`,
      size: [image.width, image.height],
      format: 'rgba8unorm',
      mipLevelCount: mips,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.copyExternalImageToTexture({ source: image }, { texture }, [image.width, image.height]);
    mesh.texture = texture;
    // Until the lower levels hold the picture, sampling them would read the
    // zeroes a new texture starts with: a tile seen from afar would turn black.
    mesh.textureLevels = 1;
    mesh.atlasGroups.clear();
    const bytes = textureBytes(image.width, image.height, mips > 1);
    mesh.bytes += bytes;
    this.tileBytes += bytes;
    if (mips < 2) return;

    void (async () => {
      const levels: ImageBitmap[] = [];
      let width = image.width;
      let height = image.height;
      try {
        for (let mip = 1; mip < mips; mip++) {
          width = Math.max(1, width >> 1);
          height = Math.max(1, height >> 1);
          levels.push(
            await createImageBitmap(image, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' }),
          );
          if (mesh.freed) return;
        }
        levels.forEach((level, i) => {
          this.device.queue.copyExternalImageToTexture(
            { source: level },
            { texture, mipLevel: i + 1 },
            [level.width, level.height],
          );
        });
        // The copies are queued ahead of any frame that uses the wider view,
        // so no draw ever samples a level before it is filled.
        mesh.textureLevels = null;
        mesh.atlasGroups.clear();
      } catch {
        // The top level stays: a tile without mips is still the right picture.
      } finally {
        for (const level of levels) level.close();
      }
    })();
  }

  /**
   * Decode the atlas and upload it with a full mip chain, when it is ready.
   *
   * WebGPU has no generateMipmap, and a blit pipeline for one texture is more
   * machinery than the problem needs: the browser's own image scaler builds each
   * level from the one above, and each is copied in as it comes. Asynchronous,
   * so the level appears at once and gains its texture a moment later.
   *
   * rgba8unorm rather than the sRGB format, for the same reason as in WebGL2:
   * the level's other colours reach the frame as they are, and decoding this
   * one to linear would draw it darker than its file.
   */
  private loadAtlas(atlas: Blob, made?: (texture: GPUTexture, bytes: number) => void): void {
    const token = this.atlasToken;
    const stale = () => token !== this.atlasToken || this.levelMeshes.length === 0;
    // On every one of the level's meshes (a big level's slabs share it), counted once; else to `made`.
    const put = made ?? ((texture: GPUTexture, bytes: number) => {
      for (const m of this.levelMeshes) {
        m.texture = texture;
        m.textureLevels = null;
        m.atlasGroups.clear();
      }
      this.levelMeshes[0].bytes += bytes;
      this.levelOwnBytes += bytes;
    });
    if (isRawAtlas(atlas)) {
      // Raw (`RAW_ATLAS_TYPE`): its levels made in the model worker, written a slice a frame.
      void readRawAtlas(atlas, this.device.limits.maxTextureDimension2D)
        .then((raw) => {
          if (!raw || stale()) return;
          const texture = this.device.createTexture({
            label: 'level atlas',
            size: [raw.width, raw.height],
            format: 'rgba8unorm',
            mipLevelCount: raw.levels.length,
            // Drawable too, only so the browser can clear each level on the card before the first slice is written
            // into it: otherwise it copies a level's worth of zeros over (256 MB for an 8k atlas, a 100 ms frame).
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
          });
          const bytes = raw.levels.reduce((a, l) => a + l.byteLength, 0);
          this.textureUploads.push({
            texture,
            levels: raw.levels,
            width: raw.width,
            height: raw.height,
            level: 0,
            row: 0,
            stale,
            done: () => put(texture, bytes),
          });
        })
        .catch(() => {
          // An atlas that will not read costs the texture, not the level.
        });
      return;
    }
    void (async () => {
      let level = await createImageBitmap(atlas, { imageOrientation: 'none' });
      const limit = this.device.limits.maxTextureDimension2D;
      if (level.width > limit || level.height > limit) {
        // A device below the default limit. Shrink rather than fail.
        const scale = limit / Math.max(level.width, level.height);
        const smaller = await createImageBitmap(level, {
          resizeWidth: Math.floor(level.width * scale),
          resizeHeight: Math.floor(level.height * scale),
          resizeQuality: 'high',
        });
        level.close();
        level = smaller;
      }
      if (stale()) {
        level.close();
        return;
      }
      // Only the levels the cell gutters protect; see ATLAS_MIP_LEVELS.
      const mips = Math.min(
        ATLAS_MIP_LEVELS,
        Math.floor(Math.log2(Math.max(level.width, level.height))) + 1,
      );
      const texture = this.device.createTexture({
        label: 'level atlas',
        size: [level.width, level.height],
        format: 'rgba8unorm',
        mipLevelCount: mips,
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
      let width = level.width;
      let height = level.height;
      let bytes = 0;
      for (let mip = 0; mip < mips; mip++) {
        if (stale()) {
          level.close();
          texture.destroy();
          return;
        }
        this.device.queue.copyExternalImageToTexture(
          { source: level },
          { texture, mipLevel: mip },
          [width, height],
        );
        bytes += width * height * 4;
        if (mip + 1 === mips) break;
        width = Math.max(1, width >> 1);
        height = Math.max(1, height >> 1);
        const next = await createImageBitmap(level, {
          resizeWidth: width,
          resizeHeight: height,
          resizeQuality: 'high',
        });
        level.close();
        level = next;
      }
      level.close();
      if (stale()) {
        texture.destroy();
        return;
      }
      put(texture, bytes);
    })().catch(() => {
      // An atlas that will not decode costs the texture, not the level.
    });
  }

  /**
   * The level's surface atlas (`ModelLevel.surface`, raw: its levels made in the model worker), written a slice a
   * frame as the colour atlas is; counted with the level's own memory.
   */
  private loadSurface(surface: Blob, made?: (texture: GPUTexture, bytes: number) => void): void {
    const token = this.atlasToken;
    const stale = () => token !== this.atlasToken || this.levelMeshes.length === 0;
    void readRawAtlas(surface, this.device.limits.maxTextureDimension2D)
      .then((raw) => {
        if (!raw || stale()) return;
        const texture = this.device.createTexture({
          label: 'level surface atlas',
          size: [raw.width, raw.height],
          format: 'rgba8unorm',
          mipLevelCount: raw.levels.length,
          // Drawable for the same reason as the colour atlas: cleared on the card, not by a level of zeros copied over.
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const bytes = raw.levels.reduce((a, l) => a + l.byteLength, 0);
        this.textureUploads.push({
          texture,
          levels: raw.levels,
          width: raw.width,
          height: raw.height,
          level: 0,
          row: 0,
          stale,
          done: () => {
            if (made) return made(texture, bytes);
            // On every one of the level's meshes (a big level's slabs share it), counted once.
            for (const m of this.levelMeshes) {
              m.surface = texture;
              m.atlasGroups.clear();
            }
            this.levelMeshes[0].bytes += bytes;
            this.levelOwnBytes += bytes;
          },
        });
      })
      .catch(() => {
        // A surface atlas that will not read leaves the level drawn without its maps.
      });
  }

  /**
   * A mesh's atlas bind group for one mesh pipeline: its texture (the level's
   * atlas, a tile's image) or a placeholder, and its tile table or a
   * placeholder.
   *
   * Kept on the mesh rather than in the shared cache, so a tile's groups go
   * when the tile does instead of piling up under ids that never come back.
   */
  private atlasBindGroup(pipeline: GPURenderPipeline, mesh: GpuMesh): GPUBindGroup {
    this.ensureAtlasPlaceholders();
    let group = mesh.atlasGroups.get(pipeline);
    if (!group) {
      const texture = mesh.texture ?? this.atlasPlaceholder!;
      const tiles = mesh.tileTable ?? this.tilePlaceholder!;
      const view = mesh.texture && mesh.textureLevels ? texture.createView({ mipLevelCount: mesh.textureLevels }) : texture.createView();
      group = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: view },
          { binding: 1, resource: this.atlasSamplerCache! },
          { binding: 2, resource: { buffer: tiles } },
          { binding: 3, resource: { buffer: this.backedBuffer(mesh) } },
          ...(this.surfaceReaders.has(pipeline) ? [{ binding: 4, resource: (mesh.surface ?? this.surfacePlaceholder!).createView() }] : []),
        ],
      });
      mesh.atlasGroups.set(pipeline, group);
    }
    return group;
  }

  /**
   * The texture group of a pipeline that draws nothing textured (the tiled terrain's ground and boxes), with the
   * stand-in tile table: every stage that samples the atlas may blend painted layers (`sampleAtlasBlend`), so reads it.
   */
  private plainAtlasGroup(pipeline: GPURenderPipeline, surface = true): GPUBindGroup {
    this.ensureAtlasPlaceholders();
    let group = this.plainAtlas.get(pipeline);
    if (!group) {
      group = this.device.createBindGroup({
        label: 'plain atlas',
        layout: pipeline.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: this.atlasPlaceholder!.createView() },
          { binding: 1, resource: this.atlasSamplerCache! },
          { binding: 2, resource: { buffer: this.tilePlaceholder! } },
          // The mesh shader's (`fsMesh`) stand-in surface atlas; a peel pipeline reads none.
          ...(surface ? [{ binding: 4, resource: this.surfacePlaceholder!.createView() }] : []),
        ],
      });
      this.plainAtlas.set(pipeline, group);
    }
    return group;
  }

  private ensureAtlasPlaceholders(): void {
    if (!this.atlasPlaceholder) {
      this.atlasPlaceholder = this.device.createTexture({
        label: 'no atlas',
        size: [1, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.device.queue.writeTexture(
        { texture: this.atlasPlaceholder },
        new Uint8Array([128, 128, 128, 255]),
        { bytesPerRow: 4 },
        [1, 1],
      );
    }
    if (!this.surfacePlaceholder) {
      this.surfacePlaceholder = this.device.createTexture({
        label: 'no surface atlas',
        size: [1, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.device.queue.writeTexture({ texture: this.surfacePlaceholder }, new Uint8Array([128, 128, 255, 0]), { bytesPerRow: 4 }, [1, 1]);
    }
    if (!this.atlasSamplerCache) {
      // Anisotropic: the ground is seen at grazing angles, and without it a
      // texture turns to blur - or with plain mipmaps, to shimmer - a few
      // hundred metres out.
      this.atlasSamplerCache = this.device.createSampler({
        label: 'atlas',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        maxAnisotropy: 8,
      });
    }
    if (!this.tilePlaceholder) {
      // One zeroed rectangle: the storage binding must be backed, and nothing
      // reads it, a mesh without tiles numbering every vertex 0.
      this.tilePlaceholder = this.device.createBuffer({
        label: 'no tiles',
        size: 16,
        usage: GPUBufferUsage.STORAGE,
      });
    }
  }

  /**
   * A mesh's ground edge list, built once, the first time it is asked for.
   *
   * Deferred because it is a hash-set pass over a million triangles and the
   * shaded view never needs it. Built from `buildEdgeList` rather than by
   * reinterpreting the triangle index buffer as a line list, which is the
   * tempting shortcut and draws nonsense: consecutive pairs of a triangle list
   * are (0,1) (2,3) (4,5), so it renders one and a half edges of every second
   * triangle and none of the rest.
   */
  /** Whether the mesh's structure edges are on the GPU, sending them when they are still waiting (`wireSource`). */
  private ensureStructureWire(m: GpuMesh): boolean {
    if (m.wireSource) {
      const edges = m.wireSource;
      m.wireSource = null;
      m.wireBuffer = this.makeBuffer(edges, GPUBufferUsage.INDEX, 'level structure edges', true);
      m.bytes += edges.byteLength;
      this.levelOwnBytes += edges.byteLength;
    }
    return !!m.wireBuffer && !this.uploading.has(m.wireBuffer);
  }

  private ensureGroundWire(m: GpuMesh): void {
    const range = m.groundRange;
    if (m.groundWireBuffer) return;
    const indices = range ? range.global : m.groundIndices;
    if (indices.length === 0 || m.groundWireAsked === indices) return;
    const put = (edges: Uint32Array) => {
      // A level let go, or new indices put in, while a big ground's edges were being built.
      if (m.freed || (range ? m.groundRange?.global : m.groundIndices) !== indices || m.groundWireBuffer || edges.length === 0) return;
      m.groundWireBuffer = this.makeBuffer(edges, GPUBufferUsage.INDEX, 'ground edges', true);
      m.groundWireCount = edges.length;
      m.bytes += edges.byteLength;
      if (m.tile) this.tileBytes += edges.byteLength;
      else this.levelOwnBytes += edges.byteLength;
    };
    // A slab's from the level's whole ground, cut to it in the worker.
    const edges = range ? groundEdgesInRange(indices, range.lo, range.hi) : groundEdges(indices);
    if (edges instanceof Uint32Array) return put(edges);
    // Built in a worker (`groundEdges`): the wire shows once they are here.
    m.groundWireAsked = indices;
    void edges.then(put, () => undefined);
  }

  /**
   * The meshes a frame draws: the model level's, then every world tile whose box
   * is in view.
   *
   * Nothing at all without a model level: the tiles are drawn with the level's
   * look, and an image level or none has no look to give them. The level's own
   * mesh is never culled - it is one draw, and its box is not kept.
   */
  private meshesInView(params: FrameParams): GpuMesh[] {
    if (params.level?.kind !== 'model') return [];
    const out: GpuMesh[] = [];
    // A slabbed level's slabs one by one as their buffers are up, each drawn once into one pixel the frame before
    // (`touchSlab`): the card's work grows a slab a frame instead of the whole level at once.
    const level = this.levelMeshes;
    const one = level.length < 2;
    // A tiled terrain's placed objects: a slab out of view, or further than the boxes reached, is not drawn.
    const cull = this.levelCull && !one;
    if (cull) frustumPlanes(params.viewProj, this.planes);
    const cam = params.cameraPos;
    const reach = cull ? objectReach(cam[1] - (params.terrain?.stream.heightAt(cam[0], cam[2]) ?? 0)) : 0;
    for (const m of level) {
      if (!this.meshReady(m) || !(one || m.late || m.touched)) continue;
      if (cull && m.bounds && (beyondReach(m.bounds, cam, reach) || boxOutsideFrustum(this.planes, m.bounds))) continue;
      out.push(m);
    }
    if (this.tileMeshes.size === 0 && this.tileSwap.retired.size === 0) return out;
    if (!cull) frustumPlanes(params.viewProj, this.planes);
    for (const m of this.tileSwap.shown(this.tileMeshes.values())) {
      if (m.bounds && boxOutsideFrustum(this.planes, m.bounds)) continue;
      out.push(m);
    }
    return out;
  }

  /** Bind one mesh's five vertex buffers, in the mesh pipelines' layout. */
  private setMeshBuffers(pass: GPURenderPassEncoder, m: GpuMesh): void {
    pass.setVertexBuffer(0, m.vertexBuffer);
    pass.setVertexBuffer(1, m.colourBuffer);
    pass.setVertexBuffer(2, m.uvBuffer);
    pass.setVertexBuffer(3, m.tileBuffer);
    pass.setVertexBuffer(4, m.blendBuffer);
  }

  // ------------------------------------------------------------------- frame

  render(params: FrameParams): FrameResult {
    this.debug.frames++;
    this.drawFrame++;
    this.ensureTargets(
      params.width,
      params.height,
      params.heatScale,
      params.heat.teamColors || params.heat.rate ? 4 : 1,
    );
    if (!this.sceneView || !this.depthView || !this.heatView) return { gpuMs: null };
    // The plants, a slice a frame while they arrive, drawn or not, after the level's own geometry (`GpuPlants.pump`).
    if (this.levelJobs.length === 0 && this.uploading.size === 0) this.plants?.pump();

    if (params.colorLutDirty) {
      this.device.queue.writeTexture(
        { texture: this.lutTexture },
        params.colorLut as unknown as BufferSource,
        { bytesPerRow: LUT_WIDTH * 4 },
        [LUT_WIDTH, LUT_HEIGHT],
      );
    }
    if (params.curveLutDirty && params.curveLut.length === CURVE_LUT_SIZE) {
      for (let i = 0; i < CURVE_LUT_SIZE; i++) {
        this.curveHalf[i] = floatToHalf(params.curveLut[i]);
      }
      this.device.queue.writeTexture(
        { texture: this.curveTexture },
        this.curveHalf as unknown as BufferSource,
        { bytesPerRow: CURVE_LUT_SIZE * 2 },
        [CURVE_LUT_SIZE, 1],
      );
    }
    // The group table and a category split's table, written together: the
    // shader reads the groups in every split mode. Indices past either table
    // default to visible for groups and to rejected for categories: an unlisted
    // category belongs to neither side, and counting it as positive would add a
    // population nobody selected.
    this.updateSigns(params.teamSign, secondTable(params));

    // Uniform slots are handed out fresh each frame, which keeps the bind-group
    // cache keys stable rather than growing without bound.
    this.uniforms.reset();
    this.flushTiles();
    this.stepLevelJobs();
    this.flushUploads();
    this.settleLevelIndices();
    this.flushDataUpload();
    this.prewarm();
    const encoder = this.device.createCommandEncoder({ label: 'frame' });
    if (!params.compositeOnly) this.presumStep(encoder, params);
    // An idle frame recomposites the buffers it already has. They are our own
    // textures and retain reliably; the canvas surface does not, so the composite
    // has to run every frame regardless.
    this.dirUploads = 0;
    if (!params.compositeOnly) {
      this.drawScene(encoder, params);
      this.renderStructureDepth(encoder, params);
      this.peelDepthLayers(encoder, params);
      const world = params.mode !== 'team' ? (params.worldHeat ?? null) : null;
      if (this.world && world?.kind !== 'volume' && world?.kind !== 'bars') {
        this.world.cloudShown = false;
        this.world.barsShown = false;
      }
      if (world) {
        // The sprites under it until its first field is shown and while that fades in (engine.ts).
        if (world.sprites) this.drawHeat(encoder, params);
        this.drawWorldHeat(encoder, params, world);
        // The direction field's arrows over it, from the same rows as over the sprites.
        if (params.direction && params.direction.field > 0) this.drawHeat(encoder, params, true);
      } else if (params.mode !== 'team') {
        this.drawHeat(encoder, params);
        if (params.direction && params.direction.field > 0) this.drawHeat(encoder, params, true);
      } else this.clearHeat(encoder);
    } else {
      // A still view draws no scene: figure meshes asked for (`makeResident`) go up all the same, or whatever waits for one never goes on.
      this.figures?.pump();
    }
    // Over a paint, a cloud or bars, coloured as their field was folded (`withWorldLook`).
    if (!params.rest) this.composite(encoder, this.world?.published && params.worldHeat && params.mode !== 'team' ? withWorldLook(params, this.world.frontLook) : params);
    this.prof?.finish(encoder);
    this.device.queue.submit([encoder.finish()]);
    this.presum?.submitted();
    this.prof?.collect();
    this.debug.submits++;
    return { gpuMs: null };
  }

  /** The GPU tracks' pipelines being compiled (`gpuTracksReady`); failed: the tracks are not drawn here. */
  private tracksMaking: Promise<void> | null = null;
  private tracksFailed = false;
  /** The people behind walls (`peopleThrough.ts`), once there are any. */
  private people: GpuPeople | null = null;
  private disposed = false;
  /** Why the device is gone (`Renderer.lost`), null while it is not. */
  lost: string | null = null;

  /** Test hook (`Engine.simulateDeviceLoss`): the device destroyed, as a driver reset would lose it. */
  simulateDeviceLoss(): void {
    this.device.destroy();
  }

  gpuTracksReady(): boolean {
    if (this.tracks) return true;
    this.tracksMaking ??= GpuTracks.create(this.device, SCENE_FORMAT, DEPTH_FORMAT).then(
      (t) => {
        if (this.disposed) t.dispose();
        else this.tracks = t;
      },
      (err: unknown) => {
        this.tracksFailed = true;
        console.warn('GPU tracks: pipelines failed to compile', err);
      },
    );
    return false;
  }

  get gpuTracksMaxBytes(): number {
    if (this.tracksFailed) return 0;
    // The keys' x, y, z, t (8 bytes each) in up to two buffers (`KEY_BUFFERS`), each within one binding.
    const one = Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize, KEYS_PER_BUFFER * 8);
    return one < KEYS_PER_BUFFER * 8 ? one : KEY_BUFFERS * KEYS_PER_BUFFER * 8;
  }

  get gpuTracksBytes(): number {
    return this.tracks?.bytes ?? 0;
  }

  private drawScene(encoder: GPUCommandEncoder, params: FrameParams): void {
    // Figure meshes on their way to the GPU, a slice a frame (`figures/residency.ts`).
    this.figures?.pump();
    // The GPU tracks are placed first, in a compute pass of their own.
    if (params.gpuTracks && this.gpuTracksReady() && this.tracks) {
      this.tracks.compute(encoder, { ...params.gpuTracks, viewProj: params.viewProjRel, camera: params.origin }, this.prof?.writes('tracks'));
    }
    // Every uniform slot this pass needs is written before the pass opens, so
    // each draw reads its own region rather than the last write to win.
    const gridOffset = this.pushSceneUniform(
      params,
      params.gridExtent * 0.35,
      params.gridExtent * 1.15,
      0,
      1,
      undefined,
      0,
      null,
      false,
      false,
      false,
      null,
    );
    // The units come without the ones cut away (`Engine.filterCubes`); the trails, the shots and the marks are cut a pixel at a time.
    const cubeOffset = this.pushSceneUniform(params, 1e9, 1e9 + 1, params.cubeSize, 1, undefined, 0, null, false, false, false, null);
    // The figures' own follow cut in the lanes the level's takes (`followCut.ts` figureCutFor): nothing of the level
    // reads this slot, the figures and the GPU-placed people do.
    const plainOffset = this.pushSceneUniform({ ...params, followCut: params.figureCut ?? null }, 1e9, 1e9 + 1, 0, 1, undefined, 0, null, false, false, false, null);
    const dataOffset = params.cut?.data ? this.pushSceneUniform(params, 1e9, 1e9 + 1, 0, 1, undefined, 0, null, false, false, false, params.cut.data) : plainOffset;
    const lookOffset = this.pushSceneUniform(params, 1e9, 1e9 + 1, params.lookLength, 1, undefined, 0, null, false, false, false, null);
    this.frameMeshes = this.meshesInView(params);
    const model = params.level?.kind === 'model' ? params.level : null;
    this.frameTerrain = model ? (params.terrain ?? null) : null;
    this.frameBoxes = [];
    if (model && params.terrain) {
      const st = params.terrain.stream;
      this.terrain ??= this.later!.terrain();
      this.terrain.prepare(st);
      this.boxes ??= this.later!.boxes();
      this.boxes.sync(st, st.boxes, st.boxVersion);
      // More cells to write: the next frame is wanted even with the camera still.
      if (this.boxes.pending) st.onChange?.();
      this.frameBoxes = this.boxes.inView(frustumPlanes(params.viewProj, this.boxPlanes));
    } else {
      this.boxes?.clear();
    }
    // The kinds drawn as plants with the plants switch, those drawn as structures while their faces or edges are shown.
    const wires = !!model?.structure.showWire && !!this.plants?.structures;
    const plantsWanted = { plants: !!model?.plants?.show, structures: (!!model?.structure.showFaces || wires) && !!this.plants?.structures };
    if (wires) this.plants!.wantEdges();
    this.plantFaces = !!model?.structure.showFaces;
    this.framePlants = model?.plants && this.plants && (plantsWanted.plants || plantsWanted.structures) ? this.plants.plan(params, model.plants.bias ?? 1, plantsWanted) : null;
    const slots = model ? this.pushMeshUniforms(params, model) : null;
    const mapOffset = params.level?.kind === 'image' ? this.pushMapUniform(params, params.level) : 0;
    // The units' lines of sight, a few faces a frame, in passes of their own before the scene that reads them.
    if (params.ranges) {
      this.ranges ??= this.later!.ranges();
      const level = this.frameMeshes.filter((m) => !m.tile);
      if (model && level.length > 0) this.ranges.takeViews(encoder, params.ranges, [...level, ...this.tileSwap.shown(this.tileMeshes.values())], this.levelMeshes);
      this.ranges.prepare(params, params.ranges);
    }

    const pass = encoder.beginRenderPass({
      label: 'scene',
      timestampWrites: this.prof?.writes('scene'),
      colorAttachments: [
        {
          view: this.sceneView!,
          clearValue: { r: SCENE_CLEAR[0], g: SCENE_CLEAR[1], b: SCENE_CLEAR[2], a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.depthView!,
        depthClearValue: GPU_DEPTH_CLEAR,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    if (params.level) this.drawLevel(pass, params.level, mapOffset, slots, false);

    if (params.showGrid || params.showAxes) {
      this.ensureGrid(params);
      if (this.lineBuffer && this.lineVertexCount > 0) {
        pass.setPipeline(this.linePipeline);
        pass.setBindGroup(0, this.sceneBindGroup(this.linePipeline, gridOffset));
        pass.setVertexBuffer(0, this.lineBuffer);
        pass.draw(this.lineVertexCount);
      }
    }

    // The replay's objectives, before anything stands on them (`FrameParams.objectivesUnder`).
    const under = params.objectivesUnder ?? null;
    if (under) this.drawObjectivesUnder(pass, params, under, plainOffset);
    const fx = this.abilityFx && params.abilityFx ? params.abilityFx : null;
    if (fx) {
      this.abilityFx!.prepare(params, fx);
      this.abilityFx!.draw(pass, fx, false);
    }

    if (params.cubeCount > 0 && params.cubes) {
      const instances = this.uploadInstances(params.cubes, params.cubeCount);
      pass.setPipeline(this.cubePipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.cubePipeline, cubeOffset));
      pass.setVertexBuffer(0, this.cubeVertexBuffer);
      pass.setVertexBuffer(1, instances);
      pass.setIndexBuffer(this.cubeIndexBuffer, 'uint16');
      pass.drawIndexed(36, params.cubeCount);

      if (params.showLookDirection) {
        pass.setPipeline(this.lookPipeline);
        pass.setBindGroup(0, this.sceneBindGroup(this.lookPipeline, lookOffset));
        pass.setVertexBuffer(0, this.lookVertexBuffer);
        pass.setVertexBuffer(1, instances);
        pass.draw(2, params.cubeCount);
      }
    }
    this.drawSamples(pass, params, cubeOffset, lookOffset);

    // The lines (trails, view cones, look lines, hole outlines) before the figures, writing no depth: a figure
    // drawn after stands over every line, so none crosses a person's body or face, even one in front of it
    // (`figureLines.test.ts`).
    const kept = params.sceneStatic ? this.keptScene(params.sceneStatic) : null;
    if (kept && kept.lineCount) {
      pass.setPipeline(this.linePipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.linePipeline, dataOffset));
      pass.setVertexBuffer(0, kept.lines);
      pass.draw(kept.lineCount);
    }
    if (params.trailVerts && params.trailVertCount > 0) {
      this.trailBuffer = this.uploadLines(
        this.trailBuffer,
        params.trailVerts,
        params.trailVertCount,
        'trails',
      );
      pass.setPipeline(this.linePipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.linePipeline, dataOffset));
      pass.setVertexBuffer(0, this.trailBuffer);
      pass.draw(params.trailVertCount);
    }

    if ((params.figureBatches && params.figureBatches.length) || params.gpuTracks) {
      this.figures ??= new GpuFigures(this.device, SCENE_FORMAT, DEPTH_FORMAT, alphaBlend());
      const group = this.figureBindGroup(this.figures, plainOffset);
      if (params.figureBatches && params.figureBatches.length) {
        // Relative to the camera: see FrameParams.viewProjRel.
        const o = params.origin;
        const relCamera = Float32Array.of(params.cameraPos[0] - o[0], params.cameraPos[1] - o[1], params.cameraPos[2] - o[2]);
        const relOffset = this.pushSceneUniform({ ...params, viewProj: params.viewProjRel, cameraPos: relCamera, followCut: relativeCut(params.figureCut, o, this.relFigureCut) }, 1e9, 1e9 + 1, 0, 1, undefined, 0, null, false, false, false, null);
        this.figures.draw(pass, params.figureBatches, this.figureBindGroup(this.figures, relOffset));
      }
      if (params.gpuTracks && this.tracks) {
        this.tracks.draw(pass, this.figures, group);
        this.tracks.drawTrails(pass, this.cachedBindGroup(`scene:trackTrail:${dataOffset}`, this.tracks.trailLayout, () => [{ binding: 0, resource: this.uniforms.binding(dataOffset, SCENE_UNIFORM_BYTES) }]));
      }
    }
    if (kept && kept.triCount) {
      pass.setPipeline(this.triPipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.triPipeline, dataOffset));
      pass.setVertexBuffer(0, kept.tris);
      pass.draw(kept.triCount);
    }
    if (params.sceneTris && params.sceneTriVertCount > 0) {
      this.triBuffer = this.uploadLines(this.triBuffer, params.sceneTris, params.sceneTriVertCount, 'scene triangles');
      pass.setPipeline(this.triPipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.triPipeline, dataOffset));
      pass.setVertexBuffer(0, this.triBuffer);
      pass.draw(params.sceneTriVertCount);
    }

    // The see-through structures over all of it (see `drawLevel`).
    if (model) this.drawLevel(pass, model, mapOffset, slots, true);
    // Then what is see-through - propeller discs, smoke, fire, blasts, glows - over all of
    // that, depth tested but not writing depth (`SEE_THROUGH_BELOW`): drawn among the solid,
    // each wrote its depth where it was faint and hid whatever came after it behind it.
    this.figures?.drawSeeThrough(pass);
    if (params.gpuTracks && this.tracks) this.tracks.drawEvents(pass);
    if (kept && kept.triCount) {
      pass.setPipeline(this.triSeePipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.triSeePipeline, dataOffset));
      pass.setVertexBuffer(0, kept.tris);
      pass.draw(kept.triCount);
    }
    if (params.sceneTris && params.sceneTriVertCount > 0 && this.triBuffer) {
      pass.setPipeline(this.triSeePipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.triSeePipeline, dataOffset));
      pass.setVertexBuffer(0, this.triBuffer);
      pass.draw(params.sceneTriVertCount);
    }
    if (fx) this.abilityFx!.draw(pass, fx, true);
    if (!under) this.drawObjectivesOnGround(pass, params, plainOffset);
    // The engagement ranges: the ground each unit sees within reach, then the shells over everything solid.
    if (params.ranges && this.ranges) {
      this.ranges.drawGround(pass, params.ranges, this.frameMeshes);
      this.ranges.drawShells(pass, params.ranges);
    }

    // The far-off glyphs: map symbols, weapons, decoys (`symbols/`), over everything in the scene.
    if (params.symbols) {
      // Made ahead (`makeSymbols`, at start): drawn from the frame its pipeline is compiled.
      this.makeSymbols();
      if (this.symbols) {
        if (params.gpuTracks && this.tracks) this.tracks.drawGlyphs(pass, this.symbols, params.symbols, params.viewProjRel, params.origin, this.width, this.height);
        this.symbols.draw(pass, params.symbols, params.viewProjRel, params.origin, this.width, this.height);
      }
    }

    if (params.overlayVerts && params.overlayVertCount > 0) {
      this.overlayBuffer = this.uploadLines(
        this.overlayBuffer,
        params.overlayVerts,
        params.overlayVertCount,
        'overlay',
      );
      pass.setPipeline(this.overlayPipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.overlayPipeline, plainOffset));
      pass.setVertexBuffer(0, this.overlayBuffer);
      pass.draw(params.overlayVertCount);
    }

    // Last in the pass, and depth only: the colour of this frame is already
    // decided, and what changes is the depth texture the heat pass samples.
    // Without this the structures are absent from it and nothing is ever
    // occluded by a building - see `sealStructureDepth` in the WebGL2 renderer.
    // It used to close `drawLevel`, before the figures: every figure behind a
    // see-through structure failed the depth test against it and was gone.
    if (model && slots) this.sealStructures(pass, slots, model);
    // Last: it leaves the pass's scissor at one pixel.
    if (model && slots) this.touchSlab(pass, slots);

    pass.end();
  }

  /**
   * A big level's slab whose buffers have just come up: drawn once into one pixel, with the ground's pipeline so
   * every one of its buffers is read, before it is drawn for real (`meshesInView`), one slab at a time and
   * `TOUCH_INDICES` a frame. The
   * whole level's first draw at once held the card 100-330 ms on a 1.4 GB theatre.
   */
  private touchSlab(pass: GPURenderPassEncoder, slots: MeshSlots): void {
    const level = this.levelMeshes;
    if (level.length < 2) return;
    for (const m of level) {
      if (m.touched || m.late || !this.meshReady(m)) continue;
      pass.setScissorRect(0, 0, 1, 1);
      const pipeline = this.meshPipeline;
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.sceneBindGroup(pipeline, slots.seal[m.texture !== null ? 1 : 0]));
      pass.setBindGroup(1, this.atlasBindGroup(pipeline, m));
      this.setMeshBuffers(pass, m);
      // `TOUCH_INDICES` a frame at most, a big slab over a few frames (`touchDraws`).
      const sets = [
        [m.groundBuffer, m.groundCount],
        [m.structBuffer, m.structCount],
        [m.waterBuffer, m.waterCount],
      ] as const;
      const t = (m.touchAt ??= { set: 0, at: 0 });
      for (const [set, at, k] of touchDraws(sets.map(([b, n]) => (b ? n : 0)), t, TOUCH_INDICES)) {
        pass.setIndexBuffer(sets[set][0]!, 'uint32');
        pass.drawIndexed(k, 1, at);
      }
      if (t.set >= sets.length) m.touched = true;
      return;
    }
  }

  /**
   * The structures that stand in front of the heat this frame: those drawn (`structuresOcclude`). The seal, the
   * structure-depth target and the peeled layers all take these and no others.
   */
  private occluders(level: LevelDraw | null): { meshes: GpuMesh[]; boxes: boolean; plants: boolean } {
    if (level?.kind !== 'model') return { meshes: [], boxes: false, plants: false };
    const fp = this.framePlants;
    return {
      meshes: this.frameMeshes.filter((m) => m.structBuffer && m.structCount > 0 && structuresOcclude(level, !!m.tile)),
      boxes: !!this.boxes && this.frameBoxes.length > 0 && structuresOcclude(level, true),
      // The placed kinds drawn as structures: planned only while the structures are shown.
      plants: !!fp && fp.split < fp.draws && structuresOcclude(level, false),
    };
  }

  /** The structures' depth, colour untouched (`structDepthPipeline`). */
  private sealStructures(pass: GPURenderPassEncoder, slots: MeshSlots, model: LevelDraw): void {
    const occ = this.occluders(model);
    for (const m of occ.meshes) {
      if (!m.structBuffer || m.structCount === 0) continue;
      pass.setPipeline(this.structDepthPipeline);
      pass.setBindGroup(
        0,
        this.sceneBindGroup(this.structDepthPipeline, slots.seal[m.texture !== null ? 1 : 0]),
      );
      pass.setBindGroup(1, this.atlasBindGroup(this.structDepthPipeline, m));
      this.setMeshBuffers(pass, m);
      pass.setIndexBuffer(m.structBuffer, 'uint32');
      pass.drawIndexed(m.structCount);
    }
    if (this.boxes && occ.boxes) {
      pass.setPipeline(this.boxes.depth);
      pass.setBindGroup(0, this.sceneBindGroup(this.boxes.depth, slots.seal[0]));
      pass.setBindGroup(1, this.plainAtlasGroup(this.boxes.depth));
      this.boxes.draw(pass, this.frameBoxes);
    }
    if (occ.plants) this.drawPlantStructures(pass, this.plants?.depth ?? null, slots.seal[this.plantAtlasArrived() ? 1 : 0], 'solid');
  }

  private pushMapUniform(
    params: FrameParams,
    level: NonNullable<FrameParams['level']>,
  ): number {
    const u = this.scratchFor(MAP_UNIFORM_BYTES);
    u.set(params.viewProjRel, 0);
    u[16] = level.rect[0];
    u[17] = level.rect[1];
    u[18] = level.rect[2];
    u[19] = level.rect[3];
    u[20] = level.y;
    u[21] = level.flipV ? 1 : 0;
    u[22] = level.opacity;
    u[23] = level.desaturate;
    u[24] = level.brightness;
    u.set(params.origin, 25);
    return this.uniforms.push(u, MAP_UNIFORM_BYTES);
  }

  /**
   * Every uniform slot the level's and the tiles' passes need this frame.
   *
   * Ground, structure faces and structure wireframe each need their own tint,
   * opacity and fresnel, so each gets its own slot. And the texture switch is in
   * the slot, so a pass whose meshes differ in whether their texture has arrived
   * - the level's atlas still decoding, a tile with imagery beside one without -
   * gets one slot per answer, chosen per mesh at draw time. A handful of slots
   * whatever the number of tiles.
   */
  private pushMeshUniforms(params: FrameParams, model: LevelDraw): MeshSlots {
    const look = model.tiles;
    const s = model.structure;
    const ground = new Map<string, number>();
    for (const m of this.frameMeshes) {
      const colour = m.tile ? look.colours : model.vertexColours;
      const textured = (m.tile ? look.texture : model.texture) && m.texture !== null;
      const key = groundKey(colour, textured);
      if (ground.has(key)) continue;
      ground.set(
        key,
        this.pushSceneUniform(
          params,
          1e9,
          1e9 + 1,
          model.opacity,
          model.brightness,
          [1, 1, 1],
          0,
          // Relief cues go to the ground pass only: structures are shells, not
          // terrain, and contour lines across a roof would be nonsense.
          model.relief,
          false,
          colour,
          textured,
        ),
      );
    }
    // The placed kinds drawn as structures take the structures' slots, textured once the level's atlas is here.
    const fp = this.framePlants;
    const plantStructs = !!fp && fp.split < fp.draws;
    const plantTex = this.plantAtlasArrived();
    const anyTexture = this.frameMeshes.some((m) => m.texture !== null) || (plantStructs && plantTex);
    const anyBare = this.frameMeshes.some((m) => m.texture === null) || this.frameBoxes.length > 0 || (plantStructs && !plantTex);
    // [without a texture, with one]. Only the answers some mesh needs are pushed.
    const pair = (push: (textured: boolean) => number): [number, number] => [
      anyBare ? push(false) : 0,
      anyTexture ? push(true) : 0,
    ];
    const struct = pair((textured) =>
      this.pushSceneUniform(
        params,
        1e9,
        1e9 + 1,
        s.faceOpacity,
        model.brightness,
        // Textured structures are drawn in their own colours, with no rim:
        // they are surfaces, not shells.
        s.textured ? [1, 1, 1] : s.tint,
        s.textured ? 0 : 1,
        null,
        s.flat,
        s.textured,
        s.textured && textured ? 2 : false,
      ),
    );
    // Glass (`ModelLevel.structureGlass`): see-through over solid textured structures, as they are over shells.
    const anyGlass = this.frameMeshes.some((m) => m.glassCount > 0) || (plantStructs && this.plants!.anyGlass(fp));
    const glass: [number, number] = !anyGlass
      ? [0, 0]
      : !s.textured
        ? struct
        : pair((textured) =>
            this.pushSceneUniform(params, 1e9, 1e9 + 1, LEVEL_GLASS_OPACITY * s.faceOpacity, model.brightness, [1, 1, 1], 0, null, false, true, textured ? 2 : false),
          );
    // The structures' depth seal, with its own slot rather than theirs: the
    // seal's colour is masked, so the texture mode decides only the cut-out, and
    // that applies whenever the texture has arrived - in the shell look too,
    // whose colour pass draws a leaf card whole. Foliage never occludes heat.
    const seal = pair((textured) => this.pushSealUniform(params, model, textured));
    const wire = this.pushSceneUniform(
      params,
      1e9,
      1e9 + 1,
      s.wireOpacity,
      model.brightness,
      s.tint,
      0,
    );
    // The ground's edges get a neutral tint: they describe the sampling of the
    // terrain, and tinting them the structures' colour reads as buildings.
    let groundWire = 0;
    if (model.groundWireOpacity > 0) {
      groundWire = this.pushSceneUniform(
        params,
        model.groundWireFade[0],
        model.groundWireFade[1],
        model.groundWireOpacity,
        model.brightness,
        [1, 1, 1],
        0,
      );
      for (const m of this.frameMeshes) this.ensureGroundWire(m);
    }
    // Water: no relief cues, no Fresnel, its own tint. See `waterDraw`.
    const water = this.pushSceneUniform(
      params,
      1e9,
      1e9 + 1,
      model.water.opacity,
      model.brightness,
      model.water.tint,
      0,
    );
    // A tiled terrain's ground: the level's look, its classes' colours when the texture is on.
    const terrain = params.terrain
      ? this.pushSceneUniform(params, 1e9, 1e9 + 1, model.opacity, model.brightness, [1, 1, 1], 0, model.relief, false, params.terrain.colours, false)
      : 0;
    // The plants: solid, their own colour or the level's grey, no relief cues (`plants.ts`); from their texture, lit
    // whole and from the side seen, as a textured structure (a leaf card is a sheet).
    const plants =
      fp && fp.split > 0 && model.plants
        ? this.pushSceneUniform(params, 1e9, 1e9 + 1, 1, model.brightness, [1, 1, 1], 0, null, false, model.plants.colour, model.plants.texture && plantTex ? 2 : false)
        : 0;
    return { ground, struct, glass, seal, wire, groundWire, water, terrain, plants };
  }

  /** The structures' depth-only slot: the seal's and the structure-depth target's. */
  private pushSealUniform(params: FrameParams, model: LevelDraw, textured: boolean): number {
    return this.pushSceneUniform(
      params,
      1e9,
      1e9 + 1,
      model.structure.faceOpacity,
      model.brightness,
      model.structure.tint,
      1,
      null,
      model.structure.flat,
      false,
      textured ? 2 : false,
      // The trace of a wall cut away hides nothing.
      solidCut(params.cut?.level),
    );
  }

  /**
   * The level: with `shells` false what stands solid in it (the ground, the
   * water, structures drawn opaque), first in the scene pass; with `shells`
   * true its see-through structures and their edges, after everything else,
   * so a figure behind one is seen through it like the ground behind it, and
   * one in front, having written its depth, is not covered.
   */
  private drawLevel(
    pass: GPURenderPassEncoder,
    level: NonNullable<FrameParams['level']>,
    mapOffset: number,
    slots: MeshSlots | null,
    shells: boolean,
  ): void {
    if (level.kind === 'image' && this.mapTexture) {
      if (shells) return;
      pass.setPipeline(this.mapPipeline);
      pass.setBindGroup(
        0,
        this.cachedBindGroup(
          `map:${mapOffset}:${this.mapTextureId}`,
          this.mapPipeline.getBindGroupLayout(0),
          () => [
            { binding: 0, resource: this.uniforms.binding(mapOffset, MAP_UNIFORM_BYTES) },
            { binding: 1, resource: this.mapTexture!.createView() },
            { binding: 2, resource: this.sampler },
          ],
        ),
      );
      pass.draw(6);
      return;
    }
    if (level.kind !== 'model' || !slots) return;
    // Pass by pass over the level and every tile in view, not mesh by mesh: a
    // tile's ground drawn after the level's shells would paint over the shells
    // standing in front of it. A tile takes the level's look; only what the
    // level resolved from its own contents comes from `level.tiles` instead.
    const meshes = this.frameMeshes;
    const look = level.tiles;

    const s = level.structure;
    // Textured and fully opaque is a surface like the ground, so it takes the
    // ground's depth-writing pipeline and is drawn with it: a guardrail's far
    // side must not draw over its near side. Anything less is a shell.
    const solid = s.textured && s.faceOpacity >= 0.999;
    if (shells) {
      if (!solid) {
        this.drawStructureFaces(pass, level, slots, this.structPipeline);
        this.drawPlantStructures(pass, this.plants?.shell ?? null, slots.struct[this.plantAtlasArrived() ? 1 : 0], 'solid');
      }
      this.drawLevelGlass(pass, level, slots);
      this.drawPlantStructures(pass, this.plants?.shell ?? null, slots.glass[this.plantAtlasArrived() ? 1 : 0], 'glass');
      if (s.showWire) this.cutLevelEdges();
      for (const m of meshes) {
        if (m.wireCount === 0 || !(m.tile ? look.wire : s.showWire)) continue;
        if (!this.ensureStructureWire(m)) continue;
        pass.setPipeline(this.wirePipeline);
        pass.setBindGroup(0, this.sceneBindGroup(this.wirePipeline, slots.wire));
        this.setMeshBuffers(pass, m);
        pass.setIndexBuffer(m.wireBuffer!, 'uint32');
        pass.drawIndexed(m.wireCount);
      }
      const fp = this.framePlants;
      const plantWire = this.plants?.wire;
      if (s.showWire && fp && plantWire && fp.split < fp.draws) {
        pass.setPipeline(plantWire);
        pass.setBindGroup(0, this.sceneBindGroup(plantWire, slots.wire));
        this.plants!.drawEdges(pass, fp);
      }
      return;
    }

    // Ground first: opaque, writes depth, so it occludes heat beneath it.
    const groundPipeline = level.wireframe ? this.meshWirePipeline : this.meshPipeline;
    for (const m of meshes) {
      if (!m.groundBuffer || m.groundCount === 0) continue;
      const colour = m.tile ? look.colours : level.vertexColours;
      const textured = (m.tile ? look.texture : level.texture) && m.texture !== null;
      const offset = slots.ground.get(groundKey(colour, textured)) ?? 0;
      pass.setPipeline(groundPipeline);
      pass.setBindGroup(
        0,
        this.sceneBindGroup(groundPipeline, offset),
      );
      pass.setBindGroup(1, this.atlasBindGroup(groundPipeline, m));
      this.setMeshBuffers(pass, m);
      pass.setIndexBuffer(m.groundBuffer, 'uint32');
      pass.drawIndexed(m.groundCount);
    }

    if (this.frameTerrain && this.terrain) {
      this.terrain.draw(
        pass,
        this.frameTerrain.frame,
        this.sceneBindGroup(this.terrain.pipeline, slots.terrain),
        this.plainAtlasGroup(this.terrain.pipeline),
      );
    }

    // Its triangle edges over the top, not instead of it: the shape and the
    // sampling density are two different questions and both get asked.
    if (level.groundWireOpacity > 0) {
      for (const m of meshes) {
        if (!m.groundWireBuffer || m.groundWireCount === 0 || this.uploading.has(m.groundWireBuffer)) continue;
        pass.setPipeline(this.wirePipeline);
        pass.setBindGroup(0, this.sceneBindGroup(this.wirePipeline, slots.groundWire));
        this.setMeshBuffers(pass, m);
        pass.setIndexBuffer(m.groundWireBuffer, 'uint32');
        pass.drawIndexed(m.groundWireCount);
      }
    }

    // Water next: a surface, so it writes depth, but with none of the terrain
    // cues and its own tint so a lake is not the same grey as its bank.
    for (const m of meshes) {
      if (!m.waterBuffer || m.waterCount === 0 || !(m.tile ? look.water : level.water.show)) continue;
      pass.setPipeline(this.meshPipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.meshPipeline, slots.water));
      pass.setBindGroup(1, this.atlasBindGroup(this.meshPipeline, m));
      this.setMeshBuffers(pass, m);
      pass.setIndexBuffer(m.waterBuffer, 'uint32');
      pass.drawIndexed(m.waterCount);
    }

    // The plants in view: solid and depth-writing, as the ground (`plants.ts`).
    if (level.plants?.show && this.plants) {
      const plan = this.framePlants;
      const pipe = this.plants.pipeline;
      if (plan && pipe && plan.split > 0) {
        pass.setPipeline(pipe);
        pass.setBindGroup(0, this.sceneBindGroup(pipe, slots.plants));
        pass.setBindGroup(1, this.plants.atlasGroup(pipe, this.plantAtlas()));
        this.plants.draw(pass, plan, 0, plan.split);
      }
    }

    if (solid) {
      this.drawStructureFaces(pass, level, slots, this.meshPipeline);
      this.drawPlantStructures(pass, this.plants?.solid ?? null, slots.struct[this.plantAtlasArrived() ? 1 : 0], 'solid');
    }
  }

  /** Whether the plants draw from the level's atlas this frame: a shape has UVs and the atlas is here. */
  private plantAtlasArrived(): boolean {
    return !!this.plants?.textured && !!this.levelMeshes[0]?.texture;
  }

  /** The atlas the plants draw from: the level's (their images are packed into it) once here, else the placeholder. */
  private plantAtlas(): PlantAtlas {
    this.ensureAtlasPlaceholders();
    const m = this.levelMeshes[0];
    const arrived = this.plantAtlasArrived();
    return {
      texture: arrived ? m.texture! : this.atlasPlaceholder!,
      levels: arrived ? m.textureLevels : null,
      surface: arrived && m.surface ? m.surface : this.surfacePlaceholder!,
      sampler: this.atlasSamplerCache!,
    };
  }

  /**
   * This frame's draws of the placed kinds drawn as structures (`PlantKind.structure`), `which` of their indices,
   * with one of the plants' structure pipelines and a uniform slot: as `drawStructureFaces` draws the level's own.
   */
  private drawPlantStructures(pass: GPURenderPassEncoder, pipe: GPURenderPipeline | null, offset: number, which: PlantIndices): void {
    const plan = this.framePlants;
    const plants = this.plants;
    if (!plan || !plants || !pipe || !this.plantFaces || plan.split >= plan.draws) return;
    pass.setPipeline(pipe);
    pass.setBindGroup(0, this.sceneBindGroup(pipe, offset));
    pass.setBindGroup(1, plants.atlasGroup(pipe, this.plantAtlas()));
    plants.draw(pass, plan, plan.split, plan.draws, which);
  }

  /**
   * The level's glass (`ModelLevel.structureGlass`): the structures' last indices, after everything else and
   * see-through, writing no depth, so whatever stands behind a window (a figure, the heat) shows through it. Not
   * sorted: every pane is drawn at one opacity, and layers of one colour blend alike in any order.
   */
  private drawLevelGlass(pass: GPURenderPassEncoder, level: NonNullable<FrameParams['level']>, slots: MeshSlots): void {
    if (level.kind !== 'model') return;
    const s = level.structure;
    for (const m of this.frameMeshes) {
      if (!m.structBuffer || m.glassCount === 0 || !(m.tile ? level.tiles.faces : s.showFaces)) continue;
      pass.setPipeline(this.structPipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.structPipeline, slots.glass[m.texture !== null ? 1 : 0]));
      pass.setBindGroup(1, this.atlasBindGroup(this.structPipeline, m));
      this.setMeshBuffers(pass, m);
      pass.setIndexBuffer(m.structBuffer, 'uint32');
      pass.drawIndexed(m.glassCount, 1, m.structCount);
    }
  }

  /** The level's structure faces with `pipeline`. */
  private drawStructureFaces(
    pass: GPURenderPassEncoder,
    level: NonNullable<FrameParams['level']>,
    slots: MeshSlots,
    pipeline: GPURenderPipeline,
  ): void {
    const s = level.structure;
    for (const m of this.frameMeshes) {
      if (!m.structBuffer || m.structCount === 0 || !(m.tile ? level.tiles.faces : s.showFaces)) continue;
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.sceneBindGroup(pipeline, slots.struct[m.texture !== null ? 1 : 0]));
      pass.setBindGroup(1, this.atlasBindGroup(pipeline, m));
      this.setMeshBuffers(pass, m);
      pass.setIndexBuffer(m.structBuffer, 'uint32');
      pass.drawIndexed(m.structCount);
    }
    // A tiled terrain's objects, with the same look: untextured shells (or solid, with the solid pass).
    if (this.boxes && this.frameBoxes.length && level.tiles.faces) {
      const boxPipe = pipeline === this.structPipeline ? this.boxes.shell : this.boxes.solid;
      pass.setPipeline(boxPipe);
      pass.setBindGroup(0, this.sceneBindGroup(boxPipe, slots.struct[0]));
      pass.setBindGroup(1, this.plainAtlasGroup(boxPipe));
      this.boxes.draw(pass, this.frameBoxes);
    }
  }

  /**
   * How many peeled layers hold real geometry this frame.
   *
   * Zero when occlusion is off or there are no structures, which is what the
   * shader reads to decide how many textures to consult — the bindings always
   * exist, but on those frames they hold nothing meaningful.
   */
  private activeLayers(params: FrameParams): number {
    if (params.heat.occlusion <= 0) return 0;
    if (params.level?.kind !== 'model') return 0;
    // A wall on a world tile is as much a surface to count as one on the level; a hidden one is none.
    const occ = this.occluders(params.level);
    if (!occ.meshes.length && !occ.boxes && !occ.plants) return 0;
    return this.peelViews.length;
  }

  /**
   * Peel successive surfaces behind the nearest one.
   *
   * Each pass draws the structure geometry into its own depth-only target,
   * discarding anything at or in front of the previous layer, so layer *i* ends
   * up holding the (i+2)th surface along each ray. The heat pass counts how many
   * a datapoint is behind and dims per surface.
   *
   * The point of it: a single depth comparison cannot tell one wall from a whole
   * building, so every interior comes out as one uniform faint smear — which
   * loses the thing a movement heatmap of a building is for.
   */
  /**
   * The nearest structure surface, in a target of its own.
   *
   * The same geometry and the same pipeline as the depth seal at the end of the
   * scene pass, against a different attachment — and that difference is the
   * point. The scene's depth records the nearest surface of any kind, so a heat
   * pass reading it knows that *something* stands in front of a datapoint and not
   * whether it is a wall or a hillside. The two want opposite treatment: walls
   * are looked through deliberately, to read which corridor and which floor the
   * traffic was on, and terrain never is — behind a hill is the far side of the
   * map, which arrives with no depth cue and sums along the horizon into a band
   * brighter than the foreground simply because there is more of it.
   *
   * Only when the cutoff is on, so it costs nothing when off. The scene's colour
   * attachment is loaded and stored untouched: the pipeline writes it with a zero
   * mask, and it is bound only because a pipeline's targets have to match the
   * pass it runs in.
   */
  private renderStructureDepth(encoder: GPUCommandEncoder, params: FrameParams): void {
    if (!params.heat.hideBehindGround) return;
    if (!this.structDepthView || !this.sceneView) return;
    const pass = encoder.beginRenderPass({
      label: 'structure depth',
      colorAttachments: [{ view: this.sceneView, loadOp: 'load', storeOp: 'store' }],
      timestampWrites: this.prof?.writes('structdepth'),
      depthStencilAttachment: {
        view: this.structDepthView,
        depthClearValue: GPU_DEPTH_CLEAR,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    const model = params.level?.kind === 'model' ? params.level : null;
    const occ = this.occluders(model);
    const meshes = occ.meshes;
    if (model && (meshes.length > 0 || occ.boxes || occ.plants)) {
      // The structures' own uniform slots, so the slice applies here as it does
      // to the seal: a wall cut open must stop counting as a wall. And the
      // texture, as in the seal: a leaf card's cut-out texels are no wall,
      // whether or not the structures are drawn from it.
      const offsets = [false, true].map((textured) => this.pushSealUniform(params, model, textured));
      pass.setPipeline(this.structDepthPipeline);
      for (const m of meshes) {
        pass.setBindGroup(
          0,
          this.sceneBindGroup(this.structDepthPipeline, offsets[m.texture !== null ? 1 : 0]),
        );
        pass.setBindGroup(1, this.atlasBindGroup(this.structDepthPipeline, m));
        this.setMeshBuffers(pass, m);
        pass.setIndexBuffer(m.structBuffer!, 'uint32');
        pass.drawIndexed(m.structCount);
      }
      if (this.boxes && occ.boxes) {
        pass.setPipeline(this.boxes.depth);
        pass.setBindGroup(0, this.sceneBindGroup(this.boxes.depth, offsets[0]));
        pass.setBindGroup(1, this.plainAtlasGroup(this.boxes.depth));
        this.boxes.draw(pass, this.frameBoxes);
      }
      if (occ.plants) this.drawPlantStructures(pass, this.plants?.depth ?? null, offsets[this.plantAtlasArrived() ? 1 : 0], 'solid');
    }
    // Ended even with nothing drawn: the pass is what clears the target to 1.0,
    // which is what "no structure in front of anything" means, and a level with
    // no structures needs exactly that rather than last frame's contents.
    pass.end();
  }

  private peelDepthLayers(encoder: GPUCommandEncoder, params: FrameParams): void {
    const layers = this.activeLayers(params);
    if (layers === 0) return;

    let prev = this.mustDepthView();
    const occ = this.occluders(params.level);
    const meshes = occ.meshes;
    for (let i = 0; i < layers; i++) {
      // [without a texture, with one]: the cut-out test is per mesh.
      const offsets = [this.pushPeelUniform(params, false), this.pushPeelUniform(params, true)];
      const pass = encoder.beginRenderPass({
        label: `depth peel ${i}`,
        colorAttachments: [],
        // The span's ends only: a pass in between may not name a timestamp at all.
        timestampWrites: i === 0 || i === layers - 1 ? this.prof?.writes('peel', i === 0, i === layers - 1) : undefined,
        depthStencilAttachment: {
          view: this.peelViews[i],
          depthClearValue: GPU_DEPTH_CLEAR,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      pass.setPipeline(this.peelPipeline);
      const source = prev;
      for (const m of meshes) {
        const offset = offsets[m.texture !== null ? 1 : 0];
        // Keyed by the source view as well as the offset: consecutive layers
        // share an offset value only by coincidence and must not share a bind
        // group.
        pass.setBindGroup(
          0,
          this.cachedBindGroup(
            `peel:${i}:${offset}:${this.depthGeneration}`,
            this.peelPipeline.getBindGroupLayout(0),
            () => [
              { binding: 0, resource: this.uniforms.binding(offset, PEEL_UNIFORM_BYTES) },
              { binding: 1, resource: source },
            ],
          ),
        );
        pass.setBindGroup(1, this.atlasBindGroup(this.peelPipeline, m));
        pass.setVertexBuffer(0, m.vertexBuffer);
        pass.setVertexBuffer(1, m.uvBuffer);
        pass.setVertexBuffer(2, m.tileBuffer);
        pass.setIndexBuffer(m.structBuffer!, 'uint32');
        pass.drawIndexed(m.structCount);
      }
      if (this.boxes && occ.boxes) {
        const boxPeel = this.boxes.peel;
        pass.setPipeline(boxPeel);
        pass.setBindGroup(
          0,
          this.cachedBindGroup(`peelbox:${i}:${offsets[0]}:${this.depthGeneration}`, boxPeel.getBindGroupLayout(0), () => [
            { binding: 0, resource: this.uniforms.binding(offsets[0], PEEL_UNIFORM_BYTES) },
            { binding: 1, resource: source },
          ]),
        );
        pass.setBindGroup(1, this.plainAtlasGroup(boxPeel, false));
        this.boxes.draw(pass, this.frameBoxes);
      }
      const plantPeel = this.plants?.peel;
      const fp = this.framePlants;
      if (occ.plants && plantPeel && fp && this.plants) {
        const offset = offsets[this.plantAtlasArrived() ? 1 : 0];
        pass.setPipeline(plantPeel);
        pass.setBindGroup(
          0,
          this.cachedBindGroup(`peelplant:${i}:${offset}:${this.depthGeneration}`, plantPeel.getBindGroupLayout(0), () => [
            { binding: 0, resource: this.uniforms.binding(offset, PEEL_UNIFORM_BYTES) },
            { binding: 1, resource: source },
          ]),
        );
        pass.setBindGroup(1, this.plants.atlasGroup(plantPeel, this.plantAtlas()));
        this.plants.draw(pass, fp, fp.split, fp.draws, 'solid');
      }
      pass.end();
      prev = this.peelViews[i];
    }
  }

  private pushPeelUniform(params: FrameParams, textured: boolean): number {
    const u = this.scratchFor(PEEL_UNIFORM_BYTES);
    u.set(params.viewProjRel, 0);
    u[16] = this.width;
    u[17] = this.height;
    u[18] = PEEL_EPSILON_REVERSE;
    // The cut-out test, whenever the mesh's texture has arrived: foliage never
    // occludes heat, whether or not the structures are drawn from it.
    u[19] = textured ? 1 : 0;
    u.set(params.cut?.level ?? NO_CUT, 20);
    u.set(params.origin, 32);
    return this.uniforms.push(u, PEEL_UNIFORM_BYTES);
  }

  private clearHeat(encoder: GPUCommandEncoder): void {
    const pass = encoder.beginRenderPass({
      label: 'clear heat',
      colorAttachments: [
        {
          view: this.heatView!,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    pass.end();
  }

  /**
   * The heat pass, or with `dirPass` the same sprites into the direction field
   * (see webgl2/dirField.ts): its own small target, accumulated the same way.
   */
  private drawHeat(encoder: GPUCommandEncoder, params: FrameParams, dirPass = false): void {
    const alpha = Math.min(1, Math.max(0, params.blendAlpha));
    const extend = params.accumMode === 'extend';
    // Alpha of zero means "hold what is there", so there is nothing to do.
    if (params.accumMode !== 'reset' && !extend && alpha <= 0) return;
    const field = dirPass ? (this.dirField ??= new GpuDirField(this.device, this.canvasFormat, this.sampler)) : null;
    if (field) field.ensure(params, this.heatWidth, this.heatHeight, this.height);
    const format = field ? field.format : this.heatFormat;

    // A full-weight frame goes straight into the accumulator; a partial one is
    // rendered into the scratch target first and blended in afterwards. Splatting
    // a fractional frame directly would add each sprite's contribution to a total
    // 1/alpha times larger than it, which a half-float target rounds away — worse
    // the denser the pixel, which is what makes it look like the hot areas cooling.
    // A field target just made holds nothing to merge into: written straight.
    const fresh = field ? field.fresh : false;
    if (field) field.fresh = false;
    const direct = extend || params.accumMode === 'reset' || alpha >= 1 || fresh;
    const target = field ? (direct ? field.view! : field.scratchView!) : direct ? this.heatView! : this.heatScratchView!;
    const merge = () =>
      field
        ? this.mergeHeat(encoder, alpha, field.view!, field.scratchView!, field.format, `field${field.generation}`)
        : this.mergeHeat(encoder, alpha);
    // Extending adds to what is already there, so it is the one mode that must not
    // clear first — that is the whole point of it.
    if (!extend || fresh) {
      const clear = encoder.beginRenderPass({
        label: direct ? 'clear heat' : 'clear heat scratch',
        colorAttachments: [
          {
            view: target,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      clear.end();
    }
    // Heat from tiles (Stage 6) under the rows: only where the target was just cleared.
    // The rate map's target only with tiles that carry its sums (a pyramid split by group, `HeatTileDraw.rate`).
    if (!field && params.heatTiles && (!extend || fresh) && (!params.heat.rate || params.heatTiles.rate)) {
      (this.heatTiles ??= new GpuHeatTiles(this.device)).draw(encoder, target, format, params.heatTiles, params.viewProjRel, params.origin, params.cut?.data);
    }

    const weight = params.sampleWeight * params.heatGain;
    if (params.plan.length === 0) {
      if (!field) this.splitSkippedChunks = 0;
      // Nothing to splat. A partial frame still folds its (empty) estimate in, or
      // the history would not decay and a stale field would persist.
      if (!direct) merge();
      return;
    }

    // Every active filter, however many, folded into each chunk's pass bits.
    const filters = params.filters;
    this.writeFilterTable(filters);
    this.buildPassBits(encoder, params);

    // Binned where that matches the splat (heatBin.ts), and then from the load's sums where they
    // draw it as the rows would (presumGpu.ts): a level's cells and the rows of the time leaves the
    // window cuts, instead of every row.
    const lines = params.lineHeat && this.lines !== null && !field;
    const binFrame = this.binFrame(params, field !== null, lines, format, weight);
    if (!field) {
      const summed = binFrame ? this.presumPlan(encoder, params) : null;
      if (!binFrame) this.presum?.keepRows('not binned');
      if (summed) params = { ...params, plan: summed };
    }

    // Block starts differ per chunk and, like uniforms, a single buffer written
    // once per chunk would leave every chunk reading the last write. So the
    // whole plan is packed into one buffer with a per-chunk offset.
    const packedStarts: number[] = [];
    const startOffsets: number[] = [];
    for (const plan of params.plan) {
      startOffsets.push(packedStarts.length);
      const blocks = Math.min(plan.blockCount, MAX_BLOCKS);
      for (let b = 0; b < blocks; b++) packedStarts.push(plan.blockStarts[b]);
    }
    if (packedStarts.length > MAX_BLOCKS) {
      // Keep within the allocated buffer; extra chunks are dropped this frame
      // rather than corrupting the ones that fit.
      packedStarts.length = MAX_BLOCKS;
    }
    this.device.queue.writeBuffer(
      this.blockBuffer,
      0,
      new Uint32Array(packedStarts) as unknown as BufferSource,
    );

    // The volumes filter: one block for every chunk, written when it changes.
    const vol = params.volumes ?? null;
    const volKey = vol ? vol.key : '';
    if (volKey !== this.volumeKey) {
      this.volumeKey = volKey;
      const block = vol ? vol.block : new Float32Array(GPU_VOLUMES.floats);
      this.device.queue.writeTexture({ texture: this.volumeTexture }, volumeTexels(block) as unknown as BufferSource, { bytesPerRow: VOL_TEX_WIDTH * 16 }, [VOL_TEX_WIDTH, VOL_TEX_ROWS]);
    }

    // Binned: set up before the uniforms, which carry each plan entry's share of the list.
    const bin = binFrame ? this.heatBin! : null;
    const binBases = bin ? bin.begin(encoder, binFrame!, params.plan.map((p) => Math.min(p.blockCount, MAX_BLOCKS) * SAMPLE_BLOCK)) : null;
    if (!field) {
      this.heatBinned = bin !== null;
      // Not binned for a couple of seconds of drawn frames: its memory goes back.
      this.binIdle = bin ? 0 : this.binIdle + 1;
      if (this.binIdle === BIN_RELEASE_FRAMES) this.heatBin?.release();
    }

    const uniformOffsets: number[] = [];
    let splitSkipped = 0;
    params.plan.forEach((plan, index) => {
      const chunk = this.chunkAt(plan.chunk);
      if (!chunk || chunk.evicted || plan.blockCount === 0) {
        uniformOffsets.push(-1);
        return;
      }
      chunk.drawnFrame = this.drawFrame;
      // The split's and the weight's columns only; the filters read pass bits.
      const { splitSlot } = this.ensureFilterValues(
        plan.chunk,
        [],
        params.splitMode === 0 ? null : params.splitColumn,
        params.weightColumn,
      );
      // A column split whose column is not on the GPU for this chunk - it would
      // not fit, or the split has no column it can draw - leaves the chunk out
      // and counts it. It used to fall back to the group split, which drew a
      // team split under a column someone had just chosen and said nothing.
      if (params.splitMode !== 0 && splitSlot < 0) {
        splitSkipped++;
        uniformOffsets.push(-1);
        return;
      }
      const wantDirs = field !== null || ((params.direction ?? null) !== null && params.direction!.half < Math.PI);
      const hasDirs = wantDirs && this.chunkDirs(chunk) !== null;
      uniformOffsets.push(
        this.writeHeatUniform(
          params,
          chunk,
          plan,
          weight,
          filters,
          splitSlot,
          startOffsets[index],
          field ? [field.width, field.height] : null,
          hasDirs,
          binBases ? [binBases[index], plan.chunk, index, Math.min(plan.blockCount, MAX_BLOCKS) * SAMPLE_BLOCK] : null,
        ),
      );
    });

    if (bin) {
      this.binHeat(encoder, params, bin, target, format, uniformOffsets, startOffsets);
      if (!field) this.splitSkippedChunks = splitSkipped;
      if (!direct) merge();
      return;
    }

    const pass = encoder.beginRenderPass({
      label: field ? 'direction field' : 'heat',
      colorAttachments: [{ view: target, loadOp: 'load', storeOp: 'store' }],
      timestampWrites: field ? undefined : this.prof?.writes('heat'),
      // Colour only: the splat shader compares depth itself, reading the scene's
      // depth as a texture. See buildHeatPipeline.
    });
    // Line heat where there are routes to draw; points otherwise, not nothing.
    pass.setPipeline(lines ? this.lineHeatPipelineFor(format) : this.heatPipelineFor(format));

    params.plan.forEach((plan, index) => {
      const offset = uniformOffsets[index];
      if (offset < 0) return;
      const blocks = Math.min(plan.blockCount, MAX_BLOCKS);
      if (startOffsets[index] + blocks > MAX_BLOCKS) return;
      pass.setBindGroup(0, this.heatBindGroup(plan.chunk, offset, lines, format));
      pass.draw(blocks * SAMPLE_BLOCK * (lines ? 18 : 3));
    });
    pass.end();
    if (!field) this.splitSkippedChunks = splitSkipped;

    if (!direct) merge();
  }

  /** See `Renderer.splitSkippedChunks`. */
  splitSkippedChunks = 0;

  /**
   * Surface or volume heat (worldHeat.ts): this frame's rows into the world grid, the field published when the
   * planner says, then the paint into the heat target or the cloud beside it.
   */
  private drawWorldHeat(encoder: GPUCommandEncoder, params: FrameParams, wh: WorldHeatDraw): void {
    const world = (this.world ??= new GpuWorldHeat(this.device, this.sampler));
    if (!world.ensure(wh)) {
      this.clearHeat(encoder);
      return;
    }
    const kind: WorldBinKind = params.lineHeat && this.lines ? 'lines' : wh.stamp ? 'stamp' : 'bin';
    if (!world.prepare(wh.kind, kind, this.heatFormat, this.canvasFormat)) {
      this.clearHeat(encoder);
      return;
    }
    // The heat's GPU time (`?gpuprof`): from the first world pass to the paint or the cloud.
    let started = false;
    const first = () => {
      const w = !started ? this.prof?.writes('heat', true, false) : undefined;
      started = true;
      return w;
    };
    if (wh.reset || wh.plan.length > 0) {
      world.begin(encoder, wh, kind, rampFlags(params.heat.useCurve, params.heat.smoothRamp));
      if (wh.plan.length > 0) this.binWorld(encoder, params, wh, world, kind, first);
    }
    // Sums laid elsewhere (the cloud from heat bricks): written a slice a frame, then folded.
    if (wh.upload) world.uploadStep(wh, worldLookOf(params));
    if (wh.publish) world.publish(wh, worldLookOf(params));
    if (world.folding) world.step(encoder, first());
    // Drawn as the field shown was folded, not as the one being built is (`withWorldLook`).
    params = withWorldLook(params, world.frontLook);
    const depth = this.mustDepthView();
    const sprites = !!wh.sprites;
    // Nothing to show yet: the sprites drawn above stand in.
    if (!world.published) {
      if (!sprites) this.clearHeat(encoder);
      world.cloudShown = false;
      world.barsShown = false;
      return;
    }
    const fade = sprites ? Math.max(0, Math.min(1, wh.fade ?? 1)) : 1;
    const last = this.prof?.writes('heat', !started, true);
    if (wh.kind === 'bars') {
      // The sprites fade out as the bars rise; the bars have a target of their own, the heat target none.
      if (sprites) this.scaleHeat(encoder, 1 - fade);
      else this.clearHeat(encoder);
      world.drawBars(encoder, params, wh, depth, this.lutView(), this.sampler, this.width, this.height);
      world.cloudFade = fade;
    } else if (wh.kind === 'surface') {
      world.paint(encoder, params, wh, this.heatView!, this.heatFormat, depth, this.heatWidth, this.heatHeight, this.width, last, sprites, fade);
    } else {
      // The sprites fade out as the cloud fades in.
      if (sprites) this.scaleHeat(encoder, 1 - fade);
      else this.clearHeat(encoder);
      world.march(encoder, params, wh, depth, this.lutView(), this.sampler, this.heatWidth, this.heatHeight, this.width, last);
      world.cloudFade = fade;
    }
  }

  /** The heat target times `k` (the decay pass of `mergeHeat`). */
  private scaleHeat(encoder: GPUCommandEncoder, k: number): void {
    const u = this.scratchFor(16);
    u[0] = k;
    const offset = this.uniforms.push(u, 16);
    const pass = encoder.beginRenderPass({ label: 'heat fade', colorAttachments: [{ view: this.heatView!, loadOp: 'load', storeOp: 'store' }] });
    const pipeline = this.decayPipelineFor(this.heatFormat);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.cachedBindGroup(`decay:${offset}`, pipeline.getBindGroupLayout(0), () => [{ binding: 0, resource: this.uniforms.binding(offset, 16) }]));
    pass.draw(3);
    pass.end();
  }

  /** Takes sums laid elsewhere (`WorldHeatDraw.upload`: the cloud from heat bricks). */
  get worldHeatUpload(): boolean {
    return true;
  }

  /** The version of `WorldHeatDraw.upload` last written whole (0: none), and whether one is being written. */
  get worldHeatUploaded(): number {
    return this.world?.uploadedVersion ?? 0;
  }

  get worldHeatUploading(): boolean {
    return !!this.world?.uploadPending;
  }

  /** Whether a paint or cloud field is shown (the engine keeps the sprites until one is). */
  get worldHeatShown(): boolean {
    return !!this.world?.published;
  }

  private lutViewCache: GPUTextureView | null = null;
  private lutView(): GPUTextureView {
    return (this.lutViewCache ??= this.lutTexture.createView());
  }

  /** The world bin: every row of the planner's slice, by the splat's rules, into the grid. */
  private binWorld(encoder: GPUCommandEncoder, params: FrameParams, wh: WorldHeatDraw, world: GpuWorldHeat, kind: WorldBinKind, first: () => GPUComputePassTimestampWrites | undefined): void {
    const filters = params.filters;
    this.writeFilterTable(filters);
    this.buildPassBits(encoder, { ...params, plan: wh.plan });
    const packed: number[] = [];
    const starts: number[] = [];
    for (const plan of wh.plan) {
      starts.push(packed.length);
      const blocks = Math.min(plan.blockCount, MAX_BLOCKS);
      for (let b = 0; b < blocks && packed.length < MAX_BLOCKS; b++) packed.push(plan.blockStarts[b]);
    }
    // By the cut this build was started with, not where it is by now.
    const taken: FrameParams = { ...params, cut: { level: null, data: wh.cut ?? null } };
    this.worldBlocks ??= this.device.createBuffer({ label: 'world heat blocks', size: MAX_BLOCKS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(this.worldBlocks, 0, new Uint32Array(packed) as unknown as BufferSource);
    const wedges = kind !== 'bin' && !!params.direction && params.direction.half < Math.PI;
    const used = WORLD_BIN_BINDINGS[kind];
    const pipeline = world.binPipeline(kind);
    const jobs: Array<{ group: GPUBindGroup; rows: number }> = [];
    wh.plan.forEach((plan, index) => {
      const chunk = this.chunks[plan.chunk];
      const blocks = Math.min(plan.blockCount, MAX_BLOCKS);
      if (!chunk || chunk.evicted || blocks === 0 || starts[index] + blocks > MAX_BLOCKS) return;
      chunk.drawnFrame = this.drawFrame;
      const { splitSlot } = this.ensureFilterValues(plan.chunk, [], params.splitMode === 0 ? null : params.splitColumn, params.weightColumn);
      if (params.splitMode !== 0 && splitSlot < 0) return;
      const hasDirs = wedges && this.chunkDirs(chunk) !== null;
      const rows = blocks * SAMPLE_BLOCK;
      const offset = this.writeHeatUniform(taken, chunk, plan, wh.weight, filters, splitSlot, starts[index], null, hasDirs, [0, plan.chunk, index, rows]);
      const group = this.cachedBindGroup(
        `world:${kind}:${plan.chunk}:${chunk.filterKey}:${offset}:${world.generation}:${chunk.passBits ? 'p' : ''}:${chunk.dirs ? 'd' : ''}:${chunk.lineStarts ? 'l' : ''}`,
        pipeline.getBindGroupLayout(0),
        () => [
          ...(kind === 'lines' ? [{ binding: 14, resource: { buffer: chunk.lineStarts ?? this.emptyStorage } }] : []),
          ...this.heatEntries(chunk, offset, this.worldBlocks!).filter((e) => used.has(e.binding)),
          ...world.binEntries(),
        ],
      );
      jobs.push({ group, rows });
    });
    if (!jobs.length) return;
    const pass = encoder.beginComputePass({ label: 'world heat bin', timestampWrites: first() });
    pass.setPipeline(pipeline);
    for (const j of jobs) {
      pass.setBindGroup(0, j.group);
      const groups = Math.ceil(j.rows / 256);
      const x = Math.min(groups, 32768);
      pass.dispatchWorkgroups(x, Math.ceil(groups / x));
    }
    pass.end();
  }

  /** Start compiling what surface or volume heat needs (worldHeat.ts); true once it can be drawn. */
  worldHeatPrepare(kind: WorldHeatDraw['kind'], lines: boolean, stamp: boolean): boolean {
    const world = (this.world ??= new GpuWorldHeat(this.device, this.sampler));
    if (world.failed) return false;
    const bin: WorldBinKind = lines && this.lines ? 'lines' : stamp ? 'stamp' : 'bin';
    // Both widths of the heat target: team colours switch it, and the paint for the other is then ready too.
    const wide = this.heatF32 ? 'rgba32float' : 'rgba16float';
    const narrow = this.heatF32 ? 'r32float' : 'r16float';
    const a = world.prepare(kind, bin, narrow, this.canvasFormat);
    const b = kind === 'surface' ? world.prepare(kind, bin, wide, this.canvasFormat) : true;
    return a && b;
  }

  /** Surface and volume heat switched off: the grid's memory goes back. */
  releaseWorldHeat(): void {
    if (!this.world) return;
    this.world.release();
    this.world.cloudShown = false;
    this.world.barsShown = false;
  }

  /** A new field is being folded over frames: frames are wanted until it is shown. */
  get worldHeatFolding(): boolean {
    return !!this.world?.folding;
  }

  /** Fields shown so far: goes up each time a fold finishes. */
  get worldHeatSwaps(): number {
    return this.world?.swaps ?? 0;
  }

  /** The heat list's size against the card's limits (heatBin.ts, `listRowsFor`). */
  get heatList(): { rows: number; max: number; rounds: number } | null {
    const b = this.heatBin;
    return b ? { rows: b.listRows, max: listMaxRows(this.device.limits), rounds: Math.max(1, b.rounds.length) } : null;
  }

  /** GPU memory the world grid holds (surface and volume heat). */
  get worldHeatBytes(): number {
    return this.world?.bytes ?? 0;
  }

  /** The limits the world grid is sized within. */
  get worldHeatLimits(): { maxBinding: number; max3D: number } {
    const l = this.device.limits;
    return { maxBinding: Math.min(l.maxStorageBufferBindingSize, l.maxBufferSize), max3D: l.maxTextureDimension3D };
  }

  /**
   * This frame's binning, or null to splat. Binned only where it matches the
   * splat (see heatBin.ts): point heat, no wedges, no rate map, and in
   * orthographic a radius the fold reaches. With `heatBinMode` 'auto', only
   * where the rows outnumber the texels enough for binning to be the cheaper.
   */
  /** A chunk of the load, or the sums' active level as one (`PRESUM_CHUNK`). */
  private chunkAt(i: number): GpuChunk | undefined {
    return i === PRESUM_CHUNK ? (this.presumChunk ?? undefined) : this.chunks[i];
  }

  /** The sums, a step a frame once the load is in; built again when the load's chunks change. */
  private presumStep(encoder: GPUCommandEncoder, params: FrameParams): void {
    const ps = this.presum;
    if (!ps || this.heatBinMode === 'off' || this.fullNative) return;
    const sources = this.chunks.map((c) => (c.evicted ? null : c.positions));
    if (sources.length !== this.presumSources.length || sources.some((b, i) => b !== this.presumSources[i])) {
      this.presumSources = sources.filter((b): b is GPUBuffer => b !== null);
      if (this.presumSources.length !== sources.length) this.presumSources = [];
      ps.invalidate();
      this.presumChunk = null;
    }
    const room = Math.min(PRESUM_WEB_BYTES * 2, Math.max(0, this.gpuBudgetBytes - this.gpuBytesUsed)) / 2;
    ps.step(
      encoder,
      this.chunks.map((c) => (c.evicted ? null : c)),
      Math.max(1, params.heat.teamCount),
      room,
    );
  }

  /** The frame's plan from the sums (`GpuPresum.plan`), or null where the rows are drawn (`presum.why`). */
  private presumPlan(encoder: GPUCommandEncoder, params: FrameParams): ChunkDrawPlan[] | null {
    const ps = this.presum;
    if (!ps) return null;
    const why =
      params.lifetime !== null
        ? 'lifetimes'
        : params.volumes
          ? 'volumes'
          : params.cut?.data
            ? 'cut'
            : params.filters.length > 0
              ? 'filters'
              : params.weightColumn
                ? 'value weight'
                : params.splitMode !== 0
                  ? 'split by a column'
                  : (params.useTeamSign || params.heat.teamColors || params.mode === 'heat-difference') && ps.groupsMerged
                    ? 'groups summed together'
                    : params.sampleWeight !== 1
                      ? 'a sampled plan'
                      : null;
    if (why) {
      ps.keepRows(why);
      return null;
    }
    const view = {
      perspective: params.perspective,
      proj5: params.proj[5],
      heatW: this.heatWidth,
      heatH: this.heatHeight,
      maxPx: Math.max(1, params.heat.maxPixelRadius * (this.heatHeight / Math.max(1, this.height))),
      radius: params.heat.radius,
      camera: [params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]] as [number, number, number],
      ground: params.heat.groundProjected,
    };
    const plan = ps.plan(
      params.plan,
      (i) => {
        const c = this.chunks[i];
        return c && !c.evicted ? { start: c.start, rows: c.rows } : null;
      },
      view,
      PRESUM_CHUNK,
      encoder,
    );
    if (!plan || plan.length > BIN_SLOTS) {
      if (plan) ps.keepRows('too many plan entries');
      return null;
    }
    const k = ps.active!;
    const level = ps.levels[k];
    const key = `presum:${ps.generation}:${k}`;
    if (this.presumChunk?.filterKey !== key) {
      this.presumChunk = {
        positions: level.positions,
        start: 0,
        lineStarts: null,
        times: null,
        rows: level.cells,
        aabbMin: [...ps.boxMin],
        aabbSize: [...ps.boxSize],
        timeMin: 0,
        timeScale: 1,
        lifeScale: 1,
        filterValues: level.weights,
        filterKey: key,
        filterSlots: 1,
        splitSlot: -1,
        weightSlot: 0,
        dirs: null,
        passBits: null,
        passKeys: [],
        drawnFrame: 0,
        evicted: false,
      };
    }
    return plan;
  }

  /** The heat's sums: what they hold and whether the last frame drew from them (the desktop app's `heatSums`). */
  get heatSums(): HeatSums | null {
    return this.presum ? this.presum.json() : null;
  }

  private binFrame(params: FrameParams, field: boolean, lines: boolean, format: GPUTextureFormat, weight: number): BinFrame | null {
    const bin = this.heatBin;
    if (this.heatBinMode === 'off' || !bin || !bin.canDraw(format) || field || lines || params.heat.rate) return null;
    if (params.direction && params.direction.half < Math.PI) return null;
    if (params.plan.length > BIN_SLOTS) return null;
    // Sprites so wide that most would be splatted from the list anyway, and past
    // its capacity binned at the fold's widest: splatted, all of them.
    if ((params.spriteTexels ?? 0) > BIN_TYPICAL_MAX) return null;
    const tpp = this.heatHeight / Math.max(1, this.height);
    const minR = Math.max(Math.min(1, params.heat.minPixelRadius), params.heat.minPixelRadius * tpp);
    const maxR = Math.max(1, params.heat.maxPixelRadius * tpp);
    let uniformRadius = 0;
    if (!params.perspective) {
      // Every row the same size: the shader's radius with no depth to divide by.
      uniformRadius = Math.min(maxR, Math.max(minR, params.heat.radius * params.proj[5] * this.heatHeight * 0.5));
      if (uniformRadius > BIN_RMAX) return null;
    }
    if (this.heatBinMode === 'auto') {
      let rows = 0;
      for (const p of params.plan) rows += Math.min(p.blockCount, MAX_BLOCKS) * SAMPLE_BLOCK;
      if (rows < this.heatWidth * this.heatHeight * BIN_MIN_ROWS_PER_TEXEL) return null;
    }
    const frame: BinFrame = {
      width: this.heatWidth,
      height: this.heatHeight,
      perspective: params.perspective,
      uniformRadius,
      signed: params.useTeamSign || params.heat.signed || params.mode === 'heat-difference',
      team: params.heat.teamColors,
      weight,
      centre: params.heat.centerIntensity,
      edge: params.heat.edgeIntensity,
      falloff: Math.max(0.01, params.heat.falloff),
      rampFlags: rampFlags(params.heat.useCurve, params.heat.smoothRamp),
      curveDirty: params.curveLutDirty,
      occlusion: null,
    };
    // The occlusion the splat's uniforms carry (writeHeatUniform): rows across its edges are binned with their depth.
    const dim = params.level ? Math.max(0, Math.min(1, params.heat.occlusion)) : 0;
    const cut = params.heat.hideBehindGround && this.structDepthView !== null;
    if (dim > 0 || cut) {
      frame.occlusion = { dim, extra: params.heat.occludedExtra, floor: params.heat.occlusionFloor, layers: this.activeLayers(params), cut, depthScale: this.heatWidth > 0 ? this.width / this.heatWidth : 1 };
    }
    // Bound always (the fold's layout has them), each falling back to the scene's as the splat's.
    const depth = this.mustDepthView();
    bin.setDepth(
      [depth, this.structDepthView ?? depth, this.peelViews[0] ?? depth, this.peelViews[1] ?? depth, this.peelViews[2] ?? depth],
      `${this.depthGeneration}:${this.peelViews.length}:${this.structDepthView ? 1 : 0}`,
    );
    return bin.fits(frame) ? frame : null;
  }

  /** The binned heat pass: bin every plan entry, resolve, then fold and splat the listed rows into `target`. */
  private binHeat(
    encoder: GPUCommandEncoder,
    params: FrameParams,
    bin: GpuHeatBin,
    target: GPUTextureView,
    format: GPUTextureFormat,
    uniformOffsets: number[],
    startOffsets: number[],
  ): void {
    // In rounds whose listed rows all fit the list (`listRounds`): a round's rows
    // are binned, then its listed ones splatted, before the next round is binned
    // into the same list. One round unless the card's limits hold fewer rows (`listMaxRows`).
    const rounds = bin.rounds.length ? bin.rounds : [params.plan.map((_, i) => i)];
    rounds.forEach((round, r) => {
      const last = r === rounds.length - 1;
      const cpass = encoder.beginComputePass({ label: 'heat bin', timestampWrites: r === 0 ? this.prof?.writes('heat', true, false) : undefined });
      cpass.setPipeline(bin.binPipeline!);
      for (const index of round) {
        const plan = params.plan[index];
        const offset = uniformOffsets[index];
        if (offset < 0) continue;
        const blocks = Math.min(plan.blockCount, MAX_BLOCKS);
        if (startOffsets[index] + blocks > MAX_BLOCKS) continue;
        cpass.setBindGroup(0, this.binBindGroup(plan.chunk, offset, bin));
        const groups = Math.ceil((blocks * SAMPLE_BLOCK) / 256);
        const x = Math.min(groups, 32768);
        cpass.dispatchWorkgroups(x, Math.ceil(groups / x));
      }
      bin.listDraws(cpass, format);
      if (last) bin.resolve(cpass, format);
      cpass.end();
      const pass = encoder.beginRenderPass({
        label: 'heat fold',
        colorAttachments: [{ view: target, loadOp: 'load', storeOp: 'store' }],
        timestampWrites: last ? this.prof?.writes('heat', false, true) : undefined,
      });
      if (last) bin.fold(pass, format);
      pass.setPipeline(bin.listPipeline(format));
      for (const index of round) {
        const offset = uniformOffsets[index];
        if (offset < 0) continue;
        pass.setBindGroup(0, this.heatBindGroup(params.plan[index].chunk, offset, false, format, bin));
        pass.drawIndirect(bin.args, index * 16);
      }
      pass.end();
    });
  }

  private binBindGroup(chunkIndex: number, offset: number, bin: GpuHeatBin): GPUBindGroup {
    const chunk = this.chunkAt(chunkIndex)!;
    const pipeline = bin.binPipeline!;
    return this.cachedBindGroup(
      `heat:bin:${chunkIndex}:${chunk.filterKey}:${offset}:${this.depthGeneration}:${bin.generation}:${chunk.passBits ? 'p' : ''}`,
      pipeline.getBindGroupLayout(0),
      () => [
        ...this.heatEntries(chunk, offset, this.blockBuffer).filter((e) => e.binding !== 7 && e.binding !== 8 && e.binding !== 16),
        ...bin.binEntries(),
      ],
    );
  }

  /**
   * Fold the scratch estimate into the accumulator: `acc = acc*(1-a) + scratch*a`.
   *
   * A multiply then an add, so the accumulator's precision no longer depends on
   * how many frames have been merged. Doing it inside the splat instead makes
   * every sprite's contribution 1/n of the running total, and on a half-float
   * target those simply round away.
   */
  private mergeHeat(
    encoder: GPUCommandEncoder,
    alpha: number,
    view = this.heatView!,
    scratch = this.heatScratchView!,
    format = this.heatFormat,
    key = 'heat',
  ): void {
    // Decay what is already there.
    const decayU = this.scratchFor(16);
    decayU[0] = 1 - alpha;
    const decayOffset = this.uniforms.push(decayU, 16);
    const decay = encoder.beginRenderPass({
      label: 'heat decay',
      colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
    });
    const decayPipeline = this.decayPipelineFor(format);
    decay.setPipeline(decayPipeline);
    decay.setBindGroup(
      0,
      this.cachedBindGroup(
        `decay:${decayOffset}`,
        decayPipeline.getBindGroupLayout(0),
        () => [{ binding: 0, resource: this.uniforms.binding(decayOffset, 16) }],
      ),
    );
    decay.draw(3);
    decay.end();

    // Add alpha of this frame's estimate.
    const addU = this.scratchFor(16);
    addU[0] = alpha;
    const addOffset = this.uniforms.push(addU, 16);
    const add = encoder.beginRenderPass({
      label: 'heat merge',
      colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
    });
    const mergePipeline = this.mergePipelineFor(format);
    add.setPipeline(mergePipeline);
    add.setBindGroup(
      0,
      this.cachedBindGroup(
        `merge:${key}:${format}:${addOffset}:${this.targetGeneration}`,
        mergePipeline.getBindGroupLayout(0),
        () => [
          { binding: 0, resource: this.uniforms.binding(addOffset, 16) },
          { binding: 1, resource: scratch },
        ],
      ),
    );
    add.draw(3);
    add.end();
  }

  private composite(encoder: GPUCommandEncoder, params: FrameParams): void {
    // Heat weighed by a net value is signed too (render/valueWeight.ts).
    const signed = params.mode === 'heat-difference' || params.heat.signed;
    const u = this.scratchFor(COMPOSITE_UNIFORM_BYTES);
    // Every accumulation mode stores the estimate itself rather than a running
    // total, so the only thing left to undo is the half-float range scaling.
    u[0] = 1 / Math.max(1e-9, params.heatGain);
    u[1] = params.heat.saturation;
    u[2] = signed ? 1 : 0;
    u[3] = params.heat.response;
    u[4] = params.heat.floor;
    // Depth of field. A max blur of 0 switches the whole gather off in the shader.
    const dof = params.dof;
    u[5] = dof ? dof.maxBlur : 0;
    u[6] = dof?.focus ?? 1;
    u[7] = dof?.aperture ?? 1;
    u[8] = params.near;
    u[9] = params.far;
    u[10] = 1 / Math.max(1, this.width);
    u[11] = 1 / Math.max(1, this.height);
    u[12] = params.perspective ? 1 : 0;
    u[13] = params.heat.teamColors ? 1 : 0;
    u[14] = params.heat.teamBoost;
    // The rate map's (render/rateMap.ts): composite-only, so moving them never restarts the accumulation.
    const rate = params.heat.rate;
    u[15] = rate ? 1 : 0;
    u[16] = rate?.overall ?? 0.5;
    u[17] = rate?.prior ?? 0;
    u[18] = rate?.minSamples ?? 0;
    u[19] = rate?.span ?? 1;
    const offset = this.uniforms.push(u, COMPOSITE_UNIFORM_BYTES);

    const group = this.cachedBindGroup(
      `composite:${offset}:${this.targetGeneration}`,
      this.compositePipeline.getBindGroupLayout(0),
      () => [
        { binding: 0, resource: this.uniforms.binding(offset, COMPOSITE_UNIFORM_BYTES) },
        { binding: 1, resource: this.sceneView! },
        { binding: 2, resource: this.heatView! },
        { binding: 3, resource: this.lutTexture.createView() },
        { binding: 4, resource: this.sampler },
        { binding: 5, resource: this.depthView! },
      ],
    );

    // Lines over the picture, the heat included (`FrameParams.topVerts`): in the same pass, after it.
    const top = params.topVerts && params.topVertCount ? this.topLines(params, params.topVerts, params.topVertCount) : null;
    const topStatic = params.topStatic && params.topStatic.count ? this.topStaticLines(params, params.topStatic) : null;
    // Not when they went under the units, in the scene (`FrameParams.objectivesUnder`).
    const topTris = params.topTris && params.topTriCount && !params.objectivesUnder ? this.topTriangles(params, params.topTris, params.topTriCount) : null;
    const zones = params.objectivesUnder ? null : params.objectiveZones;
    if (zones) {
      this.zones ??= new GpuZones(this.device, SCENE_FORMAT, DEPTH_FORMAT, this.canvasFormat);
      this.zones.prepare(params, zones, 'top');
    }
    const spawns = params.spawnMarks && params.spawnMarks.count ? params.spawnMarks : null;
    if (spawns) {
      this.spawnMarks ??= this.later!.spawnMarks();
      this.spawnMarks.prepare(params, spawns);
    }

    // Where the volumes cut the level, from the scene's depth (render/volumeContours.ts).
    const contours = params.volumeContours && params.level && this.depthView ? params.volumeContours : null;
    if (contours) {
      this.volumeContours ??= this.later!.volumeContours();
      this.volumeContours.prepare(params, contours, this.depthView!, this.width, this.height);
    }

    const target = this.context.getCurrentTexture();
    this.debug.compositeTarget = `${target.width}x${target.height} ${target.format}`;

    const runPass = (view: GPUTextureView) => {
      const pass = encoder.beginRenderPass({
        label: 'composite',
        colorAttachments: [
          {
            view,
            // A deliberately non-black clear: if this colour reaches the screen
            // the pass ran and the shader is at fault; if nothing does,
            // presentation is.
            clearValue: this.debug.clearProbe
              ? { r: 0.9, g: 0.1, b: 0.4, a: 1 }
              : { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        timestampWrites: this.prof?.writes('composite'),
      });
      if (!this.debug.clearProbe) {
        pass.setPipeline(this.compositePipeline);
        pass.setBindGroup(0, group);
        pass.draw(3);
        // The cloud of volume heat over the picture (worldHeat.ts), under the lines and marks drawn on top.
        if (this.world?.cloudShown) this.world.drawCloud(pass, this.canvasFormat);
        if (contours && this.volumeContours) this.volumeContours.draw(pass);
        if (params.mode !== 'team') this.dirField?.draw(pass, params, this.width, this.height);
        if (topTris) {
          pass.setPipeline(topTris.pipeline);
          pass.setBindGroup(0, topTris.group);
          pass.setVertexBuffer(0, topTris.buffer);
          pass.draw(topTris.count);
        }
        if (zones && this.zones) this.zones.draw(pass, zones, 'top');
        if (spawns && this.spawnMarks) this.spawnMarks.draw(pass, spawns);
        for (const l of [top, topStatic]) {
          if (!l) continue;
          pass.setPipeline(l.pipeline);
          pass.setBindGroup(0, l.group);
          pass.setVertexBuffer(0, l.buffer);
          pass.draw(l.count);
        }
      }
      pass.end();
    };

    const post = params.post ?? null;
    const postSrc = post ? (this.post ??= this.later!.post()).begin(this.width, this.height, post.quality) : null;
    if (post && postSrc && this.post && this.depthView) {
      runPass(postSrc);
      this.post.run(encoder, params, post, this.depthView, SCENE_CLEAR, target.createView());
    } else {
      runPass(target.createView());
    }
    this.debug.composites++;

    // Repeat into an offscreen copy when a capture is pending. Compositing twice
    // is cheaper and far simpler than reading back the swapchain, which WebGPU
    // does not allow.
    if (this.captureWanted) {
      const shot = (this.capture ??= new CaptureTarget(this.device, this.canvasFormat));
      shot.ensure(this.width, this.height);
      if (shot.texture && shot.buffer) {
        if (post && postSrc && this.post && this.depthView) this.post.finalInto(encoder, this.depthView, shot.texture.createView());
        else runPass(shot.texture.createView());
        encoder.copyTextureToBuffer({ texture: shot.texture }, { buffer: shot.buffer, bytesPerRow: shot.stride }, [shot.width, shot.height]);
        this.captureReady = true;
      }
      this.captureWanted = false;
    }
  }

  private capture: CaptureTarget | null = null;
  private captureWanted = false;
  private captureReady = false;

  async captureFrame(): Promise<CapturedFrame | null> {
    this.captureWanted = true;
    this.captureReady = false;
    // Wait for a frame that actually renders; the engine skips frames when a
    // converged view has nothing new to draw.
    for (let i = 0; i < 240 && !this.captureReady; i++) {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    }
    const shot = this.capture;
    if (!this.captureReady || !shot?.buffer) return null;
    const { width, height, stride, buffer } = shot;

    await this.device.queue.onSubmittedWorkDone();
    await buffer.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buffer.getMappedRange());
    const rgba = new Uint8Array(width * height * 4);
    const bgra = this.canvasFormat.startsWith('bgra');
    for (let y = 0; y < height; y++) {
      const row = y * stride;
      const out = y * width * 4;
      for (let x = 0; x < width; x++) {
        const s = row + x * 4;
        const d = out + x * 4;
        // The swapchain format is usually BGRA on Windows; normalise it.
        rgba[d] = bgra ? src[s + 2] : src[s];
        rgba[d + 1] = src[s + 1];
        rgba[d + 2] = bgra ? src[s] : src[s + 2];
        rgba[d + 3] = src[s + 3];
      }
    }
    buffer.unmap();
    return { width, height, rgba };
  }

  // ---------------------------------------------------------------- uniforms

  private scratchFor(bytes: number): Float32Array {
    // The ring copies a fixed byte count from offset 0, so the scratch must be
    // at least one slot wide regardless of the struct being written.
    const floats = Math.max(64, bytes / 4);
    if (this.scratch.length < floats) {
      this.scratch = new Float32Array(floats);
      this.scratchU32 = new Uint32Array(this.scratch.buffer);
    }
    this.scratch.fill(0);
    return this.scratch;
  }

  /**
   * Write one scene uniform slot and return its offset.
   *
   * The line, cube, look, mesh and wire shaders all read the same struct layout,
   * so one writer serves them; `tint` and `fresnel` are ignored by the ones that
   * do not declare them.
   */
  private pushSceneUniform(
    params: FrameParams,
    fadeStart: number,
    fadeEnd: number,
    size: number,
    brightness: number,
    tint: [number, number, number] = [1, 1, 1],
    fresnel = 0,
    relief: LevelDraw['relief'] | null = null,
    flat = false,
    vertexColour = false,
    texture: boolean | 1 | 2 = false,
    cut: Float32Array | null | undefined = params.cut?.level,
  ): number {
    const u = this.scratchFor(SCENE_UNIFORM_BYTES);
    u.set(params.viewProjRel, 0);
    u[16] = params.cameraPos[0];
    u[17] = params.cameraPos[1];
    u[18] = params.cameraPos[2];
    // The figures' spinning parts' clock (camera.w): seconds, wrapped before float32 loses the fraction.
    u[19] = spinSeconds();
    u[20] = fadeStart;
    u[21] = fadeEnd;
    u[22] = size;
    u[23] = brightness;
    u[24] = tint[0];
    u[25] = tint[1];
    u[26] = tint[2];
    u[27] = fresnel;
    // Ground relief: null for anything that is not the ground, which is every
    // caller except the level's own surface pass.
    u[28] = relief ? relief.slope : 0;
    u[29] = relief ? relief.contourSpacing : 0;
    u[30] = relief ? relief.contourStrength : 0;
    u[31] = relief ? relief.contourIndexEvery : 0;
    u[32] = relief ? relief.elevationRange : 0;
    u[33] = relief ? relief.lowY : 0;
    u[34] = relief ? relief.highY : 1;
    // Spare lane of the elevation vector: face normals from derivatives, for
    // welded structure geometry whose interpolated normals round off every
    // corner. Never for the ground, which is a sampled height grid.
    u[35] = flat ? 1 : 0;
    // The cut: the level's own for every pass of it; what is recorded on it and what is laid over the picture say theirs.
    const c = cut ?? NO_CUT;
    for (let k = 0; k < 4; k++) u[36 + k] = c[k];
    for (let k = 4; k < CUT_LANES; k++) u[44 + k] = c[k];
    // The distance cull, applied to the level as well as the heat. See cullsAway
    // in the mesh and wire shaders.
    const cull = params.heat.cullGeometry;
    u[40] = params.cameraForward[0];
    u[41] = params.cameraForward[1];
    u[42] = params.cameraForward[2];
    u[43] = params.heat.cullPlanar ? 1 : 0;
    u[44] = cull ? Math.max(0, params.heat.cullNear) : 0;
    u[45] = cull ? Math.max(0, params.heat.cullFar) : 0;
    // Captured colour, for the ground pass only. Water and structures carry
    // their own tints and pass false, so a level in colour still reads as a
    // level rather than as three unrelated colour schemes.
    u[46] = vertexColour ? 1 : 0;
    // The texture: 1 (or true) for the ground, whose lighting the shader
    // softens, 2 for textured structures, whose it does not. Passed only for a
    // mesh whose texture has arrived - the level's atlas once decoded, a tile's
    // image - so a pass over meshes that differ takes one slot for each.
    u[47] = texture ? (texture === 2 ? 2 : 1) : 0;
    // The follow cut (followCut.ts): the level's passes leave out what stands between the camera and who it follows.
    u.set(NO_FOLLOW_CUT, 56);
    if (params.followCut) u.set(params.followCut, 56);
    return this.uniforms.push(u, SCENE_UNIFORM_BYTES);
  }

  private writeHeatUniform(
    params: FrameParams,
    chunk: GpuChunk,
    plan: FrameParams['plan'][number],
    weight: number,
    filters: ActiveFilter[],
    splitSlot: number,
    blockBase: number,
    fieldSize: [number, number] | null = null,
    hasDirs = false,
    binLanes: [number, number, number, number] | null = null,
  ): number {
    const u = this.scratchFor(HEAT_UNIFORM_BYTES);
    const i = this.scratchU32;
    u.set(params.viewProjRel, 0);
    const passW = fieldSize ? fieldSize[0] : this.heatWidth;
    const passH = fieldSize ? fieldSize[1] : this.heatHeight;
    u[16] = passW;
    u[17] = passH;
    // The clamps are screen pixels, so in texels of a lower heat resolution
    // they shrink with it: a clamp in texels let a sprite grow on screen as the
    // resolution fell and made a coarser level no cheaper. Never below a texel,
    // or a sprite could fall between texels and lose its heat.
    const texelsPerPixel = passH / Math.max(1, this.height);
    // A direction-field cell is many pixels: a sprite under most of one is held
    // at three quarters of a cell, so it lands on a cell centre and keeps its
    // heat by area rather than falling between them (see the WebGL2 renderer).
    u[18] = fieldSize ? 0.75 : Math.max(Math.min(1, params.heat.minPixelRadius), params.heat.minPixelRadius * texelsPerPixel);
    u[19] = Math.max(1, params.heat.maxPixelRadius * texelsPerPixel);
    u[20] = chunk.aabbMin[0];
    u[21] = chunk.aabbMin[1];
    u[22] = chunk.aabbMin[2];
    // Spare lane of the AABB vec4; see the struct comment in the shader.
    u[23] = params.lifetime?.fadeOut ?? 0;
    u[24] = chunk.aabbSize[0];
    u[25] = chunk.aabbSize[1];
    u[26] = chunk.aabbSize[2];
    // Spare lane again: how many groups the hue circle is divided between.
    u[27] = Math.max(1, params.heat.teamCount);
    u[28] = params.heat.radius;
    u[29] = params.proj[5];
    u[30] = params.heat.centerIntensity;
    u[31] = params.heat.edgeIntensity;
    u[32] = Math.max(0.01, params.heat.falloff);
    u[33] = weight;
    u[34] = params.heat.groundY;
    u[35] = params.lifetime?.now ?? 0;
    u[36] = chunk.timeMin;
    u[37] = chunk.timeScale;
    u[38] = chunk.lifeScale;
    u[39] = params.lifetime?.defaultLifetime ?? 0;

    const useLifetime = params.lifetime !== null && chunk.times !== null;
    let flags = 0;
    if (params.perspective) flags |= FLAG_PERSPECTIVE;
    if (params.heat.groundProjected) flags |= FLAG_GROUND_PROJECTED;
    if (params.useTeamSign) flags |= FLAG_USE_TEAM_SIGN;
    if (useLifetime) flags |= FLAG_USE_LIFETIME;
    if (params.heat.smoothRamp) flags |= FLAG_SMOOTH_RAMP;
    if (params.heat.useCurve) flags |= FLAG_USE_CURVE;
    if (params.heat.teamColors) flags |= FLAG_TEAM_COLORS;
    if (params.heat.rate) flags |= FLAG_RATE;
    if (params.heat.zoomInvariant) flags |= FLAG_CONSERVE;
    if (hasDirs) flags |= FLAG_HAS_DIRS;
    i[40] = plan.minRow;
    i[41] = Math.min(plan.maxRow, chunk.rows);
    i[42] = BLOCK_SHIFT;
    i[43] = flags;

    // Filtered by the chunk's pass bits, when there are filters and the bits
    // hold something usable (`buildPassBits`).
    i[44] = filters.length > 0 && chunk.passBits && chunk.passKeys.length > 0 ? 1 : 0;
    i[45] = 0;
    i[46] = 0;
    i[47] = 0;
    for (let s = 48; s < 56; s++) u[s] = 0;
    // Binning (heatBin.ts): the list base, the chunk, the plan slot and the rows dispatched, in spare lanes.
    if (binLanes) {
      i[45] = binLanes[0];
      i[46] = binLanes[1];
      i[47] = binLanes[2];
      i[48] = binLanes[3];
    }
    // Rows per packed filter slot, then this chunk's block-start base.
    i[56] = chunk.rows;
    i[57] = blockBase;
    // Written through the float view so the shader's bitcast reads it back
    // unchanged; `i` and `u` alias the same scratch buffer.
    u[58] = params.heat.cullFar;
    // Split mode and the slot its column landed in, packed into one lane: mode in
    // the low byte, slot above it. A column split never gets here without its
    // column: the caller leaves such a chunk out (see the heat pass).
    i[59] = params.splitMode | (Math.max(0, splitSlot) << 8);
    u[60] = params.cameraPos[0];
    u[61] = params.cameraPos[1];
    u[62] = params.cameraPos[2];
    u[63] = params.heat.cullNear;
    u[64] = params.splitPositive[0];
    u[65] = params.splitPositive[1];
    u[66] = params.splitNegative[0];
    u[67] = params.splitNegative[1];
    // Occlusion against the level, and how to read the scene depth when the heat
    // target has been throttled below canvas resolution.
    u[68] = params.level ? Math.max(0, Math.min(1, params.heat.occlusion)) : 0;
    u[69] = params.near;
    u[70] = params.far;
    u[71] = this.heatWidth > 0 ? this.width / this.heatWidth : 1;
    // The data's cut (cut/draw.ts): its first lanes here, the rest at the end of the struct.
    const cut = params.cut?.data ?? NO_CUT;
    for (let k = 0; k < 4; k++) u[72 + k] = cut[k];
    for (let k = 4; k < CUT_LANES; k++) u[104 + k] = cut[k];
    // Per-surface dimming beyond the first, the visibility floor, and how many
    // peeled layers actually hold geometry this frame.
    u[76] = params.heat.occludedExtra;
    u[77] = params.heat.occlusionFloor;
    u[78] = this.activeLayers(params);
    // Cut points behind the terrain rather than dimming them. See structDepth in
    // the shader.
    u[79] = params.heat.hideBehindGround && this.structDepthView ? 1 : 0;
    // The view axis and whether the cull measures along it. See cullPlane.
    u[80] = params.cameraForward[0];
    u[81] = params.cameraForward[1];
    u[82] = params.cameraForward[2];
    u[83] = params.heat.cullPlanar ? 1 : 0;
    // The team palette: which group abstains from the hue, and the stride that
    // keeps neighbouring ids off neighbouring hues.
    u[84] = params.heat.teamNeutral;
    u[85] = Math.max(1, params.heat.teamSlices);
    // The weight of a positive row and of a negative one; see sideScales.
    u[86] = params.splitScale[0];
    u[87] = params.splitScale[1];
    // The box line heat's segment starts are quantised to.
    const box = this.lines;
    u[88] = box ? box.min[0] : 0;
    u[89] = box ? box.min[1] : 0;
    u[90] = box ? box.min[2] : 0;
    // Playback: the playhead and the tail's length; a tail of 0 turns it off.
    // Only where this chunk has row times to tell where on a segment `now` is.
    const trail = params.lineTrail && chunk.times ? params.lineTrail : null;
    u[91] = trail ? trail.now : 0;
    u[92] = box ? box.size[0] : 1;
    u[93] = box ? box.size[1] : 1;
    u[94] = box ? box.size[2] : 1;
    u[95] = trail ? trail.tail : 0;
    // Directional heat: the field pass draws discs, the heat pass the wedge.
    const dir = params.direction ?? null;
    u[96] = dir && !fieldSize ? dir.half : Math.PI;
    u[97] = dir && !fieldSize ? dir.soft : 0;
    u[98] = dir && !fieldSize ? dir.norm : 1;
    u[99] = fieldSize ? 1 : 0;
    u[100] = dir && !fieldSize ? dir.centroid : 0;
    // Heat weighed by value: the weight's slot in the packed filter values (-1 off) and its scale.
    // A cell of the sums is weighed by its rows in the window (slot 0), unscaled.
    const summed = chunk === this.presumChunk;
    u[101] = summed ? 0 : params.weightColumn && chunk.weightSlot >= 0 ? chunk.weightSlot : -1;
    u[102] = summed ? 1 : params.weightScale;
    // Which team palette the heat colours its groups from (render/colors.ts).
    u[103] = params.heat.teamPalette ?? teamPaletteIndex();
    // A cell of the sums makes its bin cell dense (`binCfg.x`): folded from the sums, not as a sparse row.
    u[104] = summed ? 1 : 0;
    u[105] = 0;
    u[106] = 0;
    u[107] = 0;
    return this.uniforms.push(u, HEAT_UNIFORM_BYTES);
  }

  private writeFilterTable(filters: ActiveFilter[]): void {
    // Rewritten only when a filter changed: the person filter's bitset alone is
    // a bit a person, and this runs every frame. Keys compared one by one, so a
    // long person key is never joined into a new string each frame.
    const keys = this.filterMaskKeys;
    if (keys.length === filters.length && filters.every((f, k) => f.key === keys[k])) return;
    this.filterMaskKeys = filters.map((f) => f.key);
    const table = packFilterTable(filters);
    if (table.byteLength > this.filterMaskBuffer.size) {
      // A cached bind group still points at the old buffer.
      this.dropChunkBindGroups();
      this.filterMaskBuffer.destroy();
      this.filterMaskBuffer = this.device.createBuffer({
        label: 'filter table',
        size: align4(Math.max(4096, table.byteLength * 2)),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.filterMaskBuffer, 0, table as unknown as BufferSource);
  }

  /**
   * Fold every active filter into each drawn chunk's pass bits, where the
   * filters changed since they were built.
   *
   * One compute dispatch per filter per chunk (FILTER_PASS_WGSL), one
   * invocation a word of 32 rows, each ANDed into the last. Encoded ahead of
   * the heat pass in the same frame, so a toggle or a drag shows on the next
   * frame; a steady frame compares the keys and dispatches nothing. Each filter
   * reads its own column buffer, so adding or dropping a filter uploads at most
   * that one column and repacks nothing.
   */
  private buildPassBits(encoder: GPUCommandEncoder, params: FrameParams): void {
    const filters = params.filters;
    if (filters.length === 0 || !this.dataset) return;
    const keys = this.filterMaskKeys;
    const stale: number[] = [];
    for (const plan of params.plan) {
      const chunk = this.chunks[plan.chunk];
      if (!chunk || chunk.evicted || plan.blockCount === 0 || stale.includes(plan.chunk)) continue;
      const have = chunk.passKeys;
      if (have.length === keys.length && have.every((k, i) => k === keys[i])) continue;
      stale.push(plan.chunk);
    }
    if (stale.length === 0) return;

    const device = this.device;
    // Compiled already, off the frame (`prepareFilterPass`): the filters are not drawn before it is.
    this.filterPassPipeline ??= device.createComputePipeline(this.filterPassDesc());
    const slots = filters.length * 2;
    if (!this.filterPassParams || this.filterPassParams.size < slots * 256) {
      this.filterPassParams?.destroy();
      this.filterPassParams = device.createBuffer({
        label: 'filter pass params',
        size: Math.max(16, slots * 2) * 256,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }
    // Slot 2k: filter k ANDed in; slot 2k + 1: filter k written, the chunk's first.
    const words = new Uint32Array(slots * 64);
    for (let k = 0; k < filters.length; k++) {
      words[k * 128] = k;
      words[k * 128 + 64] = k;
      words[k * 128 + 65] = 1;
    }
    device.queue.writeBuffer(this.filterPassParams, 0, words as unknown as BufferSource);

    const layout = this.filterPassPipeline.getBindGroupLayout(0);
    const pass = encoder.beginComputePass({ label: 'filter pass' });
    pass.setPipeline(this.filterPassPipeline);
    for (const c of stale) {
      const chunk = this.chunks[c];
      const rowWords = Math.ceil(chunk.rows / 32);
      if (!chunk.passBits) {
        const bytes = Math.max(4, rowWords * 4);
        if (this.gpuBytesUsed + bytes > this.gpuBudgetBytes) this.evictFilterColumns(new Set(filters.map((f) => f.column)), bytes);
        if (this.gpuBytesUsed + bytes > this.gpuBudgetBytes) continue;
        chunk.passBits = device.createBuffer({ label: `chunk ${chunk.start} pass bits`, size: bytes, usage: GPUBufferUsage.STORAGE });
        this.gpuBytesUsed += bytes;
      }
      let dispatched = 0;
      filters.forEach((f, k) => {
        const col = this.filterColumn(c, f.column, filters);
        // A column that does not fit cannot be tested: left out of this chunk,
        // which tries again next frame.
        if (!col) return;
        pass.setBindGroup(
          0,
          device.createBindGroup({
            layout,
            entries: [
              { binding: 0, resource: { buffer: this.filterPassParams!, offset: (k * 2 + (dispatched === 0 ? 1 : 0)) * 256, size: 16 } },
              { binding: 1, resource: { buffer: col } },
              { binding: 2, resource: { buffer: this.filterMaskBuffer } },
              { binding: 3, resource: { buffer: chunk.passBits! } },
            ],
          }),
        );
        pass.dispatchWorkgroups(Math.ceil(rowWords / 64));
        dispatched++;
      });
      // All applied: done until a filter changes. Some: used, and retried next
      // frame. None: the bits hold nothing, so the chunk draws unfiltered.
      chunk.passKeys = dispatched === filters.length ? keys : dispatched > 0 ? [PARTIAL_PASS] : [];
    }
    pass.end();
  }

  private filterPassAsked = false;
  private filterPassDesc(): GPUComputePipelineDescriptor {
    return {
      label: 'filter pass',
      layout: 'auto',
      compute: { module: this.device.createShaderModule({ label: 'filter pass', code: FILTER_PASS_WGSL }), entryPoint: 'main' },
    };
  }

  /** The filter pass compiled in the background: at `prewarm`, or as the first filter comes where that is sooner. */
  private prepareFilterPass(): void {
    if (this.filterPassAsked) return;
    this.filterPassAsked = true;
    const desc = this.filterPassDesc();
    this.device.createComputePipelineAsync(desc).then(
      (p) => {
        this.filterPassPipeline ??= p;
      },
      () => {
        // Refused, or the device is lost: on use then, which says why.
        try {
          this.filterPassPipeline ??= this.device.createComputePipeline(desc);
        } catch {
          // The device is gone, and the renderer with it.
        }
      },
    );
  }

  /** The filters this frame draws; see `Renderer.prepareFilters` and `FilterStaging`. */
  prepareFilters(filters: ActiveFilter[]): ActiveFilter[] {
    return this.filterStaging.choose(filters, this.filterOps);
  }

  /** Whether the heat still draws older filters while the new ones' columns arrive. */
  get filtersPending(): boolean {
    return this.filterStaging.pending;
  }

  /** One filter column's per-row values for one chunk, uploaded on first use; null when it does not fit. */
  private filterColumn(chunkIndex: number, column: string, inUse: readonly ActiveFilter[]): GPUBuffer | null {
    const key = `${chunkIndex}:${column}`;
    const hit = this.filterColumns.get(key);
    if (hit) return hit;
    // On its way: finished now, since a pass needs it this frame.
    if (this.filterStaging.finishNow(chunkIndex, column, this.filterOps)) return this.filterColumns.get(key) ?? null;
    const ds = this.dataset;
    const chunk = this.chunks[chunkIndex];
    if (!ds || !chunk || this.fullNative) return null;
    const src = filterColumnData(ds, column);
    if (!src) return null;
    const bytes = Math.max(4, chunk.rows * 4);
    if (this.gpuBytesUsed + bytes > this.gpuBudgetBytes) this.evictFilterColumns(new Set(inUse.map((f) => f.column)), bytes);
    if (this.gpuBytesUsed + bytes > this.gpuBudgetBytes) return null;
    // A float column is a view of its rows; ids are converted row by row.
    let values: Float32Array;
    if (src instanceof Float32Array) values = src.subarray(chunk.start, chunk.start + chunk.rows);
    else {
      values = new Float32Array(chunk.rows);
      for (let i = 0; i < chunk.rows; i++) values[i] = src[chunk.start + i];
    }
    const buf = this.makeBuffer(values, GPUBufferUsage.STORAGE, `filter column ${column}`);
    this.filterColumns.set(key, buf);
    this.gpuBytesUsed += buf.size;
    return buf;
  }

  /** Frames rendered, for each chunk's `drawnFrame`. */
  private drawFrame = 0;

  /** See `Renderer.shrinkToBudget`: called by the engine's budget timer, between frames. */
  shrinkToBudget(): boolean {
    if (this.gpuBytesUsed <= this.gpuBudgetBytes) return false;
    const before = this.gpuBytesUsed;
    // Filter columns first: made again when wanted, and nothing drawn goes.
    this.evictFilterColumns(new Set(), 0);
    if (this.gpuBytesUsed < before) return true;
    // Then a chunk still on its way: nothing is drawn from it yet. Its core bytes
    // go back when they arrive (`askNative` finds it gone).
    const j = this.pendingChunks.pop();
    if (j) {
      j.positions?.destroy();
      j.times?.destroy();
      j.native?.positions?.done();
      j.native?.times?.done();
      this.gpuBytesUsed -= j.rows * (8 + (j.hasTime ? 4 : 0));
      this.residentRows -= j.rows;
      this.droppedRows += j.rows;
      this.dataGeneration++;
      return true;
    }
    const i = leastUsedChunk(this.chunks);
    if (i < 0) return false;
    this.evictChunk(i);
    return true;
  }

  /** Give one landed chunk's GPU memory back; it stays in place, drawn by nothing. */
  private evictChunk(i: number): void {
    const c = this.chunks[i];
    // Cached bind groups hold its buffers (see `setDataset`).
    this.dropChunkBindGroups();
    const job = this.dirJobs.get(c);
    if (job) {
      job.buf.destroy();
      this.gpuBytesUsed -= align4(Math.max(4, c.rows));
      this.dirJobs.delete(c);
    }
    this.gpuBytesUsed -= c.rows * (8 + (c.times ? 4 : 0));
    if (c.lineStarts) this.gpuBytesUsed -= c.rows * 12;
    if (c.dirs) this.gpuBytesUsed -= align4(Math.max(4, c.rows));
    if (c.filterValues) this.gpuBytesUsed -= c.filterValues.size;
    if (c.passBits) this.gpuBytesUsed -= c.passBits.size;
    c.positions.destroy();
    c.times?.destroy();
    c.lineStarts?.destroy();
    c.dirs?.destroy();
    c.filterValues?.destroy();
    c.passBits?.destroy();
    c.lineStarts = null;
    c.dirs = null;
    c.filterValues = null;
    c.passBits = null;
    c.passKeys = [];
    c.filterKey = '';
    for (const [key, buf] of this.filterColumns) {
      if (!key.startsWith(`${i}:`)) continue;
      this.gpuBytesUsed -= buf.size;
      buf.destroy();
      this.filterColumns.delete(key);
    }
    for (const [key, e] of this.coreColumns) {
      if (!key.startsWith(`${i}:`)) continue;
      e.got?.done();
      this.coreColumns.delete(key);
    }
    c.evicted = true;
    this.residentRows -= c.rows;
    this.droppedRows += c.rows;
    this.dataGeneration++;
  }

  /** Free filter columns outside `keep` until `need` more bytes fit in the budget. */
  private evictFilterColumns(keep: ReadonlySet<string>, need: number): void {
    for (const [key, buf] of this.filterColumns) {
      if (this.gpuBytesUsed + need <= this.gpuBudgetBytes) return;
      const column = key.slice(key.indexOf(':') + 1);
      if (keep.has(column) || this.filterStaging.keeps(column)) continue;
      this.gpuBytesUsed -= buf.size;
      buf.destroy();
      this.filterColumns.delete(key);
    }
  }

  // ------------------------------------------------------------- bind groups

  /**
   * Bind groups are cached by (pipeline, uniform offset) rather than recreated.
   *
   * Offsets repeat deterministically frame to frame because the ring is reset at
   * the top of every frame, so the cache warms up within one frame and never
   * grows after that.
   */
  /** Forget the cached bind groups that hold a chunk's buffers: the heat passes', keyed by chunk. */
  private dropChunkBindGroups(): void {
    for (const key of [...this.bindCache.keys()]) {
      if (key.startsWith('heat:') || key.startsWith('lineheat:') || key.startsWith('world:')) this.bindCache.delete(key);
    }
  }

  /**
   * Two tables end to end: the groups, then the categories of a difference split by column. Both at once, because a
   * split by column still has to leave hidden groups hidden. One binding rather than two because the vertex stage is
   * one storage buffer short of its limit as it is. The shader takes a table's length from the buffer's.
   */
  private signBuffer(width: number): GPUBuffer {
    return this.device.createBuffer({ label: 'sign tables', size: width * 2 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }

  /** Write both sign tables where they are not the ones held, into a buffer as wide as they take. */
  private updateSigns(groups: Int8Array | null, categories: Int8Array | null): void {
    if (groups === this.signsHeld[0] && categories === this.signsHeld[1]) return;
    this.signsHeld = [groups, categories];
    const width = signTableWidth(groups, categories);
    if (this.signScratch.length !== width * 2) {
      this.signScratch = new Float32Array(width * 2);
      this.teamSignBuffer.destroy();
      this.teamSignBuffer = this.signBuffer(width);
      this.dropChunkBindGroups();
    }
    this.device.queue.writeBuffer(this.teamSignBuffer, 0, packSignTables(groups, categories, width, this.signScratch) as unknown as BufferSource);
  }

  private cachedBindGroup(
    key: string,
    layout: GPUBindGroupLayout,
    entries: () => GPUBindGroupEntry[],
  ): GPUBindGroup {
    let g = this.bindCache.get(key);
    if (!g) {
      g = this.device.createBindGroup({ layout, entries: entries() });
      this.bindCache.set(key, g);
    }
    return g;
  }

  /** The scene's uniforms at `offset`, for a draw with `pipeline`. */
  private sceneBindGroup(pipeline: GPURenderPipeline, offset: number): GPUBindGroup {
    return this.sceneGroups.get(pipeline, offset);
  }

  /** `sceneBindGroup` for the figures, with the poses of those moved by their own clips. */
  private figureBindGroup(figures: GpuFigures, offset: number): GPUBindGroup {
    return this.cachedBindGroup(`scene:figures:${offset}:${figures.posesMade}`, figures.pipeline.getBindGroupLayout(0), () => [
      { binding: 0, resource: this.uniforms.binding(offset, SCENE_UNIFORM_BYTES) },
      figures.poseEntry(),
    ]);
  }

  /** With `bin`, the splat of the rows binning listed: the list in place of the block starts. */
  private heatBindGroup(chunkIndex: number, offset: number, lines = false, format = this.heatFormat, bin: GpuHeatBin | null = null): GPUBindGroup {
    const chunk = this.chunkAt(chunkIndex)!;
    // The depth view is part of the key: it is recreated on resize, and a cached
    // bind group holding the old one would read a destroyed texture.
    const pipeline = bin ? bin.listPipeline(format) : lines ? this.lineHeatPipelineFor(format) : this.heatPipelineFor(format);
    return this.cachedBindGroup(
      `${lines ? 'lineheat' : bin ? `heat:list${bin.listId}` : 'heat'}:${chunkIndex}:${chunk.filterKey}:${offset}:${this.depthGeneration}:${format}:${chunk.dirs ? 'd' : ''}:${chunk.passBits ? 'p' : ''}`,
      pipeline.getBindGroupLayout(0),
      () => [
        // Line heat's segment starts; the point shader has no binding 14, and an
        // 'auto' layout holds only the bindings its shader uses.
        ...(lines ? [{ binding: 14, resource: { buffer: chunk.lineStarts ?? this.emptyStorage } }] : []),
        ...this.heatEntries(chunk, offset, bin ? bin.list : this.blockBuffer),
      ],
    );
  }

  /** The point splat's bindings for one chunk, `blockStarts` at binding 3. */
  private heatEntries(chunk: GpuChunk, offset: number, blockStarts: GPUBuffer): GPUBindGroupEntry[] {
    return [
        { binding: 16, resource: { buffer: chunk.dirs ?? this.emptyStorage } },
        { binding: 0, resource: this.uniforms.binding(offset, HEAT_UNIFORM_BYTES) },
        { binding: 1, resource: { buffer: chunk.positions } },
        { binding: 2, resource: { buffer: chunk.times ?? this.emptyStorage } },
        { binding: 3, resource: { buffer: blockStarts } },
        { binding: 4, resource: { buffer: this.teamSignBuffer } },
        { binding: 5, resource: { buffer: chunk.filterValues ?? this.emptyStorage } },
        { binding: 6, resource: { buffer: chunk.passBits ?? this.emptyStorage } },
        { binding: 7, resource: this.curveView },
        { binding: 8, resource: this.sampler },
        { binding: 9, resource: this.mustDepthView() },
        // The peeled layers. Always bound — a bind group layout is fixed at
        // pipeline creation, so the bindings have to exist even on a frame with
        // no structures; `occlusionCfg.z` is what tells the shader how many hold
        // anything. Falls back to the scene depth, which is never *nearer* than
        // itself, so an unused layer adds no walls.
        { binding: 10, resource: this.peelViews[0] ?? this.mustDepthView() },
        { binding: 11, resource: this.peelViews[1] ?? this.mustDepthView() },
        { binding: 12, resource: this.peelViews[2] ?? this.mustDepthView() },
        // The nearest structure surface. Falls back to the scene depth, which
        // makes every occluder look like a structure and so culls nothing — the
        // safe direction when the target does not exist.
        { binding: 13, resource: this.structDepthView ?? this.mustDepthView() },
        { binding: 15, resource: this.volumeView },
    ];
  }

  /**
   * A sampleable view of the scene's depth, for the splat shader's occlusion.
   *
   * The heat pass reads the depth the scene pass wrote. That means the texture
   * must not also be *attached* while being read — it is not, the heat target has
   * no depth attachment — and that the binding must exist even before the first
   * scene pass, since a pipeline's bind group layout is fixed.
   */
  private mustDepthView(): GPUTextureView {
    if (!this.depthView) throw new Error('scene depth not created yet');
    return this.depthView;
  }

  // --------------------------------------------------------------- resources

  /** The raw samples as boxes, and their look lines. */
  private drawSamples(pass: GPURenderPassEncoder, params: FrameParams, cubeOffset: number, lookOffset: number): void {
    const s = params.sampleBoxes;
    if (!s || (!this.samples && !s.draws.length)) return;
    const own = (this.samples ??= new GpuSampleBoxes(this.device, {
      box: { format: SCENE_FORMAT },
      look: { format: SCENE_FORMAT, blend: alphaBlend() },
      depth: { format: DEPTH_FORMAT, depthCompare: GPU_DEPTH_TEST },
    }));
    own.upload(s);
    if (!s.draws.length) return;
    own.draw(pass, s, 'box', (p) => this.sceneBindGroup(p, cubeOffset));
    if (params.showLookDirection) own.draw(pass, s, 'look', (p) => this.sceneBindGroup(p, lookOffset));
  }

  private uploadInstances(data: Float32Array, count: number): GPUBuffer {
    const needed = align4(count * 8 * 4);
    if (!this.cubeInstanceBuffer || this.cubeInstanceBuffer.size < needed) {
      this.cubeInstanceBuffer?.destroy();
      this.cubeInstanceBuffer = this.device.createBuffer({
        label: 'cube instances',
        size: Math.max(needed, 4096 * 32),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(
      this.cubeInstanceBuffer,
      0,
      data.buffer,
      data.byteOffset,
      count * 8 * 4,
    );
    return this.cubeInstanceBuffer;
  }

  /** The pipeline of the lines or triangles over the picture: into the canvas, without depth. */
  private topDesc(label: string, topology: GPUPrimitiveTopology): GPURenderPipelineDescriptor {
    const module = this.device.createShaderModule({ label, code: LINE_WGSL });
    return {
      label,
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vsLine',
        buffers: [
          {
            arrayStride: 28,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: { module, entryPoint: 'fsLine', targets: [{ format: this.canvasFormat, blend: alphaBlend() }] },
      primitive: { topology },
    };
  }

  /** The lines over the picture: uploaded, with a pipeline into the canvas without depth. */
  private topLines(params: FrameParams, data: Float32Array, count: number): { pipeline: GPURenderPipeline; group: GPUBindGroup; buffer: GPUBuffer; count: number } {
    // Compiled ahead (`makeAhead`); here only if drawn before that was done.
    this.topPipeline ??= this.device.createRenderPipeline(this.topDesc('top lines', 'line-list'));
    this.topBuffer = this.uploadLines(this.topBuffer, data, count, 'top lines');
    const offset = this.pushSceneUniform(params, 1e9, 1e9 + 1, 0, 1, undefined, 0, null, false, false, false, null);
    return { pipeline: this.topPipeline, group: this.sceneBindGroup(this.topPipeline, offset), buffer: this.topBuffer, count };
  }

  /** `FrameParams.sceneStatic` on the GPU, written only when its version moves. */
  private keptScene(k: SceneStatic): { tris: GPUBuffer; triCount: number; lines: GPUBuffer; lineCount: number } {
    let had = this.sceneStatic;
    if (!had || had.version !== k.version) {
      had = {
        version: k.version,
        tris: this.uploadLines(had?.tris ?? null, k.tris, k.triCount, 'kept scene triangles'),
        lines: this.uploadLines(had?.lines ?? null, k.lines, k.lineCount, 'kept scene lines'),
      };
      this.sceneStatic = had;
    }
    return { tris: had.tris, triCount: k.triCount, lines: had.lines, lineCount: k.lineCount };
  }

  /** `topLines` for `FrameParams.topStatic`: written to the GPU only when its version moves. */
  private topStaticLines(params: FrameParams, s: { data: Float32Array; count: number; version: number }): { pipeline: GPURenderPipeline; group: GPUBindGroup; buffer: GPUBuffer; count: number } {
    // The pipeline and uniform of the other top lines (made there if not yet, with nothing written).
    const base = this.topLines(params, s.data, 0);
    if (this.topStaticVersion !== s.version || !this.topStaticBuffer) {
      this.topStaticBuffer = this.uploadLines(this.topStaticBuffer, s.data, s.count, 'static top lines');
      this.topStaticVersion = s.version;
    }
    return { ...base, buffer: this.topStaticBuffer, count: s.count };
  }

  /** The objectives' see-through triangles and the zones' discs laid on the ground: depth tested, not written. */
  private drawObjectivesOnGround(pass: GPURenderPassEncoder, params: FrameParams, plainOffset: number): void {
    if (params.groundTris && params.groundTriCount) {
      if (!this.groundTriBuffer || this.groundTriData !== params.groundTris || this.groundTriCount !== params.groundTriCount) {
        this.groundTriBuffer = this.uploadLines(this.groundTriBuffer, params.groundTris, params.groundTriCount, 'ground triangles');
        this.groundTriData = params.groundTris;
        this.groundTriCount = params.groundTriCount;
      }
      pass.setPipeline(this.triSeePipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.triSeePipeline, plainOffset));
      pass.setVertexBuffer(0, this.groundTriBuffer);
      pass.draw(params.groundTriCount);
    }
    if (params.objectiveZones?.ground) {
      this.zones ??= new GpuZones(this.device, SCENE_FORMAT, DEPTH_FORMAT, this.canvasFormat);
      this.zones.prepare(params, params.objectiveZones, 'ground');
      this.zones.draw(pass, params.objectiveZones, 'ground');
    }
  }

  /**
   * The replay's objectives under the units (`FrameParams.objectivesUnder`): the
   * marks laid on the ground depth tested, then those that show through it -
   * edges, the zones' bands, the lines - without depth, all before the figures,
   * which paint over every one of them. None writes depth.
   */
  private drawObjectivesUnder(pass: GPURenderPassEncoder, params: FrameParams, under: NonNullable<FrameParams['objectivesUnder']>, plainOffset: number): void {
    this.drawObjectivesOnGround(pass, params, plainOffset);
    if (params.topTris && params.topTriCount) {
      if (!this.topTriBuffer || this.topTriData !== params.topTris || this.topTriCount !== params.topTriCount) {
        this.topTriBuffer = this.uploadLines(this.topTriBuffer, params.topTris, params.topTriCount, 'top triangles');
        this.topTriData = params.topTris;
        this.topTriCount = params.topTriCount;
      }
      this.underTriPipeline ??= this.buildLinePipeline('triangle-list', 'always', 0, false);
      pass.setPipeline(this.underTriPipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.underTriPipeline, plainOffset));
      pass.setVertexBuffer(0, this.topTriBuffer);
      pass.draw(params.topTriCount);
    }
    const placed = params.gpuTracks?.people && this.tracks ? this.tracks : null;
    if (params.people?.count || placed) {
      this.people ??= new GpuPeople(this.device, SCENE_FORMAT, DEPTH_FORMAT, alphaBlend());
      this.people.draw(pass, params.people ?? null, placed ? (at) => placed.drawPeople(at) : null, (p) => this.sceneBindGroup(p, plainOffset));
    }
    const z = params.objectiveZones;
    if (z) {
      this.zones ??= new GpuZones(this.device, SCENE_FORMAT, DEPTH_FORMAT, this.canvasFormat);
      this.zones.prepare(params, z, 'under');
      this.zones.draw(pass, z, 'under');
    }
    if (under.lines && under.lineCount) {
      this.underLineBuffer = this.uploadLines(this.underLineBuffer, under.lines, under.lineCount, 'objective lines');
      pass.setPipeline(this.overlayPipeline);
      pass.setBindGroup(0, this.sceneBindGroup(this.overlayPipeline, plainOffset));
      pass.setVertexBuffer(0, this.underLineBuffer);
      pass.draw(under.lineCount);
    }
  }

  /** `topLines` for triangles, uploaded only when they are a new array. */
  private topTriangles(params: FrameParams, data: Float32Array, count: number): { pipeline: GPURenderPipeline; group: GPUBindGroup; buffer: GPUBuffer; count: number } {
    this.topTriPipeline ??= this.device.createRenderPipeline(this.topDesc('top triangles', 'triangle-list'));
    if (!this.topTriBuffer || this.topTriData !== data || this.topTriCount !== count) {
      this.topTriBuffer = this.uploadLines(this.topTriBuffer, data, count, 'top triangles');
      this.topTriData = data;
      this.topTriCount = count;
    }
    const offset = this.pushSceneUniform(params, 1e9, 1e9 + 1, 0, 1, undefined, 0, null, false, false, false, null);
    return { pipeline: this.topTriPipeline, group: this.sceneBindGroup(this.topTriPipeline, offset), buffer: this.topTriBuffer, count };
  }

  private uploadLines(
    existing: GPUBuffer | null,
    data: Float32Array,
    vertexCount: number,
    label: string,
  ): GPUBuffer {
    const needed = align4(vertexCount * 7 * 4);
    let buf = existing;
    if (!buf || buf.size < needed) {
      buf?.destroy();
      buf = this.device.createBuffer({
        label,
        size: Math.max(needed, 8192 * 28),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, vertexCount * 7 * 4);
    return buf;
  }

  private ensureGrid(params: FrameParams): void {
    const sig = `${params.gridSpacing}|${params.gridExtent}|${params.showGrid}|${params.showAxes}`;
    if (sig === this.lineSignature && this.lineBuffer) return;
    this.lineSignature = sig;
    const verts = buildGridVertices(
      params.gridSpacing,
      params.gridExtent,
      params.showGrid,
      params.showAxes,
    );
    this.lineBuffer?.destroy();
    this.lineBuffer = this.makeBuffer(verts, GPUBufferUsage.VERTEX, 'grid');
    this.lineVertexCount = verts.length / 7;
  }

  private ensureTargets(
    width: number,
    height: number,
    heatScale: number,
    heatChannels: 1 | 4,
  ): void {
    const hw = Math.max(1, Math.round(width * heatScale));
    const hh = Math.max(1, Math.round(height * heatScale));
    // The accumulation format follows the mode, so a change of it has to
    // reallocate exactly as a change of size does.
    const format: GPUTextureFormat =
      heatChannels === 4
        ? this.heatF32
          ? 'rgba32float'
          : 'rgba16float'
        : this.heatF32
          ? 'r32float'
          : 'r16float';
    if (
      width === this.width &&
      height === this.height &&
      hw === this.heatWidth &&
      hh === this.heatHeight &&
      format === this.heatFormat &&
      this.sceneTex
    ) {
      return;
    }
    const sceneChanged = width !== this.width || height !== this.height || !this.sceneTex;
    if (sceneChanged || format !== this.heatFormat) {
      for (const set of this.heatSets.values()) {
        set.tex.destroy();
        set.scratch.destroy();
      }
      this.heatSets.clear();
    }
    this.width = width;
    this.height = height;
    this.heatWidth = hw;
    this.heatHeight = hh;
    this.heatFormat = format;
    this.heatTexelBytes = (this.heatF32 ? 4 : 2) * heatChannels;
    // Any cached bind group holds a view of a texture that is no longer the target.
    this.targetGeneration++;
    this.bindCache.clear();
    this.sceneGroups.clear();
    // The heat pass's bind groups are keyed on this, and hold the heat level's views.
    this.depthGeneration++;
    if (!sceneChanged) {
      // Only the heat resolution moved. The scene, depth and peel targets stay
      // as they are: reallocating all of them, and dropping every bind group,
      // for a change of the heat level was a stall on the frame that made it.
      this.useHeatSet(hw, hh, true);
      return;
    }
    this.canvas.width = width;
    this.canvas.height = height;

    this.sceneTex?.destroy();
    this.depthTex?.destroy();

    this.sceneTex = this.device.createTexture({
      label: 'scene',
      size: [width, height],
      format: SCENE_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.sceneView = this.sceneTex.createView();
    this.depthTex = this.device.createTexture({
      label: 'depth',
      size: [width, height],
      format: DEPTH_FORMAT,
      // Sampleable as well as attachable: depth of field reads it in the
      // composite to work out how far out of focus each pixel is.
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.depthView = this.depthTex.createView();

    // Depth-only targets for the peeled layers. Attachable so a peel pass can
    // write one, sampleable so the next peel pass and the heat pass can read it.
    for (const t of this.peelTex) t.destroy();
    this.peelTex = [];
    this.peelViews = [];
    for (let i = 0; i < HEAT_DEPTH_LAYERS; i++) {
      const tex = this.device.createTexture({
        label: `depth peel ${i}`,
        size: [width, height],
        format: DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.peelTex.push(tex);
      this.peelViews.push(tex.createView());
    }

    // ...and one more of the same, holding the nearest structure surface so the
    // heat pass can tell a wall from a hillside. See renderStructureDepth.
    this.structDepthTex?.destroy();
    this.structDepthTex = this.device.createTexture({
      label: 'structure depth',
      size: [width, height],
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.structDepthView = this.structDepthTex.createView();

    this.useHeatSet(hw, hh, true);
  }

  /**
   * The heat targets at one resolution, kept for the next time it is wanted.
   *
   * The engine moves the heat resolution in powers of two as the sprites grow
   * and shrink on screen. Each level's targets are made once, the levels around
   * the current one ahead of need, and switching is then a pointer swap.
   */
  private readonly heatSets = new Map<string, { tex: GPUTexture; view: GPUTextureView; scratch: GPUTexture; scratchView: GPUTextureView }>();

  private useHeatSet(hw: number, hh: number, prewarm: boolean): void {
    const set = this.heatSetFor(hw, hh);
    this.heatTex = set.tex;
    this.heatView = set.view;
    this.heatScratchView = set.scratchView;
    if (!prewarm) return;
    // The neighbouring levels, so the first switch to one does not allocate.
    for (const k of [0.5, 0.25, 0.125, 2, 4]) {
      const w = Math.round(hw * k);
      const h = Math.round(hh * k);
      if (w >= 8 && h >= 8 && w <= this.width && h <= this.height) this.heatSetFor(w, h);
    }
  }

  private heatSetFor(hw: number, hh: number) {
    const key = `${hw}x${hh}`;
    const have = this.heatSets.get(key);
    if (have) {
      // Most recently used last, so the trim below drops the stalest.
      this.heatSets.delete(key);
      this.heatSets.set(key, have);
      return have;
    }
    const tex = this.device.createTexture({
      label: 'heat',
      size: [hw, hh],
      format: this.heatFormat,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    // One frame's estimate, accumulated from zero and then blended into the
    // history above. See `mergeHeat`: splatting a fractional frame straight into
    // the accumulator makes every sprite's contribution a small fraction of a much
    // larger running total, which a half-float target rounds away.
    const scratch = this.device.createTexture({
      label: 'heat scratch',
      size: [hw, hh],
      format: this.heatFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const set = { tex, view: tex.createView(), scratch, scratchView: scratch.createView() };
    this.heatSets.set(key, set);
    while (this.heatSets.size > HEAT_SETS_KEPT) {
      const [oldest, s] = this.heatSets.entries().next().value!;
      if (s.tex === this.heatTex) break;
      s.tex.destroy();
      s.scratch.destroy();
      this.heatSets.delete(oldest);
    }
    return set;
  }

  /**
   * Accumulated heat at one canvas pixel.
   *
   * WebGPU readback is asynchronous, so this returns the most recently completed
   * sample and schedules the next. A cursor readout one frame stale is
   * indistinguishable from a live one; blocking the queue to avoid it would not be.
   */
  readHeatAt(canvasX: number, canvasY: number, divisor: number): number | null {
    if (!this.probePending) void this.probeHeat(canvasX, canvasY, divisor);
    return this.probeValue;
  }

  async probeHeat(
    canvasX: number,
    canvasY: number,
    divisor: number,
  ): Promise<number | null> {
    if (!this.heatTex) return null;
    const hx = Math.floor((canvasX / this.width) * this.heatWidth);
    const hy = Math.floor((canvasY / this.height) * this.heatHeight);
    if (hx < 0 || hy < 0 || hx >= this.heatWidth || hy >= this.heatHeight) return null;
    // One readback in flight at a time; the buffer cannot be mapped twice.
    if (this.probePending) return this.probeValue;

    this.probePending = true;
    this.probeFrames = Math.max(1, divisor);
    let mapped = false;
    try {
      const encoder = this.device.createCommandEncoder({ label: 'probe' });
      encoder.copyTextureToBuffer(
        { texture: this.heatTex, origin: { x: hx, y: hy } },
        { buffer: this.probeBuffer, bytesPerRow: 256 },
        [1, 1],
      );
      this.device.queue.submit([encoder.finish()]);
      await this.probeBuffer.mapAsync(GPUMapMode.READ);
      mapped = true;
      const range = this.probeBuffer.getMappedRange();
      // R is the density channel in every format, and it is first, so the offset
      // is zero whether the texel is one channel or four.
      const raw = this.heatF32
        ? new Float32Array(range)[0]
        : halfToFloat(new Uint16Array(range)[0]);
      this.probeValue = Number.isFinite(raw) ? raw / this.probeFrames : null;
    } catch {
      this.probeValue = null;
    } finally {
      // In the finally for the same reason as in readHeatField: a buffer left
      // mapped breaks every subsequent submit that touches it, not just this read.
      if (mapped) {
        try {
          this.probeBuffer.unmap();
        } catch {
          /* already unmapped or destroyed */
        }
      }
      this.probePending = false;
    }
    return this.probeValue;
  }

  /**
   * Read the heat texture and return the magnitudes, subsampled.
   *
   * `copyTextureToBuffer` needs each row padded to a 256-byte multiple, so the
   * walk below strides by the padded row length rather than the texture width.
   * Getting that wrong reads a diagonal smear of the image and produces a
   * plausible-looking but wrong distribution.
   */
  async readHeatField(maxSamples: number, allChannels = false): Promise<Float32Array | null> {
    if (!this.heatTex || this.heatWidth <= 0 || this.heatHeight <= 0) return null;
    // The cloud of volume heat leaves the heat target empty: its densest value along each ray is metered instead.
    const meter = this.world?.meterTexture ?? null;
    if (meter && !allChannels) return this.readMeter(maxSamples, meter, !!this.world?.meterIsBars);
    // One reader at a time: a buffer cannot be mapped twice, and overlapping
    // multi-megabyte readbacks were enough to take the whole page down.
    if (this.fieldPending) return null;
    const bytesPerTexel = this.heatTexelBytes;
    const bytesPerRow = Math.ceil((this.heatWidth * bytesPerTexel) / 256) * 256;
    const size = bytesPerRow * this.heatHeight;

    // Reused rather than allocated per call. This is megabytes at a time, and
    // creating and destroying it on every exposure metering churns the device
    // hard enough to be unstable on a software adapter.
    if (!this.fieldBuffer || this.fieldBuffer.size < size) {
      this.fieldBuffer?.destroy();
      this.fieldBuffer = this.device.createBuffer({
        label: 'heat field readback',
        size,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
    }
    const staging = this.fieldBuffer;
    this.fieldPending = true;
    let mapped = false;
    try {
      const encoder = this.device.createCommandEncoder({ label: 'heat field' });
      encoder.copyTextureToBuffer(
        { texture: this.heatTex },
        { buffer: staging, bytesPerRow },
        [this.heatWidth, this.heatHeight],
      );
      this.device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ, 0, size);
      mapped = true;
      const range = staging.getMappedRange(0, size);

      const texels = this.heatWidth * this.heatHeight;
      const stride = Math.max(1, Math.floor(texels / Math.max(1, maxSamples)));
      // Every channel, signed, every texel: for the probes comparing the heat paths.
      if (allChannels) {
        const ch = bytesPerTexel / (this.heatF32 ? 4 : 2);
        const all = new Float32Array(texels * ch);
        for (let y = 0; y < this.heatHeight; y++) {
          for (let k = 0; k < this.heatWidth * ch; k++) {
            const byte = y * bytesPerRow + k * (this.heatF32 ? 4 : 2);
            all[y * this.heatWidth * ch + k] = this.heatF32 ? new Float32Array(range, byte, 1)[0] : halfToFloat(new Uint16Array(range, byte, 1)[0]);
          }
        }
        return all;
      }
      const out = new Float32Array(Math.ceil(texels / stride));
      let n = 0;
      for (let i = 0; i < texels; i += stride) {
        const y = Math.floor(i / this.heatWidth);
        const x = i - y * this.heatWidth;
        const byte = y * bytesPerRow + x * bytesPerTexel;
        // Only R, the density channel. Exposure metering is about how much heat
        // there is, which is the same question in every mode.
        const v = this.heatF32
          ? new Float32Array(range, byte, 1)[0]
          : halfToFloat(new Uint16Array(range, byte, 1)[0]);
        out[n++] = Number.isFinite(v) ? Math.abs(v) : 0;
      }
      return out.subarray(0, n);
    } catch {
      return null;
    } finally {
      /**
       * Unmap on every path out, including a throw.
       *
       * This used to sit at the end of the try, and a buffer left mapped is not a
       * lost readback — it is a permanently broken device from that point on:
       * every later frame that references it fails validation with `used in
       * submit while mapped`, and the console fills with an error whose cause is
       * nowhere near where it appears. The window is small (a bad byte offset in
       * the walk above would do it) and the consequence is unbounded, which is
       * the wrong way round for a `try` to be arranged.
       *
       * Wrapped, because `unmap` on a buffer that is not mapped throws, and a
       * throw in a `finally` would replace the real error with this one.
       */
      if (mapped) {
        try {
          staging.unmap();
        } catch {
          /* already unmapped or destroyed */
        }
      }
      this.fieldPending = false;
    }
  }

  /** The cloud's meter (r32float at the heat target's size), subsampled magnitudes, as `readHeatField`; the bars' keeps every stretch's largest. */
  private async readMeter(maxSamples: number, tex: GPUTexture, peaks: boolean): Promise<Float32Array | null> {
    if (this.fieldPending) return null;
    const w = tex.width;
    const h = tex.height;
    const bytesPerRow = Math.ceil((w * 4) / 256) * 256;
    const size = bytesPerRow * h;
    if (!this.fieldBuffer || this.fieldBuffer.size < size) {
      this.fieldBuffer?.destroy();
      this.fieldBuffer = this.device.createBuffer({ label: 'heat field readback', size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
    const staging = this.fieldBuffer;
    this.fieldPending = true;
    let mapped = false;
    try {
      const encoder = this.device.createCommandEncoder({ label: 'world heat meter' });
      encoder.copyTextureToBuffer({ texture: tex }, { buffer: staging, bytesPerRow }, [w, h]);
      this.device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ, 0, size);
      mapped = true;
      const range = staging.getMappedRange(0, size);
      if (peaks) return peaksOf(new Float32Array(range, 0, size / 4), maxSamples, w, bytesPerRow / 4);
      const texels = w * h;
      const stride = Math.max(1, Math.floor(texels / Math.max(1, maxSamples)));
      const out = new Float32Array(Math.ceil(texels / stride));
      let n = 0;
      for (let i = 0; i < texels; i += stride) {
        const y = Math.floor(i / w);
        const v = new Float32Array(range, y * bytesPerRow + (i - y * w) * 4, 1)[0];
        out[n++] = Number.isFinite(v) ? Math.abs(v) : 0;
      }
      return out.subarray(0, n);
    } catch {
      return null;
    } finally {
      if (mapped) {
        try {
          staging.unmap();
        } catch {
          /* already unmapped */
        }
      }
      this.fieldPending = false;
    }
  }

  /** The far-off glyphs' pipeline compiled in the background (`GpuSymbols.create`), once. */
  private makeSymbols(): void {
    if (this.symbols || this.symbolsMaking || this.disposed) return;
    this.symbolsMaking = true;
    const device = this.device;
    GpuSymbols.create(device, SCENE_FORMAT, DEPTH_FORMAT).then(
      (made) => {
        this.symbolsMaking = false;
        if (this.disposed || this.device !== device) made.dispose();
        else this.symbols = made;
      },
      (err: unknown) => {
        // Not asked for again (each frame would): the glyphs stay off.
        console.error('WebGPU: glyph pipeline', err);
      },
    );
  }

  /**
   * Pipelines first drawn while a match loads or its tab opens, compiled in the background from the start
   * (`createRenderPipelineAsync`): compiled where first drawn, each held the browser's GPU process - and with it
   * every frame - for up to 90 ms. One still being compiled when it is first needed is compiled there, as before.
   */
  private makeAhead(): void {
    this.makeSymbols();
    const device = this.device;
    const mine = () => !this.disposed && this.device === device;
    this.later = this.passesAhead(mine);
    const fail = (err: unknown) => console.error('WebGPU: pipeline compiled ahead', err);
    void GpuZones.create(device, SCENE_FORMAT, DEPTH_FORMAT, this.canvasFormat).then((made) => {
      if (mine() && !this.zones) this.zones = made;
      else made.dispose();
    }, fail);
    void GpuAbilityFx.create(device, SCENE_FORMAT, DEPTH_FORMAT).then((made) => {
      if (mine() && !this.abilityFx) this.abilityFx = made;
      else made.dispose();
    }, fail);
    void device.createRenderPipelineAsync(this.topDesc('top lines', 'line-list')).then((p) => {
      if (mine()) this.topPipeline ??= p;
    }, fail);
    void device.createRenderPipelineAsync(this.topDesc('top triangles', 'triangle-list')).then((p) => {
      if (mine()) this.topTriPipeline ??= p;
    }, fail);
  }

  /** The passes drawn only with some data or some setting, their pipelines compiled one after the other meanwhile. */
  private passesAhead(mine: () => boolean) {
    const ahead = new PipelinesAhead(this.device, mine);
    const canvas = this.canvasFormat;
    return {
      terrain: ahead.plan((d) => new GpuTerrain(d, SCENE_FORMAT, DEPTH_FORMAT, GPU_DEPTH_TEST, alphaBlend())),
      boxes: ahead.plan((d) => new GpuBoxes(d, SCENE_FORMAT, DEPTH_FORMAT, GPU_DEPTH_TEST, alphaBlend())),
      ranges: ahead.plan((d) => new GpuRanges(d, SCENE_FORMAT, DEPTH_FORMAT)),
      spawnMarks: ahead.plan((d) => new GpuSpawnMarks(d, canvas)),
      volumeContours: ahead.plan((d) => new GpuVolumeContours(d, canvas)),
      post: ahead.plan((d) => new GpuPost(d, canvas)),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.terrain?.destroy();
    this.terrain = null;
    this.boxes?.destroy();
    this.boxes = null;
    this.samples?.destroy();
    this.samples = null;
    this.plants?.destroy();
    this.plants = null;
    this.heatBin?.dispose();
    this.presum?.dispose();
    this.world?.destroy();
    this.world = null;
    this.worldBlocks?.destroy();
    this.heatTiles?.destroy();
    this.heatTiles = null;
    this.zones?.dispose();
    this.spawnMarks?.dispose();
    this.abilityFx?.dispose();
    this.volumeContours?.dispose();
    this.ranges?.dispose();
    for (const j of this.pendingChunks) {
      j.positions?.destroy();
      j.times?.destroy();
    }
    this.pendingChunks = [];
    for (const c of this.chunks) {
      c.positions.destroy();
      c.times?.destroy();
      c.filterValues?.destroy();
      c.passBits?.destroy();
      c.lineStarts?.destroy();
      c.dirs?.destroy();
    }
    this.chunks = [];
    for (const b of this.filterColumns.values()) b.destroy();
    this.filterColumns.clear();
    this.dirField?.dispose();
    this.dirField = null;
    this.setLevel(null);
    this.setWorldTiles([]);
    this.sceneTex?.destroy();
    this.depthTex?.destroy();
    for (const set of this.heatSets.values()) {
      set.tex.destroy();
      set.scratch.destroy();
    }
    this.heatSets.clear();
    this.capture?.destroy();
    this.fieldBuffer?.destroy();
    this.lutTexture.destroy();
    this.curveTexture.destroy();
    this.uniforms.destroy();
    this.bindCache.clear();
    this.sceneGroups.clear();
    for (const b of [
      this.blockBuffer,
      this.filterMaskBuffer,
      this.emptyStorage,
      this.teamSignBuffer,
      this.cubeVertexBuffer,
      this.cubeIndexBuffer,
      this.lookVertexBuffer,
      this.probeBuffer,
    ]) {
      b.destroy();
    }
    this.filterPassParams?.destroy();
    this.cubeInstanceBuffer?.destroy();
    this.lineBuffer?.destroy();
    this.trailBuffer?.destroy();
    this.overlayBuffer?.destroy();
    this.underLineBuffer?.destroy();
    this.topBuffer?.destroy();
    this.topStaticBuffer?.destroy();
    this.sceneStatic?.tris.destroy();
    this.sceneStatic?.lines.destroy();
    this.triBuffer?.destroy();
    this.symbols?.dispose();
    this.symbols = null;
    this.figures?.dispose();
    this.post?.dispose();
    this.figures = null;
    this.tracks?.dispose();
    this.people?.dispose();
    this.tracks = null;
    this.device.destroy();
  }
}

// ---------------------------------------------------------------- helpers

/**
 * A ring of 256-byte-aligned uniform slots.
 *
 * This exists because of a WebGPU rule that is easy to miss and produces a
 * plausible-looking wrong picture rather than an error: `queue.writeBuffer` is
 * ordered on the *queue*, not interleaved with the commands being encoded. Write
 * the same uniform buffer once per draw and then submit, and every draw sees the
 * value from the last write — so all chunks render with the final chunk's AABB
 * and every scene pass with the final pass's settings.
 *
 * The fix is to give each draw its own region of one buffer, written before the
 * pass and bound by offset. 256 is `minUniformBufferOffsetAlignment`'s default
 * and comfortably larger than the biggest struct here.
 */
class UniformRing {
  private readonly buffer: GPUBuffer;
  private readonly stride: number;
  private cursor = 0;

  /**
   * `minBytes` is the largest struct that will be written. The stride is rounded
   * up from it to a multiple of 256, which is `minUniformBufferOffsetAlignment`'s
   * default — a bound offset that is not a multiple of it is a validation error.
   */
  constructor(
    private readonly device: GPUDevice,
    slots: number,
    label: string,
    minBytes = 256,
  ) {
    this.stride = Math.max(256, Math.ceil(minBytes / 256) * 256);
    this.buffer = device.createBuffer({
      label,
      size: slots * this.stride,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  get slots(): number {
    return this.buffer.size / this.stride;
  }

  reset(): void {
    this.cursor = 0;
  }

  /** Copy `bytes` from `data` into a fresh slot; returns its byte offset. */
  push(data: Float32Array, bytes: number): number {
    // Wrapping rather than growing: a frame that needs more slots than this has
    // a draw-call problem, and silently reusing a slot is better than failing.
    const slot = this.cursor % this.slots;
    this.cursor++;
    const offset = slot * this.stride;
    this.device.queue.writeBuffer(this.buffer, offset, data.buffer, 0, bytes);
    return offset;
  }

  binding(offset: number, size: number): GPUBufferBinding {
    return { buffer: this.buffer, offset, size };
  }

  destroy(): void {
    this.buffer.destroy();
  }
}

const EMPTY_INDICES = new Uint32Array(0);

/** A mesh's per-vertex arrays (`vertexSteps`). */
type MeshVertexSource = Pick<MeshSource, 'vertices' | 'colours' | 'uvs' | 'uvTiles' | 'tileRects' | 'uvBlend'>;

/** A mesh's per-vertex buffers, made before its index sets (`vertexSteps`). */
type MeshVertices = Pick<GpuMesh, 'vertexBuffer' | 'colourBuffer' | 'uvBuffer' | 'tileBuffer' | 'blendBuffer' | 'tileTable' | 'backed' | 'bytes'>;

/** Work on the level spread over frames (`stepLevelJobs`): its build, a new simplification's, its edges' cut. */
/** A slabbed level (levelSlabs.ts): its arrays, how it is cut, its water as cut, its edges until they are cut. */
interface LevelSlabs {
  src: MeshSource;
  plan: SlabPlan;
  water: SetSplit;
  edges: Uint32Array | null;
}

interface LevelJob {
  kind: 'build' | 'indices' | 'edges';
  /** Each step yields the buffer it made, null for none, nothing for a slice of work. */
  steps: Generator<GPUBuffer | null | void, void, void>;
  made: GPUBuffer[];
}

/** What `uploadMesh` reads: a model level's arrays, or a world tile's. */
interface MeshSource<I extends IndexList = Uint32Array> {
  vertices: Float32Array;
  colours: Float32Array | null | undefined;
  uvs: Float32Array | null | undefined;
  indices: I;
  structureIndices: I;
  /** The structure indices' glass at their end (`ModelLevel.structureGlass`). */
  structureGlass?: number;
  structureEdges: Uint32Array;
  waterIndices: Uint32Array;
  uvTiles?: Uint16Array | null;
  tileRects?: Float32Array | null;
  /** Painted ground's layer weights (`ModelLevel.uvBlend`). */
  uvBlend?: Uint32Array | null;
}

/**
 * One mesh's GPU resources: the model level's, or one streamed world tile's.
 *
 * The level and every tile are the same kind of thing - interleaved
 * position+normal, colour, UVs, and ground / structure / water / edge index sets
 * over the one vertex buffer - so they share the upload and every draw pass.
 */
interface GpuMesh {
  vertexBuffer: GPUBuffer;
  /**
   * Captured vertex colour, or the renderer's few-byte stand-in when the mesh has none (`backed`), so the
   * pipeline's vertex layout never changes and there is one mesh shader rather than two.
   */
  colourBuffer: GPUBuffer;
  /** Texture coordinates, or the stand-in on an untextured mesh. */
  uvBuffer: GPUBuffer;
  /** Per-vertex tile numbers, or the stand-in on a mesh without a repeating texture. */
  tileBuffer: GPUBuffer;
  /** Painted ground's layer weights (`ModelLevel.uvBlend`), or the stand-in on a mesh without. */
  blendBuffer: GPUBuffer;
  /** Whether the colour, UV, tile and weight buffers are the mesh's own; the shader reads white, -1, 0 and 0 for one that is not. */
  backed: [boolean, boolean, boolean, boolean];
  tileTable: GPUBuffer | null;
  /** The level's atlas once decoded, or a tile's own image; null without one. */
  texture: GPUTexture | null;
  /**
   * How many of the texture's mip levels hold the picture yet, when not all:
   * a tile's image is drawn from its top level until the rest are filled in.
   */
  textureLevels: number | null;
  /** The level's surface atlas (normal, roughness, metal: `ModelLevel.surface`) once written; null without one. */
  surface: GPUTexture | null;
  groundBuffer: GPUBuffer | null;
  structBuffer: GPUBuffer | null;
  wireBuffer: GPUBuffer | null;
  /** Structure edges not uploaded yet: sent the first frame the wire is drawn (`ensureStructureWire`). */
  wireSource: Uint32Array | null;
  waterBuffer: GPUBuffer | null;
  groundCount: number;
  /** The structure indices drawn solid (and into depth); the glass after them, `glassCount`, only see-through. */
  structCount: number;
  glassCount: number;
  wireCount: number;
  waterCount: number;
  /** Ground edges, built the first time the ground is asked for as a wireframe. */
  groundWireBuffer: GPUBuffer | null;
  groundWireCount: number;
  /** The ground indices whose edges are being built in the worker (`ensureGroundWire`). */
  groundWireAsked?: Uint32Array;
  /** Kept so the ground's edge list can be built on demand rather than upfront. */
  groundIndices: Uint32Array;
  /** GPU footprint, growing as the texture and the ground's edges arrive. */
  bytes: number;
  /** For culling; null for the level, which is always drawn. */
  bounds: Bounds | null;
  /** A world tile, drawn with `LevelDraw.tiles` where the level's own look is resolved from its contents. */
  tile: boolean;
  /** Atlas bind groups by pipeline, dropped whenever `texture` changes. */
  atlasGroups: Map<GPURenderPipeline, GPUBindGroup>;
  /** Set when freed, so a texture still decoding is not attached to it. */
  freed: boolean;
  /**
   * A slabbed level's (levelSlabs.ts): the slab's number, -1 for the spill. Its ground wire is built from the
   * level's ground (`groundRange`), its structure edges cut when the wire is first shown (`cutLevelEdges`).
   */
  slab?: number;
  /** A slab's vertex range in the level's ground, for its ground wire; its own `groundIndices` are not kept. */
  groundRange?: { global: Uint32Array; lo: number; hi: number };
  /** Drawn on its own once its buffers are up, not waited for with the rest of the level (the edges' spill). */
  late?: boolean;
  /** A slab drawn once before the rest of its level was up (`touchSlab`). */
  touched?: boolean;
  /** How far its touch has come (`touchSlab`): index sets done, and indices of the next. */
  touchAt?: { set: number; at: number };
}

/** The uniform slots of one frame's level and tile passes; see `pushMeshUniforms`. */
interface MeshSlots {
  /** By `groundKey`: the level and the tiles can differ in colour and texture. */
  ground: Map<string, number>;
  /** [without a texture, with one]. */
  struct: [number, number];
  /** The glass at the structures' end (`drawLevelGlass`), [without a texture, with one]. */
  glass: [number, number];
  seal: [number, number];
  wire: number;
  groundWire: number;
  water: number;
  /** The tiled terrain's ground slot; 0 without one. */
  terrain: number;
  /** The plants' slot; 0 without them. */
  plants: number;
}

function groundKey(colour: boolean, textured: boolean): string {
  return `${colour ? 1 : 0}${textured ? 1 : 0}`;
}

function alphaBlend(): GPUBlendState {
  return {
    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  };
}

/** Pass-bit keys of a chunk some of whose filters could not be applied: never equal, so retried. */
const PARTIAL_PASS = '\u0000partial';

function align4(n: number): number {
  return (n + 3) & ~3;
}

function clampU16(v: number): number {
  // Rounds as Math.round does for these non-negative values, without the call.
  return v < 0 ? 0 : v > 65535 ? 65535 : (v + 0.5) | 0;
}

/** Unit cube centred on the origin, 4 verts per face so normals stay flat. */
function buildCubeGeometry(): { vertices: Float32Array; indices: Uint16Array } {
  const faces: Array<[number[], number[], number[], number[], number[]]> = [
    [[0, 0, 1], [-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]],
    [[0, 0, -1], [0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]],
    [[1, 0, 0], [0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]],
    [[-1, 0, 0], [-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]],
    [[0, 1, 0], [-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]],
    [[0, -1, 0], [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]],
  ];
  const vertices = new Float32Array(6 * 4 * 6);
  const indices = new Uint16Array(6 * 6);
  let vo = 0;
  let io = 0;
  faces.forEach((face, fi) => {
    const [n, ...corners] = face;
    for (const c of corners) {
      vertices[vo++] = c[0];
      vertices[vo++] = c[1];
      vertices[vo++] = c[2];
      vertices[vo++] = n[0];
      vertices[vo++] = n[1];
      vertices[vo++] = n[2];
    }
    const b = fi * 4;
    indices[io++] = b;
    indices[io++] = b + 1;
    indices[io++] = b + 2;
    indices[io++] = b;
    indices[io++] = b + 2;
    indices[io++] = b + 3;
  });
  return { vertices, indices };
}

/**
 * Grid on the world XZ plane plus optional axis needles, as pos(3)+rgba(4).
 * Every tenth line is brighter so scale stays readable while flying.
 */
function buildGridVertices(
  spacing: number,
  extent: number,
  showGrid: boolean,
  showAxes: boolean,
): Float32Array {
  const out: number[] = [];
  const push = (x: number, y: number, z: number, r: number, g: number, b: number, a: number) => {
    out.push(x, y, z, r, g, b, a);
  };

  if (showGrid && spacing > 0) {
    const n = Math.min(2000, Math.floor(extent / spacing));
    for (let i = -n; i <= n; i++) {
      if (i === 0) continue; // drawn as a coloured axis below
      const p = i * spacing;
      const major = i % 10 === 0;
      // Quiet lines (render/quietGround.ts, DESIGN.md RA-21).
      const [c, a] = major ? GROUND_LINES.major : GROUND_LINES.minor;
      push(-extent, 0, p, c, c, c * 1.06, a);
      push(extent, 0, p, c, c, c * 1.06, a);
      push(p, 0, -extent, c, c, c * 1.06, a);
      push(p, 0, extent, c, c, c * 1.06, a);
    }
    const [cc, ca] = GROUND_LINES.centre;
    push(-extent, 0, 0, cc, cc, cc * 1.06, ca);
    push(extent, 0, 0, cc, cc, cc * 1.06, ca);
    push(0, 0, -extent, cc, cc, cc * 1.06, ca);
    push(0, 0, extent, cc, cc, cc * 1.06, ca);
  }

  if (showAxes) {
    const len = extent * 0.06;
    push(0, 0, 0, 1, 0.25, 0.25, 1);
    push(len, 0, 0, 1, 0.25, 0.25, 1);
    push(0, 0, 0, 0.3, 1, 0.35, 1);
    push(0, len, 0, 0.3, 1, 0.35, 1);
    push(0, 0, 0, 0.35, 0.55, 1, 1);
    push(0, 0, len, 0.35, 0.55, 1, 1);
  }

  return new Float32Array(out);
}








/** `into` filled with `from`'s first values, widened by the engine's own copy. */
function widen<T extends Uint32Array | Float32Array>(into: T, from: Uint16Array): T {
  into.set(from.subarray(0, into.length));
  return into;
}
