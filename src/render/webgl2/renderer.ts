import { GlZones } from './zones';
import { relativeCut } from '../followCut';
import { GlSpawnMarks } from './spawnMarks';
import { GlAbilityFx } from './abilityFx';
import { GlPlants, type GlPlantIndices } from './plants';
import type { PlantPlan } from '../plants';
import { GlVolumeContours } from './volumeContours';
import { GlRanges } from './ranges';
import { VOL_CFG, VOL_M, type VolumeDraw } from '../../volumes/gpu';
import { GlFigures } from './figures';
import { GlSymbols } from './symbols';
import { GlPost } from './post';
import { GlPeople } from './people';
import { GlTracks } from './tracks';
import { GlDirField } from './dirField';
import { ATLAS_MIP_LEVELS, isRawAtlas, readRawAtlas } from '../../data/atlas';
import { packLineStarts, type LineData } from '../../data/lines';
import { CURVE_LUT_SIZE } from '../../state/curve';
import type { Bounds, Dataset } from '../../state/types';
import { LUT_HEIGHT, LUT_WIDTH, teamPaletteIndex } from '../colors';
import { GROUND_LINES } from '../quietGround';
import { filterColumnData, packSignTables, secondTable, signTableWidth } from '../filterTables';
import { FilterStaging, type StageOps } from '../filterStaging';
import { halfToFloat } from '../half';
import {
  BLOCK_TEX_WIDTH,
  CHUNK_ROWS,
  FILTER_MASK_WIDTH,
  GpuInitError,
  HEAT_DEPTH_LAYERS,
  MAX_PLAN_BLOCKS,
  SAMPLE_BLOCK,
  TILE_TABLE_WIDTH,
  type ActiveFilter,
  type BackendKind,
  type CapturedFrame,
  type FrameParams,
  type SceneStatic,
  type FrameResult,
  type GpuLimits,
  type Renderer,
} from '../types';
import {
  checkFramebuffer,
  compileProgram,
  createTexture,
  enableReverseZ,
  GlError,
  probeFloatSupport,
  UniformCache,
  programStillCompiling,
  warmPrograms,
  type ClipControl,
  type FloatTargetSupport,
  putCut,
  setFollowCut,
} from './glutil';
import { solidCut } from '../../cut/draw';
import {
  COMPOSITE_FS,
  CUBE_FS,
  CUBE_VS,
  SAMPLE_BOX_FS,
  SAMPLE_BOX_VS,
  FILTER_PASS_FS,
  FULLSCREEN_VS,
  HEAT_FS,
  HEAT_VS,
  LINE_FS,
  LINE_HEAT_FS,
  LINE_HEAT_VS,
  LINE_VS,
  LOOK_FS,
  LOOK_VS,
  MAP_FS,
  MAP_VS,
  MESH_FS,
  MESH_VS,
  PEEL_FS,
  PEEL_VS,
  WIRE_FS,
  WIRE_VS,
  BLEND_FS,
  SCALE_FS,
} from './shaders';
import { LEVEL_GLASS_OPACITY, levelAtlas, solidStructureCount, structuresOcclude, type Level, type ModelLevel } from '../level';
import { groundEdges, groundEdgesInRange } from '../groundEdges';
import type { LevelIndexSets, LevelTextureUploader } from '../levelIndices';
import { CULL_SLAB_BYTES, SLAB_BYTES, SlabRuns, TOUCH_INDICES, beyondReach, glassCounts, objectReach, slabBounds, slabPlan, slabVertices, splitEdges, splitIndices, splitLevel, touchDraws, type IndexList, type SetSplit, type SlabPlan } from '../levelSlabs';
import { boxOutsideFrustum, diffWorldTiles, frustumPlanes, textureBytes, TileSwap, worldTileBufferBytes } from '../worldTiles';
import type { WorldTile } from '../../world/tileSet';
import { GlTerrain } from './terrain';
import { SIDE_INDICES } from '../sampleBoxes';
import { GlSampleBoxes } from './sampleBoxes';
import { GlBoxes, type GlBoxCell } from './boxes';
import { num, t } from '../../i18n';
import { GlFrameTimer, type FrameRing } from './frameTimer';
import { GlHeatTiles } from './heatTilesPass';
import { GlWorldHeat } from './worldHeat';
import { withWorldLook, worldLookOf, type WorldGrid, type WorldHeatDraw } from '../worldHeat';


/** Texture width for the row store. Power of two so the shader can shift/mask. */
const ROW_TEX_WIDTH = 8192;
const ROW_TEX_SHIFT = 13;
/** Per-frame block index texture: 16 rows of 4096, whichever chunk they serve. */
const MAX_BLOCKS = MAX_PLAN_BLOCKS;
const BLOCK_SHIFT = Math.log2(SAMPLE_BLOCK);
/**
 * Texture unit for line heat's segment starts. Past the sixteen the point splat
 * already fills; WebGL2 guarantees 32 combined units and 16 per vertex stage, of
 * which the vertex stage then uses eleven.
 */
const LINE_UNIT = 16;
/** The tile table's texture unit; see `bindAtlas`. */
const TILE_UNIT = 17;
/** The level's surface atlas (`bindAtlas`); 20 and 21 are the figures' (`webgl2/figures.ts`). */
const LEVEL_SURFACE_UNIT = 22;
/** The heat pass's bearing texture (`setDirections`). */
const DIR_UNIT = 18;
/** The heat pass's per-row weight, when heat is weighed by value (`RenderParams.weightColumn`). */
const WEIGHT_UNIT = 19;
/**
 * Units 4-7 once held four filters' values; now unit 4 holds the pass byte
 * (`ensurePassMasks`) and the rest keep their old numbers.
 */
const FILTER_UNITS = 4;
const PASS_UNIT = 4;
/** Rows of bearings uploaded a frame at most, a whole number of texture rows: half a megabyte. */
const DIR_SLICE_ROWS = 64 * ROW_TEX_WIDTH;

/** A chunk on its way to the GPU, a slice a frame; see `flushDataUpload`. */
interface PendingChunk {
  start: number;
  rows: number;
  /** The next row to read: bounds first, then packing. */
  cursor: number;
  packing: boolean;
  min: [number, number, number];
  max: [number, number, number];
  /** Its position bands made so far (BAND_ROWS rows each), one a frame; see `makeBand`. */
  posTex: WebGLTexture[];
  /** The time bands beside them, when the dataset has row times and lifetimes. */
  timeTex: WebGLTexture[] | null;
}

interface GpuChunk {
  /** Positions in bands of BAND_ROWS rows, each its own texture; see `makeBand`. */
  posTex: WebGLTexture[];
  /** First dataset row in this chunk. */
  start: number;
  /**
   * Line heat: where each row's segment starts, and its flags (RGBA16UI, laid
   * out like `posTex`). Only while line heat has routes; see `setLines`.
   */
  lineTex: WebGLTexture | null;
  /**
   * Quantised row time and lifetime. Allocated only when the dataset has both a
   * time and a person column, since a lifetime is undefined without both — and
   * at 2 bytes per row per channel it is not worth carrying speculatively.
   */
  timeTex: WebGLTexture[] | null;
  /** One bearing byte a row (R8UI, laid out like `posTex`), made when the heat pass first wants it. */
  dirTex: WebGLTexture | null;
  rows: number;
  aabbMin: [number, number, number];
  aabbSize: [number, number, number];
  timeMin: number;
  /** Chunk time span / 65535, the dequantisation step. */
  timeScale: number;
  /** Lifetime cap / 65534; 65535 is reserved as the "no successor" sentinel. */
  lifeScale: number;
}

interface Prog {
  prog: WebGLProgram;
  u: UniformCache;
}

/** A mesh's per-vertex arrays (`uploadVertices`). */
type MeshVertexSource = Pick<MeshSource, 'vertices' | 'colours' | 'uvs' | 'uvTiles' | 'tileRects' | 'uvBlend'>;

/** A mesh's per-vertex buffers, made before its index sets (`uploadVertices`). */
type GlVertices = Pick<GlMesh, 'vbo' | 'colourVbo' | 'uvVbo' | 'tileVbo' | 'blendVbo' | 'tileTex' | 'bytes'>;

/** A slabbed level (levelSlabs.ts): its arrays, how it is cut, its water as cut, its edges until they are cut. */
interface LevelSlabs {
  src: MeshSource;
  plan: SlabPlan;
  water: SetSplit;
  edges: Uint32Array | null;
}

/** Work on the level spread over frames (`stepLevelJobs`): its build, a new simplification's, its edges' cut. */
interface LevelIndexJob {
  /** Per mesh: its new buffers, the sets, and how many structure indices at their end are glass. */
  parts: { mesh: GlMesh; buffers: (WebGLBuffer | null)[]; sets: IndexList[]; edges: Uint32Array; glass: number }[];
  spill?: GlMesh | null;
  ground?: Uint32Array;
  edges?: Uint32Array;
}

interface LevelJob {
  kind: 'build' | 'indices' | 'edges';
  /** Each step a slice of work or a mesh made. */
  steps: Generator<void, void, void>;
  /** Meshes and buffers it made, let go if it is given up. */
  meshes: GlMesh[];
  buffers: WebGLBuffer[];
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
/** Seven-float vertices kept on the card: their buffer, how it is read, the floats it has room for. */
interface KeptVerts {
  buf: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  capacity: number;
}

interface GlMesh {
  vbo: WebGLBuffer;
  /** Null without colours: the attribute reads constant white (`bindAtlas`). */
  colourVbo: WebGLBuffer | null;
  /** Null without UVs: the attribute reads constant -1 (`bindAtlas`). */
  uvVbo: WebGLBuffer | null;
  tileVbo: WebGLBuffer | null;
  /** Painted ground's layer weights; null without: the attribute reads constant 0 (`bindAtlas`). */
  blendVbo: WebGLBuffer | null;
  tileTex: WebGLTexture | null;
  /** The level's atlas once decoded, or a tile's own image; null without one. */
  texture: WebGLTexture | null;
  /** The level's surface atlas (normal, roughness, metal: `ModelLevel.surface`) once written; absent without one. */
  surface?: WebGLTexture | null;
  /** Shaded VAO, its element buffer the ground's; the other sets are swapped in and back. */
  vao: WebGLVertexArrayObject;
  /** Positions only, with the structure edges. */
  wireVao: WebGLVertexArrayObject;
  groundIbo: WebGLBuffer | null;
  structIbo: WebGLBuffer | null;
  wireIbo: WebGLBuffer | null;
  /** Structure edges not uploaded yet: sent the first frame the wire is drawn (`ensureStructureWire`). */
  wireSource: Uint32Array | null;
  waterIbo: WebGLBuffer | null;
  groundCount: number;
  /** The structure indices drawn solid (and into depth); the glass after them, `glassCount`, only see-through. */
  structCount: number;
  glassCount: number;
  wireCount: number;
  waterCount: number;
  /** Ground edges, built the first time the ground is asked for as a wireframe. */
  groundWireIbo: WebGLBuffer | null;
  groundWireCount: number;
  /** The ground indices whose edges are being built in the worker (`ensureGroundWire`). */
  groundWireAsked?: Uint32Array;
  /** Let go (`freeMesh`): a late answer for it is dropped. */
  freed?: boolean;
  groundIndices: Uint32Array;
  /** GPU footprint, growing as the atlas and the ground's edges arrive. */
  bytes: number;
  /** For culling; null for the level, which is always drawn. */
  bounds: Bounds | null;
  /** A world tile, drawn with `LevelDraw.tiles` where the level's own look is resolved from its contents. */
  tile: boolean;
  /** A slabbed level's (levelSlabs.ts): the slab's number, -1 for the spill; see the WebGPU renderer's. */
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

/** The scene pass's background; the tactical display swaps exactly this for its own. */
const SCENE_CLEAR = [0.086, 0.09, 0.102] as const;

export class Webgl2Renderer implements Renderer, LevelTextureUploader {
  readonly kind: BackendKind = 'webgl2';

  private readonly gl: WebGL2RenderingContext;
  private readonly float: FloatTargetSupport;
  /**
   * Accumulation format for the current mode: one channel, or four for team
   * colours.
   *
   * Mutable, because the wide target is only worth having in the one mode with
   * something to put in the extra channels. The heat pass is the hottest in the
   * program and it is blend-bound, so quadrupling its read-modify-write bandwidth
   * to carry three channels of zeroes is not a rounding error at 4K.
   */
  private heatInternalFormat: number;
  /** 1 or 4. Decides the internal format and the readback stride. */
  private heatChannels: 1 | 4 = 1;
  readonly heatPrecision: 'f16' | 'f32';

  private readonly heatProg: Prog;
  /** Line heat's splat, compiled the first time it is drawn. Null until then. */
  private lineHeatProg: Prog | null = null;
  /** Set when compiling it failed, so the failure is not retried every frame. */
  private lineHeatBroken = false;
  /** The routes `setLines` was given, for the box their starts are quantised to. */
  private lines: LineData | null = null;
  private readonly compositeProg: Prog;
  private readonly lineProg: Prog;
  private readonly cubeProg: Prog;
  private readonly lookProg: Prog;
  private readonly scaleProg: Prog;
  private readonly blendProg: Prog;
  private readonly mapProg: Prog;
  private readonly meshProg: Prog;
  private readonly wireProg: Prog;
  /** Depth-only peel pass; see peelDepthLayers. */
  private readonly peelProg: Prog;

  private chunks: GpuChunk[] = [];
  /** Whether depth is drawn reverse-Z: with `EXT_clip_control` (render/depth.ts). */
  readonly reverseZ: boolean;
  /** The clip control extension when reverse-Z is on, for passes that draw the classic way (the ranges' views). */
  private readonly clipControl: ClipControl | null;
  /** Ceiling on row-texture memory; overshooting it is what kills a context. */
  gpuBudgetBytes = 2 * 1024 ** 3;
  gpuBytesUsed = 0;
  residentRows = 0;
  /** Rows that did not fit and are therefore not being drawn at all. */
  droppedRows = 0;

  private width = 1;
  private height = 1;
  private heatWidth = 1;
  private heatHeight = 1;

  private sceneFbo: WebGLFramebuffer | null = null;
  private sceneColor: WebGLTexture | null = null;
  private sceneDepth: WebGLTexture | null = null;
  private heatFbo: WebGLFramebuffer | null = null;
  private heatColor: WebGLTexture | null = null;
  private heatDepth: WebGLTexture | null = null;
  /** One frame's estimate, before it is blended into `heatColor`. */
  private heatScratchFbo: WebGLFramebuffer | null = null;
  private heatScratch: WebGLTexture | null = null;

  private readonly blockTex: WebGLTexture;
  private readonly lutTex: WebGLTexture;
  private readonly curveTex: WebGLTexture;
  private teamSignTex: WebGLTexture | null = null;
  /** The tables it holds. */
  private signsHeld: [Int8Array | null, Int8Array | null] = [null, null];
  private teamSignWidth = 0;
  private dummyUintTex: WebGLTexture | null = null;
  private blockStagingBuf: Int32Array | null = null;

  /**
   * Per-row filter values, uploaded on first use and keyed by chunk + column.
   *
   * Lazy because a filter column costs 4 bytes per row — 40MB per column on a
   * 10M-row dataset — and most retained columns are never actually filtered on.
   */
  private readonly filterTextures = new Map<string, WebGLTexture>();
  /** Filter columns on their way to the GPU a slice a frame, and the filters drawn meanwhile (`prepareFilters`). */
  private readonly filterStaging = new FilterStaging<WebGLTexture>();
  private filterScratch = new Float32Array(0);
  private readonly filterOps: StageOps<WebGLTexture> = {
    chunkCount: () => this.chunks.length,
    chunkRows: (c) => this.filterRows(c),
    resident: (c, column) => this.filterTextures.has(`${c}:${column}`),
    source: (column) => (this.dataset ? filterColumnData(this.dataset, column) : null),
    passReady: () => !!this.filterPassProg || !programStillCompiling(this.gl, FULLSCREEN_VS, FILTER_PASS_FS, 'filter pass'),
    reserve: (c) => {
      const cost = ROW_TEX_WIDTH * Math.ceil(this.filterRows(c) / ROW_TEX_WIDTH) * 4;
      if (this.gpuBytesUsed + cost > this.gpuBudgetBytes) this.evictFilterTextures(new Set(), cost);
      if (this.gpuBytesUsed + cost > this.gpuBudgetBytes) return false;
      this.gpuBytesUsed += cost;
      return true;
    },
    allocate: (c) => {
      const gl = this.gl;
      const tex = createTexture(gl, { width: ROW_TEX_WIDTH, height: Math.ceil(this.filterRows(c) / ROW_TEX_WIDTH), internalFormat: gl.R32F, format: gl.RED, type: gl.FLOAT });
      gl.bindTexture(gl.TEXTURE_2D, null);
      return tex;
    },
    write: (tex, c, src, from, to) => {
      // `from` is always a whole texture row: the slices are whole rows.
      const gl = this.gl;
      const start = c * CHUNK_ROWS + from;
      const n = to - from;
      const height = Math.ceil(n / ROW_TEX_WIDTH);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (src instanceof Float32Array && n === height * ROW_TEX_WIDTH) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, from / ROW_TEX_WIDTH, ROW_TEX_WIDTH, height, gl.RED, gl.FLOAT, src, start);
      } else {
        if (this.filterScratch.length < height * ROW_TEX_WIDTH) this.filterScratch = new Float32Array(height * ROW_TEX_WIDTH);
        const data = this.filterScratch;
        for (let i = 0; i < n; i++) data[i] = src[start + i];
        data.fill(0, n, height * ROW_TEX_WIDTH);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, from / ROW_TEX_WIDTH, ROW_TEX_WIDTH, height, gl.RED, gl.FLOAT, data, 0);
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
    },
    land: (c, column, tex) => {
      this.filterTextures.set(`${c}:${column}`, tex);
    },
    discard: (c, _column, tex) => {
      if (tex) this.gl.deleteTexture(tex);
      this.gpuBytesUsed -= ROW_TEX_WIDTH * Math.ceil(this.filterRows(c) / ROW_TEX_WIDTH) * 4;
    },
  };
  /** One filter's category mask while the pass bytes are built; see `ensurePassMasks`. */
  private filterMaskTex: WebGLTexture | null = null;
  private filterMaskRows = 0;
  /**
   * Per chunk, every active filter folded into one byte a row (R8, one texel a
   * row like the row textures), and the filter keys it was built for.
   */
  private readonly passMasks = new Map<number, { tex: WebGLTexture; fbo: WebGLFramebuffer; keys: string[]; bytes: number }>();
  private filterPassProg: Prog | null = null;
  /** Bound to unused filter units; sampling an unbound unit is undefined. */
  private dummyTex: WebGLTexture | null = null;
  private dataset: Dataset | null = null;

  private readonly emptyVao: WebGLVertexArrayObject;
  readonly gpuName: string | null;
  readonly gpuLimits: GpuLimits;

  private cubeVao: WebGLVertexArrayObject;
  private cubeGeom: WebGLBuffer;
  private cubeIndex: WebGLBuffer;
  private cubeInstances: WebGLBuffer;
  private cubeInstanceCapacity = 0;

  private lookVao: WebGLVertexArrayObject;
  private lookGeom: WebGLBuffer;

  private lineVao: WebGLVertexArrayObject;
  private lineBuf: WebGLBuffer;
  private lineVertCount = 0;
  private lineSignature = '';

  private trailVao: WebGLVertexArrayObject;
  private trailBuf: WebGLBuffer;
  private trailCapacity = 0;

  private overlayVao: WebGLVertexArrayObject;
  private overlayBuf: WebGLBuffer;
  private overlayCapacity = 0;
  /** The lines over the picture (`FrameParams.topVerts`), made when first asked for. */
  private top: { buf: WebGLBuffer; vao: WebGLVertexArrayObject; capacity: number } | null = null;
  /** The replay's objective lines under the units (`FrameParams.objectivesUnder`), a buffer of their own. */
  private underTop: { buf: WebGLBuffer; vao: WebGLVertexArrayObject; capacity: number } | null = null;
  /** `FrameParams.sceneStatic` on the GPU, and the version uploaded. */
  private sceneStatic: { version: number; tris: KeptVerts; lines: KeptVerts } | null = null;
  /** `FrameParams.topStatic` on the GPU, and the version uploaded. */
  private topStatic: { buf: WebGLBuffer; vao: WebGLVertexArrayObject; capacity: number; version: number } | null = null;
  /** The triangles over the picture (`FrameParams.topTris`) and which array they last were. */
  private topTris: { buf: WebGLBuffer; vao: WebGLVertexArrayObject; capacity: number; data: Float32Array | null; count: number } | null = null;
  /** The capture zones' discs (`FrameParams.objectiveZones`), made on first use. */
  private zones: GlZones | null = null;
  /** The layout's spawn points one by one (`FrameParams.spawnMarks`), made on first use. */
  private spawnMarks: GlSpawnMarks | null = null;
  /** The heroes' abilities (`FrameParams.abilityFx`), made on first use. */
  private abilityFx: GlAbilityFx | null = null;
  /** The level's plants (`../plants.ts`), made when a level has any. */
  private plants: GlPlants | null = null;
  /** The volumes' lines on the level (`FrameParams.volumeContours`), made on first use. */
  private volumeContours: GlVolumeContours | null = null;
  /** The engagement ranges (`FrameParams.ranges`), made on first use. */
  private ranges: GlRanges | null = null;
  /** The see-through triangles on the ground (`FrameParams.groundTris`), the same. */
  private groundTris: { buf: WebGLBuffer; vao: WebGLVertexArrayObject; capacity: number; data: Float32Array | null; count: number } | null = null;
  private triVao: WebGLVertexArrayObject;
  /** Instanced figures, made on first use. */
  private figures: GlFigures | null = null;
  /** The camera relative to the frame's origin, for the figures. */
  private readonly relCamera = new Float32Array(3);
  private symbols: GlSymbols | null = null;
  /** The tactical display's screen pass; made the first time it is asked for. */
  private post: GlPost | null = null;
  /** Every unit of a large dataset placed on the GPU (transform feedback): `tracks.ts`. */
  private tracks: GlTracks | null = null;
  /** The people behind walls (`peopleThrough.ts`), once there are any. */
  private people: GlPeople | null = null;
  private triBuf: WebGLBuffer;
  private triCapacity = 0;

  /** Cached readPixels format/type for the heat target; 0 means not yet queried. */
  private readFormat = 0;
  private readType = 0;

  private mapTex: WebGLTexture | null = null;
  /** The model level's geometry; null for an image level or none. */
  /** The model level's meshes: one, or a big level's slabs and spills (levelSlabs.ts). */
  private levelMeshes: GlMesh[] = [];
  /** A slabbed level: its arrays and cut, for a new simplification and the edges; null otherwise. */
  private levelSlabs: LevelSlabs | null = null;
  /** Work on the level spread over frames, first first (`stepLevelJobs`). */
  private levelJobs: LevelJob[] = [];
  /**
   * The streamed world tiles' geometry, by tile id, with the tile object each
   * was uploaded from - identity is what says a tile is unchanged. See
   * `setWorldTiles`.
   */
  private tileMeshes = new Map<string, GlMesh>();
  private readonly tileSources = new Map<string, WorldTile>();
  /** Tiles out of the set, drawn until their replacements are uploaded. */
  private readonly tileSwap = new TileSwap<GlMesh>();
  /** What the tiles hold on the GPU, buffers and images together. */
  private tileBytes = 0;
  /**
   * The meshes this frame draws: the level's, then every tile in view. Decided
   * once per frame in `drawScene`, so the colour pass and every depth pass after
   * it draw exactly the same geometry - a tile in the colour but not in the depth
   * would show heat through a hill that is plainly there.
   */
  private frameMeshes: GlMesh[] = [];
  /** A tiled terrain's ground (`terrain.ts`), made with the first one, and this frame's. */
  private terrain: GlTerrain | null = null;
  private frameTerrain: FrameParams['terrain'] | null = null;
  /** A tiled terrain's placed objects (`boxes.ts`), and the cells of them in view this frame. */
  private boxes: GlBoxes | null = null;
  /** The raw samples' boxes (`sampleBoxes.ts`). */
  private samples: { held: GlSampleBoxes; box: Prog; sides: WebGLBuffer } | null = null;
  private frameBoxes: GlBoxCell[] = [];
  /** Some of the plants' slabs still wait for their first draw (`touchPlants`): another frame is wanted. */
  private touchingPlants = false;
  /** This frame's draws of the level's plants and placed models (`GlPlants.plan`), or null. */
  private framePlants: PlantPlan | null = null;
  private readonly boxPlanes = new Float32Array(20);
  private readonly planes = new Float32Array(20);
  /** The level's slabs are culled by view and reach (`ModelLevel.cullStructures`). */
  private levelCull = false;
  /**
   * Bumped on every level change, so an atlas that finishes decoding after the
   * level it belonged to was replaced is dropped rather than uploaded onto the
   * new one.
   */
  private atlasToken = 0;
  /** Peeled depth layers, nearest first. See HEAT_DEPTH_LAYERS. */
  private peelDepth: WebGLTexture[] = [];
  /** Layers peeled this frame (`peelDepthLayers`): none when no drawn structure stands in front of the heat. */
  private peeledLayers = 0;
  private peelFbo: WebGLFramebuffer[] = [];
  /**
   * The nearest *structure* surface, kept apart from the scene's depth.
   *
   * The scene depth holds the nearest surface of any kind, and that conflation is
   * what made one occlusion control unable to serve both terrain and walls. With
   * this beside it the heat pass can tell the two apart: something opaque in
   * front and no structure in front means the occluder is terrain.
   */
  private structDepth: WebGLTexture | null = null;
  private structDepthFbo: WebGLFramebuffer | null = null;
  /** The level's own GPU footprint: its map, or its mesh and atlas. */
  private levelOwnBytes = 0;

  /** Background geometry's GPU footprint, the world tiles included, reported alongside the row data. */
  /** Whether the engagement ranges still have views to take (`ranges/viewshed.ts`): the engine keeps drawing frames until they are. */
  get rangesPending(): boolean {
    return this.ranges?.pending ?? false;
  }

  get levelBytes(): number {
    return this.levelOwnBytes + this.tileBytes + (this.terrain?.bytes ?? 0) + (this.boxes?.bytes ?? 0) + (this.plants?.bytes ?? 0);
  }

  /** The GPU tracks' room here: their keys in integer textures, a square of the largest. */
  get gpuTracksMaxBytes(): number {
    return GlTracks.maxBytes(this.gl);
  }

