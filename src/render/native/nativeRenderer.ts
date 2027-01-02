/**
 * The native viewport as a `RenderBackend` (Stage 5, preview; docs/native-app.md).
 *
 * In the native app, with Settings > Native viewport (preview) on, the page
 * keeps everything but the drawing: the engine runs as before - camera,
 * sampling plan, accumulation, exposure, filters, time window - and hands each
 * frame to this backend, which sends it to the app (`framePacket.ts`). The
 * app's renderer (`native/crates/viewport`) draws it with the same WGSL under
 * the page, which turns transparent; the page's canvas gets no context and so
 * shows through.
 *
 * The rows go to the GPU from the core directly when the core built the load
 * (`Dataset.native`): nothing of them passes through the page. A load the page
 * built is packed here as the WebGPU renderer packs it and sent chunk by chunk.
 *
 * Drawn natively so far: the heat (points; binned or splatted as on the web),
 * team colours, the difference (by group or a column), value weights, filters,
 * time window, lifetimes, the slice and the distance cull, a model level's ground, the box
 * replay's figures (placed on the CPU, or by the GPU tracks for large loads: `nativeTracks.ts`) and cubes, their meshes
 * sent a slice a frame as `GpuFigures` writes them, the far-off glyphs the CPU placed, the
 * scene's triangles, the trails and the overlay lines, the objectives' marks and the lines
 * over the finished picture, the zones' discs, spawn marks, ranges, volume contours; the level's
 * water and structures with the heat's occlusion behind them (seal, structure depth, peeled
 * layers); line heat, the wedges and the direction field (their per-row data sent a chunk at a
 * time, `sendRowData`), the rate map; the level's atlas, image levels, the ground's own edges, world
 * tiles and a tiled terrain with its placed objects (`levelMessages.ts`, `nativeTerrain.ts`),
 * surface and volume heat (the world grid built, folded, painted and ray-marched there: `writeWorld`).
 */

import { spinSeconds } from '../spinClock';
import { StallWatch } from './stallWatch';
import type { Dataset } from '../../state/types';
import { levelAtlas, type Level, type ModelLevel } from '../level';
import { packLineStarts, type LineData, type LineSettings } from '../../data/lines';
import type { DirSource } from '../direction';
import { coreDirsRequest, coreLinesRequest } from './coreRows';
import type { WorldTile } from '../../world/tileSet';
import {
  CHUNK_ROWS,
  NATIVE_PLAN_BLOCKS,
  type CapturedFrame,
  type FrameParams,
  type FrameResult,
  type GpuLimits,
  type Renderer,
  type ActiveFilter,
  type MemberCamera,
} from '../types';
import { TEAM_LIGHTNESS, teamPaletteIndex } from '../colors';
import { filterColumnData, packFilterTable, packSignTables, secondTable, signTableWidth } from '../filterTables';
import { UNDER_COLUMN } from '../../cut/under';
import { isPairColumn, PAIR_CORE } from '../../versus/pair';
import { CURVE_LUT_SIZE } from '../../state/curve';
import { GPU_VOLUMES, VOL_M } from '../../volumes/gpu';
import { ZONE_MIN_PX, ZONE_STATE_FLOATS, ZONE_VERTEX_FLOATS } from '../zoneShaders';
import { SPAWN_INSTANCE_FLOATS } from '../spawnMarks';
import { invert4 } from '../volumeContours';
import { ViewshedPlan } from '../../ranges/viewshed';
import { SHELL_FLOATS, shellMesh } from '../../ranges/shells';
import { SHELL_UNIFORM_BYTES } from '../../ranges/shellShaders';
import { FACES, GROUND_UNIFORM_BYTES, MAX_VIEWS, VIEW_FACE } from '../../ranges/viewshedShaders';
import { FRAME_TIME_WRAP, PacketWriter, SECTION, WORLD_RELEASE, coreColumnName, NO_SKIN, nativeMeshId, writeAbilityFx, writeFigures, writeMemberFigures, writeMemberTris, writeFilters, writeFrame, writeGeometry, writeHeatTiles, writePlan, writeSampleBoxes, writeSceneStatic, writeWorldHeat } from './framePacket';
import { KeptTrails } from './keptTrails';
import { watchRect } from './watchRect';
import type { WorldHeatDraw, WorldHeatKind } from '../worldHeat';
import { rawAnswer } from '../../data/native/rawAnswer';
import { AGAIN, frameLost, GoneFlight, WorldFlight } from './packetLoss';
import { INSTANCE_STRIDE, MESH_STRIDE, type FigureMesh } from '../../figures/instances';
import { gpuEvictions, noteDrawn, releaseUndrawn } from '../../figures/meshBudget';
import { symbolAtlas } from '../symbols/atlas';
import { markResident, nextToUpload, playbackStarting, setMeshUploader, uploaded, uploadsWaiting } from '../../figures/residency';
import { askAgain, hasVertices } from '../../figures/meshVertices';
import { poseStore } from '../../figures/poseStore';
import { NativeTracks } from './nativeTracks';
import { FigureSkins } from '../figureSkins';
import { POST_FLOATS, packPostUniforms } from '../post/tacticalPost';
import { NativeTerrain } from './nativeTerrain';
import { LevelArrival } from './levelArrival';
import { NativePlants } from './nativePlants';
import { ATLAS_MIP_LEVELS, LEVEL_DROP, LEVEL_IMAGE, LEVEL_MAP, LEVEL_NONE, imageLevels, imageMessage, indicesMessage, levelSends, levelSurfaceMessage, meshMessage, tilesMessage } from './levelMessages';
import { isRawAtlas, SURFACE_MIP_LEVELS } from '../../data/atlas';
import { levelIndexSets, type LevelIndexSets, type LevelTextureUploader } from '../levelIndices';
import { slabPlan, type SlabSource } from '../levelSlabs';
import { handedOver, handoverKey, notTaken, untilTaken, waitAfter, type HandoverKind } from '../../data/handover';
import { prepareShared, releaseShared, sharedAvailable, takeShared } from '../../data/native/shared';
import { bytesOf, sendMessageParts, type MessageBytes, type PartSender } from './messageParts';
import { RawBodies } from './rawBodies';
import { teamMapOf } from '../../data/teamSides';
import { KEYS_PER_BUFFER } from '../gpuTracks/store';
import { onStageCover, stageCovered } from './stageCover';
import { nativeLabels, nativeLabelsWanted } from './labels/layer';
import { INLINE_BYTES, KeptPoints, RUN_FLOATS, colourRuns, samePoints, splitArray } from './keptArrays';
import { PERSON_STRIDE } from '../peopleThrough';
import { PAGE_LOAD } from '../../data/native/pageLoad';
import { FRAME, FrameChannel, SHOW, channelWanted, type Body } from './frameChannel';

interface Tauri {
  invoke(cmd: string, args?: unknown, options?: unknown): Promise<unknown>;
}

function tauri(): Tauri | null {
  return ((globalThis as unknown as { __TAURI_INTERNALS__?: Tauri }).__TAURI_INTERNALS__ ?? null) as Tauri | null;
}

/** The setting's key; 'on' or 'off' as the person chose (read once, at start); unset: `nativeViewportDefault`. */
export const NATIVE_VIEWPORT_KEY = 'heat3d.nativeViewport';

/**
 * The native viewport's default where the person has not chosen: on in the app on Windows, where every
 * mode the web engine draws is drawn natively and matches its pictures (the parity probe), loads and
 * frames faster, and a GPU error hands over to the web engine by itself; off on Linux until the
 * Wayland glue has run on a real desktop.
 */
export function nativeViewportDefault(): boolean {
  return /Windows/i.test(globalThis.navigator?.userAgent ?? '');
}

/** Whether the native viewport is on by the setting: the person's choice, else the default. */
export function nativeViewportSetting(): boolean {
  try {
    const v = globalThis.localStorage?.getItem(NATIVE_VIEWPORT_KEY);
    if (v === 'on' || v === 'off') return v === 'on';
  } catch {
    // Storage blocked: the default.
  }
  return nativeViewportDefault();
}

/** Whether this page should draw through the native viewport: in the app, with the setting on (or `?backend=native`). */
export function nativeViewportWanted(): boolean {
  if (!tauri()) return false;
  try {
    if (new URLSearchParams(globalThis.location?.search ?? '').get('backend') === 'native') return true;
  } catch {
    // No location: the setting decides.
  }
  return nativeViewportSetting();
}

/** Turns the preview on or off; it applies when the page starts again. */
export function setNativeViewport(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(NATIVE_VIEWPORT_KEY, on ? 'on' : 'off');
  } catch {
    // Storage blocked: the setting does not stick, and the web engine stays.
  }
}

/** The heat's sums in the viewport: build stage, cells a level, leaves, bytes, the last frame's path. */
export interface HeatSums {
  stage: string;
  levels: number[];
  leaves: number;
  cellBytes: number;
  bytes: number;
  buildPeak: number;
  groupBits: number;
  groupsMerged: boolean;
  /** The level the last frame drew from, -1 none. */
  active: number;
  drew: boolean;
  /** Why the last frame drew every row instead ('' when it drew from the sums). */
  why: string;
}

interface Snapshot {
  /** The `setDataset` count the viewport last took (`datasetGen`): rows of an older one say nothing. */
  dataGen?: number;
  /** `viewport_rows` messages the viewport has taken (`sendRowData`). */
  rowsTaken?: number;
  /** The frames' GPU time, smoothed, ms (`gputime.rs`); null before the first reading. */
  gpuMs?: number | null;
  /** The heat passes' GPU time a frame, smoothed, and the last packet's, ms (`gputime.rs`). */
  gpuHeatMs?: number | null;
  gpuHeatLastMs?: number | null;
  /** The heat list: rows it holds, the most the card's limits let it, rounds the last binned frame took. */
  heatList?: { rows: number; max: number; rounds: number };
  /** The load's rows pre-summed into cells (`presum.rs` `Presum::json`): the overview's heat from cells. */
  presum?: HeatSums | null;
  /** The load's line segments summed the same way (`Kind::Lines`): the overview's line heat from cells. */
  linePresum?: HeatSums | null;
  residentRows?: number;
  droppedRows?: number;
  gpuBytes?: number;
  /** The heat's own buffers beside the rows (`Renderer::heat_bytes`): binning grid and list, pre-summed cells. */
  heatBytes?: number;
  /** The units' track stores on the card (`Tracks::bytes`), the last load's held while the next comes among them. */
  tracksBytes?: number;
  levelBytes?: number;
  /** The last level message (its id) the level thread is through with, and whether slabs of the level are still to be shown. */
  levelDone?: number | null;
  levelRevealing?: boolean;
  filtersPending?: boolean;
  /** Heat tiles the last frame wanted still being read or decoded (`heattiles.rs`). */
  tilesPending?: boolean;
  binned?: boolean;
  /** The last packet the viewport drew. */
  lastSeq?: number;
  /** Surface and volume heat (`renderer/world_heat.rs` `world_heat_json`). */
  world?: { ready: boolean | null; folding: boolean; waiting: boolean; shown: boolean; shownSeq: number; swaps: number; publishes: number; bytes: number; barsBytes?: number; maxBinding: number; max3D: number };
  backend?: string;
  adapter?: string;
  /** The viewport can no longer draw (its GPU device lost, its thread stopped): why (`viewport.rs` `mark_lost`). */
  lost?: string;
  /** The video members' own cameras (`video.rs` `members_json`): id, view, fov, ortho, ortho height, size. */
  members?: { id: string; view: number[]; fov: number; ortho: boolean; oh: number; w: number; h: number }[];
}

/**
 * The rows of a load the viewport holds once it has settled it: every planned row on the card or left
 * off it (`Msg::Dropped`, sent after the last chunk). A card that refused chunks settles with fewer on it
 * than planned; until then (or for a snapshot of an older load) null. A forced full card at 100M rows
 * left the load waiting for rows that never came (capacity benchmark 2026-12-14).
 */
export function settledRows(planned: number, datasetGen: number, s: { dataGen?: number; residentRows?: number; droppedRows?: number }): number | null {
  if (planned <= 0 || s.dataGen !== datasetGen) return null;
  const resident = s.residentRows ?? 0;
  return resident + (s.droppedRows ?? 0) >= planned ? Math.min(planned, resident) : null;
}

/** The video members' cameras in a snapshot, each checked (`Renderer.memberCameras`). */
export function snapshotMembers(s: { members?: unknown }): MemberCamera[] {
  if (!Array.isArray(s.members)) return [];
  const out: MemberCamera[] = [];
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  for (const m of s.members.slice(0, 32)) {
    if (!m || typeof m !== 'object') continue;
    const o = m as Record<string, unknown>;
    if (typeof o.id !== 'string' || !/^\d{1,20}$/.test(o.id)) continue;
    if (!Array.isArray(o.view) || o.view.length !== 16 || !o.view.every(num)) continue;
    if (!num(o.fov) || !num(o.oh) || !num(o.w) || !num(o.h) || o.w < 1 || o.h < 1) continue;
    out.push({ id: o.id, view: o.view as number[], fov: o.fov, ortho: o.ortho === true, orthoHeight: o.oh, width: o.w, height: o.h, ...(num(o.detail) && o.detail > 0 ? { detail: o.detail } : {}) });
  }
  return out;
}

/** The scene pass's clear colour, both renderers' (`SCENE_CLEAR`): the post pass tells sky pixels' lines by it. */
const POST_SCENE_CLEAR = [0.086, 0.09, 0.102] as const;
/** Shared buffer ids of captured pictures: far above the core's own (a counter from 1). */
const CAPTURE_SHARED_IDS = 2 ** 48;
/** `sync.rs` MAGIC: the viewport holds its pictures for the page ("SYN1"). */
const SYNC_MAGIC = 0x53594e31;
/** `viewport_rows` kinds. */
const ROW_DIRS = 0;
const ROW_LINES = 1;
/** Bytes of per-row data in one `viewport_rows` message at most. */
const ROW_SLICE_BYTES = 4 * 1024 * 1024;
const LEAST_ROW_SLICE_BYTES = 64 * 1024;
const DATA_SLICE_ROWS = 262_144;
/** Whether two arrays hold the same numbers. */
function sameFloats(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(a[i] !== a[i] && b[i] !== b[i])) return false;
  return true;
}

/** A big kept array as the viewport holds it: the array last sent, its vertex count, its points' key when keyed. */
interface KeptSlot {
  data: Float32Array | null;
  n: number;
  key: { key: string; lo: number; hi: number; count: number } | null;
}