  get gpuTracksBytes(): number {
    return this.tracks?.bytes ?? 0;
  }

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      // The scene renders into our own FBO, so the default framebuffer needs no
      // depth or stencil of its own.
      depth: false,
      stencil: false,
      desynchronized: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl || gl.isContextLost()) throw new GpuInitError(t('render.backend.unavailable', { api: 'WebGL2' }));
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', this.onContextLost);

    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const name = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null;
    this.gpuName = typeof name === 'string' ? name : null;
    this.gpuLimits = {
      maxTextureSize: (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || 0,
      // WebGL has no buffer-size limit to report.
      maxBufferBytes: null,
    };

    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.aniso = aniso && { name: aniso.TEXTURE_MAX_ANISOTROPY_EXT, value: Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) };

    this.float = probeFloatSupport(gl);
    if (!this.float.renderF16 && !this.float.renderF32) {
      throw new GpuInitError(t('render.webgl2.noFloatTargets', { extension: 'EXT_color_buffer_float' }));
    }
    // 32-bit accumulation needs EXT_float_blend; without it the additive draw is
    // silently dropped, so fall back to 16-bit rather than render nothing.
    this.heatInternalFormat = this.float.blendF32 ? gl.R32F : gl.R16F;
    this.heatPrecision = this.float.blendF32 ? 'f32' : 'f16';
    // Paint and cloud (worldHeat.ts) where float targets can be added into: the engine offers them when the
    // renderer has `worldHeatLimits`, so it is only there when they can be drawn.
    if (GlWorldHeat.supported(this.float)) {
      Object.defineProperty(this, 'worldHeatLimits', { get: () => this.worldHeat().limits, configurable: true });
    }
    // Reverse-Z where clip control allows it (render/depth.ts), before any program compiles.
    this.clipControl = enableReverseZ(gl);
    this.reverseZ = this.clipControl !== null;

    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const neededHeight = Math.ceil(CHUNK_ROWS / ROW_TEX_WIDTH);
    if (maxTex < ROW_TEX_WIDTH || maxTex < neededHeight) {
      throw new GpuInitError(
        t('render.webgl2.textureTooSmall', {
          limit: 'MAX_TEXTURE_SIZE',
          size: num(maxTex),
          needed: num(Math.max(ROW_TEX_WIDTH, neededHeight)),
        }),
      );
    }

    this.heatProg = this.makeProg(HEAT_VS, HEAT_FS, 'heat');
    this.compositeProg = this.makeProg(FULLSCREEN_VS, COMPOSITE_FS, 'composite');
    this.lineProg = this.makeProg(LINE_VS, LINE_FS, 'line');
    this.cubeProg = this.makeProg(CUBE_VS, CUBE_FS, 'cube');
    this.lookProg = this.makeProg(LOOK_VS, LOOK_FS, 'look');
    this.scaleProg = this.makeProg(FULLSCREEN_VS, SCALE_FS, 'scale');
    this.blendProg = this.makeProg(FULLSCREEN_VS, BLEND_FS, 'blend');
    this.mapProg = this.makeProg(MAP_VS, MAP_FS, 'map');
    this.meshProg = this.makeProg(MESH_VS, MESH_FS, 'mesh');
    this.wireProg = this.makeProg(WIRE_VS, WIRE_FS, 'wire');
    // Positions and the UVs: depth only, but a cut-out texel must not count as
    // a surface. See PEEL_FS.
    this.peelProg = this.makeProg(PEEL_VS, PEEL_FS, 'peel');

    const emptyVao = gl.createVertexArray();
    if (!emptyVao) throw new GpuInitError('createVertexArray failed');
    this.emptyVao = emptyVao;

    // Two-dimensional, not a single long row. A 16384x1 texture is past the limit
    // on plenty of drivers — 8192 is common — and going past it fails silently:
    // the allocation is dropped, every upload errors, and the shader reads zeros,
    // which makes the sampler draw block 0 of every chunk for ever.
    this.blockTex = createTexture(gl, {
      width: BLOCK_TEX_WIDTH,
      height: MAX_BLOCKS / BLOCK_TEX_WIDTH,
      internalFormat: gl.R32I,
      format: gl.RED_INTEGER,
      type: gl.INT,
    });
    this.lutTex = createTexture(gl, {
      width: LUT_WIDTH,
      height: LUT_HEIGHT,
      internalFormat: gl.RGBA8,
      format: gl.RGBA,
      type: gl.UNSIGNED_BYTE,
      filter: gl.LINEAR,
    });
    // R16F, not RGBA8: the ramp is sampled per fragment and then summed
    // thousands of times over, so quantisation error in it accumulates rather
    // than cancelling, and 8 bits shows as banding in a large sprite. R16F is
    // filterable in core WebGL2 where R32F needs OES_texture_float_linear, so
    // this gets linear interpolation for free — the table is uploaded as f32 and
    // converted by the driver.
    this.curveTex = createTexture(gl, {
      width: CURVE_LUT_SIZE,
      height: 1,
      internalFormat: gl.R16F,
      format: gl.RED,
      type: gl.FLOAT,
      filter: gl.LINEAR,
    });

    const cube = buildCubeGeometry();
    this.cubeGeom = mustBuffer(gl);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeGeom);
    gl.bufferData(gl.ARRAY_BUFFER, cube.vertices, gl.STATIC_DRAW);
    this.cubeIndex = mustBuffer(gl);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.cubeIndex);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, cube.indices, gl.STATIC_DRAW);
    this.cubeInstances = mustBuffer(gl);
    this.cubeVao = this.buildCubeVao();

    this.lookGeom = mustBuffer(gl);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lookGeom);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 1]), gl.STATIC_DRAW);
    this.lookVao = this.buildLookVao();

    this.lineBuf = mustBuffer(gl);
    this.lineVao = this.buildLineVao(this.lineBuf);
    this.trailBuf = mustBuffer(gl);
    this.trailVao = this.buildLineVao(this.trailBuf);
    this.overlayBuf = mustBuffer(gl);
    this.overlayVao = this.buildLineVao(this.overlayBuf);
    // Same layout as a line vertex: position and colour.
    this.triBuf = mustBuffer(gl);
    this.triVao = this.buildLineVao(this.triBuf);

    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    gl.bindVertexArray(null);
    // The figures', the GPU tracks', the glyphs' and the placed structures' programs, started now and linked in the background: the
    // first frame of a replay would otherwise wait for them (a quarter of a second for the tracks' place pass).
    warmPrograms(gl, () => {
      GlFigures.warm(gl);
      new GlTracks(gl);
      new GlSymbols(gl);
      GlPlants.warm(gl);
      // The first filter's pass likewise (`ensurePassMasks`).
      compileProgram(gl, FULLSCREEN_VS, FILTER_PASS_FS, 'filter pass');
    });
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  private makeProg(vs: string, fs: string, label: string): Prog {
    const prog = compileProgram(this.gl, vs, fs, label);
    return { prog, u: new UniformCache(this.gl, prog) };
  }

  // ---------------------------------------------------------------- geometry

  private buildCubeVao(): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new GpuInitError('createVertexArray failed');
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeGeom);
    // pos(3) + normal(3), stride 24
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeInstances);
    // iPos(3) + iColor(3) + iOrient(2), stride 32
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 32, 12);
    gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 32, 24);
    gl.vertexAttribDivisor(4, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.cubeIndex);
    gl.bindVertexArray(null);
    return vao;
  }

  private buildLookVao(): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new GpuInitError('createVertexArray failed');
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lookGeom);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 4, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeInstances);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 32, 12);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 32, 24);
    gl.vertexAttribDivisor(3, 1);
    gl.bindVertexArray(null);
    return vao;
  }

  private buildLineVao(buf: WebGLBuffer): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new GpuInitError('createVertexArray failed');
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    // pos(3) + rgba(4), stride 28
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
    return vao;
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
    const gl = this.gl;
    for (const j of s.pending) {
      for (const t of j.posTex) gl.deleteTexture(t);
      for (const t of j.timeTex ?? []) gl.deleteTexture(t);
    }
    for (const c of s.landed) {
      for (const t of c.posTex) gl.deleteTexture(t);
      for (const t of c.timeTex ?? []) gl.deleteTexture(t);
      if (c.lineTex) gl.deleteTexture(c.lineTex);
    }
  }

  /** The new dataset's chunks, planned beside the drawn ones; null when both do not fit the budget at once. */
  private planStaged(dataset: Dataset): NonNullable<typeof this.staged> | null {
    const bytesPerRow = 8 + (dataset.time && dataset.lifetime ? 4 : 0);
    const cost = (r: number) => Math.ceil(r / ROW_TEX_WIDTH) * ROW_TEX_WIDTH * bytesPerRow;
    const pending: PendingChunk[] = [];
    let bytes = 0;
    for (let start = 0; start < dataset.count; start += CHUNK_ROWS) {
      const rows = Math.min(CHUNK_ROWS, dataset.count - start);
      pending.push(pendingChunk(start, rows, bytesPerRow > 8));
      bytes += cost(rows);
    }
    if (this.gpuBytesUsed + bytes > this.gpuBudgetBytes) return null;
    return { dataset, pending, landed: [], residentRows: dataset.count, bytes, lines: undefined };
  }

  setDataset(dataset: Dataset | null, opts?: { hold?: boolean }): void {
    this.dropStaged();
    // The same data with more rows while the drawn one is all there: it goes up behind it.
    if (opts?.hold && dataset && dataset.count > 0 && this.dataset && this.chunks.length > 0 && this.pendingChunks.length === 0) {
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

  /** Every texture of the dataset drawn, gone. */
  private teardownData(): void {
    const gl = this.gl;
    for (const c of this.chunks) {
      for (const t of c.posTex) gl.deleteTexture(t);
      for (const t of c.timeTex ?? []) gl.deleteTexture(t);
      if (c.lineTex) gl.deleteTexture(c.lineTex);
      if (c.dirTex) gl.deleteTexture(c.dirTex);
    }
    this.lines = null;
    this.dropDirJobs();
    this.dirAngles = null;
    this.chunks = [];
    for (const j of this.pendingChunks) {
      for (const t of j.posTex) gl.deleteTexture(t);
      for (const t of j.timeTex ?? []) gl.deleteTexture(t);
    }
    this.pendingChunks = [];
    this.dataGeneration++;
    // The frame a dataset arrives on has the rest of its arrival to carry.
    this.uploadIdle = true;
    if (this.teamSignTex) {
      gl.deleteTexture(this.teamSignTex);
      this.teamSignTex = null;
      this.teamSignWidth = 0;
    }
    this.filterStaging.reset(this.filterOps);
    for (const t of this.filterTextures.values()) gl.deleteTexture(t);
    this.filterTextures.clear();
    this.dropPassMasks();
    this.gpuBytesUsed = 0;
    this.residentRows = 0;
    this.droppedRows = 0;
  }

  /** The chunks of a dataset just set, queued for upload, and its sign tables. */
  private planDataset(dataset: Dataset): void {
    // Hard stop on GPU memory. WebGL will happily accept allocations it cannot
    // service and then either fail the context or fall back to system memory at
    // catastrophic cost, so the budget is enforced here rather than discovered.
    const bytesPerRow = 8 + (dataset.time && dataset.lifetime ? 4 : 0);
    const chunkCount = Math.ceil(dataset.count / CHUNK_ROWS);
    for (let ci = 0; ci < chunkCount; ci++) {
      const start = ci * CHUNK_ROWS;
      let rows = Math.min(CHUNK_ROWS, dataset.count - start);
      // Textures are padded to a whole row of the row-store texture.
      const cost = (r: number) => Math.ceil(r / ROW_TEX_WIDTH) * ROW_TEX_WIDTH * bytesPerRow;

      if (this.gpuBytesUsed + cost(rows) > this.gpuBudgetBytes) {
        // Take a partial chunk rather than nothing: a budget that cannot hold a
        // whole chunk should still show as much of the data as it can, and since
        // rows are time-ordered a prefix is a coherent slice rather than noise.
        const affordable = Math.floor(
          (this.gpuBudgetBytes - this.gpuBytesUsed) / (ROW_TEX_WIDTH * bytesPerRow),
        );
        const partial = Math.max(0, affordable) * ROW_TEX_WIDTH;
        if (partial < ROW_TEX_WIDTH) {
          this.droppedRows = dataset.count - start;
          break;
        }
        rows = Math.min(rows, partial);
        this.pendingChunks.push(pendingChunk(start, rows, bytesPerRow > 8));
        this.gpuBytesUsed += cost(rows);
        this.residentRows += rows;
        this.droppedRows = dataset.count - start - rows;
        break;
      }

      // Queued rather than packed here; see `flushDataUpload`.
      this.pendingChunks.push(pendingChunk(start, rows, bytesPerRow > 8));
      this.gpuBytesUsed += cost(rows);
      this.residentRows += rows;
    }

    this.makeSignTable();
  }

  /**
   * The sign tables' texture for `width` entries each: the group table, then the categories of a difference split by
   * column. Both at once, because a split by column still has to leave hidden groups hidden. A third sampler for the
   * split's table is not an option: the heat vertex stage is already at the eight the spec guarantees. In rows of
   * `FILTER_MASK_WIDTH`, as a filter's mask is: a texture cannot be as wide as a column has values.
   */
  private makeSignTable(width = FILTER_MASK_WIDTH): void {
    const gl = this.gl;
    if (this.teamSignTex) gl.deleteTexture(this.teamSignTex);
    this.teamSignTex = createTexture(gl, {
      width: FILTER_MASK_WIDTH,
      height: (width / FILTER_MASK_WIDTH) * 2,
      internalFormat: gl.R32F,
      format: gl.RED,
      type: gl.FLOAT,
      data: packSignTables(null, null, width),
    });
    this.teamSignWidth = width;
    this.signsHeld = [null, null];
  }

  /**
   * Upload background geometry.
   *
   * Kept separate from the dataset because they change independently: swapping
   * datasets should not re-upload the map, and swapping the map should not
   * re-upload hundreds of megabytes of row textures.
   */
  setLevel(level: Level | null): void {
    const gl = this.gl;
    this.dropLevelIndices();
    if (this.mapTex) {
      gl.deleteTexture(this.mapTex);
      this.mapTex = null;
    }
    this.atlasToken++;
    this.dropLevelJobs();
    for (const m of this.levelMeshes) this.freeMesh(m);
    this.levelMeshes = [];
    this.levelSlabs = null;
    this.levelOwnBytes = 0;
    // The plants: their shapes and their trees a slice a frame (`GlPlants.pump`).
    const plants = level?.kind === 'model' ? (level.plants ?? null) : null;
    if (plants || this.plants) (this.plants ??= new GlPlants(this.gl, (rects) => this.makeTileTable(rects))).set(plants);
    if (!level) return;

    if (level.kind === 'image') {
      const tex = gl.createTexture();
      if (!tex) throw new GlError('createTexture failed for map');
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, level.bitmap);
      // Mips matter here: a map viewed from above is minified hard, and without
      // them the ground shimmers badly enough to distract from the heat.
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.sharpen();
      gl.bindTexture(gl.TEXTURE_2D, null);
      this.mapTex = tex;
      // 4 bytes per texel plus a third again for the mip chain.
      this.levelOwnBytes = Math.round(level.width * level.height * 4 * 1.34);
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
    // The level's own UVs or a placed kind's shapes (their images packed into the same atlas: `levelAtlas`).
    const atlas = levelAtlas(level);
    const surface = atlas && level.surface && isRawAtlas(level.surface) ? level.surface : null;
    // A tiled terrain's placed objects: small slabs, each with its box, culled by view and reach (`meshesInView`).
    this.levelCull = !!level.cullStructures;
    const plan = slabPlan(src, this.levelCull ? CULL_SLAB_BYTES : SLAB_BYTES);
    if (!plan) {
      this.putLevel([this.uploadMesh(src, null, false, true)], atlas, surface);
      return;
    }
    const job: LevelJob = { kind: 'build', meshes: [], buffers: [], steps: this.slabLevelSteps(src, plan, atlas, surface, () => job) };
    this.levelJobs.push(job);
    this.stepLevelJobs();
  }

  /**
   * A big level in slabs of at most `SLAB_BYTES` a buffer (levelSlabs.ts; see the WebGPU renderer's): the slabs'
   * vertex buffers first (filling meanwhile), the index sets cut a slice at a time, each slab's mesh, the spill.
   */
  private *slabLevelSteps(src: MeshSource, plan: SlabPlan, atlas: Blob | null, surface: Blob | null, job: () => LevelJob): Generator<void, void, void> {
    const verts: GlVertices[] = [];
    for (let k = 0; k < plan.count; k++) {
      const v = this.uploadVertices(slabVertices(src, plan, k), true);
      job().buffers.push(...[v.vbo, v.colourVbo, v.uvVbo, v.tileVbo].filter((b): b is WebGLBuffer => !!b));
      verts.push(v);
      yield;
    }
    const cut = yield* splitLevel(src, plan, { ground: src.indices, structure: src.structureIndices, edges: EMPTY_INDICES, water: src.waterIndices });
    // The glass at the end of the structures stays at the end of each slab's (`glassCounts`).
    const glass = glassCounts(src.structureIndices, src.structureGlass ?? 0, plan);
    const meshes: GlMesh[] = [];
    for (let k = 0; k < plan.count; k++) {
      const m = this.uploadIndices(verts[k], { ...cut.slabs[k], structureGlass: glass[k] }, this.levelCull ? slabBounds(src.vertices, plan, k) : null, false, true);
      m.slab = k;
      // Not kept: the slab's ground wire is cut from the level's ground in the edge worker when asked for.
      m.groundIndices = EMPTY_INDICES;
      m.groundRange = { global: src.indices, lo: k * plan.slabVerts, hi: Math.min(plan.vertexCount, (k + 1) * plan.slabVerts) };
      job().meshes.push(m);
      meshes.push(m);
      yield;
    }
    if (cut.spill) {
      const spill = this.uploadMesh({ ...cut.spill, structureGlass: glass[plan.count] }, null, false, true);
      spill.slab = -1;
      meshes.push(spill);
    }
    job().meshes.length = 0;
    job().buffers.length = 0;
    this.levelSlabs = { src, plan, water: cut.water, edges: src.structureEdges.length ? src.structureEdges : null };
    this.putLevel(meshes, atlas, surface);
  }

  /** The level's meshes made: drawn once their buffers are up, the atlas and the surface atlas on their way. */
  private putLevel(meshes: GlMesh[], atlas: Blob | null, surface: Blob | null): void {
    this.levelMeshes = meshes;
    this.levelOwnBytes = meshes.reduce((a, m) => a + m.bytes, 0);
    if (atlas) this.loadAtlas(atlas);
    if (surface) this.loadAtlas(surface, true);
  }

  /** The level's structure edges cut into its slabs the first time the wire is shown, and a mesh of those across. */
  private cutLevelEdges(): void {
    const sl = this.levelSlabs;
    if (!sl?.edges || this.levelJobs.some((j) => j.kind === 'edges')) return;
    const job: LevelJob = { kind: 'edges', meshes: [], buffers: [], steps: this.edgeSteps(sl, sl.edges, () => job) };
    this.levelJobs.push(job);
  }

  private *edgeSteps(sl: LevelSlabs, edges: Uint32Array, job: () => LevelJob): Generator<void, void, void> {
    const gl = this.gl;
    const cut = yield* splitEdges(sl.src, sl.plan, edges);
    for (const m of this.levelMeshes) {
      if (m.slab === undefined || m.slab < 0) continue;
      const e = cut.slabs[m.slab];
      if (!e.length) continue;
      gl.bindVertexArray(null);
      const b = mustBuffer(gl);
      this.fillBuffer(gl.ELEMENT_ARRAY_BUFFER, b, e, true);
      job().buffers.push(b);
      m.wireIbo = b;
      m.wireSource = null;
      m.wireCount = e.length;
      m.bytes += e.byteLength;
      this.levelOwnBytes += e.byteLength;
      gl.bindVertexArray(m.wireVao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b);
      gl.bindVertexArray(null);
      yield;
    }
    if (cut.spill) {
      const spill = this.uploadMesh(cut.spill, null, false, true);
      spill.late = true;
      spill.texture = this.levelMeshes[0]?.texture ?? null;
      spill.surface = this.levelMeshes[0]?.surface ?? null;
      this.levelOwnBytes += spill.bytes;
      this.levelMeshes.push(spill);
    }
    job().buffers.length = 0;
    sl.edges = null;
  }

  /** The level's work for this frame, up to `LEVEL_WORK_MS`. */
  private stepLevelJobs(): void {
    const until = performance.now() + LEVEL_WORK_MS;
    while (this.levelJobs.length > 0) {
      if (this.levelJobs[0].steps.next().done) {
        this.levelJobs.shift();
        continue;
      }
      if (performance.now() > until) return;
    }
  }

  /** Level work given up half done (all, or of one kind): what it made let go. */
  private dropLevelJobs(kind?: LevelJob['kind']): void {
    this.levelJobs = this.levelJobs.filter((j) => {
      if (kind && j.kind !== kind) return true;
      for (const m of j.meshes) this.freeMesh(m);
      for (const b of j.buffers) {
        this.geometryPending.delete(b);
        this.gl.deleteBuffer(b);
      }
      return false;
    });
  }

  /**
   * Upload one mesh: the level's, or a world tile's.
   *
   * One vertex buffer, up to four index buffers. Ground and structures share
   * vertices because they came from one mesh and duplicating them would undo the
   * memory the decimation saved; only the index sets differ.
   */
  private uploadMesh(src: MeshSource, bounds: Bounds | null, tile: boolean, spread = false): GlMesh {
    return this.uploadIndices(this.uploadVertices(src, spread), src, bounds, tile, spread);
  }

  /**
   * `data` into `b`: at once, or when `spread` and big, made and filled a slice a frame (`flushGeometry`) - its
   * storage made only when its first slice is written, one big buffer a frame: ANGLE clears each new buffer, and a
   * level's all made at once was a frame of 230-410 ms.
   */
  private fillBuffer(target: number, b: WebGLBuffer, data: ArrayBufferView | SlabRuns, spread: boolean): void {
    const gl = this.gl;
    if (spread && data.byteLength > GEOMETRY_SLICE_BYTES) {
      this.geometry.push({ target, buf: b, data: data instanceof SlabRuns ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength), at: 0, alloc: data.byteLength });
      this.geometryPending.add(b);
      return;
    }
    gl.bindBuffer(target, b);
    gl.bufferData(target, data instanceof SlabRuns ? data.all() : data, gl.STATIC_DRAW);
  }

  /** A mesh's per-vertex buffers (`uploadMesh`; a slabbed level's before its index sets are cut). */
  private uploadVertices(src: MeshVertexSource, spread: boolean): GlVertices {
    const gl = this.gl;
    // No VAO current: an element buffer bound below would become that VAO's.
    gl.bindVertexArray(null);
    const fill = (target: number, b: WebGLBuffer, data: ArrayBufferView) => this.fillBuffer(target, b, data, spread);
    const vbo = mustBuffer(gl);
    fill(gl.ARRAY_BUFFER, vbo, src.vertices);

    // The interleaved buffer is position+normal at 24 bytes; colour rides in
    // its own buffer. A mesh without colour has none: the attribute stays
    // disabled and reads the constant white `bindAtlas` sets wherever the mesh
    // is drawn - set every time, as an attribute left unset reads (0,0,0,1) on
    // some drivers and the last value in the register on others. A white buffer
    // was 12 bytes a vertex, 440 MB on a 37M-vertex theatre.
    const vertexCount = src.vertices.length / 6;
    const hasColours = !!src.colours && src.colours.length >= vertexCount * 3;
    const colourVbo = hasColours ? mustBuffer(gl) : null;
    if (colourVbo) fill(gl.ARRAY_BUFFER, colourVbo, src.colours!);

    // UVs likewise: none on an untextured mesh, the constant -1 read instead,
    // which the shader takes as "no texture here".
    const hasUvs = !!src.uvs && src.uvs.length >= vertexCount * 2;
    const uvVbo = hasUvs ? mustBuffer(gl) : null;
    if (uvVbo) fill(gl.ARRAY_BUFFER, uvVbo, src.uvs!);

    // Per-vertex tile numbers, 4 bytes a vertex, and the tiles' rectangles as an
    // RGBA32F texture the vertex shader reads by number (see TILE_VS). Both null
    // on a mesh with no repeating texture: the attribute then reads its
    // constant 0, and costs nothing.
    let tileVbo: WebGLBuffer | null = null;
    let tileTex: WebGLTexture | null = null;
    if (src.uvTiles && src.uvTiles.length >= vertexCount && src.tileRects) {
      tileVbo = mustBuffer(gl);
      // As floats, exact for every 16-bit tile number. Not the shorts they
      // arrive as: Direct3D has no vertex format that reads an unsigned short
      // as a float, so ANGLE would keep a converted copy of its own anyway.
      // A level's widened a slice at a time as they are written (`flushGeometry`): the whole of a 38M-vertex
      // level's at once was 25 ms of one frame, and 150 MB more.
      if (spread && vertexCount * 4 > GEOMETRY_SLICE_BYTES) {
        this.geometry.push({ target: gl.ARRAY_BUFFER, buf: tileVbo, data: new Uint8Array(0), at: 0, fill: vertexCount * 4, widen: src.uvTiles, alloc: vertexCount * 4 });
        this.geometryPending.add(tileVbo);
      } else {
        // `set` widens natively; `from` called back per element, 200 ms for a 38M-vertex level.
        const tiles = new Float32Array(vertexCount);
        tiles.set(src.uvTiles.subarray(0, vertexCount));
        fill(gl.ARRAY_BUFFER, tileVbo, tiles);
      }
      tileTex = this.makeTileTable(src.tileRects);
    }
    // Painted ground's layer weights, four normalised bytes a vertex, only with the tiles that name its blend sets.
    const blendVbo = tileVbo && src.uvBlend && src.uvBlend.length >= vertexCount ? mustBuffer(gl) : null;
    if (blendVbo) fill(gl.ARRAY_BUFFER, blendVbo, src.uvBlend!.subarray(0, vertexCount));
    const bytes = src.vertices.byteLength + (hasColours ? vertexCount * 12 : 0) + (hasUvs ? vertexCount * 8 : 0) + (tileVbo ? vertexCount * 4 : 0) + (blendVbo ? vertexCount * 4 : 0);
    return { vbo, colourVbo, uvVbo, tileVbo, blendVbo, tileTex, bytes };
  }

  /** A mesh's index buffers and vertex arrays on its vertex buffers (`uploadVertices`), then the mesh. */
  private uploadIndices(v: GlVertices, src: MeshSource<IndexList>, bounds: Bounds | null, tile: boolean, spread: boolean): GlMesh {
    const gl = this.gl;
    gl.bindVertexArray(null);
    const { vbo, colourVbo, uvVbo, tileVbo, blendVbo, tileTex } = v;
    const fill = (target: number, b: WebGLBuffer, data: ArrayBufferView | SlabRuns) => this.fillBuffer(target, b, data, spread);
    const ibo = (data: IndexList): WebGLBuffer | null => {
      if (data.length === 0) return null;
      const b = mustBuffer(gl);
      fill(gl.ELEMENT_ARRAY_BUFFER, b, data);
      return b;
    };
    const groundIbo = ibo(src.indices);
    const structIbo = ibo(src.structureIndices);
    // A big level's structure edges wait until the wire is shown (`ensureStructureWire`): off by default on a
    // dense level, and they were half a gigabyte of a 47M-triangle theatre's uploads.
    const lazyWire = spread && !tile && src.structureEdges.byteLength > GEOMETRY_SLICE_BYTES;
    const wireIbo = lazyWire ? null : ibo(src.structureEdges);
    const waterIbo = ibo(src.waterIndices);

    // Two VAOs: the shaded pass needs normals, the wireframe only positions.
    const makeVao = (indexBuffer: WebGLBuffer | null, withNormals: boolean) => {
      const vao = gl.createVertexArray();
      if (!vao) throw new GlError('createVertexArray failed for mesh');
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
      if (withNormals) {
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
        // Without colours or UVs the attribute stays disabled and reads the
        // constant set in bindAtlas.
        if (colourVbo) {
          gl.bindBuffer(gl.ARRAY_BUFFER, colourVbo);
          gl.enableVertexAttribArray(2);
          gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 12, 0);
        }
        if (uvVbo) {
          gl.bindBuffer(gl.ARRAY_BUFFER, uvVbo);
          gl.enableVertexAttribArray(3);
          gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 8, 0);
        }
        // Without tiles the attribute stays disabled and reads the constant
        // set in bindAtlas.
        if (tileVbo) {
          gl.bindBuffer(gl.ARRAY_BUFFER, tileVbo);
          gl.enableVertexAttribArray(4);
          gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 4, 0);
        }
        if (blendVbo) {
          gl.bindBuffer(gl.ARRAY_BUFFER, blendVbo);
          gl.enableVertexAttribArray(5);
          gl.vertexAttribPointer(5, 4, gl.UNSIGNED_BYTE, true, 4, 0);
        }
      }
      if (indexBuffer) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bindVertexArray(null);
      return vao;
    };

    return {
      vbo,
      colourVbo,
      uvVbo,
      tileVbo,
      blendVbo,
      tileTex,
      texture: null,
      vao: makeVao(groundIbo, true),
      wireVao: makeVao(wireIbo, false),
      groundIbo,
      structIbo,
      wireIbo,
      wireSource: lazyWire ? src.structureEdges : null,
      waterIbo,
      groundCount: src.indices.length,
      // The glass at the structures' end is drawn on its own, see-through (`drawLevelGlass`).
      structCount: solidStructureCount(src.structureIndices.length, src.structureGlass),
      glassCount: src.structureIndices.length - solidStructureCount(src.structureIndices.length, src.structureGlass),
      wireCount: src.structureEdges.length,
      waterCount: src.waterIndices.length,
      groundWireIbo: null,
      groundWireCount: 0,
      // Kept for the lazy ground wireframe; the array is already in memory in
      // the store, so this is a reference, not a copy.
      groundIndices: src.indices instanceof SlabRuns ? EMPTY_INDICES : src.indices,
      bytes:
        v.bytes +
        src.indices.byteLength +
        src.structureIndices.byteLength +
        (lazyWire ? 0 : src.structureEdges.byteLength) +
        src.waterIndices.byteLength,
      bounds,
      tile,
    };
  }

  private freeMesh(mesh: GlMesh): void {
    const gl = this.gl;
    mesh.freed = true;
    gl.deleteVertexArray(mesh.vao);
    gl.deleteVertexArray(mesh.wireVao);
    for (const b of [
      mesh.vbo,
      mesh.colourVbo,
      mesh.uvVbo,
      mesh.tileVbo,
      mesh.blendVbo,
      mesh.groundIbo,
      mesh.structIbo,
      mesh.wireIbo,
      mesh.waterIbo,
      mesh.groundWireIbo,
    ]) {
      if (b) {
        this.geometryPending.delete(b);
        gl.deleteBuffer(b);
      }
    }
    if (mesh.texture) gl.deleteTexture(mesh.texture);
    if (mesh.tileTex) gl.deleteTexture(mesh.tileTex);
    if (mesh.surface) gl.deleteTexture(mesh.surface);
    mesh.surface = null;
    mesh.texture = null;
    mesh.tileTex = null;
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
    // Queued, and made a few at a time between frames; see the WebGPU renderer.
    for (const tile of added) {
      this.tileSources.set(tile.id, tile);
      const back = this.tileSwap.takeBack(tile);
      if (back) this.tileMeshes.set(tile.id, back);
      else this.tileQueue.push(tile);
    }
    this.settleTiles();
    if (this.tileMeshes.size === 0 && this.tileQueue.length === 0) this.tileBytes = 0;
  }

  private freeTile(mesh: GlMesh): void {
    this.tileBytes -= mesh.bytes;
    this.freeMesh(mesh);
  }

  /** The old tiles whose replacements are all uploaded go, and those are drawn from now on. */
  private settleTiles(): void {
    const waiting = this.tileQueue.filter((t) => this.tileSources.get(t.id) === t && !this.tileMeshes.has(t.id));
    const made: Array<[WorldTile, GlMesh]> = [];
    if (this.tileSwap.retired.size) for (const [id, m] of this.tileMeshes) made.push([this.tileSources.get(id)!, m]);
    for (const m of this.tileSwap.settle(waiting, made)) this.freeTile(m);
  }

  /** Tiles set but not yet made; see `flushTiles`. */
  private tileQueue: WorldTile[] = [];

  /** Whether any of the level's or its tiles' geometry is still on its way: figures, atlases and plants do not count (`levelDamage.ts` waits for its tiles only). */
  get geometryUploading(): boolean {
    return this.tileQueue.length > 0 || this.levelIndices !== null || this.levelJobs.length > 0 || this.geometryPending.size > 0;
  }

  /** Whether world tiles, a level's new indices or figure meshes are still on their way; the engine redraws the scene when they land. */
  get uploadsPending(): boolean {
    return this.tileQueue.length > 0 || this.levelIndices !== null || this.levelJobs.length > 0 || this.geometryPending.size > 0 || this.atlasUploads.length > 0 || (this.figures?.uploading ?? false) || (this.plants?.pending ?? false) || this.touchingPlants || (this.plants?.edgesPending ?? false);
  }

  /**
   * A level's new index sets on their way, a slice a frame (src/render/levelIndices.ts): per mesh the buffers and
   * the sets (the edges kept for the wire to send when shown); on a slabbed level also the new spill, and the whole
   * ground and edges the slabs' wires come from.
   */
  private levelIndices: LevelIndexJob | null = null;

  /**
   * A level's geometry on its way, a slice a frame (as the WebGPU renderer's
   * `flushUploads`): one `bufferData` of a big level was a frame of seconds,
   * and the level is drawn once all of it is there (`meshReady`).
   */
  private readonly geometry: { target: number; buf: WebGLBuffer; data: Uint8Array | SlabRuns; at: number; fill?: number; widen?: Uint16Array; alloc?: number }[] = [];
  /** The scratch a `widen` write's slice is widened into. */
  private widenScratch: Float32Array | null = null;
  private runScratch: Uint32Array | null = null;
  private readonly geometryPending = new Set<WebGLBuffer>();
  /** Raw atlases on their way (`loadAtlas`): rows of each level, within the same budget. */
  private readonly atlasUploads: {
    tex: WebGLTexture;
    levels: Uint8Array[];
    width: number;
    height: number;
    level: number;
    row: number;
    token: number;
    /** The surface atlas (`loadAtlas` with `surface`), not the colour one. */
    surface?: boolean;
    /** Where it goes once written, instead of onto the meshes (`setLevelTextures`). */
    made?: (tex: WebGLTexture, bytes: number) => void;
  }[] = [];
  /** The bytes of the level's textures on the card, by texture: let go when they are replaced. */
  private readonly levelTexBytes = new WeakMap<WebGLTexture, number>();

  /** Whether all of a mesh's geometry has arrived. */
  private meshReady(m: GlMesh): boolean {
    if (this.geometryPending.size === 0) return true;
    // Not the structure edges: the wire is drawn once they are all there (`ensureStructureWire`), the rest before.
    for (const b of [m.vbo, m.colourVbo, m.uvVbo, m.tileVbo, m.groundIbo, m.structIbo, m.waterIbo]) {
      if (b && this.geometryPending.has(b)) return false;
    }
    return true;
  }

  /** Whether the mesh's structure edges are on the GPU, sending them when they are still waiting (`wireSource`). */
  private ensureStructureWire(m: GlMesh): boolean {
    if (m.wireSource) {
      const gl = this.gl;
      const edges = m.wireSource;
      m.wireSource = null;
      gl.bindVertexArray(null);
      const b = mustBuffer(gl);
      this.fillBuffer(gl.ELEMENT_ARRAY_BUFFER, b, edges, true);
      m.wireIbo = b;
      m.bytes += edges.byteLength;
      this.levelOwnBytes += edges.byteLength;
      gl.bindVertexArray(m.wireVao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b);
      gl.bindVertexArray(null);
    }
    return !!m.wireIbo && !this.geometryPending.has(m.wireIbo);
  }

  /** This frame's slice of geometry and atlas rows, `GEOMETRY_SLICE_BYTES` at most. */
  private flushGeometry(): void {
    if (this.geometry.length === 0 && this.atlasUploads.length === 0) return;
    const gl = this.gl;
    // Bytes and time both: ANGLE's copies into a big buffer ran at a few hundred MB/s, so 8 MB
    // in one call was a 40 ms frame. Small writes until the time is used, one at least.
    let budget = GEOMETRY_SLICE_BYTES;
    const until = performance.now() + GEOMETRY_SLICE_MS;
    const timeLeft = () => performance.now() < until;
    let made = false;
    gl.bindVertexArray(null);
    while (budget > 0 && this.geometry.length > 0) {
      const u = this.geometry[0];
      if (!this.geometryPending.has(u.buf)) {
        this.geometry.shift();
        continue;
      }
      // A fill writes its one slice over and over: every float in it is the same.
      const end = u.fill ?? u.data.byteLength;
      const n = Math.min(budget, GEOMETRY_WRITE_BYTES, end - u.at, u.fill !== undefined && !u.widen ? u.data.byteLength : Infinity) & ~3;
      gl.bindBuffer(u.target, u.buf);
      if (u.alloc !== undefined) {
        // Its storage made now, at its first slice (`fillBuffer`); a big one ends the frame's writes after it.
        if (made && u.alloc > GEOMETRY_ALLOC_BYTES) break;
        gl.bufferData(u.target, u.alloc, gl.STATIC_DRAW);
        if (u.alloc > GEOMETRY_ALLOC_BYTES) made = true;
        u.alloc = undefined;
      }
      if (u.widen) {
        // Tile numbers as floats, widened a slice at a time (`uploadMesh`).
        if (!this.widenScratch || this.widenScratch.length < n / 4) this.widenScratch = new Float32Array(GEOMETRY_WRITE_BYTES / 4);
        const from = u.at / 4;
        const slice = this.widenScratch.subarray(0, n / 4);
        slice.set(u.widen.subarray(from, from + n / 4));
        if (from + n / 4 > u.widen.length) slice.fill(0, Math.max(0, u.widen.length - from));
        gl.bufferSubData(u.target, u.at, slice);
      } else if (u.data instanceof SlabRuns) {
        // A slab's stretches of the level's indices, numbered for it as they go.
        const slice = (this.runScratch ??= new Uint32Array(GEOMETRY_WRITE_BYTES / 4)).subarray(0, n / 4);
        u.data.write(u.at / 4, slice);
        gl.bufferSubData(u.target, u.at, slice);
      } else gl.bufferSubData(u.target, u.at, u.data, u.fill !== undefined ? 0 : u.at, n);
      u.at += n;
      budget -= n;
      if (u.at >= end) {
        this.geometry.shift();
        this.geometryPending.delete(u.buf);
      }
      if (!timeLeft()) budget = 0;
    }
    while (budget > 0 && this.atlasUploads.length > 0) {
      const t = this.atlasUploads[0];
      if (t.token !== this.atlasToken || this.levelMeshes.length === 0) {
        gl.deleteTexture(t.tex);
        this.atlasUploads.shift();
        continue;
      }
      const w = Math.max(1, t.width >> t.level);
      const h = Math.max(1, t.height >> t.level);
      const rows = Math.min(h - t.row, Math.max(1, Math.floor(Math.min(budget, GEOMETRY_WRITE_BYTES) / (w * 4))));
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
      gl.texSubImage2D(gl.TEXTURE_2D, t.level, 0, t.row, w, rows, gl.RGBA, gl.UNSIGNED_BYTE, t.levels[t.level], t.row * w * 4);
      gl.bindTexture(gl.TEXTURE_2D, null);
      budget = timeLeft() ? budget - rows * w * 4 : 0;
      t.row += rows;
      if (t.row < h) continue;
      t.row = 0;
      t.level++;
      if (t.level < t.levels.length) continue;
      this.atlasUploads.shift();
      const bytes = t.levels.reduce((a, l) => a + l.byteLength, 0);
      if (t.made) t.made(t.tex, bytes);
      else this.putAtlas(t.tex, bytes, t.surface === true);
    }
  }

  /** The level's placed structures with others of them hidden (`plantHides.ts`): written into the buffers held. */
  setLevelPlants(plants: ModelLevel['plants']): void {
    this.plants?.retile(plants);
  }

  /**
   * The loaded level's ground, structure and edge indices replaced; the old ones drawn until the new are all up,
   * written a slice a frame (`flushGeometry`). A slabbed level's cut first (levelSlabs.ts), over frames too.
   */
  setLevelIndices(sets: LevelIndexSets): void {
    this.dropLevelIndices();
    if (this.levelMeshes.length === 0) return;
    const sl = this.levelSlabs;
    if (!sl) {
      this.levelIndices = { parts: [{ mesh: this.levelMeshes[0], buffers: this.indexBuffers([sets.ground, sets.structure]), sets: [sets.ground, sets.structure], edges: sets.edges, glass: sets.glass }] };
      return;
    }
    const job: LevelJob = { kind: 'indices', meshes: [], buffers: [], steps: this.slabIndexSteps(sl, sets, () => job) };
    this.levelJobs.push(job);
  }

  /** Index buffers for `sets`, filled a slice a frame; null for an empty set. */
  private indexBuffers(sets: IndexList[]): (WebGLBuffer | null)[] {
    const gl = this.gl;
    // No VAO current, or the buffer would become that VAO's element buffer.
    gl.bindVertexArray(null);
    return sets.map((d) => {
      if (d.length === 0) return null;
      const b = mustBuffer(gl);
      this.fillBuffer(gl.ELEMENT_ARRAY_BUFFER, b, d, true);
      return b;
    });
  }

  /** A new simplification on a slabbed level: cut, each slab's buffers made, the spill made anew. */
  private *slabIndexSteps(sl: LevelSlabs, sets: LevelIndexSets, job: () => LevelJob): Generator<void, void, void> {
    const cut = yield* splitIndices(sl.src, sl.plan, { ground: sets.ground, structure: sets.structure, edges: EMPTY_INDICES }, sl.water);
    const glass = glassCounts(sets.structure, sets.glass, sl.plan);
    const parts: LevelIndexJob['parts'] = [];
    for (const mesh of this.levelMeshes) {
      if (mesh.slab === undefined || mesh.slab < 0) continue;
      const c = cut.slabs[mesh.slab];
      const buffers = this.indexBuffers([c.indices, c.structureIndices]);
      job().buffers.push(...buffers.filter((b): b is WebGLBuffer => !!b));
      parts.push({ mesh, buffers, sets: [c.indices, c.structureIndices], edges: EMPTY_INDICES, glass: glass[mesh.slab] });
      yield;
    }
    const spill = cut.spill ? this.uploadMesh({ ...cut.spill, structureGlass: glass[sl.plan.count] }, null, false, true) : null;
    job().buffers.length = 0;
    this.levelIndices = { parts, spill, ground: sets.ground, edges: sets.edges };
  }

  private dropLevelIndices(): void {
    this.dropLevelJobs('indices');
    const job = this.levelIndices;
    if (!job) return;
    for (const p of job.parts) {
      for (const b of p.buffers) {
        if (!b) continue;
        this.geometryPending.delete(b);
        this.gl.deleteBuffer(b);
      }
    }
    if (job.spill) this.freeMesh(job.spill);
    this.levelIndices = null;
  }

  /** Once all of the level's new indices are up, they replace the old. */
  private flushLevelIndices(): void {
    const job = this.levelIndices;
    if (!job) return;
    if (this.levelMeshes.length === 0) return this.dropLevelIndices();
    if (job.parts.some((p) => p.buffers.some((b) => b && this.geometryPending.has(b)))) return;
    if (job.spill && !this.meshReady(job.spill)) return;
    const gl = this.gl;
    this.levelIndices = null;
    for (const { mesh: m, buffers, sets, edges, glass } of job.parts) {
      const [ground, struct] = buffers;
      const [g, st] = sets;
      const w = edges;
      for (const b of [m.groundIbo, m.structIbo, m.wireIbo, m.groundWireIbo]) {
        if (!b) continue;
        this.geometryPending.delete(b);
        gl.deleteBuffer(b);
      }
      const was = (m.groundCount + m.structCount + m.glassCount + (m.wireIbo ? m.wireCount : 0) + m.groundWireCount) * 4;
      const now = g.byteLength + st.byteLength;
      m.bytes += now - was;
      this.levelOwnBytes += now - was;
      m.groundIbo = ground;
      m.structIbo = struct;
      // The edges as the level's own: sent when the wire is shown (`ensureStructureWire`).
      m.wireIbo = null;
      m.wireSource = w.length ? w : null;
      m.groundCount = g.length;
      m.structCount = solidStructureCount(st.length, glass);
      m.glassCount = st.length - m.structCount;
      m.wireCount = w.length;
      m.groundIndices = m.groundRange || g instanceof SlabRuns ? EMPTY_INDICES : g;
      if (m.groundRange && job.ground) m.groundRange.global = job.ground;
      m.groundWireIbo = null;
      m.groundWireCount = 0;
      // The VAOs hold their element buffers: the ground's in the shaded one, the edges' in the wire one.
      gl.bindVertexArray(m.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ground);
      gl.bindVertexArray(m.wireVao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
      gl.bindVertexArray(null);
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
      // Shared with the slabs: not the spill's to delete.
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
      const mesh = this.uploadMesh(tile, tile.bounds, true);
      if (tile.image && tile.uvs) {
        mesh.texture = this.uploadTileImage(tile.image);
        if (mesh.texture) mesh.bytes += textureBytes(tile.image.width, tile.image.height, true);
      }
      this.tileMeshes.set(tile.id, mesh);
      this.tileBytes += mesh.bytes;
      made++;
    }
    if (made) this.settleTiles();
  }

  /**
   * A tile's own imagery as a texture: mipmapped and anisotropic like the atlas,
   * because the backdrop is seen at grazing angles far out where an unfiltered
   * picture turns to shimmer. The bitmap belongs to the tile set and is left
   * open - the same tile may be uploaded again by a recreated renderer.
   */
  private uploadTileImage(image: ImageBitmap): WebGLTexture | null {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    } catch {
      // A bitmap closed before it got here throws; the tile is then drawn
      // untextured rather than losing the frame.
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.deleteTexture(tex);
      return null;
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.sharpen();
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  /**
   * The bound texture read with anisotropy. The extension is asked for once, when the renderer is made: the answer comes
   * from the graphics process, which is busy with the geometry when a level's atlas arrives, and the frame waited for it.
   */
  private sharpen(): void {
    if (this.aniso) this.gl.texParameterf(this.gl.TEXTURE_2D, this.aniso.name, this.aniso.value);
  }
  private readonly aniso: { name: number; value: number } | null;

  /**
   * Decode the level's atlas and upload it, when it is ready.
   *
   * Asynchronous because decoding a 4096-pixel JPEG takes a noticeable moment,
   * and the level should appear at once and gain its texture when that is done
   * rather than wait. Mipmapped with anisotropy: ground is seen at grazing
   * angles, and without either it shimmers into noise a few hundred metres out.
   *
   * Uploaded as plain RGBA8 rather than sRGB. The level's other colours are
   * written to the frame as they are, so decoding this one to linear would draw
   * it darker than the file it came from.
   */
  private loadAtlas(atlas: Blob, surface = false, made?: (tex: WebGLTexture, bytes: number) => void): void {
    const token = this.atlasToken;
    if (isRawAtlas(atlas)) {
      // Raw (`RAW_ATLAS_TYPE`): its levels made in the model worker, written a slice a frame (`flushGeometry`).
      const limit = (this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number) || 4096;
      void readRawAtlas(atlas, limit)
        .then((raw) => {
          if (!raw || token !== this.atlasToken || this.levelMeshes.length === 0) return;
          const gl = this.gl;
          const tex = gl.createTexture();
          if (!tex) return;
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texStorage2D(gl.TEXTURE_2D, raw.levels.length, gl.RGBA8, raw.width, raw.height);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, raw.levels.length - 1);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          this.sharpen();
          gl.bindTexture(gl.TEXTURE_2D, null);
          this.atlasUploads.push({ tex, levels: raw.levels, width: raw.width, height: raw.height, level: 0, row: 0, token, ...(surface ? { surface } : {}), ...(made ? { made } : {}) });
        })
        .catch(() => {
          // An atlas that will not read costs the texture, not the level.
        });
      return;
    }
    void createImageBitmap(atlas, { imageOrientation: 'none' }).then(
      (bitmap) => {
        if (token !== this.atlasToken || this.levelMeshes.length === 0) {
          bitmap.close();
          return;
        }
        const gl = this.gl;
        const tex = gl.createTexture();
        if (!tex) return;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
        // Only the levels the cell gutters protect; see ATLAS_MIP_LEVELS.
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, ATLAS_MIP_LEVELS - 1);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        this.sharpen();
        gl.bindTexture(gl.TEXTURE_2D, null);
        const bytes = Math.round(bitmap.width * bitmap.height * 4 * 1.34);
        if (made) made(tex, bytes);
        else this.putAtlas(tex, bytes);
        bitmap.close();
      },
      () => {
        // An atlas that will not decode costs the texture, not the level.
      },
    );
  }

  /**
   * The tiles' rectangles as a texture, one RGBA32F texel each, in rows of
   * TILE_TABLE_WIDTH. Nearest filtering, and not only because it is read with
   * texelFetch: a float texture with linear filtering is incomplete without an
   * extension, and an incomplete texture reads as black.
   */
  private makeTileTable(rects: Float32Array): WebGLTexture | null {
    const gl = this.gl;
    const count = Math.max(1, Math.floor(rects.length / 4));
    const width = Math.min(count, TILE_TABLE_WIDTH);
    const height = Math.ceil(count / TILE_TABLE_WIDTH);
    const data = new Float32Array(width * height * 4);
    data.set(rects.subarray(0, Math.min(rects.length, data.length)));
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  /**
   * The level drawn with other textures (`LevelTextureUploader`): its atlas and surface atlas written beside the
   * ones drawn, a slice a frame, then put on every mesh together with the tiles' new places, the old ones let go.
   */
  setLevelTextures(level: ModelLevel): void {
    const atlas = levelAtlas(level);
    if (!atlas || this.levelMeshes.length === 0) return this.setLevel(level);
    this.atlasToken++;
    const token = this.atlasToken;
    const surface = level.surface ?? null;
    const got: { atlas?: [WebGLTexture, number]; surface?: [WebGLTexture, number] } = {};
    const swap = () => {
      if (token !== this.atlasToken || this.levelMeshes.length === 0 || !got.atlas || (surface && !got.surface)) {
        if (token !== this.atlasToken || this.levelMeshes.length === 0) for (const t of [got.atlas?.[0], got.surface?.[0]]) if (t) this.gl.deleteTexture(t);
        return;
      }
      const gl = this.gl;
      const meshes = this.levelMeshes;
      const old = new Set<WebGLTexture>();
      for (const m of meshes) {
        for (const t of [m.texture, m.surface]) if (t) old.add(t);
        if (m.tileTex && level.tileRects) {
          gl.deleteTexture(m.tileTex);
          m.tileTex = this.makeTileTable(level.tileRects);
        }
        m.texture = got.atlas[0];
        m.surface = got.surface?.[0] ?? null;
      }
      this.plants?.retile(level.plants);
      let gone = 0;
      for (const t of old) {
        gone += this.levelTexBytes.get(t) ?? 0;
        gl.deleteTexture(t);
      }
      for (const g of [got.atlas, got.surface]) if (g) this.levelTexBytes.set(g[0], g[1]);
      const now = got.atlas[1] + (got.surface?.[1] ?? 0);
      meshes[0].bytes += now - Math.min(gone, meshes[0].bytes);
      this.levelOwnBytes += now - Math.min(gone, this.levelOwnBytes);
    };
    this.loadAtlas(atlas, false, (t, b) => {
      got.atlas = [t, b];
      swap();
    });
    if (surface)
      this.loadAtlas(surface, true, (t, b) => {
        got.surface = [t, b];
        swap();
      });
  }

  /** The level's atlas (or its surface atlas) on every one of its meshes (a big level's slabs share it), counted once. */
  private putAtlas(tex: WebGLTexture, bytes: number, surface = false): void {
    this.levelTexBytes.set(tex, bytes);
    for (const m of this.levelMeshes) {
      if (surface) m.surface = tex;
      else m.texture = tex;
    }
    this.levelMeshes[0].bytes += bytes;
    this.levelOwnBytes += bytes;
  }

  /** Bind a mesh's texture (the level's atlas, a tile's image) to unit 0 and say whether to use it. */
  /** `mode` as the shader reads `uTexture`: 1 ground, 2 structures. */
  /** `unit` for a pass whose unit 0 is taken: the peel's previous layer. */
  private bindAtlas(u: UniformCache, mesh: GlMesh, on: boolean, mode: 1 | 2 = 1, unit = 0): void {
    const gl = this.gl;
    const use = on && mesh.texture !== null;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, use ? mesh.texture : this.blankTex());
    u.i1('uAtlas', unit);
    u.f1('uTexture', use ? mode : 0);
    // The surface atlas on a unit of its own; read only with the colour one (`uSurfaceOn`).
    const surf = use && mesh.surface ? mesh.surface : null;
    gl.activeTexture(gl.TEXTURE0 + LEVEL_SURFACE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, surf ?? this.blankTex());
    u.i1('uSurface', LEVEL_SURFACE_UNIT);
    u.f1('uSurfaceOn', surf ? 1 : 0);
    // The tile table on a unit of its own, and the tile attribute's constant
    // for a mesh without one: generic attribute values are context state, not
    // the VAO's, so it is set where every pass that reads it passes through.
    gl.activeTexture(gl.TEXTURE0 + TILE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, mesh.tileTex ?? this.blankTileTex());
    u.i1('uTiles', TILE_UNIT);
    if (!mesh.tileVbo) gl.vertexAttrib1f(4, 0);
    if (!mesh.blendVbo) gl.vertexAttrib4f(5, 0, 0, 0, 0);
    if (!mesh.colourVbo) gl.vertexAttrib3f(2, 1, 1, 1);
    if (!mesh.uvVbo) gl.vertexAttrib2f(3, -1, -1);
    gl.activeTexture(gl.TEXTURE0 + unit);
  }

  private blankTile: WebGLTexture | null = null;

  /** A 1x1 tile table for a level without tiles, so the vertex shader's sampler is never left unbound. */
  private blankTileTex(): WebGLTexture | null {
    if (this.blankTile) return this.blankTile;
    this.blankTile = this.makeTileTable(new Float32Array(4));
    return this.blankTile;
  }

  private blank: WebGLTexture | null = null;

  /**
   * A 1x1 texture for unit 0 when there is no atlas, so the sampler is never
   * left pointing at whatever the last pass bound there - a depth texture, on
   * some frames, which is a feedback loop the driver is entitled to reject.
   */
  private blankTex(): WebGLTexture | null {
    if (this.blank) return this.blank;
    const gl = this.gl;
    this.blank = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.blank);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return this.blank;
  }

  /**
   * Quantise a row range into an RGBA16UI texture: xyz to 16 bits each within
   * the chunk's own AABB, w = teamId.
   *
   * Per-chunk AABBs are what make 16 bits enough — on an 8km map a chunk usually
   * covers a fraction of it, so the quantisation step lands well under a
   * centimetre and is far below any positional noise in real telemetry.
   */
  /** Chunks still on their way to the GPU, in order. */
  private pendingChunks: PendingChunk[] = [];
  /** Bumped when a dataset is set and as each of its chunks lands, so the engine redraws with it. */
  dataGeneration = 0;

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
   * them, then it is packed and written a band of texture rows at a time. It is
   * drawn once all of it is there; the chunks before it draw meanwhile. Done in
   * one call on the frame the dataset arrived, the same work was a stall that
   * grew with the row count.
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
    this.makeSignTable();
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
    const gl = this.gl;
    const { px, py, pz, teamId } = ds;
    const until = performance.now() + DATA_UPLOAD_MS;
    let banded = false;
    while (this.pendingChunks.length > 0 && performance.now() < until) {
      const j = this.pendingChunks[0];
      const end = j.start + j.rows;
      const stop = Math.min(end, j.cursor + DATA_SLICE_ROWS);
      // One band of textures a frame, made and touched ahead of the rows that fill
      // it (see `makeBand`), while the bounds pass keeps the CPU busy and the GPU free.
      if (!banded && j.posTex.length < Math.ceil(j.rows / BAND_ROWS)) {
        this.makeBand(j);
        banded = true;
      }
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
        }
        continue;
      }
      // Whole texture rows a slice, the last one padded; a slice never crosses a band.
      const b = (j.cursor - j.start) >> BAND_SHIFT;
      if (b >= j.posTex.length) break;
      const n = stop - j.cursor;
      const band = Math.ceil(n / ROW_TEX_WIDTH);
      const y0 = (j.cursor - j.start - b * BAND_ROWS) / ROW_TEX_WIDTH;
      if (this.posScratch.length < DATA_SLICE_ROWS * 4) this.posScratch = new Uint16Array(DATA_SLICE_ROWS * 4);
      const data = this.posScratch;
      const sx = 65535 / Math.max(1e-6, j.max[0] - j.min[0]);
      const sy = 65535 / Math.max(1e-6, j.max[1] - j.min[1]);
      const sz = 65535 / Math.max(1e-6, j.max[2] - j.min[2]);
      const [x0, ya, z0] = j.min;
      for (let i = 0; i < n; i++) {
        const r = j.cursor + i;
        const o = i * 4;
        data[o] = (px[r] - x0) * sx;
        data[o + 1] = (py[r] - ya) * sy;
        data[o + 2] = (pz[r] - z0) * sz;
        data[o + 3] = teamId ? teamId[r] : 0;
      }
      data.fill(0, n * 4, band * ROW_TEX_WIDTH * 4);
      gl.bindTexture(gl.TEXTURE_2D, j.posTex[b]);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, ROW_TEX_WIDTH, band, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, data, 0);
      if (j.timeTex && ds.time && ds.lifetime) {
        const q = timeQuantum(ds, j.start, j.rows);
        if (this.timeScratch.length < DATA_SLICE_ROWS * 2) this.timeScratch = new Uint16Array(DATA_SLICE_ROWS * 2);
        const tl = this.timeScratch;
        for (let i = 0; i < n; i++) {
          const r = j.cursor + i;
          const o = i * 2;
          tl[o] = clampU16((ds.time[r] - q.timeMin) * q.invTime);
          const life = ds.lifetime[r];
          tl[o + 1] = life < 0 ? 65535 : Math.min(65534, clampU16(life * q.invLife));
        }
        tl.fill(0, n * 2, band * ROW_TEX_WIDTH * 2);
        gl.bindTexture(gl.TEXTURE_2D, j.timeTex[b]);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, ROW_TEX_WIDTH, band, gl.RG_INTEGER, gl.UNSIGNED_SHORT, tl, 0);
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
      j.cursor = stop;
      if (stop >= end) {
        this.pendingChunks.shift();
        this.chunks.push(this.landChunk(ds, j));
        this.dataGeneration++;
      }
    }
  }

  /**
   * The next band of a chunk's position (and time) textures, touched with one
   * texel row. A texture's first write has the driver zero all of it first, on
   * the GPU: a whole chunk's 67 MB position texture took 22-46 ms of GPU time,
   * a dropped frame. A band is an eighth of that, made a frame apart.
   */
  private makeBand(j: PendingChunk): void {
    const gl = this.gl;
    const b = j.posTex.length;
    const height = Math.ceil(Math.min(BAND_ROWS, j.rows - b * BAND_ROWS) / ROW_TEX_WIDTH);
    if (this.zeroRow.length === 0) this.zeroRow = new Uint16Array(ROW_TEX_WIDTH * 4);
    const pos = createTexture(gl, { width: ROW_TEX_WIDTH, height, internalFormat: gl.RGBA16UI, format: gl.RGBA_INTEGER, type: gl.UNSIGNED_SHORT });
    // `createTexture` leaves none bound: the first write went nowhere, and the zeroing came with the rows after all.
    gl.bindTexture(gl.TEXTURE_2D, pos);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ROW_TEX_WIDTH, 1, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, this.zeroRow, 0);
    j.posTex.push(pos);
    if (j.timeTex) {
      const time = createTexture(gl, { width: ROW_TEX_WIDTH, height, internalFormat: gl.RG16UI, format: gl.RG_INTEGER, type: gl.UNSIGNED_SHORT });
      gl.bindTexture(gl.TEXTURE_2D, time);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ROW_TEX_WIDTH, 1, gl.RG_INTEGER, gl.UNSIGNED_SHORT, this.zeroRow, 0);
      j.timeTex.push(time);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private zeroRow = new Uint16Array(0);
  private posScratch = new Uint16Array(0);
  private timeScratch = new Uint16Array(0);

  /** A chunk whose rows have all arrived, as the passes draw it. */
  private landChunk(ds: Dataset, j: PendingChunk): GpuChunk {
    let timeMin = 0;
    let timeScale = 1;
    let lifeScale = 1;
    if (j.timeTex && ds.time && ds.lifetime) {
      const q = timeQuantum(ds, j.start, j.rows);
      timeMin = q.timeMin;
      timeScale = q.span / 65535;
      lifeScale = q.lifeCap / 65534;
    }
    const chunk: GpuChunk = {
      posTex: j.posTex,
      start: j.start,
      lineTex: null,
      timeTex: j.timeTex,
      dirTex: null,
      rows: j.rows,
      aabbMin: [j.min[0], j.min[1], j.min[2]],
      aabbSize: [
        Math.max(1e-6, j.max[0] - j.min[0]),
        Math.max(1e-6, j.max[1] - j.min[1]),
        Math.max(1e-6, j.max[2] - j.min[2]),
      ],
      timeMin,
      timeScale,
      lifeScale,
    };
    // Routes set while it was on its way get their starts now.
    if (this.lines) {
      const gl = this.gl;
      const texHeight = Math.ceil(chunk.rows / ROW_TEX_WIDTH);
      const data = new Uint32Array(ROW_TEX_WIDTH * texHeight * 4);
      data.set(packLineStarts(ds, this.lines, chunk.start, chunk.rows, 4));
      chunk.lineTex = createTexture(gl, {
        width: ROW_TEX_WIDTH,
        height: texHeight,
        internalFormat: gl.RGBA32UI,
        format: gl.RGBA_INTEGER,
        type: gl.UNSIGNED_INT,
        data,
      });
      this.gpuBytesUsed += ROW_TEX_WIDTH * texHeight * 16;
    }
    return chunk;
  }

  setLines(lines: LineData | null): void {
    // The routes of a dataset still going up behind the drawn one: theirs once it takes over; the drawn routes stay.
    if (this.staged) {
      this.staged.lines = lines;
      return;
    }
    const gl = this.gl;
    for (const c of this.chunks) {
      if (c.lineTex) {
        gl.deleteTexture(c.lineTex);
        this.gpuBytesUsed -= Math.ceil(c.rows / ROW_TEX_WIDTH) * ROW_TEX_WIDTH * 16;
      }
      c.lineTex = null;
    }
    this.lines = lines;
    const dataset = this.dataset;
    if (!lines || !dataset || lines.flags.length !== dataset.count) {
      this.lines = null;
      return;
    }
    for (const c of this.chunks) {
      const texHeight = Math.ceil(c.rows / ROW_TEX_WIDTH);
      // Four u32 per row: x | y<<16, z | flags<<16, the segment's seconds, 0.
      const data = new Uint32Array(ROW_TEX_WIDTH * texHeight * 4);
      data.set(packLineStarts(dataset, lines, c.start, c.rows, 4));
      c.lineTex = createTexture(gl, {
        width: ROW_TEX_WIDTH,
        height: texHeight,
        internalFormat: gl.RGBA32UI,
        format: gl.RGBA_INTEGER,
        type: gl.UNSIGNED_INT,
        data,
      });
      this.gpuBytesUsed += ROW_TEX_WIDTH * texHeight * 16;
    }
  }

  /** Each row's bearing, or null; see `Renderer.setDirections`. */
  setDirections(angles: Uint8Array | null): void {
    const gl = this.gl;
    for (const c of this.chunks) {
      if (c.dirTex) {
        gl.deleteTexture(c.dirTex);
        this.gpuBytesUsed -= Math.ceil(c.rows / ROW_TEX_WIDTH) * ROW_TEX_WIDTH;
      }
      c.dirTex = null;
    }
    this.dropDirJobs();
    this.dirAngles = angles && this.dataset && angles.length === this.dataset.count ? angles : null;
  }

  private dropDirJobs(): void {
    for (const [c, j] of this.dirJobs) {
      this.gl.deleteTexture(j.tex);
      this.gpuBytesUsed -= Math.ceil(c.rows / ROW_TEX_WIDTH) * ROW_TEX_WIDTH;
    }
    this.dirJobs.clear();
  }

  private dirAngles: Uint8Array | null = null;
  private dirUploads = 0;
  private heatTiles: GlHeatTiles | null = null;
  private dirField: GlDirField | null = null;

  /** This chunk's bearing texture, uploaded now if the frame still has room for one. */
  private chunkDirs(chunk: GpuChunk): WebGLTexture | null {
    if (chunk.dirTex || !this.dirAngles) return chunk.dirTex;
    // A slice a frame, so bearings arriving for a large load never cost a frame.
    if (this.dirUploads >= DIR_SLICE_ROWS) return null;
    const gl = this.gl;
    const texHeight = Math.ceil(chunk.rows / ROW_TEX_WIDTH);
    let job = this.dirJobs.get(chunk);
    if (!job) {
      job = {
        tex: createTexture(gl, { width: ROW_TEX_WIDTH, height: texHeight, internalFormat: gl.R8UI, format: gl.RED_INTEGER, type: gl.UNSIGNED_BYTE }),
        done: 0,
      };
      this.dirJobs.set(chunk, job);
      this.gpuBytesUsed += ROW_TEX_WIDTH * texHeight;
    }
    const band = Math.min(DIR_SLICE_ROWS, chunk.rows - job.done);
    const texRows = Math.ceil(band / ROW_TEX_WIDTH);
    if (this.dirScratch.length < texRows * ROW_TEX_WIDTH) this.dirScratch = new Uint8Array(texRows * ROW_TEX_WIDTH);
    const data = this.dirScratch.subarray(0, texRows * ROW_TEX_WIDTH).fill(255);
    data.set(this.dirAngles.subarray(chunk.start + job.done, chunk.start + job.done + band));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindTexture(gl.TEXTURE_2D, job.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, job.done / ROW_TEX_WIDTH, ROW_TEX_WIDTH, texRows, gl.RED_INTEGER, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    job.done += band;
    this.dirUploads += band;
    if (job.done < chunk.rows) return null;
    this.dirJobs.delete(chunk);
    chunk.dirTex = job.tex;
    // The heat drawn meanwhile took this chunk's rows as discs: start it over.
    this.dataGeneration++;
    return chunk.dirTex;
  }

  /** Bearing textures still arriving, and how far. */
  private dirJobs = new Map<GpuChunk, { tex: WebGLTexture; done: number }>();
  private dirScratch = new Uint8Array(0);

  private lineHeatQueued = false;

  /** The pixel buffer `readHeatField` reads into, its size, and whether a read is under way. */
  private fieldPbo: WebGLBuffer | null = null;
  private fieldPboBytes = 0;
  private fieldReading = false;

  /** The line heat program, compiled on first use; null where it would not compile. */
  private lineHeat(): Prog | null {
    if (this.lineHeatProg || this.lineHeatBroken) return this.lineHeatProg;
    try {
      this.lineHeatProg = this.makeProg(LINE_HEAT_VS, LINE_HEAT_FS, 'line heat');
    } catch (e) {
      this.lineHeatBroken = true;
      console.error(e);
    }
    return this.lineHeatProg;
  }

  // ------------------------------------------------------------------ frame

  render(params: FrameParams): FrameResult {
    // Every level program takes the frame's follow cut with the cut (`putCut`).
    setFollowCut(params.followCut);
    const gl = this.gl;
    this.flushTiles();
    this.stepLevelJobs();
    // The plants, a slice a frame while they arrive, drawn or not, after the level's own geometry (`GlPlants.pump`).
    if (this.levelJobs.length === 0 && this.geometryPending.size === 0) this.plants?.pump();
    this.flushGeometry();
    this.flushLevelIndices();
    this.flushDataUpload();
    // Whole-frame GPU time, only while a frame-time check asks for it (frameTimer.ts). After the uploads: their
    // packing is main-thread work, and a timer begun before it would count the GPU waiting for it as GPU time.
    this.frameTimer.begin();
    // The line heat program, compiled off the frame rather than on the first
    // frame of line heat.
    if (!this.lineHeatProg && !this.lineHeatBroken && !this.lineHeatQueued) {
      this.lineHeatQueued = true;
      setTimeout(() => this.lineHeat(), 0);
    }
    this.ensureTargets(
      params.width,
      params.height,
      params.heatScale,
      params.heat.teamColors || params.heat.rate ? 4 : 1,
    );

    if (params.colorLutDirty) {
      gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        LUT_WIDTH,
        LUT_HEIGHT,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        params.colorLut,
      );
    }
    if (params.curveLutDirty && params.curveLut.length === CURVE_LUT_SIZE) {
      gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        CURVE_LUT_SIZE,
        1,
        gl.RED,
        gl.FLOAT,
        params.curveLut,
      );
    }
    // The group table and a category split's table, uploaded together: the
    // shader reads the groups in every split mode.
    if (this.teamSignTex) {
      this.updateTeamSign(params.teamSign, secondTable(params));
    }

    // An idle frame recomposites the buffers it already has. They are our own
    // framebuffers and retain reliably; the canvas does not, so the composite has
    // to run every frame regardless.
    this.dirUploads = 0;
    // A still view draws no scene: figure meshes asked for (`makeResident`) go up all the same, or whatever waits for one never goes on.
    if (params.compositeOnly) this.figures?.pump();
    if (!params.compositeOnly) {
      this.frameTimer.timePass('scene', () => this.drawScene(params));
      const world = params.mode !== 'team' ? (params.worldHeat ?? null) : null;
      if (this.world && world?.kind !== 'volume' && world?.kind !== 'bars') {
        this.world.cloudShown = false;
        this.world.barsShown = false;
      }
      if (world) {
        // The sprites under it until its first field is shown and while that fades in (engine.ts), then the field.
        this.timeHeat(params, () => {
          if (world.sprites) this.drawHeat(params);
          this.drawWorldHeat(params, world);
        });
        if (params.direction && params.direction.field > 0) this.drawHeat(params, true);
      } else if (params.mode !== 'team') {
        this.timeHeat(params);
        if (params.direction && params.direction.field > 0) this.drawHeat(params, true);
      } else this.clearHeat();
    }
    if (params.rest) {
      this.frameTimer.end();
      return { gpuMs: null };
    }
    const post = params.post ?? null;
    const postFbo = post ? (this.post ??= new GlPost(gl)).begin(this.width, this.height, post.quality) : null;
    // Over a paint, a cloud or bars, coloured as their field was folded (`withWorldLook`).
    const shown = this.world?.published && params.worldHeat && params.mode !== 'team' ? withWorldLook(params, this.world.frontLook) : params;
    // Heat weighed by a net value is signed too (render/valueWeight.ts).
    this.frameTimer.timePass('composite', () => this.composite(shown, shown.mode === 'heat-difference' || shown.heat.signed, postFbo));
    if (post && this.post && this.sceneDepth) {
      const sceneDepth = this.sceneDepth;
      this.frameTimer.timePass('post', () => this.post!.run(params, post, sceneDepth, SCENE_CLEAR, this.emptyVao));
      this.readCapture();
    }
    // The units' lines of sight, a few faces a frame, after everything that read them: the next
    // frame's scene reads what is taken now (its views say where from), and the faces are never
    // drawn into while this frame's shells may still be reading them.
    const levelReady = this.levelMeshes.filter((m) => this.meshReady(m));
    if (params.ranges && !params.compositeOnly && params.level?.kind === 'model' && levelReady.length > 0 && levelReady.length >= this.levelMeshes.filter((m) => !m.late).length) {
      const meshes = [...levelReady, ...this.tileSwap.shown(this.tileMeshes.values())];
      (this.ranges ??= new GlRanges(gl, this.clipControl)).takeViews(params.ranges, meshes, this.levelMeshes);
    }
    this.frameTimer.end();

    return { gpuMs: null };
  }

  /** The depth targets' format: a float under reverse-Z (render/depth.ts), 24-bit fixed point otherwise. */
  private depthTexFormat(): { internalFormat: number; format: number; type: number } {
    const gl = this.gl;
    return this.reverseZ
      ? { internalFormat: gl.DEPTH_COMPONENT32F, format: gl.DEPTH_COMPONENT, type: gl.FLOAT }
      : { internalFormat: gl.DEPTH_COMPONENT24, format: gl.DEPTH_COMPONENT, type: gl.UNSIGNED_INT };
  }

  private drawScene(params: FrameParams): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(this.reverseZ ? gl.GEQUAL : gl.LEQUAL);
    gl.clearColor(SCENE_CLEAR[0], SCENE_CLEAR[1], SCENE_CLEAR[2], 1);
    gl.clearDepth(this.reverseZ ? 0 : 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    this.frameMeshes = this.meshesInView(params);
    this.frameTerrain = params.level?.kind === 'model' ? (params.terrain ?? null) : null;
    this.frameBoxes = [];
    if (this.frameTerrain) {
      const st = this.frameTerrain.stream;
      this.terrain ??= new GlTerrain(this.gl);
      this.terrain.prepare(st);
      this.boxes ??= new GlBoxes(this.gl);
      this.boxes.sync(st, st.boxes, st.boxVersion);
      // More cells to write: the next frame is wanted even with the camera still.
      if (this.boxes.pending) st.onChange?.();
      this.frameBoxes = this.boxes.inView(frustumPlanes(params.viewProj, this.boxPlanes));
    } else {
      this.boxes?.clear();
    }
    // The plants' draws, once a frame for every pass: the kinds drawn as plants with the plants switch, those drawn
    // as structures while their faces or their edges are shown (`PlantPlan.split`).
    const model = params.level?.kind === 'model' ? params.level : null;
    const plantWires = !!model?.structure.showWire && !!this.plants?.structures;
    const plantsWanted = { plants: !!model?.plants?.show, structures: (!!model?.structure.showFaces || plantWires) && !!this.plants?.structures };
    if (plantWires) this.plants!.wantEdges();
    this.framePlants = model?.plants && this.plants && (plantsWanted.plants || plantsWanted.structures) ? this.plants.plan(params, model.plants.bias ?? 1, plantsWanted) : null;
    // Level geometry first, with depth writes on, so heat sprites behind a wall
    // are correctly hidden by it. Its see-through shells come after the figures
    // and everything else in the scene (`drawLevel`).
    if (params.level) this.drawLevel(params, params.level, false);

    if (params.showGrid || params.showAxes) {
      this.ensureGrid(params);
      if (this.lineVertCount > 0) {
        const { prog, u } = this.lineProg;
        gl.useProgram(prog);
        u.view(params.viewProjRel, params.origin);
        u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
        u.f1('uFadeStart', params.gridExtent * 0.35);
        u.f1('uFadeEnd', params.gridExtent * 1.15);
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(this.lineVao);
        gl.drawArrays(gl.LINES, 0, this.lineVertCount);
        gl.disable(gl.BLEND);
      }
    }

    // The replay's objectives, before anything stands on them (`FrameParams.objectivesUnder`).
    const under = params.objectivesUnder ?? null;
    if (under) this.drawObjectivesUnder(params, under);
    const fx = params.abilityFx ?? null;
    if (fx) (this.abilityFx ??= new GlAbilityFx(gl)).draw(params, fx, false);

    if (params.cubeCount > 0 && params.cubes) {
      this.uploadCubeInstances(params.cubes, params.cubeCount);
      const { prog, u } = this.cubeProg;
      gl.useProgram(prog);
      u.view(params.viewProjRel, params.origin);
      u.f1('uSize', params.cubeSize);
      gl.bindVertexArray(this.cubeVao);
      gl.drawElementsInstanced(gl.TRIANGLES, 36, gl.UNSIGNED_SHORT, 0, params.cubeCount);

      if (params.showLookDirection) {
        const look = this.lookProg;
        gl.useProgram(look.prog);
        look.u.view(params.viewProjRel, params.origin);
        look.u.f1('uLength', params.lookLength);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(this.lookVao);
        gl.drawArraysInstanced(gl.LINES, 0, 2, params.cubeCount);
        gl.disable(gl.BLEND);
      }
    }
    this.drawSamples(params);

    // Figure meshes on their way to the GPU, a slice a frame (`figures/residency.ts`).
    this.figures?.pump();
    // Figures relative to the camera: see FrameParams.viewProjRel.
    const o = params.origin;
    this.relCamera[0] = params.cameraPos[0] - o[0];
    this.relCamera[1] = params.cameraPos[1] - o[1];
    this.relCamera[2] = params.cameraPos[2] - o[2];
    // The lines (trails, view cones, look lines, hole outlines) before the figures, writing no depth: a figure
    // drawn after stands over every line, so none crosses a person's body or face (`figureLines.test.ts`).
    const kept = params.sceneStatic ? this.keptScene(params.sceneStatic) : null;
    if (kept && params.sceneStatic!.lineCount) this.drawSceneLines(params, kept.lines.vao, params.sceneStatic!.lineCount, true);
    if (params.trailVerts && params.trailVertCount > 0) {
      this.drawDynamicLines(params, params.trailVerts, params.trailVertCount, this.trailVao, this.trailBuf, 'trail');
    }
    if ((params.figureBatches && params.figureBatches.length) || params.gpuTracks) {
      this.figures ??= new GlFigures(this.gl, true);
      // Who stands between the follow camera and the unit followed (`followCut.ts` figureCutFor), relative as they are.
      relativeCut(params.figureCut, o, this.figures.followCut);
    }
    if (params.figureBatches && params.figureBatches.length) {
      this.figures ??= new GlFigures(this.gl, true);
      this.figures.draw(params.figureBatches, params.viewProjRel, this.relCamera, null, 1);
    }
    if (params.gpuTracks) {
      this.figures ??= new GlFigures(this.gl, true);
      this.tracks ??= new GlTracks(this.gl);
      this.tracks.draw(params.gpuTracks, params.viewProj, params.cameraPos, this.figures, { viewProj: params.viewProjRel, camera: this.relCamera, origin: o }, params.gpuTracks.people ? (this.people ??= new GlPeople(this.gl)) : null);
    }
    if (kept && params.sceneStatic!.triCount) this.drawTrisFrom(params, kept.tris.vao, params.sceneStatic!.triCount, 1);
    if (params.sceneTris && params.sceneTriVertCount > 0) this.drawSceneTris(params, params.sceneTris, params.sceneTriVertCount, 1);
    // The see-through structures over all of it: a figure behind one shows
    // through it as the ground behind it does, and one in front hides it.
    if (params.level?.kind === 'model') this.drawLevel(params, params.level, true);
    // Then what is see-through - propeller discs, smoke, fire, blasts, glows - over all of
    // that, depth tested but not writing depth (`SEE_THROUGH_BELOW`): drawn among the solid,
    // each wrote its depth where it was faint and hid whatever came after it behind it.
    if (params.figureBatches && params.figureBatches.length && this.figures) {
      this.figures.draw(params.figureBatches, params.viewProjRel, this.relCamera, null, 2);
    }
    if (params.gpuTracks && this.tracks && this.figures) {
      this.tracks.drawSeeThrough(this.figures);
      this.tracks.drawEvents(params.gpuTracks, params.viewProjRel, params.origin);
    }
    if (kept && params.sceneStatic!.triCount) this.drawTrisFrom(params, kept.tris.vao, params.sceneStatic!.triCount, 2);
    if (params.sceneTris && params.sceneTriVertCount > 0) this.drawSceneTris(params, params.sceneTris, params.sceneTriVertCount, 2);
    if (fx) this.abilityFx!.draw(params, fx, true);
    if (!under) {
      if (params.groundTris && params.groundTriCount) this.drawTopTris(params, params.groundTris, params.groundTriCount, true);
      if (params.objectiveZones?.ground) (this.zones ??= new GlZones(this.gl)).draw(params, params.objectiveZones, true);
    }
    // The engagement ranges: the ground each unit sees within reach, then the shells over everything solid.
    if (params.ranges) {
      const r = (this.ranges ??= new GlRanges(this.gl, this.clipControl));
      r.drawGround(params, params.ranges, this.frameMeshes);
      r.drawShells(params, params.ranges);
    }
    // The far-off glyphs: map symbols, weapons, decoys (`symbols/`), over everything in the scene.
    if (params.symbols) {
      this.symbols ??= new GlSymbols(this.gl);
      if (params.gpuTracks && this.tracks) this.tracks.drawGlyphs(this.symbols, params.symbols, params.viewProjRel, params.origin, this.width, this.height);
      this.symbols.draw(params.symbols, params.viewProjRel, params.origin, this.width, this.height);
    }
    if (params.overlayVerts && params.overlayVertCount > 0) {
      // Overlay last and without depth testing: the ruler has to stay visible
      // over whatever it is measuring across.
      gl.disable(gl.DEPTH_TEST);
      this.drawDynamicLines(
        params,
        params.overlayVerts,
        params.overlayVertCount,
        this.overlayVao,
        this.overlayBuf,
        'overlay',
      );
      gl.enable(gl.DEPTH_TEST);
    }

    // Structures into the depth buffer, colour untouched, after everything else
    // has drawn. See `sealStructureDepth`.
    if (params.level) this.sealStructureDepth(params);
    this.touchSlab(params);
    this.renderStructureDepth(params);
    this.peelDepthLayers(params);

    gl.bindVertexArray(null);
  }

  /**
   * The replay's objectives under the units (`FrameParams.objectivesUnder`): the
   * marks laid on the ground depth tested, then those that show through it
   * without depth, all before the figures, which paint over every one of them.
   * None writes depth. The scene's own depth state is back as it was after.
   */
  private drawObjectivesUnder(params: FrameParams, under: NonNullable<FrameParams['objectivesUnder']>): void {
    const z = params.objectiveZones;
    if (params.groundTris && params.groundTriCount) this.drawTopTris(params, params.groundTris, params.groundTriCount, true);
    if (z?.ground) (this.zones ??= new GlZones(this.gl)).draw(params, z, true);
    if (params.topTris && params.topTriCount) this.drawTopTris(params, params.topTris, params.topTriCount);
    if (params.people?.count) (this.people ??= new GlPeople(this.gl)).draw(params.people.data, params.people.count, params.viewProjRel, params.origin);
    if (z) (this.zones ??= new GlZones(this.gl)).draw(params, z, false);
    if (under.lines && under.lineCount) this.drawTop(params, under.lines, under.lineCount, true);
  }

  /**
   * Peel successive depth layers behind the scene's nearest surface.
   *
   * Each pass draws the structure geometry into its own depth-only target,
   * discarding anything at or in front of the previous layer, so layer *i* holds
   * the (i+2)th surface along each ray. The heat pass then counts how many of
   * them a datapoint is behind, and dims by that count.
   *
   * Why bother: one depth comparison can only answer "is something in front of
   * this point", so a datapoint behind a single wall and one four rooms deep
   * inside a building are dimmed identically. The whole interior comes out as a
   * uniform faint smear, which is precisely the case a movement heatmap exists
   * to show — which corridor, which floor. Counting surfaces restores that.
   *
   * Skipped entirely when occlusion is off, and when there are no structures:
   * the terrain is already in the scene depth and peeling it says nothing.
   */
  private peelDepthLayers(params: FrameParams): void {
    const gl = this.gl;
    // None peeled until they are: the heat pass reads only the layers peeled this frame, never last frame's.
    this.peeledLayers = 0;
    if (params.heat.occlusion <= 0) return;
    if (params.level?.kind !== 'model') return;
    const { meshes, boxes, plants } = this.occluders(params);
    if (meshes.length === 0 && boxes.length === 0 && !plants) return;
    if (this.peelFbo.length === 0) return;
    this.peeledLayers = this.peelFbo.length;

    const { prog, u } = this.peelProg;
    gl.useProgram(prog);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    u.view(params.viewProjRel, params.origin);
    u.f2('uViewport', this.width, this.height);
    u.i1('uPrevDepth', 0);
    putCut(gl, u, solidCut(params.cut?.level));

    let prev = this.sceneDepth;
    for (let i = 0; i < this.peelFbo.length; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.peelFbo[i]);
      gl.viewport(0, 0, this.width, this.height);
      gl.clearDepth(this.reverseZ ? 0 : 1);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      // Every mesh's structures into the one layer: a wall on a tile is as much
      // a surface to count as a wall on the level.
      for (const m of meshes) {
        // The atlas on unit 1, unit 0 being the previous layer: a leaf card's
        // cut-out corners are not a surface to count. See PEEL_FS. Whenever it
        // has decoded, shell look or not - foliage never occludes heat. Bound
        // before the previous layer, which then has unit 0 to itself.
        this.bindAtlas(u, m, true, 2, 1);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, prev);
        this.drawStructures(m);
      }
      if (boxes.length && this.boxes) {
        const pb = this.boxes.peel;
        gl.useProgram(pb.prog);
        pb.u.view(params.viewProjRel, params.origin);
        pb.u.f2('uViewport', this.width, this.height);
        pb.u.i1('uPrevDepth', 0);
        putCut(gl, pb.u, solidCut(params.cut?.level));
        pb.u.f1('uTexture', 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.blankTex());
        pb.u.i1('uAtlas', 1);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, prev);
        this.boxes.draw(boxes);
        gl.useProgram(prog);
      }
      if (plants && this.plants && this.framePlants) {
        const pp = this.plants.peel;
        gl.useProgram(pp.prog);
        pp.u.view(params.viewProjRel, params.origin);
        pp.u.f2('uViewport', this.width, this.height);
        pp.u.i1('uPrevDepth', 0);
        putCut(gl, pp.u, solidCut(params.cut?.level));
        // The atlas on unit 1, unit 0 the previous layer, as the meshes': a leaf card's cut-out is no surface.
        this.bindPlantAtlas(pp.u, this.plants, true, 2, 1);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, prev);
        this.plants.draw(this.framePlants, this.framePlants.split, this.framePlants.draws, 'solid');
        gl.useProgram(prog);
      }
      prev = this.peelDepth[i];
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    gl.viewport(0, 0, this.width, this.height);
  }

  /**
   * The nearest structure surface, in a target of its own.
   *
   * The same draw as `sealStructureDepth` against a different attachment, and the
   * difference between the two is the whole point: the scene's depth is the
   * nearest surface *of any kind*, so a heat pass reading it can tell that
   * something is in front of a datapoint but not whether that something is a
   * wall or a hillside. Those want opposite treatment — you look through walls on
   * purpose and never through terrain — and one texture cannot say which.
   *
   * Only when the ground cutoff is on, so a run with it off pays nothing. When
   * there are no structures the target stays cleared at 1.0, which reads as "no
   * structure in front of anything" and makes every occluder terrain. Which is
   * correct: on a level that is only landscape, it is all landscape.
   */
  private renderStructureDepth(params: FrameParams): void {
    const gl = this.gl;
    if (!params.heat.hideBehindGround) return;
    if (!this.structDepthFbo) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.structDepthFbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearDepth(this.reverseZ ? 0 : 1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    const { meshes, boxes, plants } = this.occluders(params);
    if (meshes.length > 0 || boxes.length > 0 || plants) {
      const { prog, u } = this.meshProg;
      gl.useProgram(prog);
      gl.colorMask(false, false, false, false);
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      u.view(params.viewProjRel, params.origin);
      // The slice applies here for the same reason it applies to the seal: a
      // wall cut open must stop counting as a wall.
      putCut(gl, u, solidCut(params.cut?.level));
    this.setCull(u, params);
      this.setRelief(u, null);
      for (const m of meshes) {
        // And the cut-out, as in the seal: foliage is not a wall either.
        this.bindAtlas(u, m, true, 2);
        this.drawStructures(m);
      }
      this.drawBoxesDepth(params, boxes);
      if (plants) this.drawPlantStructuresDepth(params);
      gl.colorMask(true, true, true, true);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    gl.viewport(0, 0, this.width, this.height);
  }

  /**
   * Write the structures' depth without writing their colour.
   *
   * Structures are drawn translucent, which means `depthMask(false)` — a shell
   * that wrote depth would hide the shells behind it and the ground under it,
   * and being able to see through it is the entire point. But the heat pass
   * decides what is hidden by sampling this framebuffer's depth texture, so for
   * as long as structures stayed out of it, *nothing* was ever occluded by a
   * building. Only the traced ground was in there, so heat behind a cliff mesh
   * or inside a warehouse came through at full strength. The occlusion feature
   * looked like it worked because it was tested against terrain.
   *
   * Depth-only, and last, so no colour draw in this pass is affected by it: the
   * frame looks exactly as it did, and the depth texture now describes the whole
   * scene rather than a third of it.
   */
  /**
   * A big level's slab whose buffers have just come up: drawn once into one pixel, nothing written, before it is drawn
   * for real (`meshesInView`), one slab at a time and `TOUCH_INDICES` a frame. The whole level's first draw at once
   * held the card 100-330 ms on a 1.4 GB theatre.
   */
  private touchSlab(params: FrameParams): void {
    const level = this.levelMeshes;
    this.touchingPlants = false;
    if (params.level?.kind !== 'model') return;
    const m = level.length < 2 ? undefined : level.find((s) => !s.touched && !s.late && this.meshReady(s));
    if (!m) return this.touchPlants(params);
    const gl = this.gl;
    const { prog, u } = this.meshProg;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, 1, 1);
    gl.colorMask(false, false, false, false);
    gl.depthMask(false);
    gl.useProgram(prog);
    u.view(params.viewProjRel, params.origin);
    putCut(gl, u, solidCut(params.cut?.level));
    this.setCull(u, params);
    this.setRelief(u, null);
    this.bindAtlas(u, m, true, 2);
    gl.bindVertexArray(m.vao);
    // `TOUCH_INDICES` a frame at most, a big slab over a few frames: a slab's 30M indices at once held the card
    // 108 ms (WebGL2's timer, a Battlefield map).
    const sets = [
      [m.groundIbo, m.groundCount],
      [m.structIbo, m.structCount],
      [m.waterIbo, m.waterCount],
    ] as const;
    const t = (m.touchAt ??= { set: 0, at: 0 });
    for (const [set, at, k] of touchDraws(sets.map(([b, n]) => (b ? n : 0)), t, TOUCH_INDICES)) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sets[set][0]);
      gl.drawElements(gl.TRIANGLES, k, gl.UNSIGNED_INT, at * 4);
    }
    if (t.set >= sets.length) m.touched = true;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.groundIbo);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.disable(gl.SCISSOR_TEST);
  }

  /** The plants' slabs the same way, one a frame, once all of them are written (`GlPlants.touch`). */
  private touchPlants(params: FrameParams): void {
    const plants = this.plants;
    if (!plants?.untouched) return;
    const gl = this.gl;
    const u = plants.u;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, 1, 1);
    gl.colorMask(false, false, false, false);
    gl.depthMask(false);
    gl.useProgram(plants.prog);
    u.view(params.viewProjRel, params.origin);
    putCut(gl, u, solidCut(params.cut?.level));
    this.setCull(u, params);
    this.setRelief(u, null);
    this.bindPlantAtlas(u, plants, true, 2);
    plants.touch();
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.disable(gl.SCISSOR_TEST);
    this.touchingPlants = plants.untouched;
  }

  /**
   * The structures that stand in front of the heat this frame: those drawn (`structuresOcclude`). The seal, the
   * structure-depth target and the peeled layers all take these and no others.
   */
  private occluders(params: FrameParams): { meshes: GlMesh[]; boxes: GlBoxCell[]; plants: boolean } {
    const level = params.level;
    if (level?.kind !== 'model') return { meshes: [], boxes: [], plants: false };
    const fp = this.framePlants;
    return {
      meshes: this.frameMeshes.filter((m) => m.structIbo && m.structCount > 0 && structuresOcclude(level, !!m.tile)),
      boxes: this.boxes && structuresOcclude(level, true) ? this.frameBoxes : [],
      // The placed kinds drawn as structures: planned only while the structures are shown.
      plants: !!fp && fp.split < fp.draws && structuresOcclude(level, false),
    };
  }

  private sealStructureDepth(params: FrameParams): void {
    if (params.level?.kind !== 'model') return;
    const { meshes, boxes, plants } = this.occluders(params);
    if (meshes.length === 0 && boxes.length === 0 && !plants) return;
    const gl = this.gl;
    const { prog, u } = this.meshProg;
    gl.colorMask(false, false, false, false);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.useProgram(prog);
    u.view(params.viewProjRel, params.origin);
    // The slice has to apply here too, or slicing a wall open would leave its
    // depth behind and the heat inside would stay hidden by a wall you can see
    // through.
    putCut(gl, u, solidCut(params.cut?.level));
    this.setCull(u, params);
    // Nothing else in the shader can affect depth, but the uniforms it reads
    // must still be defined: an unset relief block would discard on a stale
    // slice from the previous frame.
    this.setRelief(u, null);
    // The atlas likewise, set here rather than inherited from whatever drew last:
    // a cut-out texel - a leaf card's empty corner - must not be there in the
    // depth, or the foliage hides the heat behind it. Whenever the atlas has
    // decoded, including in the shell look, whose colour pass draws the whole
    // card: the colour is masked here, so uTexture decides only the cut-out.
    // The colour draws all set their own, so this does not carry over.
    for (const m of meshes) {
      this.bindAtlas(u, m, true, 2);
      this.drawStructures(m);
    }
    this.drawBoxesDepth(params, boxes);
    if (plants) this.drawPlantStructuresDepth(params);
    gl.colorMask(true, true, true, true);
  }

  /**
   * The placed kinds drawn as structures into the depth only (colour masked and depth written by the caller), with
   * the structures' slice and cull, and the atlas's cut-out (`sealStructureDepth`): their solid indices, no glass.
   */
  private drawPlantStructuresDepth(params: FrameParams): void {
    const plan = this.framePlants;
    const plants = this.plants;
    if (!plan || !plants || plan.split >= plan.draws || params.level?.kind !== 'model') return;
    const gl = this.gl;
    const u = plants.u;
    gl.useProgram(plants.prog);
    u.view(params.viewProjRel, params.origin);
    u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
    u.f1('uOpacity', params.level.structure.faceOpacity);
    u.f1('uFresnel', 1);
    putCut(gl, u, solidCut(params.cut?.level));
    this.setCull(u, params);
    this.setRelief(u, null);
    this.bindPlantAtlas(u, plants, true, 2);
    plants.draw(plan, plan.split, plan.draws, 'solid');
    gl.useProgram(this.meshProg.prog);
  }

  /**
   * The placed kinds drawn as structures, `which` of their indices, with the structures' look (`drawLevelMesh`'s
   * faces and glass): blend and depth state set by the caller.
   */
  private drawPlantStructures(params: FrameParams, level: NonNullable<FrameParams['level']>, opacity: number, which: GlPlantIndices): void {
    const plan = this.framePlants;
    const plants = this.plants;
    if (!plan || !plants || plan.split >= plan.draws || level.kind !== 'model' || !level.structure.showFaces) return;
    const s = level.structure;
    const gl = this.gl;
    const u = plants.u;
    gl.useProgram(plants.prog);
    u.view(params.viewProjRel, params.origin);
    u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
    if (s.textured) u.f3('uTint', 1, 1, 1);
    else u.f3('uTint', s.tint[0], s.tint[1], s.tint[2]);
    u.f1('uOpacity', opacity);
    u.f1('uBrightness', level.brightness);
    u.f1('uFresnel', s.textured ? 0 : 1);
    u.f1('uFlatNormals', s.flat && which !== 'glass' ? 1 : 0);
    u.f1('uVertexColour', s.textured ? 1 : 0);
    this.setRelief(u, null);
    putCut(gl, u, params.cut?.level);
    this.setCull(u, params);
    this.bindPlantAtlas(u, plants, s.textured, 2);
    plants.draw(plan, plan.split, plan.draws, which);
  }

  /**
   * The atlas the plants draw from - the level's, their images packed into it - and their own tile table, as
   * `bindAtlas` binds a mesh's. Nothing textured until the atlas is here, or when `on` is false.
   */
  private bindPlantAtlas(u: UniformCache, plants: GlPlants, on: boolean, mode: 1 | 2 = 2, unit = 0): void {
    const gl = this.gl;
    const m = this.levelMeshes[0];
    const tex = on && plants.textured && m?.texture ? m.texture : null;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex ?? this.blankTex());
    u.i1('uAtlas', unit);
    u.f1('uTexture', tex ? mode : 0);
    const surf = tex && m.surface ? m.surface : null;
    gl.activeTexture(gl.TEXTURE0 + LEVEL_SURFACE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, surf ?? this.blankTex());
    u.i1('uSurface', LEVEL_SURFACE_UNIT);
    u.f1('uSurfaceOn', surf ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0 + TILE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, plants.tileTex ?? this.blankTileTex());
    u.i1('uTiles', TILE_UNIT);
    gl.activeTexture(gl.TEXTURE0 + unit);
  }

  /** The tiled terrain's objects into the depth only (colour masked by the caller), with the structures' slice and cull. */
  private drawBoxesDepth(params: FrameParams, boxes: GlBoxCell[]): void {
    if (!this.boxes || !boxes.length) return;
    const gl = this.gl;
    const { prog, u } = this.boxes.mesh;
    gl.useProgram(prog);
    u.view(params.viewProjRel, params.origin);
    u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
    putCut(gl, u, solidCut(params.cut?.level));
    this.setCull(u, params);
    this.setRelief(u, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.blankTex());
    u.i1('uAtlas', 0);
    u.f1('uTexture', 0);
    this.boxes.draw(boxes);
  }

  /**
   * Draw one mesh's structure triangles with whatever program and state are set.
   *
   * Through the shaded VAO with the structure indices swapped in, and the
   * ground's put back after, so the VAO is left as the next frame expects it.
   */
  private drawStructures(m: GlMesh): void {
    const gl = this.gl;
    gl.bindVertexArray(m.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.structIbo);
    gl.drawElements(gl.TRIANGLES, m.structCount, gl.UNSIGNED_INT, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.groundIbo);
  }

  /**
   * The meshes a frame draws: the model level's, then every world tile whose box
   * is in view.
   *
   * Nothing at all without a model level: the tiles are drawn with the level's
   * look, and an image level or none has no look to give them. The level's own
   * mesh is never culled - it is one draw, and its box is not kept.
   */
  private meshesInView(params: FrameParams): GlMesh[] {
    if (params.level?.kind !== 'model') return [];
    const out: GlMesh[] = [];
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

  /**
   * Coloured world-space triangles, depth-tested: pass 1 uploads them and draws
   * the solid ones, writing depth; pass 2 the see-through ones from the same
   * upload, not writing it (`SEE_THROUGH_BELOW`).
   */
  private drawSceneTris(params: FrameParams, data: Float32Array, vertCount: number, pass: 1 | 2): void {
    const gl = this.gl;
    const needed = vertCount * 7;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.triBuf);
    if (pass === 1) {
      if (this.triCapacity < needed) {
        const next = Math.max(needed * 1.5, 8192 * 7) | 0;
        gl.bufferData(gl.ARRAY_BUFFER, next * 4, gl.DYNAMIC_DRAW);
        this.triCapacity = next;
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, needed);
    }
    this.drawTrisFrom(params, this.triVao, vertCount, pass);
  }

  /** The triangles of one buffer as `drawSceneTris` draws them, already uploaded. */
  private drawTrisFrom(params: FrameParams, vao: WebGLVertexArrayObject, vertCount: number, pass: 1 | 2): void {
    const gl = this.gl;
    const { prog, u } = this.lineProg;
    gl.useProgram(prog);
    u.view(params.viewProjRel, params.origin);
    u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
    u.f1('uFadeStart', 1e9);
    u.f1('uFadeEnd', 1e9 + 1);
    u.f1('uAlphaPass', pass);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(pass === 1);
    gl.bindVertexArray(vao);
    // The scene's own shapes - shots, marks, bands - are of the data. The program is shared: off again behind them.
    putCut(gl, u, params.cut?.data);
    gl.drawArrays(gl.TRIANGLES, 0, vertCount);
    putCut(gl, u, null);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    u.f1('uAlphaPass', 0);
  }

  /** Upload and draw a dynamic line list with no distance fade. */
  private drawDynamicLines(
    params: FrameParams,
    data: Float32Array,
    vertCount: number,
    vao: WebGLVertexArrayObject,
    buf: WebGLBuffer,
    which: 'trail' | 'overlay',
  ): void {
    const gl = this.gl;
    const needed = vertCount * 7;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const cap = which === 'trail' ? this.trailCapacity : this.overlayCapacity;
    if (cap < needed) {
      const next = Math.max(needed, 8192 * 7);
      gl.bufferData(gl.ARRAY_BUFFER, next * 4, gl.DYNAMIC_DRAW);
      if (which === 'trail') this.trailCapacity = next;
      else this.overlayCapacity = next;
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, needed);
    this.drawSceneLines(params, vao, vertCount, which === 'trail');
  }

  /** The scene's lines from a buffer already uploaded; `cut`: with the data's cut (the trails). */
  private drawSceneLines(params: FrameParams, vao: WebGLVertexArrayObject, vertCount: number, cut: boolean): void {
    const gl = this.gl;
    const { prog, u } = this.lineProg;
    gl.useProgram(prog);
    u.view(params.viewProjRel, params.origin);
    u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
    // Fade thresholds far beyond any scene, i.e. no fade.
    u.f1('uFadeStart', 1e9);
    u.f1('uFadeEnd', 1e9 + 1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(vao);
    if (cut) putCut(gl, u, params.cut?.data);
    // Lines write no depth: the figures drawn after them stand over them.
    gl.depthMask(false);
    gl.drawArrays(gl.LINES, 0, vertCount);
    gl.depthMask(true);
    if (cut) putCut(gl, u, null);
    gl.disable(gl.BLEND);
  }

  /**
   * The level: with `shells` false what stands solid in it (the ground, the
   * water, structures drawn opaque), drawn first; with `shells` true its
   * see-through structures and their edges, drawn after everything else in
   * the scene. Drawn first as they used to be, they wrote no depth, so a
   * figure drawn after stood over them at full strength wherever it was (and
   * the WebGPU renderer's depth seal, drawn with them, hid it altogether):
   * now one behind a shell is seen through it like the ground behind it, and
   * one in front of it, having written its depth, is not covered.
   */
  private drawLevel(params: FrameParams, level: NonNullable<FrameParams['level']>, shells: boolean): void {
    const gl = this.gl;
    const translucent = level.opacity < 0.999;
    if (translucent) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      // A translucent background must not write depth, or it would occlude the
      // heat it is supposed to sit behind.
      gl.depthMask(false);
    }

    if (level.kind === 'image' && this.mapTex && !shells) {
      const { prog, u } = this.mapProg;
      gl.useProgram(prog);
      u.view(params.viewProjRel, params.origin);
      const l = u.loc('uRect');
      if (l) gl.uniform4f(l, level.rect[0], level.rect[1], level.rect[2], level.rect[3]);
      u.f1('uY', level.y);
      u.i1('uFlipV', level.flipV ? 1 : 0);
      u.f1('uOpacity', level.opacity);
      u.f1('uDesaturate', level.desaturate);
      u.f1('uBrightness', level.brightness);
      u.i1('uMap', 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.mapTex);
      gl.bindVertexArray(this.emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.bindVertexArray(null);
    } else if (level.kind === 'model') {
      this.drawLevelMesh(params, level, shells);
    }

    if (translucent) {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
  }

  /**
   * Ground, then water, then structures, then the structure wireframe - each for
   * the level and every world tile in view before the next begins.
   *
   * Order and depth state matter. The ground is opaque and writes depth so it
   * occludes heat below it. Structures are translucent (drawn last, `shells`) and must not write depth,
   * or their front faces would hide their own back faces and the heat inside
   * them — which is exactly what the transparency exists to reveal. That is also
   * why the passes go set by set rather than mesh by mesh: a tile's ground drawn
   * after the level's shells would paint over the shells standing in front of it.
   *
   * A tile is drawn with the level's look, as if it were more of the level; only
   * what the level resolved from its own contents - captured colour, its atlas,
   * whether it has water or structures at all - is taken from `level.tiles`
   * instead, which carries the user's switches unresolved.
   */
  private drawLevelMesh(params: FrameParams, level: NonNullable<FrameParams['level']>, shells: boolean): void {
    const gl = this.gl;
    const { prog, u } = this.meshProg;
    const s = level.structure;
    const look = level.tiles;
    const meshes = this.frameMeshes;

    const grounds = shells ? [] : meshes.filter((m) => m.vao && m.groundIbo && m.groundCount > 0);
    if (grounds.length > 0) {
      gl.useProgram(prog);
      u.view(params.viewProjRel, params.origin);
      u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
      u.f3('uTint', 1, 1, 1);
      u.f1('uOpacity', level.opacity);
      u.f1('uBrightness', level.brightness);
      u.f1('uFresnel', 0);
      // Terrain stays smooth: it is a sampled height grid, and faceting it would
      // show the sampling grid rather than the hill.
      u.f1('uFlatNormals', 0);
      this.setRelief(u, level);
      putCut(gl, u, params.cut?.level);
      this.setCull(u, params);
      for (const m of grounds) {
        u.f1('uVertexColour', (m.tile ? look.colours : level.vertexColours) ? 1 : 0);
        this.bindAtlas(u, m, m.tile ? look.texture : level.texture);
        gl.bindVertexArray(m.vao);
        gl.drawElements(gl.TRIANGLES, m.groundCount, gl.UNSIGNED_INT, 0);
      }

      // The ground's triangles *over* the shaded ground, not instead of it.
      //
      // This used to be an either/or, and "wireframe" meant "replace the
      // surface with its edges" — which loses the shading, the contours and the
      // occlusion all at once, and leaves you looking through the terrain at
      // whatever is under it. A mesh you can read the shape of and count the
      // triangles of at the same time is the thing that was actually wanted.
      if (level.groundWireOpacity > 0) {
        for (const m of grounds) this.ensureGroundWire(m);
        const wire = this.wireProg;
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.useProgram(wire.prog);
        wire.u.view(params.viewProjRel, params.origin);
        wire.u.f3('uTint', 1, 1, 1);
        wire.u.f1('uOpacity', level.groundWireOpacity);
        wire.u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
        wire.u.f1('uFadeStart', level.groundWireFade[0]);
        wire.u.f1('uFadeEnd', level.groundWireFade[1]);
        putCut(gl, wire.u, params.cut?.level);
        this.setCull(wire.u, params);
        for (const m of grounds) {
          if (!m.groundWireIbo || m.groundWireCount === 0 || this.geometryPending.has(m.groundWireIbo)) continue;
          gl.bindVertexArray(m.vao);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.groundWireIbo);
          gl.drawElements(gl.LINES, m.groundWireCount, gl.UNSIGNED_INT, 0);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.groundIbo);
        }
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.useProgram(prog);
      }
    }

    // A tiled terrain's ground, with the ground's look (src/world/terrainStream.ts).
    const tf = shells ? null : this.frameTerrain;
    if (tf && this.terrain) {
      const tu = this.terrain.u;
      gl.useProgram(this.terrain.prog);
      tu.view(params.viewProjRel, params.origin);
      tu.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
      tu.f3('uTint', 1, 1, 1);
      tu.f1('uOpacity', level.opacity);
      tu.f1('uBrightness', level.brightness);
      tu.f1('uFresnel', 0);
      tu.f1('uFlatNormals', 0);
      tu.f1('uVertexColour', tf.colours ? 1 : 0);
      this.setRelief(tu, level);
      putCut(gl, tu, params.cut?.level);
      this.setCull(tu, params);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.blankTex());
      tu.i1('uAtlas', 0);
      tu.f1('uTexture', 0);
      this.terrain.draw(tf.frame, tf.stream.palette);
    }

    // Water after the ground and before the structures: flat, no relief cues, no
    // Fresnel rim, and its own tint so a lake is distinguishable from the bank it
    // sits in. Depth-writing, because it is a surface — heat under a lake should
    // be hidden by it the same way heat under a hill is.
    const w = level.water;
    const waters = shells ? [] : meshes.filter((m) => m.waterIbo && m.waterCount > 0 && (m.tile ? look.water : w.show));
    if (waters.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(prog);
      u.view(params.viewProjRel, params.origin);
      u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
      u.f3('uTint', w.tint[0], w.tint[1], w.tint[2]);
      u.f1('uOpacity', w.opacity);
      u.f1('uBrightness', level.brightness);
      u.f1('uFresnel', 0);
      u.f1('uFlatNormals', 0);
      // Water and structures keep their own tints, so captured colour is off
      // for them. It has to be set rather than left: the three passes share one
      // program, and a uniform holds whatever the ground pass last wrote.
      u.f1('uVertexColour', 0);
      this.setRelief(u, null);
      putCut(gl, u, params.cut?.level);
      this.setCull(u, params);
      for (const m of waters) {
        this.bindAtlas(u, m, false);
        gl.bindVertexArray(m.vao);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.waterIbo);
        gl.drawElements(gl.TRIANGLES, m.waterCount, gl.UNSIGNED_INT, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.groundIbo);
      }
      gl.disable(gl.BLEND);
    }

    // The plants: solid, depth-writing, lit as the ground is (`../plants.ts`).
    if (!shells && level.plants?.show && this.plants) this.drawPlants(params, level, this.plants);

    // Textured and fully opaque is a surface like the ground: it writes depth,
    // so a guardrail's far side cannot draw over its near side, and is drawn
    // with it. Anything less is a shell, blended and depth-neutral as below,
    // drawn with the shells.
    const solid = s.textured && s.faceOpacity >= 0.999;
    const faces = solid === shells ? [] : meshes.filter((m) => m.structIbo && m.structCount > 0 && (m.tile ? look.faces : s.showFaces));
    // A tiled terrain's objects, with the same look (`boxes.ts`).
    const boxFaces = solid === shells || !look.faces ? [] : this.frameBoxes;
    if (faces.length > 0 || boxFaces.length > 0) {
      if (!solid) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
      }
      gl.useProgram(prog);
      u.view(params.viewProjRel, params.origin);
      u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
      if (s.textured) u.f3('uTint', 1, 1, 1);
      else u.f3('uTint', s.tint[0], s.tint[1], s.tint[2]);
      u.f1('uOpacity', s.faceOpacity);
      u.f1('uBrightness', level.brightness);
      // The rim is what makes a shell read as a shell rather than as fog. A
      // textured structure is not a shell.
      u.f1('uFresnel', s.textured ? 0 : 1);
      u.f1('uFlatNormals', s.flat ? 1 : 0);
      // A structure part with no texture carries its colour per vertex; a level
      // with no colour at all has a white buffer, which changes nothing.
      u.f1('uVertexColour', s.textured ? 1 : 0);
      // Structures are shells, not terrain: no relief cues on them.
      this.setRelief(u, null);
      putCut(gl, u, params.cut?.level);
      this.setCull(u, params);
      for (const m of faces) {
        this.bindAtlas(u, m, s.textured, 2);
        this.drawStructures(m);
      }
      if (boxFaces.length && this.boxes) {
        const b = this.boxes.mesh;
        gl.useProgram(b.prog);
        b.u.view(params.viewProjRel, params.origin);
        b.u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
        if (s.textured) b.u.f3('uTint', 1, 1, 1);
        else b.u.f3('uTint', s.tint[0], s.tint[1], s.tint[2]);
        b.u.f1('uOpacity', s.faceOpacity);
        b.u.f1('uBrightness', level.brightness);
        b.u.f1('uFresnel', s.textured ? 0 : 1);
        b.u.f1('uFlatNormals', s.flat ? 1 : 0);
        b.u.f1('uVertexColour', 0);
        this.setRelief(b.u, null);
        putCut(gl, b.u, params.cut?.level);
        this.setCull(b.u, params);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.blankTex());
        b.u.i1('uAtlas', 0);
        b.u.f1('uTexture', 0);
        this.boxes.draw(boxFaces);
        gl.useProgram(prog);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // The placed kinds drawn as structures, with the structures' look: solid with the solid ones, else see-through
    // with the shells (blended, writing no depth), after the level's own as in WebGPU: a shell drawn later lies over.
    if (solid !== shells && this.framePlants && this.framePlants.split < this.framePlants.draws) {
      if (!solid) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
      }
      this.drawPlantStructures(params, level, s.faceOpacity, 'solid');
      gl.useProgram(prog);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // The glass at the structures' end: after everything else, see-through, writing no depth, so whatever stands
    // behind a window (a figure, the heat) shows through it. Not sorted: every pane is drawn at one opacity, and
    // layers of one colour blend alike in any order.
    const glass = shells ? meshes.filter((m) => m.structIbo && m.glassCount > 0 && (m.tile ? look.faces : s.showFaces)) : [];
    if (glass.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.useProgram(prog);
      u.view(params.viewProjRel, params.origin);
      u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
      // Over solid textured structures in its own texture; over shells, as one of them.
      if (s.textured) u.f3('uTint', 1, 1, 1);
      else u.f3('uTint', s.tint[0], s.tint[1], s.tint[2]);
      u.f1('uOpacity', s.textured ? LEVEL_GLASS_OPACITY * s.faceOpacity : s.faceOpacity);
      u.f1('uBrightness', level.brightness);
      u.f1('uFresnel', s.textured ? 0 : 1);
      u.f1('uFlatNormals', 0);
      u.f1('uVertexColour', s.textured ? 1 : 0);
      this.setRelief(u, null);
      putCut(gl, u, params.cut?.level);
      this.setCull(u, params);
      for (const m of glass) {
        this.bindAtlas(u, m, s.textured, 2);
        gl.bindVertexArray(m.vao);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.structIbo);
        gl.drawElements(gl.TRIANGLES, m.glassCount, gl.UNSIGNED_INT, m.structCount * 4);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.groundIbo);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    // The placed kinds' glass, as the level's.
    if (shells && this.framePlants && this.plants?.anyGlass(this.framePlants)) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      this.drawPlantStructures(params, level, s.textured ? LEVEL_GLASS_OPACITY * s.faceOpacity : s.faceOpacity, 'glass');
      gl.useProgram(prog);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    if (shells && s.showWire) this.cutLevelEdges();
    const wires = shells ? meshes.filter((m) => m.wireCount > 0 && (m.tile ? look.wire : s.showWire) && this.ensureStructureWire(m)) : [];
    const plantWire = shells && s.showWire && this.plants && this.framePlants && this.framePlants.split < this.framePlants.draws ? this.plants : null;
    if (wires.length > 0 || plantWire) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      const use = (wire: Prog) => {
        gl.useProgram(wire.prog);
        wire.u.view(params.viewProjRel, params.origin);
        wire.u.f3('uTint', s.tint[0], s.tint[1], s.tint[2]);
        wire.u.f1('uOpacity', s.wireOpacity);
        wire.u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
        // No fade on structure edges: they outline objects, not a grid.
        wire.u.f1('uFadeStart', 1e9);
        wire.u.f1('uFadeEnd', 1e9 + 1);
        putCut(gl, wire.u, params.cut?.level);
        this.setCull(wire.u, params);
      };
      if (wires.length > 0) use(this.wireProg);
      for (const m of wires) {
        gl.bindVertexArray(m.wireVao);
        gl.drawElements(gl.LINES, m.wireCount, gl.UNSIGNED_INT, 0);
      }
      if (plantWire) {
        use(plantWire.wire);
        plantWire.drawEdges(this.framePlants!);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    gl.bindVertexArray(null);
  }

  /**
   * Build a mesh's ground edge list, once, the first time it is drawn as
   * wireframe.
   *
   * Deferred because it is a million Set operations on a decimated level and the
   * shaded view never needs it.
   */
  private ensureGroundWire(m: GlMesh): void {
    const range = m.groundRange;
    if (m.groundWireIbo) return;
    const indices = range ? range.global : m.groundIndices;
    if (indices.length === 0 || m.groundWireAsked === indices) return;
    // A slab's from the level's whole ground, cut to it in the worker.
    const edges = range ? groundEdgesInRange(indices, range.lo, range.hi) : groundEdges(indices);
    if (edges instanceof Uint32Array) return this.putGroundWire(m, edges);
    // Built in a worker (`groundEdges`): the wire shows once they are here.
    m.groundWireAsked = indices;
    void edges.then(
      (e) => {
        // A level let go, or new indices put in, while they were being built.
        if ((range ? m.groundRange?.global : m.groundIndices) === indices && !m.freed) this.putGroundWire(m, e);
      },
      () => undefined,
    );
  }

  private putGroundWire(m: GlMesh, edges: Uint32Array): void {
    if (m.groundWireIbo || edges.length === 0) return;
    const gl = this.gl;
    // No VAO current, or the upload would replace that VAO's element buffer.
    gl.bindVertexArray(null);
    const buffer = mustBuffer(gl);
    // A slice a frame when big, as the level's own geometry (`flushGeometry`).
    this.fillBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer, edges, true);
    m.groundWireIbo = buffer;
    m.groundWireCount = edges.length;
    m.bytes += edges.byteLength;
    if (m.tile) this.tileBytes += edges.byteLength;
    else this.levelOwnBytes += edges.byteLength;
  }

  /** Relief cues for the ground pass; `null` turns them all off. */
  /** The level's plants in view (`GlPlants`), with the level mesh's look: their own colour or the level's grey. */
  private drawPlants(params: FrameParams, level: NonNullable<FrameParams['level']>, plants: GlPlants): void {
    const plan = this.framePlants;
    if (!plan || plan.split <= 0) return;
    const gl = this.gl;
    const u = plants.u;
    gl.useProgram(plants.prog);
    u.view(params.viewProjRel, params.origin);
    u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
    u.f3('uTint', 1, 1, 1);
    u.f1('uOpacity', 1);
    u.f1('uBrightness', level.brightness);
    u.f1('uFresnel', 0);
    u.f1('uFlatNormals', 0);
    u.f1('uVertexColour', level.plants?.colour ? 1 : 0);
    this.setRelief(u, null);
    putCut(gl, u, params.cut?.level);
    this.setCull(u, params);
    // From their texture, lit whole and from the side seen, as a textured structure (a leaf card is a sheet).
    this.bindPlantAtlas(u, plants, !!level.plants?.texture, 2);
    plants.draw(plan, 0, plan.split);
  }

  private setRelief(u: UniformCache, level: FrameParams['level'] | null): void {
    const r = level && level.kind === 'model' ? level.relief : null;
    u.f1('uSlope', r ? r.slope : 0);
    u.f1('uContourSpacing', r ? r.contourSpacing : 0);
    u.f1('uContourStrength', r ? r.contourStrength : 0);
    u.f1('uContourIndex', r ? r.contourIndexEvery : 0);
    u.f1('uElevRange', r ? r.elevationRange : 0);
    u.f2('uElevBand', r ? r.lowY : 0, r ? r.highY : 1);
  }

  /** The volumes filter (volumes/gpu.ts), for the heat passes. */
  private setVolumes(u: UniformCache, vol: VolumeDraw | null | undefined): void {
    const gl = this.gl;
    const cfg = u.loc('uVolCfg');
    if (!cfg) return;
    if (!vol) {
      gl.uniform4f(cfg, 0, 0, 0, 0);
      return;
    }
    const b = vol.block;
    gl.uniform4fv(cfg, b.subarray(VOL_CFG, VOL_CFG + 4));
    const m = u.loc('uVolM[0]') ?? u.loc('uVolM');
    if (m) gl.uniform4fv(m, b.subarray(VOL_M, vol.layout.info));
    const info = u.loc('uVolInfo[0]') ?? u.loc('uVolInfo');
    if (info) gl.uniform4fv(info, b.subarray(vol.layout.info, vol.layout.poly));
    const poly = u.loc('uVolPoly[0]') ?? u.loc('uVolPoly');
    if (poly) gl.uniform4fv(poly, b.subarray(vol.layout.poly, vol.layout.floats));
  }

  /**
   * The distance cull, for a pass that draws level geometry.
   *
   * Called wherever `putCut` is, and for the same reason: both cut the world
   * and both have to cut it identically for every part of it. A far plane that
   * removed the heat and left the building in front of it hides the thing it was
   * moved there to reveal.
   *
   * `cullGeometry` is what gates it, so the plane can still be used on the heat
   * alone — reading density through a level you can see is a legitimate thing to
   * want, and it was the only behaviour until now.
   */
  private setCull(u: UniformCache, params: FrameParams): void {
    const on = params.heat.cullGeometry;
    u.f3('uCamPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
    u.f3(
      'uCamFwd',
      params.cameraForward[0],
      params.cameraForward[1],
      params.cameraForward[2],
    );
    u.f2(
      'uGeomCull',
      on ? Math.max(0, params.heat.cullNear) : 0,
      on ? Math.max(0, params.heat.cullFar) : 0,
    );
    u.i1('uCullPlanar', params.heat.cullPlanar ? 1 : 0);
  }

  private clearHeat(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.heatFbo);
    gl.viewport(0, 0, this.heatWidth, this.heatHeight);
    gl.disable(gl.BLEND);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /**
   * The heat pass, timed on the GPU where the context has timer queries.
   *
   * The engine sizes the heat by its own GPU time, since the display's refresh
   * hides any headroom from the frame time. One query in flight at a time,
   * read when it is ready and never waited on; a disjoint reading is dropped.
   */
  private timeHeat(params: FrameParams, draw = () => this.drawHeat(params)): void {
    const gl = this.gl;
    // While whole frames are timed, the heat is one of their segments (the extension times one query at a time).
    if (this.frameTimer.enabled && this.frameTimer.available) {
      this.frameTimer.timeHeat(draw);
      return;
    }
    if (this.timer === undefined) this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
    const t = this.timer;
    if (t && this.heatQuery && gl.getQueryParameter(this.heatQuery, gl.QUERY_RESULT_AVAILABLE)) {
      const ns = gl.getQueryParameter(this.heatQuery, gl.QUERY_RESULT) as number;
      if (!gl.getParameter(t.GPU_DISJOINT_EXT)) {
        const ms = ns / 1e6;
        const prev = this.passMs.heat;
        if (ms >= 0 && ms < 1000) {
          this.passMs.heat = prev === undefined ? ms : prev * 0.9 + ms * 0.1;
          this.passMs.heatLast = ms;
        }
      }
      gl.deleteQuery(this.heatQuery);
      this.heatQuery = null;
    }
    const q = t && !this.heatQuery ? gl.createQuery() : null;
    if (q) gl.beginQuery(t!.TIME_ELAPSED_EXT, q);
    draw();
    if (q) {
      gl.endQuery(t!.TIME_ELAPSED_EXT);
      this.heatQuery = q;
    }
  }

  private timer: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null | undefined;
  private heatQuery: WebGLQuery | null = null;
  private readonly passMs: Record<string, number> = {};

  /** Milliseconds of GPU time a pass, averaged; empty where the context cannot time them. */
  get gpuPassMs(): Record<string, number> {
    return this.passMs;
  }

  private ft: GlFrameTimer | undefined;
  /** Whole frames' GPU time, while `frameTimer.enabled` (the frame-time check turns it on). */
  get frameTimer(): GlFrameTimer {
    return (this.ft ??= this.makeFrameTimer());
  }

  private makeFrameTimer(): GlFrameTimer {
    const ft = new GlFrameTimer(this.gl);
    // The heat's own time as the heat query would have given it, so the heat budget works the same meanwhile.
    ft.onHeat = (ms) => {
      const prev = this.passMs.heat;
      this.passMs.heat = prev === undefined ? ms : prev * 0.9 + ms * 0.1;
      this.passMs.heatLast = ms;
    };
    return ft;
  }

  /** Whole frames' GPU time read so far, milliseconds; null where the context cannot time frames. */
  get gpuFrames(): FrameRing | null {
    return this.frameTimer.available ? this.frameTimer.frames : null;
  }

  /**
   * The heat pass, or with `dirPass` the same sprites into the direction field
   * (see webgl2/dirField.ts): its own small target, accumulated the same way.
   * With `world`, the world grid's rows (`params.plan` is theirs) stamped into its sums (webgl2/worldHeat.ts):
   * the same uniforms and chunk loop, its own program, target and vertices a row.
   */
  private drawHeat(params: FrameParams, dirPass = false, world: { d: WorldHeatDraw; heat: GlWorldHeat; lines: boolean } | null = null): void {
    const gl = this.gl;
    const alpha = Math.min(1, Math.max(0, params.blendAlpha));
    const extend = params.accumMode === 'extend' || world !== null;
    // Alpha of zero means "hold what is there", so there is nothing to do.
    if (params.accumMode !== 'reset' && !extend && alpha <= 0) return;
    const field = dirPass ? (this.dirField ??= new GlDirField(gl)) : null;
    if (field) field.ensure(params, this.heatWidth, this.heatHeight, this.height);
    const worldProg = world ? world.heat.splatProg(world.lines) : null;
    if (world && !worldProg) return;
    let passW = field ? field.width : this.heatWidth;
    let passH = field ? field.height : this.heatHeight;

    // A full-weight frame goes straight into the accumulator; a partial one is
    // rendered into the scratch target first and blended in afterwards. Splatting
    // a fractional frame directly would add each sprite's contribution to a total
    // 1/alpha times larger than it, which a half-float target rounds away — worse
    // the denser the pixel, which is what makes it look like the hot areas cooling.
    // A field target just made holds nothing to merge into: written straight.
    const fresh = field ? field.fresh : false;
    const direct = extend || params.accumMode === 'reset' || alpha >= 1 || fresh;
    if (field) field.fresh = false;
    let target = field ? (direct ? field.fbo : field.scratchFbo) : direct ? this.heatFbo : this.heatScratchFbo;
    // Before the target is bound: folding the filters draws into targets of its own.
    this.ensurePassMasks(params);
    let worldVerts = 0;
    if (world && worldProg) {
      gl.useProgram(worldProg.prog);
      const t = world.heat.splatTarget(worldProg.u, world.d, world.lines, params.heat.radius);
      target = t.fbo;
      passW = t.w;
      passH = t.h;
      worldVerts = t.verts;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, passW, passH);
    gl.disable(gl.BLEND);
    gl.colorMask(true, true, true, true);
    // Extending adds to what is already there, so it is the one mode that must
    // not clear first — that is the whole point of it.
    if (!extend || fresh) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    // Heat from tiles (Stage 6) under the rows: only where the target was just cleared.
    // The rate map's target only with tiles that carry its sums (a pyramid split by group, `HeatTileDraw.rate`).
    if (!field && !world && params.heatTiles && (!extend || fresh) && (!params.heat.rate || params.heatTiles.rate)) {
      (this.heatTiles ??= new GlHeatTiles(gl)).draw(params.heatTiles, params.viewProjRel, params.origin, this.heatChannels === 4, params.cut?.data ?? null);
    }

    const weight = world ? world.d.weight : params.sampleWeight * params.heatGain;
    const merge = () => (field ? this.mergeHeat(alpha, field.fbo, field.scratch, passW, passH) : this.mergeHeat(alpha));
    if (params.plan.length === 0) {
      if (world) return;
      if (!field) this.splitSkippedChunks = 0;
      // Nothing to splat. A partial frame still has to fold its (empty) estimate
      // in, or the history would not decay and a stale field would persist.
      if (!direct) merge();
      return;
    }

    // Additive so overlapping sprites sum, exactly as overlapping translucent
    // sprites would — but in a float buffer, so it never clips at 1.0 and can go
    // negative for the difference mode.
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    // No depth test: the heat target has no depth buffer, and occlusion is the
    // splat shader's own soft comparison against the scene depth texture.
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);

    // Line heat where it has routes to draw and its program compiled; points
    // otherwise, rather than nothing.
    const lineProg = world ? (world.lines ? worldProg : null) : params.lineHeat && this.lines && !field ? this.lineHeat() : null;
    const { prog, u } = worldProg ?? lineProg ?? this.heatProg;
    gl.useProgram(prog);
    if (lineProg && this.lines) {
      u.i1('uLineStartTex', LINE_UNIT);
      u.f3('uLineMin', this.lines.min[0], this.lines.min[1], this.lines.min[2]);
      u.f3('uLineSize', this.lines.size[0], this.lines.size[1], this.lines.size[2]);
    }
    const vertsPerRow = world ? worldVerts : lineProg ? 18 : 3;
    u.view(params.viewProjRel, params.origin);
    u.f2('uViewport', passW, passH);
    u.f1('uProj11', params.proj[5]);
    u.i1('uPerspective', params.perspective ? 1 : 0);
    u.f1('uRadius', params.heat.radius);
    // Screen pixels, in texels of the heat buffer; see the WebGPU renderer.
    const texelsPerPixel = passH / Math.max(1, this.height);
    u.f2(
      'uPixelClamp',
      // A field cell is many pixels: a sprite smaller than most of one is held
      // at three quarters of a cell, so it lands on a cell centre and keeps its
      // heat by area (zoom invariance) rather than falling between them.
      field ? 0.75 : Math.max(Math.min(1, params.heat.minPixelRadius), params.heat.minPixelRadius * texelsPerPixel),
      Math.max(1, params.heat.maxPixelRadius * texelsPerPixel),
    );
    // Directional heat. The field pass draws discs: it wants each row's
    // direction where the row is, not the wedge's shape.
    const dir = params.direction ?? null;
    u.i1('uDirTex', DIR_UNIT);
    u.i1('uDirOut', field ? 1 : 0);
    u.f2('uWedge', dir && !field ? dir.half : Math.PI, dir && !field ? dir.soft : 0);
    u.f1('uWedgeNorm', dir && !field ? dir.norm : 1);
    u.f1('uWedgeShift', dir && !field ? dir.centroid : 0);
    // The world grid reads the bearings only for the wedges it stamps.
    const wantDirs = field !== null || (dir !== null && dir.half < Math.PI && (!world || world.d.stamp));
    u.i1('uConserve', params.heat.zoomInvariant ? 1 : 0);
    u.i1('uTexMask', ROW_TEX_WIDTH - 1);
    u.i1('uTexShift', ROW_TEX_SHIFT);
    u.i1('uBlockShift', BLOCK_SHIFT);
    u.i1('uGroundProjected', params.heat.groundProjected ? 1 : 0);
    u.f1('uGroundY', params.heat.groundY);
    u.i1('uSigned', params.useTeamSign ? 1 : 0);
    u.i1('uTeamColors', params.heat.teamColors ? 1 : 0);
    u.i1('uRate', params.heat.rate ? 1 : 0);
    u.f1('uTeamCount', Math.max(1, params.heat.teamCount));
    u.f1('uTeamNeutral', params.heat.teamNeutral);
    u.f1('uTeamSlices', Math.max(1, params.heat.teamSlices));
    u.f1('uTeamPalette', params.heat.teamPalette ?? teamPaletteIndex());
    u.f1('uCenter', params.heat.centerIntensity);
    u.f1('uEdge', params.heat.edgeIntensity);
    u.f1('uFalloff', Math.max(0.01, params.heat.falloff));
    u.i1('uSmooth', params.heat.smoothRamp ? 1 : 0);
    u.i1('uUseCurve', params.heat.useCurve ? 1 : 0);
    u.f1('uWeight', weight);
    u.f3('uCamPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
    u.f3(
      'uCamFwd',
      params.cameraForward[0],
      params.cameraForward[1],
      params.cameraForward[2],
    );
    // Not into the world grid: the cull moves with the camera, the grid does not.
    u.f2('uDistCull', world ? 0 : params.heat.cullNear, world ? 0 : params.heat.cullFar);
    u.i1('uCullPlanar', params.heat.cullPlanar ? 1 : 0);
    u.i1('uPosTex', 0);
    u.i1('uBlockTex', 1);
    u.i1('uTeamSignTex', 2);
    u.i1('uTimeTex', 3);
    u.f1('uNow', params.lifetime?.now ?? 0);
    u.f1('uDefaultLifetime', params.lifetime?.defaultLifetime ?? 0);
    u.f1('uFadeIn', params.lifetime?.fadeOut ?? 0);

    const filters = params.filters;
    u.i1('uPassTex', PASS_UNIT);
    // Bound unconditionally: an unbound sampler is undefined behaviour on some
    // drivers even when the branch that reads it is never taken.
    u.i1('uCurveTex', 5 + FILTER_UNITS);
    gl.activeTexture(gl.TEXTURE0 + 5 + FILTER_UNITS);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    u.i1('uSplitTex', 6 + FILTER_UNITS);
    u.i1('uSignWidth', this.teamSignWidth);
    u.f2('uSplitPos', params.splitPositive[0], params.splitPositive[1]);
    u.f2('uSplitNeg', params.splitNegative[0], params.splitNegative[1]);
    u.f2('uSideScale', params.splitScale[0], params.splitScale[1]);
    u.i1('uWeightTex', WEIGHT_UNIT);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.blockTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.teamSignTex);

    // Occlusion and slicing, both resolved per point in the vertex shader.
    const occlusion = params.level ? Math.max(0, Math.min(1, params.heat.occlusion)) : 0;
    const dbg = new URLSearchParams(location.search).get('occdebug');
    u.f1('uOcclusion', dbg && occlusion > 0 ? Number(dbg) : occlusion);
    u.f1('uOcclusionFloor', params.heat.occlusionFloor);
    u.f1('uOccludedExtra', params.heat.occludedExtra);
    u.f2('uNearFar', params.near, params.far);
    const depthUnit = 7 + FILTER_UNITS;
    u.i1('uSceneDepth', depthUnit);
    gl.activeTexture(gl.TEXTURE0 + depthUnit);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneDepth);
    // The peeled layers, so the shader can count walls rather than detect one.
    // Only bound when occlusion is on: the peel passes are skipped otherwise, so
    // the textures would hold the previous frame's geometry.
    const layers = occlusion > 0 ? this.peeledLayers : 0;
    u.i1('uLayerCount', layers);
    for (let i = 0; i < this.peelDepth.length; i++) {
      const unit = depthUnit + 1 + i;
      u.i1(`uDepthLayers[${i}]`, unit);
      gl.activeTexture(gl.TEXTURE0 + unit);
      // Bound even when unused: an unbound sampler is undefined behaviour on
      // some drivers even where the shader never reads it.
      gl.bindTexture(gl.TEXTURE_2D, i < layers ? this.peelDepth[i] : this.sceneDepth);
    }
    // The nearest structure surface, for telling a wall from a hillside.
    const groundCull = params.heat.hideBehindGround && this.structDepth !== null;
    u.i1('uGroundCull', groundCull ? 1 : 0);
    const structUnit = depthUnit + 1 + this.peelDepth.length;
    u.i1('uStructDepth', structUnit);
    gl.activeTexture(gl.TEXTURE0 + structUnit);
    gl.bindTexture(gl.TEXTURE_2D, groundCull ? this.structDepth : this.sceneDepth);
    putCut(gl, u, params.cut?.data);
    this.setVolumes(u, params.volumes);

    gl.bindVertexArray(this.emptyVao);

    // Drained only when checking is on: `getError` is a pipeline sync point, so
    // calling it per frame — let alone per draw — costs real throughput.
    if (GL_CHECK) {
      while (gl.getError() !== gl.NO_ERROR) {
        /* discard */
      }
    }
    let drawn = 0;
    let sprites = 0;
    let splitSkipped = 0;
    for (const plan of params.plan) {
      const chunk = this.chunks[plan.chunk];
      if (!chunk || plan.blockCount === 0) continue;
      const blocks = Math.min(plan.blockCount, MAX_BLOCKS);

      // The split column rides the same per-chunk, per-column value textures the
      // filters use, so a column split costs one lazily uploaded 4-bytes-per-row
      // texture and nothing else. Without it - the column could not be put on
      // the GPU for this chunk, or the split has no column it can draw - the
      // chunk is left out and counted, not drawn with the group split: that
      // silently showed a team split under a column someone had just chosen.
      const splitTex =
        params.splitMode !== 0 && params.splitColumn
          ? this.filterTexture(plan.chunk, params.splitColumn, filters)
          : null;
      if (params.splitMode !== 0 && !splitTex) {
        splitSkipped++;
        continue;
      }

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.blockTex);
      // Uint32 row indices reinterpreted as Int32; values stay well under 2^31.
      // Padded to whole rows of the block texture so this is one upload rather
      // than one per row.
      const rows = Math.ceil(blocks / BLOCK_TEX_WIDTH);
      const staging = this.blockStaging(rows * BLOCK_TEX_WIDTH);
      for (let i = 0; i < blocks; i++) staging[i] = plan.blockStarts[i];
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        BLOCK_TEX_WIDTH,
        rows,
        gl.RED_INTEGER,
        gl.INT,
        staging,
      );

      if (lineProg) {
        gl.activeTexture(gl.TEXTURE0 + LINE_UNIT);
        gl.bindTexture(gl.TEXTURE_2D, chunk.lineTex ?? this.ensureDummyUint());
      }

      // Fall back to the window-only path if this chunk has no lifetime data,
      // rather than sampling an unbound texture unit.
      const useLifetime = params.lifetime !== null && chunk.timeTex !== null;
      u.i1('uUseLifetime', useLifetime ? 1 : 0);
      // Line heat played back reads the row times too, to place the playhead on
      // a segment.
      const trail = lineProg && params.lineTrail && chunk.timeTex ? params.lineTrail : null;
      if (lineProg) {
        u.f1('uTrail', trail ? trail.tail : 0);
        u.f1('uTrailNow', trail ? trail.now : 0);
      }
      // Bound either way. WebGL validates every active sampler at draw time, not
      // only the ones actually read, so leaving this unit holding whatever the
      // previous pass left — the composite's depth texture, say — rejects the
      // entire draw with no error visible anywhere except a missing heatmap.
      const timeBands = useLifetime || trail ? chunk.timeTex : null;
      if (!timeBands) {
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, this.ensureDummyUint());
      }
      if (useLifetime || trail) {
        u.f1('uChunkTimeMin', chunk.timeMin);
        u.f1('uTimeScale', chunk.timeScale);
        u.f1('uLifeScale', chunk.lifeScale);
      }

      // The chunk's pass byte, built at the top of the pass for the filters of
      // this frame (`ensurePassMasks`); without filters, or where it could not
      // be made, every row passes.
      const passMask = filters.length > 0 ? this.passMasks.get(plan.chunk) : undefined;
      gl.activeTexture(gl.TEXTURE0 + PASS_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, passMask?.tex ?? this.ensureDummy());
      u.i1('uPassOn', passMask ? 1 : 0);

      gl.activeTexture(gl.TEXTURE0 + 6 + FILTER_UNITS);
      gl.bindTexture(gl.TEXTURE_2D, splitTex ?? this.ensureDummy());
      u.i1('uSplitMode', params.splitMode);
      // The weight rides the filters' per-chunk column textures too. Bound either
      // way (see the lifetime texture); off where it could not be put on the GPU.
      const weightTex = params.weightColumn ? this.filterTexture(plan.chunk, params.weightColumn, filters, params.splitColumn) : null;
      gl.activeTexture(gl.TEXTURE0 + WEIGHT_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, weightTex ?? this.ensureDummy());
      u.f2('uWeightCfg', weightTex ? 1 : 0, params.weightScale);

      // Bearings, bound either way (see the lifetime texture above).
      const dirTex = wantDirs ? this.chunkDirs(chunk) : null;
      u.i1('uHasDirs', dirTex ? 1 : 0);
      gl.activeTexture(gl.TEXTURE0 + DIR_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, dirTex ?? this.ensureDummyUint());

      u.f3('uAabbMin', chunk.aabbMin[0], chunk.aabbMin[1], chunk.aabbMin[2]);
      u.f3('uAabbSize', chunk.aabbSize[0], chunk.aabbSize[1], chunk.aabbSize[2]);
      // One draw a band of positions (BAND_ROWS): the blocks are in row order, so
      // a band's are a run of them; a block across a band edge is drawn in both,
      // each draw rejecting the rows outside its band.
      const lo = plan.minRow;
      const hi = Math.min(plan.maxRow, chunk.rows);
      let first = 0;
      for (let b = lo >> BAND_SHIFT; b < chunk.posTex.length && b * BAND_ROWS < hi; b++) {
        const bandLo = b * BAND_ROWS;
        const bandHi = Math.min(hi, bandLo + BAND_ROWS);
        while (first < blocks && plan.blockStarts[first] + SAMPLE_BLOCK <= bandLo) first++;
        let last = first;
        while (last < blocks && plan.blockStarts[last] < bandHi) last++;
        if (last === first) continue;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, chunk.posTex[b]);
        if (timeBands) {
          gl.activeTexture(gl.TEXTURE3);
          gl.bindTexture(gl.TEXTURE_2D, timeBands[b]);
        }
        u.i1('uBandBase', bandLo);
        u.i1('uMinRow', Math.max(lo, bandLo));
        u.i1('uMaxRow', bandHi);
        gl.drawArrays(gl.TRIANGLES, first * SAMPLE_BLOCK * vertsPerRow, (last - first) * SAMPLE_BLOCK * vertsPerRow);
        drawn++;
      }
      sprites += blocks * SAMPLE_BLOCK;
    }

    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    if (!direct) merge();
    if (field || world) return;

    // Record what the heat pass actually did. WebGL reports a rejected draw only
    // through `getError`, and a rejected heat draw is indistinguishable from a
    // dataset with nothing in it — which is how a silently unallocated block
    // index texture went unnoticed for so long. `?glcheck` turns the error read
    // on; the counters are free either way.
    this.heatDebug.mode = params.accumMode;
    this.heatDebug.draws = drawn;
    this.heatDebug.sprites = sprites;
    this.splitSkippedChunks = splitSkipped;
    if (GL_CHECK) this.heatDebug.error = gl.getError();
  }

  /** Surface and volume heat (webgl2/worldHeat.ts), made when first asked for. */
  private world: GlWorldHeat | null = null;

  private worldHeat(): GlWorldHeat {
    return (this.world ??= new GlWorldHeat(this.gl, this.float, this.emptyVao));
  }

  /**
   * Surface or volume heat (worldHeat.ts): this frame's rows stamped into the world grid, the field published when
   * the planner says, then the paint into the heat target or the cloud beside it.
   */
  private drawWorldHeat(params: FrameParams, wh: WorldHeatDraw): void {
    const world = this.worldHeat();
    const lines = !!params.lineHeat && this.lines !== null;
    if (!world.ensure(wh) || !world.prepare(wh.kind, lines)) {
      if (!wh.sprites) this.clearHeat();
      return;
    }
    world.begin(wh);
    if (wh.plan.length > 0) this.drawHeat({ ...params, plan: wh.plan }, false, { d: wh, heat: world, lines });
    if (wh.publish) world.publish(wh, worldLookOf(params));
    // Drawn as the field shown was folded, not as the one being built is (`withWorldLook`).
    params = withWorldLook(params, world.frontLook);
    const sprites = !!wh.sprites;
    // Nothing to show yet: the sprites drawn before stand in.
    if (!world.published || !this.sceneDepth || !this.heatFbo) {
      if (!sprites) this.clearHeat();
      world.cloudShown = false;
      world.barsShown = false;
      return;
    }
    const fade = sprites ? Math.max(0, Math.min(1, wh.fade ?? 1)) : 1;
    if (wh.kind === 'bars') {
      // The sprites fade out as the bars rise; the bars have a target of their own, the heat target none.
      if (sprites) this.scaleHeat(1 - fade);
      else this.clearHeat();
      world.drawBars(params, wh, this.sceneDepth, this.lutTex, this.width, this.height, this.reverseZ, this.depthTexFormat());
      world.cloudFade = fade;
    } else if (wh.kind === 'surface') {
      world.paint(params, wh, this.heatFbo, this.sceneDepth, this.heatWidth, this.heatHeight, this.width, sprites, fade);
    } else {
      // The sprites fade out as the cloud fades in.
      if (sprites) this.scaleHeat(1 - fade);
      else this.clearHeat();
      world.march(params, wh, this.sceneDepth, this.lutTex, this.heatWidth, this.heatHeight, this.width);
      world.cloudFade = fade;
    }
  }

  /** The heat target times `k` (the decay half of `mergeHeat`). */
  private scaleHeat(k: number): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.heatFbo);
    gl.viewport(0, 0, this.heatWidth, this.heatHeight);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
    gl.useProgram(this.scaleProg.prog);
    this.scaleProg.u.f1('uScale', k);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
  }

  /** Start compiling what surface or volume heat needs; true once it can be drawn. */
  worldHeatPrepare(kind: WorldHeatDraw['kind'], lines: boolean): boolean {
    const world = this.worldHeat();
    if (world.failed) return false;
    return world.prepare(kind, lines && this.lines !== null);
  }

  /** Whether a paint or cloud field is shown (the engine keeps the sprites until one is). */
  get worldHeatShown(): boolean {
    return !!this.world?.published;
  }

  /** Surface and volume heat switched off: the grid's memory goes back. */
  releaseWorldHeat(): void {
    this.world?.release();
  }

  /** Nothing is folded here: every row is stamped, and a publish is one copy. */
  get worldHeatFolding(): boolean {
    return false;
  }

  /** Fields shown so far: goes up at each publish. */
  get worldHeatSwaps(): number {
    return this.world?.swaps ?? 0;
  }

  /** GPU memory the world grid holds. */
  get worldHeatBytes(): number {
    return this.world?.bytes ?? 0;
  }

  /** Rows a frame the stamping takes for this grid (engine.ts): fewer than WebGPU's bins and stamps. */
  worldHeatRowsPerFrame(g: WorldGrid, radius: number, lines: boolean): number {
    return this.worldHeat().rowsPerFrame(g, radius, lines);
  }

  /** What the last heat pass did, for diagnosing a heatmap that is not there. */
  readonly heatDebug = { mode: '', draws: 0, sprites: 0, error: 0 };

  /** See `Renderer.splitSkippedChunks`. */
  splitSkippedChunks = 0;

  /**
   * Fold the scratch estimate into the accumulator: `acc = acc*(1-a) + scratch*a`.
   *
   * Two fullscreen passes — a multiply then an add — so the accumulator's
   * precision no longer depends on how many frames have been merged. Doing it
   * inside the splat instead makes every sprite's contribution 1/n of the running
   * total, and on a half-float target those simply round away.
   */
  private mergeHeat(
    alpha: number,
    fbo = this.heatFbo,
    src = this.heatScratch,
    w = this.heatWidth,
    h = this.heatHeight,
  ): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.bindVertexArray(this.emptyVao);

    // Decay: result = 0*src + dst*src, with src the constant (1 - alpha).
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
    gl.useProgram(this.scaleProg.prog);
    this.scaleProg.u.f1('uScale', 1 - alpha);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Add alpha of this frame's estimate.
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(this.blendProg.prog);
    this.blendProg.u.i1('uSrc', 0);
    this.blendProg.u.f1('uScale', alpha);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
  }

  private composite(params: FrameParams, signed: boolean, target: WebGLFramebuffer | null = null): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    const { prog, u } = this.compositeProg;
    gl.useProgram(prog);
    u.i1('uScene', 0);
    u.i1('uHeat', 1);
    u.i1('uLut', 2);
    // Every accumulation mode stores the estimate itself rather than a running
    // total, so the only thing left to undo is the half-float range scaling.
    u.f1('uInvFrames', 1 / Math.max(1e-9, params.heatGain));
    u.f1('uSaturation', params.heat.saturation);
    u.i1('uResponse', params.heat.response);
    u.f1('uFloor', params.heat.floor);
    u.i1('uSigned', signed ? 1 : 0);

    // Depth of field. A max blur of 0 switches the whole gather off in the
    // shader, so the common case costs one comparison.
    const dof = params.dof;
    u.i1('uSceneDepth', 3);
    u.f3('uDof', dof ? dof.maxBlur : 0, dof?.focus ?? 1, dof?.aperture ?? 1);
    u.f2('uDepthRange', params.near, params.far);
    u.f2('uTexel', 1 / Math.max(1, this.width), 1 / Math.max(1, this.height));
    u.i1('uPerspectiveDepth', params.perspective ? 1 : 0);
    u.i1('uTeamColors', params.heat.teamColors ? 1 : 0);
    u.f1('uTeamBoost', params.heat.teamBoost);
    // The rate map's (render/rateMap.ts): composite-only, so moving them never restarts the accumulation.
    const rate = params.heat.rate;
    u.i1('uRate', rate ? 1 : 0);
    u.f4('uRateCfg', rate?.overall ?? 0.5, rate?.prior ?? 0, rate?.minSamples ?? 0, rate?.span ?? 1);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneColor);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.heatColor);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneDepth);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    // The cloud of volume heat over the picture (worldHeat.ts), under the lines and marks drawn on top.
    if (this.world?.cloudShown) this.world.drawCloud();

    // Where the volumes cut the level, from the scene's depth (render/volumeContours.ts).
    if (params.volumeContours && this.sceneDepth && params.level) {
      (this.volumeContours ??= new GlVolumeContours(gl)).draw(params, params.volumeContours, this.sceneDepth, this.reverseZ, this.emptyVao);
    }

    // Read back here, inside the same task as the draw, if anybody asked.
    //
    // It has to be here and nowhere else: the context is created with
    // `preserveDrawingBuffer: false`, so once the browser composites, the default
    // framebuffer's contents are undefined by spec. A `readPixels` from a capture
    // function called between frames returns whatever the driver happens to
    // leave behind — black on some, the previous frame on others, the right
    // answer often enough to look correct in testing.
    if (params.mode !== 'team') this.dirField?.draw(params, this.width, this.height, this.emptyVao);
    // Not when they went under the units, in the scene (`FrameParams.objectivesUnder`).
    if (!params.objectivesUnder) {
      if (params.topTris && params.topTriCount) this.drawTopTris(params, params.topTris, params.topTriCount);
      if (params.objectiveZones) (this.zones ??= new GlZones(this.gl)).draw(params, params.objectiveZones, false);
    }
    if (params.spawnMarks && params.spawnMarks.count) (this.spawnMarks ??= new GlSpawnMarks(this.gl)).draw(params, params.spawnMarks);
    if (params.topVerts && params.topVertCount) this.drawTop(params, params.topVerts, params.topVertCount);
    if (params.topStatic && params.topStatic.count) this.drawTopStatic(params, params.topStatic);
    if (!target) this.readCapture();
  }

  /**
   * Triangles over the composited picture, without depth (`FrameParams.topTris`), or,
   * `ground`, among the scene's see-through ones, depth tested (`groundTris`); uploaded
   * only when they are new.
   */
  private drawTopTris(params: FrameParams, data: Float32Array, count: number, ground = false): void {
    const gl = this.gl;
    const slot = ground ? this.groundTris : this.topTris;
    let top = slot;
    if (!top) {
      const buf = mustBuffer(gl);
      top = { buf, vao: this.buildLineVao(buf), capacity: 0, data: null, count: 0 };
      if (ground) this.groundTris = top;
      else this.topTris = top;
    }
    if (top.data !== data || top.count !== count) {
      gl.bindBuffer(gl.ARRAY_BUFFER, top.buf);
      if (top.capacity < count * 7) {
        top.capacity = Math.max(count * 7 * 2, 8192 * 7);
        gl.bufferData(gl.ARRAY_BUFFER, top.capacity * 4, gl.DYNAMIC_DRAW);
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * 7);
      top.data = data;
      top.count = count;
    }
    const { prog, u } = this.lineProg;
    gl.useProgram(prog);
    u.view(params.viewProjRel, params.origin);
    u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
    u.f1('uFadeStart', 1e9);
    u.f1('uFadeEnd', 1e9 + 1);
    u.f1('uAlphaPass', 0);
    if (ground) gl.depthMask(false);
    else gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    if (ground) gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(top.vao);
    gl.drawArrays(gl.TRIANGLES, 0, count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
  }

  /**
   * Lines over the composited picture, heat and all, without depth (`FrameParams.topVerts`);
   * `under`, the replay's objective lines into the scene under the units, from a buffer of their own.
   */
  private drawTop(params: FrameParams, data: Float32Array, count: number, under = false): void {
    const gl = this.gl;
    let top = under ? this.underTop : this.top;
    if (!top) {
      const buf = mustBuffer(gl);
      top = { buf, vao: this.buildLineVao(buf), capacity: 0 };
      if (under) this.underTop = top;
      else this.top = top;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, top.buf);
    if (top.capacity < count * 7) {
      top.capacity = Math.max(count * 7 * 2, 8192 * 7);
      gl.bufferData(gl.ARRAY_BUFFER, top.capacity * 4, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * 7);
    this.drawTopLines(params, top.vao, count);
  }

  /** `FrameParams.sceneStatic` on the GPU, written only when its version moves. */
  private keptScene(k: SceneStatic): { tris: KeptVerts; lines: KeptVerts } {
    const gl = this.gl;
    if (!this.sceneStatic) {
      const make = (): KeptVerts => {
        const buf = mustBuffer(gl);
        return { buf, vao: this.buildLineVao(buf), capacity: 0 };
      };
      this.sceneStatic = { version: -1, tris: make(), lines: make() };
    }
    const had = this.sceneStatic;
    if (had.version !== k.version) {
      for (const [to, data, n] of [[had.tris, k.tris, k.triCount * 7], [had.lines, k.lines, k.lineCount * 7]] as const) {
        gl.bindBuffer(gl.ARRAY_BUFFER, to.buf);
        if (to.capacity < n) {
          to.capacity = n;
          gl.bufferData(gl.ARRAY_BUFFER, n * 4, gl.STATIC_DRAW);
        }
        if (n) gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n);
      }
      had.version = k.version;
    }
    return had;
  }

  /** `drawTop` for `FrameParams.topStatic`: the buffer written only when its version moves. */
  private drawTopStatic(params: FrameParams, s: { data: Float32Array; count: number; version: number }): void {
    const gl = this.gl;
    if (!this.topStatic) {
      const buf = mustBuffer(gl);
      this.topStatic = { buf, vao: this.buildLineVao(buf), capacity: 0, version: -1 };
    }
    const top = this.topStatic;
    if (top.version !== s.version) {
      gl.bindBuffer(gl.ARRAY_BUFFER, top.buf);
      if (top.capacity < s.count * 7) {
        top.capacity = Math.max(s.count * 7, 8192 * 7);
        gl.bufferData(gl.ARRAY_BUFFER, top.capacity * 4, gl.STATIC_DRAW);
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, s.data, 0, s.count * 7);
      top.version = s.version;
    }
    this.drawTopLines(params, top.vao, s.count);
  }

  private drawTopLines(params: FrameParams, vao: WebGLVertexArrayObject, count: number): void {
    const gl = this.gl;
    const { prog, u } = this.lineProg;
    gl.useProgram(prog);
    u.view(params.viewProjRel, params.origin);
    u.f3('uCameraPos', params.cameraPos[0], params.cameraPos[1], params.cameraPos[2]);
    u.f1('uFadeStart', 1e9);
    u.f1('uFadeEnd', 1e9 + 1);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.LINES, 0, count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
  }

  /** The capture readback, after the last pass into the canvas. */
  private readCapture(): void {
    const gl = this.gl;
    if (this.captureWanted) {
      const rgba = new Uint8Array(this.width * this.height * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      // GL reads bottom row first; every consumer here wants top row first.
      const row = this.width * 4;
      const flipped = new Uint8Array(rgba.length);
      for (let y = 0; y < this.height; y++) {
        flipped.set(rgba.subarray(y * row, y * row + row), (this.height - 1 - y) * row);
      }
      this.captured = { width: this.width, height: this.height, rgba: flipped };
      this.captureWanted = false;
    }
  }

  private captureWanted = false;
  private captured: CapturedFrame | null = null;

  /**
   * The next rendered frame, read back from the default framebuffer.
   *
   * Asks for a frame and waits for one, rather than reading immediately: the
   * engine skips drawing entirely when a converged view has nothing new to add,
   * so a capture taken on demand would return a stale or empty buffer exactly
   * when the picture is finished — which is the moment worth capturing.
   */
  async captureFrame(): Promise<CapturedFrame | null> {
    this.captured = null;
    this.captureWanted = true;
    for (let i = 0; i < 240 && !this.captured; i++) {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    }
    this.captureWanted = false;
    return this.captured;
  }

  // --------------------------------------------------------------- resources

  /**
   * Per-row values for one filter column in one chunk, uploaded on first use.
   *
   * Category columns are stored as float ids in the same R32F format as numeric
   * ones: it keeps the shader to a single sampler type, and a float32 represents
   * every integer below 2^24 exactly, far more categories than are usable.
   */
  private filterTexture(
    chunkIndex: number,
    column: string,
    inUse: readonly ActiveFilter[] = [],
    splitColumn: string | null = null,
  ): WebGLTexture | null {
    const key = `${chunkIndex}:${column}`;
    const hit = this.filterTextures.get(key);
    if (hit) return hit;
    // On its way: finished now, since a pass needs it this frame.
    if (this.filterStaging.finishNow(chunkIndex, column, this.filterOps)) return this.filterTextures.get(key) ?? null;

    const ds = this.dataset;
    if (!ds) return null;
    // A retained column, or the person ids for the person filter's slot.
    const src = filterColumnData(ds, column);
    if (!src) return null;

    const start = chunkIndex * CHUNK_ROWS;
    const rows = Math.min(CHUNK_ROWS, ds.count - start);
    if (rows <= 0) return null;
    const texHeight = Math.ceil(rows / ROW_TEX_WIDTH);
    const cost = ROW_TEX_WIDTH * texHeight * 4;
    // Every column ever filtered or split on stays resident until the dataset
    // changes, so a budget that has filled up is mostly columns nobody is using
    // any more. Those go first, before a column in use is refused.
    if (this.gpuBytesUsed + cost > this.gpuBudgetBytes) {
      const keep = new Set(inUse.map((f) => f.column));
      keep.add(column);
      if (splitColumn) keep.add(splitColumn);
      this.evictFilterTextures(keep, cost);
    }
    if (this.gpuBytesUsed + cost > this.gpuBudgetBytes) return null;

    const data = new Float32Array(ROW_TEX_WIDTH * texHeight);
    // A float column is copied as a block; ids are converted row by row. On a
    // filter's first frame this runs for every chunk at once.
    if (src instanceof Float32Array) data.set(src.subarray(start, start + rows));
    else for (let i = 0; i < rows; i++) data[i] = src[start + i];

    const gl = this.gl;
    const tex = createTexture(gl, {
      width: ROW_TEX_WIDTH,
      height: texHeight,
      internalFormat: gl.R32F,
      format: gl.RED,
      type: gl.FLOAT,
      data,
    });
    this.filterTextures.set(key, tex);
    this.gpuBytesUsed += cost;
    return tex;
  }

  /**
   * Free per-row column textures for columns outside `keep` until `need` more
   * bytes fit in the budget, or there is nothing left to free.
   */
  private evictFilterTextures(keep: ReadonlySet<string>, need: number): void {
    const gl = this.gl;
    for (const [key, tex] of this.filterTextures) {
      if (this.gpuBytesUsed + need <= this.gpuBudgetBytes) return;
      const column = key.slice(key.indexOf(':') + 1);
      if (keep.has(column) || this.filterStaging.keeps(column)) continue;
      const chunkIndex = Number(key.slice(0, key.indexOf(':')));
      const rows = Math.min(CHUNK_ROWS, (this.dataset?.count ?? 0) - chunkIndex * CHUNK_ROWS);
      gl.deleteTexture(tex);
      this.filterTextures.delete(key);
      this.gpuBytesUsed -= ROW_TEX_WIDTH * Math.ceil(Math.max(0, rows) / ROW_TEX_WIDTH) * 4;
    }
  }

  /** A chunk's rows as its filter textures hold them. */
  private filterRows(chunkIndex: number): number {
    return Math.max(0, Math.min(CHUNK_ROWS, (this.dataset?.count ?? 0) - chunkIndex * CHUNK_ROWS));
  }

  /** The filters this frame draws; see `Renderer.prepareFilters` and `FilterStaging`. */
  prepareFilters(filters: ActiveFilter[]): ActiveFilter[] {
    return this.filterStaging.choose(filters, this.filterOps);
  }

  /** Whether the heat still draws older filters while the new ones' columns arrive. */
  get filtersPending(): boolean {
    return this.filterStaging.pending;
  }

  /**
   * Fold every active filter into each drawn chunk's pass byte, where the
   * filters changed since it was built.
   *
   * One draw per filter per chunk into an R8 target laid out like the row
   * textures, cleared to 1 and multiplied (FILTER_PASS_FS), so the heat pass
   * reads one byte a row however many filters there are. Rebuilt in the frame a
   * filter changes - toggles and drags show on the next frame - and only then: a
   * steady frame compares the keys and draws nothing. A filter's column texture
   * is needed only while its pass is drawn, so the budget can evict it later.
   */
  private ensurePassMasks(params: FrameParams): void {
    const filters = params.filters;
    const ds = this.dataset;
    if (filters.length === 0 || !ds) return;
    const keys = filters.map((f) => f.key);
    const stale: number[] = [];
    for (const plan of params.plan) {
      if (!this.chunks[plan.chunk] || plan.blockCount === 0) continue;
      const have = this.passMasks.get(plan.chunk);
      const same = have && have.keys.length === keys.length && have.keys.every((k, i) => k === keys[i]);
      if (!same && !stale.includes(plan.chunk)) stale.push(plan.chunk);
    }
    if (stale.length === 0) return;

    const gl = this.gl;
    const ready = stale.filter((c) => this.passTarget(c, params));
    if (ready.length === 0) return;
    const failed = new Set<number>();

    const prog = (this.filterPassProg ??= this.makeProg(FULLSCREEN_VS, FILTER_PASS_FS, 'filter pass'));
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.bindVertexArray(this.emptyVao);
    gl.useProgram(prog.prog);
    prog.u.i1('uCol', 0);
    prog.u.i1('uMask', 1);
    for (const c of ready) {
      const m = this.passMasks.get(c)!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, m.fbo);
      gl.viewport(0, 0, ROW_TEX_WIDTH, m.bytes / ROW_TEX_WIDTH);
      gl.disable(gl.BLEND);
      gl.clearColor(1, 1, 1, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
    // Filter outer, chunk inner: each filter's mask is uploaded once.
    for (const f of filters) {
      prog.u.i1('uMode', f.kind === 'range' ? 1 : 2);
      prog.u.f2('uRange', f.min, f.max);
      prog.u.i1('uMaskLen', f.mask?.length ?? 0);
      const maskTex = f.mask ? this.uploadFilterMask(f.mask) : this.ensureDummy();
      for (const c of ready) {
        // Kept while its pass draws; the column is not needed again until a
        // filter changes, so the budget may take it back after.
        const tex = this.filterTexture(c, f.column, [f], params.splitColumn);
        const m = this.passMasks.get(c)!;
        if (!tex) {
          // A column that does not fit on the GPU cannot be tested: that filter
          // is left out of this chunk, which tries again next frame.
          failed.add(c);
          continue;
        }
        // Bound after `filterTexture`, which binds whatever it uploads.
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, maskTex);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.bindFramebuffer(gl.FRAMEBUFFER, m.fbo);
        gl.viewport(0, 0, ROW_TEX_WIDTH, m.bytes / ROW_TEX_WIDTH);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    }
    for (const c of ready) this.passMasks.get(c)!.keys = failed.has(c) ? [] : keys;
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** The chunk's pass target, made on first use; null when the budget has no room. */
  private passTarget(chunkIndex: number, params: FrameParams): { tex: WebGLTexture; fbo: WebGLFramebuffer } | null {
    const have = this.passMasks.get(chunkIndex);
    if (have) return have;
    const ds = this.dataset;
    if (!ds) return null;
    const rows = Math.min(CHUNK_ROWS, ds.count - chunkIndex * CHUNK_ROWS);
    if (rows <= 0) return null;
    const height = Math.ceil(rows / ROW_TEX_WIDTH);
    const bytes = ROW_TEX_WIDTH * height;
    if (this.gpuBytesUsed + bytes > this.gpuBudgetBytes) {
      const keep = new Set(params.filters.map((f) => f.column));
      if (params.splitColumn) keep.add(params.splitColumn);
      if (params.weightColumn) keep.add(params.weightColumn);
      this.evictFilterTextures(keep, bytes);
    }
    if (this.gpuBytesUsed + bytes > this.gpuBudgetBytes) return null;
    const gl = this.gl;
    const tex = createTexture(gl, {
      width: ROW_TEX_WIDTH,
      height,
      internalFormat: gl.R8,
      format: gl.RED,
      type: gl.UNSIGNED_BYTE,
    });
    const fbo = gl.createFramebuffer();
    if (!fbo) {
      gl.deleteTexture(tex);
      return null;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const m = { tex, fbo, keys: [] as string[], bytes };
    this.passMasks.set(chunkIndex, m);
    this.gpuBytesUsed += bytes;
    return m;
  }

  private dropPassMask(chunkIndex: number): void {
    const m = this.passMasks.get(chunkIndex);
    if (!m) return;
    this.gl.deleteTexture(m.tex);
    this.gl.deleteFramebuffer(m.fbo);
    this.gpuBytesUsed -= m.bytes;
    this.passMasks.delete(chunkIndex);
  }

  private dropPassMasks(): void {
    for (const c of [...this.passMasks.keys()]) this.dropPassMask(c);
  }

  /**
   * One filter's category mask, rows of `FILTER_MASK_WIDTH`: id c is the texel
   * (c mod width, c / width). Made taller for a filter of more ids, up to the
   * 4096 rows every WebGL2 context has at least (`limits.test.ts`): 16.7 million.
   */
  private uploadFilterMask(mask: Uint8Array): WebGLTexture {
    const gl = this.gl;
    const rows = Math.min(FILTER_MASK_WIDTH, Math.max(1, Math.ceil(mask.length / FILTER_MASK_WIDTH)));
    if (!this.filterMaskTex || rows > this.filterMaskRows) {
      if (this.filterMaskTex) gl.deleteTexture(this.filterMaskTex);
      this.filterMaskRows = Math.max(16, rows);
      this.filterMaskTex = createTexture(gl, {
        width: FILTER_MASK_WIDTH,
        height: this.filterMaskRows,
        internalFormat: gl.R8,
        format: gl.RED,
        type: gl.UNSIGNED_BYTE,
      });
    }
    const block = new Uint8Array(rows * FILTER_MASK_WIDTH);
    block.set(mask.subarray(0, block.length));
    gl.bindTexture(gl.TEXTURE_2D, this.filterMaskTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, FILTER_MASK_WIDTH, rows, gl.RED, gl.UNSIGNED_BYTE, block);
    return this.filterMaskTex;
  }

  private ensureDummy(): WebGLTexture {
    if (!this.dummyTex) {
      this.dummyTex = createTexture(this.gl, {
        width: 1,
        height: 1,
        internalFormat: this.gl.R32F,
        format: this.gl.RED,
        type: this.gl.FLOAT,
        data: new Float32Array(1),
      });
    }
    return this.dummyTex;
  }

  /**
   * 1x1 RG16UI placeholder for the row-time sampler.
   *
   * Needed because WebGL validates *every* active sampler at draw time, not just
   * the ones the shader ends up reading. A `usampler2D` whose unit holds a
   * float or depth texture makes the whole draw an INVALID_OPERATION — silently,
   * with nothing drawn — so the unit cannot be left holding whatever the previous
   * pass put there just because the branch that reads it is switched off.
   */
  /** Reusable staging buffer for the block index upload. */
  private blockStaging(len: number): Int32Array {
    if (!this.blockStagingBuf || this.blockStagingBuf.length < len) {
      this.blockStagingBuf = new Int32Array(len);
    }
    const view = this.blockStagingBuf.subarray(0, len);
    view.fill(0);
    return view;
  }

  private ensureDummyUint(): WebGLTexture {
    if (!this.dummyUintTex) {
      this.dummyUintTex = createTexture(this.gl, {
        width: 1,
        height: 1,
        internalFormat: this.gl.RG16UI,
        format: this.gl.RG_INTEGER,
        type: this.gl.UNSIGNED_SHORT,
        data: new Uint16Array(2),
      });
    }
    return this.dummyUintTex;
  }

  /**
   * Upload both sign tables where they are not the ones held (`frameSignTables`: another choice is another array).
   *
   * Past the end of either table the defaults differ (see `packSignTables`):
   * a group the table does not cover still draws, while an unlisted category is
   * rejected, because it belongs to neither side and counting it as positive
   * would silently add a population nobody selected.
   */
  private updateTeamSign(groups: Int8Array | null, categories: Int8Array | null): void {
    const gl = this.gl;
    if (groups === this.signsHeld[0] && categories === this.signsHeld[1]) return;
    // Both tables' rows within the tallest texture there is: 4 million entries on the least WebGL2 allows.
    const w = Math.min(signTableWidth(groups, categories), ((this.gpuLimits.maxTextureSize || 2048) / 2) * FILTER_MASK_WIDTH);
    if (w !== this.teamSignWidth) this.makeSignTable(w);
    this.signsHeld = [groups, categories];
    gl.bindTexture(gl.TEXTURE_2D, this.teamSignTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, FILTER_MASK_WIDTH, (w / FILTER_MASK_WIDTH) * 2, gl.RED, gl.FLOAT, packSignTables(groups, categories, w));
  }

  /** WebGL2 reads synchronously, so this is the same answer in a promise. */
  probeHeat(canvasX: number, canvasY: number, divisor: number): Promise<number | null> {
    return Promise.resolve(this.readHeatAt(canvasX, canvasY, divisor));
  }

  /** The raw samples as boxes, and their look lines. */
  private drawSamples(params: FrameParams): void {
    const s = params.sampleBoxes;
    if (!s || (!this.samples && !s.draws.length)) return;
    const gl = this.gl;
    const own = (this.samples ??= this.makeSamples());
    own.held.upload(s);
    if (!s.draws.length) return;
    const { prog, u } = own.box;
    gl.useProgram(prog);
    u.view(params.viewProjRel, params.origin);
    u.f1('uSize', params.cubeSize);
    u.f1('uNearer', this.reverseZ ? 1 : -1);
    own.held.each(s, 0, (n) => gl.drawElementsInstanced(gl.TRIANGLES, SIDE_INDICES, gl.UNSIGNED_SHORT, 0, n));
    if (!params.showLookDirection) return;
    const look = this.lookProg;
    gl.useProgram(look.prog);
    look.u.view(params.viewProjRel, params.origin);
    look.u.f1('uLength', params.lookLength);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    own.held.each(s, 1, (n) => gl.drawArraysInstanced(gl.LINES, 0, 2, n));
    gl.disable(gl.BLEND);
  }

  private makeSamples(): NonNullable<typeof this.samples> {
    const gl = this.gl;
    const box = this.makeProg(SAMPLE_BOX_VS, SAMPLE_BOX_FS, 'sample boxes');
    // Of the cube's sides those whose normal points up its axis: the shader turns them to the eye.
    const { indices } = buildCubeGeometry();
    const up = [0, 2, 4].flatMap((side) => [...indices.subarray(side * 6, side * 6 + 6)]);
    const sides = mustBuffer(gl);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sides);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(up), gl.STATIC_DRAW);
    const held = new GlSampleBoxes(gl, (kind) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, kind ? this.lookGeom : this.cubeGeom);
      gl.enableVertexAttribArray(0);
      if (kind) return gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 4, 0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sides);
    });
    return { held, box, sides };
  }

  private uploadCubeInstances(data: Float32Array, count: number): void {
    const gl = this.gl;
    const needed = count * 8;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeInstances);
    if (this.cubeInstanceCapacity < needed) {
      this.cubeInstanceCapacity = Math.max(needed, 4096 * 8);
      gl.bufferData(gl.ARRAY_BUFFER, this.cubeInstanceCapacity * 4, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, needed);
  }

  /**
   * Accumulated heat at one canvas pixel.
   *
   * A single-pixel `readPixels` and therefore a pipeline stall, so the caller is
   * expected to throttle it rather than probe every frame. Returns the same
   * quantity the colour ramp is fed, so the number shown matches the colour seen.
   */
  readHeatAt(canvasX: number, canvasY: number, divisor: number): number | null {
    const gl = this.gl;
    if (!this.heatFbo) return null;
    // Canvas coordinates are top-left origin; GL framebuffers are bottom-left.
    const hx = Math.floor((canvasX / this.width) * this.heatWidth);
    const hy = Math.floor((1 - canvasY / this.height) * this.heatHeight);
    if (hx < 0 || hy < 0 || hx >= this.heatWidth || hy >= this.heatHeight) return null;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.heatFbo);

    // Which format/type pair is legal for readPixels depends on the driver and
    // on whether the target ended up 16- or 32-bit float. Ask, rather than
    // assuming RGBA/FLOAT and getting INVALID_OPERATION on half-float targets.
    if (this.readFormat === 0) {
      this.readFormat = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) as number;
      this.readType = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) as number;
    }

    const channels = this.readFormat === gl.RED ? 1 : this.readFormat === gl.RG ? 2 : 4;
    // Drain any error left by earlier calls so the check below means this read.
    while (gl.getError() !== gl.NO_ERROR) {
      /* discard */
    }

    let value: number | null = null;
    try {
      if (this.readType === gl.FLOAT) {
        const buf = new Float32Array(channels);
        gl.readPixels(hx, hy, 1, 1, this.readFormat, this.readType, buf);
        value = buf[0];
      } else if (this.readType === gl.HALF_FLOAT) {
        const buf = new Uint16Array(channels);
        gl.readPixels(hx, hy, 1, 1, this.readFormat, this.readType, buf);
        value = halfToFloat(buf[0]);
      } else if (this.readType === gl.UNSIGNED_BYTE) {
        const buf = new Uint8Array(channels);
        gl.readPixels(hx, hy, 1, 1, this.readFormat, this.readType, buf);
        value = buf[0] / 255;
      }
    } catch {
      value = null;
    }

    const err = gl.getError();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (err !== gl.NO_ERROR || value === null || !Number.isFinite(value)) return null;
    return value / Math.max(1, divisor);
  }

  /**
   * Read the heat target and return the magnitudes, subsampled.
   *
   * One read of the whole target rather than many small ones, and without
   * waiting for it: the pixels go to a pixel buffer, a fence marks them, and the
   * fence is polled between frames. A plain `readPixels` waits for the GPU to
   * finish everything queued before it, and the exposure metering after a
   * dataset arrived was a frame lost that way.
   */
  async readHeatField(maxSamples: number, allChannels = false): Promise<Float32Array | null> {
    const gl = this.gl;
    if (!this.heatFbo || this.heatWidth <= 0 || this.heatHeight <= 0) return null;
    if (this.fieldReading) return null;

    // The cloud of volume heat leaves the heat target empty: its densest value along each ray is metered instead.
    const target = !allChannels ? (this.world?.meterTarget ?? null) : null;
    const meter = target?.fbo ?? null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, meter ?? this.heatFbo);
    if (this.readFormat === 0 && !meter) {
      this.readFormat = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) as number;
      this.readType = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) as number;
    }
    // The meter, and every channel for the probes comparing the heat paths: as floats, which a float target always reads.
    const format = meter || allChannels ? gl.RGBA : this.readFormat;
    const type = meter || allChannels ? gl.FLOAT : this.readType;
    const channels = format === gl.RED ? 1 : format === gl.RG ? 2 : 4;
    const bytes = type === gl.FLOAT ? 4 : type === gl.HALF_FLOAT ? 2 : type === gl.UNSIGNED_BYTE ? 1 : 0;
    const w = target ? target.w : this.heatWidth;
    const h = target ? target.h : this.heatHeight;
    const texels = w * h;
    if (bytes === 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return null;
    }
    while (gl.getError() !== gl.NO_ERROR) {
      /* drain, so the check below refers to this read */
    }

    const size = texels * channels * bytes;
    this.fieldPbo ??= gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.fieldPbo);
    if (this.fieldPboBytes < size) {
      gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ);
      this.fieldPboBytes = size;
    }
    gl.readPixels(0, 0, w, h, format, type, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (gl.getError() !== gl.NO_ERROR) return null;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) return null;
    gl.flush();

    this.fieldReading = true;
    let read: ((i: number) => number) | null = null;
    let all: Float32Array | null = null;
    try {
      for (;;) {
        const state = gl.clientWaitSync(sync, 0, 0);
        if (state === gl.ALREADY_SIGNALED || state === gl.CONDITION_SATISFIED) break;
        if (state === gl.WAIT_FAILED || gl.isContextLost()) return null;
        await new Promise((r) => setTimeout(r, 4));
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.fieldPbo);
      if (type === gl.FLOAT) {
        const buf = new Float32Array(texels * channels);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, buf);
        all = buf;
        read = (i) => buf[i * channels];
      } else if (type === gl.HALF_FLOAT) {
        const buf = new Uint16Array(texels * channels);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, buf);
        read = (i) => halfToFloat(buf[i * channels]);
      } else {
        const buf = new Uint8Array(texels * channels);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, buf);
        read = (i) => buf[i * channels] / 255;
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    } catch {
      read = null;
    } finally {
      gl.deleteSync(sync);
      this.fieldReading = false;
    }
    if (!read) return null;
    // Every channel the target has, signed, every texel.
    if (allChannels && all) {
      const ch = this.heatChannels;
      const out = new Float32Array(texels * ch);
      for (let i = 0; i < texels; i++) for (let c = 0; c < ch; c++) out[i * ch + c] = all[i * 4 + c];
      return out;
    }

    const stride = Math.max(1, Math.floor(texels / Math.max(1, maxSamples)));
    const out = new Float32Array(Math.ceil(texels / stride));
    let n = 0;
    for (let i = 0; i < texels; i += stride) {
      const v = read(i);
      out[n++] = Number.isFinite(v) ? Math.abs(v) : 0;
    }
    return out.subarray(0, n);
  }

  private ensureGrid(params: FrameParams): void {
    const sig = `${params.gridSpacing}|${params.gridExtent}|${params.showGrid}|${params.showAxes}`;
    if (sig === this.lineSignature) return;
    this.lineSignature = sig;
    const verts = buildGridVertices(
      params.gridSpacing,
      params.gridExtent,
      params.showGrid,
      params.showAxes,
    );
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuf);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    this.lineVertCount = verts.length / 7;
  }

  private ensureTargets(
    width: number,
    height: number,
    heatScale: number,
    heatChannels: 1 | 4,
  ): void {
    const hw = Math.max(1, Math.round(width * heatScale));
    const hh = Math.max(1, Math.round(height * heatScale));
    if (
      width === this.width &&
      height === this.height &&
      hw === this.heatWidth &&
      hh === this.heatHeight &&
      heatChannels === this.heatChannels
    ) {
      return;
    }
    const gl = this.gl;
    const sceneChanged = width !== this.width || height !== this.height || !this.sceneFbo;
    if (sceneChanged || heatChannels !== this.heatChannels) this.dropHeatSets();
    this.width = width;
    this.height = height;
    this.heatWidth = hw;
    this.heatHeight = hh;
    // The accumulation format follows the mode, so a change of it reallocates
    // exactly as a change of size does. EXT_float_blend gates the 32-bit path for
    // four channels as it does for one, so team colours never quietly drop to half
    // floats on a device where plain heat gets full precision.
    this.heatChannels = heatChannels;
    this.heatInternalFormat = this.float.blendF32
      ? heatChannels === 4
        ? gl.RGBA32F
        : gl.R32F
      : heatChannels === 4
        ? gl.RGBA16F
        : gl.R16F;
    // The readback format depends on the attachment, so re-query it after a
    // resize recreates the target.
    this.readFormat = 0;
    this.readType = 0;
    if (!sceneChanged) {
      // Only the heat resolution moved: the scene, depth and peel targets stay.
      this.useHeatSet(hw, hh);
      return;
    }

    for (const t of [this.sceneColor, this.sceneDepth]) {
      if (t) gl.deleteTexture(t);
    }
    for (const t of this.peelDepth) gl.deleteTexture(t);
    for (const f of this.peelFbo) gl.deleteFramebuffer(f);
    this.peelDepth = [];
    this.peelFbo = [];
    if (this.structDepth) gl.deleteTexture(this.structDepth);
    if (this.structDepthFbo) gl.deleteFramebuffer(this.structDepthFbo);
    this.structDepth = null;
    this.structDepthFbo = null;
    if (this.sceneFbo) gl.deleteFramebuffer(this.sceneFbo);

    this.sceneColor = createTexture(gl, {
      width,
      height,
      internalFormat: gl.RGBA8,
      format: gl.RGBA,
      type: gl.UNSIGNED_BYTE,
      filter: gl.LINEAR,
    });
    this.sceneDepth = createTexture(gl, {
      width,
      height,
      ...this.depthTexFormat(),
    });
    this.sceneFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneColor, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.sceneDepth, 0);
    checkFramebuffer(gl, 'scene');

    // Depth-only targets for the peeled layers. No colour attachment at all —
    // these exist so the heat pass can count how many surfaces stand between a
    // datapoint and the camera, and nothing ever reads their colour.
    for (let i = 0; i < HEAT_DEPTH_LAYERS; i++) {
      const tex = createTexture(gl, {
        width,
        height,
        ...this.depthTexFormat(),
      });
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
      checkFramebuffer(gl, `peel ${i}`);
      this.peelDepth.push(tex);
      if (fbo) this.peelFbo.push(fbo);
    }

    // ...and one more of the same, for the nearest structure surface.
    this.structDepth = createTexture(gl, {
      width,
      height,
      ...this.depthTexFormat(),
    });
    this.structDepthFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.structDepthFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.structDepth, 0);
    checkFramebuffer(gl, 'structure depth');

    this.heatDepth = null;
    this.useHeatSet(hw, hh);
  }

  /**
   * The heat targets at one resolution, kept for the next time it is wanted.
   *
   * The engine moves the heat resolution in powers of two as the sprites grow
   * and shrink on screen. Each level's targets are made once, the levels around
   * the current one ahead of need, and switching is then a rebinding.
   */
  private readonly heatSets = new Map<string, { color: WebGLTexture; fbo: WebGLFramebuffer; scratch: WebGLTexture; scratchFbo: WebGLFramebuffer }>();

  private useHeatSet(hw: number, hh: number): void {
    const set = this.heatSetFor(hw, hh);
    this.heatColor = set.color;
    this.heatFbo = set.fbo;
    this.heatScratch = set.scratch;
    this.heatScratchFbo = set.scratchFbo;
    // The neighbouring levels, so the first switch to one does not allocate.
    for (const k of [0.5, 0.25, 0.125, 2, 4]) {
      const w = Math.round(hw * k);
      const h = Math.round(hh * k);
      if (w >= 8 && h >= 8 && w <= this.width && h <= this.height) this.heatSetFor(w, h);
    }
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
  }

  private dropHeatSets(): void {
    const gl = this.gl;
    for (const s of this.heatSets.values()) {
      gl.deleteTexture(s.color);
      gl.deleteTexture(s.scratch);
      gl.deleteFramebuffer(s.fbo);
      gl.deleteFramebuffer(s.scratchFbo);
    }
    this.heatSets.clear();
  }

  private heatSetFor(hw: number, hh: number) {
    const gl = this.gl;
    const key = `${hw}x${hh}`;
    const have = this.heatSets.get(key);
    if (have) {
      // Most recently used last, so the trim below drops the stalest.
      this.heatSets.delete(key);
      this.heatSets.set(key, have);
      return have;
    }
    const color = createTexture(gl, {
      width: hw,
      height: hh,
      internalFormat: this.heatInternalFormat,
      format: this.heatChannels === 4 ? gl.RGBA : gl.RED,
      type: this.float.blendF32 ? gl.FLOAT : gl.HALF_FLOAT,
      // Half-float is always linear-filterable in WebGL2; 32-bit float needs
      // OES_texture_float_linear. Linear matters as soon as heatScale < 1,
      // where the field is upscaled to the canvas.
      filter:
        !this.float.blendF32 || this.float.linearF32 ? gl.LINEAR : gl.NEAREST,
    });
    // No depth attachment at all. Occlusion used to be the hardware depth test
    // against the scene's depth buffer, shared when the resolutions matched —
    // which meant it silently did nothing in the two cases that matter most: a
    // throttled heat buffer is smaller than the scene and got its own unwritten
    // depth, and a progressive frame accumulates into the scratch target, which
    // never had depth at all. So most frames had no occlusion, and the ones that
    // did culled outright rather than dimming.
    //
    // The splat shader samples the scene depth as a texture instead. That works
    // at any resolution, in every accumulation mode, and can attenuate instead
    // of cull — and sampling a texture that is also an attachment would be a
    // feedback loop, so the attachment has to go.
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    checkFramebuffer(gl, 'heat');

    // One frame's estimate, accumulated from zero and then blended into the
    // history above.
    //
    // The alternative — splatting straight into the accumulator at 1/n weight —
    // adds each sprite's contribution to a running total n times larger than it,
    // and on a half-float target those addends fall below the representable step
    // and vanish entirely. The error grows with the accumulated value, so it
    // eats the dense areas and leaves the sparse ones intact. Accumulating a
    // frame from zero keeps every addend comparable to the total it is joining,
    // which is the same arithmetic a single unaccumulated frame does.
    const scratch = createTexture(gl, {
      width: hw,
      height: hh,
      internalFormat: this.heatInternalFormat,
      format: this.heatChannels === 4 ? gl.RGBA : gl.RED,
      type: this.float.blendF32 ? gl.FLOAT : gl.HALF_FLOAT,
      filter:
        !this.float.blendF32 || this.float.linearF32 ? gl.LINEAR : gl.NEAREST,
    });
    const scratchFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, scratchFbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      scratch,
      0,
    );
    // Colour only, like the accumulator above: the splat shader does its own
    // depth comparison. Attaching the scene's depth here was also invalid the
    // moment the heat buffer was throttled — a different size from the colour
    // attachment leaves the framebuffer incomplete, and every frame fails.
    checkFramebuffer(gl, 'heat scratch');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const set = { color: color!, fbo: fbo!, scratch: scratch!, scratchFbo: scratchFbo! };
    this.heatSets.set(key, set);
    while (this.heatSets.size > 8) {
      const [oldest, s] = this.heatSets.entries().next().value!;
      if (s.color === this.heatColor) break;
      gl.deleteTexture(s.color);
      gl.deleteTexture(s.scratch);
      gl.deleteFramebuffer(s.fbo);
      gl.deleteFramebuffer(s.scratchFbo);
      this.heatSets.delete(oldest);
    }
    return set;
  }

  /** Why the context is gone (`Renderer.lost`), null while it is not. */
  lost: string | null = null;

  /**
   * The context lost (a driver reset, the GPU process gone, too many contexts): said as `lost`,
   * so the engine moves everything to a fresh renderer (`Engine.recoverRenderer`). The default
   * prevented, so the browser may give the context back (`webglcontextrestored`).
   */
  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
    const why = (e as WebGLContextEvent).statusMessage;
    this.lost ??= `WebGL2 context lost${why ? `: ${why}` : ''}`;
  };

  /**
   * Whether the lost context is back (`webglcontextrestored`) within `ms`: the engine makes the new
   * renderer on this canvas then, else on a fresh one. True at once while it is not lost.
   */
  contextRestored(ms: number): Promise<boolean> {
    const gl = this.gl;
    const canvas = this.canvas;
    if (!gl.isContextLost()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        canvas.removeEventListener('webglcontextrestored', on);
        resolve(ok || !gl.isContextLost());
      };
      const on = () => done(true);
      const timer = setTimeout(() => done(false), ms);
      canvas.addEventListener('webglcontextrestored', on);
    });
  }

  /**
   * Test hook (`Engine.simulateDeviceLoss`): the context lost through `WEBGL_lose_context`, as a
   * driver reset would lose it, and given back after `restoreMs` (none: kept lost).
   */
  simulateDeviceLoss(_kind?: unknown, restoreMs?: number): void {
    const ext = this.gl.getExtension('WEBGL_lose_context');
    if (!ext) return;
    ext.loseContext();
    if (restoreMs !== undefined) setTimeout(() => ext.restoreContext(), restoreMs);
  }

  dispose(): void {
    const gl = this.gl;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.world?.dispose();
    this.world = null;
    this.terrain?.dispose();
    this.terrain = null;
    this.boxes?.dispose();
    this.boxes = null;
    if (this.samples) {
      this.samples.held.dispose();
      gl.deleteProgram(this.samples.box.prog);
      gl.deleteBuffer(this.samples.sides);
      this.samples = null;
    }
    for (const j of this.pendingChunks) {
      for (const t of j.posTex) gl.deleteTexture(t);
      for (const t of j.timeTex ?? []) gl.deleteTexture(t);
    }
    this.pendingChunks = [];
    this.heatTiles?.dispose();
    this.heatTiles = null;
    this.symbols?.dispose();
    this.zones?.dispose();
    this.spawnMarks?.dispose();
    this.abilityFx?.dispose();
    this.plants?.dispose();
    this.plants = null;
    this.volumeContours?.dispose();
    this.ranges?.dispose();
    this.symbols = null;
    this.figures?.dispose();
    this.post?.dispose();
    this.figures = null;
    this.tracks?.dispose();
    this.tracks = null;
    this.people?.dispose();
    this.people = null;
    for (const c of this.chunks) {
      for (const t of c.posTex) gl.deleteTexture(t);
      for (const t of c.timeTex ?? []) gl.deleteTexture(t);
      if (c.lineTex) gl.deleteTexture(c.lineTex);
      if (c.dirTex) gl.deleteTexture(c.dirTex);
    }
    this.chunks = [];
    this.dirField?.dispose();
    this.dirField = null;
    if (this.lineHeatProg) gl.deleteProgram(this.lineHeatProg.prog);
    for (const p of [
      this.heatProg,
      this.compositeProg,
      this.lineProg,
      this.cubeProg,
      this.lookProg,
      this.scaleProg,
      this.blendProg,
      this.mapProg,
      this.meshProg,
      this.wireProg,
    ]) {
      gl.deleteProgram(p.prog);
    }
    this.setLevel(null);
    this.setWorldTiles([]);
    this.dropHeatSets();
    for (const t of [
      this.sceneColor,
      this.sceneDepth,
      this.heatDepth,
      this.blockTex,
      this.lutTex,
      this.curveTex,
      this.teamSignTex,
      this.filterMaskTex,
      this.dummyTex,
      this.dummyUintTex,
      ...this.filterTextures.values(),
    ]) {
      if (t) gl.deleteTexture(t);
    }
    this.filterTextures.clear();
    this.dropPassMasks();
    if (this.sceneFbo) gl.deleteFramebuffer(this.sceneFbo);
    for (const b of [
      this.cubeGeom,
      this.cubeIndex,
      this.cubeInstances,
      this.lookGeom,
      this.lineBuf,
      this.trailBuf,
      this.overlayBuf,
      this.triBuf,
    ]) {
      gl.deleteBuffer(b);
    }
    for (const v of [
      this.emptyVao,
      this.cubeVao,
      this.lookVao,
      this.lineVao,
      this.trailVao,
      this.overlayVao,
      this.triVao,
    ]) {
      gl.deleteVertexArray(v);
    }
    void this.canvas;
  }
}