/**
 * Figure mesh bytes sent in one frame at most, as `GpuFigures` writes them; less while playback starts. A megabyte
 * takes the frame's packet a few milliseconds more on its way: a jump in time brings a dozen figures' meshes at once.
 */
const MESH_BYTES_PER_FRAME = 1024 * 1024;
const MESH_BYTES_STARTING = 256 * 1024;
/** Mesh and atlas bytes on their way to the app (`rawBodies.ts`) past which no more mesh slices are sent this frame. */
const MESH_IN_FLIGHT = 4 * MESH_BYTES_PER_FRAME;
/** What a message sent in parts brings, for the line that says it was refused (`data/handover.ts`). */
const PART_KIND: Readonly<Record<string, HandoverKind>> = { viewport_chunk: 'heat', viewport_column: 'heat', viewport_level: 'level' };
/** Unused meshes let go a frame at most (`evictMeshes`). */
const EVICT_PER_FRAME = 4;
/** Pack models' atlas bytes sent in one frame at most (`render/figureSkins.ts`), beside the meshes'. */
const SKIN_BYTES_PER_FRAME = 1024 * 1024;
/** `viewport_mesh` headers of an atlas's slice and of a mesh's atlas (`native/crates/viewport/src/figures.rs`). */
const SKIN_SLICE = 0xfffffffe;
/** In its levels word: the slice is BC7 blocks (`figures.rs` `SKIN_PACKED`). */
const SKIN_PACKED = 0x80;
const MESH_SKIN = 0xfffffffd;
/** And of rows of the poses of figures moved by their own clips (`figures/poseStore.ts`). */
const POSE_SLICE = 0xfffffffc;
/** `viewport_frame` calls failing in a row before the viewport counts as lost (`NativeRenderer.lost`). */
const FRAME_FAILURES_LOST = 30;
/** The last viewport being stopped (`dispose`): the next start waits for it. */
let stopping: Promise<unknown> = Promise.resolve();

function clampU16(v: number): number {
  return v < 0 ? 0 : v > 65535 ? 65535 : (v + 0.5) | 0;
}

export class NativeRenderer implements Renderer, LevelTextureUploader {
  readonly kind = 'native' as const;
  readonly reverseZ = true;
  readonly heatPrecision: 'f16' | 'f32';
  readonly gpuName: string | null;
  readonly gpuLimits: GpuLimits;
  gpuBudgetBytes = 2 * 1024 ** 3;

  /** The GPU tracks (`nativeTracks.ts`): the store sent once, each frame its uniform. */
  /** A tiled terrain's tiles and placed objects, sent as `GpuTerrain`/`GpuBoxes` upload them. */
  private readonly terrain = new NativeTerrain((b) => this.sendLevel(b));
  /** The level's plants and placed models, sent as `GpuPlants` uploads them and planned per frame (`nativePlants.ts`). */
  private readonly plants = new NativePlants((b) => this.sendLevel(b));
  private readonly tracks = new NativeTracks(
    (bytes) => this.raw.send('viewport_tracks', bytes),
    (args) => this.invoke('viewport_core_tracks', args),
    () => Math.floor(this.gpuTracksMaxBytes / 8),
  );

  /** The video members' own cameras, as the viewport's last answer had them. */
  memberCameras(): readonly MemberCamera[] {
    if (this.snap !== this.membersOf) {
      this.membersOf = this.snap;
      this.members = snapshotMembers(this.snap);
    }
    return this.members;
  }
  private membersOf: Snapshot | null = null;
  private members: MemberCamera[] = [];

  /** The keys' x, y, z, t in one binding (8 bytes a key), within half the GPU budget. */
  get gpuTracksMaxBytes(): number {
    return Math.min(KEYS_PER_BUFFER * 8, Math.floor(this.gpuBudgetBytes / 2));
  }

  /** The tracks' pipelines are made when the viewport starts. */
  gpuTracksReady(): boolean {
    return true;
  }

  get gpuTracksBytes(): number {
    return this.tracks.bytes;
  }

  private readonly writer = new PacketWriter();
  /** The trails the viewport keeps (`keptTrails.ts`): the engine fills them, each packet carries what changed. */
  readonly keptTrails = new KeptTrails();
  /** Blocks of the raw samples' boxes the viewport may let go, until a packet with them goes. */
  private readonly samplesGone: number[] = [];
  private seq = 0;

  /**
   * Presents in step with the viewport (`native/crates/viewport/src/sync.rs`): the words it writes
   * (0 the drawn picture waiting to be shown, 2 `SYNC_MAGIC` while it holds pictures for the page),
   * the cameras sent by packet, and the one the page's own layers are placed by now
   * (`displayViewProj`). Null where the window has no shared memory: the layers follow the engine's camera.
   */
  private syncWords: Uint32Array | null = null;
  private readonly sentViews = new Map<number, { viewProj: Float32Array; pose: Float32Array | null }>();
  private shownSeq = 0;
  private display: { viewProj: Float32Array; pose: Float32Array | null } | null = null;

  /** The camera of the picture on screen with this frame (`Engine.project`), null when not in step. */
  get displayViewProj(): Float32Array | null {
    return this.syncWords && this.syncWords[2] === SYNC_MAGIC ? (this.display?.viewProj ?? null) : null;
  }

  /** The yaw, pitch and roll of that picture's camera, null as `displayViewProj`. */
  get displayPose(): Float32Array | null {
    return this.syncWords && this.syncWords[2] === SYNC_MAGIC ? (this.display?.pose ?? null) : null;
  }

  /** A drawn picture the page has not shown yet whose camera it knows: its packet's number, else 0. */
  private syncReady(): number {
    const w = this.syncWords;
    if (!w || w[2] !== SYNC_MAGIC) return 0;
    const ready = w[0];
    return ready > this.shownSeq && this.sentViews.has(ready) ? ready : 0;
  }

  /** This frame's layers placed by picture `seq`, which the viewport shows now. */
  private syncShown(seq: number): void {
    this.shownSeq = seq;
    this.display = this.sentViews.get(seq) ?? this.display;
    for (const k of this.sentViews.keys()) if (k < seq) this.sentViews.delete(k);
  }

  /**
   * After the engine's frame (`Engine.start`): a picture the viewport finished that no packet named
   * this frame is named now, so it is shown with the layers placed by it.
   */
  /** The engine's frame clock (`frameStart`): the time its camera was placed for, sent with the frame. */
  private frameNow = 0;
  frameStart(now: number): void {
    this.frameNow = now;
  }

  endFrame(): void {
    const ready = this.syncReady();
    if (!ready) return;
    this.syncShown(ready);
    void this.sendRaw(SHOW, ready).catch(() => {});
  }