/** A chunk queued for `flushDataUpload`. */
function pendingChunk(start: number, rows: number, times: boolean): PendingChunk {
  return {
    start,
    rows,
    cursor: start,
    packing: false,
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
    posTex: [],
    timeTex: times ? [] : null,
  };
}

/** How a chunk's times and lifetimes are quantised: from its first and last row. */
function timeQuantum(ds: Dataset, start: number, rows: number) {
  const timeMin = ds.time![start];
  const span = Math.max(1e-6, ds.time![start + rows - 1] - timeMin);
  const lifeCap = Math.max(1e-6, ds.maxLifetimeGap);
  return { timeMin, span, lifeCap, invTime: 65535 / span, invLife: 65534 / lifeCap };
}

/** Milliseconds a frame spends packing and writing a dataset that is arriving; see `flushDataUpload`. */
const DATA_UPLOAD_MS = 3;
/** Rows in a band of a chunk's position and time textures: each band its own texture, 8 MB of positions. */
const BAND_SHIFT = 20;
const BAND_ROWS = 1 << BAND_SHIFT;
/** Milliseconds a frame spends making queued world tiles; see `flushTiles`. */
const TILE_UPLOAD_MS = 3;
/**
 * Bytes of world tiles made a frame, at most (one tile always). Time alone let
 * a dozen megabytes through in a frame when many small tiles came at once - a
 * tiled terrain's buildings - and the copies, done after the page's part of the
 * frame, cost the next vsync.
 */