  /** Asks the viewport to present in step with this page (Windows: shared memory); quietly not where it cannot. */
  private async startSync(): Promise<void> {
    if (!sharedAvailable()) return;
    prepareShared();
    // Ids far above the core's own, which count up from 1.
    const id = 2 ** 52 + Math.floor(Math.random() * 2 ** 30);
    try {
      if (!(await this.invoke('viewport_sync', { id }))) return;
      const buf = await takeShared(id, 10_000);
      this.syncWords = new Uint32Array(buf, 0, 4);
    } catch (e) {
      console.warn('native viewport: presents not in step with the page', e);
    }
  }
  private snap: Snapshot = {};
  private dataset: Dataset | null = null;
  // From a random start: a viewport still running from this window's last page must not take a
  // count of ours for one of its own.
  private datasetGen = Math.floor(Math.random() * 2 ** 30);
  /** The last packet sent (`viewport_frame`); a heat read waits until the viewport drew it. */
  private sentSeq = 0;
  /** Pictures taken (`captureFrame`): each one's shared buffer id. */
  private captures = 0;
  /** Rows of the dataset the budget lets onto the GPU, whole chunks. */
  private planned = 0;
  private filterKeys: string[] | null = null;
  private filterGen = 0;
  /** The tables the viewport holds (`frameSignTables`: another choice is another array). */
  private signsSent: [Int8Array | null, Int8Array | null] | null = null;
  private volumeKey = '';
  /** The tactical display's block as last sent (`SECTION.post`), null while off. */
  private postSent: Float32Array | null = null;
  private readonly postBlock = new Float32Array(POST_FLOATS);
  private valuesKey = '';
  private sentColumns = new Set<string>();
  private inFlight = 0;
  /**
   * A packet was not sent: the next one carries every small table again. The kept arrays (the marks
   * over the picture, the overlays, the ranges' mesh, the world grid's edges and fold) are not sent
   * again for it: what the dropped packet would have given the viewport counts as not given
   * (`keptBefore`, put back), so the next packet carries only those. Sending them all again after
   * every drop sent an objective-heavy load's 1.5 MB of marks each time, which made the next packet
   * late too: the viewport fell to 20 frames a second.
   */
  private resend = false;
  /**
   * A packet that was sent did not reach the viewport (`packetLoss.ts`): the next one carries everything the
   * viewport is to hold, as the first one does.
   */
  private startOver = false;
  /** The heat grid's part of the packets under way. */
  private readonly worldFlight = new WorldFlight();
  /** The raw samples' blocks the packets under way let go. */
  private readonly goneFlight = new GoneFlight();
  /** A packet that drew the scene was not sent: the next one draws it (`render`). */
  private sceneOwed = false;
  /**
   * A frame that drew heat was dropped: counted as an upload on its way (`uploadsPending`) until the
   * next packet goes, so the engine draws a whole frame again once it is (`SceneAgain`). The
   * owed scene alone (`sceneOwed`) redraws with the next frame's plan, which is empty when the view
   * has settled - the heat then stayed that of an earlier camera (seen in the parity probe).
   */
  private heatOwed = false;
  private gpuMs: number | null = null;
  /** The card reads BC7 (`bc7` in the viewport's info): figures' atlases go over compressed. */
  private readsBc7 = false;

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    info: string,
    drawsLabels = false,
  ) {
    this.drawsLabels = drawsLabels;
    this.gpuName = info;
    this.heatPrecision = /heat f32/.test(info) ? 'f32' : 'f16';
    this.readsBc7 = /, bc7\)/.test(info);
    // The card's own limits, as the viewport made its device (`texture N, buffer N` in its info).
    const lim = (k: string, def: number) => Number(new RegExp(k + ' (\\d+)').exec(info)?.[1] ?? def);
    this.gpuLimits = { maxTextureSize: lim('texture', 16384), maxBufferBytes: lim('buffer', 2 ** 31 - 4) };
    // A full-page view over the stage (the Library, a dashboard over the whole view): the viewport
    // stops drawing and presenting until it goes (`stageCover.ts`); read-backs are still answered.
    this.unCover = onStageCover((covered) => this.hide(covered));
    if (stageCovered()) this.hide(true);
    this.rectWatch = watchRect(canvas, (r) => (this.canvasRect = r));
  }

  /**
   * The canvas's place on the page, kept by `watchRect`: read in the frame (`getBoundingClientRect` as each packet
   * was written), it made the browser lay out the whole page whenever React had just changed it - 84 ms of one
   * frame as a big level came into the app. Null until first known, then read once in the frame.
   */
  private canvasRect: { left: number; top: number; width: number } | null = null;
  private readonly rectWatch: () => void;

  private readonly unCover: () => void;
  /** Whether the viewport was told to stop drawing (`viewport_hide`): a view covers the stage. */
  hidden = false;

  private hide(hidden: boolean): void {
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    void this.invoke('viewport_hide', { hidden }).catch((e: unknown) => console.warn('native viewport: hide', e));
  }

  /** Starts the app's viewport under this page, or throws why it could not. */
  static async create(canvas: HTMLCanvasElement): Promise<NativeRenderer> {
    const t = tauri();
    if (!t) throw new Error('not in the native app');
    // This page load's id: a viewport left by an earlier load (a reload, a page restored after its
    // renderer died) is made anew, never reused with that load's state (FB12-R1).
    // The last one's end first: overtaken by this start, it would stop the viewport just handed out.
    await stopping;
    const info = (await t.invoke('viewport_start', { page: PAGE_LOAD })) as string;
    document.documentElement.classList.add('native-viewport');
    // Figure meshes go over a slice a frame (`figures/residency.ts`); a viewport still running from
    // this window's last page lets the old ones go first, as their ids start over with the page.
    await t.invoke('viewport_mesh', new Uint8Array(new Uint32Array([0xffffffff, 0, 0, 0]).buffer)).catch(() => {});
    setMeshUploader(true);
    // The viewport grows its pose texture as the store asks (`figures.rs` `pose_slice`), to the card's longest side.
    poseStore.uploader(true, Number(/texture (\d+)/.exec(info)?.[1] ?? 8192));
    const r = new NativeRenderer(canvas, info, nativeLabelsWanted());
    // The frames over the viewport's own channel, off the app's UI thread (`frameChannel.ts`); the
    // commands where it cannot open.
    if (channelWanted()) {
      const url = (await t.invoke('viewport_channel').catch(() => null)) as string | null;
      if (url) r.channel = await FrameChannel.open(url, (cmd, body) => (typeof body === 'number' ? t.invoke(cmd, { seq: body }) : t.invoke(cmd, body)));
      if (url && !r.channel) console.warn('native viewport: its channel did not open; frames go as commands');
    }
    // The labels drawn by the viewport are in every picture with its camera: no need to hold pictures
    // for the page's layers (which tied the viewport's presents to the page's slow frames).
    if (!r.drawsLabels) void r.startSync();
    // A viewport still holding pictures for this window's last page (labels drawn by the page then) presents as drawn again.
    else await t.invoke('viewport_sync', { id: 0 }).catch(() => {});
    return r;
  }

  /**
   * Rows the GPU will hold, as the WebGPU renderer counts them: every chunk that
   * fits the budget, from `setDataset` on, while they are still on their way
   * (`dataPending`). The viewport's own count follows in its snapshots.
   */
  /**
   * The viewport holds the core's rows of a load the core built (`viewport_dataset` by handle), every
   * row even where the page keeps every k-th: the engine plans in those rows (`gpuRange`), as on the web.
   */
  get fullNative(): boolean {
    return !!this.dataset?.native;
  }

  get residentRows(): number {
    // What the card holds once the load is settled (fewer than planned where it refused chunks).
    return settledRows(this.planned, this.datasetGen, this.snap) ?? this.planned;
  }

  get droppedRows(): number {
    return Math.max(this.planned > 0 ? (this.dataset?.native?.rows ?? this.dataset?.count ?? 0) - this.planned : 0, this.snap.droppedRows ?? 0);
  }

  /**
   * No fixed table: the viewport grows its block table to each plan (`renderer.rs`), so a moving frame draws
   * every row at any load and only the card's memory and time limit it (capacity benchmark 2026-12-13: the
   * shared 65,536-block table drew half the rows a moving frame at 400 million). A bound a plan never meets.
   */
  readonly maxPlanBlocks = NATIVE_PLAN_BLOCKS;

  /** Rows still on their way to the GPU. */
  get dataPending(): boolean {
    // Until a snapshot from after this dataset arrives, its rows count as on their way: a
    // `viewport_frame` answers with the snapshot of the last draw, which may predate the
    // dataset and still count the last one's rows (the first exposure then metered part of the load).
    // Per-row data on its way counts too: line heat metered before its segment starts land
    // exposed for points (the line heat's exposure was 17x the web's).
    // Rows the viewport left off (its card full) are settled too: none of them is coming.
    return (this.planned > 0 && settledRows(this.planned, this.datasetGen, this.snap) === null) || this.rowsPending;
  }

  /** Bearings or segment starts sent and not yet taken by the viewport. */
  private get rowsPending(): boolean {
    return this.rowsSending > 0 || (this.snap.rowsTaken ?? 0) < this.rowsSent;
  }

  get gpuBytesUsed(): number {
    return this.snap.gpuBytes ?? 0;
  }

  /**
   * The viewport's own buffers beside the rows, on the card's account with them: the heat's (binning grid, pre-summed
   * cells) and the units' track stores (the last load's held while the next comes among them).
   */
  get heatBytes(): number {
    return (this.snap.heatBytes ?? 0) + (this.snap.tracksBytes ?? 0);
  }

  /** Frame packets written so far and their bytes by section (probes: `tools/probe-capacity.mjs` takes two and subtracts). */
  packetStats(): { packets: number; bytes: Record<string, number> } {
    const bytes: Record<string, number> = {};
    for (const [name, tag] of Object.entries(SECTION)) if (this.writer.sectionBytes[tag] > 0) bytes[name] = this.writer.sectionBytes[tag];
    return { packets: this.writer.packets, bytes };
  }

  get levelBytes(): number {
    return this.snap.levelBytes ?? 0;
  }

  get filtersPending(): boolean {
    return this.snap.filtersPending ?? false;
  }

  /** Heat tiles the last frame wanted that the viewport had not read or uploaded yet. */
  get tilesPending(): boolean {
    return this.snap.tilesPending ?? false;
  }

  /**
   * Filter, split or weight columns, or rows, still on their way to the viewport. The engine
   * draws a fresh frame when this turns false, so a still view takes them in; meanwhile the
   * counters are asked for between frames, as no frame may be sent to carry them back.
   */
  get uploadsPending(): boolean {
    const pending = (this.snap.filtersPending ?? false) || (this.snap.tilesPending ?? false) || this.dataPending;
    if (pending) this.pollSnapshot();
    return pending || this.uploading || this.heatOwed || this.plants.pending || this.plants.edgesPending;
  }

  /** Per-row data sends still running (`sendRowData`), and the messages sent in all. */
  private rowsSending = 0;
  private rowsSent = 0;
  /**
   * Moves as each chunk's bearings or segment starts are taken by the viewport: the heat drawn
   * meanwhile took that chunk's rows as discs or points, so the engine starts the accumulation
   * over (as the web's `chunkDirs` does).
   */
  get dataGeneration(): number {
    return this.snap.rowsTaken ?? 0;
  }

  private polling = false;
  private tileStoreSent = false;

  private pollSnapshot(): void {
    if (this.polling) return;
    this.polling = true;
    setTimeout(() => {
      void this.invoke('viewport_snapshot')
        .then((s) => {
          if (typeof s === 'string' && s) this.snap = JSON.parse(s) as Snapshot;
        })
        .catch(() => {})
        .finally(() => (this.polling = false));
    }, 50);
  }

  /** Whether the last frame was binned (Stage 0's path), for probes. */
  get binned(): boolean {
    return this.snap.binned ?? false;
  }

  /** The engine's name for it: a binned frame's rows cost the same at any sprite size (the sprite cap leaves them). */
  get heatBinned(): boolean {
    return this.binned;
  }

  private invoke(cmd: string, args?: unknown): Promise<unknown> {
    return this.gone ? Promise.reject(new Error(`${cmd}: this viewport is let go`)) : tauri()!.invoke(cmd, args);
  }

  /**
   * Let go (`dispose`): nothing goes to the app any more. The commands name the window and not the viewport, so what an
   * old renderer still tried to send (each refusal is tried again, `untilTaken`) reached the one started in its place:
   * the level once more in small parts over the slow way, its models' slices counted twice, and the whole level's room
   * reserved there for the rest of a message whose beginning had gone to nobody.
   */
  private gone = false;

  /** `untilTaken` for as long as this viewport is there. */
  private untilTaken<T>(what: Parameters<typeof untilTaken>[0], send: (tries: number) => Promise<T> | T, wanted: () => boolean = () => true): Promise<T | undefined> {
    return untilTaken(what, send, () => !this.gone && wanted());
  }

  /** The viewport's own channel (`frameChannel.ts`), null where the commands carry everything. */
  private channel: FrameChannel | null = null;

  /** A frame packet or a held picture's name: over the channel where it is open, else as its command. */
  private sendRaw(cmd: string, body: Body): Promise<unknown> {
    if (this.channel) return this.channel.send(cmd, body);
    return typeof body === 'number' ? this.invoke(cmd, { seq: body }) : this.invoke(cmd, body);
  }

  /**
   * Each packet's way, for probes (`times`): its number, when the page sent it and when the answer
   * came (wall ms, as the app's `wall_ms`), joined there with when the app and the viewport took it.
   */
  private readonly packetTimes = new Map<number, [number, number, number]>();
  private packetSent(bytes: Uint8Array): number {
    const seq = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
    if (this.packetTimes.size < 50_000) this.packetTimes.set(seq, [performance.timeOrigin + performance.now(), 0, bytes.byteLength]);
    return seq;
  }
  private packetAnswered(seq: number): void {
    const t = this.packetTimes.get(seq);
    if (t) t[1] = performance.timeOrigin + performance.now();
  }

  setDataset(dataset: Dataset | null): void {
    this.dataset = dataset;
    this.tracks.reset();
    if (!dataset) {
      this.keptTrails.release();
      this.releaseMeshes();
    }
    const gen = ++this.datasetGen;
    // Per-row data was the old rows'; the engine sends the new ones' after this.
    this.lines = null;
    this.angles = null;
    this.filterKeys = null;
    this.valuesKey = '\u0001';
    this.sentColumns.clear();
    this.snap = { ...this.snap, residentRows: 0, droppedRows: 0 };
    const hasTime = !!(dataset?.time && dataset.lifetime);
    const native = dataset?.native ?? null;
    this.sentBudget = Math.max(0, Math.floor(this.gpuBudgetBytes));
    this.planned = this.planRows(dataset, this.sentBudget);
    const args = {
      handle: native ? native.handle : null,
      rows: native ? native.rows : (dataset?.count ?? 0),
      hasTime,
      budget: Math.max(0, Math.floor(this.gpuBudgetBytes)),
      gen,
    };
    // A core-built load whose sides the page lined up: the core packs the shown teams (`coreTeamMap`), once it has the map.
    const send = native && dataset && teamMapOf(dataset)
      ? import('../../data/native/build').then((m) => m.coreTeamMap(dataset)).then((teamMap) => this.invoke('viewport_dataset', { ...args, teamMap }))
      : this.invoke('viewport_dataset', args);
    // The frames for the new dataset go after it: drawn before it, one would plan the new rows over the old ones.
    this.channel?.barrier(send);
    this.datasetSent = send
      .then(() => {
        if (dataset && !native && gen === this.datasetGen) void this.sendPageChunks(dataset, gen);
      })
      .catch((e: unknown) => console.warn('native viewport: dataset', e));
  }

  /** Rows of `dataset` the viewport holds within `budget` bytes: whole chunks while it lasts, as the viewport takes them. */
  private planRows(dataset: Dataset | null, budget: number): number {
    const native = dataset?.native ?? null;
    const rows = native ? native.rows : (dataset?.count ?? 0);
    const perRow = dataset?.time && dataset.lifetime ? 12 : 8;
    const sizes = native ? native.chunks.map((c) => c.rows) : Array.from({ length: Math.ceil(rows / CHUNK_ROWS) }, (_, i) => Math.min(CHUNK_ROWS, rows - i * CHUNK_ROWS));
    let left = budget;
    let planned = 0;
    for (const n of sizes) {
      if (n * perRow > left) continue;
      left -= n * perRow;
      planned += n;
    }
    return planned;
  }

  /** The budget the viewport was last told (`viewport_dataset`, `viewport_budget`). */
  private sentBudget = -1;

  /**
   * See `Renderer.shrinkToBudget`: a budget lower than the viewport was told goes to it, which gives
   * back whole chunks from the last until its rows fit (`Renderer::shrink_to`); a higher one only
   * lets chunks still on their way land. Called by the engine's budget timer, between frames.
   */
  shrinkToBudget(): boolean {
    const budget = Math.max(0, Math.floor(this.gpuBudgetBytes));
    if (!this.dataset || this.sentBudget < 0 || budget === this.sentBudget) return false;
    const lower = budget < this.sentBudget;
    this.sentBudget = budget;
    void this.invoke('viewport_budget', { bytes: budget }).catch(() => {});
    if (!lower) return false;
    const planned = Math.min(this.planned, this.planRows(this.dataset, budget));
    if (planned === this.planned) return false;
    this.planned = planned;
    return true;
  }

  /** The last `viewport_dataset`: per-row data for it goes after it. */
  private datasetSent: Promise<unknown> = Promise.resolve();

  /** A load the page built: packed as `WebgpuRenderer.flushDataUpload` packs it, sent a chunk at a time. */
  private async sendPageChunks(ds: Dataset, gen: number): Promise<void> {
    const hasTime = !!(ds.time && ds.lifetime);
    const chunks = Math.ceil(ds.count / CHUNK_ROWS);
    for (let ci = 0; ci < chunks; ci++) {
      const here = () => gen === this.datasetGen;
      if (!here()) return;
      const bytes = await this.untilTaken({ key: `chunk ${ci}`, kind: 'heat', bytes: Math.min(CHUNK_ROWS, ds.count - ci * CHUNK_ROWS) * (hasTime ? 12 : 8) }, () => this.packPageChunk(ds, ci, hasTime), here);
      if (!bytes || !here()) return;
      await this.sendParts('viewport_chunk', bytes, here);
    }
  }

  /** One chunk of a load the page built, as the viewport takes it. */
  private async packPageChunk(ds: Dataset, ci: number, hasTime: boolean): Promise<Uint8Array> {
    const start = ci * CHUNK_ROWS;
    const rows = Math.min(CHUNK_ROWS, ds.count - start);
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];
    for (let s = start; s < start + rows; s += DATA_SLICE_ROWS) {
      const e = Math.min(start + rows, s + DATA_SLICE_ROWS);
      for (let i = s; i < e; i++) {
        const x = ds.px[i];
        const y = ds.py[i];
        const z = ds.pz[i];
        if (x < mn[0]) mn[0] = x;
        if (x > mx[0]) mx[0] = x;
        if (y < mn[1]) mn[1] = y;
        if (y > mx[1]) mx[1] = y;
        if (z < mn[2]) mn[2] = z;
        if (z > mx[2]) mx[2] = z;
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    const size = [0, 1, 2].map((k) => Math.max(1e-6, mx[k] - mn[k]));
    const head = 16;
    const bytes = new ArrayBuffer(head * 4 + rows * 8 + (hasTime ? rows * 4 : 0));
    const hu = new Uint32Array(bytes, 0, head);
    const hf = new Float32Array(bytes, 0, head);
    let timeMin = 0;
    let timeScale = 1;
    let lifeScale = 1;
    let invTime = 0;
    let invLife = 0;
    if (hasTime) {
      timeMin = ds.time![start];
      const span = Math.max(1e-6, ds.time![start + rows - 1] - timeMin);
      const lifeCap = Math.max(1e-6, ds.maxLifetimeGap);
      timeScale = span / 65535;
      lifeScale = lifeCap / 65534;
      invTime = 65535 / span;
      invLife = 65534 / lifeCap;
    }
    hu[0] = ci;
    hu[1] = start;
    hu[2] = rows;
    hu[3] = hasTime ? 1 : 0;
    hf.set([mn[0], mn[1], mn[2], size[0], size[1], size[2], timeMin, timeScale, lifeScale], 4);
    const pos = new Uint32Array(bytes, head * 4, rows * 2);
    const times = hasTime ? new Uint32Array(bytes, head * 4 + rows * 8, rows) : null;
    const sx = 65535 / size[0];
    const sy = 65535 / size[1];
    const sz = 65535 / size[2];
    for (let s = 0; s < rows; s += DATA_SLICE_ROWS) {
      const e = Math.min(rows, s + DATA_SLICE_ROWS);
      for (let i = s; i < e; i++) {
        const r = start + i;
        pos[i * 2] = clampU16((ds.px[r] - mn[0]) * sx) | (clampU16((ds.py[r] - mn[1]) * sy) << 16);
        pos[i * 2 + 1] = clampU16((ds.pz[r] - mn[2]) * sz) | ((ds.teamId ? ds.teamId[r] : 0) << 16);
        if (times) {
          const life = ds.lifetime![r];
          const l = life < 0 ? 65535 : Math.min(65534, clampU16(life * invLife));
          times[i] = clampU16((ds.time![r] - timeMin) * invTime) | (l << 16);
        }
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    return new Uint8Array(bytes);
  }

  /** Not from 0: a page loaded anew meets a viewport that still names the page before's last level message. */
  private partId = (Math.random() * 0x7fffffff) >>> 0;

  /** How large messages go (`messageParts.ts`): the IPC, or shared memory where the app has it. */
  private readonly parts: PartSender = {
    invoke: (cmd, args) => this.invoke(cmd, args),
    shared: sharedAvailable() ? { prepare: prepareShared, take: takeShared, release: releaseShared } : null,
    sharedWorks: null,
    warn: (msg, e) => console.warn(msg, e),
    drop: (id) => void tauri()?.invoke('viewport_upload_done', { id, cmd: 'drop' }).catch(() => {}),
    refused: (e, tries, at) => {
      if (this.gone) return Promise.resolve();
      notTaken(`${at.cmd} ${at.id}`, { kind: PART_KIND[at.cmd] ?? 'heat', count: 0, bytes: at.bytes, sent: at.sent, tries }, e);
      return new Promise((r) => setTimeout(r, waitAfter(tries)));
    },
    over: (at) => handedOver(`${at.cmd} ${at.id}`),
  };

  /** Figure meshes, their atlases and the tracks' store: in shared memory from a size up (`rawBodies.ts`). */
  private readonly raw = new RawBodies(this.parts);

  /**
   * A large message in parts (`loader::Parts`, `messageParts.ts`): one after the other, while `go`
   * holds. A 10k-match load's 40 MB chunk in one IPC body held the model worker back 15 s, and a
   * 200 MB level in 4 MB IPC parts froze the page for tens of seconds: from 1 MB up they go in
   * shared memory where the app has it.
   */
  private sendParts(cmd: string, bytes: MessageBytes, go: () => boolean = () => true): Promise<void> {
    return this.sendPartsAs(this.nextPartId(), cmd, bytes, go);
  }

  private nextPartId(): number {
    return (this.partId = (this.partId + 1) >>> 0);
  }

  private sendPartsAs(id: number, cmd: string, bytes: MessageBytes, go: () => boolean): Promise<void> {
    return sendMessageParts(this.parts, cmd, id, bytes, () => !this.gone && go());
  }

  /** A load the page built has its filter columns here: each chunk's rows of each filter's column. */
  private sendPageColumns(filters: readonly ActiveFilter[]): void {
    const ds = this.dataset;
    if (!ds) return;
    for (const f of filters) {
      // The core reads its own data's columns; the under ground and two groups set against each other are worked out here.
      const pair = isPairColumn(f.column);
      if (ds.native && f.column !== UNDER_COLUMN && !pair) continue;
      // Not worked out yet: asked again once it is (the rule is set anew then).
      if (pair && !filterColumnData(ds, f.column)) continue;
      const name = coreColumnName(f.column);
      if (this.sentColumns.has(name)) continue;
      // The core keeps one pair (`add_column`): the one before is sent again when it is wanted again.
      if (pair) for (const n of this.sentColumns) if (n.startsWith(PAIR_CORE)) this.sentColumns.delete(n);
      this.sentColumns.add(name);
      const src = filterColumnData(ds, f.column);
      const chunks = Math.ceil(ds.count / CHUNK_ROWS);
      for (let ci = 0; ci < chunks; ci++) {
        const start = ci * CHUNK_ROWS;
        const rows = Math.min(CHUNK_ROWS, ds.count - start);
        const nameBytes = new TextEncoder().encode(name);
        const nameWords = Math.ceil(nameBytes.length / 4);
        const head = new Uint32Array(3 + nameWords);
        head[0] = ci;
        head[1] = src ? rows : 0;
        head[2] = nameBytes.length;
        new Uint8Array(head.buffer, 12, nameBytes.length).set(nameBytes);
        const here = () => this.dataset === ds;
        // An f32 column's rows go into the parts as they lie, no copy of them made first.
        const f32 = () => (src instanceof Float32Array ? src.subarray(start, start + rows) : Float32Array.from({ length: rows }, (_, i) => src![start + i]));
        void this.untilTaken({ key: `column ${name} ${ci}`, kind: 'heat', bytes: rows * 4 }, () => (src ? [bytesOf(head), bytesOf(f32())] : bytesOf(head)), here).then((body) => body && this.sendParts('viewport_column', body, here));
      }
    }
  }

  /** The routes line heat draws (`setLines`), and the rows' bearings the wedges turn by (`setDirections`). */
  private lines: LineData | null = null;
  private angles: Uint8Array | null = null;
  /** Bumped by each `setLines`/`setDirections`, so an older send stops between chunks. */
  private rowDataSeq = [0, 0];
  /** Per kind, the sends one after the other: a core build answered late must not land after a newer send's drop. */
  private rowChain: Promise<void>[] = [Promise.resolve(), Promise.resolve()];
  /** What the routes and bearings were made with, for the core to make them over every row (`sendCoreRows`). */
  private lineSettings: LineSettings | null = null;
  private dirsFrom: { source: DirSource; by?: Record<string, DirSource> } | null = null;
  /** The core's last answer per kind (`viewport_core_rows`), for probes. */
  coreRows: [unknown, unknown] = [null, null];

  setLines(lines: LineData | null, settings?: LineSettings): void {
    const ds = this.dataset;
    this.lines = lines && ds && lines.flags.length === ds.count ? lines : null;
    this.lineSettings = settings ?? null;
    void this.sendRowData(ROW_LINES);
  }

  setDirections(angles: Uint8Array | null, from?: { source: DirSource; by?: Record<string, DirSource> }): void {
    const ds = this.dataset;
    this.angles = angles && ds && angles.length === ds.count ? angles : null;
    this.dirsFrom = from ?? null;
    void this.sendRowData(ROW_DIRS);
  }

  /**
   * The viewport's chunks as the page's rows: a load the page built in `CHUNK_ROWS` pieces; one
   * the core built only where the page holds every row (`pageStep` 1), by the core's chunks. Null
   * where the page's rows index nothing there (as `fullNative` on the web).
   */
  private chunkRows(): { start: number; rows: number }[] | null {
    const ds = this.dataset;
    if (!ds) return null;
    const native = ds.native ?? null;
    if (native) return native.pageStep === 1 && native.rows === ds.count ? native.chunks.map((c) => ({ start: c.start, rows: c.rows })) : null;
    return Array.from({ length: Math.ceil(ds.count / CHUNK_ROWS) }, (_, i) => ({ start: i * CHUNK_ROWS, rows: Math.min(CHUNK_ROWS, ds.count - i * CHUNK_ROWS) }));
  }

  /**
   * One kind of per-row data to the viewport (`viewport_rows`), a chunk at a time in slices of
   * `ROW_SLICE_BYTES` (a whole chunk's segment starts in one message took WebView2's browser
   * process down): a 12-word header (kind, dataset count, chunk, bytes, the chunk's total, the
   * offset, the line box's min and size), then the bytes. A chunk of `u32::MAX` drops every
   * chunk's of that kind first.
   */
  private async sendRowData(kind: number): Promise<void> {
    const seq = ++this.rowDataSeq[kind];
    const gen = this.datasetGen;
    const lines = this.lines;
    const box = lines ? [...lines.min, ...lines.size] : [0, 0, 0, 1, 1, 1];
    // Counted from the call on: the exposure waits for these rows (`dataPending`).
    this.rowsSending++;
    const send = (chunk: number, data: Uint8Array | null, total = 0, offset = 0) => {
      const n = data ? data.byteLength : 0;
      const buf = new ArrayBuffer(48 + n);
      const h = new Uint32Array(buf, 0, 6);
      h[0] = kind;
      h[1] = gen >>> 0;
      h[2] = chunk >>> 0;
      h[3] = n;
      h[4] = total;
      h[5] = offset;
      new Float32Array(buf, 24, 6).set(box);
      if (data) new Uint8Array(buf, 48, n).set(data);
      return this.invoke('viewport_rows', new Uint8Array(buf)).then(() => this.rowsSent++);
    };
    const run = this.rowChain[kind].then(async () => {
      await this.datasetSent;
      await this.sendRowChunks(kind, seq, gen, send);
    });
    this.rowChain[kind] = run.catch(() => {});
    try {
      await run;
    } finally {
      this.rowsSending--;
    }
  }

  /**
   * A core load the page keeps every k-th row of: the core makes the routes or bearings over
   * every row from the page's settings and hands them to the viewport inside the app
   * (`viewport_core_rows`, `heat3d_core::rowmodes`), the values the page would make holding them
   * all. The viewport counts it as one message once all its chunks are in.
   */
  private async sendCoreRows(kind: number, seq: number, gen: number): Promise<void> {
    const ds = this.dataset;
    const native = ds?.native;
    if (!ds || !native || native.pageStep <= 1 || seq !== this.rowDataSeq[kind] || gen !== this.datasetGen) return;
    let req: object | null = null;
    if (kind === ROW_LINES && this.lines && this.lineSettings) req = { lines: coreLinesRequest(ds, this.lineSettings) };
    if (kind === ROW_DIRS && this.angles && this.dirsFrom) req = { dirs: coreDirsRequest(ds, this.dirsFrom.source, this.dirsFrom.by) };
    if (!req) return;
    try {
      this.coreRows[kind] = await this.invoke('viewport_core_rows', { handle: native.handle, gen: gen >>> 0, kind, ...req });
      this.rowsSent++;
    } catch (e) {
      // The core could not make them: those rows draw as points (or discs), as before.
      console.warn('native viewport: core rows', e);
    }
  }

  private async sendRowChunks(
    kind: number,
    seq: number,
    gen: number,
    send: (chunk: number, data: Uint8Array | null, total?: number, offset?: number) => Promise<unknown>,
  ): Promise<void> {
    const ds = this.dataset;
    const lines = this.lines;
    const angles = this.angles;
    const wanted = () => seq === this.rowDataSeq[kind] && gen === this.datasetGen;
    const key = handoverKey('rows');
    await this.untilTaken({ key, kind: 'heat', bytes: 0 }, () => send(0xffffffff, null), wanted);
    const chunks = this.chunkRows();
    if (!chunks) return this.sendCoreRows(kind, seq, gen);
    if (!ds || (kind === ROW_LINES ? !lines : !angles)) return;
    for (let ci = 0; ci < chunks.length; ci++) {
      if (!wanted()) return;
      const { start, rows } = chunks[ci];
      const data = await this.untilTaken(
        { key, kind: 'heat', bytes: rows * (kind === ROW_LINES ? 4 : 1) },
        () => {
          if (kind === ROW_LINES) return new Uint8Array(packLineStarts(ds, lines!, start, rows, 3).buffer);
          // `chunkDirs`: a byte a row, 255 (no bearing) past the rows to the word.
          const dirs = new Uint8Array((Math.max(4, rows) + 3) & ~3).fill(255);
          dirs.set(angles!.subarray(start, start + rows));
          return dirs;
        },
        wanted,
      );
      if (!data) return;
      for (let at = 0; at < data.byteLength; ) {
        if (!wanted()) return;
        const n = await this.untilTaken(
          { key, kind: 'heat', bytes: data.byteLength },
          async (tries) => {
            const size = Math.min(data.byteLength - at, Math.max(LEAST_ROW_SLICE_BYTES, ROW_SLICE_BYTES >> (2 * tries)));
            await send(ci, data.subarray(at, at + size), data.byteLength, at);
            return size;
          },
          wanted,
        );
        if (!n) return;
        at += n;
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  }

  /** Bumped per level, so an atlas or map that decodes late is not sent for the next one. */
  private levelToken = 0;
  /** Bumped per new set of the level's textures (`setLevelTextures`), so a slower older set is not sent over it. */
  private textureToken = 0;
  /** The level's messages, one after the other (parts of two would interleave and a late one overtake). */
  private levelChain: Promise<void> = Promise.resolve();

  private sendLevel(bytes: MessageBytes): void {
    const token = this.levelToken;
    // The word that lets the old level go is always sent; what belongs to a level only while it is the one shown.
    const none = bytes instanceof Uint8Array && bytes.byteLength === 4;
    const go = () => none || token === this.levelToken;
    const id = this.nextPartId();
    this.arrival.sending();
    this.levelChain = this.levelChain
      .then(() => this.sendPartsAs(id, 'viewport_level', bytes, go))
      .then(() => this.arrival.sent(go() ? id : null))
      .catch((e: unknown) => {
        this.arrival.sent(null);
        console.warn('native viewport: level', e);
      });
  }

  /** What of the level is still on its way to the picture (`levelArrival.ts`). */
  private readonly arrival = new LevelArrival();

  /**
   * The level (or textures, a new simplification, placed shapes) sent and not in the viewport's picture yet. The engine
   * draws the scene once more when this turns false: a view that stood still drew its last scene before the level was
   * there, and showed none until the camera moved.
   */
  get levelPending(): boolean {
    const pending = this.arrival.pending(this.snap, performance.now());
    if (pending) this.pollSnapshot();
    return pending;
  }

  /** A big level is shown a slab per scene drawn: scenes wanted meanwhile. */
  get levelRevealing(): boolean {
    return this.snap.levelRevealing ?? false;
  }

  setLevel(level: Level | null): void {
    const token = ++this.levelToken;
    // Its atlas not sent over newer textures put on it meanwhile (`setLevelTextures`).
    const textures = this.textureToken;
    const stale = () => token !== this.levelToken || textures !== this.textureToken;
    this.rangeLevel = level && level.kind === 'model' && level.indices.length > 0 ? level : null;
    this.sendLevel(new Uint8Array(new Uint32Array([LEVEL_NONE]).buffer));
    // Its plants and placed models (the viewport let the old ones go with the level), sent over the next frames.
    this.plants.setLevel(level?.kind === 'model' ? (level.plants ?? null) : null);
    if (!level) return;
    if (level.kind === 'image') {
      // The map's picture (`setLevel`'s map texture), one level, as the web copies it.
      void imageLevels(level.bitmap, 1, stale)
        .then((img) => {
          if (img && !stale()) this.sendLevel(imageMessage(LEVEL_MAP, 0, img.width, img.height, img.levels));
        })
        .catch((e: unknown) => console.warn('native viewport: map', e));
      return;
    }
    // The ground, the structures (faces and edges), the water, the UVs and tiles: the viewport
    // draws them, seals the structures' depth and peels their layers for the heat's occlusion.
    // The atlas goes without them too: a level of placed kinds only draws them from it (`levelSends`).
    const sends = levelSends(level);
    if (sends.mesh) this.sendLevelMesh(level, levelIndexSets(level), false);
    // The level's own UVs or a placed kind's shapes (their images packed into the same atlas: `levelAtlas`).
    const atlas = sends.atlas;
    if (atlas) {
      // `loadAtlas`: decoded, its mip levels by the browser's scaler, sent once whole.
      // As large as the card takes (`atlasCeiling` made it so): not the browser's 8192.
      void imageLevels(atlas, ATLAS_MIP_LEVELS, stale, true, this.gpuLimits.maxTextureSize)
        .then((img) => {
          if (img && !stale()) this.sendLevel(imageMessage(LEVEL_IMAGE, 0, img.width, img.height, img.levels));
        })
        .catch(() => {
          // An atlas that will not decode costs the texture, not the level.
        });
      // Its surface atlas (normal, roughness, metal), raw: its levels as they are.
      void levelSurfaceMessage(level.surface, SURFACE_MIP_LEVELS, stale, this.gpuLimits.maxTextureSize)
        .then((m) => {
          if (m) this.sendLevel(m);
        })
        .catch(() => {
          // A surface atlas that will not read leaves the level drawn without its maps.
        });
    }
  }

  /**
   * A new simplification of the loaded level (`LevelIndexUploader`): only its index sets go over,
   * in parts, after the level's other messages; the viewport puts them in place of the old ones,
   * keeping the vertices and the atlas (`settleLevelIndices`).
   */
  setLevelIndices(sets: LevelIndexSets): void {
    const level = this.rangeLevel;
    // The viewport cuts a big level into slabs from the whole of it (`LevelMesh::into_slabs`): a new
    // simplification of one, or one that makes it big, goes over as the level again, texture kept.
    if (level?.kind === 'model' && (this.levelSlabbed || slabPlan(nativeSource(level, sets)))) {
      this.sendLevelMesh(level, sets, true);
      return;
    }
    this.sendLevel(indicesMessage(sets));
  }

  /** The level's placed structures with others of them hidden (`plantHides.ts`): written into the buffers held. */
  setLevelPlants(plants: ModelLevel['plants']): void {
    this.plants.retile(plants);
  }

  /** Whether the viewport holds the level in slabs (levelSlabs.ts), as it was last sent. */
  private levelSlabbed = false;

  /** The level's mesh with these index sets (`LEVEL_MESH`), the texture kept when it is the same level again. */
  /**
   * The level drawn with other textures (`LevelTextureUploader`): the tiles' new places, then the new atlas, which the
   * viewport puts on the meshes together (`LEVEL_TILES`), then the surface atlas. The level stays drawn meanwhile.
   */
  setLevelTextures(level: ModelLevel): void {
    const atlas = levelAtlas(level);
    if (!atlas || (level.indices.length === 0 && !level.plants)) return this.setLevel(level);
    // Not after another level, nor over newer textures of this one (the level's own messages still on their way stay).
    const level0 = this.levelToken;
    const textures = ++this.textureToken;
    const stale = () => level0 !== this.levelToken || textures !== this.textureToken;
    if (level.indices.length > 0) this.rangeLevel = level;
    this.plants.retile(level.plants);
    void imageLevels(atlas, ATLAS_MIP_LEVELS, stale, true, this.gpuLimits.maxTextureSize)
      .then(async (img) => {
        if (!img || stale()) return;
        this.sendLevel(tilesMessage(level.tileRects, !!level.surface && isRawAtlas(level.surface), level.plants?.tileRects));
        this.sendLevel(imageMessage(LEVEL_IMAGE, 0, img.width, img.height, img.levels));
        const m = await levelSurfaceMessage(level.surface, SURFACE_MIP_LEVELS, stale, this.gpuLimits.maxTextureSize);
        if (m) this.sendLevel(m);
      })
      .catch(() => {
        // An atlas that will not decode leaves the level drawn as it was.
      });
  }

  private sendLevelMesh(level: ModelLevel, sets: LevelIndexSets, keepTexture: boolean): void {
    const src = nativeSource(level, sets);
    this.levelSlabbed = slabPlan(src) !== null;
    this.sendLevel(meshMessage(0, { ...src, structureGlass: sets.glass, bounds: null }, keepTexture));
  }

  /** The world tiles sent (`setWorldTiles`): by the tile set's id, the viewport's mesh id and the tile. */
  private readonly tileMeshes = new Map<string, { id: number; tile: WorldTile }>();
  private nextTileId = 1;

  /**
   * The streamed world tiles, as `setWorldTiles` takes them: a tile never changes in place, so the
   * ones gone (or replaced) are dropped by id and the new ones sent, each a mesh and, once its
   * levels are scaled (each from its full size, `uploadTileImage`), its image.
   */
  setWorldTiles(tiles: WorldTile[]): void {
    const want = new Map(tiles.map((t) => [t.id, t]));
    // Told after the new ones are sent: the viewport draws an old tile until those over its ground are made.
    const gone: number[] = [];
    for (const [key, held] of this.tileMeshes) {
      if (want.get(key) === held.tile) continue;
      this.tileMeshes.delete(key);
      gone.push(held.id);
    }
    for (const tile of tiles) {
      if (this.tileMeshes.has(tile.id)) continue;
      const id = this.nextTileId;
      // 0 is the level, 0xffffffff every tile.
      this.nextTileId = this.nextTileId >= 0xfffffffe ? 1 : this.nextTileId + 1;
      this.tileMeshes.set(tile.id, { id, tile });
      this.sendLevel(meshMessage(id, { ...tile, uvTiles: null, tileRects: null }));
      if (tile.image && tile.uvs) {
        const stale = () => this.tileMeshes.get(tile.id)?.tile !== tile;
        void imageLevels(tile.image, Infinity, stale, false)
          .then((img) => {
            if (img && !stale()) this.sendLevel(imageMessage(LEVEL_IMAGE, id, img.width, img.height, img.levels));
          })
          .catch(() => {
            // The tile stays untextured, as on the web when its image will not copy.
          });
      }
    }
    for (const id of gone) this.sendLevel(new Uint8Array(new Uint32Array([LEVEL_DROP, id]).buffer));
  }

  prepareFilters(filters: ActiveFilter[]): ActiveFilter[] {
    // The viewport stages them itself: the old ones are drawn until every chunk has the new ones' columns.
    return filters;
  }

  /**
   * Why the viewport can no longer draw, or null: its own word (a lost GPU device, its thread
   * gone), or `viewport_frame` failing frame after frame. The engine then hands everything to
   * the web engine (`Engine.recoverRenderer`), and this renderer sends nothing more.
   */
  get lost(): string | null {
    return this.snap.lost ?? this.failed;
  }

  /** Frames sent while nothing is drawn (`stallWatch.ts`): a viewport that stopped without a word. */
  private readonly stall = new StallWatch();
  /** `viewport_frame` calls in a row that failed or found no viewport, and the last one's error. */
  private failures = 0;
  private failed: string | null = null;

  private frameAnswered(seq: number, s: unknown, err: unknown): void {
    this.samplesGone.push(...this.goneFlight.answered(seq, frameLost(s)));
    if (frameLost(s)) this.packetLost(seq);
    else this.worldFlight.arrived(seq);
    // The viewport is there: only the packet was not.
    if (s === AGAIN) return;
    if (typeof s === 'string' && s) {
      this.failures = 0;
      // `{}`: there, and still at its first frame. The counters stay as they are; one that never draws is the stall watch's.
      if (s === '{}') return;
      this.snap = JSON.parse(s) as Snapshot;
      this.stall.answered(this.snap.lastSeq, this.sentSeq);
      return;
    }
    this.failures++;
    // About half a second of frames: one call failing is a hiccup, a run of them a viewport gone.
    if (this.failures >= FRAME_FAILURES_LOST && !this.failed) this.failed = `viewport_frame failed ${this.failures} times in a row${err ? `: ${err instanceof Error ? err.message : String(err)}` : ' (no viewport)'}`;
  }

  /** Test hook (`Engine.simulateDeviceLoss`; the app takes it only with HEAT3D_VIEWPORT_TEST=1): the viewport's GPU device destroyed. */
  simulateDeviceLoss(kind: 'device' | 'panic' = 'device'): void {
    void this.invoke('viewport_test_lose', { kind }).catch((e: unknown) => console.warn('native viewport: test hook', e));
  }

  render(params: FrameParams): FrameResult {
    // Stalled for good: lost, and the web engine takes over (FB12-R1).
    if (!this.failed) {
      const why = this.stall.stalled(performance.now(), this.hidden);
      if (why) {
        this.failed = why;
        console.warn(`native viewport: ${why}; the web engine takes over`);
      }
    }
    // Lost: nothing more goes to it (the engine swaps the renderer before the next frame).
    if (this.lost) return { gpuMs: null };
    // A frame that drew the scene was dropped (too many in flight): the next one draws it, or the
    // viewport would composite the old scene until the view next changes. A composite-only frame's
    // plan is empty and its blend keeps the heat as it is, so drawing it does not change the heat.
    const p = this.sceneOwed && params.compositeOnly ? { ...params, compositeOnly: false } : params;
    const w = this.writer;
    w.begin(++this.seq);
    const first = this.seq === 1 || this.startOver;
    this.startOver = false;
    // The picture the viewport finished since the last frame: shown with this packet, the page's
    // layers placed by its camera in this same frame (`displayViewProj`).
    const show = this.syncReady();
    if (show) {
      w.open(SECTION.show);
      w.word(show);
      w.close();
    }
    const all = first || this.resend;
    this.resend = false;
    // A viewport made again holds no trails.
    if (first) this.keptTrails.reset();
    // What the viewport holds of the kept arrays before this packet: put back if it is not sent.
    const keptBefore = { top: { ...this.topSent }, overlays: { ...this.overlaySent }, rangeMesh: this.rangeMeshSent, sceneStatic: this.sceneStaticSent };
    const r = (this.canvasRect ??= this.canvas.getBoundingClientRect());
    const dpr = p.width / Math.max(1, r.width);
    w.open(SECTION.frame);
    // The spinning parts' clock as `pushSceneUniform` has it: seconds, wrapped before float32 loses the fraction.
    writeFrame(w, p, p.heat.teamPalette ?? teamPaletteIndex(), Math.round(r.left * dpr), Math.round(r.top * dpr), spinSeconds(), this.frameNow);
    w.close();
    w.open(SECTION.plan);
    writePlan(w, p.plan, NATIVE_PLAN_BLOCKS);
    w.close();
    // The figures: meshes a slice a frame (as `GpuFigures` writes them), the frame's instances here.
    this.pumpMeshes();
    // The video members' own figures (`memberFigures`): their meshes kept and sent as the host's are.
    const members = p.memberFigures?.length ? p.memberFigures : null;
    if ((p.figureBatches && p.figureBatches.length) || members) {
      this.meshFrame++;
      for (const b of p.figureBatches ?? []) if (b.count > 0) this.meshFor(b.mesh);
      for (const m of members ?? []) for (const b of m.batches) if (b.count > 0) this.meshFor(b.mesh);
      if (p.figureBatches?.length) {
        w.open(SECTION.figures);
        writeFigures(w, p.figureBatches, (id) => this.meshes.has(id), (b) => this.skins.get(b.skin)?.id ?? NO_SKIN);
        w.close();
      }
      if (members) writeMemberFigures(w, members, p.symbols, (id) => this.meshes.has(id), (b) => this.skins.get(b.skin)?.id ?? NO_SKIN);
      this.evictMeshes();
    }
    // The video members' own scene triangles (`memberEffects.ts`): their fires and hit marks from their cameras.
    if (p.memberTris?.length) writeMemberTris(w, p.memberTris);
    if (p.people?.count) {
      w.open(SECTION.people);
      w.word(p.people.count);
      w.floats(p.people.data, p.people.count * PERSON_STRIDE);
      w.close();
    }
    if (p.gpuTracks) {
      if (!p.figureBatches?.length) this.meshFrame++;
      this.tracks.write(w, p, (m) => this.meshFor(m), all);
      if (!p.figureBatches?.length) this.evictMeshes();
    }
    // A tiled terrain's ground and objects: what arrived sent first, then the frame's nodes and cells.
    this.terrain.prepare(p);
    this.terrain.write(w, p, SECTION.terrain);
    // The level's plants and placed models: their trees a slice a frame, then the frame's draws.
    this.plants.prepare();
    this.plants.write(w, p, SECTION.plants);
    // Heat from tiles: the viewport reads them from the core by the pyramid's key (told of the store once).
    if (p.heatTiles && p.heatTiles.tiles.length > 0 && (!p.heat.rate || p.heatTiles.rate)) {
      if (!this.tileStoreSent) {
        this.tileStoreSent = true;
        void this.invoke('viewport_heat_tiles').catch((e: unknown) => console.warn('native viewport: heat tiles', e));
      }
      writeHeatTiles(w, p.heatTiles, p.heatTiles.rate ? -1 : TEAM_LIGHTNESS, p.cut?.data);
    }
    if (p.sampleBoxes) {
      // A viewport made again holds none of them.
      if (this.seq === 1) {
        this.samplesGone.length = 0;
        p.sampleBoxes.lost();
      } else if (first) p.sampleBoxes.again();
      this.samplesGone.push(...p.sampleBoxes.takeGone());
      writeSampleBoxes(w, p.sampleBoxes, this.samplesGone);
    }
    if (p.cubes && p.cubeCount > 0) {
      w.open(SECTION.cubes);
      w.word(p.cubeCount);
      w.reserveFloats(p.cubeCount * 8).set(p.cubes.subarray(0, p.cubeCount * 8));
      w.close();
    }
    // The far-off glyphs the CPU placed, once the atlas is over (it is made once, on the page).
    const glyphs = p.symbols?.cpu && p.symbols.cpu.count > 0 ? p.symbols : null;
    // The GPU tracks' glyph run draws with the same atlas.
    if ((glyphs || (p.symbols && p.gpuTracks)) && !this.atlasSent) {
      const pixels = symbolAtlas();
      if (pixels) {
        this.atlasSent = true;
        void this.invoke('viewport_glyphs', pixels).catch((e: unknown) => console.warn('native viewport: glyph atlas', e));
      }
    }
    if (glyphs && this.atlasSent) {
      const g = glyphs.cpu!;
      w.open(SECTION.symbols);
      w.float(glyphs.style);
      w.float(glyphs.mode);
      w.float(glyphs.ticks ? 1 : 0);
      w.reserveFloats(64).set(glyphs.sides.subarray(0, 64));
      w.word(g.count);
      w.reserveFloats(g.count * INSTANCE_STRIDE).set(g.data.subarray(0, g.count * INSTANCE_STRIDE));
      w.close();
    }
    this.writeTop(p, first);
    this.writeOverlays(p, first);
    writeAbilityFx(w, p.abilityFx);
    this.writeRanges(p, first);
    if (first) this.sceneStaticSent = -1;
    if (p.sceneStatic) this.sceneStaticSent = writeSceneStatic(w, p.sceneStatic, this.sceneStaticSent);
    const tris = p.sceneTris && p.sceneTriVertCount > 0 ? p.sceneTriVertCount : 0;
    const trails = p.trailVerts && p.trailVertCount > 0 ? p.trailVertCount : 0;
    const overlay = p.overlayVerts && p.overlayVertCount > 0 ? p.overlayVertCount : 0;
    if (tris + trails + overlay > 0) {
      w.open(SECTION.geometry);
      for (const [data, n] of [[p.sceneTris, tris], [p.trailVerts, trails], [p.overlayVerts, overlay]] as const) {
        w.word(n);
        if (n > 0) writeGeometry(w, data!, n);
      }
      w.close();
    }
    if (p.keptTrails) {
      w.open(SECTION.trails);
      p.keptTrails.write(w);
      w.close();
    }
    if (p.colorLutDirty || all) {
      w.open(SECTION.colorLut);
      w.bytes(p.colorLut);
      w.close();
    }
    if ((p.curveLutDirty || all) && p.curveLut.length === CURVE_LUT_SIZE) {
      w.open(SECTION.curveLut);
      w.floats(p.curveLut);
      w.close();
    }
    const splitSign = secondTable(p);
    if (all || p.teamSign !== this.signsSent?.[0] || splitSign !== this.signsSent[1]) {
      this.signsSent = [p.teamSign, splitSign];
      w.open(SECTION.signs);
      w.floats(packSignTables(p.teamSign, splitSign, signTableWidth(p.teamSign, splitSign)));
      w.close();
    }
    const keys = p.filters.map((f) => f.key);
    if (all || !this.filterKeys || keys.length !== this.filterKeys.length || keys.some((k, i) => k !== this.filterKeys![i])) {
      this.filterKeys = keys;
      this.sendPageColumns(p.filters);
      w.open(SECTION.filters);
      writeFilters(w, p.filters, packFilterTable(p.filters), ++this.filterGen);
      w.close();
    }
    // The split's and the weight's columns: read per row from the chunks' own columns, as filters are.
    const split = p.splitMode === 0 ? '' : (p.splitColumn ?? '');
    const weight = p.weightColumn ?? '';
    const valuesKey = `${split}\u0000${weight}`;
    if (valuesKey !== this.valuesKey || all) {
      this.valuesKey = valuesKey;
      const cols = [split, weight].filter(Boolean).map((c) => ({ column: c }) as ActiveFilter);
      this.sendPageColumns(cols);
      w.open(SECTION.values);
      w.string(split ? coreColumnName(split) : '');
      w.string(weight ? coreColumnName(weight) : '');
      w.close();
    }
    const vol = p.volumes ?? null;
    const volKey = vol ? vol.key : '';
    if (volKey !== this.volumeKey || all) {
      this.volumeKey = volKey;
      w.open(SECTION.volumes);
      w.floats(vol ? vol.block : new Float32Array(GPU_VOLUMES.floats));
      w.close();
    }
    // The tactical display's screen pass: its block for the render size, when it changes.
    const post = p.post ?? null;
    if (post) packPostUniforms(p, post, p.width, p.height, POST_SCENE_CLEAR, this.postBlock);
    const postChanged = post ? !this.postSent || this.postSent.some((v, i) => v !== this.postBlock[i]) : this.postSent !== null;
    if (postChanged || all) {
      this.postSent = post ? this.postBlock.slice() : null;
      w.open(SECTION.post);
      if (post) {
        w.floats(new Float32Array([1, post.quality]));
        w.floats(this.postBlock);
      } else w.floats(new Float32Array([0]));
      w.close();
    }
    // The grid's edges and fold count as sent only once their packet goes (`worldSent`).
    const world = this.writeWorld(p, first);
    // One packet in flight at most past the first few: a page that outruns the app would only queue frames.
    if (this.inFlight < 3) {
      this.worldSent(world);
      this.worldFlight.add(this.seq, world);
      p.keptTrails?.sent();
      for (const d of p.sampleBoxes?.draws ?? []) p.sampleBoxes!.took(d.block);
      this.goneFlight.add(this.seq, this.samplesGone);
      this.samplesGone.length = 0;
      this.inFlight++;
      this.sentSeq = this.seq;
      this.stall.sent(performance.now(), this.hidden);
      if (this.syncWords) {
        this.sentViews.set(this.seq, { viewProj: Float32Array.from(p.viewProj), pose: p.cameraPose ? Float32Array.from(p.cameraPose) : null });
        if (show) this.syncShown(show);
      }
      this.sceneOwed = false;
      this.heatOwed = false;
      // Sent once the page's layers have laid out this frame (`afterLayers`): their labels go with it,
      // placed by the viewport with this packet's camera. A microtask sends it where no engine frame follows.
      this.packetOwed = true;
      if (!this.labelsOn) this.sendPacket();
      else queueMicrotask(() => this.sendPacket());
    } else {
      this.resend = true;
      this.startOver ||= first;
      this.topSent = keptBefore.top;
      this.overlaySent = keptBefore.overlays;
      this.rangeMeshSent = keptBefore.rangeMesh;
      this.sceneStaticSent = keptBefore.sceneStatic;
      if (!p.compositeOnly) {
        this.sceneOwed = true;
        this.heatOwed = true;
      }
      // Rows the grid was to take go with the next packet: the planner has moved past them.
      if (world.draw) this.worldOwed = { plan: world.plan, reset: world.reset, publish: world.publish };
    }
    return { gpuMs: null };
  }

  /** The packet `render` wrote waits for the page's layers (`afterLayers`). */
  private packetOwed = false;
  /** The page's in-world labels are drawn by the viewport (`labels/layer.ts`). */
  readonly drawsLabels: boolean;
  private get labelsOn(): boolean {
    return this.drawsLabels && nativeLabels.on;
  }

  /** Sends the packet `render` wrote, with the labels' section. */
  private sendPacket(): void {
    if (!this.packetOwed) return;
    this.packetOwed = false;
    const w = this.writer;
    if (this.labelsOn) nativeLabels.write(w);
    const t0 = performance.now();
    const bytes = this.channel ? this.channel.copyOut(w.view()) : w.view().slice();
    const seq = this.packetSent(bytes);
    void this.sendRaw(FRAME, bytes)
      .then((s) => {
        this.packetAnswered(seq);
        this.frameAnswered(seq, s, null);
        this.gpuMs = performance.now() - t0;
      })
      .catch((e: unknown) => this.frameAnswered(seq, null, e))
      .finally(() => this.inFlight--);
  }

  /**
   * After the page's layers laid out the engine's frame: the frame's packet goes with their labels;
   * with no packet this frame, labels that changed go alone (the viewport draws its last picture again under them).
   */
  afterLayers(): void {
    if (this.packetOwed) return this.sendPacket();
    if (!this.labelsOn || this.lost || this.inFlight >= 3) return;
    const w = this.writer;
    w.begin(++this.seq);
    if (!nativeLabels.write(w)) return;
    this.inFlight++;
    const t0 = performance.now();
    const bytes = this.channel ? this.channel.copyOut(w.view()) : w.view().slice();
    const seq = this.packetSent(bytes);
    void this.sendRaw(FRAME, bytes)
      .then((s) => {
        this.packetAnswered(seq);
        this.frameAnswered(seq, s, null);
        this.gpuMs = performance.now() - t0;
      })
      .catch((e: unknown) => this.frameAnswered(seq, null, e))
      .finally(() => this.inFlight--);
  }

  // ------------------------------------------------------------ surface and volume heat

  /** The grid's key the viewport was last told of, the id it knows it by, and whether it has the grid's edges. */
  private worldGridKey = '';
  private worldGridId = 0;
  private worldEdgesSent = false;
  /** The fold weights the viewport has (`WorldHeatDraw.fold`, by identity). */
  private worldFoldSent: WorldHeatDraw['fold'] | null = null;
  /** A dropped packet's rows, reset and publish, carried to the next one sent. */
  private worldOwed: { plan: WorldHeatDraw['plan']; reset: boolean; publish: boolean } | null = null;
  /** The last packet that asked for a fold; the fold counts as under way until the viewport drew it. */
  private worldPublishSeq = 0;
  private worldReleaseOwed = false;
  /**
   * The exposure is metered once the field of the first publish of new settings is shown
   * (`worldMeterAt` in the engine, by `worldHeatSwaps`). The viewport's own count of fields shown
   * arrives a frame or more late, and one finished meanwhile would meter an older field: the count
   * given instead goes up when the viewport shows the field of that publish's packet (`shownSeq`).
   */
  private worldWasReady = false;
  private worldMeterWanted = false;
  /** The grid and fold of the last field published (`WorldHeatFrames`' own test for `firstReady`). */
  private worldMeterKey = '';
  private worldMeterFold: WorldHeatDraw['fold'] | null = null;
  private worldMeterSeq: number | null = null;
  private worldShownCount = 0;
  /** The last packet that let the grid go: a field the viewport said it showed before it drew that one is gone. */
  private worldReleaseSeq = 0;

  /** The `worldHeat` section when this frame has surface or volume heat (or the grid is to go); what it carried. */
  private writeWorld(p: FrameParams, all: boolean): { draw: WorldHeatDraw | null; edges: boolean; release: boolean; plan: WorldHeatDraw['plan']; reset: boolean; publish: boolean } {
    const d = p.mode !== 'team' ? (p.worldHeat ?? null) : null;
    const w = this.writer;
    if (!d) {
      this.worldOwed = null;
      this.worldWasReady = false;
      this.worldMeterKey = '';
      const release = this.worldReleaseOwed;
      if (release) {
        w.open(SECTION.worldHeat);
        w.word(WORLD_RELEASE);
        w.close();
      }
      return { draw: null, edges: false, release, plan: [], reset: false, publish: false };
    }
    // Asked for again before the release went: the grid stays.
    this.worldReleaseOwed = false;
    // The first field of these settings (`WorldFrame.firstReady`): metered once its packet's field is shown.
    // A small match's is built and published in one step, ready before and after: its grid says it is another one.
    if (d.ready && (!this.worldWasReady || (d.publish && (d.gridKey !== this.worldMeterKey || d.fold !== this.worldMeterFold)))) this.worldMeterWanted = true;
    if (d.publish) {
      this.worldMeterKey = d.gridKey;
      this.worldMeterFold = d.fold;
    }
    this.worldWasReady = d.ready;
    if (d.gridKey !== this.worldGridKey) {
      this.worldGridKey = d.gridKey;
      this.worldGridId = (this.worldGridId + 1) >>> 0;
      this.worldEdgesSent = false;
    }
    let { plan, reset, publish } = d;
    const owed = this.worldOwed;
    if (owed) {
      // A reset since starts over: the rows owed went into sums it clears.
      if (!reset) {
        plan = owed.plan.concat(plan);
        reset = owed.reset;
      }
      publish ||= owed.publish;
    }
    const edges = all || !this.worldEdgesSent;
    const fold = all || this.worldFoldSent !== d.fold;
    // The cloud from heat bricks: the viewport reads them from the core (told of its stores once).
    if (d.bricks && !this.tileStoreSent) {
      this.tileStoreSent = true;
      void this.invoke('viewport_heat_tiles').catch((e: unknown) => console.warn('native viewport: heat bricks', e));
    }
    writeWorldHeat(w, d, { gridId: this.worldGridId, edges, fold, noLevel: !p.level, plan, reset, publish }, NATIVE_PLAN_BLOCKS);
    if (d.bricks) this.worldBricksSent = d.bricks.version;
    return { draw: d, edges, release: false, plan, reset, publish };
  }

  /** Packet `seq` never reached the viewport: what it alone carried goes with the next one, which draws the scene and its heat. */
  private packetLost(seq: number): void {
    this.startOver = true;
    this.sceneOwed = true;
    this.heatOwed = true;
    nativeLabels.startOver();
    const c = this.worldFlight.lost(seq);
    if (!c) return;
    if (c.release && !this.worldGridKey) this.worldReleaseOwed = true;
    const owed = this.worldOwed;
    if (c.release || owed?.reset) return;
    this.worldOwed = { plan: owed ? c.plan.concat(owed.plan) : c.plan, reset: c.reset, publish: c.publish || !!owed?.publish };
  }

  /** The packet carrying `writeWorld`'s section went: the viewport has what it carried. */
  private worldSent(s: ReturnType<NativeRenderer['writeWorld']>): void {
    if (s.release) {
      this.worldReleaseSeq = this.seq;
      this.worldReleaseOwed = false;
      this.worldGridKey = '';
      this.worldFoldSent = null;
      this.worldEdgesSent = false;
    }
    if (!s.draw) return;
    this.worldOwed = null;
    if (s.edges) this.worldEdgesSent = true;
    this.worldFoldSent = s.draw.fold;
    if (s.publish) {
      this.worldPublishSeq = this.seq;
      if (this.worldMeterWanted) this.worldMeterSeq = this.seq;
      this.worldMeterWanted = false;
    }
  }

  /** The limits the world grid is sized within: the viewport's device (2048 a side, 128 MB a binding until it says). */
  get worldHeatLimits(): { maxBinding: number; max3D: number } {
    const w = this.snap.world;
    return { maxBinding: w?.maxBinding ?? 128 * 1024 * 1024, max3D: w?.max3D ?? 2048 };
  }

  /** The viewport makes its pipelines when it starts (`world_heat.rs`): true once they are there. */
  worldHeatPrepare(_kind: WorldHeatKind, _lines: boolean, _stamp: boolean): boolean {
    const ready = this.snap.world?.ready;
    if (ready === undefined || ready === null) this.pollSnapshot();
    return ready === true;
  }

  /** Surface and volume heat switched off: the grid's memory goes back (with the next packet). */
  releaseWorldHeat(): void {
    this.worldReleaseOwed = true;
    this.worldOwed = null;
  }

  /** A fold asked for and not yet drawn, or under way in the viewport. */
  get worldHeatFolding(): boolean {
    const w = this.snap.world;
    const pending = (this.snap.lastSeq ?? 0) < this.worldPublishSeq || !!w?.folding || !!w?.waiting;
    if (pending) this.pollSnapshot();
    return pending;
  }

  /** The cloud from heat bricks: the viewport lays its sums itself, from the core's octree (`WorldHeatDraw.bricks`). */
  get worldHeatUpload(): boolean {
    return true;
  }

  get worldHeatLaysBricks(): boolean {
    return true;
  }

  /** The brick set last sent: the page keeps no sums of its own for it. */
  get worldHeatUploaded(): number {
    return this.worldBricksSent;
  }

  private worldBricksSent = 0;

  /** Whether a paint or cloud field is shown (the engine keeps the sprites until one is). */
  get worldHeatShown(): boolean {
    return !!this.snap.world?.shown && (this.snap.lastSeq ?? 0) >= this.worldReleaseSeq;
  }

  /** Fields shown, as far as the exposure needs them (see `worldMeterSeq`). */
  get worldHeatSwaps(): number {
    const shown = this.snap.world?.shownSeq ?? 0;
    if (this.worldMeterSeq !== null && shown >= this.worldMeterSeq) {
      this.worldShownCount++;
      this.worldMeterSeq = null;
    }
    return this.worldShownCount;
  }

  get worldHeatBytes(): number {
    return this.snap.world?.bytes ?? 0;
  }

  /** The bars' list and meter on the card (`WorldHeat::bars_bytes`), for their room (`barsMaxFor`). */
  get worldBarsBytes(): number {
    return this.snap.world?.barsBytes ?? 0;
  }

  /** The heat's sums (`presum.rs`): the overview drawn from cells instead of rows, and why not. */
  get heatSums(): HeatSums | null {
    return this.snap.presum ?? null;
  }

  /** The line heat's sums: the overview's lines drawn from cells instead of segments, and why not. */
  get heatLineSums(): HeatSums | null {
    return this.snap.linePresum ?? null;
  }

  /** The heat list's size against the card's limits (`renderer.rs`, `list_rows_for`). */
  get heatList(): { rows: number; max: number; rounds: number } | null {
    return this.snap.heatList ?? null;
  }

  // ------------------------------------------------------------ marks over the picture

  /**
   * What the viewport holds of the kept arrays (`topStatic` by version, `topTris`/`groundTris` by identity, then by
   * their points' key (`keptArrays.ts`), the objectives' lines under the units by content: the engine makes them
   * anew each frame, mostly the same).
   */
  private topSent: { version: number; tris: KeptSlot; ground: KeptSlot; under: Float32Array | null } = {
    version: -1,
    tris: { data: null, n: 0, key: null },
    ground: { data: null, n: 0, key: null },
    under: null,
  };
  /** The points of the big kept arrays the viewport keeps, by key. */
  private readonly keptPoints = new KeptPoints();

  /** The version of `FrameParams.sceneStatic` the viewport holds. */
  private sceneStaticSent = -1;

  /** The `top` section, when anything in it is drawn; the kept arrays only when new to the viewport. */
  private writeTop(p: FrameParams, all: boolean): void {
    const top = p.topVerts && p.topVertCount ? p.topVertCount : 0;
    const st = p.topStatic && p.topStatic.count ? p.topStatic : null;
    const tris = p.topTris && p.topTriCount ? p.topTriCount : 0;
    const ground = p.groundTris && p.groundTriCount ? p.groundTriCount : 0;
    const under = p.objectivesUnder ?? null;
    if (!top && !st && !tris && !ground && !under) return;
    if (all) {
      this.topSent = { version: -1, tris: { data: null, n: 0, key: null }, ground: { data: null, n: 0, key: null }, under: null };
      this.keptPoints.reset();
    }
    const s = this.topSent;
    const w = this.writer;
    const floats = (data: Float32Array, n: number) => w.reserveFloats(n * 7).set(data.subarray(0, n * 7));
    w.open(SECTION.top);
    w.word(top);
    if (top) floats(p.topVerts!, top);
    w.word(st ? st.version >>> 0 : 0);
    w.word(st ? st.count : 0);
    const stNew = !!st && st.version !== s.version;
    w.word(stNew ? 1 : 0);
    if (stNew) {
      floats(st.data, st.count);
      s.version = st.version;
    }
    // The big arrays: what each is now (inline, or its points' key and colours), then the points still on their way.
    const triRef = this.keptRef(s.tris, p.topTris ?? null, tris, s.ground);
    const groundRef = this.keptRef(s.ground, p.groundTris ?? null, ground, s.tris);
    const cache = this.keptPoints.take();
    w.word(cache.clear ? 1 : 0);
    w.word(cache.drops.length);
    for (const [lo, hi] of cache.drops) {
      w.word(lo);
      w.word(hi);
    }
    w.word(cache.parts.length);
    for (const part of cache.parts) {
      const n = part.xyz.length / 3;
      w.word(part.lo);
      w.word(part.hi);
      w.word(part.total);
      w.word(part.first);
      w.word(n);
      w.reserveFloats(n * 3).set(part.xyz);
    }
    for (const [ref, n, data] of [[triRef, tris, p.topTris], [groundRef, ground, p.groundTris]] as const) {
      w.word(n);
      w.word(ref === 'keep' ? 0 : ref === 'inline' ? 1 : 2);
      if (ref === 'inline') floats(data!, n);
      else if (ref !== 'keep') {
        w.word(ref.lo);
        w.word(ref.hi);
        w.word(ref.runs.length / RUN_FLOATS);
        w.reserveFloats(ref.runs.length).set(ref.runs);
      }
    }
    const ul = under && under.lines && under.lineCount ? under.lineCount : 0;
    // The same lines as the viewport holds: "as before" (2) instead of them again; the same points in other colours
    // (a zone's owner): their colours only (3). A battle's objectives are tens of thousands of points; sent every
    // frame they were megabytes a frame through the app's calls.
    const lines = ul ? under!.lines!.subarray(0, ul * 7) : null;
    const same = !!lines && !!s.under && sameFloats(s.under, lines);
    const recolour = !!lines && !same && !!s.under && s.under.length === lines.length && samePoints(s.under, lines, ul);
    w.word(under ? (same ? 2 : recolour ? 3 : 1) : 0);
    w.word(same ? 0 : ul);
    if (recolour) {
      const runs = colourRuns(lines!, ul);
      w.word(runs.length / RUN_FLOATS);
      w.reserveFloats(runs.length).set(runs);
      s.under = lines!.slice();
    } else if (ul && !same) {
      floats(under!.lines!, ul);
      s.under = lines!.slice();
    } else if (!ul) s.under = null;
    w.close();
  }

  /**
   * How a big kept array goes this frame: as the viewport holds it (`keep`), whole (`inline`, small ones), or as its
   * points' key and colour runs, the points queued once (`keptArrays.ts`).
   */
  private keptRef(slot: KeptSlot, data: Float32Array | null, n: number, other: KeptSlot): 'keep' | 'inline' | { lo: number; hi: number; runs: Float32Array } {
    if (!n || !data) return 'keep';
    if (slot.data === data && slot.n === n) return 'keep';
    const prev = slot.data;
    const prevKey = slot.key;
    slot.data = data;
    slot.n = n;
    slot.key = null;
    if (n * 7 * 4 <= INLINE_BYTES) return 'inline';
    // The same points as before in other colours (a zone's owner, the side colours of another battle): the colours only.
    if (prev && prevKey && prevKey.count === n && samePoints(prev, data, n)) {
      slot.key = prevKey;
      return { lo: prevKey.lo, hi: prevKey.hi, runs: colourRuns(data, n) };
    }
    const split = splitArray(data, n);
    if (!split) return 'inline';
    slot.key = { key: split.key, lo: split.lo, hi: split.hi, count: n };
    const inUse = new Set<string>([split.key]);
    if (other.key) inUse.add(other.key.key);
    this.keptPoints.want(split, inUse);
    return { lo: split.lo, hi: split.hi, runs: split.runs };
  }

  /** The kept overlay arrays the viewport holds, by identity. */
  private overlaySent: { zones: Float32Array | null; spawns: Float32Array | null } = { zones: null, spawns: null };
  private readonly invView = new Float32Array(16);

  /** The `overlays` section (`SECTION.overlays`), when any of the three is drawn. */
  private writeOverlays(p: FrameParams, all: boolean): void {
    const z = p.objectiveZones && p.objectiveZones.count ? p.objectiveZones : null;
    const sp = p.spawnMarks && p.spawnMarks.count ? p.spawnMarks : null;
    // As the web engine: the contours only where there is a level to cut.
    const c = p.volumeContours && p.level ? p.volumeContours : null;
    if (all) this.overlaySent = { zones: null, spawns: null };
    if (!z && !sp && !c) return;
    const s = this.overlaySent;
    const w = this.writer;
    const dpr = globalThis.devicePixelRatio || 1;
    w.open(SECTION.overlays);
    w.word(z ? 1 : 0);
    if (z) {
      w.word(z.ground ? 1 : 0);
      w.floats([z.xray, ZONE_MIN_PX * dpr]);
      w.word(z.count);
      w.word(z.state.length / ZONE_STATE_FLOATS);
      w.floats(z.state);
      const fresh = s.zones !== z.verts;
      w.word(fresh ? 1 : 0);
      if (fresh) {
        w.floats(z.verts.subarray(0, z.count * ZONE_VERTEX_FLOATS));
        s.zones = z.verts;
      }
    }
    w.word(sp ? sp.count : 0);
    if (sp) {
      w.word(sp.lines ? 1 : 0);
      w.floats([dpr]);
      const fresh = s.spawns !== sp.data;
      w.word(fresh ? 1 : 0);
      if (fresh) {
        w.floats(sp.data.subarray(0, sp.count * SPAWN_INSTANCE_FLOATS));
        s.spawns = sp.data;
      }
    }
    w.word(c ? 1 : 0);
    if (c) {
      // Only what the volumes there are take of the block, which holds many.
      const b = c.block;
      const l = c.layout;
      w.word(c.count);
      w.word(c.points);
      w.floats(b.subarray(0, VOL_M + c.count * 12));
      w.floats(b.subarray(l.info, l.info + c.count * 4));
      w.floats(b.subarray(l.poly, l.poly + c.points * 2));
      w.floats(c.colors.subarray(0, c.count * 4));
      w.floats(invert4(p.viewProj, this.invView));
    }
    w.close();
  }

  /** The units' views the viewport holds (`ViewshedPlan`, as `GpuRanges` keeps it), and the level they are taken from. */
  private readonly rangePlan = new ViewshedPlan();
  private rangeLevel: Level | null = null;
  private rangeMesh: { data: Float32Array; sphere: number; cone: number } | null = null;
  private rangeMeshSent = false;
  private readonly rangeViews = new Float32Array(MAX_VIEWS * 6 * 4);

  /** Faces of the units' views still to take: the engine draws on until they are. */
  get rangesPending(): boolean {
    return this.rangePlan.pending;
  }

  /** The `ranges` section (`SECTION.ranges`): what `GpuRanges.takeViews` and `prepare` hand the GPU. */
  private writeRanges(p: FrameParams, all: boolean): void {
    if (all) this.rangeMeshSent = false;
    const r = p.ranges;
    if (!r) return;
    const o = p.origin;
    // Faces only from a model level the viewport holds, as the web engine takes them from its level mesh.
    const level = p.level?.kind === 'model' ? this.rangeLevel : null;
    const todo = level && (r.los || r.ground) ? this.rangePlan.plan(r.views, level, r.facesPerFrame) : [];
    const views = this.rangePlan.uniforms(r.views, o, this.rangeViews);
    const mesh = (this.rangeMesh ??= shellMesh());
    const w = this.writer;
    w.open(SECTION.ranges);
    w.word(r.count);
    w.word(r.coneStart);
    w.word(mesh.sphere);
    w.word(mesh.cone);
    w.word(this.rangeMeshSent ? 0 : 1);
    if (!this.rangeMeshSent) {
      w.word(mesh.data.length);
      w.floats(mesh.data);
      this.rangeMeshSent = true;
    }
    const s = new Float32Array(SHELL_UNIFORM_BYTES / 4);
    s.set(p.viewProjRel, 0);
    s.set([p.cameraPos[0] - o[0], p.cameraPos[1] - o[1], p.cameraPos[2] - o[2], r.opacity], 16);
    s.set([r.faces ? 1 : 0, r.lines ? 1 : 0, r.los ? 1 : 0, 0], 20);
    s.set(views, 24);
    s.set([VIEW_FACE, r.bias, 0, 0], 24 + MAX_VIEWS * 24);
    w.floats(s);
    if (r.count) w.floats(r.shells.subarray(0, r.count * SHELL_FLOATS));
    let n = 0;
    const g = new Float32Array(GROUND_UNIFORM_BYTES / 4);
    if (r.ground) {
      g.set(p.viewProj, 0);
      r.views.forEach((v, i) => {
        if (!v) return;
        n = i + 1;
        g.set([v.band[0], v.band[1], v.band[2], r.opacity], 20 + MAX_VIEWS * 24 + 4 + i * 4);
        g.set([v.colour[0], v.colour[1], v.colour[2], 1], 20 + MAX_VIEWS * 24 + 4 + MAX_VIEWS * 4 + i * 4);
        if (v.cone) g.set([v.cone.fwd[0], v.cone.fwd[1], v.cone.fwd[2], v.cone.tanH], 20 + MAX_VIEWS * 24 + 4 + MAX_VIEWS * 8 + i * 4);
      });
      g.set([o[0], o[1], o[2], n], 16);
      g.set(views, 20);
      g.set([VIEW_FACE, r.bias, 0, 0], 20 + MAX_VIEWS * 24);
    }
    w.word(n > 0 ? 1 : 0);
    if (n > 0) w.floats(g);
    w.word(todo.length);
    for (const layer of todo) {
      const v = r.views[Math.floor(layer / 6)]!;
      const [a, rt, up] = FACES[layer % 6];
      const near = Math.max(1e-3, v.far * 1e-5);
      w.word(layer);
      w.floats([v.eye[0], v.eye[1], v.eye[2], v.far, a[0], a[1], a[2], near, rt[0], rt[1], rt[2], 0, up[0], up[1], up[2], 0]);
    }
    w.close();
  }

  // ------------------------------------------------------------ figure meshes

  /** Meshes the viewport has whole, by id, with the frame each was last drawn in. */
  private readonly meshes = new Map<number, { mesh: FigureMesh; used: number }>();
  /** Meshes part way over, by id: how many bytes are sent. */
  private readonly meshPartial = new Map<number, { mesh: FigureMesh; at: number }>();
  private meshFrame = 0;
  /** Refusals of a slice in a row, and when the next is tried. */
  private meshTries = 0;
  private meshWait = -Infinity;
  /** The glyph atlas went over (`viewport_glyphs`); it is the same for the page's life. */
  private atlasSent = false;
  private meshBytes = 0;
  private meshBudget = MESH_BYTES_PER_FRAME;
  /** Pack models' atlases in the viewport (ids of its own), and the atlas each mesh there was last told to draw with. */
  private nextSkin = 1;
  private readonly skins = new FigureSkins<{ id: number; w: number; h: number; levels: number; packed: boolean; surface?: { id: number; w: number; h: number } }>(
    {
      packs: () => this.readsBc7,
      create: (w, h, levels, surf, packed) => ({ id: this.nextSkin++, w, h, levels, packed, ...(surf ? { surface: { id: this.nextSkin++, w: surf.w, h: surf.h } } : {}) }),
      write: (t, level, y, rows, data, layer) => {
        // A surface atlas's slices name the atlas it belongs to in the levels word (`figures.rs` `skin_slice`).
        const s = layer === 1 && t.surface ? t.surface : null;
        const buf = new ArrayBuffer(32 + data.byteLength);
        new Uint32Array(buf, 0, 8).set([SKIN_SLICE, s ? s.id : t.id, s ? s.w : t.w, s ? s.h : t.h, t.levels | (t.packed ? SKIN_PACKED : 0) | (s ? t.id << 8 : 0), level, y, rows]);
        new Uint8Array(buf, 32).set(data);
        void this.untilTaken({ key: handoverKey('atlas'), kind: 'models', bytes: data.byteLength }, () => this.raw.send('viewport_mesh', new Uint8Array(buf)));
      },
      destroy: (t) => {
        for (const id of t.surface ? [t.surface.id, t.id] : [t.id]) void this.raw.send('viewport_mesh', new Uint8Array(new Uint32Array([SKIN_SLICE, id, 0, 0, 0, 0, 0, 0]).buffer)).catch(() => {});
      },
    },
    SKIN_BYTES_PER_FRAME,
  );
  private readonly meshSkin = new Map<number, number>();

  /**
   * Whether `mesh` is whole in the viewport; if not, sends what this frame's budget allows of it. `drawn`: the frame
   * draws it (its atlas, if it has one, asked for and kept; not for a mesh only sent ahead).
   */
  private meshFor(mesh: FigureMesh, drawn = true): boolean {
    if (drawn) noteDrawn(mesh);
    if (drawn && mesh.skin) this.skinFor(mesh);
    const m = this.meshes.get(mesh.id);
    if (m) {
      m.used = this.meshFrame;
      return true;
    }
    if (!hasVertices(mesh)) {
      askAgain(mesh);
      return false;
    }
    let u = this.meshPartial.get(mesh.id);
    if (!u) {
      if (this.meshBytes >= this.meshBudget) return false;
      u = { mesh, at: 0 };
      this.meshPartial.set(mesh.id, u);
    }
    return this.sendMesh(u);
  }

  /** Tells the viewport which atlas a drawn mesh draws with, once it is whole there (none until then, or after it went). */
  private skinFor(mesh: FigureMesh): void {
    const id = this.skins.get(mesh.skin)?.id ?? 0;
    if ((this.meshSkin.get(mesh.id) ?? 0) === id) return;
    if (id) this.meshSkin.set(mesh.id, id);
    else this.meshSkin.delete(mesh.id);
    void this.raw.send('viewport_mesh', new Uint8Array(new Uint32Array([MESH_SKIN, nativeMeshId(mesh.id), id, 0]).buffer)).catch(() => {});
  }

  /** One slice of a mesh (`viewport_mesh`: id, vertices, total bytes, offset, then the bytes). */
  private sendMesh(u: { mesh: FigureMesh; at: number }): boolean {
    const d = u.mesh.data;
    const room = u.mesh.whole ? d.byteLength : this.meshBudget - this.meshBytes;
    // Not while the shared memory has more on its way than a few frames' worth (`rawBodies.ts`).
    if (room <= 0 || this.raw.inFlight > MESH_IN_FLIGHT) return false;
    // Whole vertices, so the viewport's see-through test reads each one once.
    const V = MESH_STRIDE * 4;
    const n = Math.min(d.byteLength - u.at, Math.max(V, Math.floor(room / V) * V));
    if (n > 0) {
      if (performance.now() < this.meshWait) return false;
      let buf: ArrayBuffer;
      try {
        buf = new ArrayBuffer(16 + n);
      } catch (e) {
        // No memory on the page for this slice: it goes a little later.
        this.meshTries++;
        notTaken('meshes', { kind: 'models', count: 0, bytes: d.byteLength, sent: u.at, tries: this.meshTries }, e);
        this.meshWait = performance.now() + waitAfter(this.meshTries);
        return false;
      }
      if (this.meshTries) {
        this.meshTries = 0;
        handedOver('meshes');
      }
      const id = u.mesh.id;
      new Uint32Array(buf, 0, 4).set([nativeMeshId(id), u.mesh.count, d.byteLength, u.at]);
      new Uint8Array(buf, 16).set(new Uint8Array(d.buffer, d.byteOffset + u.at, n));
      // Slices may come in any order (`mesh_slice` counts them): one not taken goes again by itself.
      void this.untilTaken({ key: handoverKey('mesh'), kind: 'models', bytes: n }, () => this.raw.send('viewport_mesh', new Uint8Array(buf)), () => this.meshes.has(id) || this.meshPartial.has(id));
      u.at += n;
      this.meshBytes += n;
    }
    if (u.at < d.byteLength) return false;
    this.meshPartial.delete(u.mesh.id);
    this.meshes.set(u.mesh.id, { mesh: u.mesh, used: this.meshFrame });
    uploaded(u.mesh);
    return true;
  }

  /** A frame's start: uploads under way carried on, then meshes asked for ahead (`makeResident`). */
  private pumpMeshes(): void {
    this.skins.pump();
    if (poseStore.wanted && poseStore.writes() && this.raw.inFlight <= MESH_IN_FLIGHT)
      for (const s of poseStore.next()) {
        const buf = new ArrayBuffer(16 + s.data.byteLength);
        new Uint32Array(buf, 0, 4).set([POSE_SLICE, s.y, s.rows, 0]);
        new Uint8Array(buf, 16).set(new Uint8Array(s.data.buffer, s.data.byteOffset, s.data.byteLength));
        void this.raw.send('viewport_mesh', new Uint8Array(buf)).catch((e: unknown) => console.warn('native viewport: poses', e));
      }
    this.meshBytes = 0;
    const starting = playbackStarting();
    this.meshBudget = starting ? MESH_BYTES_STARTING : MESH_BYTES_PER_FRAME;
    for (const u of this.meshPartial.values()) {
      if (this.meshBytes >= this.meshBudget) return;
      this.sendMesh(u);
    }
    while (this.meshBytes < this.meshBudget) {
      const mesh = nextToUpload(starting);
      if (!mesh) return;
      this.meshFor(mesh, false);
    }
  }

  /** Meshes found unused (`evictMeshes`), let go a few a frame. */
  private readonly evicting: number[] = [];

  /**
   * Meshes not drawn for 600 frames are let go, here and in the viewport (`gpuEvictions`, as `GpuFigures` does): a few a frame, as
   * each is a message to the viewport (hundreds at once held a frame for 70 ms).
   */
  private evictMeshes(): void {
    if (this.meshFrame % 600 === 0) this.evicting.push(...gpuEvictions(this.meshes, this.meshFrame));
    for (let sent = 0; sent < EVICT_PER_FRAME && this.evicting.length; ) {
      const id = this.evicting.pop()!;
      const m = this.meshes.get(id);
      // Drawn again meanwhile, or gone already.
      if (!m || this.meshFrame - m.used < 600) continue;
      this.dropMesh(id);
      sent++;
    }
  }

  private dropMesh(id: number): void {
    this.meshes.delete(id);
    this.meshSkin.delete(id);
    markResident(id, false);
    const buf = new Uint32Array([nativeMeshId(id), 0, 0, 0]);
    void this.raw.send('viewport_mesh', new Uint8Array(buf.buffer)).catch(() => {});
  }

  /** The data was unloaded: its figures' meshes go, those still drawn stay (`releaseUndrawn`); a few at a time, as `evictMeshes`. */
  private releaseMeshes(): void {
    const going: number[] = [];
    const at = this.meshFrame;
    const some = () => {
      for (let n = 0; n < EVICT_PER_FRAME && going.length; ) {
        const id = going.pop()!;
        const m = this.meshes.get(id);
        if (!m || m.used > at) continue;
        this.dropMesh(id);
        n++;
      }
      if (going.length) setTimeout(some, 16);
    };
    this.skins.release();
    releaseUndrawn(this.meshes, at, (id) => {
      if (!going.length) setTimeout(some, 16);
      going.push(id);
    });
  }

  /** Whether figure meshes are on their way. */
  get uploading(): boolean {
    return this.meshPartial.size > 0 || uploadsWaiting() > 0 || this.tracks.uploading || this.skins.busy;
  }

  /** The viewport's frames' GPU time, smoothed (`gputime.rs`), ms; null before its first reading. */
  get gpuFrameMs(): number | null {
    return this.snap?.gpuMs ?? null;
  }

  /**
   * The viewport's GPU time a pass, as the web's (`heat`, `heatLast`; `scene` the rest of the
   * frame), which the engine's sprite cap and heat level answer to; empty before the first
   * reading or where the card has no timestamps.
   */
  get gpuPassMs(): Record<string, number> {
    const heat = this.snap?.gpuHeatMs;
    const frame = this.snap?.gpuMs;
    if (typeof heat !== 'number') return {};
    const out: Record<string, number> = { heat, heatLast: this.snap?.gpuHeatLastMs ?? heat };
    if (typeof frame === 'number') out.scene = Math.max(0, frame - heat);
    return out;
  }

  /** The IPC round trip of the last frame, ms (not the GPU's time). */
  get frameRoundTripMs(): number | null {
    return this.gpuMs;
  }

  private probeValue: number | null = null;
  private probePending = false;

  /** The last sample, asking for the next one: a cursor readout, as the WebGPU renderer's. */
  readHeatAt(canvasX: number, canvasY: number, divisor: number): number | null {
    if (!this.probePending) void this.probeHeat(canvasX, canvasY, divisor);
    return this.probeValue;
  }

  async probeHeat(canvasX: number, canvasY: number, divisor: number): Promise<number | null> {
    if (this.probePending) return this.probeValue;
    this.probePending = true;
    try {
      const raw = (await this.invoke('viewport_probe', { x: canvasX, y: canvasY })) as number | null;
      this.probeValue = typeof raw === 'number' && Number.isFinite(raw) ? raw / Math.max(1, divisor) : null;
    } catch {
      this.probeValue = null;
    } finally {
      this.probePending = false;
    }
    return this.probeValue;
  }

  /** `allChannels`: every channel of every texel, signed (the parity probe), as the WebGPU renderer's. */
  async readHeatField(maxSamples: number, allChannels = false): Promise<Float32Array | null> {
    try {
      // The field of the frame just sent, as the web engine reads the frame it has just submitted.
      const got = rawAnswer(await this.invoke('viewport_read_heat', { max: allChannels ? 0 : Math.max(1, maxSamples), after: this.sentSeq }));
      return got && got.byteLength >= 4 ? new Float32Array(got) : null;
    } catch {
      return null;
    }
  }

  /**
   * The picture of the frame just sent (a video render parks the camera, draws, then asks), read
   * back by the viewport through its ring of mapped buffers - the frame path never waits on it.
   */
  async captureFrame(): Promise<CapturedFrame | null> {
    try {
      // In shared memory where WebView2 has it (no copy through the IPC: 8 MB a 1080p picture), taken
      // into the page's own array and given back at once.
      const shared = sharedAvailable() ? CAPTURE_SHARED_IDS + ++this.captures : null;
      if (shared !== null) prepareShared();
      const got = rawAnswer(await this.invoke('viewport_capture', { after: this.sentSeq, shared }));
      const u = new Uint32Array(got, 0, 2);
      if (shared === null || got.byteLength > 8) return { width: u[0], height: u[1], rgba: new Uint8Array(got, 8) };
      const buf = await takeShared(shared, 10_000);
      const rgba = new Uint8Array(u[0] * u[1] * 4);
      rgba.set(new Uint8Array(buf, 0, rgba.length));
      releaseShared(buf);
      return { width: u[0], height: u[1], rgba };
    } catch {
      return null;
    }
  }

  /**
   * Present intervals and CPU times the viewport measured since the last call (probes); each packet's
   * way (`transit`: number, sent by the page, taken by the app, taken by the viewport, answered (wall
   * ms), the way it came - 0 the commands, 1 the channel - its bytes, and when its frame began (wall ms; 0: no
   * frame)) and when each present was (`presentAt`).
   */
  async times(): Promise<{ intervals: number[]; cpu: number[]; frames: number; packets: number; carried?: number; transit?: number[][]; channel?: boolean } | null> {
    try {
      const t = JSON.parse((await this.invoke('viewport_times')) as string) as { transit?: number[][]; channel?: boolean };
      // [seq, took, recv, via, frameTime] from the app, the page's own times put in: [seq, sent, took, recv, answered,
      // via, bytes, frame began]. The frame's clock (`frameStart`, wrapped) back to wall ms, by the time it was sent.
      t.transit = (t.transit ?? []).map(([seq, took, recv, via, ft]) => {
        const p = this.packetTimes.get(seq);
        this.packetTimes.delete(seq);
        const sent = p?.[0] ?? 0;
        const began = ft !== undefined && ft >= 0 && sent ? sent - (((sent - performance.timeOrigin - ft) % FRAME_TIME_WRAP) + FRAME_TIME_WRAP) % FRAME_TIME_WRAP : 0;
        return [seq, sent, took, recv, p?.[1] ?? 0, via, p?.[2] ?? 0, began];
      });
      // Packets the viewport never took (dropped while it was hidden) are not kept for ever.
      if (this.packetTimes.size > 10_000) this.packetTimes.clear();
      t.channel = !!this.channel?.usable;
      return t as Awaited<ReturnType<NativeRenderer['times']>>;
    } catch {
      return null;
    }
  }

  dispose(): void {
    this.unCover();
    this.rectWatch();
    setMeshUploader(false);
    poseStore.uploader(false);
    this.skins.dispose();
    document.documentElement.classList.remove('native-viewport');
    this.channel?.close();
    stopping = this.invoke('viewport_stop').catch(() => {});
    this.gone = true;
    this.tracks.stop();
    // What is still being read or packed for it is no longer wanted, and nothing here keeps the load or its level.
    this.levelToken++;
    this.textureToken++;
    this.datasetGen++;
    this.tileMeshes.clear();
    this.rangeLevel = null;
    this.dataset = null;
  }
}

/** A model level as the viewport is sent it, with these index sets. */
function nativeSource(level: ModelLevel, sets: LevelIndexSets): SlabSource {
  return {
    vertices: level.vertices,
    colours: level.colours,
    uvs: level.uvs,
    uvTiles: level.uvs && level.tileRects ? level.uvTiles : null,
    tileRects: level.tileRects,
    uvBlend: level.uvs && level.tileRects && level.uvTiles ? level.uvBlend : null,
    indices: sets.ground,
    structureIndices: sets.structure,
    structureEdges: sets.edges,
    waterIndices: level.waterIndices ?? new Uint32Array(0),
  };
}

export { watchRect };