const TILE_UPLOAD_BYTES = 1024 * 1024;
/** Level geometry and atlas bytes written per frame while a level arrives (`flushGeometry`), as the WebGPU renderer's. */
const GEOMETRY_SLICE_BYTES = 8 * 1024 * 1024;
/** Milliseconds a frame spends on them, past its first write. */
const GEOMETRY_SLICE_MS = 4;
/** Bytes in one write. */
const GEOMETRY_WRITE_BYTES = 1024 * 1024;
/** A buffer past this size is made one a frame (`fillBuffer`). */
const GEOMETRY_ALLOC_BYTES = 16 * 1024 * 1024;
/** Milliseconds a frame spends cutting a big level into slabs (`stepLevelJobs`). */
const LEVEL_WORK_MS = 4;
/** Rows read or packed between checks of the clock: whole texture rows, few of them, as the first slices run before the code is optimised. */
const DATA_SLICE_ROWS = 2 * ROW_TEX_WIDTH;

function clampU16(v: number): number {
  return v < 0 ? 0 : v > 65535 ? 65535 : Math.round(v);
}

/**
 * Whether to read GL errors during the frame.
 *
 * Off by default because `getError` is a pipeline sync point. On via `?glcheck`,
 * which is what turns a silently rejected draw into something you can see.
 */
const GL_CHECK =
  typeof location !== 'undefined' && new URLSearchParams(location.search).has('glcheck');


const EMPTY_INDICES = new Uint32Array(0);

function mustBuffer(gl: WebGL2RenderingContext): WebGLBuffer {
  const b = gl.createBuffer();
  if (!b) throw new GlError('createBuffer failed');
  return b;
}

/** Unit cube centred on the origin, 4 verts per face so normals stay flat. */
function buildCubeGeometry(): { vertices: Float32Array; indices: Uint16Array } {
  const faces: Array<[number[], number[], number[], number[], number[]]> = [
    // [normal, v0, v1, v2, v3]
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
  const push = (
    x: number,
    y: number,
    z: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void => {
    out.push(x, y, z, r, g, b, a);
  };

  if (showGrid && spacing > 0) {
    const n = Math.min(2000, Math.floor(extent / spacing));
    for (let i = -n; i <= n; i++) {
      const p = i * spacing;
      const major = i % 10 === 0;
      const axis = i === 0;
      if (axis) continue; // drawn as a coloured axis below
      // Quiet lines (render/quietGround.ts, DESIGN.md RA-21).
      const [c, a] = major ? GROUND_LINES.major : GROUND_LINES.minor;
      push(-extent, 0, p, c, c, c * 1.06, a);
      push(extent, 0, p, c, c, c * 1.06, a);
      push(p, 0, -extent, c, c, c * 1.06, a);
      push(p, 0, extent, c, c, c * 1.06, a);
    }
    // The two centre lines, as quiet as the rest: the coloured axes are their own switch.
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



















