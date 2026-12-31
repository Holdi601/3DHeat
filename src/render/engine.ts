import { advanceSpin } from './spinClock';
import { groundEdgeLength, groundWireFadeOf } from './groundWire';
import { keepGroundOf } from './groundEdges';
import { hiddenUnitPersons } from '../data/unitGroups';
import { noteLeftOut } from '../data/notDrawn';
import { noteFrame } from '../ui/motion';
import { valueWeight } from './valueWeight';
import { Matrix4, Vector3 } from 'three';
import { estimateSaturation, horizontalExtent } from '../data/calibrate';
import { buildLinesSteps, heatModeFor, lineSettingsKey, type LineData } from '../data/lines';
import { playedRange, rangeStart, roundOn, runOutOfRound } from '../match/roundPlay';
import { arrayCurve, type KeptTrails } from './native/keptTrails';
import { OwnTrails } from './native/ownTrails';
import { SampleBoxes, sampleRoom } from './sampleBoxes';
import { TRAIL_TOLERANCE_PX } from './gpuTracks/trailWalk';
import { SampleCurves } from './sampleTrailCurve';
import { sliceBudget, sliceFrame, sliceFrameEnd, slicePending } from '../data/slices';
import { easeCut } from './subjectCut';
import { anyCut, cutDrawFor, cutKey, FAR, hardCut, insideCut, type CutDraw } from '../cut/draw';
import { amongPeople, besideSomeone, fromInside, linesUnder, overPlan, planOf, roofCut, roofsCanOpen } from './openRoofs';
import { RimsNear, rimsReach, rimsWay } from './rimsNear';
import { boxesSteps } from './gpuTracks/near';
import { warmSymbolAtlas } from './symbols/atlas';
import { CUBE_STRIDE, TrackCursor } from '../data/tracks';
import { HEAT_RESPONSE_CODE, snapshot, useStore, type HeatSettings } from '../state/store';
import { drawnFilters } from '../state/litStore';
import { fixedWindow } from '../state/timeSpan';
import { raceClock, raceHover, replayLength, useRaceStore, type RaceState } from '../state/raceStore';
import { RaceScene } from '../race/scene';
import { RaceCars } from '../race/carDraws';
import { BoardScene, routeWeight, templateOf } from '../tactics/scene';
import { hasDirectionTracks } from '../tactics/keyframes';
import { hasFire } from '../tactics/fire';
import { VehicleStage } from '../vehicle/stage';
import { releaseVehicleView } from '../vehicle/view';
import { FigureReplay, type FigureReplayOptions } from '../figures/replay';
import { buildMemberFigures, figureBuildSig, memberCamerasSig } from './memberFigures';
import { buildMemberTris } from './memberEffects';
import { LastKnownLayer, type LastKnownView } from '../figures/lastKnown';
import { WorkedOutMarks, type WorkedOutView } from '../figures/workedOutMarks';
import { workedOutRows } from '../data/workedOut';
import { packFiguresVersion } from '../figures/figurepack';
import { effectiveDistance, FINE_FROM_PX, fineFloorPx, FULL_FROM_PX, fullFloorPx, governFine, governFull, governGpuFull } from '../figures/detail';
import { reportDistanceNow, useDetailDistance } from '../figures/detailDistance';
import { levelBias, LevelGovernor, useLevelDetail } from './levelDetail';
import { installPackModels, releaseFigures } from '../figures/packModels';
import { notePlayback } from '../figures/residency';
import { EffectLayer } from '../figures/effects';
import { emptySample, MotionModel, MotionRefiner } from '../figures/motion';
import { WeaponLayer, type LiveBoxes, type WeaponView } from './weapons';
import { SalvoLayer } from './salvoLines';
import { NearMissLayer } from './nearMissLines';
import { useNearMiss } from '../state/nearMissStore';
import { FireLayer, MAX_FIRES, type FirePose, type FireView } from '../figures/fires';
import { FireBody, firesSoon } from '../data/fires';
import { HitMarkLayer, MAX_MARKS, hitMarksStep, stepStats, type HitMarks, type MarkPose, type MarkView } from '../figures/hitmarks';
import { forgetGpuTrackStore, gpuTrackStoreSliced, keyTime, kindIsStandIn, prioritiseLateKinds, registeredGpuTrackStore, takeModelAnswers, rowOfKey, trackFloats, TRACK_U32, type GpuTrackStore } from './gpuTracks/store';
import { emptyPose, evaluateTrack, heldFor } from './gpuTracks/evaluate';
import { personWordsNow } from './gpuTracks/people';
import type { Limbs } from '../figures/limbMarks';
import { peopleMove } from '../ui/peopleMove';
import { rotateByQuat, type UnitFrame } from '../marks/frame';
import { InkPointers } from '../marks/ink';
import { marksTakeUndo, plainLeft, toolTakesPress } from '../marks/press';
import { poseHeld } from '../marks/hold';
import { AllTracks } from './gpuTracks/allTracks';
import { ridersInsideAt } from './gpuTracks/rides';
import { isOverlay } from '../match/overlay';
import { effectScopeOf, SCOPE_ALL, SCOPE_NONE, togetherSoon, type Together } from '../match/together';
import { GPU_TRACKS_FROM, GPU_TRACKS_FROM_OVERLAY, gpuTracksForced } from './gpuTracks/forced';
import { levelIndexSets, onlyIndicesChanged, onlyTexturesChanged, type LevelIndexUploader, type LevelTextureUploader, sameIndexSets, type LevelPlantUploader } from './levelIndices';
import { isShown, rayNearTrack, trackVisibility, withHidden } from './gpuTracks/visibility';
import { markerSeconds } from '../overlay/lean/leanState';
import { InstanceBatches, meshOf, type FigureBatch } from '../figures/instances';
import { surfaceMapsFrame } from './figureSkins';
import { setSceneLevel } from '../figures/looks';
import { VertexBuffer } from '../race/geometry';
import { useReplayStore } from '../state/replayStore';
import { useMatchStore } from '../state/matchStore';
import { useObjectivesStore, type LiteObjectives } from '../state/objectivesStore';
import { useLevelDamage, wantLevelChanges } from '../state/levelDamageStore';
import type { LevelChanges } from '../world/levelChanges';
import { SceneAgain } from './native/levelArrival';
import { drawFits, geometryBusy, LevelDamage } from './levelDamage';
import { wantObjectives, wantTimeline } from '../state/objectivesLazy';
import { objectivesOfOneMode, toWorld, type Objective } from '../match/objectives';
import { showTeamsAt } from '../data/sessionTeams';
import { replayTeamIndex, sessionOfMatch, teamPointsOf, teamsBySpawns } from '../data/teamSpawns';
import { ObjectiveLayerDraw, objectiveSources, stateKey, type GroundAt, type ObjectiveGame, type ObjectiveSource } from './objectives';
import { withPlaceLines } from '../mass/placeLines';
import { withManeuverLines } from '../insights/maneuver/lines';
import { withInsightLines } from '../insights/highlight';
import { withSuspicionLines } from '../suspicion/lines';
import { withTeamFloor } from '../teamwork/floorNow';
import { withTeamLines } from '../teamwork/lines';
import { engagedTracks } from '../ui/replay/engagements';
import { castTracks } from '../ui/insights/cinemaStore';
import { DirectionController } from './directionController';
import { dropLinesOn, unitsPerMetre } from '../ui/replay/replayData';
import { gameUnitsPerMetreOf } from '../data/worldUnits';
import { FollowRig, type RigMode } from './followRig';
import { nearForFollow } from './followNear';
import { FIGURE_CUT_CLEAR_M, FIGURE_CUT_LANES, FOLLOW_CUT_LANES, OpeningGlide, figureCutFor, frameFollowCut, ownOpening } from './followCut';
import { FollowPull, clearDistance, followEye, followPivotM } from './followPull';
import { REVERSE_Z_REMAP, viewNearFor } from './depth';
import { FAR_MODE_ID, governDart, symbolThreshold } from './symbols/lod';
import { Domain, isEffectDomain, isWeaponDomain } from '../figures/symbolClass';
import { sideTable, SYMBOL_STYLE_ID } from './symbols/affiliation';
import type { MemberFigures, MemberTris, SymbolParams } from './types';
import { TacticalLayer, axesOfTrack, cockpitClip, onFoot } from './tactical';
import { eyeOverPoint, pointOverFloor } from './personEye';
import { cameraTracks } from './lookAids';
import { RangeLayer } from '../ranges/layer';
import { aimSoon } from '../figures/aim';
import { setGroundProbe } from '../tactics/groundPath';
import { draftSpacing, drawWidth, figureNear, momentOf, playEnd, usePlanStore } from '../state/planStore';
import { useDebrief } from '../state/debriefStore';
import { editable, playbackAt } from '../tactics/plan';
import { pickRef, refPoints } from '../tactics/gizmo';
import { setTerrain } from '../tactics/timing';
import { useTelemetry } from '../tactics/telemetryClient';
import { moveMapKey, useMoveMap } from '../tactics/movemap/store';
import { gamePreset } from '../tactics/games';
import type { Bounds, Dataset, FilterSpec } from '../state/types';
import { CURVE_LUT_SIZE, bakeCurveLut, curveSignature } from '../state/curve';
import { buildColorLut, groupPaletteId, activeTeamSlots, isUnassignedLabel, teamHueCount, teamMemberColor, teamPaletteIndex, unitColor } from './colors';
import { levelIdOfLevel, levelLayoutSource } from './levelLayoutSource';
import { SpawnMarkLayer, type SpawnMarkDraw } from './spawnMarks';
import { AbilityFx, type AbilityFxDraw, type FxView } from './abilityFx';
import { abilitiesNow } from '../match/abilitiesNow';
import { abilityUsesSoon, placeOf } from '../match/abilityUses';
import { doingsSoon } from '../match/doings';
import { targetPerson } from '../match/targetPerson';
import { iconColoursRead, iconRgb } from '../figures/iconColour';
import { catalogInstalls, catalogItem, catalogName } from '../figures/unitcatalog';
import { MarkMerge, NotePinLayer } from '../notes/pins';
import { useNotes } from '../notes/store';
import { useSpawnDisplay } from '../state/spawnDisplayStore';
import { shownLayout, wantLayouts } from '../state/levelLayoutsStore';
import type { FrameInset, Projection } from './camera';
import { autoExposure, BARS_DEAD_BAND, BARS_EXPOSURE, type ExposureResult } from './exposure';
import { spriteMass } from './heatScale';
import { barLayout, barOneRow, barsMaxFor, BARS_MAX, BARS_MAX_GL, worldRadiusFor } from './worldBars';
import { knownHostMemory } from '../data/hostMemory';
import { cardRoomBeside, currentHeld } from '../data/memory';
import { FlyCamera, MIN_FLY_SPEED } from './camera';
import { createRenderer, type BackendPreference } from './createRenderer';
import {
  mapQuadFromAnchors,
  reliefDraw,
  sameLevelUpload,
  structureDraw,
  plantsDraw,
  waterDraw,
  type Level,
} from './level';
import { appendCross, buildOverlay, screenToPlane, type MeasureState } from './measure';
import { bodiesSoon } from '../data/bodies';
import { endsSoon } from '../data/despawn';
import { deadAt, deathsSoon, type Deaths } from '../data/deaths';
import { ANY_MATCH, matchOfRow, matchOfSession } from '../data/matchRows';
import { nextRoundAt } from '../data/rounds';
import { SPARSE_ROWS, WORLD_FADE_MS, worldBudget, worldHeatKind, WorldHeatFrames, type WorldGrid, type WorldHeatDraw, type WorldHeatKind } from './worldHeat';
import { BudgetController, candidateRange, everyRowBudget, HEAT_LEVEL_MAX_TEXELS, HEAT_LEVEL_NEAR_TEXELS, HEAT_LEVEL_TEXELS, HeatLevel, planFrame } from './sampling';
import { Inspector, type PickContext } from './inspector';
import type { DrawnRows } from './pick';
import type { HeatReading, RowWeight, SpriteKernel } from './heatStack';
import { UNDER_FILTER, underOf, type Under } from '../cut/under';
import { HeatFieldService, rowsSignature } from './heatField';
import { lookAtDistance, lookAtPitch, type Vec3 } from './pose';
import { useInspectStore } from '../state/inspectStore';
import { effectiveGpuBudget } from './budget';
import { buildActiveFilters, frameSignTables, matchScales, sideCountSteps, sideScales, signKey, splitMeterKey, type SideCounts, type SplitTable } from './filterTables';
import { ROW_FADE_MS, type HeatTileSource } from './heatTiles/source';
import { BrickCloudFrames } from './heatBricks/cloudFrames';
import type { HeatBrickSource } from './heatBricks/source';
import { WORLD_SCALE } from './webgpu/worldHeat';
import { columnSplitSigns, tileChannelWeights, tileSides, type ChannelRules } from './heatTiles/channels';
import { overallShare } from './rateMap';
import { ExposureFollower } from './exposureFollow';
import { publishSplitStatus } from '../state/splitStatus';
import {
  MAX_PLAN_BLOCKS,
  SAMPLE_BLOCK,
  type ActiveFilter,
  type BackendKind,
  type CapturedFrame,
  type ChunkDrawPlan,
  type FrameParams,
  type LevelDraw,
  type Renderer,
  type GpuTracksParams,
} from './types';
import { t } from '../i18n';
import { worldTiles } from '../world/tileSet';
import { boxOutsideFrustum, frustumPlanes } from './worldTiles';
import { VolumeGestures, rayToVertical } from '../volumes/gestures';
import { appendVolumeOverlay } from '../volumes/overlay';
import { GL_VIEWS, MAX_VIEWS } from '../ranges/viewshedShaders';
import { GL_VOLUMES, GPU_VOLUMES, packVolumes, type VolumeDraw } from '../volumes/gpu';
import { volumeContourDraw } from './volumeContours';
import { shownVolumes, useVolumeStore, volumeGlides } from '../volumes/store';
import { volumeFilter } from '../volumes/volume';
import { postDrawFor, tacticalLevel, tacticalLines, LOOK_TINT, type LookTrack, type TacticalLook } from './tacticalLook';
import type { PostDraw } from './types';
import { unitCategory, unitShape } from '../ui/replay/objectType';
import { unitsOf, unitsSoon, vehicleOf } from '../ui/replay/units';
import { setViewElement, viewKey } from '../ui/viewKeys';
import { actionBounds, actionBoundsJob, cachedActionBounds } from './actionFrame';
import { levelFocus } from './levelFocus';
import { frameEnd } from './frameEnd';
import { nativeLabels } from './native/labels/layer';
import { heightsOnly, sameData } from '../state/lineage';
import { nearMissHeat, releaseNearMissHeat } from '../nearmiss/engineHeat';
import { partOf } from '../data/rowPart';
import { eachPlace, heatBox } from '../nearmiss/place';
import { liveSwap } from '../live/liveData';

/** A camera put aside while another world has the view (`Engine.stashCamera`). */
interface CameraStash {
  position: Vector3;
  yaw: number;
  pitch: number;
  roll: number;
  speed: number;
  projection: Projection;
  orthoHeight: number;
  focusDistance: number;
}

/** Milliseconds a frame may spend on work done a slice a frame (`data/slices.ts`). */
const SLICE_MS = 5;
/** How fast a session member's playback makes up its drift (`catchUp`), seconds (time constant). */
const CATCH_UP_S = 0.8;
/** How fast a paused playhead eases to where someone else dragged the timeline, seconds (time constant). */
const GLIDE_S = 0.07;

/** Milliseconds a frame may spend working out the hit marks until they are ready. */
const HIT_MARK_BUDGET_MS = 2;
/** How often the GPU budget is applied, and a chunk given back while the rows are over it (`applyGpuBudget`). */
const BUDGET_TICK_MS = 200;
/** How long a lost WebGL2 context is waited for before a fresh canvas takes its place (`recoverRenderer`). */
const CONTEXT_RESTORE_MS = 3000;
/** The desktop app: only the machine limits what is drawn; a browser keeps fixed limits. */
const inApp = '__TAURI_INTERNALS__' in globalThis;
/** A trail's points are at least this far apart, s, however the curve bends. */
const TRAIL_STEP_S = 0.04;
/** Knots the trails of a load too large for the motion model may copy, over all units (about 30 bytes each). */
const SAMPLE_KNOTS = 2e6;
/** Vertices of the trails a browser draws at most a frame. */
const TRAIL_VERTS = 1 << 17;
/** How long a frame may spend building line heat's routes (`buildLinesSteps`). */
const LINES_STEP_MS = 12;

/** Frames in a row that threw before the renderer is made afresh (`Engine.frameFailed`): about two seconds. */
export const FRAME_FAILS_RECOVER = 120;

/** A WebGPU device lost again within this long of the last loss: the next renderer is WebGL2 (`recoverRenderer`). */
const REPEAT_LOSS_MS = 60_000;
/**
 * How long a renderer may take to come up while taking over (FB12-R1): a WebGPU adapter or device
 * request that never answers (a GPU process that keeps crashing) left the view without a renderer
 * for good; past this, WebGL2 is tried instead.
 */
export const RECOVER_CREATE_MS = 10_000;

/** `p`, or a rejection after `ms` (`recoverRenderer`'s steps). */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} s`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}
/** The replay's objectives over the picture, where the ground hides them: this much of their alpha. */
const OBJECTIVE_XRAY = 0.4;
/** From inside the rooms: walls are walls there. Not nought, which the zones' shaders take for the ground's own pass. */
const ROOM_XRAY = 1e-4;
/** Stands for a match in `objectiveSources`, which finds the matches shown among those that have an objective. */
const ONE_OBJECTIVE = [{}] as unknown as Objective[];
/** The replay's objective lines (areas, targets), over the picture only: this much of their alpha. */
const OBJECTIVE_LINES = 0.8;

export interface LiveReadout {
  /** Surface or volume heat (render/worldHeat.ts): the grid's cells, whether a field is shown, rows added this frame. */
  worldHeat?: {
    kind: WorldHeatKind;
    cells: number;
    ready: boolean;
    rows: number;
    bricks?: number;
    brickKey?: string;
    settled?: boolean;
    /** The grid's cell, world units, and the radius it was built for: a spot is drawn no smaller than the cells allow (`coarseSpot`). */
    cell?: number;
    radius?: number;
    /** The bars' width as drawn, world units: wider than asked where the bars would be more than the most drawn. */
    barWidth?: number;
  } | null;
  playhead: number;
  /** When this frame worked the playhead out (performance.now()): what it shows is the time then, not when it is read. */
  playheadAt: number;
  fps: number;
  frameMs: number;
  splats: number;
  candidates: number;
  /**
   * The most rows one frame's plan carries where that is fewer than the rows in view (`Renderer.maxPlanBlocks`:
   * the browser's fixed table, 268M rows): a moving frame then draws an even share of them, and the readout says
   * so. 0 where every row fits one frame (always in the desktop app).
   */
  planCap: number;
  accumFrames: number;
  /**
   * Frames actually submitted to the GPU since startup.
   *
   * Distinct from wall-clock frames: the engine deliberately skips work when
   * nothing changed, so this advancing is the only evidence that motion is
   * producing new pictures rather than one held frame.
   */
  frames: number;
  /** Frames still needed for the accumulation to cover every candidate row. */
  convergeFrames: number;
  converged: boolean;
  /**
   * How the last rendered frame combined with the accumulation buffer.
   *
   * Exposed because the three modes normalise differently — `sum` divides by
   * `accumFrames` at composite, the others do not — so a mismatch between the mode
   * that filled the buffer and the mode that reads it shows up as the picture
   * drifting brighter or dimmer while nothing is moving. Without this it is
   * guesswork which path a frame took.
   */
  accumMode: 'reset' | 'mean' | 'ema' | 'extend' | 'skip';
  cubes: number;
  backend: BackendKind | 'none';
  budget: number;
  /** Rows resident on the GPU, and rows that did not fit. */
  residentRows: number;
  droppedRows: number;
  /** Whether the heat still draws the previous filters while the new ones' columns reach the GPU. */
  filtersPending: boolean;
  gpuBytes: number;
  /** GPU bytes of the level and the world tiles, apart from the rows' `gpuBytes`. */
  levelBytes: number;
  /** GPU bytes of the paint and cloud grid (render/worldHeat.ts), apart from both. */
  worldBytes?: number;
  /**
   * GPU bytes of the native viewport's own buffers beside the rows: the heat's (`Renderer::heat_bytes`: the binning
   * grid and its list, the pre-summed cells) and the units' track stores (`Tracks::bytes`, a held one among them).
   * They take what the rows leave on the card's account and are counted with the rows (`App.tsx`).
   */
  heatBytes?: number;
  /** The heat list (heatBin.ts): rows it holds, the most the card's limits let it, rounds a frame. */
  heatList?: { rows: number; max: number; rounds: number } | null;
  /** The desktop app's heat sums (`HeatSums`): the overview from cells, not rows. */
  heatSums?: import('./native/nativeRenderer').HeatSums | null;
  /** The desktop app's line heat sums: the overview's lines from cells, not segments. */
  heatLineSums?: import('./native/nativeRenderer').HeatSums | null;
  gpuName: string | null;
  /** Heat buffer resolution actually in use, after the auto throttle. */
  heatScale: number;
  /**
   * Its two automatic factors, as taken up with it: the frame budget's second
   * stage (at least a quarter) and the level for the sprites' size
   * (`HeatLevel`, at least a sixteenth).
   */
  budgetScale: number;
  heatLevel: number;
  /** Line heat's routes, while it has them: begun, reaching an end, segments. */
  lines: { routes: number; ended: number; segments: number; jumps: number } | null;
}

const EMPTY_PLAN: ChunkDrawPlan[] = [];


// The replay store for the smoke and performance scripts, beside window.__3dheat (dev only).
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__3dheat_replay = useReplayStore;

/** The most vertices the CPU-placed figures' meshes should come to in a frame before their builds get lighter (`fullGovern`). */

/** Units a hover looks at in one frame for the one under the pointer (about a millisecond). */
const PICK_SLICE = 1 << 17;

/** A pass through the GPU units for the one under the pointer: where it is, and the nearest so far. */
interface PickScan {
  store: GpuTrackStore;
  next: number;
  best: number;
  bestT: number;
}

/**
 * Time constants of the follow cameras' easing, seconds: how long a change takes
 * to come about two thirds of the way. Chosen to match what the per-frame
 * shares they replace (0.12 of the heading, 0.2 of the race chase) did at 60
 * frames a second, without depending on the frame rate.
 */
const CHASE_HEADING_SECONDS = 0.13;
const RACE_CHASE_SECONDS = 0.075;

/**
 * Share of the frame budget the heat pass may take, when the GPU times it. The
 * rest is the level, the composite and the margin a display's refresh needs.
 */
const HEAT_GPU_SHARE = 0.45;
/**
 * Where the GPU times every pass (WebGPU), the share all of them may take
 * together; the heat gets what the level, the composite and the rest leave.
 *
 * 0.45 for the heat alone, less a quarter of the scene, held the heat near a
 * quarter of the frame: at 100 million rows it took 4.7 of 16.7 ms and the GPU
 * stood idle for the rest, while every moving frame drew a sample of the rows.
 * Where only the heat is timed (WebGL2) the level's cost is unknown, and the
 * share stays as it was.
 */
const FRAME_GPU_SHARE = 0.62;

/**
 * Where the frame is drawn away from the page (the native viewport), the share
 * of a frame its GPU time may take before presents start to slip: the page's
 * own frames stay on time there, so the governors read the GPU time divided by
 * this as the frame it makes.
 */
const AWAY_GPU_SHARE = 0.85;
/** Milliseconds of the heat's budget given over to data arriving a slice a frame. */
const ARRIVING_MS = 3;

/**
 * Blend weight while the visible window is moving.
 *
 * Fixed rather than 1/n because the field itself is changing: an average over all
 * frames since playback started would lag behind the playhead. A third gives about
 * three frames of smoothing, enough to kill the worst of the sampling noise while
 * still tracking a moving window.
 */
const EMA_ALPHA = 0.34;

/**
 * Heat samples to meter for auto-exposure.
 *
 * A percentile only needs enough samples to be stable, and the field is read in
 * one bulk transfer either way, so this bounds the sort rather than the readback.
 */
const EXPOSURE_SAMPLES = 40_000;

/**
 * Rendered frames to let the field build before metering a new dataset.
 *
 * Enough that the estimate is not pure noise, few enough that the first look is
 * already exposed correctly.
 */
const AUTO_EXPOSE_AFTER_FRAMES = 8;
/** Frames the first meter waits past `AUTO_EXPOSE_AFTER_FRAMES` for the field to hold every row, at most. */
const AUTO_EXPOSE_WAIT_FRAMES = 60;
/**
 * Frames the follower's reading waits at rest for the field to hold every row, at most: longer than the
 * first meter's (it glides from an exposure already metered), as wedges with a small sprite cap took more
 * than a second to settle on one backend and not the other (directions: 4815 vs 5279).
 */
const FOLLOW_WAIT_FRAMES = 240;
/** Milliseconds a frame spends counting the difference's sides (`updateSideCounts`). */
const SIDE_COUNT_MS = 2;

/**
 * Magnitude the estimated peak of the field is mapped to in a half-float target.
 *
 * See `heatGain`: the estimate is analytic, from the row count, the sprite and
 * the data's extent. Low enough that a field several times the estimate still
 * fits inside 65504, high enough that half float's 11-bit mantissa gives fine
 * steps at the values that matter. 2048 leaves 32x headroom above the top of the
 * ramp.
 */
const HEAT_F16_LEVEL = 2048;

/**
 * The two palette numbers a dataset implies: which group is neutral, and the
 * stride that keeps neighbouring ids from sharing a hue.
 */
/** The box every loaded lap fits in. */
/** A number per object, for telling whether the board's plan or draft is the one last drawn. */
const boardIds = (() => {
  const ids = new WeakMap<object, number>();
  let next = 1;
  return {
    of(o: object | null): number {
      if (!o) return 0;
      let id = ids.get(o);
      if (id === undefined) ids.set(o, (id = next++));
      return id;
    },
  };
})();

/** The box round a plan's figures and arrows, padded; null for an empty plan. */
function boardBounds(plan: import('../tactics/plan').Plan): { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } | null {
  const pts: { x: number; y: number; z: number }[] = [];
  for (const f of plan.figures) for (const k of Object.values(f.keys)) pts.push(k);
  for (const a of plan.arrows) pts.push(...a.points);
  for (const a of plan.areas) pts.push(a.centre);
  if (!pts.length) return null;
  const b = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  for (const p of pts) {
    b.minX = Math.min(b.minX, p.x);
    b.maxX = Math.max(b.maxX, p.x);
    b.minY = Math.min(b.minY, p.y);
    b.maxY = Math.max(b.maxY, p.y);
    b.minZ = Math.min(b.minZ, p.z);
    b.maxZ = Math.max(b.maxZ, p.z);
  }
  const pad = Math.max(10, (b.maxX - b.minX + b.maxZ - b.minZ) * 0.15);
  return { minX: b.minX - pad, maxX: b.maxX + pad, minY: b.minY, maxY: b.maxY + 2, minZ: b.minZ - pad, maxZ: b.maxZ + pad };
}

function raceBounds(race: RaceState): { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } {
  const b = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  for (const lap of race.laps) {
    const { x, y, z } = lap.channels;
    for (let i = 0; i < lap.count; i++) {
      b.minX = Math.min(b.minX, x[i]);
      b.maxX = Math.max(b.maxX, x[i]);
      b.minY = Math.min(b.minY, y[i]);
      b.maxY = Math.max(b.maxY, y[i]);
      b.minZ = Math.min(b.minZ, z[i]);
      b.maxZ = Math.max(b.maxZ, z[i]);
    }
  }
  return b;
}

function teamPaletteFor(dataset: Dataset | null): { neutral: number; slices: number } {
  const labels = dataset?.teamLabels ?? [];
  if (labels.length === 0) return { neutral: -1, slices: 1 };
    // Matched on the label, not the index: the index is a dictionary position and
  // depends on which value the first file happened to mention first.
  const neutral = labels.findIndex((l) => isUnassignedLabel(String(l)));
  return { neutral, slices: teamHueCount(labels.length) };
}

/**
 * Owns the render loop.
 *
 * Everything that changes at frame rate — camera transform, playhead, sampling
 * budget — lives here as plain fields rather than in the store, so a frame costs
 * no React work at all. The store is read once per frame (a property read) and
 * written back only for the low-frequency readouts.
 */
export class Engine {
  readonly camera = new FlyCamera();
  private renderer: Renderer | null = null;
  /** Rows, figures, tiles or a level still on their way to the graphics card (the load line, `load/sources.ts`). */
  get loadPending(): boolean {
    const r = this.renderer as { dataPending?: boolean; uploadsPending?: boolean; levelPending?: boolean; levelRevealing?: boolean } | null;
    // The app's level is its own (nativeRenderer.ts); in the browser `uploadsPending` holds it too.
    return !!r && (!!r.dataPending || !!r.uploadsPending || !!r.levelPending || !!r.levelRevealing);
  }
  private raf = 0;
  private detachInput: (() => void) | null = null;
  private disposed = false;

  private dataset: Dataset | null = null;
  /**
   * The dataset whose GPU upload has been announced but not yet performed.
   *
   * Held separately from `dataset` because the announcement and the work happen
   * on different frames — see the note in the render loop — and without it the
   * loop would announce the same upload forever and never get to it.
   */
  private uploadAnnounced: Dataset | null = null;

  /**
   * The team palette's two derived numbers, recomputed only when the data changes.
   *
   * Both depend on the group *labels* rather than on any setting, so they belong
   * with the dataset and not in the per-frame parameters — finding which label
   * means "unassigned" is a string search over every group, which is not something
   * to repeat sixty times a second.
   */
  private teamPalette: { neutral: number; slices: number } = { neutral: -1, slices: 1 };
  private level: Level | null = null;
  /**
   * What the renderer last got of the world tiles: from which tile-set version,
   * whether a model level was there to draw them with, and which renderer it
   * was. Any one differing hands the set over again; none differing costs three
   * comparisons a frame.
   */
  private tilesVersion = -1;
  /** A replay's destruction in the level (`levelDamage.ts`), and the version of it the renderer holds. */
  private readonly damage = new LevelDamage();
  private damageVersion = 0;
  /** What the shown match changed in the level, and its time minus the playhead's; null when none is shown. */
  private damageNow: { changes: LevelChanges; offset: number } | null = null;
  private damageMatches: { from: readonly { match: string }[]; list: { match: string; objectives: Objective[] }[] } | null = null;
  private tilesForModel = false;
  private tilesRenderer: Renderer | null = null;
  private cursor: TrackCursor | null = null;

  private lastNow = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private smoothedFrameMs = 16.6;

  private playhead = 0;
  private wasPlaying = false;
  /** The playhead the team view's units were last placed at; NaN before the first. */
  private teamDrawnAt = NaN;
  private lastSeekNonce = -1;
  private playheadAt = 0;
  private lastPublish = 0;

  private geometrySig = '';
  /** What line heat's routes were built from, or '' when there are none. */
  private linesKey = '';
  private lines: LineData | null = null;
  /** Line heat's routes being built a step at a time (`buildLinesSteps`), for `linesKey`. */
  private linesJob: { key: string; steps: Generator<void, LineData> } | null = null;
  /**
   * What kind of heat the saturation was last metered on: points, or lines
   * built from particular routes. Null before the first heat mode is shown.
   */
  private meteredKind: string | null = null;
  private windowSig = '';
  private compositeSig = '';
  private accumFrames = 0;
  private frameIndex = 0;
  /** Last fly speed seen from the store, to tell a slider edit from a wheel notch. */
  private lastStoreFlySpeed = Number.NaN;
  /** Rendered frames remaining before the automatic exposure pass. */
  private autoExposePending = 0;
  /** Frames the pending meter has waited for the field to hold every row (`AUTO_EXPOSE_WAIT_FRAMES`). */
  private autoExposeWaited = 0;
  /** The follower's reading due, held until the field holds every row (`FOLLOW_WAIT_FRAMES` at most). */
  private followDue: number | null = null;
  private followWaited = 0;
  /** Auto-exposures metered so far (probes wait for the first after a load). */
  exposuresMetered = 0;
  /** Meters that got no field since the last `meterSoon`; see `autoExpose`. */
  private meterRetries = 0;
  /** The filters the exposure was last metered for: a change meters it again. */
  private meteredFilters: FilterSpec[] | null = null;
  private meteredFilterKey = '';
  /** Re-meters the exposure when the camera comes to rest; see `followExposure`. */
  private readonly follower = new ExposureFollower();
  /** A follow reading is in flight; another is not started until it lands. */
  private followMetering = false;
  /** Rows on each side of the difference, and what they were counted for. */
  private sideCounts: SideCounts = { positive: 0, negative: 0, exact: true };
  private sideCountsKey = '';
  private sideCountsRange: [number, number] = [0, 0];
  private sideCountsAt = 0;
  /** The count under way, a slice a frame; see `updateSideCounts`. */
  private sideCountJob: Generator<void, SideCounts, void> | null = null;
  /** Chunks the last splat left out for want of the split's column, of how many. */
  private splitChunks = { skipped: 0, total: 0 };
  /** Last projection seen from the store, to tell a UI change from a camera one. */
  private lastStoreProjection: Projection | null = null;
  /** Splat scale in force for the current frame; see `heatGain`. */
  private frameGain = 1;
  /** Heat from a tile pyramid (Stage 6, `heatTiles/`), when set; `heatTileSeq` counts frames whose tiles waited for uploads. */
  private heatTileSource: HeatTileSource | null = null;
  /** The cloud from heat bricks (Stage 6, 3D, `heatBricks/`): volume heat with no rows loaded. */
  private heatBrickSource: HeatBrickSource | null = null;
  private readonly brickFrames = new BrickCloudFrames();
  /** The brick sums version whose field was metered (once per octree and grid). */
  private brickMetered = '';
  private heatTileSeq = 0;
  /** The tile source whose heat was metered for exposure (once, when its first tiles show). */
  private heatTileMetered: object | null = null;
  /**
   * The row range the accumulation buffer currently represents, when it is a
   * growing cumulative window.
   *
   * `-1` means the buffer is not a valid cumulative accumulation — it has just
   * been reset, or the window is one that slides rather than grows — and the next
   * frame has to estimate from scratch.
   */
  private accumRowLo = -1;
  private accumRowHi = -1;
  private lastCubeCount = 0;
  private budget: BudgetController;

  private readonly viewProj = new Matrix4();
  /**
   * World to display: -1 on each inverted axis (CameraSettings.mirror). The
   * camera lives in display space, so flying and looking work as usual on a
   * mirrored world; the renderers, the overlays and the tools all get world
   * coordinates, through this reflection folded into the view matrix.
   */
  private mirror: [number, number, number] = [1, 1, 1];
  private readonly mirrorMat = new Matrix4();
  private readonly viewMirrored = new Matrix4();
  /**
   * Maps clip-space depth from OpenGL's [-1, 1] to the renderer's layout.
   *
   * three.js builds projection matrices in the OpenGL convention. A renderer that
   * draws reverse-Z (render/depth.ts: WebGPU, and WebGL2 with clip control) wants
   * [1, 0], near to far; without a remap WebGPU clips anything with z < 0, and an
   * orthographic view, whose depth is linear, lands almost entirely there and is
   * clipped away in its entirety - an empty frame with no error, which is why it
   * is applied explicitly here rather than left to chance. A WebGL2 context
   * without clip control keeps OpenGL's own range and needs none.
   */
  private readonly depthRemap = new Matrix4().set(...(REVERSE_Z_REMAP as Parameters<Matrix4['set']>));
  private readonly viewProjArr = new Float32Array(16);
  private readonly viewArr = new Float32Array(16);
  private readonly projArr = new Float32Array(16);
  /** `FrameParams.clockProj`, and the matrix it is worked out in. */
  private readonly clockProjArr = new Float32Array(16);
  private readonly clockProjMat = new Matrix4();
  private readonly camPos = new Float32Array(3);
  /** The camera's yaw, pitch and roll (radians) with this frame's view (`FrameParams.cameraPose`). */
  private readonly camPose = new Float32Array(3);
  private readonly viewProjRelArr = new Float32Array(16);
  private readonly originArr = new Float32Array(3);
  /** Unit vector the camera looks along; see the planar distance cull. */
  private readonly camFwd = new Float32Array(3);
  private lut: Uint8Array = new Uint8Array(0);
  private lutSig = '';
  private curveLut: Float32Array = new Float32Array(0);
  private curveSig = '';
  /** Surface and volume heat's grid, kernel and build plan (render/worldHeat.ts). */
  private readonly worldFrames = new WorldHeatFrames();
  private worldWasOn = false;
  /** A paint or cloud field was shown last frame, and since when it fades in over the sprites. */
  private worldWasShown = false;
  private worldFadeStart = 0;
  /** Meter the exposure once the renderer has shown this many world fields: the first of new settings. */
  private worldMeterAt = 0;
  /** The world grid is still being built or folded (or compiled): the picture is not final. */
  private worldBusy = false;
  /** The group and split sign tables, reused from frame to frame. */
  private readonly signScratch: { group: Int8Array | null; split: Int8Array | null } = {
    group: null,
    split: null,
  };
  /**
   * Each filter's slot description, by the spec it came from.
   *
   * The store replaces a spec whenever it changes, so an unchanged one can keep
   * its description — the person filter's mask in particular. Dropped with the
   * dataset, which the descriptions depend on.
   */
  private filterCache = new WeakMap<FilterSpec, ActiveFilter>();

  /** The heat buffer's resolution level, from the sprites' size; see `HeatLevel`. */
  private readonly heatLevel = new HeatLevel(HEAT_LEVEL_TEXELS, 1 / 16, HEAT_LEVEL_MAX_TEXELS, HEAT_LEVEL_NEAR_TEXELS);
  /** The nearest rows' sprite radius in pixels, as `spritePixels` last measured it. */
  private nearSpritePx = 0;
  /** The heat scale the buffer was last drawn at; 0 before the first frame. */
  private heatScaleUsed = 0;
  /** Smoothed time of frames that followed a frame which drew, for the controllers. */
  private drawnFrameMs = 16.6;
  /** The user's own heat scale when `heatScaleUsed` was taken. */
  private heatScaleUserSet = 0;
  /** Sprites a frame of the current run of accumulation draws; see `planFrame`. */
  private runSplats = 0;
  /** A typical sprite's radius in heat texels, this frame: FrameParams.spriteTexels. */
  private spriteTexels = 0;
  /** Whether the growing window's base was drawn thinned, while the camera moved. */
  private baseThinned = false;
  /** Whether the renderer had geometry on its way last frame. */
  private readonly sceneAgain = new SceneAgain();
  /** The saturation the last frame was composited with, a glide's included. */
  private shownSaturation: number | null = null;
  /** Whether the last frame splatted anything: one that only recomposited says nothing of the cost. */
  private lastFrameDrew = false;

  /** The near plane of the last frame; see `nearForView`. */
  private viewNear = 1;
  /** The far plane of the last frame; see `farForView`. */
  private viewFar = 40_000;

  readonly live: LiveReadout = {
    playhead: 0,
    playheadAt: 0,
    fps: 0,
    frameMs: 0,
    splats: 0,
    planCap: 0,
    candidates: 0,
    accumFrames: 0,
    frames: 0,
    convergeFrames: 0,
    converged: false,
    accumMode: 'reset',
    cubes: 0,
    backend: 'none',
    budget: 0,
    residentRows: 0,
    droppedRows: 0,
    filtersPending: false,
    gpuBytes: 0,
    levelBytes: 0,
    gpuName: null,
    heatScale: 1,
    budgetScale: 1,
    heatLevel: 1,
    lines: null,
  };

  initError: string | null = null;

  /**
   * Ruler state. Lives here rather than in the store because the cursor moves
   * with the mouse and the heat probe is read from the framebuffer — neither
   * belongs in React's update cycle.
   */
  readonly measure: MeasureState = { points: [], cursor: null, heat: null };
  measureEnabled = false;
  /** Click-to-inspect: the pick card's answers and the marker it draws. */
  /** The drawing buffer's size while a video renders at a size of its own; null: the canvas's (render/record.ts). */
  renderSize: { width: number; height: number } | null = null;
  readonly inspector = new Inspector();
  /** The drawn rows binned into places, for the heat labels and a pick's relative heat (render/heatField.ts). */
  readonly heatField = new HeatFieldService(() => this.heatReading());
  /** Which heat rows the last frame drew, for answering a click on one. */
  private drawn: DrawnRows | null = null;
  /** Only what lies under the ground is shown (`cut/under.ts`); null: not. */
  private underNow: Under | null = null;
  /** What the last frame cut away, of the level and of the data. */
  get cutDrawn(): CutDraw | null {
    return this.cutNow;
  }
  /** What lies under the ground shown: the ground itself is a faint trace. */
  private underGround(l: LevelDraw | null): LevelDraw | null {
    if (!l || !this.underNow || snapshot().slice.clipLevel === false) return l;
    return { ...l, opacity: Math.min(l.opacity, GROUND_GHOST), groundWireOpacity: Math.min(l.groundWireOpacity, GROUND_GHOST) };
  }
  /** The heat rows the last frame drew, for a count of them; null without heat. */
  rowsDrawn(): DrawnRows | null {
    const d = this.drawn;
    return d && { ...d };
  }
  /** The rows as the heat draws them: the dataset, or the near-miss heat's part of it (its own places, two more columns). */
  rowsDrawnOf(): Dataset | null {
    return this.heatRows ?? this.dataset;
  }
  /** The same as long as the same rows are drawn, wherever the cut is. */
  rowsKey(): string {
    const d = this.rowsDrawnOf();
    return this.drawn && d ? rowsSignature(d, snapshot().mode, this.drawn) : '';
  }
  /** Directional heat: the rows' bearings, the wedge and field settings, a clicked spot's directions. */
  private readonly directions = new DirectionController({
    dataset: () => this.dataset,
    rows: () => this.rowsDrawnOf(),
    drawn: () => this.drawn,
    heat: () => useStore.getState().heat,
    invalidate: () => this.invalidate(1),
  });
  /** The box replay's boxes as last built, for the same. */
  private pickCubes: PickContext['cubes'] = null;
  /**
   * World to clip in OpenGL's depth convention, whatever the backend: the
   * pick's projection, which also rejects what is past the near and far planes
   * and so must not see WebGPU's remapped depth.
   */
  private readonly pickViewProj = new Float32Array(16);
  private cursorPx: { x: number; y: number } | null = null;
  private overlayBuf: Float32Array = new Float32Array(0);
  /** The race tab's geometry, and what it was last built from. */
  private readonly raceScene = new RaceScene();
  /** The race tab's cars from a version 2 car file, drawn as figure instances (`carDraws.ts`). */
  private readonly raceCars = new RaceCars();
  private raceCarBatches: FigureBatch[] | null = null;
  private raceBuiltFrom: RaceState | null = null;
  private raceBuiltAt = Number.NaN;
  private raceBuiltHover: number | null = null;
  private raceWasTab = false;
  /** The world the camera is in: the data's (heat, match, board), a lap's, or the vehicle's. */
  private cameraWorld: 'data' | 'race' | 'vehicle' = 'data';
  /** The camera each world was left with. */
  private readonly worldCameras = new Map<string, CameraStash>();
  /** The tactics board's geometry, and where on the level the pointer is while a board tool wants it. */
  private readonly boardScene = new BoardScene();
  /** The vehicle heatmap's figure and its turntable. */
  private vehicleStage = new VehicleStage();
  /** Box replay as figures. */
  private readonly figureReplay = new FigureReplay();
  /** Smokes, fires and the bomb from the event rows, in box replay. */
  private readonly effects = new EffectLayer();
  /** Box replay's motion between samples: smooth curves and shortest-arc attitudes (figures/motion.ts). */
  private readonly motion = new MotionRefiner();
  /** The trails' curve of samples where there is no motion model (`sampleTrailCurve.ts`). */
  private readonly sampleCurves = new SampleCurves();
  private readonly followSample = emptySample();
  /** The GPU tracks the last frame placed its units from, for the follow camera. */
  private lastGpuStore: GpuTrackStore | null = null;
  /** The team palette the units were coloured with (`render/colors.ts`). */
  private paletteShown: string | null = null;
  /** Weapons, shots, hits and kills in box replay (render/weapons.ts). */
  private readonly weapons = new WeaponLayer();
  /** The weapons' balls this frame, as instances (`WeaponView.balls`). */
  private readonly weaponBalls = new InstanceBatches();
  private readonly weaponTris = new VertexBuffer();
  /** Fires burning on units, from the data's fire_on to fire_off (figures/fires.ts); the GPU tracks' own triangles. */
  private readonly fireLayer = new FireLayer(inApp ? Infinity : MAX_FIRES);
  private readonly fireTris = new VertexBuffer();
  /** Per person: the live track it is this frame (CPU path), valid where its stamp is this frame's. */
  private fireSlot = new Int32Array(0);
  private fireSeen = new Int32Array(0);
  private fireStamp = 0;
  private fireStore: GpuTrackStore | null = null;
  private fireFigureScale = 1;
  private fireF32Of: Uint32Array | null = null;
  private fireF32: Float32Array = new Float32Array(0);
  private fireMinPixels = 0;
  private readonly fireTrackPose = emptyPose();
  private readonly fireView: FireView = {
    t: 0,
    eye: [0, 0, 0],
    pixelSize: () => 0,
    units: 1,
    poseOf: (p, body, out) => this.firePose(p, body, out),
    matchOf: () => (this.dataset ? matchOfRow(this.dataset, this.poseRow) : ANY_MATCH),
    shown: (p) => this.effectScope === SCOPE_ALL || (this.effectScope !== SCOPE_NONE && (this.together?.ofPerson[p] === this.effectScope || this.together?.ofPerson[p] === -1)),
  };
  /** The loaded matches as they play together, and whose explosions, shots, smoke and fires are drawn (`match/together.ts`). */
  private together: Together | null = null;
  private effectScope = SCOPE_ALL;
  /** Whose effects are drawn now, for the view's note and the probes. */
  get effectsShown(): { scope: number; atOnce: number; label: string } {
    return { scope: this.effectScope, atOnce: this.together?.atOnce ?? 1, label: this.effectScope >= 0 ? (this.together?.labels[this.effectScope] ?? '') : '' };
  }

  /** The heroes' abilities in the world (`abilityFx.ts`), and what the last frame drew of them. */
  private readonly abilityFx = new AbilityFx();
  private abilityDraw: AbilityFxDraw | null = null;
  private abilitySig = '';
  /** This frame's areas and effects, for the probes. */
  get abilitiesDrawn(): AbilityFxDraw | null {
    return this.abilityDraw;
  }
  private readonly abilityView: FxView = {
    t: 0,
    shown: [],
    doings: null,
    metre: 1,
    scale: 1,
    eye: [0, 0, 0],
    dpr: 1,
    now: (p) => {
      const k = p >= 0 ? this.trackOf(p) : undefined;
      return k ? [k.x, k.y, k.z] : null;
    },
    body: (p) => ((this.figureReplay.drawnLength.get(p) ?? 1.8) / 1.8) * (this.figureReplay.drawnScale.get(p) ?? 1) * Math.max(0.01, useStore.getState().team.figureScale),
    aimed: (x) => placeOf(this.dataset!, x.use),
    then: (x) => {
      const d = this.dataset!;
      return [d.px[x.use.row], d.py[x.use.row], d.pz[x.use.row]];
    },
    person: (target, row) => targetPerson(this.dataset!, target, catalogName, row),
    match: (row) => matchOfRow(this.dataset!, row),
    colour: iconRgb,
    side: (p) => unitColor(this.dataset!, p),
    says: (id) => {
      const it = catalogItem(id);
      return it ? { name: it.name, owner: it.owner, what: it.area?.what } : null;
    },
    mine: (o) => (this.effectScope === SCOPE_ALL || this.together?.ofPerson[o.person] === this.effectScope) && (!(this.fxSession >= 0) || !this.dataset?.sessionId || this.dataset.sessionId[o.row] === this.fxSession),
    ranges: 'followed',
    followed: null,
    rings: true,
    targets: true,
    effects: true,
  };
  private fxSession = -1;

  /** Whether the replay shows the heroes' abilities at all now. */
  private showsAbilities(s: ReturnType<typeof snapshot>): boolean {
    return s.mode === 'team' && s.team.abilities !== false && s.timeline.mode === 'play' && !!this.dataset;
  }

  /** What of the abilities' picture changes with the view and the playhead still. */
  private abilitySigNow(s: ReturnType<typeof snapshot>): string {
    const d = this.dataset;
    if (!d || !this.showsAbilities(s)) return '';
    const k = s.team;
    return `${!!abilityUsesSoon(d)}|${!!doingsSoon(d)}|${iconColoursRead()}|${catalogInstalls()}|${k.abilityRings}|${k.abilityTargets}|${k.abilityEffects}|${k.abilityRanges}|${useReplayStore.getState().follow}`;
  }

  /** This frame's areas and effects of the heroes' abilities; null: none. */
  private frameAbilities(s: ReturnType<typeof snapshot>, t: number): AbilityFxDraw | null {
    const d = this.dataset;
    if (!d || !this.showsAbilities(s)) return null;
    this.fxSession = s.team.session;
    const shown = abilitiesNow(d, t, this.effectScope, s.team.session);
    const doings = doingsSoon(d);
    if (!shown.length && !doings?.objects.length) return null;
    Object.assign(this.abilityView, {
      t,
      shown,
      doings,
      metre: unitsPerMetre(d),
      scale: d.axes?.scale || 1,
      eye: [this.camPos[0], this.camPos[1], this.camPos[2]],
      dpr: this.canvas.height / Math.max(1, this.cssSize()[1]) || 1,
      ranges: s.team.abilityRanges ?? 'followed',
      followed: useReplayStore.getState().follow,
      rings: s.team.abilityRings !== false,
      targets: s.team.abilityTargets !== false,
      effects: s.team.abilityEffects !== false,
    });
    return this.abilityFx.build(this.abilityView);
  }

  /** Works out `effectScope` for this frame: the match of the unit followed, else of the one selected. */
  private findEffectScope(s: ReturnType<typeof snapshot>, d: Dataset): void {
    const m = (this.together = togetherSoon(d));
    if (!m?.ids) {
      this.effectScope = m ? SCOPE_ALL : SCOPE_NONE;
      return;
    }
    const r = useReplayStore.getState();
    let person = r.follow ?? -1;
    if (person < 0 && r.selected) {
      // A player's lives, over every match he played in: the one here now.
      const lives = unitsSoon(d)?.byKey.get(r.selected)?.persons ?? [];
      const live = this.liveTracks.find((x) => lives.includes(x.person));
      person = live?.person ?? lives[0] ?? -1;
    }
    const row = person >= 0 ? (this.liveTracks.find((x) => x.person === person)?.row ?? -1) : -1;
    this.effectScope = effectScopeOf(m, s.team.effects ?? 'auto', s.team.session, person, row);
  }
  /** Marks where shots struck the units (figures/hitmarks.ts), onto the same triangles as the fires. */
  private readonly hitMarkLayer = new HitMarkLayer(inApp ? Infinity : MAX_MARKS);
  /** The fires and hit marks as each video member's camera sees them (`memberEffects.ts`): layers of their own, the host's picks kept. */
  private readonly memberFireLayer = new FireLayer(inApp ? Infinity : MAX_FIRES);
  private readonly memberMarkLayer = new HitMarkLayer(inApp ? Infinity : MAX_MARKS);
  private readonly memberWeapons = new WeaponLayer();
  /** Where units out of sight were last seen (fog of war "Last known", `figures/lastKnown.ts`), onto the frame's triangles. */
  private readonly lastKnown = new LastKnownLayer();
  private readonly memberLastKnown = new LastKnownLayer();
  private readonly lastKnownTris = new VertexBuffer();
  /** This frame's last-known marks: built from (the motion model, who is shown); null: none. */
  private lastKnownAt: { m: MotionModel; view: LastKnownView; base: number } | null = null;
  /** Rings under units whose place was worked out, not recorded (`figures/workedOutMarks.ts`), after the last-known marks. */
  private readonly workedOut = new WorkedOutMarks();
  private readonly memberWorkedOut = new WorkedOutMarks();
  private workedOutAt: { m: MotionModel; view: WorkedOutView; base: number } | null = null;
  /** This frame's weapons (CPU path): the triangles' vertices before them and what they were built from, for the members' builds. */
  private weaponsAt: { base: number; d: Dataset; view: WeaponView; live: LiveBoxes } | null = null;
  private readonly memberTriBufs = new Map<string, VertexBuffer>();
  private memberTris: MemberTris[] | null = null;
  /**
   * This frame's effects that go by the camera (`drawFires`, `drawHitMarks`): the scene triangles' vertices before
   * them, the GPU tracks they were placed by and the playhead. Null: none built this frame.
   */
  private effectsAt: { base: number; store: GpuTrackStore | null; t: number; fires: boolean; marks: HitMarks | null } | null = null;
  /** While a member's effects are built on the CPU path: that member's drawn size per person (`figures/replay.ts` drawnScale). */
  private poseScales: Map<number, number> | null = null;
  /** The longest frame's share of the hit marks, ms: working them out, drawing them; frames they were not ready. */
  readonly hitMarkStats = { steps: stepStats, workMs: 0, drawMs: 0, pending: 0, marks: 0, vehicles: 0, placed: 0, draws: new Float32Array(2048), n: 0 };
  /** Per person: the figure it was placed as this frame (CPU path), valid where its stamp is this frame's. */
  private markSlot = new Int32Array(0);
  private markSeen = new Int32Array(0);
  private markStamp = 0;
  /** The row of the unit the last `firePose` placed. */
  private poseRow = -1;
  /** The GPU track `firePose` read last. */
  private fireTrack = -1;
  private readonly markView: MarkView = {
    t: 0,
    seconds: Infinity,
    float: false,
    session: -1,
    eye: [0, 0, 0],
    pixelSize: () => 0,
    units: 1,
    markScale: 1,
    poseOf: (p, body, out) => this.markPose(p, body, out),
    dataset: null as unknown as Dataset,
    kindOfRow: (row) => (this.dataset && row >= 0 && row < this.dataset.count ? this.figureReplay.kindOf(this.dataset, row) : null),
  };
  /** The trails where the renderer keeps none itself: a browser's, `TRAIL_VERTS` at most. */
  /** The raw samples' boxes, kept on the graphics card (`sampleBoxes.ts`). */
  private readonly sampleBoxes = new SampleBoxes();
  private readonly ownTrails = new OwnTrails(inApp ? Infinity : TRAIL_VERTS);
  private figureTris: { data: Float32Array; count: number } | null = null;
  /** This frame's GPU tracks, when the GPU places the units (gpuTracks/). */
  private gpuTracksParams: GpuTracksParams | null = null;
  /** Below this many pixels at true size a GPU-placed unit is a dart; steered by the frame time. */
  private dartPx = 3;
  /** From how long on screen a GPU-placed figure is drawn in its full build (`figures/detail.ts`), raised while frames run late. */
  private fullPx = FULL_FROM_PX;
  /** From how long on screen a full-detail model's finest build is drawn (`figures/detail.ts`), raised while frames run late. */
  private finePx = FINE_FROM_PX;
  /** Since when the GPU tracks' frames run late (the last frame on time). */
  private gpuLateSince = 0;
  private detailReportAt = 0;

  /** The detail distance in force, for the settings (`figures/detailDistance.ts`), a few times a second. */
  private noteDetailNow(fullPx: number, now: number): void {
    if (now - this.detailReportAt < 250) return;
    this.detailReportAt = now;
    reportDistanceNow(effectiveDistance(useDetailDistance.getState().distance, fullPx));
  }

  /** The view's focal length in pixels; 0 in an orthographic view (the ground wire's fade, `groundWire.ts`). */
  private levelFocalPx(s: ReturnType<typeof snapshot>): number {
    if (this.camera.projection !== 'perspective') return 0;
    return Math.max(1, this.cssSize()[1]) / (2 * Math.tan((s.camera.fov * Math.PI) / 360));
  }

  /**
   * The finest builds' threshold this frame: raised at once while frames run late (a full-detail model is hundreds of
   * thousands of triangles), let down slowly (about a tenth in two seconds) while they keep the display's rate, so a
   * view that only just affords them does not swing between both.
   */
  private fineGovern(): number {
    this.finePx = governFine(this.finePx, this.frameMsAvg, this.figureVertices, fineFloorPx(useDetailDistance.getState().distance));
    return this.finePx;
  }
  /** From how long on screen a CPU-placed figure is drawn in its full build (`figures/detail.ts`); see `fullGovern`. */
  private cpuFullPx = FULL_FROM_PX;
  /** Vertices the CPU-placed figures' meshes came to last frame. */
  private figureVertices = 0;
  /**
   * The full builds' threshold of the CPU placing this frame, from what the last frame drew (`drawn`, vertices): raised
   * at once while frames run late or the figures come to more than `FIGURE_VERTEX_BUDGET` - two thousand game models
   * a few hundred thousand vertices each in view were 250 million a frame, 50 ms on a fast card - and let down slowly
   * while both have room. The far build's threshold rises with it (`farBelowPx`), so the nearest keep their detail.
   *
   * Raised for late frames alone, it comes down again as soon as frames are on time and the figures are under the
   * budget; raised for the vertices, only once they are well under it (70 %), or it would swing about the budget.
   * Until 2026-12-07 any raise waited for 70 %: two thousand pack units at 42 million vertices never came back from
   * one late frame (a hitch, a load), and the units next to the camera stayed in their coarse builds without their
   * atlases for good - in the app's viewport, whose page has a late frame now and then, always. Since 2026-12-12 a
   * late frame raises it only while the figures are a real share of the budget, and at most to 160 px (`governFull`).
   */
  private fullGovern(drawn: number, detail: string): number {
    const g = governFull({ px: this.cpuFullPx, forVertices: this.fullRaisedForVertices }, this.frameMsAvg, drawn, detail, fullFloorPx(useDetailDistance.getState().distance));
    this.cpuFullPx = g.px;
    this.fullRaisedForVertices = g.forVertices;
    return this.cpuFullPx;
  }
  /** The last raise of `cpuFullPx` came from the figures' vertices (not only late frames): it waits for 70 % to come down. */
  private fullRaisedForVertices = false;
  /** The rows the renderer was given: the dataset, or the near-miss heat's copy of it (`nearmiss/engineHeat.ts`). */
  private heatRows: Dataset | null = null;
  /** The routes line heat draws; none while the near misses are drawn alone, which are places and no routes. */
  private get routes(): LineData | null {
    return partOf(this.heatRows) ? null : this.lines;
  }
  /** Frame interval, ms, smoothed: what steers the GPU tracks' level of detail. */
  private frameMsAvg = 16;
  /** The level's automatic detail (`levelDetail.ts`). */
  private readonly levelAuto = new LevelGovernor();
  /** The bias this frame's level draws its placed things with (`PlantView.bias`). */
  levelDrawBias(): number {
    return levelBias(useLevelDetail.getState().detail, this.levelAuto.bias);
  }
  /**
   * Each frame's work on the main thread (the engine's whole frame, ms), as a ring: `n` written so far, frame i at
   * `cpu[i % cpu.length]`. Read by the frame-time check (tools/check-visual.mjs) beside `gpuFrames`.
   */
  readonly frameWork = { n: 0, cpu: new Float32Array(4096) };

  /** Whole frames' GPU time read so far, where the backend can time it (WebGL2 only while `timeFrames(true)`). */
  get gpuFrames(): { n: number; ms: Float32Array } | null {
    return (this.renderer as { gpuFrames?: { n: number; ms: Float32Array } | null } | null)?.gpuFrames ?? null;
  }

  /** Times whole frames on the GPU (a few queries a frame on WebGL2; WebGPU times its passes anyway). */
  timeFrames(on: boolean): void {
    const ft = (this.renderer as { frameTimer?: { enabled: boolean } } | null)?.frameTimer;
    if (ft) ft.enabled = on;
  }
  private readonly gpuPose = emptyPose();
  /** Box replay's figures as GPU instances this frame (`figures/instances.ts`). */
  private figureBatches: FigureBatch[] | null = null;
  /** The figures as each session member watching as video sees them (`memberFigures.ts`); null: none. */
  private memberFigures: MemberFigures[] | null = null;
  /** The video members' cameras the figures were last built for (`memberCamerasSig`). */
  private membersSig = '';
  /** The detail distance and figure settings the figures were last built with (`figureBuildSig`). */
  private figureSig = '';
  /**
   * Box replay's live tracks as last built: who, which row, where, which way
   * (box yaw). What the replay's labels and the follow camera read.
   */
  liveTracks: { person: number; row: number; x: number; y: number; z: number; yaw: number; pitch: number; q: number[] | null }[] = [];
  /** The units alive now that the cut takes away: not drawn and not labelled, so not in `liveTracks`, but in the match and somewhere (`trackOf`). */
  cutUnits: typeof this.liveTracks = [];

  /** Where a person is now, drawn or cut away; undefined for one not in the match. */
  trackOf(person: number): (typeof this.liveTracks)[number] | undefined {
    const is = (x: { person: number }) => x.person === person;
    return this.liveTracks.find(is) ?? this.cutUnits.find(is);
  }

  /** Whether the cut leaves a unit standing there. */
  private unitInCut(cut: Float32Array, x: number, y: number, z: number): boolean {
    return insideCut(cut, x, y, z) && (this.underNow?.at(x, y, z) ?? true);
  }
  /**
   * The caster's cut (FB12-M7, `subjectCut.ts`): the level above this height,
   * world units, is not drawn, so the units it films stay in sight; null for
   * none. Set each frame by the caster's camera (ui/insights/CasterCinema.tsx).
   */
  subjectCut: number | null = null;
  /** The match replay's open roofs (`openRoofs.ts`): the height the level is cut at now, world units, or null. */
  private roofsAt: number | null = null;
  /** What is cut away this frame of the level and of the data (`cut/draw.ts`): the one cut everything drawn, labelled and clicked goes by. */
  private cutNow: CutDraw | null = null;
  /** The eye is inside the level's rooms: whole and solid, not opened (`openRoofs.ts`). */
  private inRooms = false;
  /** The eye is over the open level: drawn as a plan (`planLook.ts`). */
  private overPlan = false;
  /** This frame draws it so. */
  private planOn = false;
  private readonly rimsNear = new RimsNear();
  /** How the hole outlines went this frame (`rimsWay`): kept over an idle frame, which makes no lines. */
  private rimsHow: 'depth' | 'over' | 'none' = 'over';
  /** The hole outlines under that height, and what they were made of. */
  private rimsUnder: { of: Float32Array; y: number; lines: { data: Float32Array; count: number } | null } | null = null;
  /** Seconds of data still to make up while playing (a session member behind or ahead of the others), a little a frame. */
  catchUp = 0;
  /**
   * The session's playback clock, when this viewer plays in step with a session: the data time to show this
   * frame (from the shared start time, speed and the server's clock), or null when it does not drive playback.
   * One clock for everyone and for every layer: the playhead is read from it each frame, not added up from
   * frame times (a slow frame does not leave this viewer behind, and nothing has to catch up afterwards).
   */
  sessionClock: (() => number | null) | null = null;
  /** The line that clock plays from, without the moment of easing onto it: where a round ends is told by it, so for everyone alike. */
  sessionLine: (() => number | null) | null = null;
  /**
   * Live data (src/live): the newest rows are still coming, so playing past the data's end holds there and
   * goes on when they arrive, instead of stopping or starting over.
   */
  liveHold = false;
  /** A paused playhead eased to here (someone else dragging the timeline, a step at a time), or null. */
  glideTarget: number | null = null;
  /** The session's clock for the race replay and the tactics board's playback, as `sessionClock` is for the data's. */
  raceSessionClock: (() => number | null) | null = null;
  boardSessionClock: (() => number | null) | null = null;
  /** The seek the playhead last took (the timeline's `seekNonce`): a newer one in the store is not shown yet. */
  get seekShown(): number {
    return this.lastSeekNonce;
  }
  /** The replay's cockpit, fixed, padlock, target and satellite views (`followRig.ts`). */
  private readonly followRig = new FollowRig();
  /** The near plane the cockpit views ask for (data units), 0 for none. */
  private rigNear = 0;
  /** Velocity vectors, radar cones, locks and engagement domes (`tactical.ts`). */
  private readonly tactical = new TacticalLayer();
  /** Aim and shells (render/salvoLines.ts). */
  readonly salvos = new SalvoLayer();
  /** Near misses in the replay (render/nearMissLines.ts). */
  private readonly nearMisses = new NearMissLayer();
  /** The engagement ranges (`ranges/`) and this frame's, drawn by the renderer. */
  private readonly rangeLayer = new RangeLayer();
  private rangeDraw: import('./types').RangeDraw | null = null;
  /** The battles' objectives on the ground (`objectives.ts`); its labels are the page's. */
  readonly objectiveDraw = new ObjectiveLayerDraw();
  /** What the last frame showed of them and their zones' state at its playhead (the session probes compare these between viewers). */
  objectivesShown: readonly ObjectiveSource[] = [];
  objectiveStateShown = '';
  /** The playhead `objectiveStateShown` was worked out at (the last frame drawn, not the store's playhead). */
  objectiveStateAt = NaN;
  /** The level layout's spawn points one by one (`spawnMarks.ts`), and what the last frame drew of them. */
  private readonly spawnLayer = new SpawnMarkLayer();
  /** The data notes' pins (`notes/pins.ts`), drawn with the spawn markers. */
  readonly notePins = new NotePinLayer();
  /** Answers a click on the view at (x, y) CSS pixels when it lands on a note's pin; set by the notes layer. */
  notePinClick: ((x: number, y: number) => boolean) | null = null;
  /**
   * The marking tools' hold on the plain left button (`ui/marks/MarkInput.ts`): while `wants()`, a plain
   * left press, its drag and its release are theirs - not the camera's, not a pick. Everything else
   * (Shift/Ctrl/Alt held, the other buttons, the wheel, the keys) stays the camera's.
   */
  toolInput: {
    wants: () => boolean;
    down: (x: number, y: number) => void;
    move: (x: number, y: number) => void;
    up: (x: number, y: number) => void;
    /** A second finger came mid-gesture (marks/ink.ts): drop what the press began. */
    cancel?: () => void;
  } | null = null;
  private readonly markMerge = new MarkMerge();
  private spawnDrawn: SpawnMarkDraw | null = null;
  /** The objectives' lines over the heat, between frames that build them. */
  private objectiveTop: { data: Float32Array; count: number } | null = null;
  /** The places' and maneuvers' lines as one array, with a version that moves only when either set changes. */
  private staticTopCache: { lines: Float32Array | null; out: { data: Float32Array; count: number; version: number } | null; version: number } = { lines: null, out: null, version: 0 };
  /** The replay's objectives faintly over the picture (`objectiveXray`). */
  private xrayVerts = new Float32Array(0);
  /** The objectives' filled shapes' edges over the picture (`ObjectiveLayerDraw.top`), between frames that build them. */
  private objectiveTopTris: { data: Float32Array; count: number } | null = null;
  private gamesMerged: { games: unknown[]; lite: unknown[]; list: ObjectiveGame[] } | null = null;
  /** The follow camera as it last set the view (display space): the eased unit, its heading, the orbit, the pose. */
  private followCam: { person: number; fx: number; fy: number; fz: number; head: number; rel: number; yaw: number; pitch: number; px: number; py: number; pz: number } | null = null;
  /** Trails and drop lines together, reused frame to frame. */
  private dropBuf = new Float32Array(0);
  /** The tactical display's rings and ladders, appended to the trail lines. */
  private readonly lookBuf = { buf: new Float32Array(0) };
  /** Which persons are aircraft, per dataset: the ladders stand under those. */
  private airOf: { d: Dataset; air: Uint8Array } | null = null;
  /** `performance.now()` of the director's last cut: the tactical display flashes on it. */
  lookCutAt = -1e9;
  private boardCursor: { x: number; y: number; z: number } | null = null;
  /** Where the chase camera was, so it glides rather than jitters. */
  private chase: { x: number; y: number; z: number; yaw: number } | null = null;
  /** Where the unit the camera follows stands this frame, in the level's space, and its size (`followCut.ts`); size 0: nobody. */
  private readonly followAim = new Float64Array(3);
  private followAimSize = 0;
  private readonly followCutLanes = new Float32Array(FOLLOW_CUT_LANES);
  /** The opening's size on its way to the one the viewer set, and as this frame draws it. */
  private readonly opening = new OpeningGlide();
  private openingShare: number | null = null;
  /** The figures' cut this frame (`figureCutFor`), and how far short of the unit it ends (data units). */
  private readonly figureCutLanes = new Float32Array(FIGURE_CUT_LANES);
  /** The follow camera's way out from its pivot and where it is (`followEye`), kept for the frame. */
  private readonly followWay = new Float64Array(3);
  private readonly followEyeAt = new Float64Array(3);
  private readonly followFeet = new Float64Array(3);
  private followClear = 0;
  /** The follow camera's distance, pulled in front of walls (`followPull.ts`). */
  private readonly followPull = new FollowPull();
  private lastProbe = 0;

  /** Set when the preferred backend was unavailable, for display. */
  backendFallbackReason: string | null = null;

  /** Backend-specific diagnostics, when the backend exposes any. */
  get rendererDebug(): unknown {
    return (this.renderer as unknown as { debug?: unknown })?.debug ?? null;
  }

  /**
   * Read back the composited frame, when the backend supports it.
   *
   * The WebGPU backend needs this to be testable at all: headless Chromium
   * renders it correctly but never composites the canvas, so reading the canvas
   * gives a transparent black image no matter what was drawn.
   */
  /**
   * What the live backend can say about the GPU.
   *
   * Exposed so the memory budget can be sized from a real context instead of the
   * panel creating a throwaway one, which on a weak machine can evict the context
   * the app is drawing with.
   */
  /** Whether this renderer draws surface and volume heat (render/worldHeat.ts). */
  worldHeatSupported(): boolean {
    return !!this.renderer && 'worldHeatLimits' in this.renderer;
  }

  rendererInfo(): { gpuName: string | null; maxTextureSize: number; maxBufferBytes: number | null } | null {
    const r = this.renderer;
    if (!r) return null;
    return {
      gpuName: r.gpuName,
      maxTextureSize: r.gpuLimits.maxTextureSize,
      maxBufferBytes: r.gpuLimits.maxBufferBytes,
    };
  }

  captureFrame(): Promise<CapturedFrame | null> {
    if (!this.renderer?.captureFrame) return Promise.resolve(null);
    // A converged, unchanged view legitimately skips rendering entirely, so a
    // capture would wait for a frame that never comes. Force a few.
    this.forceRenderFrames = 4;
    return this.renderer.captureFrame();
  }

  /** Frames remaining that must render even if nothing changed. */
  private forceRenderFrames = 0;

  /** Force the next frame to redraw, e.g. after an external state change. */
  private readonly terrainPlanes = new Float32Array(20);

  /** A tiled terrain's nodes for this frame's camera, culled to the view (src/world/terrainStream.ts). */
  private terrainFrame(level: Level | null): FrameParams['terrain'] {
    if (level?.kind !== 'model' || !level.terrain) return null;
    const planes = frustumPlanes(this.viewProjArr, this.terrainPlanes);
    const box = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
    const frame = level.terrain.frame(this.camPos, (minX, minY, minZ, maxX, maxY, maxZ) => {
      box.minX = minX;
      box.minY = minY;
      box.minZ = minZ;
      box.maxX = maxX;
      box.maxY = maxY;
      box.maxZ = maxZ;
      return boxOutsideFrustum(planes, box);
    });
    return { stream: level.terrain, frame, colours: level.showTexture !== false };
  }

  /**
   * Draws heat from a tile pyramid (data too large to load, or a session
   * host's) under the rows, or stops with null. The caller owns the source.
   */
  setHeatTiles(source: HeatTileSource | null): void {
    this.heatTileSource = source;
    // Another source (a time window's): the heat drawn whole again, not taken for what the buffer holds.
    this.geometrySig = '';
    this.invalidate(2);
  }

  heatTiles(): HeatTileSource | null {
    return this.heatTileSource;
  }

  /** The octree the cloud is drawn from while no rows are loaded (`heatBricks/source.ts`), or none. */
  setHeatBricks(source: HeatBrickSource | null): void {
    this.heatBrickSource = source;
    this.brickMetered = '';
    this.invalidate(2);
  }

  heatBricks(): HeatBrickSource | null {
    return this.heatBrickSource;
  }

  /** Whether this renderer draws the cloud from heat bricks (it takes sums laid elsewhere). */
  brickCloudSupported(): boolean {
    return !!(this.renderer as { worldHeatUpload?: boolean } | null)?.worldHeatUpload;
  }

  /** The figures of a dataset built ahead of their first draw, a figure a step (`FigureReplay.warm`). */
  warmFigures(d: Dataset): Generator<number, void, void> {
    return this.figureReplay.warm(d);
  }

  invalidate(frames = 1): void {
    this.forceRenderFrames = Math.max(this.forceRenderFrames, frames);
  }

  constructor(readonly canvas: HTMLCanvasElement) {
    this.drawCanvas = canvas;
    this.budget = new BudgetController(snapshot().budget.splatsPerFrame);
    // Work too big for a frame (the GPU tracks, the motion model) goes a slice a frame from now on.
    sliceBudget.ms = SLICE_MS;
    // The far-off glyphs' atlas drawn in a worker now, not on the first frame that shows one.
    warmSymbolAtlas();
    // Pack models built in a worker and swapped in once on the GPU, never built or uploaded whole in a frame.
    installPackModels();
    setViewElement(canvas);
    this.detachInput = this.camera.attach(canvas);
    this.detachMeasure = this.attachMeasureInput(canvas);
    // What the wheel zooms toward: the level's surface under the pointer, else the action's floor.
    this.camera.depthAt = (x, y) => this.depthAt(x, y);
    // What a parallel view turns about: the level, else the data's floor, under the middle of the picture.
    this.camera.pivotAt = (x, y) => {
      const p = this.worldAt(x, y);
      if (!p) return null;
      const d = this.mirrorPoint(p.x, p.y, p.z);
      return new Vector3(d.x, d.y, d.z);
    };
    // A double click centres the view, but not where a tool takes it: the
    // board's drawing tools end a line with one, and the vehicle turntable
    // keeps its own centre.
    this.camera.onCentred = () => {
      this.inspector.clear();
      this.invalidate(2);
    };
    this.camera.dblFilter = () => {
      const tab = useRaceStore.getState().tab;
      return tab === 'vehicle' || (tab === 'plan' && usePlanStore.getState().tool !== 'select') || !!this.toolInput?.wants();
    };
    // The tactics board takes the left button for the Draw tool, whose drags draw rather than look,
    // and for shift-drag's box. Its keys take none of the camera's (shortcuts.test.ts).
    //
    // A marking tool in hand (`toolInput`) takes the plain left button too. Only the plain one: with Shift, Ctrl
    // or Alt held, and the right and middle buttons, the wheel and the keys, the camera moves as ever (user
    // 2026-12-20: with the session pen in hand the camera could not fly).
    this.camera.pressFilter = (e) => e.button === 0 && toolTakesPress(e, !!this.toolInput?.wants(), useRaceStore.getState().tab, usePlanStore.getState().tool);
    setTerrain((x, y, z, reach) => this.surfaceBelow(x, y, z, reach), 0);
    setGroundProbe(this.inspector.groundProbe());
    this.detachVolumes = this.attachVolumeInput(canvas);
  }

  // ---------------------------------------------------------------- volumes

  /** Drawing and editing the user's volumes on the view (volumes/gestures.ts). */
  readonly volumeGestures = new VolumeGestures({
    ground: (sx, sy) => {
      const p = this.worldAt(sx, sy);
      return p ? [p.x, p.y, p.z] : null;
    },
    plane: (sx, sy, y) => {
      const p = this.planeAt(sx, sy, y);
      return p && [p.x, p.y, p.z];
    },
    toScreen: (p) => this.toScreen(p[0], p[1], p[2]),
    vertical: (sx, sy, x, z) => {
      const ray = this.rayAt(sx, sy);
      if (!ray) return null;
      return rayToVertical([ray.origin.x, ray.origin.y, ray.origin.z], [ray.dir.x, ray.dir.y, ray.dir.z], x, z);
    },
    dataset: () => this.dataset,
  });
  private detachVolumes: (() => void) | null = null;
  /** The volumes' left-button handlers, for a pen or a finger (marks/ink.ts): `down` says whether a volume took the press. */
  private volumePress: { down: (e: MouseEvent) => boolean; move: (e: MouseEvent) => void; up: (e: MouseEvent) => void; cancel: () => void } | null = null;
  /** Bumped when the volumes change, for the overlay's redraw. */
  private volumeRev = 0;
  /** The volumes filter as last packed, and what it was packed from. */
  private volumeDraw: VolumeDraw | null = null;
  private volumeDrawFrom: unknown = null;

  /** Whether something at a world point, `r` wide to every side, may be in the picture (the camera's sides; not how far it sees). */
  private readonly inSight = (x: number, y: number, z: number, r: number): boolean => {
    const m = this.pickViewProj;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    for (let i = 0; i < 2; i++) {
      // The side planes, row 3 plus and minus row i, each r of its own length wide.
      const at = m[i] * x + m[4 + i] * y + m[8 + i] * z + m[12 + i];
      for (const s of [1, -1]) if (w + s * at < -r * Math.hypot(m[3] + s * m[i], m[7] + s * m[4 + i], m[11] + s * m[8 + i])) return false;
    }
    return true;
  };

  /** A world point in CSS pixels of the canvas, or null behind the camera. */
  toScreen(x: number, y: number, z: number): [number, number] | null {
    const m = this.pickViewProj;
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 1e-9) return null;
    // What the parallel view's cut takes away has no place on screen: no label, no mark, no click.
    if (this.cutAway(x, y, z)) return null;
    const [w, h] = this.cssSize();
    return [((cx / cw) * 0.5 + 0.5) * w, (1 - ((cy / cw) * 0.5 + 0.5)) * h];
  }

  /**
   * The hit whose mark (figures/hitmarks.ts) is under a point of the canvas
   * (CSS pixels), the nearest of those drawn last frame within its size or
   * `slack` pixels; its index in `hitsOf(dataset).hits`, or -1.
   */
  hitMarkAt(cssX: number, cssY: number, slack = 4): number {
    const dr = this.hitMarkLayer.drawn;
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < dr.count; i++) {
      const x = dr.xyz[i * 3], y = dr.xyz[i * 3 + 1], z = dr.xyz[i * 3 + 2];
      const s = this.toScreen(x, y, z);
      if (!s) continue;
      const d = Math.hypot(s[0] - cssX, s[1] - cssY);
      if (d > slack + 40 || d >= bestD) continue;
      // The mark's own radius on screen: a point its radius off to the side.
      const e = this.toScreen(x + dr.radius[i], y, z);
      const r = e ? Math.hypot(e[0] - s[0], e[1] - s[1]) : 0;
      if (d <= Math.max(r, 3) + slack) {
        bestD = d;
        best = dr.hit[i];
      }
    }
    return best;
  }

  /** Whether the volume tools work on the current tab: the heatmap and the match views show the level. */
  private volumesLive(): boolean {
    const tab = useRaceStore.getState().tab;
    return tab === 'heat' || tab === 'match';
  }

  /**
   * Pointer and keys for the volume tools.
   *
   * On the window in the capture phase, so a press the tools take - drawing, or
   * on the selected volume's handles or body - is stopped before the camera's
   * own handlers see it: the view must not turn while a handle is dragged. A
   * press they do not take passes through untouched.
   */
  private attachVolumeInput(canvas: HTMLCanvasElement): () => void {
    const g = this.volumeGestures;
    let active = false;
    const at = (e: MouseEvent): [number, number] => {
      const r = canvas.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const mods = (e: MouseEvent) => ({ shift: e.shiftKey, alt: e.altKey });
    const onDown = (e: MouseEvent) => {
      if (e.target !== canvas || e.button !== 0 || !this.volumesLive()) return;
      const [x, y] = at(e);
      if (!g.down(x, y, mods(e))) return;
      active = true;
      e.stopPropagation();
      e.preventDefault();
      canvas.focus({ preventScroll: true });
      this.invalidate(2);
    };
    const onMove = (e: MouseEvent) => {
      if (!active && (e.target !== canvas || !this.volumesLive())) return;
      const [x, y] = at(e);
      const before = g.version;
      g.move(x, y, mods(e));
      if (g.version !== before) this.invalidate(2);
    };
    const onUp = (e: MouseEvent) => {
      if (!active || e.button !== 0) return;
      active = false;
      const [x, y] = at(e);
      g.up(x, y, mods(e));
      this.invalidate(2);
    };
    const onDbl = (e: MouseEvent) => {
      if (e.target !== canvas || !this.volumesLive()) return;
      if (g.dblclick()) {
        e.stopPropagation();
        e.preventDefault();
        this.invalidate(2);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (!this.volumesLive()) return;
      // Undo and redo are the marks' while the marking bar is open, unless a volume is being worked on.
      const vs = useVolumeStore.getState();
      if (marksTakeUndo(e, !!vs.drawing || !!vs.selected || g.busy)) return;
      // Not while typing, and a letter only with the view focused (ui/viewKeys.ts).
      if (!viewKey(e)) return;
      if (g.key(e)) {
        e.stopPropagation();
        e.preventDefault();
        this.invalidate(2);
      }
    };
    const unsub = useVolumeStore.subscribe((s, prev) => {
      if (s.volumes !== prev.volumes || s.selected !== prev.selected || s.filter !== prev.filter || s.drawing !== prev.drawing) {
        this.volumeRev++;
        // A tool put down from the panel mid-polygon drops the polygon.
        if (!s.drawing && prev.drawing && g.busy) g.cancel();
        this.invalidate(2);
      }
    });
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
    window.addEventListener('dblclick', onDbl, true);
    window.addEventListener('keydown', onKey, true);
    // A pen or one finger works the volumes as the left button does (marks/ink.ts routes them here first).
    this.volumePress = {
      down: (e) => {
        onDown(e);
        return active;
      },
      move: onMove,
      up: onUp,
      cancel: () => {
        if (!active) return;
        active = false;
        g.dropDrag();
        this.invalidate(2);
      },
    };
    return () => {
      this.volumePress = null;
      unsub();
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('dblclick', onDbl, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }

  /** The volumes' block as the running renderer reads it. */
  private volumeLayout() {
    return this.live.backend === 'webgl2' ? GL_VOLUMES : GPU_VOLUMES;
  }

  /**
   * The volumes filter for this frame, packed for the heat shaders: rebuilt
   * only when the volumes or the filter change. A volume someone else in the
   * session moves is where it is drawn, frame by frame, as one moved here is.
   */
  private frameVolumes(): VolumeDraw | null {
    const v = useVolumeStore.getState();
    const volumes = shownVolumes();
    if (this.volumeDrawFrom !== volumes || (this.volumeDraw && this.volumeDraw.layout !== this.volumeLayout()) || this.volumeDraw?.mode !== (v.filter === 'inside' ? 1 : v.filter === 'outside' ? 2 : undefined)) {
      this.volumeDrawFrom = volumes;
      this.volumeDraw = packVolumes(volumes, v.filter, this.volumeLayout());
    }
    return this.volumesLive() ? this.volumeDraw : null;
  }

  /** The raw samples of this frame's window as boxes, as `filterCubes` keeps the live ones: in the volumes, not cut away. */
  private frameSamples(s: ReturnType<typeof snapshot>, renderer: Renderer, window: { list: Int32Array | null; lo: number; hi: number }, shown: (person: number) => boolean): void {
    const d = this.dataset;
    const cursor = this.cursor;
    if (!d || !cursor) return this.sampleBoxes.reset();
    const v = useVolumeStore.getState();
    const inside = this.volumesLive() ? volumeFilter(v.volumes, v.filter) : null;
    const cut = this.cutNow?.data ?? null;
    const follow = cut ? useReplayStore.getState().follow : null;
    const pid = d.personId;
    this.sampleBoxes.frame({
      dataset: d,
      ...window,
      owner: renderer,
      look: [s.teamVisibility, drawnFilters(s.filters), s.team.unitsHidden, cursor, cursor.colourRev, inside ? v.volumes : null, inside ? v.filter : null, cutKey(cut), cut ? this.underNow : null, follow],
      shown,
      colours: cursor.personColours,
      keep: inside || cut ? (row, x, y, z) => (!inside || inside(x, y, z)) && (!cut || this.unitInCut(cut, x, y, z) || (follow !== null && pid !== null && pid[row] === follow)) : null,
      room: sampleRoom(renderer.gpuBudgetBytes, renderer.gpuBytesUsed),
    });
  }

  /**
   * Drop the boxes outside the volumes filter from this frame's live boxes:
   * the box replay shows what the heat shows. Compacts in place, keeping each
   * box's row and motion pose with it; returns the new count.
   */
  private filterCubes(cubes: Float32Array, count: number, stride: number, rows: Int32Array, poses: Float32Array | null, posed: Uint8Array | null, exact: Float64Array | null = null): number {
    const v = useVolumeStore.getState();
    const keep = this.volumesLive() ? volumeFilter(v.volumes, v.filter) : null;
    // The cut takes whole units, by where they stand; the one followed stays whatever it is behind.
    const cut = this.cutNow?.data ?? null;
    this.cutUnits = [];
    if (!keep && !cut) return count;
    const follow = useReplayStore.getState().follow;
    const pid = this.dataset?.personId ?? null;
    let j = 0;
    for (let i = 0; i < count; i++) {
      const o = i * stride;
      if (keep && !keep(cubes[o], cubes[o + 1], cubes[o + 2])) continue;
      if (cut && !this.unitInCut(cut, cubes[o], cubes[o + 1], cubes[o + 2]) && !(follow !== null && pid && rows[i] >= 0 && pid[rows[i]] === follow)) {
        if (pid && rows[i] >= 0) this.cutUnits.push({ person: pid[rows[i]], row: rows[i], x: cubes[o], y: cubes[o + 1], z: cubes[o + 2], yaw: cubes[o + 6], pitch: cubes[o + 7], q: null });
        continue;
      }
      if (i !== j) {
        cubes.copyWithin(j * stride, o, o + stride);
        if (rows.length > i) rows[j] = rows[i];
        if (poses && poses.length >= (i + 1) * 4) poses.copyWithin(j * 4, i * 4, i * 4 + 4);
        if (posed && posed.length > i) posed[j] = posed[i];
        if (exact && exact.length >= (i + 1) * 3) exact.copyWithin(j * 3, i * 3, i * 3 + 3);
      }
      j++;
    }
    return j;
  }

  /**
   * Create the GPU backend.
   *
   * Separate from the constructor because WebGPU initialisation is asynchronous;
   * the input handlers are attached first so the camera works even if the
   * renderer fails.
   */
  async init(preference: BackendPreference = 'auto'): Promise<void> {
    this.backendPreference = preference;
    try {
      const created = await createRenderer(this.canvas, preference);
      if (this.disposed) {
        created.renderer.dispose();
        return;
      }
      this.renderer = created.renderer;
      nativeLabels.attach(created.renderer.drawsLabels ? this : null);
      this.backendFallbackReason = created.fallbackReason;
      this.live.backend = created.backend;
      this.live.gpuName = created.renderer.gpuName;
      useStore.getState().reportStats({ backend: created.backend });
      this.budgetTimer = setInterval(() => this.applyGpuBudget(), BUDGET_TICK_MS);
    } catch (err) {
      this.initError = err instanceof Error ? err.message : String(err);
    }
  }

  /**
   * The canvas the renderer draws on: the page's own (`canvas`, which keeps the input), or after a
   * recovery that could not use it again a fresh one laid exactly over it (`freshDrawCanvas`).
   */
  private drawCanvas: HTMLCanvasElement;

  /** The canvas the picture is on (`drawCanvas`): what goes over the picture goes after it in the page. */
  get paintCanvas(): HTMLCanvasElement {
    return this.drawCanvas;
  }

  /**
   * A canvas of its own for a renderer that cannot take the old one: a canvas keeps the first kind
   * of context it gave (a WebGPU canvas gives no WebGL2 context), and a lost WebGL2 context the
   * browser does not give back stays lost. Laid over the page's canvas, same box, input passing
   * through to it, before everything that goes over the picture; null outside a page.
   */
  private freshDrawCanvas(): HTMLCanvasElement | null {
    if (typeof document === 'undefined' || !this.canvas.parentElement) return null;
    const c = document.createElement('canvas');
    c.className = 'stage-draw';
    c.setAttribute('aria-hidden', 'true');
    Object.assign(c.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none' });
    c.width = this.drawCanvas.width;
    c.height = this.drawCanvas.height;
    this.canvas.insertAdjacentElement('afterend', c);
    return c;
  }

  /** The renderer draws on `c` from now on; a fresh canvas it no longer draws on goes. */
  private useDrawCanvas(c: HTMLCanvasElement): void {
    if (c === this.drawCanvas) return;
    if (this.drawCanvas !== this.canvas) this.drawCanvas.remove();
    this.drawCanvas = c;
  }

  /** The backend asked for at `init`, kept for a renderer made again (`recoverRenderer`). */
  private backendPreference: BackendPreference = 'auto';
  /** When a web renderer was last lost (`performance.now`), for `REPEAT_LOSS_MS`. */
  private webLostAt: number | null = null;
  /** When the native viewport was last lost, likewise. */
  private nativeLostAt: number | null = null;
  /** A renderer is being made in place of one that was lost (`recoverRenderer`). */
  private recovering = false;
  /**
   * A fresh renderer took over (`recoverRenderer`): 2, the next frame says the rows go up again
   * (painted before the upload holds the thread, as a load's announcement is); 1, that frame
   * hands it everything the old one had (`rebindRenderer`); 0, nothing owed.
   */
  private rebind = 0;
  /** Fires once a lost renderer was replaced (`ok`) or could not be (the app shows a notice). */
  onRendererRecovered: ((ok: boolean, from: BackendKind, to: BackendKind | null, reason: string) => void) | null = null;

  /**
   * The runtime safety net: the renderer can no longer draw (the native viewport's GPU device
   * was lost or its thread stopped, the web's WebGPU device was lost, or its WebGL2 context), so a
   * web renderer - WebGPU, else WebGL2 - takes over without a reload. A native viewport is started
   * again first, once a minute at most. The data, the level, the
   * view and every setting stay as they are; the next frame sends them to the new renderer
   * (`rebindRenderer`). Never a way around the native viewport: only a technical error gets here.
   *
   * The same canvas where it can be: a lost WebGL2 context once the browser gives it back
   * (`contextRestored`, up to `CONTEXT_RESTORE_MS`); else, and when the canvas cannot give the
   * context needed (WebGPU lost for good on a WebGPU canvas: WebGL2), a fresh canvas over it.
   */
  private async recoverRenderer(reason: string): Promise<void> {
    const old = this.renderer;
    if (this.recovering || this.disposed || !old) return;
    this.recovering = true;
    const from = old.kind;
    // eslint-disable-next-line no-console
    console.error(`3DHeat: the ${from} renderer stopped (${reason}); it is started again, or the web engine takes over`);
    this.stop();
    this.renderer = null;
    nativeLabels.attach(null);
    // Asked before the old one lets go of its canvas: the browser may give the context back meanwhile.
    const restored = (old as { contextRestored?: (ms: number) => Promise<boolean> }).contextRestored?.(CONTEXT_RESTORE_MS);
    try {
      old.dispose();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('3DHeat: the lost renderer did not let go cleanly', err);
    }
    let to: BackendKind | null = null;
    try {
      // A lost native viewport: the web engine (its preference may have been 'native'). A lost WebGPU device: a fresh one, else WebGL2.
      // A WebGPU device lost again soon after the last one (a device that keeps going): WebGL2 now,
      // not another round of the same.
      const now = performance.now();
      const again = from === 'webgpu' && this.webLostAt !== null && now - this.webLostAt < REPEAT_LOSS_MS;
      if (from !== 'native') this.webLostAt = now;
      const preference = this.backendPreference === 'webgl2' || again ? 'webgl2' : 'auto';
      let target = this.drawCanvas;
      if (restored && !(await withTimeout(restored, CONTEXT_RESTORE_MS + 2000, 'the context').catch(() => false))) target = this.freshDrawCanvas() ?? target;
      let created: Awaited<ReturnType<typeof createRenderer>>;
      try {
        // A native viewport lost is started once more; lost again soon after, the web engine draws.
        const native = from === 'native' && (this.nativeLostAt === null || now - this.nativeLostAt >= REPEAT_LOSS_MS);
        if (from === 'native') this.nativeLostAt = now;
        const restarted = native ? await this.restartNative(target) : null;
        created = restarted ?? (await withTimeout(createRenderer(target, preference, { web: true }), RECOVER_CREATE_MS, 'the renderer'));
      } catch (err) {
        // The canvas holds a context of another kind (or one still lost): WebGL2 on a fresh canvas.
        if (target !== this.drawCanvas) target.remove();
        const fresh = target === this.drawCanvas ? this.freshDrawCanvas() : null;
        if (!fresh) throw err;
        try {
          created = await withTimeout(createRenderer(fresh, 'webgl2', { web: true }), RECOVER_CREATE_MS, 'WebGL2');
        } catch (again) {
          fresh.remove();
          throw again;
        }
        target = fresh;
      }
      if (target !== this.drawCanvas && !this.disposed) this.useDrawCanvas(target);
      else if (target !== this.drawCanvas) target.remove();
      if (this.disposed) {
        created.renderer.dispose();
        return;
      }
      this.renderer = created.renderer;
      nativeLabels.attach(created.renderer.drawsLabels ? this : null);
      to = created.backend;
      this.backendFallbackReason = reason;
      this.live.backend = created.backend;
      this.live.gpuName = created.renderer.gpuName;
      useStore.getState().reportStats({ backend: created.backend });
      this.rebind = 2;
      this.start();
      this.invalidate(2);
    } catch (err) {
      this.initError = err instanceof Error ? err.message : String(err);
      this.live.backend = 'none';
      // eslint-disable-next-line no-console
      console.error(`3DHeat: no web renderer could take over: ${this.initError}`);
    } finally {
      this.recovering = false;
    }
    this.onRendererRecovered?.(to !== null, from, to, reason);
  }

  /** The native viewport started again after a loss (or what draws in its place); null when nothing came in time (what comes later is let go). */
  private async restartNative(canvas: HTMLCanvasElement): Promise<Awaited<ReturnType<typeof createRenderer>> | null> {
    const start = createRenderer(canvas, 'native');
    try {
      return await withTimeout(start, RECOVER_CREATE_MS, 'the native viewport');
    } catch (err) {
      void start.then((c) => c.renderer.dispose(), () => {});
      // eslint-disable-next-line no-console
      console.warn(`3DHeat: the native viewport did not start again: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /**
   * Test hook (probes, unit tests; nothing in the UI calls it): the renderer's GPU device lost, as a
   * driver reset would. WebGL2: its context, given back after `restoreMs` (none: kept lost).
   */
  simulateDeviceLoss(kind?: 'device' | 'panic', restoreMs?: number): boolean {
    const r = this.renderer as { simulateDeviceLoss?: (kind?: 'device' | 'panic', restoreMs?: number) => void } | null;
    if (!r?.simulateDeviceLoss) return false;
    r.simulateDeviceLoss(kind, restoreMs);
    return true;
  }

  /**
   * A fresh renderer (`recoverRenderer`) gets what the lost one had: the rows, the level, line
   * heat's routes; every signature that says "already sent" is forgotten, so the frame draws
   * everything anew. The playhead, the camera and the exposure stay: nothing of this is a new load.
   */
  private rebindRenderer(renderer: Renderer, s: ReturnType<typeof snapshot>): void {
    this.rebind = 0;
    renderer.gpuBudgetBytes = effectiveGpuBudget(s.budget.gpuBudgetBytes, s.budget.gpuBudgetMax, s.budget.gpuBudgetLive);
    // What changed meanwhile goes by the usual paths below (a new load, another level).
    if (this.dataset && s.dataset === this.dataset) {
      renderer.setDataset(this.heatRows ?? this.dataset);
      useStore.getState().setLoad({ active: false, label: '', fraction: null, rowsSoFar: this.dataset.count, error: null });
    }
    this.live.residentRows = renderer.residentRows;
    this.live.droppedRows = renderer.droppedRows;
    if (this.level && this.damage.drawn(s.level) === this.level) renderer.setLevel(this.level);
    if (this.routes && s.dataset === this.dataset) renderer.setLines(this.routes, s.lines);
    this.live.gpuBytes = renderer.gpuBytesUsed;
    // The world tiles and the bearings go again by the renderer's identity (`tilesRenderer`, `DirectionController.update`).
    this.filterCache = new WeakMap();
    this.worldFrames.clear();
    this.worldWasOn = false;
    this.worldWasShown = false;
    this.geometrySig = '';
    this.windowSig = '';
    this.compositeSig = '';
    this.lutSig = '';
    this.curveSig = '';
    this.accumFrames = 0;
    this.accumRowLo = -1;
    this.accumRowHi = -1;
    this.sceneAgain.reset();
    this.forceRenderFrames = Math.max(this.forceRenderFrames, 2);
  }

  private detachMeasure: (() => void) | null = null;

  /**
   * Ruler input.
   *
   * Deliberately separate from the camera's handlers: the camera claims drag for
   * look, so a measurement click has to be distinguished from the start of a
   * drag by movement, not by button.
   */
  private attachMeasureInput(canvas: HTMLCanvasElement): () => void {
    let downAt: { x: number; y: number } | null = null;
    /**
     * How far the pointer travelled while the button was down.
     *
     * Summed from the movement deltas rather than read off the client
     * position at release, because the camera takes a pointer lock on press:
     * under the lock the client position stays where the press was, so a long
     * drag would end where it began and read as a click.
     */
    let travel = 0;

    const toCanvas = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const onMove = (e: MouseEvent) => {
      this.cursorPx = toCanvas(e);
    };
    /** Whether the pointer was locked at the last movement: the first event after the lock comes or goes can carry the jump to where the lock parks it, which is no movement of the hand. */
    let wasLocked = false;
    const onTravel = (e: MouseEvent) => {
      const locked = document.pointerLockElement === canvas;
      const jump = locked !== wasLocked;
      wasLocked = locked;
      if (downAt && !jump) travel += Math.abs(e.movementX) + Math.abs(e.movementY);
    };
    const onLeave = () => {
      this.cursorPx = null;
      this.measure.cursor = null;
      this.measure.heat = null;
    };
    /** A freehand stroke under way on the board (the Draw tool, button down). */
    let stroking = false;
    /** A marking tool has the press (`toolInput`), until the button is let go. */
    let marking = false;
    /**
     * Whether the press found the view without the keyboard: the first click
     * on it only gives it the focus (ui/viewKeys.ts), and opens no pick card -
     * the click the key sheet asks for before the keys was also a pick.
     */
    let focusing = false;
    /** The window lost the focus since the last press: the press that brings it back only focuses too. */
    let windowLeft = false;
    const onWindowBlur = () => {
      windowLeft = true;
    };
    const onDown = (e: MouseEvent) => {
      downAt = toCanvas(e);
      travel = 0;
      focusing = document.activeElement !== canvas || windowLeft;
      windowLeft = false;
      // Given here rather than left to the browser: a handler that takes the
      // press can stop the default, focus and all.
      if (document.activeElement !== canvas) canvas.focus({ preventScroll: true });
      marking = plainLeft(e) && !!this.toolInput?.wants();
      if (marking) {
        this.boardBox = null;
        stroking = false;
        this.toolInput!.down(downAt.x, downAt.y);
        return;
      }
      const board = usePlanStore.getState();
      const drawing = plainLeft(e) && useRaceStore.getState().tab === 'plan' && board.tool === 'draw';
      this.boardBox = !drawing && this.camera.pressFilter?.(e) ? { x0: downAt.x, y0: downAt.y, x1: downAt.x, y1: downAt.y } : null;
      stroking = false;
      if (drawing && board.drawStyle.kind !== 'circle') {
        const at = this.worldAt(downAt.x, downAt.y);
        if (at) {
          board.beginStroke(at);
          stroking = !!usePlanStore.getState().stroke;
        }
      }
    };
    const onBoxMove = (e: MouseEvent) => {
      if (marking) {
        const p = toCanvas(e);
        this.toolInput?.move(p.x, p.y);
        return;
      }
      if (stroking) {
        const p = toCanvas(e);
        const at = this.worldAt(p.x, p.y);
        if (at) usePlanStore.getState().extendStroke(at);
        return;
      }
      if (!this.boardBox) return;
      const p = toCanvas(e);
      this.boardBox = { ...this.boardBox, x1: p.x, y1: p.y };
    };
    /** The board's last click, for telling a double click itself: the camera's pointer lock on each press can eat the browser's. */
    let boardLast: { t: number; x: number; y: number } | null = null;
    const onUp = (e: MouseEvent) => {
      // On the board a right click (not a right drag, which looks) ends what is being drawn.
      if (e.button === 2 && downAt && useRaceStore.getState().tab === 'plan') {
        const at = toCanvas(e);
        const moved = Math.max(travel, Math.hypot(at.x - downAt.x, at.y - downAt.y));
        downAt = null;
        if (moved <= 4) usePlanStore.getState().finish();
        return;
      }
      if (e.button !== 0 || !downAt) return;
      if (marking) {
        marking = false;
        downAt = null;
        const p = toCanvas(e);
        this.toolInput?.up(p.x, p.y);
        return;
      }
      if (stroking) {
        stroking = false;
        downAt = null;
        usePlanStore.getState().endStroke();
        return;
      }
      const from = downAt;
      const at = toCanvas(e);
      // Anything past a few pixels was a camera drag, not a click.
      const moved = Math.max(travel, Math.hypot(at.x - from.x, at.y - from.y));
      downAt = null;
      const box = this.boardBox;
      this.boardBox = null;
      if (box && Math.hypot(box.x1 - box.x0, box.y1 - box.y0) > 4) {
        this.boardBoxSelect(box);
        return;
      }
      if (moved > 4) return;
      // The tactics board owns clicks on its tab.
      if (useRaceStore.getState().tab === 'plan') {
        const now = performance.now();
        const board = usePlanStore.getState();
        const drawing = !!board.draft || (board.tool === 'measure' && !!board.measure && !board.measure.done);
        if (drawing && boardLast && now - boardLast.t < 450 && Math.hypot(from.x - boardLast.x, from.y - boardLast.y) < 8) {
          // The second click of a double click: the first put the last point down; this ends it.
          boardLast = null;
          board.finish();
          return;
        }
        boardLast = { t: now, x: from.x, y: from.y };
        this.boardClick(from.x, from.y, e.shiftKey);
        return;
      }
      // The vehicle heatmap's clicks pick a hit; not the click that only gave the view the keyboard.
      if (useRaceStore.getState().tab === 'vehicle') {
        if (!focusing) this.vehicleStage.click(from.x, from.y, canvas.clientWidth, canvas.clientHeight, this.pickViewProj);
        return;
      }
      // The ruler, when on, owns the click; picking waits until it is off, so
      // placing a ruler point never also opens a card.
      if (this.measureEnabled) {
        const p = this.measure.cursor;
        if (p) this.measure.points.push({ ...p });
        return;
      }
      // A click on a note's pin opens the note (ui/notes/NotesLayer.tsx), ahead of the volumes and the pick.
      if (this.notePinClick?.(from.x, from.y)) return;
      // A click on a volume selects it, for its handles; elsewhere it deselects.
      if (this.volumesLive() && this.volumeGestures.click(from.x, from.y)) return;
      // A click that only gave the view the keyboard picks nothing: tools
      // (the board, the ruler, a note's pin, a volume) take it, a pick waits.
      if (focusing) return;
      if (useInspectStore.getState().pickOnClick) this.pickAt(from.x, from.y);
    };
    const onContext = (e: MouseEvent) => {
      // On the board a right click ends what is being drawn: on its button's release (above), as under the camera's pointer lock no menu event may come.
      if (useRaceStore.getState().tab === 'plan') {
        e.preventDefault();
        return;
      }
      if (!this.measureEnabled) return;
      e.preventDefault();
      // Right-click removes the last point; empties the ruler when it runs out.
      this.measure.points.pop();
    };

    // A pen or one finger (no. 40, marks/ink.ts): the volumes first, as their mouse handlers come first, then the
    // board's and the marks' own handlers here, with the pointer event as the press. Where the left button would
    // draw (the camera's `pressFilter`) one pointer draws; elsewhere it moves the view and a tap clicks. Two
    // fingers always move the map.
    let inkVolume = false;
    const ink = new InkPointers({
      takes: (e) => inkVolume || !!this.camera.pressFilter?.(e),
      down: (e) => {
        inkVolume = !!this.volumePress?.down(e);
        if (inkVolume) return;
        onMove(e);
        onDown(e);
      },
      move: (e) => {
        if (inkVolume) return this.volumePress?.move(e);
        onMove(e);
        onBoxMove(e);
      },
      up: (e) => {
        if (inkVolume) {
          inkVolume = false;
          return this.volumePress?.up(e);
        }
        onUp(e);
      },
      cancel: () => {
        if (inkVolume) {
          inkVolume = false;
          return this.volumePress?.cancel();
        }
        downAt = null;
        this.boardBox = null;
        if (marking) this.toolInput?.cancel?.();
        if (stroking) usePlanStore.setState({ stroke: null });
        marking = stroking = false;
        this.invalidate(2);
      },
    });
    this.camera.inkFilter = () => ink.owns;
    const onInkDown = (e: PointerEvent) => ink.down(e);
    const onInkMove = (e: PointerEvent) => ink.move(e);
    const onInkUp = (e: PointerEvent) => ink.up(e);
    const onInkLost = (e: PointerEvent) => ink.lost(e);
    canvas.addEventListener('pointerdown', onInkDown);
    canvas.addEventListener('pointermove', onInkMove);
    canvas.addEventListener('pointerup', onInkUp);
    canvas.addEventListener('pointercancel', onInkLost);
    canvas.addEventListener('mousemove', onMove);
    window.addEventListener('mousemove', onTravel);
    window.addEventListener('mousemove', onBoxMove);
    canvas.addEventListener('mouseleave', onLeave);
    canvas.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    canvas.addEventListener('contextmenu', onContext);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      this.camera.inkFilter = null;
      canvas.removeEventListener('pointerdown', onInkDown);
      canvas.removeEventListener('pointermove', onInkMove);
      canvas.removeEventListener('pointerup', onInkUp);
      canvas.removeEventListener('pointercancel', onInkLost);
      window.removeEventListener('blur', onWindowBlur);
      canvas.removeEventListener('mousemove', onMove);
      window.removeEventListener('mousemove', onTravel);
      window.removeEventListener('mousemove', onBoxMove);
      canvas.removeEventListener('mouseleave', onLeave);
      canvas.removeEventListener('mousedown', onDown);
      window.removeEventListener('mouseup', onUp);
      canvas.removeEventListener('contextmenu', onContext);
    };
  }

  /** The ray under a CSS-pixel canvas position, in world space (through the axis mirror). */
  private rayAt(cssX: number, cssY: number): { origin: { x: number; y: number; z: number }; dir: { x: number; y: number; z: number } } | null {
    const cam = this.camera.camera;
    const [w, hgt] = this.cssSize();
    if (w <= 0 || hgt <= 0) return null;
    const ndcX = (cssX / w) * 2 - 1;
    const ndcY = 1 - (cssY / hgt) * 2;
    const inv = new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).invert();
    const a = new Vector3(ndcX, ndcY, -1).applyMatrix4(inv);
    const b = new Vector3(ndcX, ndcY, 1).applyMatrix4(inv);
    const origin = this.mirrorPoint(a.x, a.y, a.z);
    const far = this.mirrorPoint(b.x, b.y, b.z);
    const len = Math.hypot(far.x - origin.x, far.y - origin.y, far.z - origin.z) || 1;
    return { origin, dir: { x: (far.x - origin.x) / len, y: (far.y - origin.y) / len, z: (far.z - origin.z) / len } };
  }

  /** The place at height `y` under a point of the view; null where the view does not reach it. */
  planeAt(cssX: number, cssY: number, y: number): { x: number; y: number; z: number } | null {
    const ray = this.rayAt(cssX, cssY);
    if (!ray || Math.abs(ray.dir.y) < 1e-9) return null;
    const t = (y - ray.origin.y) / ray.dir.y;
    if (!(t > 0) || !Number.isFinite(t)) return null;
    return { x: ray.origin.x + ray.dir.x * t, y, z: ray.origin.z + ray.dir.z * t };
  }

  /**
   * The point on the level under a canvas position: its surface where the
   * level's index is built, else the ground plane (the data's floor, or 0).
   */
  worldAt(cssX: number, cssY: number): { x: number; y: number; z: number } | null {
    const ray = this.rayAt(cssX, cssY);
    if (!ray) return null;
    const hit = this.inspector.surfaceHit(ray);
    if (hit) return hit;
    const planeY = this.dataset ? this.dataset.bounds.minY : 0;
    const t = Math.abs(ray.dir.y) > 1e-9 ? (planeY - ray.origin.y) / ray.dir.y : -1;
    if (t <= 0) return null;
    return { x: ray.origin.x + ray.dir.x * t, y: planeY, z: ray.origin.z + ray.dir.z * t };
  }

  /**
   * What the pointer points at, for the others in a session to see: where
   * the view ray first meets the level (its ground, buildings and objects),
   * a unit's figure, or else the floor of the action; null off the scene.
   */
  pointAt(cssX: number, cssY: number): { x: number; y: number; z: number } | null {
    const ray = this.rayAt(cssX, cssY);
    if (!ray) return null;
    const o = ray.origin;
    const d = ray.dir;
    let best = Infinity;
    const surf = this.inspector.surfaceHit(ray);
    if (surf) best = Math.hypot(surf.x - o.x, surf.y - o.y, surf.z - o.z);
    best = Math.min(best, this.figureDistance(ray, cssX, cssY));
    if (best === Infinity) {
      const floor = this.floorY();
      const t = Math.abs(d.y) > 1e-9 ? (floor - o.y) / d.y : -1;
      if (t > 0) best = t;
    }
    if (!Number.isFinite(best)) return null;
    return { x: o.x + d.x * best, y: o.y + d.y * best, z: o.z + d.z * best };
  }

  /** The floor of the action, for what points at nothing: the lowest the data was where it was fought; zero without data. */
  floorY(): number {
    return this.dataset && this.cameraWorld === 'data' ? this.actionBox(this.dataset).minY : 0;
  }

  /** How far along a ray the nearest unit's figure is (Infinity for none). */
  private figureDistance(ray: { origin: Vec3; dir: Vec3 }, cssX: number, cssY: number): number {
    if (!this.dataset?.personId) return Infinity;
    if (this.gpuTracksParams) {
      this.gpuUnitAt(ray, cssX, cssY, true);
      return this.gpuPick?.t ?? Infinity;
    }
    if (!this.figureBatches) return Infinity;
    const o: [number, number, number] = [ray.origin.x, ray.origin.y, ray.origin.z];
    const d: [number, number, number] = [ray.dir.x, ray.dir.y, ray.dir.z];
    const box = this.figureReplay.hit(o, d);
    return box >= 0 ? this.figureReplay.entry(box, o, d) : Infinity;
  }

  /** A click on the tactics board: the point on the level, and what is there, to the board's store. */
  private boardClick(cssX: number, cssY: number, additive = false): void {
    const at = this.worldAt(cssX, cssY);
    if (!at) return;
    const board = usePlanStore.getState();
    const scale = Math.max(0.05, board.plan.figureScale);
    // Each figure within its own size of its middle, and never less than a body width.
    const reachOf = (f: { kind: string }) => {
      const t = templateOf(f.kind);
      const size = t ? Math.max(t.max[0] - t.min[0], t.max[2] - t.min[2]) * 0.6 : 1.2;
      return Math.max(1.2, size) * scale;
    };
    if (board.tool === 'select') {
      // Only routes this viewer sees (the Show routes list) can be picked.
      const sel = new Set(board.selection);
      const ref = pickRef(board.plan, board.step, at, (kind) => reachOf({ kind }), gamePreset(board.plan.game).arrowWidth, (a) => routeWeight(a, board.step, board.routeView, sel) > 0);
      board.click(at, ref, additive);
      return;
    }
    const hit = figureNear(board.plan, board.step, at, reachOf);
    board.click(at, hit?.id ?? null);
  }

  /** The rectangle being dragged out on the board (shift-drag), CSS pixels; the gizmo overlay draws it. */
  boardBox: { x0: number; y0: number; x1: number; y1: number } | null = null;

  /** Adds everything of the shown step whose place falls in a screen rectangle to the board's selection. */
  private boardBoxSelect(box: { x0: number; y0: number; x1: number; y1: number }): void {
    const b = usePlanStore.getState();
    const [x0, x1] = [Math.min(box.x0, box.x1), Math.max(box.x0, box.x1)];
    const [y0, y1] = [Math.min(box.y0, box.y1), Math.max(box.y0, box.y1)];
    const inside = (p: { x: number; y: number; z: number }) => {
      const s = this.project(p.x, p.y, p.z);
      return !!s && s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1;
    };
    const p = b.plan;
    const refs: string[] = [];
    // What can be changed: on a shown, unlocked layer.
    const ok = (e: { layer?: string }) => editable(p, e);
    for (const f of p.figures) if (ok(f) && refPoints(p, b.step, f.id).some(inside)) refs.push(f.id);
    for (const a of p.arrows) if (a.step === b.step && ok(a)) a.points.forEach((q, i) => inside(q) && refs.push(`${a.id}#${i}`));
    for (const a of p.areas) if (a.step === b.step && ok(a) && inside(a.centre)) refs.push(a.id);
    for (const n of p.notes) if (n.step === b.step && ok(n) && inside(n.at)) refs.push(n.id);
    for (const d of p.drawings ?? []) if ((d.always || d.step === b.step) && ok(d) && d.points.some(inside)) refs.push(d.id);
    b.selectRefs([...new Set([...b.selection, ...refs])], false);
  }

  /** The world ray under a canvas position, for the board's gizmo. */
  boardRay(cssX: number, cssY: number): { origin: { x: number; y: number; z: number }; dir: { x: number; y: number; z: number } } | null {
    return this.rayAt(cssX, cssY);
  }

  /** The level's surface below a point, within `reach` under it; null without a level there. */
  surfaceBelow(x: number, y: number, z: number, reach: number): number | null {
    const hit = this.inspector.surfaceHit({ origin: { x, y, z }, dir: { x: 0, y: -1, z: 0 } });
    return hit && y - hit.y <= reach ? hit.y : null;
  }
  /** The level the board's routes are timed on; undefined once that one went. */
  private boardTerrainKey: unknown = null;
  private boardTerrainReady = false;
  private boardTerrainStamp = 0;

  /**
   * Board playback time while a plan plays, seconds: advanced here each frame
   * and written to the store only at a step change, at the end, or four times
   * a second - a store write at frame rate would re-render the sidebar with it.
   * Null when not playing. The board's labels read it.
   */
  boardPlayTime: number | null = null;
  private boardLastPublish = 0;
  private boardKey = '';
  private boardFrame: { tris: import('../race/geometry').VertexBuffer; lines: import('../race/geometry').VertexBuffer } | null = null;

  /**
   * The board as it is this frame: playback advanced, the pointer followed
   * while a tool draws. Rebuilt only when something it shows changed; the
   * second value says whether it did.
   */
  private buildBoard(dt: number): [{ tris: import('../race/geometry').VertexBuffer; lines: import('../race/geometry').VertexBuffer }, boolean] {
    const board = usePlanStore.getState();
    if (board.playing) {
      const was = this.boardPlayTime ?? board.playTime;
      // From the session's clock where one drives (everyone at the same moment), else by the frame's time.
      const clocked = this.boardSessionClock?.() ?? null;
      const now = clocked !== null && Number.isFinite(clocked) ? Math.max(0, clocked) : was + dt;
      const total = playEnd(board.plan);
      this.boardPlayTime = Math.min(now, total);
      const stepChanged = playbackAt(board.plan, was).step !== playbackAt(board.plan, now).step;
      if (stepChanged || now >= total || now - this.boardLastPublish > 0.25) {
        this.boardLastPublish = now;
        board.setPlayTime(this.boardPlayTime);
        if (now >= total) this.boardPlayTime = null;
      }
    } else if (this.boardPlayTime !== null) {
      // Paused: the store takes the time the board stood at, not the last one published.
      board.setPlayTime(this.boardPlayTime);
      this.boardPlayTime = null;
    }
    // Route timings follow the level's surface: a new level, or its index done, times them again.
    const lvl = useStore.getState().level;
    const ready = this.inspector.surfaceState.ready;
    if (this.boardTerrainKey !== lvl || this.boardTerrainReady !== ready) {
      this.boardTerrainKey = lvl;
      this.boardTerrainReady = ready;
      setTerrain((x, y, z, reach) => this.surfaceBelow(x, y, z, reach), ++this.boardTerrainStamp);
      // The ground router's view of the level (`tactics/groundPath.ts`): routes on the ground go round what is in the way.
      setGroundProbe(this.inspector.groundProbe());
      this.boardKey = '';
    }
    const heat = useTelemetry.getState().heat;
    // "Fastest way": the loaded level's movement map, and its picture once a question is asked.
    const lid = levelIdOfLevel(lvl);
    useMoveMap.getState().setLevel(lid ? moveMapKey(lid.game, lid.level) : null);
    const move = useMoveMap.getState().overlay;
    const wantsCursor = board.tool !== 'select' || board.moving || !!board.taskDraft;
    this.boardCursor = wantsCursor && this.cursorPx ? this.worldAt(this.cursorPx.x, this.cursorPx.y) : null;
    // The moment shown: playback's, the time slider's, or the step's start.
    const at = momentOf(board, this.boardPlayTime);
    const time = at.time;
    const c = this.boardCursor;
    // The figures are GPU instances, placed every frame (`boardFigures`); the
    // rest is rebuilt only when it changes - with the moment shown only while
    // something drawn follows a figure (a selection ring, where it looks).
    const debrief = useDebrief.getState().on ? useDebrief.getState().overlay : null;
    const followsTime = board.selection.length > 0 || hasDirectionTracks(board.plan.figures) || !!debrief || hasFire(board.plan);
    const view = {
      step: at.step,
      u: at.u,
      selected: board.selected,
      selection: board.selection,
      heat,
      move,
      draft: board.draft,
      measure: board.measure,
      formation: board.formation,
      spacing: board.draft?.group ? draftSpacing(board) : undefined,
      routes: board.routeView,
      pending: board.routing?.arrows ?? null,
      pen: board.tool === 'draw' ? { kind: board.drawStyle.kind, color: board.drawStyle.color, width: drawWidth(board) } : null,
      stroke: board.stroke,
      throwWeapon: board.tool === 'throw' ? `${board.throwSpec.projectile}|${board.throwSpec.strength}|${board.throwSpec.move}` : null,
      cursor: c,
      placing: board.tool === 'place' ? { kind: board.kind, team: board.team, yaw: board.yaw } : null,
      instanced: true,
      activeLayer: board.activeLayer,
      routesActiveOnly: board.routesActiveOnly,
      time: board.playing || board.scrub !== null ? time : null,
      moment: time,
      task: board.task,
      taskDraft: board.taskDraft?.points ?? null,
      debrief,
    };
    this.boardView = { plan: board.plan, view };
    const key = [
      boardIds.of(board.plan),
      at.step,
      followsTime ? at.u.toFixed(4) : '',
      board.selection.join(','),
      boardIds.of(heat),
      boardIds.of(move),
      boardIds.of(board.draft),
      boardIds.of(board.measure),
      boardIds.of(board.stroke),
      board.tool === 'throw' ? boardIds.of(board.throwSpec) : '',
      board.tool === 'draw' ? boardIds.of(board.drawStyle) : '',
      board.formation,
      board.spacing,
      boardIds.of(board.routeView),
      boardIds.of(board.routing?.arrows ?? null),
      board.task ?? '',
      boardIds.of(board.taskDraft),
      boardIds.of(debrief),
      debrief ? time.toFixed(2) : '',
      board.routesActiveOnly ? board.activeLayer : '',
      // Time-bound notes come and go while it plays: a tenth of a second is fine enough.
      board.playing && board.plan.notes.some((n) => n.show === 'timed') ? Math.floor(time * 10) : '',
      c ? `${c.x.toFixed(3)},${c.y.toFixed(3)},${c.z.toFixed(3)}` : '',
      // A pack model's data arriving: its figure takes the stand-in's place.
      packFiguresVersion(),
    ].join('/');
    // While it plays the figures move every frame, so the frame is never one to skip; nor while a propeller or
    // rotor turns on the board.
    if (this.boardFrame && key === this.boardKey) return [this.boardFrame, board.playing || this.boardScene.spinning(board.plan)];
    this.boardKey = key;
    this.boardFrame = this.boardScene.build(board.plan, view);
    return [this.boardFrame, true];
  }

  /** What `buildBoard` showed this frame, for placing the figures once the frame's origin is known. */
  private boardView: { plan: import('../tactics/plan').Plan; view: import('../tactics/scene').BoardView } | null = null;

  /** The board's figures as GPU instances, relative to this frame's origin. */
  private boardFigures(): FigureBatch[] | null {
    const v = this.boardView;
    if (!v) return null;
    // The camera, for the tasks' badges: a size on screen at any zoom.
    const m = this.viewArr;
    const hgt = Math.max(1, this.cssSize()[1]);
    const persp = this.camera.projection === 'perspective';
    const tanHalf = Math.tan((snapshot().camera.fov * Math.PI) / 360);
    const ortho = this.camera.orthoHeight / hgt;
    this.boardCam.right = [m[0], m[4], m[8]];
    this.boardCam.up = [m[1], m[5], m[9]];
    this.boardCam.eye = this.camPos;
    this.boardCam.pxAt = persp ? (d: number) => (d * 2 * tanHalf) / hgt : () => ortho;
    return this.boardScene.figures(v.plan, v.view, this.originArr, this.boardCam);
  }

  private readonly boardCam: import('../tactics/taskScene').BoardCam = { eye: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], pxAt: () => 1 };

  clearMeasure(): void {
    this.measure.points.length = 0;
  }

  /**
   * Accumulated heat at a CSS-pixel canvas position.
   *
   * Exposed separately from the throttled per-frame probe so callers that want
   * one specific reading — a test, a click handler — can take it directly.
   */
  readHeatProbe(cssX: number, cssY: number): number | null {
    if (!this.renderer) return null;
    const dpr = window.devicePixelRatio || 1;
    // The buffer holds the estimate itself rather than a sum, so the only thing
    // to undo is the half-float range scaling.
    return this.renderer.readHeatAt(cssX * dpr, cssY * dpr, this.currentGain());
  }

  /**
   * The Measure panel's live *Heat here*, read under the cursor.
   *
   * After the frame is drawn, and rarely: this is a single-pixel readback, which
   * stalls the GPU pipeline every time it runs. Through `readHeatProbe`, so the
   * live readout is divided by the gain the frame was written with — on a
   * half-float target a power of two away from 1 — and agrees with the one-shot
   * probe and the saturation point.
   */
  private probeCursor(now: number): void {
    if (!this.measureEnabled || !this.cursorPx || now - this.lastProbe <= 120) return;
    this.lastProbe = now;
    this.measure.heat = this.readHeatProbe(this.cursorPx.x, this.cursorPx.y);
  }

  /** Awaited probe; WebGPU can only read a texture asynchronously. */
  probeHeat(cssX: number, cssY: number): Promise<number | null> {
    if (!this.renderer) return Promise.resolve(null);
    const dpr = window.devicePixelRatio || 1;
    return this.renderer.probeHeat(cssX * dpr, cssY * dpr, this.currentGain());
  }

  /**
   * How a sprite weighs, for heat read on the CPU (render/heatStack.ts): the
   * heat shape settings and the value weight. Null where no heat sprites are
   * drawn - box replay, line heat, the race and vehicle tabs.
   */
  heatKernel(): { kernel: SpriteKernel; weight: RowWeight | null } | null {
    const s = snapshot();
    if (s.mode === 'team' || heatModeFor(s.mode, s.lines) === 'heat-lines' || !this.dataset) return null;
    const h = s.heat;
    const kernel: SpriteKernel = {
      radius: h.radius,
      minPx: h.minPixelRadius,
      maxPx: h.maxPixelRadius,
      zoomInvariant: h.zoomInvariant,
      center: h.centerIntensity,
      edge: h.edgeIntensity,
      falloff: h.falloff,
      smooth: h.smoothRamp,
      curve: h.useCurve ? h.curve : null,
    };
    const near = nearMissHeat(this.dataset);
    const vw = near ? near.weight : valueWeight(this.dataset, h.weightBy);
    const col = vw ? (near && this.heatRows === near.view ? near.view : this.dataset).attrs.find((a) => a.name === vw.column) : null;
    return { kernel, weight: vw && col ? { data: col.data, scale: vw.scale } : null };
  }

  /**
   * What the heat pass drew last frame, copied, with the view it was drawn
   * in: what the heat labels and a pick's relative heat bin (ui/heatInspect).
   */
  heatReading(): HeatReading | null {
    const k = this.heatKernel();
    if (!k || !this.drawn || !this.dataset) return null;
    const d = this.drawn;
    return {
      dataset: this.heatRows ?? this.dataset,
      drawn: { ...d },
      kernel: k.kernel,
      weight: k.weight,
      mode: snapshot().mode,
    };
  }

  start(): void {
    if (this.raf || !this.renderer) return;
    this.lastNow = performance.now();
    const tick = (now: number) => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(tick);
      this.renderer?.frameStart?.(now);
      // What moves the camera (following someone) first, then the frame draws from there.
      frameEnd.run(true);
      const t0 = performance.now();
      try {
        this.frame(now);
        this.frameFailures = 0;
      } catch (err) {
        this.frameFailed(err);
      }
      // The native viewport's finished picture shown with this frame, whether or not it drew (`displayViewProj`).
      this.renderer?.endFrame?.();
      // Two clock reads a frame: the frame's own work, which the display's pacing cannot hide or inflate.
      const w = this.frameWork;
      w.cpu[w.n++ % w.cpu.length] = performance.now() - t0;
      // The readouts and what is drawn over the view: this frame's camera and time, not the last one's.
      frameEnd.run();
      // The native viewport's packet goes now, with the labels the layers just laid out (`labels/layer.ts`).
      this.renderer?.afterLayers?.();
      // The frame's own work sets what the next frames' slices may take (`data/slices.ts`).
      sliceFrameEnd();
    };
    this.raf = requestAnimationFrame(tick);
    frameEnd.live++;
  }

  /** Frames in a row that threw (`frameFailed`); and when a run of them last made a fresh renderer. */
  private frameFailures = 0;
  private frameFailRecoveredAt = -Infinity;

  /**
   * A frame that threw (FB12-R1): before, the exception left every later frame failing the same way while the page
   * itself kept answering - the view frozen until the app was restarted. Reported once (thrown again outside the
   * frame, where the problem reports catch it); a run of `FRAME_FAILS_RECOVER` failed frames makes a fresh renderer
   * (as a lost device does), at most once a minute.
   */
  private frameFailed(err: unknown): void {
    this.frameFailures++;
    // Thrown while taking a new dataset up: "Uploading N rows" stayed for good (the next frame sees the dataset as
    // taken) and Open files / Load stayed greyed out. The load says it failed instead.
    const load = useStore.getState().load;
    if (load.active && this.dataset && this.uploadAnnounced === this.dataset) {
      useStore.getState().setLoad({ active: false, label: '', fraction: null, rowsSoFar: 0, error: err instanceof Error ? err.message : String(err) });
    }
    if (this.frameFailures === 1) {
      queueMicrotask(() => {
        throw err;
      });
    }
    const now = performance.now();
    if (this.frameFailures >= FRAME_FAILS_RECOVER && now - this.frameFailRecoveredAt > 60_000) {
      this.frameFailRecoveredAt = now;
      this.frameFailures = 0;
      void this.recoverRenderer(`frames kept failing: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  stop(): void {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      frameEnd.live = Math.max(0, frameEnd.live - 1);
    }
    this.raf = 0;
  }

  /** The GPU budget's timer (`applyGpuBudget`), between frames. */
  private budgetTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * The GPU budget as the store has it now, handed to the renderer; and while the
   * rows hold more than it allows (the system's budget dropped because another
   * program took memory, or the user lowered it), one chunk given back.
   *
   * On a timer, never in a frame: a chunk a tick, so a large drop is given back
   * over a few seconds while every frame stays as it was.
   */
  private applyGpuBudget(): void {
    const renderer = this.renderer;
    if (!renderer) return;
    const b = useStore.getState().budget;
    renderer.gpuBudgetBytes = effectiveGpuBudget(b.gpuBudgetBytes, b.gpuBudgetMax, b.gpuBudgetLive);
    if (renderer.shrinkToBudget?.()) this.invalidate(2);
    // Each tick, as the renderer counts them: a native card that refused chunks says so once the load settles.
    this.live.residentRows = renderer.residentRows;
    this.live.droppedRows = renderer.droppedRows;
    this.live.gpuBytes = renderer.gpuBytesUsed;
  }

  dispose(): void {
    this.disposed = true;
    if (this.budgetTimer) clearInterval(this.budgetTimer);
    this.budgetTimer = null;
    this.directions.dispose();
    this.raceCars.dispose();
    this.stop();
    this.detachInput?.();
    this.detachMeasure?.();
    this.detachVolumes?.();
    this.renderer?.dispose();
    this.renderer = null;
    this.sizeObserver?.disconnect();
    this.sizeObserver = null;
    nativeLabels.attach(null);
    if (this.drawCanvas !== this.canvas) this.drawCanvas.remove();
  }

  /**
   * Scale to apply to every splat, divided back out at composite.
   *
   * On a 32-bit target, none: the format spans the whole range of any real field.
   * On a half-float target it is essential. Half float tops out at 65504 with 11
   * bits of mantissa, while a dense field reaches hundreds of thousands — so the
   * hot end both clips *and* loses its low bits to rounding, and the error grows
   * with the value, which reads as the densest areas being far cooler than they
   * are. Anchoring the field's interesting range to a magnitude the format handles
   * well fixes both. The anchor is the analytic estimate of the field's peak
   * (`estimateSaturation`, from the row count, the sprite and the data's extent),
   * mapped to `HEAT_F16_LEVEL` and rounded to a power of two — not the saturation
   * point, for the reason given in the body.
   */
  private heatGain(renderer: Renderer, h: HeatSettings): number {
    if (renderer.heatPrecision === 'f32' || !this.dataset) return 1;
    // Anchored to an analytic estimate of the field's magnitude, and *not* to the
    // saturation point. Saturation is applied at composite precisely so that
    // dragging it never restarts convergence — but if the gain moved with it, the
    // buffer would still hold values written at the old gain while the composite
    // divided by the new one, and the two errors cancel the change exactly. The
    // slider would appear to do nothing.
    const held = this.heatRows ?? this.dataset;
    const peak = estimateSaturation(
      (renderer as { fullNative?: boolean }).fullNative && held.native ? held.native.rows : held.count,
      h.radius,
      h.centerIntensity,
      this.dataset.bounds,
    );
    // Quantised to a power of two so a small drift in the estimate leaves the gain
    // — and therefore the accumulated buffer — completely alone.
    const exp = Math.round(Math.log2(HEAT_F16_LEVEL / Math.max(1e-6, peak)));
    return Math.pow(2, Math.max(-20, Math.min(20, exp)));
  }

  /**
   * The gain the current frame was written with.
   *
   * Cached per frame rather than recomputed, so a readback cannot divide by a
   * different value than the splat multiplied by.
   */
  private currentGain(): number {
    return this.frameGain;
  }

  /**
   * A typical heat sprite's radius in device pixels at full resolution.
   *
   * Sampled where five rays down the middle of the picture meet the data's
   * floor, and averaged as squares, because what it sizes is fill: the near
   * ground at the bottom of the picture costs more than the far ground at the
   * top. A ray over the horizon counts at the distance to the data's centre.
   * Clamped as the shader clamps. An estimate for the heat level, not for drawing.
   */
  private spritePixels(s: ReturnType<typeof snapshot>, widthPx: number, heightPx: number): number {
    if (!this.dataset) return 0;
    const h = s.heat;
    const clampPx = (px: number) => Math.max(h.minPixelRadius, Math.min(h.maxPixelRadius > 0 ? h.maxPixelRadius : Infinity, px));
    if (s.camera.projection === 'orthographic') {
      this.nearSpritePx = clampPx((h.radius * heightPx) / Math.max(1e-6, this.camera.orthoHeight));
      return this.nearSpritePx;
    }
    const b = this.toDisplay(this.dataset.bounds);
    const p = this.camPos;
    const m = this.viewMirrored.elements;
    const tanHalf = Math.tan((s.camera.fov * Math.PI) / 360);
    const focal = heightPx / (2 * tanHalf);
    const centre = Math.hypot((b.minX + b.maxX) / 2 - p[0], (b.minY + b.maxY) / 2 - p[1], (b.minZ + b.maxZ) / 2 - p[2]);
    let sum = 0;
    for (const y of [-0.8, -0.4, 0, 0.4, 0.8]) {
      // Forward plus up times the ray's height in the picture; its y component
      // is all the floor distance needs, the length all the depth does.
      const dy = -m[6] + m[5] * y * tanHalf;
      // Depth along the view axis: what the shader divides the radius by.
      let d = p[1] > b.minY && dy < -0.02 ? (p[1] - b.minY) / -dy : centre;
      d = Math.max(this.viewNear, Math.min(d, centre * 4));
      const px = clampPx((h.radius * focal) / d);
      sum += px * px;
    }
    // The nearest a row can be: the data's box, off the axis by at most the picture's corner (as the
    // desktop's sums hold their cells, presum.rs held_radius). Not the floor: rows on a level above
    // it, by the camera, were three times the floor's sprite.
    const e = [0, 1, 2].map((k) => {
      const lo = k === 0 ? b.minX : k === 1 ? b.minY : b.minZ;
      const hi = k === 0 ? b.maxX : k === 1 ? b.maxY : b.maxZ;
      return Math.max(0, lo - p[k], p[k] - hi);
    });
    const aspect = widthPx / Math.max(1, heightPx);
    const nearDepth = Math.hypot(e[0], e[1], e[2]) / Math.sqrt(1 + (1 + aspect * aspect) * tanHalf * tanHalf);
    this.nearSpritePx = clampPx((h.radius * focal) / Math.max(this.viewNear, nearDepth));
    return Math.sqrt(sum / 5);
  }

  /**
   * Copy the engine's playhead into the store without triggering a seek.
   *
   * The engine owns the playhead during playback — routing it through React every
   * frame would cost more than the rest of the frame — but the store's copy has to
   * be right whenever something else reads it. Writing `playhead` alone is safe
   * because adoption is gated on `seekNonce`, so this cannot feed back as a seek.
   */
  private publishPlayhead(): void {
    const s = useStore.getState();
    if (Math.abs(s.timeline.playhead - this.playhead) < 1e-6) return;
    useStore.setState({ timeline: { ...s.timeline, playhead: this.playhead } });
  }

  /**
   * Meter the exposure again once the field has had a few frames to build - on
   * a load, a new kind of heat, new filters. Not while the scale is locked
   * (`HeatSettings.exposureLocked`): comparing two views on one scale is what
   * the lock is for, and a filter that re-metered would undo it.
   */
  private meterSoon(): void {
    if (snapshot().heat.exposureLocked) return;
    // A follow reading under way is of the field before: it would land after this meter and glide the scale back.
    this.follower.invalidate();
    this.followDue = null;
    this.autoExposePending = AUTO_EXPOSE_AFTER_FRAMES;
    this.autoExposeWaited = 0;
    this.meterRetries = 0;
  }

  /**
   * Lock the scale at what is on screen (a glide under way stops where it is),
   * or unlock it: the exposure then follows the view again and is metered anew.
   */
  lockExposure(on: boolean): void {
    const st = useStore.getState();
    if (on) {
      const shown = this.shownSaturation;
      st.patchHeat({ exposureLocked: true, followExposure: false, ...(shown && shown > 0 ? { saturation: shown } : {}) });
      return;
    }
    st.patchHeat({ exposureLocked: false, followExposure: true });
    if (this.dataset) this.meterSoon();
  }

  /**
   * Set the saturation point from the field currently on screen.
   *
   * Meters the accumulated heat rather than deriving it, because the analytic
   * estimate has to assume a peak-to-mean ratio and real telemetry's clustering
   * makes that assumption wrong by an order of magnitude. Returns what it chose so
   * the caller can report it, or null when there was nothing lit to meter.
   */
  async autoExpose(): Promise<ExposureResult | null> {
    const renderer = this.renderer;
    if (!renderer || (!this.dataset && !this.heatTileSource && !this.heatBrickSource)) return null;
    // Metering a half-finished estimate would expose for the noise, so give the
    // accumulation a moment to converge first.
    this.forceRenderFrames = Math.max(this.forceRenderFrames, 2);
    const bars = this.barsMetered();
    const samples = await renderer.readHeatField(EXPOSURE_SAMPLES);
    // No field to meter: a read already under way (the follower's) takes the one readback there
    // is. Metered again a couple of frames on, or the load keeps the analytic estimate, which
    // was 3.6x the metered value on the row-ceiling load.
    // A follow reading still under way is waited out, not counted as a try: three tries could pass
    // within one slow readback, and the new kind of heat kept the old scale (two session members
    // showed one picture on two scales).
    if (!samples && (this.dataset || this.heatTileSource || this.heatBrickSource) && (this.followMetering || this.meterRetries++ < 3)) {
      this.autoExposePending = 2;
      return null;
    }
    // Undo the half-float range scaling, so the exposure is metered in the same
    // units the saturation point is expressed in.
    const gain = this.currentGain();
    if (samples && gain !== 1) {
      for (let i = 0; i < samples.length; i++) samples[i] /= gain;
    }
    const result = autoExposure(samples, bars ? BARS_EXPOSURE : undefined);
    if (result.saturation !== null) {
      useStore.getState().patchHeat({ saturation: result.saturation });
    }
    this.exposuresMetered++;
    return result;
  }

  /** The heat of a bar of one row, as last drawn (the legend's log scale): 0 before the bars are. */
  barsOneRow = 0;
  /** Bars a grid may have now (`barsMax`), kept until the card's room says otherwise by a margin. */
  private barsMaxHeld = BARS_MAX;

  /**
   * Bars a grid may have: WebGL2's few; a browser's `BARS_MAX`; the app's viewport (which says what its bars hold) as
   * many as the grid's side and the card's room give (`barsMaxFor`, the one account).
   */
  private barsMax(): number {
    if (this.live.backend === 'webgl2') return BARS_MAX_GL;
    const r = this.renderer as { worldBarsBytes?: number; worldHeatLimits?: { max3D: number } } | null;
    if (r?.worldBarsBytes === undefined) return BARS_MAX;
    const room = cardRoomBeside(knownHostMemory(), currentHeld(), r.worldBarsBytes);
    this.barsMaxHeld = barsMaxFor(room, r.worldHeatLimits?.max3D ?? 2048, this.barsMaxHeld);
    return this.barsMaxHeld;
  }
  private rowMassKey = '';
  private rowMassValue = 0;

  /** One row's sprite mass, heat x m² (heatScale.ts `spriteMass` x r²), computed again only when the kernel changes. */
  private rowMass(h: HeatSettings, radius = h.radius): number {
    const key = `${radius}|${h.centerIntensity}|${h.edgeIntensity}|${h.falloff}|${h.smoothRamp}|${h.useCurve ? JSON.stringify(h.curve) : ''}`;
    if (key !== this.rowMassKey) {
      this.rowMassKey = key;
      const kernel = { radius, minPx: h.minPixelRadius, maxPx: h.maxPixelRadius, zoomInvariant: h.zoomInvariant, center: h.centerIntensity, edge: h.edgeIntensity, falloff: h.falloff, smooth: h.smoothRamp, curve: h.useCurve ? h.curve : null };
      this.rowMassValue = spriteMass(kernel) * radius * radius;
    }
    return this.rowMassValue;
  }

  /** The meter reads the bars (every bar's value, `BARS_EXPOSURE`) rather than the picture. */
  private barsMetered(): boolean {
    return this.live.worldHeat?.kind === 'bars' && snapshot().heat.display === 'bars';
  }

  /**
   * Meter the field for the view the camera has come to rest on, and hand the
   * reading to the follower, which glides to it unless it is close to the
   * current saturation or the camera has moved since. See `ExposureFollower`.
   */
  private async followExposure(generation: number): Promise<void> {
    const renderer = this.renderer;
    if (!renderer || !this.dataset) return;
    this.followMetering = true;
    try {
      const bars = this.barsMetered();
      const samples = await renderer.readHeatField(EXPOSURE_SAMPLES);
      const gain = this.currentGain();
      if (samples && gain !== 1) {
        for (let i = 0; i < samples.length; i++) samples[i] /= gain;
      }
      const result = autoExposure(samples, bars ? BARS_EXPOSURE : undefined);
      const heat = useStore.getState().heat;
      if (result.saturation !== null && heat.followExposure) {
        this.follower.propose(generation, this.shownSaturation ?? heat.saturation, result.saturation, performance.now(), bars ? BARS_DEAD_BAND : undefined);
      }
    } finally {
      this.followMetering = false;
    }
  }

  /**
   * Rows on each side of the difference over the time window, and the per-side
   * weights that follow from them.
   *
   * Counted again when what decides a row's side changes, and at most four
   * times a second while only the window moves - a playing window moves every
   * frame, and the weights barely change from one frame to the next. Returns
   * [1, 1] unless each side is to be normalised to its own total.
   */
  private updateSideCounts(
    now: number,
    difference: boolean,
    shares: 'rows' | 'matches' | null,
    timeLo: number,
    timeHi: number,
    filters: ActiveFilter[],
    teamSign: Int8Array | null,
    split: SplitTable,
  ): [number, number] {
    const ds = this.rowsDrawnOf();
    if (!ds || !difference) return [1, 1];
    const key = [
      ds.id,
      signKey(teamSign),
      `${split.mode}:${split.column ?? ''}:${signKey(split.sign)}:${split.positiveRange}:${split.negativeRange}:${split.problem ?? ''}`,
      filters.map((f) => f.key).join(';'),
    ].join('|');
    const range = candidateRange(ds, timeLo, timeHi);
    const moved = range[0] !== this.sideCountsRange[0] || range[1] !== this.sideCountsRange[1];
    if (key !== this.sideCountsKey || (moved && now - this.sideCountsAt > 250)) {
      // Counted a slice a frame (a million rows took 20-40 ms at once): the
      // counts in force stay until the new ones are in.
      this.sideCountJob = sideCountSteps(ds, range[0], range[1], filters, teamSign, split);
      this.sideCountsKey = key;
      this.sideCountsRange = range;
      this.sideCountsAt = now;
    }
    if (this.sideCountJob) {
      const until = performance.now() + SIDE_COUNT_MS;
      for (;;) {
        const r = this.sideCountJob.next();
        if (r.done) {
          this.sideCounts = r.value;
          this.sideCountJob = null;
          break;
        }
        if (performance.now() >= until) {
          // Another frame to go on in, even with nothing else moving.
          this.invalidate(1);
          break;
        }
      }
    }
    if (!shares) return [1, 1];
    // Quantised, so a playing window's slowly drifting counts do not restart the
    // accumulation every time they move a fraction of a per cent.
    const q = (v: number) => Math.exp(Math.round(Math.log(v) * 50) / 50);
    const [p, n] = shares === 'matches' ? matchScales(this.sideCounts) : sideScales(this.sideCounts);
    return [q(p), q(n)];
  }

  /**
   * Fit the data to the view. Keeps the current orientation by default.
   *
   * On the heat and match views it frames the action (render/actionFrame.ts):
   * the dense part of the data, not airfields and strays kilometres out;
   * `everything` frames the full extent ("Frame everything", Shift+F).
   */
  frameDataset(keepOrientation = true, everything = false): void {
    const race = useRaceStore.getState();
    const inset = this.leftInset();
    if (race.tab === 'race' && race.laps.length) {
      this.camera.frame(this.toDisplay(raceBounds(race)), snapshot().camera.fov, keepOrientation, inset);
      return;
    }
    if (race.tab === 'vehicle') {
      const aspect = Math.max(1, this.canvas.clientWidth) / Math.max(1, this.canvas.clientHeight);
      this.vehicleStage.frameCamera(this.camera, snapshot().camera.fov, aspect, this.mirror, keepOrientation);
      return;
    }
    if (race.tab === 'plan') {
      // The plan's figures and arrows; with none yet, the level, then the data.
      const b = boardBounds(usePlanStore.getState().plan);
      const level = snapshot().level;
      // A map picture is framed by where its anchors put it.
      const quad = level?.kind === 'image' ? mapQuadFromAnchors(level) : null;
      const fallback =
        level?.kind === 'model'
          ? levelFocus(level)
          : quad && !quad.degenerate
            ? { minX: quad.minX, maxX: quad.maxX, minY: quad.y, maxY: quad.y + 1, minZ: quad.minZ, maxZ: quad.maxZ }
            : (this.dataset?.bounds ?? null);
      const box = b ?? fallback;
      if (box) this.camera.frame(this.toDisplay(box), snapshot().camera.fov, keepOrientation, inset);
      return;
    }
    if (this.dataset) {
      // With the heat of near misses on, the action is where they are: they may be far from the rest.
      const near = everything || snapshot().mode === 'team' ? null : nearMissHeat(this.dataset);
      const box = everything ? this.dataset.bounds : ((near && heatBox(near.shown, near.closer, snapshot().heat.radius * 16)) ?? actionBounds(this.dataset));
      this.camera.frame(this.toDisplay(box), snapshot().camera.fov, keepOrientation, inset);
      return;
    }
    // A level and no data: where its triangles are (`levelFocus`), not every far piece of scenery; all of it on Shift+F.
    const level = snapshot().level;
    if (level?.kind === 'model') this.camera.frame(this.toDisplay(everything ? level.bounds : levelFocus(level)), snapshot().camera.fov, keepOrientation, inset);
  }

  /**
   * The heat of near misses was turned on: with none of them in view the map would just look empty, so the camera
   * goes to them. With any in view it stays where it is.
   */
  showNearMisses(): void {
    const near = snapshot().mode === 'team' ? null : nearMissHeat(this.dataset);
    if (!near) return;
    const m = this.pickViewProj;
    let any = false, seen = false;
    eachPlace(near.shown, near.closer, (x, y, z) => {
      any = true;
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (w > 0 && Math.abs(m[0] * x + m[4] * y + m[8] * z + m[12]) < w && Math.abs(m[1] * x + m[5] * y + m[9] * z + m[13]) < w) seen = true;
    });
    if (any && !seen) this.frameDataset(true);
  }

  /** The loaded level's `levelFocus`: the box its framing uses; null without a model level. */
  levelFocusBox(): Bounds | null {
    const level = snapshot().level;
    return level?.kind === 'model' ? levelFocus(level) : null;
  }

  /**
   * What covers the view's left edge while framing: the open Cut bar and its tag (DESIGN.md R3-10: the track is framed
   * to the right of them). Read once per framing, a click, never in the frame.
   */
  private leftInset(): FrameInset | undefined {
    if (typeof document === 'undefined') return undefined;
    const view = this.canvas.getBoundingClientRect();
    if (!(view.width > 0 && view.height > 0)) return undefined;
    let right = view.left;
    for (const el of document.querySelectorAll<HTMLElement>('.cut-bar:not(.rest), .cut-bar:not(.rest) .cut-tag')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) right = Math.max(right, r.right);
    }
    const left = (right - view.left) / view.width;
    return left > 0.01 ? { left: Math.min(0.5, left + 8 / view.width), aspect: view.width / view.height } : undefined;
  }

  /**
   * How far the camera is from what lies under a canvas point (CSS pixels):
   * the level's surface, else the floor of the action (`actionBounds`), else
   * nothing. What the wheel zooms toward.
   */
  private depthAt(cssX: number, cssY: number): number | null {
    // The vehicle's turntable has neither the level nor the data under it:
    // the distance its framing left (the focus distance) stands in.
    if (this.cameraWorld === 'vehicle') return null;
    const ray = this.rayAt(cssX, cssY);
    if (!ray) return null;
    let p = this.inspector.surfaceHit(ray);
    if (!p && this.dataset && this.cameraWorld === 'data') {
      const floor = this.actionBox(this.dataset).minY;
      const t = Math.abs(ray.dir.y) > 1e-9 ? (floor - ray.origin.y) / ray.dir.y : -1;
      if (t > 0) p = { x: ray.origin.x + ray.dir.x * t, y: floor, z: ray.origin.z + ray.dir.z * t };
    }
    if (!p) return null;
    const c = this.camera.position;
    const eye = this.mirrorPoint(c.x, c.y, c.z);
    const d = Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z);
    return Number.isFinite(d) && d > 0 ? d : null;
  }

  /** A world box as the camera sees it, through the axis mirror. */
  private toDisplay<B extends { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }>(
    b: B,
  ): B {
    const [mx, my, mz] = this.mirror;
    const x = [b.minX * mx, b.maxX * mx];
    const y = [b.minY * my, b.maxY * my];
    const z = [b.minZ * mz, b.maxZ * mz];
    return {
      ...b,
      minX: Math.min(x[0], x[1]),
      maxX: Math.max(x[0], x[1]),
      minY: Math.min(y[0], y[1]),
      maxY: Math.max(y[0], y[1]),
      minZ: Math.min(z[0], z[1]),
      maxZ: Math.max(z[0], z[1]),
    };
  }

  /**
   * The near plane this view can afford (`viewNearFor`, render/depth.ts).
   *
   * Under reverse-Z the one set, centimetres from the eye by default: its depth
   * precision does not depend on it. In the classic layout (WebGL2 without clip
   * control) depth precision goes with the square of the distance over the near
   * plane, so it never comes nearer than far / 10⁵, and from outside the scene, or
   * high over its ground, it moves out with the distance to the nearest thing it
   * could cut. Outside means outside the level and the data together: a small
   * level under wider data still has data to cut. The race tab's cars are in
   * neither box, and its camera sits metres from one.
   */
  private nearForView(near: number, far: number, s: ReturnType<typeof snapshot>, raceTab: boolean): number {
    const reverse = this.renderer?.reverseZ ?? false;
    const level = s.level?.kind === 'model' ? s.level : null;
    const query = { near, far, reverse, grow: false, outside: 0, above: 0, streamed: !!level?.stream };
    if (reverse || raceTab || this.camera.projection !== 'perspective') return viewNearFor(query);
    const boxes = [level?.bounds, s.dataset?.bounds].filter((b) => b !== undefined);
    if (!boxes.length) return viewNearFor(query);
    const p = this.mirrorPoint(this.camera.position.x, this.camera.position.y, this.camera.position.z);
    const dx = Math.max(Math.min(...boxes.map((b) => b.minX)) - p.x, 0, p.x - Math.max(...boxes.map((b) => b.maxX)));
    const dy = Math.max(Math.min(...boxes.map((b) => b.minY)) - p.y, 0, p.y - Math.max(...boxes.map((b) => b.maxY)));
    const dz = Math.max(Math.min(...boxes.map((b) => b.minZ)) - p.z, 0, p.z - Math.max(...boxes.map((b) => b.maxZ)));
    const top = level?.relief?.highY;
    const above =
      top === undefined || !level ? 0 : p.y - top - 0.1 * Math.max(level.bounds.maxX - level.bounds.minX, level.bounds.maxZ - level.bounds.minZ);
    return viewNearFor({ ...query, grow: true, outside: Math.hypot(dx, dy, dz), above });
  }

  /** The boxes the cut is measured on, and what they were worked out from. */
  private cutBoxesOf: {
    level: Bounds | null | undefined;
    dataset: Dataset | null;
    count: number;
    mirror: string;
    laps: RaceState['laps'] | null;
    boxes: Bounds[] | null;
    fallback: Bounds[] | null;
  } | null = null;
  /** The cut as the store last said it, to tell the wheel's changes from the panel's. */
  private lastStoreCut = { depth: 0, slab: 0 };

  /**
   * Hand the panel's cut to the camera, and the camera's own changes (the
   * wheel, the cut ending as the view leaves the parallel projection) back
   * to the store; and give the camera the scene's boxes, which it measures
   * the cut on: on the race tab (`race`) the laps' track and the course's
   * level. Off on the turntable (`ownScene`), which has a scene of its own.
   */
  private syncCut(s: ReturnType<typeof snapshot>, ownScene: boolean, race: RaceState | null): void {
    const c = this.camera;
    const want = s.camera.cut;
    if (want.depth !== this.lastStoreCut.depth || want.slab !== this.lastStoreCut.slab) {
      this.lastStoreCut = { depth: want.depth, slab: want.slab };
      c.setCut(want.depth, want.slab);
    }
    if (c.cutChanged) {
      c.cutChanged = false;
      // Said once a change, not each frame: panning moves the depth shown, not the cut.
      const next = { depth: c.cutOn ? Math.max(c.cut, 1e-6) : 0, slab: c.slab };
      this.lastStoreCut = next;
      useStore.getState().patchCamera({ cut: next });
    }
    // The scene's boxes as the camera sees them (through the axis mirror): the
    // camera measures the cut on them after the frame's own moves, so the cut
    // never lags a frame behind them.
    const cuttable = c.projection === 'orthographic' && !ownScene && this.cameraWorld !== 'vehicle';
    if (!cuttable) {
      c.sceneBoxes = null;
      c.sceneFallback = null;
      return;
    }
    // Worked out again only when the level, the data or the mirror change, not each frame.
    const level = s.level?.kind === 'model' ? s.level.bounds : null;
    const mirror = this.mirror.join(',');
    const k = this.cutBoxesOf;
    const count = s.dataset?.count ?? 0;
    const laps = race ? race.laps : null;
    if (!k || k.level !== level || k.dataset !== s.dataset || k.count !== count || k.mirror !== mirror || k.laps !== laps) {
      const track = race && race.laps.length ? raceBounds(race) : null;
      const trackBox = track && Number.isFinite(track.minX) && Number.isFinite(track.maxX) ? this.toDisplay(track) : null;
      this.cutBoxesOf = race
        ? {
            // The race analysis: what it draws is the laps' track (and the course's level, where one is loaded).
            level,
            dataset: s.dataset,
            count,
            mirror,
            laps,
            boxes: trackBox || level ? [...(trackBox ? [trackBox] : []), ...(level ? [this.toDisplay(level)] : [])] : null,
            fallback: trackBox ? [trackBox] : null,
          }
        : {
            level,
            dataset: s.dataset,
            count,
            mirror,
            laps,
            boxes: this.sceneBoxes(s),
            fallback: s.dataset && s.dataset.count > 0 ? [this.toDisplay(s.dataset.bounds)] : null,
          };
    }
    c.sceneBoxes = this.cutBoxesOf!.boxes;
    c.sceneFallback = this.cutBoxesOf!.fallback;
  }

  /**
   * The level's box and the action's (not every far straggler of the data's
   * bounds: aircraft tens of kilometres out would put the front of the scene
   * where nothing is to be seen), in the camera's space.
   */
  private sceneBoxes(s: ReturnType<typeof snapshot>): Bounds[] | null {
    const boxes: Bounds[] = [];
    if (s.level?.kind === 'model' && s.level.bounds) boxes.push(s.level.bounds);
    if (s.dataset && s.dataset.count > 0) boxes.push(this.actionBox(s.dataset));
    return boxes.length ? boxes.map((b) => this.toDisplay(b)) : null;
  }

  /** The parallel view's cut as it is now: how deep past the front of what is in view, the slice, how deep what is in view is (world units); null outside a parallel view. */
  cutState(): { on: boolean; depth: number; slab: number; viewDepth: number } | null {
    const c = this.camera;
    if (c.projection !== 'orthographic') return null;
    return { on: c.cutOn, depth: c.cut, slab: c.slab, viewDepth: Math.max(0, c.viewBack - c.viewFront) };
  }

  /** Whether a world point is cut away by the parallel view's cut, so neither drawn nor labelled. */
  cutAway(x: number, y: number, z: number): boolean {
    const c = this.camera;
    if (c.projection !== 'orthographic' || !c.cutOn) return false;
    const p = this.mirrorPoint(x, y, z);
    const f = c.forward(new Vector3());
    const d = (p.x - c.position.x) * f.x + (p.y - c.position.y) * f.y + (p.z - c.position.z) * f.z;
    return d < c.camera.near || d > c.camera.far;
  }

  /**
   * The far plane for this view: the calibrated one, pushed out to the far side of
   * the level and the data when the camera has flown further away than that.
   *
   * The calibration sets far from the data's extent, so a small dataset seen from a
   * few kilometres up lay wholly past it and vanished - heat, lines and all - the
   * moment the camera crossed it. With the near plane moving out with the distance
   * (`nearForView`), the ratio stays where depth precision wants it.
   */
  private farForView(far: number, s: ReturnType<typeof snapshot>, raceTab: boolean): number {
    if (raceTab) return far;
    const level = s.level?.kind === 'model' ? s.level : null;
    const boxes = [level?.bounds, s.dataset?.bounds].filter((b) => b !== undefined);
    if (!boxes.length) return far;
    const p = this.mirrorPoint(this.camera.position.x, this.camera.position.y, this.camera.position.z);
    let reach = 0;
    for (const b of boxes) {
      const dx = Math.max(Math.abs(b.minX - p.x), Math.abs(b.maxX - p.x));
      const dy = Math.max(Math.abs(b.minY - p.y), Math.abs(b.maxY - p.y));
      const dz = Math.max(Math.abs(b.minZ - p.z), Math.abs(b.maxZ - p.z));
      reach = Math.max(reach, Math.hypot(dx, dy, dz));
    }
    return Number.isFinite(reach) ? Math.max(far, reach * 1.1) : far;
  }

  /**
   * The person whose figure is under a CSS-pixel canvas position, the nearest
   * along the view ray; null when no figure is there. Picks by the figure as
   * drawn (turned, and grown to its on-screen minimum), so a click on a wing
   * is that aircraft, not whichever track's centre lies nearest the pointer.
   */
  figureAt(cssX: number, cssY: number, hover = false): number | null {
    const d = this.dataset;
    const ray = this.rayAt(cssX, cssY);
    if (!d?.personId || !ray) return null;
    if (this.gpuTracksParams) return this.gpuUnitAt(ray, cssX, cssY, hover);
    if (!this.figureBatches) return null;
    const box = this.figureReplay.hit([ray.origin.x, ray.origin.y, ray.origin.z], [ray.dir.x, ray.dir.y, ray.dir.z]);
    const row = box >= 0 && this.cursor ? this.cursor.cubeRows[box] : -1;
    return row >= 0 ? d.personId[row] : null;
  }

  /**
   * The GPU-placed unit under the pointer: every unit placed on the CPU at the
   * playhead (the shader's arithmetic, evaluate.ts), the nearest whose drawn
   * size the ray passes within. Asked again for the same pixel, playhead and
   * view it answers from the last time, so a hover does not redo it each frame.
   * A `hover` over more units than one frame should look at goes through them
   * a slice a frame and answers from the last whole pass meanwhile: a million
   * units looked at in one frame were a dropped frame each frame the view moved.
   */
  private gpuUnitAt(ray: { origin: { x: number; y: number; z: number }; dir: { x: number; y: number; z: number } }, cssX: number, cssY: number, hover: boolean): number | null {
    const p = this.gpuTracksParams!;
    const st = p.store;
    const key = `${Math.round(cssX)},${Math.round(cssY)},${p.t.toFixed(3)},${this.viewProjArr.join(',')}`;
    if (this.gpuPick && this.gpuPick.key === key) return this.gpuPick.person;
    let scan = this.gpuScan;
    if (!hover || st.tracks <= PICK_SLICE) scan = { store: st, next: 0, best: -1, bestT: Infinity };
    else if (!scan || scan.store !== st) scan = this.gpuScan = { store: st, next: 0, best: -1, bestT: Infinity };
    const to = hover ? Math.min(st.tracks, scan.next + PICK_SLICE) : st.tracks;
    this.pickRange(p, ray, scan, to);
    if (scan.next < st.tracks) return this.gpuPick?.person ?? null;
    const person = scan.best >= 0 ? st.personOf[scan.best] : null;
    this.gpuPick = { key, person, t: scan.best >= 0 ? scan.bestT : Infinity };
    if (scan === this.gpuScan) this.gpuScan = null;
    return person;
  }

  /** Tracks `scan.next` up to `to` looked at for the unit under the ray, `scan` kept up to date. */
  private pickRange(p: GpuTracksParams, ray: { origin: { x: number; y: number; z: number }; dir: { x: number; y: number; z: number } }, scan: PickScan, to: number): void {
    const st = scan.store;
    const pose = this.pickPose;
    const o = ray.origin;
    const dir = ray.dir;
    const f32 = trackFloats(st.trackData);
    const T = st.trackData;
    const oa = this.pickO;
    const da = this.pickD;
    oa[0] = o.x;
    oa[1] = o.y;
    oa[2] = o.z;
    da[0] = dir.x;
    da[1] = dir.y;
    da[2] = dir.z;
    // Near enough to matter: the longest figure at true size, or the pixel minimum at the box's distance.
    const fixed = 200 * p.scale + (p.focalPx > 0 ? 0 : Math.max(p.minPixels, 8) * p.orthoPx);
    const perDistance = p.focalPx > 0 ? Math.max(p.minPixels, 8) / p.focalPx : 0;
    const visible = p.visible ?? null;
    let i = scan.next;
    for (; i < to; i++) {
      if (!isShown(visible, i)) continue;
      const b = i * TRACK_U32;
      const n = T[b + 1];
      if (n === 0 || p.t < keyTime(st, b, T[b])) continue;
      // Held past its last key as the drawing holds it: a still unit's one key for good.
      if (p.t > keyTime(st, b, T[b] + n - 1) + heldFor(f32, b, p.stale)) continue;
      if (!rayNearTrack(st, i, oa, da, fixed, perDistance)) continue;
      if (!evaluateTrack(st, i, p.t, p.stale, pose)) continue;
      const dx = pose.x - o.x;
      const dy = pose.y - o.y;
      const dz = pose.z - o.z;
      const along = dx * dir.x + dy * dir.y + dz * dir.z;
      if (along <= 0 || along > scan.bestT) continue;
      const off = Math.hypot(dx - dir.x * along, dy - dir.y * along, dz - dir.z * along);
      // Its drawn half length: true size, or the pixel minimum at that distance.
      const longest = f32[b + 4];
      const px = p.focalPx > 0 ? along / p.focalPx : p.orthoPx;
      const half = Math.max(longest * p.scale, p.minPixels * px) / 2;
      if (off <= Math.max(half, 4 * px)) {
        scan.bestT = along;
        scan.best = i;
      }
    }
    scan.next = i;
  }

  /** The people inside vehicles this frame (`FigureReplay.inside`): by whose box the vehicle is, and the other way; null: nobody. */
  ridersInside(): { inside: ReadonlyMap<number, readonly number[]>; insideOf: ReadonlyMap<number, number> } | null {
    const g = this.gpuTracksParams;
    if (!g) return this.figureReplay.inside.size ? this.figureReplay : null;
    if (!g.store.rides) return null;
    // Placed by the GPU: from the store's own rides, once a moment.
    const was = this.gpuInside;
    if (was?.store !== g.store || was.t !== g.t) this.gpuInside = { store: g.store, t: g.t, ...ridersInsideAt(g.store, g.t) };
    return this.gpuInside!.inside.size ? this.gpuInside : null;
  }
  private gpuInside: ({ store: GpuTrackStore; t: number } & ReturnType<typeof ridersInsideAt>) | null = null;

  /** Every unit's place on the CPU on the GPU path (`askAllTracks`): until when asked for, and the places. */
  private allTracksUntil = 0;
  private readonly allTracks = new AllTracks();

  /**
   * Every live unit in `liveTracks` for the next half second, also where the GPU places the figures (which
   * otherwise puts only the units in question there): asked for each frame by what shows every unit's
   * place - the labels, the 2D map.
   */
  askAllTracks(): void {
    this.allTracksUntil = performance.now() + 500;
    // A paused replay draws no unit anew by itself: on until every one has its place.
    if (this.gpuTracksParams && !this.allTracks.settled) this.invalidate(1);
  }

  /** Person `person`'s label is drawn: placed exactly from the next frame on, not along its velocity (`AllTracks`). */
  labelPlaced(person: number): void {
    if (this.gpuTracksParams) this.allTracks.exactly(person);
  }

  /** The units placed on the CPU for `askAllTracks` in the last frame, and its milliseconds (0 on the CPU path). */
  get allTracksInfo(): { count: number; exact: number; ms: number } {
    return { count: this.allTracks.count, exact: this.allTracks.exact, ms: this.allTracks.ms };
  }

  private gpuPick: { key: string; person: number | null; t: number } | null = null;
  /** A hover's pass through the units, a slice a frame (`gpuUnitAt`). */
  private gpuScan: PickScan | null = null;
  private readonly pickPose = emptyPose();
  private readonly pickO = [0, 0, 0];
  private readonly pickD = [0, 0, 0];

  /**
   * Whether `d`'s units are placed by the GPU here (its size, the backend, `?gputracks`) when its figures are
   * drawn: what it needs worked out on the CPU differs (no motion model, `prefetch.ts`).
   */
  placesOnGpu(d: Dataset): boolean {
    if (!(this.renderer?.gpuTracksMaxBytes ?? 0) || !d.time || !d.personId) return false;
    if (registeredGpuTrackStore(d)) return true;
    const force = gpuTracksForced();
    return force !== false && (force === true || d.personLabels.length >= (isOverlay(d) ? GPU_TRACKS_FROM_OVERLAY : GPU_TRACKS_FROM));
  }

  /**
   * The GPU tracks for the loaded dataset, when it has so many units that
   * the GPU places them (and the backend can): built once, a slice a frame
   * (`undefined` until it is ready), null otherwise.
   */
  private gpuStoreFor(s: ReturnType<typeof snapshot>, renderer: Renderer): GpuTrackStore | null | undefined {
    const d = this.dataset;
    const max = renderer.gpuTracksMaxBytes ?? 0;
    if (!d || !max || !d.time || !d.personId) return null;
    // An overlay loaded straight into tracks (overlay/lean): drawn from them whatever its size.
    const lean = registeredGpuTrackStore(d);
    // The tracks' pipelines are compiled while the store is built (`gpuTracksReady`): until both are done, pending.
    if (lean) return renderer.gpuTracksReady?.() === false ? undefined : lean;
    const force = gpuTracksForced();
    if (force === false || (d.personLabels.length < (isOverlay(d) ? GPU_TRACKS_FROM_OVERLAY : GPU_TRACKS_FROM) && !force)) return null;
    if (s.team.session >= 0 && d.sessionId && d.sessionLabels.length > 1) return null;
    const ready = renderer.gpuTracksReady?.() ?? true;
    const store = gpuTrackStoreSliced(d, { maxKeys: Math.floor(max / 8) }, boxesSteps);
    return store && !ready ? undefined : store;
  }

  /**
   * A frame of the GPU tracks: the playhead and view for the compute pass,
   * the screen-size threshold below which a unit is a dart nudged by the
   * frame time, and on the CPU only the units someone follows or picked
   * (for the labels, the card and the follow camera).
   */
  private gpuFrame(s: ReturnType<typeof snapshot>, store: GpuTrackStore): void {
    this.lastGpuStore = store;
    this.cutUnits = [];
    const t = this.playhead;
    // Models still to come: the ones the view needs first (`prioritiseLateKinds`), those back taken in within a
    // budget (`takeModelAnswers`), the rest by the next frames.
    takeModelAnswers();
    prioritiseLateKinds(store, t, this.pickViewProj);
    const r = useReplayStore.getState();
    const hgt = Math.max(1, this.cssSize()[1]);
    const persp = this.camera.projection === 'perspective';
    const focal = persp ? hgt / (2 * Math.tan((s.camera.fov * Math.PI) / 360)) : 0;
    // Frame time steers how small a unit may be and still be a figure: slow frames, more darts.
    const ms = this.frameMsAvg;
    // Frames come at the display's rate when there is room (about 16.7 ms at 60 Hz): figures grow back slowly
    // while that holds, darts take over quickly when a frame runs late.
    // "At a distance: figure" keeps every unit a figure whatever the frame time (`governDart`).
    this.dartPx = governDart(this.dartPx, ms, s.team.farMode);
    // Likewise the full detail: from 40 px on screen (`figures/detail.ts`), drawn from further up while frames run late.
    // ("Model detail" other than automatic: the full build from 40 px whatever the frame time.)
    // From the member's own "Figure detail distance" (20 px at the default 2), raised only while frames keep running late.
    const now = performance.now();
    if (ms <= 19) this.gpuLateSince = now;
    this.fullPx = governGpuFull(this.fullPx, ms, now - this.gpuLateSince, s.team.modelDetail, fullFloorPx(useDetailDistance.getState().distance));
    this.noteDetailNow(this.fullPx, now);
    this.gpuTracksParams = {
      store,
      t,
      focalPx: focal,
      orthoPx: persp ? 0 : this.camera.orthoHeight / hgt,
      minPixels: s.team.figurePixels,
      stale: s.timeline.defaultLifetime,
      scale: store.units * Math.max(0.01, s.team.figureScale),
      fullPx: this.fullPx,
      detailDistance: useDetailDistance.getState().distance,
      dartPx: this.dartPx,
      triangleBudget: 40_000_000,
      trailSeconds: s.team.trailSeconds,
      // Drop lines as the CPU path draws them (below): to the data's floor.
      dropFloor: this.dataset && dropLinesOn(this.dataset, useReplayStore.getState().dropLines) ? this.dataset.bounds.minY : null,
      // The team toggles and filters, and what the recording itself hides now (ACMI Visible=0).
      visible: this.dataset ? withHidden(store, this.dataset, trackVisibility(store, this.dataset, s.teamVisibility, drawnFilters(s.filters), s.team.unitsHidden), t) : null,
      weapons: s.team.weapons ? 1.5 : 0,
      effectScope: this.effectScope,
      eventKinds: s.team.shots === false ? (s.team.explosions === false ? 'none' : 'explosions') : s.team.explosions === false ? 'shots' : 'all',
      markerSeconds: markerSeconds(),
      farMode: FAR_MODE_ID[s.team.farMode],
      fogOff: s.team.fogMode === 'off',
      symbolThreshold: symbolThreshold(s.team.figurePixels, s.team.symbolPx),
      symbolPx: s.team.symbolPx,
      weaponDrops: s.team.weaponMarks,
      cut: this.cutNow?.data,
      keep: r.follow !== null ? (store.trackOf[r.follow] ?? -1) : -1,
    };
    // The units in question, on the CPU.
    const want = new Set<number>();
    if (r.follow !== null) want.add(r.follow);
    if (r.pairFrom !== null) want.add(r.pairFrom);
    if (r.pair) for (const p of r.pair) want.add(p);
    // The second unit of the padlock and target views, which the camera and its card read.
    if (r.targetPerson !== null) want.add(r.targetPerson);
    // Both sides of the exchanges whose engagement lines are drawn (ui/replay/engagements.ts).
    for (const p of engagedTracks) want.add(p);
    // The subjects the caster's camera frames (ui/insights/CasterCinema.tsx).
    for (const p of castTracks) want.add(p);
    // Who uses an ability now and whom it is cast at: its area goes with them (`frameAbilities`).
    if (this.dataset && this.showsAbilities(s)) {
      for (const { use } of abilitiesNow(this.dataset, t, this.effectScope, s.team.session)) {
        want.add(use.person);
        if (use.target) want.add(targetPerson(this.dataset, use.target, catalogName, use.row));
      }
    }
    const tracks: typeof this.liveTracks = [];
    const pose = this.gpuPose;
    for (const p of want) {
      const i = store.trackOf[p] ?? -1;
      if (i < 0 || !evaluateTrack(store, i, t, s.timeline.defaultLifetime, pose)) continue;
      const f = pose.f;
      tracks.push({ person: p, row: rowOfKey(store, i, pose.key), x: pose.x, y: pose.y, z: pose.z, yaw: Math.atan2(f[0], -f[2]), pitch: Math.asin(Math.max(-1, Math.min(1, f[1]))), q: null });
    }
    // Every other shown unit too while the labels or the 2D map ask for them (`askAllTracks`): placed on the CPU
    // as the compute pass places them, never read back from the GPU.
    if (now < this.allTracksUntil) this.allTracks.collect(store, t, s.timeline.defaultLifetime, this.gpuTracksParams.visible ?? null, want, tracks);
    else this.allTracks.rest();
    // As on the CPU path (`filterCubes`): what the cut takes is not drawn, so it has no label either.
    const cut = this.cutNow?.data ?? null;
    if (cut) {
      this.liveTracks = [];
      for (const x of tracks) (x.person === r.follow || this.unitInCut(cut, x.x, x.y, x.z) ? this.liveTracks : this.cutUnits).push(x);
    } else this.liveTracks = tracks;
    // Fires burning on the units: the burning ones only, placed on the CPU (figures/fires.ts).
    if (s.team.fires && this.dataset) {
      const ortho = persp ? 0 : this.camera.orthoHeight / hgt;
      const eye = this.camPos;
      this.drawFires(this.dataset, store, t, eye, ortho ? () => ortho : (x, y, z) => Math.hypot(x - eye[0], y - eye[1], z - eye[2]) / focal);
    } else this.fireLayer.left = 0;
    if (s.team.hitMarks && this.dataset) {
      const ortho = persp ? 0 : this.camera.orthoHeight / hgt;
      const eye = this.camPos;
      this.drawHitMarks(this.dataset, store, t, eye, ortho ? () => ortho : (x, y, z) => Math.hypot(x - eye[0], y - eye[1], z - eye[2]) / focal);
    } else this.hitMarkLayer.drawn.count = 0;
  }

  /**
   * The fires burning at `t` into the frame's triangles: onto the figures' (or
   * the weapons') where the CPU drew them, else their own (`store`: the GPU
   * tracks place the units, the burning ones are evaluated here).
   */
  private drawFires(d: Dataset, store: GpuTrackStore | null, t: number, eye: ArrayLike<number>, pixelSize: (x: number, y: number, z: number) => number): void {
    const fires = firesSoon(d);
    this.fireLayer.left = 0;
    if (!fires.count) return;
    this.posesFor(d, store, t, eye, pixelSize);
    const v = this.fireView;
    const ft = this.figureTris;
    const out = store || !ft ? this.fireTris : ft.data === this.weaponTris.data ? this.weaponTris : this.figureReplay.tris;
    if (out === this.fireTris) out.reset();
    this.noteEffects(out.count, store, t).fires = true;
    if (this.fireLayer.build(fires, v, out) > 0 || ft) this.figureTris = out.count ? { data: out.data, count: out.count } : ft;
  }

  /** The last-known marks (`figures/lastKnown.ts`) onto this frame's triangles, from this view's camera. */
  private drawLastKnown(s: ReturnType<typeof snapshot>, d: Dataset): void {
    const at = this.markSight(s, d);
    if (!at) return;
    const { m, deaths } = at;
    const view: LastKnownView = {
      ...at.view,
      // The dead and those of a round that is over are not out of sight (Siege: rings of the last round's attackers over
      // the rooms while the next one was prepared).
      over: (p, seen, session) => (deaths ? deadAt(deaths, p, this.playhead, matchOfSession(d, session)) : false) || nextRoundAt(d, session, seen) <= this.playhead,
      onFoot: (_, row) => row >= 0 && ((this.figureReplay.wordOf(d, row, this.figureReplay.kindOf(d, row)) >>> 16) & 15) === Domain.Person,
    };
    this.lastKnownAt = { m, view, base: this.ontoTris((out) => this.lastKnown.build(d, m, view, out)) };
  }

  /** The rings under units whose place was worked out (`figures/workedOutMarks.ts`), onto this frame's triangles. */
  private drawWorkedOut(s: ReturnType<typeof snapshot>, d: Dataset): void {
    // Asked for here too, a slice a frame: where the graphics card places the figures nothing else may want the model.
    if (!MotionModel.of(d, s.team.session)) return;
    const at = this.markSight(s, d);
    if (!at) return;
    const long = this.figureReplay.drawnLength;
    const view: WorkedOutView = { ...at.view, deaths: at.deaths, halfOf: (p) => (long.get(p) ?? 0) * 0.55 * at.view.units };
    this.workedOutAt = { m: at.m, view, base: this.ontoTris((out) => this.workedOut.build(d, at.m, view, out)) };
  }

  /** `build` writes after this frame's triangles; returns where its own begin. */
  private ontoTris(build: (out: VertexBuffer) => number): number {
    const out = this.lastKnownTris;
    const ft = this.figureTris;
    // The marks before these are in the buffer already.
    if (!ft || ft.data !== out.data || ft.count !== out.count) {
      out.reset();
      if (ft && ft.count > 0) out.appendRaw(ft.data, ft.count);
    }
    const base = out.count;
    if (build(out) > 0) this.figureTris = { data: out.data, count: out.count };
    else out.count = base;
    return base;
  }

  /** What marks on the ground are drawn by: the moment, this view's camera, who is shown. */
  private markSight(s: ReturnType<typeof snapshot>, d: Dataset): { m: MotionModel; deaths: Deaths | null; view: Pick<LastKnownView, 't' | 'session' | 'pixelSize' | 'units' | 'shown' | 'colourOf'> } | null {
    if (!MotionModel.ready(d, s.team.session)) return null;
    const m = MotionModel.of(d, s.team.session);
    if (!m) return null;
    const eye: [number, number, number] = [this.camPos[0], this.camPos[1], this.camPos[2]];
    const hgt = Math.max(1, this.cssSize()[1]);
    const focal = hgt / (2 * Math.tan((s.camera.fov * Math.PI) / 360));
    const ortho = this.camera.projection !== 'perspective' ? this.camera.orthoHeight / hgt : 0;
    const shown = this.personVisibility(s.teamVisibility, drawnFilters(s.filters));
    const cursor = this.cursor;
    const deaths = d.personId ? deathsSoon(d) : null;
    return {
      m,
      deaths,
      view: {
        t: this.playhead,
        session: s.team.session,
        pixelSize: ortho ? () => ortho : (x, y, z) => Math.hypot(x - eye[0], y - eye[1], z - eye[2]) / focal,
        units: unitsPerMetre(d),
        shown,
        colourOf: (p) => (cursor ? cursor.personColor(p) : [0.8, 0.8, 0.8]),
      },
    };
  }

  /**
   * This frame's fires and hit marks again for each video member's camera (`memberEffects.ts`), onto the host's
   * triangles before them; null when there are no members or no such effects this frame (the host's then serve).
   */
  private buildMemberEffects(renderer: Renderer): MemberTris[] | null {
    const at = this.effectsAt;
    const wa = this.weaponsAt;
    const lk = this.lastKnownAt;
    const wo = this.workedOutAt;
    const d = this.dataset;
    const cams = (at || wa || lk || wo) && d ? (renderer.memberCameras?.() ?? []) : [];
    if ((!at && !wa && !lk && !wo) || !d || !cams.length) {
      this.memberTriBufs.clear();
      return null;
    }
    const scales = new Map<string, Map<number, number>>();
    for (const m of this.memberFigures ?? []) if (m.drawnScale) scales.set(m.id, m.drawnScale);
    const fires = at?.fires ? firesSoon(d) : null;
    // The weapons come first in the host's triangles, the fires and marks after them: what is before both is kept.
    const base = Math.min(wa ? wa.base : Infinity, at ? at.base : Infinity, lk ? lk.base : Infinity, wo ? wo.base : Infinity);
    const host = this.figureTris;
    const mv = this.markView;
    const keepEye = mv.eye, keepPs = mv.pixelSize, keepSight = mv.inSight;
    const fv = this.fireView;
    const fireEye = fv.eye, firePs = fv.pixelSize;
    const ids = cams.map((c) => c.id);
    let i = 0;
    try {
      return buildMemberTris(cams, host, base, (eye, pixelSize, out) => {
        const id = ids[i++];
        // The balls as triangles here: a member's figures are its own, the host's ball instances are not in them.
        if (wa) this.memberWeapons.build(wa.d, { ...wa.view, eye, pixelSize, balls: null }, wa.live, out);
        if (at) {
          this.poseScales = at.store ? null : (scales.get(id) ?? null);
          this.posesFor(d, at.store, at.t, eye, pixelSize);
          if (fires && fires.count) this.memberFireLayer.build(fires, this.fireView, out);
          if (at.marks && at.marks.count) {
            mv.eye = eye;
            mv.pixelSize = pixelSize;
            // Their own way of looking is not known here: all round them.
            mv.inSight = undefined;
            this.memberMarkLayer.build(at.marks, mv, out);
          }
        }
        if (lk) this.memberLastKnown.build(d, lk.m, { ...lk.view, pixelSize }, out);
        if (wo) this.memberWorkedOut.build(d, wo.m, { ...wo.view, pixelSize }, out);
      }, this.memberTriBufs);
    } finally {
      this.poseScales = null;
      mv.eye = keepEye;
      mv.pixelSize = keepPs;
      mv.inSight = keepSight;
      fv.eye = fireEye;
      fv.pixelSize = firePs;
      if (at) this.fireStore = at.store;
    }
  }

  /** The effects that go by the camera begin in this frame's triangles at `base` vertices (the first to start them says). */
  private noteEffects(base: number, store: GpuTrackStore | null, t: number): NonNullable<Engine['effectsAt']> {
    if (!this.effectsAt) this.effectsAt = { base, store, t, fires: false, marks: null };
    return this.effectsAt;
  }

  /**
   * The marks of the shots that struck units in the time window, into the
   * frame's triangles as the fires go (after them: onto the fires' own where
   * those are this frame's).
   */
  private drawHitMarks(d: Dataset, store: GpuTrackStore | null, t: number, eye: ArrayLike<number>, pixelSize: (x: number, y: number, z: number) => number): void {
    this.hitMarkLayer.drawn.count = 0;
    const t0 = performance.now();
    // Worked out a few milliseconds a frame: the marks appear once they are ready, no frame waits for them.
    const marks = hitMarksStep(d, HIT_MARK_BUDGET_MS);
    const st = this.hitMarkStats;
    if (!marks) {
      st.workMs = Math.max(st.workMs, performance.now() - t0);
      st.pending++;
      this.invalidate(2);
      return;
    }
    if (!marks.count) return;
    st.marks = marks.count;
    st.vehicles = marks.vehicles.length;
    let placed = 0;
    for (const veh of marks.vehicles) if (veh.done) placed++;
    st.placed = placed;
    this.posesFor(d, store, t, eye, pixelSize);
    const team = useStore.getState().team;
    // The CPU figures as placed this frame, with their roll and their drawn size.
    const n = d.personLabels.length;
    if (this.markSlot.length < n) {
      this.markSlot = new Int32Array(n);
      this.markSeen = new Int32Array(n);
    }
    const stamp = ++this.markStamp;
    if (!store && team.figures && d.personId) {
      const placed = this.figureReplay.placed;
      for (let i = 0; i < placed.length; i++) {
        const r = placed[i].row;
        const p = r >= 0 && r < d.count ? d.personId[r] : -1;
        if (p >= 0 && p < n) {
          this.markSlot[p] = i;
          this.markSeen[p] = stamp;
        }
      }
    }
    const v = this.markView;
    v.t = t;
    v.seconds = team.hitMarkSeconds > 0 ? team.hitMarkSeconds : Infinity;
    v.float = team.hitMarkFloat;
    v.session = team.session;
    v.hide = team.hitMarkHide | 0;
    v.eye = eye;
    v.pixelSize = pixelSize;
    v.inSight = this.inSight;
    v.units = this.fireView.units;
    v.markScale = team.hitMarkScale;
    v.limbsOf = store ? () => this.crowdLimbs() : undefined;
    v.dataset = d;
    const ft = this.figureTris;
    const own = ft !== null && ft.data === this.fireTris.data;
    const out = own || store || !ft ? this.fireTris : ft.data === this.weaponTris.data ? this.weaponTris : this.figureReplay.tris;
    if (out === this.fireTris && !own) out.reset();
    this.noteEffects(out.count, store, t).marks = marks;
    if (this.hitMarkLayer.build(marks, v, out) > 0 || ft) this.figureTris = out.count ? { data: out.data, count: out.count } : ft;
    // Marks of people in sight still on their way from the worker: on a still picture too another frame shows them.
    if (this.hitMarkLayer.waiting) this.invalidate(2);
    const ms = performance.now() - t0;
    st.drawMs = Math.max(st.drawMs, ms);
    st.draws[st.n++ & 2047] = ms;
  }

  /** How the crowd's person `markPose` was just asked about is drawn by the GPU: their marks go with their limbs. */
  private crowdLimbs(): Limbs | undefined {
    const s = this.fireStore;
    if (!s || this.fireTrack < 0) return undefined;
    const words: [number, number, number] = [0, 0, 0];
    return personWordsNow(s, this.fireTrack, this.fireView.t, this.fireTrackPose, words, this.fireFigureScale, !peopleMove()) ? { words } : undefined;
  }

  /** A unit's pose for its hit marks: the CPU figure as placed, else as the fires take it. */
  private markPose(p: number, body: FireBody, out: MarkPose): boolean {
    if (!this.fireStore && p >= 0 && p < this.markSeen.length && this.markSeen[p] === this.markStamp) {
      const e = this.figureReplay.placed[this.markSlot[p]];
      out.x = e.fr.o[0];
      out.y = e.fr.o[1];
      out.z = e.fr.o[2];
      out.f[0] = e.fr.f[0];
      out.f[1] = e.fr.f[1];
      out.f[2] = e.fr.f[2];
      out.u[0] = e.fr.u[0];
      out.u[1] = e.fr.u[1];
      out.u[2] = e.fr.u[2];
      out.scale = e.scale / this.fireView.units;
      // A member's figure drawn at its own size (`memberFigures.ts`): the mark on it as drawn there.
      const ps = this.poseScales;
      if (ps) {
        const own = ps.get(p);
        const host = this.figureReplay.drawnScale.get(p);
        if (own !== undefined && host !== undefined && host > 0) out.scale *= own / host;
      }
      out.row = e.row;
      // Its marks lie on the figure it is drawn as, once that is drawn (not on a symbol or a stand-in).
      out.kind = e.shown ? e.kind : '';
      out.real = e.shown;
      out.limbs = e.limbs;
      return true;
    }
    this.poseRow = -1;
    if (!this.firePose(p, body, out)) return false;
    out.row = this.poseRow;
    // Inside a closed vehicle: not drawn themselves.
    if (this.fireStore && this.fireTrackPose.inside) return false;
    if (this.fireStore && this.dataset && out.row >= 0 && out.row < this.dataset.count) {
      // As the GPU tracks draw it: its kind's model, or the stand-in of one that could not be had.
      const kind = this.figureReplay.kindOf(this.dataset, out.row) ?? '';
      out.kind = kind;
      out.real = !!kind && !kindIsStandIn(kind);
    } else if (!this.fireStore) {
      // Not placed as a figure this frame: no surface to mark.
      out.kind = '';
      out.real = false;
    }
    return true;
  }

  /** The tables `firePose` reads, for this frame: the GPU tracks, or who each live track is. */
  private posesFor(d: Dataset, store: GpuTrackStore | null, t: number, eye: ArrayLike<number>, pixelSize: (x: number, y: number, z: number) => number): void {
    this.fireStore = store;
    if (!store) {
      const n = d.personLabels.length;
      if (this.fireSlot.length < n) {
        this.fireSlot = new Int32Array(n);
        this.fireSeen = new Int32Array(n);
      }
      const stamp = ++this.fireStamp;
      const tracks = this.liveTracks;
      for (let i = 0; i < tracks.length; i++) {
        const p = tracks[i].person;
        if (p >= 0 && p < n) {
          this.fireSlot[p] = i;
          this.fireSeen[p] = stamp;
        }
      }
    }
    const v = this.fireView;
    const team = useStore.getState().team;
    this.fireFigureScale = Math.max(0.01, team.figureScale);
    this.fireMinPixels = team.figurePixels;
    v.t = t;
    v.eye = eye;
    v.pixelSize = pixelSize;
    v.units = unitsPerMetre(d);
  }

  /** A person's pose for its fires (`drawFires`): the GPU tracks' evaluated on the CPU, or the live track's. */
  private firePose(p: number, body: FireBody, out: FirePose): boolean {
    const store = this.fireStore;
    if (store) {
      const i = store.trackOf[p] ?? -1;
      const g = this.gpuTracksParams;
      if (i < 0 || (g && !isShown(g.visible ?? null, i))) return false;
      const pose = this.fireTrackPose;
      this.fireTrack = i;
      if (!evaluateTrack(store, i, this.fireView.t, g ? g.stale : Infinity, pose, undefined, true, !!g?.fogOff, this.fireFigureScale * store.units)) return false;
      this.poseRow = rowOfKey(store, i, pose.key);
      out.x = pose.x;
      out.y = pose.y;
      out.z = pose.z;
      out.f[0] = pose.f[0];
      out.f[1] = pose.f[1];
      out.f[2] = pose.f[2];
      out.u[0] = pose.u[0];
      out.u[1] = pose.u[1];
      out.u[2] = pose.u[2];
      // As the GPU tracks draw it: true size, or as big as it takes to stay `figurePixels` long on screen.
      if (this.fireF32Of !== store.trackData) {
        this.fireF32Of = store.trackData;
        this.fireF32 = new Float32Array(store.trackData.buffer, store.trackData.byteOffset, store.trackData.length);
      }
      const longest = this.fireF32[i * TRACK_U32 + 4];
      const ps = this.fireView.pixelSize(pose.x, pose.y, pose.z);
      out.scale = Math.max(this.fireFigureScale, longest > 0 ? (this.fireMinPixels * ps) / (longest * this.fireView.units) : 0);
      out.length = longest > 0 ? longest : NaN;
      return true;
    }
    if (p < 0 || p >= this.fireSeen.length || this.fireSeen[p] !== this.fireStamp) return false;
    const tr = this.liveTracks[this.fireSlot[p]];
    this.poseRow = tr.row;
    out.scale = ((this.poseScales ?? this.figureReplay.drawnScale).get(p) ?? this.figureReplay.drawnScale.get(p) ?? 1) * this.fireFigureScale;
    out.length = this.figureReplay.drawnLength.get(p) ?? NaN;
    // As the figure is placed (`figures/replay.ts`): heading, and the pitch for aircraft; ground figures keep level.
    const yaw = Math.PI - tr.yaw;
    const pitch = body === FireBody.Air && Number.isFinite(tr.pitch) ? tr.pitch : 0;
    const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
    out.x = tr.x;
    out.y = tr.y;
    out.z = tr.z;
    out.f[0] = sy * cp;
    out.f[1] = sp;
    out.f[2] = cy * cp;
    out.u[0] = -sy * sp;
    out.u[1] = cp;
    out.u[2] = -cy * sp;
    return true;
  }

  /** The largest buffer the GPU tracks may use on this backend, bytes (0: none). */
  get gpuTracksMaxBytes(): number {
    return this.renderer?.gpuTracksMaxBytes ?? 0;
  }

  /** The GPU tracks' state for the stats: units, keys, reduction, bytes, build time. */
  gpuTracksInfo(): { tracks: number; keys: number; samples: number; tolerance: number; cpuMB: number; gpuMB: number; buildMs: number; dartPx: number } | null {
    const p = this.gpuTracksParams;
    if (!p) return null;
    const st = p.store;
    return { tracks: st.extraFrom ?? st.tracks, keys: st.keys, samples: st.samples, tolerance: st.tolerance, cpuMB: Math.round(st.bytes / 1e6), gpuMB: Math.round((this.renderer?.gpuTracksBytes ?? 0) / 1e6), buildMs: Math.round(st.buildMs), dartPx: Math.round(p.dartPx * 10) / 10 };
  }

  /** How many times true size a person's figure was drawn last frame (1 when not drawn as a figure). */
  figureScaleAt(person: number): number {
    return this.figureReplay.drawnScale.get(person) ?? 1;
  }

  private readonly unitFramePose = emptyPose();
  private readonly unitFrameSample = emptySample();
  private unitFrameIdx: { frame: number; placed: unknown; map: Map<number, number> } = { frame: -1, placed: null, map: new Map() };

  /**
   * Where a unit's figure is at this frame's playhead, in the view's space,
   * with its forward, up and drawn size: the marks drawn on a unit follow it
   * by this (`marks/frame.ts`). From the tables the frame was drawn from, on
   * the CPU - nothing read back from the graphics card. Past its last sample
   * (dead, gone) the unit is held where it was last; before its first, false.
   */
  unitFrame(person: number, out: UnitFrame): boolean {
    const d = this.dataset;
    if (!d || person < 0 || !d.personId) return false;
    const [mx, my, mz] = this.mirror;
    const team = useStore.getState().team;
    const units = unitsPerMetre(d);
    const store = this.gpuTracksParams ? this.lastGpuStore : null;
    let x = 0;
    let y = 0;
    let z = 0;
    let scale = 1;
    const f = out.f;
    const u = out.u;
    if (store) {
      const i = store.trackOf[person] ?? -1;
      const pose = this.unitFramePose;
      if (i < 0 || !poseHeld(store, i, this.playhead, pose)) return false;
      x = pose.x;
      y = pose.y;
      z = pose.z;
      f[0] = pose.f[0];
      f[1] = pose.f[1];
      f[2] = pose.f[2];
      u[0] = pose.u[0];
      u[1] = pose.u[1];
      u[2] = pose.u[2];
      // As the GPU tracks draw it: true size, or as big as it takes to stay `figurePixels` long on screen.
      const longest = trackFloats(store.trackData)[i * TRACK_U32 + 4];
      const c = this.camPos;
      const h = this.cssSize()[1] || 1;
      const ps = this.camera.projection === 'orthographic' ? this.camera.orthoHeight / h : Math.hypot(x - c[0], y - c[1], z - c[2]) / Math.max(1e-6, h / (2 * Math.tan((useStore.getState().camera.fov * Math.PI) / 360)));
      scale = Math.max(Math.max(0.01, team.figureScale), longest > 0 ? (team.figurePixels * ps) / (longest * units) : 0);
    } else {
      // The figure as the CPU placed it this frame, with its roll; looked up by person once a frame.
      const placed = this.figureReplay.placed;
      const idx = this.unitFrameIdx;
      if (idx.frame !== this.frameIndex || idx.placed !== placed) {
        idx.frame = this.frameIndex;
        idx.placed = placed;
        idx.map.clear();
        for (let k = 0; k < placed.length; k++) {
          const r = placed[k].row;
          if (r >= 0 && r < d.count) idx.map.set(d.personId[r], k);
        }
      }
      const k = idx.map.get(person);
      if (k !== undefined) {
        const e = placed[k];
        x = e.fr.o[0];
        y = e.fr.o[1];
        z = e.fr.o[2];
        f[0] = e.fr.f[0];
        f[1] = e.fr.f[1];
        f[2] = e.fr.f[2];
        u[0] = e.fr.u[0];
        u[1] = e.fr.u[1];
        u[2] = e.fr.u[2];
        scale = e.scale / units;
      } else {
        // Not drawn as a figure now (gone, or figures off): on its motion curve, held at its last sample.
        const m = MotionModel.of(d, team.session);
        const p = this.unitFrameSample;
        if (!m || !m.at(person, this.playhead, -1, p, matchOfSession(d, useStore.getState().team.session))) return false;
        x = p.x;
        y = p.y;
        z = p.z;
        if (p.hasAttitude) {
          rotateByQuat(p.q, 1, 0, 0, f);
          rotateByQuat(p.q, 0, 1, 0, u);
        } else {
          const l = Math.hypot(p.vx, p.vz);
          f[0] = l > 1e-6 ? p.vx / l : 1;
          f[1] = 0;
          f[2] = l > 1e-6 ? p.vz / l : 0;
          u[0] = 0;
          u[1] = 1;
          u[2] = 0;
        }
        scale = (this.figureReplay.drawnScale.get(person) ?? 1) * Math.max(0.01, team.figureScale);
      }
    }
    out.x = x * mx;
    out.y = y * my;
    out.z = z * mz;
    f[0] *= mx;
    f[1] *= my;
    f[2] *= mz;
    u[0] *= mx;
    u[1] *= my;
    u[2] *= mz;
    out.scale = scale;
    return true;
  }

  /**
   * The live tracks' trails along the curves they move on (`keptTrails.ts`), up to the unit itself, newest opaque and
   * fading backwards, over the whole length set. Points are left out only where the line would not visibly move for it.
   */
  private keepTrails(kept: KeptTrails, d: Dataset, motion: MotionModel | null, t: number, seconds: number, session: number): void {
    const tracks = this.liveTracks;
    // Without a motion model (a load past its rows): the samples themselves, straight from one to the next, a knot
    // `minGap` apart at least (`sampleTrailCurve.ts`): it copies them, and may hold `SAMPLE_KNOTS`.
    const samples = motion ? null : this.sampleCurves.at(d, t, seconds, session, Math.max(TRAIL_STEP_S, (tracks.length * seconds) / SAMPLE_KNOTS));
    const curve = motion ? arrayCurve(motion) : samples!;
    const lines = Math.max(1, this.canvas.height);
    const flat = this.camera.projection === 'orthographic';
    kept.begin(curve, t, TRAIL_STEP_S, `${session}`, {
      x: this.camPos[0],
      y: this.camPos[1],
      z: this.camPos[2],
      perUnit: flat ? 0 : (TRAIL_TOLERANCE_PX * 2 * Math.tan((useStore.getState().camera.fov * Math.PI) / 360)) / lines,
      flat: flat ? (TRAIL_TOLERANCE_PX * this.camera.orthoHeight) / lines : 0,
    });
    const deaths = deathsSoon(d);
    // Less than this between the trail's points: the thing stayed put, and draws none.
    const still = motion ? motion.units : samples!.units;
    const sessions = session >= 0 && d.sessionId ? d.sessionId : null;
    const knots = motion?.knots;
    const rowOf = knots ? (k: number) => knots[k] : (k: number) => samples!.rowOf(k);
    const otherSession = sessions ? (k: number) => k >= 0 && sessions[rowOf(k)] !== session : null;
    const seen = new Set<number>();
    for (const tr of tracks) {
      const p = tr.person;
      if (seen.has(p) || (d.personShared && d.personShared[p])) continue;
      seen.add(p);
      // A wreck leaves no trail.
      if (deaths?.any && deadAt(deaths, p, t, matchOfRow(d, tr.row))) continue;
      // Chaff, shells and debris leave no trail; a flare a short one of smoke (`symbolClass.ts`).
      const dom = this.domainOfRow(tr.row);
      if (dom === Domain.Chaff || dom === Domain.Shell || dom === Domain.Misc) continue;
      const flare = dom === Domain.Flare;
      const [r, g, b] = flare ? [0.78, 0.78, 0.76] : this.cursor!.personColor(p);
      kept.unit(motion && tr.row >= 0 ? motion.trackOfRow(tr.row) : p, flare ? Math.min(seconds, 1.2) : seconds, r, g, b, flare ? 0.5 : 0.8, still, otherSession);
    }
    if (samples && this.sampleCurves.reading) this.invalidate(1);
  }

  /**
   * The level's destruction brought to the playhead: whose match is shown on its own, what it changed (read when
   * first wanted), and the struck parts' tiles made for this time. Before the replay's own mode, and with the whole
   * match drawn at once, the level is whole.
   */
  private stepDamage(s: ReturnType<typeof snapshot>, renderer: Renderer): void {
    const store = useLevelDamage.getState();
    this.damageNow = null;
    if (store.on && store.matches.length && this.dataset?.time && s.level?.kind === 'model') {
      let m = this.damageMatches;
      if (m?.from !== store.matches) this.damageMatches = m = { from: store.matches, list: store.matches.map((x) => ({ match: x.match, objectives: ONE_OBJECTIVE })) };
      // The match shown, as the objectives find theirs; several at once: no level is all of theirs.
      const shown = objectiveSources(this.dataset, m.list, {}, s.filters, s.team.session, true);
      if (shown?.length === 1) {
        const changes = store.docs[shown[0].match];
        if (changes) this.damageNow = { changes, offset: shown[0].offset };
        else if (changes === undefined) wantLevelChanges(shown[0].match);
      }
    }
    const d = this.damageNow;
    const timed = !!d && s.mode === 'team' && s.timeline.mode !== 'all';
    if (this.damage.update(s.level, d?.changes ?? null, d && timed ? this.playhead + d.offset : null, geometryBusy(renderer))) this.invalidate(2);
    if (store.cut !== this.damage.active || store.shown !== (d?.changes.match ?? null)) useLevelDamage.setState({ cut: this.damage.active, shown: d?.changes.match ?? null, offset: d?.offset ?? 0 });
  }

  /** The objectives' lines for this frame, after `base`: coloured by the replay's teams, laid on the level. */
  /** The match documents' battles and a many-match load's objectives (`objectivesLazy.ts`), as one list while neither changes. */
  private objectiveGames(lite: LiteObjectives[]): ObjectiveGame[] {
    const games = useMatchStore.getState().games;
    if (!lite.length) return games;
    if (!games.length) return lite;
    const m = this.gamesMerged;
    if (m && m.games === games && m.lite === lite) return m.list;
    const list = [...games, ...lite];
    this.gamesMerged = { games, lite, list };
    return list;
  }

  /** The objectives' vertices (`from` to `to` of `data`) at a fraction of their alpha, to draw over the picture. */
  /** The height the level is cut at from above; Infinity: not. */
  private levelTop(): number {
    const c = this.cutNow?.level;
    return c && c[5] < FAR * 0.5 && c[3] <= 0.02 ? c[5] : Infinity;
  }

  /** The hole outlines not over the cut, made anew when the cut has moved half a metre. */
  private rimsInSight(): { data: Float32Array; count: number } | null {
    const rims = this.damage.rims;
    const top = this.levelTop();
    if (!rims || top === Infinity) return rims;
    const y = Math.round(top * 2) / 2;
    if (this.rimsUnder?.of !== rims.data || this.rimsUnder.y !== y) this.rimsUnder = { of: rims.data, y, lines: linesUnder(rims, y) };
    return this.rimsUnder.lines;
  }

  /**
   * The match replay's open roofs, brought to where they belong this frame: over the floor of the one followed, else
   * over the highest floor the recording uses (`openRoofs.ts`). Not from inside the rooms, whose walls are solid then,
   * nor through someone's own eyes, nor on the race, vehicle and board tabs.
   */
  private stepRoofs(s: ReturnType<typeof snapshot>, on: boolean, dt: number): void {
    const was = this.roofsAt;
    const r = useReplayStore.getState();
    const [wasIn, cockpit] = [this.inRooms, r.follow !== null && r.followMode === 'cockpit'];
    let next: number | null = null;
    this.inRooms = false;
    const wasOver = this.overPlan;
    this.overPlan = false;
    if (on && this.dataset && r.roofs === 'open') {
      const units = unitsPerMetre(this.dataset);
      if (roofsCanOpen(s.level, this.dataset, units)) {
        const tr = r.follow !== null ? this.liveTracks.find((x) => x.person === r.follow) : undefined;
        const cut = roofCut(this.dataset, units, tr ? tr.y : null);
        // Following someone from behind, the camera is in the walls as often as in the room: opened as from above.
        this.inRooms =
          cockpit || (r.follow === null && (amongPeople(wasIn, this.camPos[1], cut, units) || besideSomeone(wasIn, this.camPos, this.liveTracks, units)));
        next = this.inRooms ? null : easeCut(was, cut, dt, units);
        if (next !== null && was !== null && Math.abs(next - was) < 0.002 * units) next = was;
        this.overPlan = overPlan(wasOver, this.camPos[1], next, units);
      }
    }
    if (next === was && wasIn === this.inRooms && wasOver === this.overPlan) return;
    this.roofsAt = next;
    this.invalidate(2);
  }

  /** The level's look this frame: solid from inside its rooms and, over them, as a plan (`openRoofs.ts`). */
  private levelNow(draw: LevelDraw | null): LevelDraw | null {
    return draw && (this.inRooms || this.planOn) ? fromInside(draw) : draw;
  }

  /**
   * The open roofs drawn as a plan: from over them, with no cut of the viewer's or the caster's, the look the level
   * opened with, and no display of its own look (the tactical one).
   */
  private stepPlan(s: ReturnType<typeof snapshot>): void {
    this.planOn = false;
    const c = this.cutNow;
    if (!this.overPlan || !c?.level || !this.dataset || this.subjectCut !== null || anyCut(s.slice) || useReplayStore.getState().look.on) return;
    const draw = buildLevelDraw(s.level, this.levelDrawBias());
    if (!draw || fromInside(draw) === draw) return;
    this.planOn = true;
    this.cutNow = { ...c, level: planOf(c.level, this.dataset, unitsPerMetre(this.dataset)) };
  }

  /** Whether the people the level's walls and floors hide show through them (`peopleThrough.ts`). */
  private peopleShowThrough(s: ReturnType<typeof snapshot>): boolean {
    if (!this.dataset || !roofsCanOpen(s.level, this.dataset, unitsPerMetre(this.dataset))) return false;
    const r = useReplayStore.getState();
    return r.roofs === 'open' && (r.follow === null || r.followMode !== 'cockpit');
  }

  /** How much of the objectives shows through what hides them: a trace from above, next to nothing from inside a room. */
  private throughWalls(): number {
    return this.inRooms ? ROOM_XRAY : OBJECTIVE_XRAY;
  }

  /** The top lines that change on a click, not a frame: the renderer uploads them only when their version moves. */
  private staticTop(): { data: Float32Array; count: number; version: number } | null {
    const rims = this.damageNow && this.rimsHow === 'over' ? this.rimsInSight() : null;
    const lines = withTeamLines(withSuspicionLines(withInsightLines(withManeuverLines(withPlaceLines(rims)))));
    const c = this.staticTopCache;
    if ((lines?.data ?? null) === c.lines) return c.out;
    c.lines = lines?.data ?? null;
    c.out = lines ? { data: lines.data, count: lines.count, version: ++c.version } : null;
    return c.out;
  }

  private objectiveXray(data: Float32Array | null, from: number, to: number, share = OBJECTIVE_XRAY): { data: Float32Array; count: number } | null {
    const n = to - from;
    if (!data || n <= 0) return null;
    if (this.xrayVerts.length < n * 7) this.xrayVerts = new Float32Array(Math.ceil(n * 1.5) * 7);
    const out = this.xrayVerts;
    out.set(data.subarray(from * 7, to * 7));
    for (let i = 6; i < n * 7; i += 7) out[i] *= share;
    return { data: out, count: n };
  }

  /**
   * The spawn markers of the loaded level's layout (`spawnMarks.ts`), in the
   * replay's team colours, out of use where a replay says the flag is the
   * other side's at the playhead; null when they are not shown.
   */
  private frameSpawns(s: ReturnType<typeof snapshot>, sources: ObjectiveSource[]): SpawnMarkDraw | null {
    const sd = useSpawnDisplay.getState();
    const id = sd.mode === 'points' && useObjectivesStore.getState().on ? levelIdOfLevel(s.level) : null;
    if (id) wantLayouts(id.game, id.level);
    const layout = id ? shownLayout(id.game, id.level) : null;
    const d = this.dataset;
    // Who holds the flags: the shown battle's capture timeline, else the one loaded when there is one.
    const one = sources.length === 1 ? sources[0] : null;
    let timeline = one?.timeline ?? null;
    let offset = one?.offset ?? 0;
    if (!timeline && layout) {
      const all = Object.values(useObjectivesStore.getState().timelines);
      if (all.length === 1) {
        timeline = all[0];
        offset = d && d.epochMs === null ? (d.timeOrigin ?? 0) : 0;
      }
    }
    const spawnTeams =
      d && layout
        ? teamsBySpawns(d, teamPointsOf(layout.spawnPoints, (p) => (p.team ? { team: p.team, x: p.position[0], z: p.position[2] } : null)), s.team.session >= 0 ? s.team.session : null)
        : null;
    return this.spawnLayer.build({
      layout,
      mode: sd.mode,
      lines: sd.lines,
      filter: { owner: sd.owner, team: sd.team, stage: sd.stage },
      // The layout's teams are the mission's sides; which data team took each in the match(es) shown: by where they spawned.
      teamColor: (team) => {
        const m = spawnTeams ? spawnTeams.get(team) : undefined;
        if (m !== undefined) return teamMemberColor(m, 0, 1);
        const i = (d?.teamLabels ?? []).indexOf(String(team));
        return i >= 0 ? teamMemberColor(i, 0, 1) : teamMemberColor(Math.max(0, team - 1), 0, 1, []);
      },
      timeline,
      t: this.playhead + offset,
    });
  }

  /** The notes' pins at the playhead (every pin in All mode); null when off or none. */
  private frameNotePins(s: ReturnType<typeof snapshot>): SpawnMarkDraw | null {
    const n = useNotes.getState();
    if (!n.pins || !n.book.notes.length) return null;
    this.notePins.onReady ??= () => this.invalidate(2);
    const all = s.timeline.mode === 'all' || !this.dataset?.time;
    return this.notePins.build(n.book.notes, n.rev, this.dataset, all ? null : this.playhead);
  }

  private frameObjectives(s: ReturnType<typeof snapshot>, sources: ObjectiveSource[], base: Float32Array | null, baseCount: number): { data: Float32Array | null; count: number } {
    const d = this.dataset;
    const level = s.level;
    const top = level?.kind === 'model' ? level.bounds.maxY + 50 : 1e5;
    const ray = { origin: { x: 0, y: top, z: 0 }, dir: { x: 0, y: -1, z: 0 } };
    const ground = level
      ? (x: number, z: number, from?: number) => {
          ray.origin.x = x;
          ray.origin.y = from ?? top;
          ray.origin.z = z;
          return this.inspector.surfaceHit(ray)?.y ?? null;
        }
      : null;
    /** The ground itself, under roofs and trees, for areas and their hatching. */
    const bare = level
      ? (x: number, z: number) => {
          ray.origin.x = x;
          ray.origin.y = top;
          ray.origin.z = z;
          return this.inspector.groundHit(ray)?.y ?? null;
        }
      : null;
    const played = s.team.session >= 0 ? s.team.session : null;
    // The first battle with team spawns: its spawns are the ones laid on the ground (the others' same spawns are
    // left out as repeats), and a played match's own document may have none beside the map's shared objectives.
    const first = sources.find((src) => src.objectives.some((o) => o.layer === 'spawns' && o.team));
    const staticTeams =
      d && first
        ? teamsBySpawns(
            d,
            teamPointsOf(first.objectives, (o) => {
              if (o.layer !== 'spawns' || !o.team) return null;
              const w = first.world ? o.position : toWorld(o.position, d.axes);
              return { team: o.team, x: w[0], z: w[2] };
            }),
            first.world ? played : (sessionOfMatch(d, first.id ?? first.match) ?? played),
          )
        : null;
    return this.objectiveDraw.build(
      {
        sources,
        axes: d?.axes ?? null,
        layers: useObjectivesStore.getState().layers,
        t: this.playhead,
        // A replay's team (1, 2) in the colour its units have; a source may name the team label a number stands for.
        // The replay's numbers as the side line-up moved them in the battle shown (`data/teamSpawns.ts`).
        teamColor: (team) => {
          const one = sources.length === 1 ? sources[0] : null;
          const i = d ? replayTeamIndex(d, team, one ? (one.world ? played : sessionOfMatch(d, one.id ?? one.match)) : null, one?.ownerLabels?.[team]) : -1;
          // A level's layout on data without its team numbers: the first two team colours.
          if (i < 0 && one?.world && team > 0) return teamMemberColor(team - 1, 0, 1, []);
          return i >= 0 ? teamMemberColor(i, 0, 1) : [0.86, 0.86, 0.82];
        },
        // A spawn's or base's own team: the mission's side, which the game may have given either team; by where they spawned.
        staticTeamColor: staticTeams
          ? (team) => {
              const m = staticTeams.get(team);
              return m !== undefined ? teamMemberColor(m, 0, 1) : [0.86, 0.86, 0.82];
            }
          : undefined,
        ground,
        bare,
        ready: () => {
          if (level?.kind !== 'model') return true;
          // Asking starts the level's index; it is built a slice a frame.
          if (!this.inspector.surfaceState.ready) this.inspector.surfaceHit(ray);
          return this.inspector.surfaceState.ready;
        },
        // Meanwhile the surface under the objectives alone: a bomb site within a second of the level, not a minute.
        near: level?.kind === 'model' ? (rects) => this.nearGround(rects, top) : undefined,
        groundKey: level,
        xray: s.mode === 'team' ? this.throughWalls() : 1,
      },
      base,
      baseCount,
    );
  }

  /** The ground and the bare ground under some places only (`Inspector.localSteps`), as the objectives ask them. */
  private *nearGround(rects: Float32Array, top: number): Generator<void, { ground: GroundAt; bare: GroundAt } | null, void> {
    const local = yield* this.inspector.localSteps(rects);
    if (!local) return null;
    const ray = { origin: { x: 0, y: top, z: 0 }, dir: { x: 0, y: -1, z: 0 } };
    const at = (x: number, z: number, from: number, under: boolean): number | null => {
      ray.origin.x = x;
      ray.origin.y = from;
      ray.origin.z = z;
      return this.inspector.localHit(local, ray, under)?.y ?? null;
    };
    return { ground: (x, z, from) => at(x, z, from ?? top, false), bare: (x, z) => at(x, z, top, true) };
  }

  /** A world point as the camera sees it, or back: the mirror is its own inverse. */
  mirrorPoint(x: number, y: number, z: number): { x: number; y: number; z: number } {
    const [mx, my, mz] = this.mirror;
    return { x: x * mx, y: y * my, z: z * mz };
  }

  // ---------------------------------------------------------------- inspect

  /**
   * The view as the video fallback sends it to the host (Stage 8, session/video.ts): world to
   * camera with the mirror in it, as this engine drew its last frame, and the projection's settings.
   */
  videoCamera(): { view: Float32Array; fov: number; ortho: boolean; orthoHeight: number } {
    const cam = useStore.getState().camera;
    return { view: this.viewArr.slice(), fov: cam.fov, ortho: cam.projection === 'orthographic', orthoHeight: Math.max(0, this.camera.orthoHeight || 0) };
  }

  /**
   * The camera in world terms: where it is and the way it looks.
   *
   * Through the axis mirror, both of them. The camera's own yaw lives in
   * display space, so with an axis inverted it describes the mirror image of
   * the direction the view shows; the world direction is what a number typed
   * back in, or compared against a tool's, has to mean.
   */
  cameraPose(): { position: Vec3; forward: Vec3 } {
    const c = this.camera;
    const f = c.forward(new Vector3());
    return {
      position: this.mirrorPoint(c.position.x, c.position.y, c.position.z),
      forward: this.mirrorPoint(f.x, f.y, f.z),
    };
  }

  /** Move the camera to a world position and, when given, turn it to a world direction. */
  setCameraPose(position: Vec3 | null, forward: Vec3 | null): void {
    const c = this.camera;
    if (position) {
      const p = this.mirrorPoint(position.x, position.y, position.z);
      c.position.set(p.x, p.y, p.z);
      if (this.framing) this.framing.placed = true;
    }
    if (forward) {
      const f = this.mirrorPoint(forward.x, forward.y, forward.z);
      const len = Math.hypot(f.x, f.y, f.z) || 1;
      const lim = Math.PI / 2 - 1e-3;
      // Straight up or down keeps the yaw it had: it has none of its own.
      if (Math.hypot(f.x, f.z) > 1e-9) c.yaw = Math.atan2(-f.x, -f.z);
      c.pitch = Math.max(-lim, Math.min(lim, Math.asin(Math.max(-1, Math.min(1, f.y / len)))));
    }
    this.chase = null;
    c.moved = true;
  }

  /**
   * Go to a world point.
   *
   * `stand` puts the camera on the point - looking along `forward` when given,
   * otherwise the way it already looked. `look` keeps the camera's heading
   * (tipped to look down at the point if it was looking level) and backs off
   * along it to a distance that shows the point and what is around it; the
   * focus distance, the parallel view's height and a fly speed that would cross
   * that distance in about a second follow, so the view arrives usable.
   */
  jumpTo(target: Vec3, mode: 'look' | 'stand', forward: Vec3 | null = null): void {
    if (mode === 'stand') {
      this.setCameraPose(target, forward);
      return;
    }
    const c = this.camera;
    let f = forward;
    if (!f) {
      const pose = this.cameraPose();
      const flat = Math.hypot(pose.forward.x, pose.forward.z);
      const pitch = (lookAtPitch(c.pitchDegrees) * Math.PI) / 180;
      // Straight down has no heading to keep; any will do.
      const hx = flat > 1e-9 ? pose.forward.x / flat : 0;
      const hz = flat > 1e-9 ? pose.forward.z / flat : -1;
      f = { x: hx * Math.cos(pitch), y: Math.sin(pitch), z: hz * Math.cos(pitch) };
    }
    const len = Math.hypot(f.x, f.y, f.z) || 1;
    const eye = this.cameraPose().position;
    const d = lookAtDistance(Math.hypot(eye.x - target.x, eye.y - target.y, eye.z - target.z), this.sceneExtent());
    this.setCameraPose(
      { x: target.x - (f.x / len) * d, y: target.y - (f.y / len) * d, z: target.z - (f.z / len) * d },
      f,
    );
    c.focusDistance = d;
    if (c.projection === 'orthographic') c.orthoHeight = 2 * d * Math.tan((snapshot().camera.fov * Math.PI) / 360);
    c.speed = Math.min(c.speed, Math.max(MIN_FLY_SPEED, d));
  }

  /** The horizontal size of what is loaded: the level's focus (`levelFocus`) when there is one, the data otherwise. */
  private sceneExtent(): number {
    const s = snapshot();
    const b = s.level?.kind === 'model' ? levelFocus(s.level) : (s.dataset?.bounds ?? null);
    if (!b) return 1000;
    const e = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
    return Number.isFinite(e) && e > 0 ? e : 1000;
  }

  /**
   * Answer a click at a CSS-pixel canvas position: the drawn data point under
   * it, or the level's surface. See `Inspector`.
   *
   * Everything the answer depends on is captured here, at the click, so a
   * pick still working when the camera moves on answers the click that was
   * made and not the view that followed.
   */
  pickAt(cssX: number, cssY: number): void {
    if (useRaceStore.getState().tab === 'race') return;
    const s = snapshot();
    const cam = this.camera.camera;
    const w = this.canvas.clientWidth;
    const hgt = this.canvas.clientHeight;
    if (w <= 0 || hgt <= 0) return;
    const ndcX = (cssX / w) * 2 - 1;
    const ndcY = 1 - (cssY / hgt) * 2;
    // Display space first, as the camera's matrices are, then through the
    // mirror into the world the data and the level live in.
    const inv = new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).invert();
    const a = new Vector3(ndcX, ndcY, -1).applyMatrix4(inv);
    const b = new Vector3(ndcX, ndcY, 1).applyMatrix4(inv);
    const origin = this.mirrorPoint(a.x, a.y, a.z);
    const far = this.mirrorPoint(b.x, b.y, b.z);
    const len = Math.hypot(far.x - origin.x, far.y - origin.y, far.z - origin.z) || 1;
    const dir = { x: (far.x - origin.x) / len, y: (far.y - origin.y) / len, z: (far.z - origin.z) / len };

    // One CSS pixel at a distance along the ray. The ray starts on the near
    // plane, so under perspective its view depth is that much further.
    const m11 = cam.projectionMatrix.elements[5];
    const near = this.viewNear;
    const perspective = this.camera.projection === 'perspective';
    const worldPerPixel = perspective ? (t: number) => (2 * (t + near)) / (m11 * hgt) : () => 2 / (m11 * hgt);

    // The level is drawn only inside the cut and the distance cull, when
    // those apply to it; a click goes through what is not drawn.
    const hs = s.heat;
    const eye = { x: this.camPos[0], y: this.camPos[1], z: this.camPos[2] };
    const fwd = { x: this.camFwd[0], y: this.camFwd[1], z: this.camFwd[2] };
    const levelCut = this.cutNow?.level && this.cutNow.level[3] <= 0.02 ? this.cutNow.level : null;
    const cullHides = hs.cullGeometry && (hs.cullNear > 0 || hs.cullFar > 0);
    const accept =
      cullHides || levelCut
        ? (x: number, y: number, z: number) => {
            if (!insideCut(levelCut, x, y, z)) return false;
            if (cullHides) {
              const dist = hs.cullPlanar
                ? (x - eye.x) * fwd.x + (y - eye.y) * fwd.y + (z - eye.z) * fwd.z
                : Math.hypot(x - eye.x, y - eye.y, z - eye.z);
              if (dist < hs.cullNear || (hs.cullFar > 0 && dist > hs.cullFar)) return false;
            }
            return true;
          }
        : null;

    // The tables the frame reuses are copied: an answer that takes a few
    // frames must not see them change under it.
    const drawn = this.drawn
      ? {
          ...this.drawn,
          teamSign: this.drawn.teamSign ? this.drawn.teamSign.slice() : null,
          splitSign: this.drawn.splitSign ? this.drawn.splitSign.slice() : null,
        }
      : null;

    void this.inspector.pick({
      click: { x: cssX, y: cssY },
      ray: { origin, dir },
      eye,
      screen: { viewProj: this.pickViewProj.slice(), width: w, height: hgt },
      worldPerPixel,
      dataset: this.dataset,
      rows: this.heatRows,
      drawn,
      cubes: this.pickCubes,
      level: this.level,
      accept,
      heat: this.heatKernel(),
    });
    this.invalidate(2);
  }

  /**
   * Invert axes and keep looking at the same place: the camera's position and
   * view direction go through the change, so the view flips in place rather
   * than jumping to the mirror image of where it was.
   */
  private setMirror(want: [number, number, number]): void {
    const flip = want.map((v, i) => v * this.mirror[i]);
    const c = this.camera;
    c.position.set(c.position.x * flip[0], c.position.y * flip[1], c.position.z * flip[2]);
    // Forward is (-sin yaw cos pitch, sin pitch, -cos yaw cos pitch).
    const fx = -Math.sin(c.yaw) * Math.cos(c.pitch) * flip[0];
    const fy = Math.sin(c.pitch) * flip[1];
    const fz = -Math.cos(c.yaw) * Math.cos(c.pitch) * flip[2];
    c.yaw = Math.atan2(-fx, -fz);
    c.pitch = Math.asin(Math.max(-1, Math.min(1, fy)));
    c.moved = true;
    if (this.chase) this.chase = null;
    this.mirror = want;
  }

  /** The camera's pose, speed and projection, to come back to. */
  private stashCamera(): CameraStash {
    const c = this.camera;
    return {
      position: c.position.clone(),
      yaw: c.yaw,
      pitch: c.pitch,
      roll: c.roll,
      speed: c.speed,
      projection: c.projection,
      orthoHeight: c.orthoHeight,
      focusDistance: c.focusDistance,
    };
  }

  private restoreCamera(p: CameraStash): void {
    const c = this.camera;
    if (p.projection !== c.projection) this.setProjection(p.projection);
    c.position.copy(p.position);
    c.yaw = p.yaw;
    c.pitch = p.pitch;
    c.roll = p.roll;
    c.speed = p.speed;
    c.orthoHeight = p.orthoHeight;
    c.focusDistance = p.focusDistance;
    c.moved = true;
  }

  /**
   * Point at a preset view and immediately fit the data to it.
   *
   * A preset may also change the projection — the isometric and elevation views
   * are only meaningful as parallel projections — so the store is updated to match
   * rather than left disagreeing with the camera.
   */
  applyPreset(name: string): void {
    const wanted = this.camera.setPreset(name);
    this.frameDataset(true);
    if (wanted) {
      this.lastStoreProjection = wanted;
      const s = useStore.getState();
      if (s.camera.projection !== wanted) s.patchCamera({ projection: wanted });
    }
  }

  /**
   * Switch projection, preserving apparent scale, and tell the store.
   *
   * Goes through the camera rather than the store so the scale-matching and the
   * remembered perspective pose apply; setting the store directly would work but
   * would jump-cut the view.
   */
  setProjection(next: Projection): void {
    this.camera.setProjection(next);
    this.lastStoreProjection = next;
    const s = useStore.getState();
    if (s.camera.projection !== next) s.patchCamera({ projection: next });
  }

  // ------------------------------------------------------------------- frame

  /** A new dataset's action box on its way (`actionBoundsJob`), framed by `stepFraming` once it is there. */
  private framing: { dataset: Dataset; steps: Generator<void, Bounds, void>; placed?: boolean } | null = null;

  /**
   * A fresh dataset resets to the default three-quarter view over its action (render/actionFrame.ts) rather than
   * keeping whatever the previous one happened to be pointing at; the box is read for up to `FRAMING_MS` a frame.
   */
  private stepFraming(s: ReturnType<typeof snapshot>): void {
    const job = this.framing;
    if (!job) return;
    if (job.dataset !== this.dataset) {
      this.framing = null;
      return;
    }
    const until = performance.now() + FRAMING_MS;
    let r = job.steps.next();
    while (!r.done && performance.now() < until) r = job.steps.next();
    if (!r.done) return;
    this.framing = null;
    const box = r.value;
    // Not where the camera was placed meanwhile: an opened session's view, a jump, a follow.
    if (!job.placed) this.camera.frame(this.toDisplay(box), s.camera.fov, false);
    // The fly speed of the load's calibration (data/calibrate.ts: twelve
    // seconds to cross), but across the action rather than the whole
    // extent: airfields twenty kilometres out made it kilometres a second.
    // Taken here, so the store's value from the whole extent is not pushed
    // down over it below; the sync-back hands this one to the store.
    const across = Math.max(box.maxX - box.minX, box.maxZ - box.minZ);
    if (across > 0 && Number.isFinite(across)) {
      this.camera.speed = Math.max(MIN_FLY_SPEED, across / 12);
      this.lastStoreFlySpeed = s.camera.flySpeed;
    }
    this.invalidate(2);
  }

  /** The action box where it is known; while it is still being worked out for the new dataset, its whole extent. */
  private actionBox(d: Dataset): Bounds {
    return cachedActionBounds(d) ?? (this.framing?.dataset === d ? d.bounds : actionBounds(d));
  }

  private frame(now: number): void {
    const renderer = this.renderer;
    if (!renderer) return;
    // The renderer hit a technical error (a lost GPU device, the native viewport gone): the web engine takes over.
    if (renderer.lost) {
      void this.recoverRenderer(renderer.lost);
      return;
    }
    // The sliced jobs' budget is this frame's (`data/slices.ts`).
    sliceFrame();
    const dtRaw = (now - this.lastNow) / 1000;
    this.lastNow = now;
    // Clamp so a tab switch doesn't teleport the playhead or the camera.
    const dt = Math.min(0.1, Math.max(0, dtRaw));
    const awayGpuMs = renderer.gpuFrameMs ?? null;
    const frameCostMs = Math.max(dtRaw * 1000, awayGpuMs !== null ? awayGpuMs / AWAY_GPU_SHARE : 0);
    if (dtRaw > 0 && dtRaw < 1) this.frameMsAvg += (frameCostMs - this.frameMsAvg) * 0.1;
    // The level's automatic detail follows the frames too (`levelDetail.ts`).
    if (dtRaw > 0 && dtRaw < 1) {
      const w = this.frameWork;
      const g = this.gpuFrames;
      this.levelAuto.step(frameCostMs, w.n ? w.cpu[(w.n - 1) % w.cpu.length] : 0, awayGpuMs ?? (g && g.n ? g.ms[(g.n - 1) % g.ms.length] : null));
    }
    // Surface maps (normal, metal/roughness) stop being drawn while frames run late (`figureSkins.ts`).
    surfaceMapsFrame(this.frameMsAvg, now, this.levelAuto.room);
    const s = snapshot();

    /**
     * A new dataset is announced one frame before it is uploaded.
     *
     * `renderer.setDataset` packs every resident row into GPU buffers on this
     * thread, synchronously, and on tens of millions of rows that is minutes
     * during which nothing repaints and nothing can be cancelled. Reproduced with
     * `probe-load-crash.mjs`: 55M rows left the page unresponsive for over ten
     * minutes, and for someone with less headroom it ends as an out-of-memory tab
     * crash instead.
     *
     * The label has to be published on an *earlier* frame than the work, or it
     * would never be seen: setting it and then blocking in the same frame means
     * the browser has no opportunity to paint it. So the first frame after a
     * dataset arrives says what is about to happen and returns; the next one does
     * it. One frame of delay buys the difference between a named phase and an
     * apparent freeze — which is what this looked like, and it was reported as a
     * crash "at computing lifetimes", the last thing the ingest worker had said.
     */
    // The same rows with other heights (the ground fit, `data/groundFitRun.ts`): no load to announce, and the time,
    // the exposure and the view stay as they are; the rows go up again with their new heights.
    // A live view's newer dataset (`live/live.ts`), the same session with more rows, a few times a second: not
    // announced as a load either, and the time, the exposure and the view stay as they are.
    const liveMore = s.dataset !== this.dataset && liveSwap(this.dataset, s.dataset);
    const newHeights = heightsOnly(this.dataset, s.dataset) || liveMore;
    if (s.dataset !== this.dataset && s.dataset && this.uploadAnnounced !== s.dataset && !newHeights) {
      this.uploadAnnounced = s.dataset;
      useStore.getState().setLoad({
        active: true,
        label: t('render.engine.uploading', { count: s.dataset.count }),
        fraction: null,
        rowsSoFar: s.dataset.count,
        error: null,
      });
      // Residency counts belong to the dataset on the GPU, and that is no longer
      // the one being asked about. Left standing they describe the *previous*
      // load for as long as the announcement lasts, which reads as "all ten
      // million rows are already resident" about a dataset not yet uploaded —
      // and anything waiting for residency to settle by watching these numbers
      // is answered by the old ones before the new upload has begun.
      this.live.residentRows = 0;
      this.live.droppedRows = 0;
      this.invalidate(2);
      return;
    }

    // Another team palette: the colours baked into the units and the GPU
    // tracks are made afresh; the heat reads it as a uniform every frame.
    if (s.heat.teamPaletteActive !== this.paletteShown) {
      const changed = this.paletteShown !== null;
      this.paletteShown = s.heat.teamPaletteActive;
      if (changed && this.dataset && s.dataset === this.dataset) {
        this.cursor?.recolor();
        forgetGpuTrackStore(this.dataset);
        this.invalidate(2);
      }
    }

    if (this.rebind === 2) {
      this.rebind = 1;
      if (this.dataset && s.dataset === this.dataset) {
        useStore.getState().setLoad({ active: true, label: t('render.engine.uploading', { count: this.dataset.count }), fraction: null, rowsSoFar: this.dataset.count, error: null });
        this.invalidate(2);
        return;
      }
    }
    if (this.rebind === 1) this.rebindRenderer(renderer, s);

    if (s.dataset !== this.dataset) {
      const prevDataset = this.dataset;
      // Rows standing in for heat tiles (heatTiles/rowWindow.ts), or let go again: the view and
      // its exposure stay as the tiles had them, and the sprites as many as before.
      const tileRows = !!this.heatTileSource && (s.dataset ? this.heatTileSource.window?.dataset === s.dataset : prevDataset !== null && this.heatTileSource.window?.dataset === prevDataset);
      this.dataset = s.dataset;
      this.cursor = s.dataset ? new TrackCursor(s.dataset) : null;
      this.teamPalette = teamPaletteFor(s.dataset);
      this.filterCache = new WeakMap();
      this.pickCubes = null;
      this.inspector.setDataset(s.dataset);
      // Decided by the same function as the load's fit check, so a load the check
      // approved is a load that ends up resident. A figure above the detected one
      // is the user's deliberate choice and applies; only the ceiling the slider
      // stops at caps it, so a value set from the console cannot exceed that.
      renderer.gpuBudgetBytes = effectiveGpuBudget(s.budget.gpuBudgetBytes, s.budget.gpuBudgetMax, s.budget.gpuBudgetLive);
      // A live view's newer dataset goes up behind the one drawn, which stays until it is all there.
      renderer.setDataset(s.dataset, liveMore ? { hold: true } : undefined);
      this.heatRows = s.dataset;
      if (!s.dataset) releaseNearMissHeat();
      releaseVehicleView(s.dataset);
      if (!s.dataset || (!liveMore && !sameData(prevDataset, s.dataset))) {
        // Gone, for another match or none: nothing here keeps its rows until the tab that shows such a thing is open again.
        this.figureReplay.release();
        this.vehicleStage = new VehicleStage();
        this.markView.dataset = null as unknown as Dataset;
        this.hitMarkLayer.release();
        this.sampleCurves.release();
        this.effectsAt = null;
        this.weaponsAt = null;
        this.lastKnownAt = null;
        this.workedOutAt = null;
        this.ownTrails.release();
        this.dropBuf = new Float32Array(0);
        this.together = null;
      }
      if (!s.dataset) {
        // Unloaded: its models go with it.
        this.uploadAnnounced = null;
        releaseFigures();
      }
      if (s.dataset && !newHeights) {
        // Cleared only once the upload is actually done, so the panel does not
        // claim success while the thread is still packing buffers.
        useStore.getState().setLoad({
          active: false,
          label: '',
          fraction: null,
          rowsSoFar: s.dataset.count,
          error: null,
        });
      }
      this.live.residentRows = renderer.residentRows;
      this.live.droppedRows = renderer.droppedRows;
      this.live.gpuBytes = renderer.gpuBytesUsed;
      this.live.gpuName = renderer.gpuName;
      // Park at the *start*, not the end. Parking at the end means the first
      // press of Play either snaps instantly back to the beginning (loop on) or
      // does nothing at all (loop off), both of which read as a broken button.
      // `all` mode ignores the playhead anyway, so nothing is lost by doing this.
      // Not one made from the same data (its teams lined up anew, the same rows handed over again): the
      // playback goes on where it was, or every figure jumped back to the start (check-figure-flicker.mjs).
      if (!newHeights && !(s.dataset && sameData(prevDataset, s.dataset) && this.playhead >= s.dataset.timeRange[0] && this.playhead <= s.dataset.timeRange[1])) {
        this.playhead = s.dataset ? s.dataset.timeRange[0] : 0;
        this.publishPlayhead();
      }
      // Meter the exposure once this dataset has something on screen to meter.
      // Doing it automatically matters more than it sounds: the analytic estimate
      // it replaces can leave the interesting part of the data in the bottom
      // quarter of the ramp, and a first-time user has no reason to suspect the
      // saturation slider rather than the data.
      if (!tileRows && !newHeights) {
        this.autoExposePending = 0;
        if (s.dataset) this.meterSoon();
      }
      this.geometrySig = '';
      // The renderer dropped the routes with the old dataset's buffers.
      this.linesKey = '';
      this.linesJob = null;
      this.meteredKind = null;
      this.lines = null;
      this.live.lines = null;
      this.accumFrames = 0;
      // A fresh dataset resets to the default three-quarter view over its
      // action (render/actionFrame.ts) rather than keeping whatever the
      // previous one happened to be pointing at. Not one made from the same
      // data: the figure overlay standing in for it, its teams lined up anew -
      // a mode switch keeps the camera where the viewer put it.
      // Its action box is worked out a few milliseconds a frame and framed when done (`stepFraming`): read in one go it
      // was 30-50 ms of this frame on ten million rows. The rows are still on their way to the GPU meanwhile.
      this.framing = s.dataset && !tileRows && !sameData(prevDataset, s.dataset) ? { dataset: s.dataset, steps: actionBoundsJob(s.dataset) } : null;
    }
    this.stepFraming(s);

    // Near misses on the map heat (nearmiss/engineHeat.ts): the renderer holds those rows alone, the near
    // misses placed at the target, the shooter or the impact with their weights; everything else keeps the dataset.
    // Not in the match view, whose units are drawn from the load's own rows, nor over heat tiles, which hold every row.
    const nmHeat = s.mode === 'team' || this.heatTileSource ? null : nearMissHeat(this.dataset);
    const heatRows = nmHeat?.view ?? this.dataset;
    if (heatRows !== this.heatRows) {
      this.heatRows = heatRows;
      renderer.setDataset(heatRows);
      // The renderer dropped the routes with the old buffers: the same routes again.
      if (this.routes) renderer.setLines(this.routes, s.lines);
      this.live.residentRows = renderer.residentRows;
      this.accumFrames = 0;
      this.invalidate(2);
    }

    // The level as it is drawn: a replay's struck parts taken out of it, drawn on their own (`levelDamage.ts`).
    const drawnLevel = this.damage.drawn(s.level);
    if (drawnLevel !== this.level) {
      // A tiled terrain: told to ask for a frame when tiles arrive; the one it replaces let go.
      const oldTerrain = this.level?.kind === 'model' ? this.level.terrain : undefined;
      const newTerrain = s.level?.kind === 'model' ? s.level.terrain : undefined;
      if (oldTerrain && oldTerrain !== newTerrain) oldTerrain.dispose();
      if (newTerrain) newTerrain.onChange = () => this.invalidate(2);
      if (!sameLevelUpload(this.level, drawnLevel)) {
        // A new simplification of the same level: only its triangles go up, over frames (levelIndices.ts).
        const swap = (renderer as Partial<LevelIndexUploader>).setLevelIndices;
        // Its new textures (surface maps read at Full detail): put on the meshes drawn, which stay drawn meanwhile.
        const retexture = (renderer as Partial<LevelTextureUploader>).setLevelTextures;
        if (swap && onlyIndicesChanged(this.level, drawnLevel)) {
          if (!sameIndexSets(this.level, drawnLevel)) swap.call(renderer, levelIndexSets(drawnLevel));
          // The placed structures a replay struck, hidden or back (`plantHides.ts`).
          (renderer as Partial<LevelPlantUploader>).setLevelPlants?.(drawnLevel.plants);
        }
        else if (retexture && onlyTexturesChanged(this.level, drawnLevel)) retexture.call(renderer, drawnLevel);
        else renderer.setLevel(drawnLevel);
      }
      this.level = drawnLevel;
      this.inspector.setLevel(drawnLevel);
      keepGroundOf(drawnLevel?.kind === 'model' ? drawnLevel.indices : null);
      // Its climate picks the models' looks (a winter map: winter camouflage, `figures/looks.ts`): what its file
      // says, its game's own list for it (a model pack's `levelEnv`), else its name.
      setSceneLevel(s.level?.name, s.level?.kind === 'model' ? s.level.env : undefined);
      // The objectives were laid on the old level: it goes with them, not at their next draw.
      this.objectiveDraw.dropGround();
      // So was the ground router's view: the board takes the new one when it next draws, whatever tab is open now.
      if (this.boardTerrainKey !== s.level) {
        this.boardTerrainKey = undefined;
        setGroundProbe(null);
      }
      this.geometrySig = '';
    }

    // Line heat's routes: built when the mode wants them, for this dataset and
    // these events, and freed when it no longer does - they cost four bytes a
    // row here and eight on the GPU, which nothing else needs.
    const wantLines = s.mode === 'heat-lines' && this.dataset !== null;
    const linesKey = wantLines ? `${this.dataset!.id}|${lineSettingsKey(s.lines)}` : '';
    // Built a step at a time, up to LINES_STEP_MS a frame: on tens of millions of rows the build in one go held
    // the page for seconds (FB12-R1). Small data is done within the first frame, as before.
    if (linesKey !== this.linesKey) {
      this.linesKey = linesKey;
      this.linesJob = wantLines ? { key: linesKey, steps: buildLinesSteps(this.dataset!, s.lines) } : null;
      if (this.lines || !wantLines) {
        this.lines = null;
        renderer.setLines(null, s.lines);
        this.live.lines = null;
        this.live.gpuBytes = renderer.gpuBytesUsed;
        this.geometrySig = '';
      }
    }
    if (this.linesJob && this.linesJob.key === this.linesKey) {
      const until = performance.now() + LINES_STEP_MS;
      const job = this.linesJob;
      // Let go of while it runs: a build the memory refuses throws once, and the next frame draws without routes
      // instead of taking up what a failed build left.
      this.linesJob = null;
      let r = job.steps.next();
      while (!r.done && performance.now() < until) r = job.steps.next();
      if (r.done) {
        this.lines = r.value;
        renderer.setLines(this.routes, s.lines);
        this.live.gpuBytes = renderer.gpuBytesUsed;
        this.live.lines = { routes: this.lines.routes, ended: this.lines.ended, segments: this.lines.segments, jumps: this.lines.jumps };
        this.geometrySig = '';
      } else {
        this.linesJob = job;
        this.invalidate(2);
      }
    }
    // Each row's bearing, for wedges and the direction field: worked out a
    // slice at a time when something wants it, then handed to the renderer.
    this.directions.update(renderer);

    if (s.timeline.seekNonce !== this.lastSeekNonce) {
      this.lastSeekNonce = s.timeline.seekNonce;
      this.playhead = s.timeline.playhead;
      this.catchUp = 0;
      this.glideTarget = null;
    }

    // The round on, or the selected session's span, not the whole file's. See `playbackRange`.
    let range = playedRange(this.dataset, s.mode, s.team.session);
    const playing = s.timeline.playing && !!this.dataset;
    // Played backwards as Tacview's reverse playback: the same, from the end towards the start.
    const back = !!s.timeline.reverse;
    // Pack models wait out the start of playback, and the meshes uploaded meanwhile take a smaller slice a frame.
    notePlayback(playing, now);
    if (playing && !this.wasPlaying) {
      // Starting from the end restarts, the way every media player does. Without
      // this, pressing Play after a run to the end looks like a dead button.
      const span = range[1] - range[0];
      if (span > 0 && !back && !this.liveHold && this.playhead >= range[1] - span * 1e-4) this.playhead = rangeStart(this.dataset, s.mode, s.team.session, range);
      if (span > 0 && back && this.playhead <= range[0] + span * 1e-4) this.playhead = range[1];
    }
    // Played while easing to someone's drag: from where the drag ended.
    if (playing && this.glideTarget !== null) {
      this.playhead = this.glideTarget;
      this.glideTarget = null;
    }
    // The session's clock, where it drives: the time it says, the range wrapped as a loop would.
    let clocked = playing && this.sessionClock ? this.sessionClock() : null;
    if (clocked !== null && !Number.isFinite(clocked)) clocked = null;
    const rounds = roundOn(this.dataset, s.mode, s.team.session);
    if (clocked !== null && s.timeline.loop && !rounds && (clocked > range[1] || clocked < range[0])) {
      const span = range[1] - range[0];
      clocked = span > 0 ? range[0] + ((((clocked - range[0]) % span) + span) % span) : range[0];
    }
    if (playing && clocked !== null) {
      this.playhead = clocked;
      this.catchUp = 0;
      if (this.liveHold && this.playhead > range[1]) {
        this.playhead = range[1];
      } else if (rounds) {
        // The line past the round's end: on in the next. Else in the round, whatever the easing says; a line not
        // in it yet (another viewer is a moment ahead) waits at its start.
        const line = this.sessionLine?.() ?? clocked;
        if (back ? line < range[0] : line > range[1]) {
          this.playhead = line;
          range = this.runOut(range, back, false);
        }
      } else if (this.playhead > range[1] || this.playhead < range[0]) {
        range = this.runOut(range, back, false);
      }
    } else if (playing) {
      this.playhead += dt * s.timeline.speed * (back ? -1 : 1);
      // A session's playback made up a little at a time (`catchUp`): the figures hurry or wait, they do not hop.
      if (this.catchUp !== 0) {
        const take = Math.abs(this.catchUp) < 1e-3 ? this.catchUp : this.catchUp * Math.min(1, dt / CATCH_UP_S);
        this.playhead += take;
        this.catchUp -= take;
      }
      if (this.liveHold && !back && this.playhead > range[1]) {
        this.playhead = range[1];
      } else if (this.playhead > range[1] || this.playhead < range[0]) {
        range = this.runOut(range, back, s.timeline.loop);
      }
    }
    // Paused, someone else's drag of the timeline arrives a step at a time: eased there, not hopped.
    if (!playing && this.glideTarget !== null) {
      const to = this.glideTarget;
      const k = 1 - Math.exp(-Math.max(0, dtRaw) / GLIDE_S);
      this.playhead += (to - this.playhead) * Math.min(1, k);
      if (Math.abs(to - this.playhead) <= Math.max(1e-4, (range[1] - range[0]) * 1e-6)) {
        this.playhead = to;
        this.glideTarget = null;
        this.publishPlayhead();
      }
      this.invalidate(1);
    }
    this.playhead = Math.min(range[1], Math.max(range[0], this.playhead));
    this.playheadAt = performance.now();

    // The streamed world tiles (src/world/tileSet), drawn with a model level's
    // look and only with one: without it the renderer is handed none, which
    // also frees what it held. The tiles hide heat behind them like the level
    // does, so a change redraws the heat as well as the scene.
    // The parts of the level a replay's players struck, as they are at the playhead, are tiles too.
    this.stepDamage(s, renderer);
    const tilesForModel = s.level?.kind === 'model';
    if (
      worldTiles.version !== this.tilesVersion ||
      this.damage.version !== this.damageVersion ||
      tilesForModel !== this.tilesForModel ||
      renderer !== this.tilesRenderer
    ) {
      this.tilesVersion = worldTiles.version;
      this.damageVersion = this.damage.version;
      this.tilesForModel = tilesForModel;
      this.tilesRenderer = renderer;
      // The inspector gets the same set, so a click hits what is drawn.
      const tiles = tilesForModel ? (this.damage.tiles.length ? [...worldTiles.tiles, ...this.damage.tiles] : worldTiles.tiles) : [];
      renderer.setWorldTiles(tiles);
      this.inspector.setTiles(tiles);
      this.invalidate(2);
    }

    const race = useRaceStore.getState();
    // The tactics board draws its own scene over the level, as the race tab does,
    // and no heat: everything that skips the heat for the race skips it for the board.
    const boardTab = race.tab === 'plan';
    // The vehicle heatmap too: its own scene, one figure, no heat of the data and no level.
    const vehicleTab = race.tab === 'vehicle';
    const raceTab = race.tab === 'race' || boardTab || vehicleTab;
    this.stepRoofs(s, s.mode === 'team' && !raceTab, dt);
    // The viewer's cut, else the caster's over the units it films, else the open roofs.
    const under = s.slice.enabled && s.slice.under && !raceTab ? underOf(this.dataset) : null;
    this.underNow = under?.flags ? under : null;
    this.cutNow = cutDrawFor(s.slice, raceTab ? null : (this.subjectCut ?? this.roofsAt), this.underNow?.top ?? null);
    this.stepPlan(s);
    if (raceTab !== this.raceWasTab) {
      this.raceWasTab = raceTab;
      this.chase = null;
      this.invalidate(2);
    }
    // Each world keeps its own camera: the vehicle's turntable and a lap's
    // track left the camera beside a figure or a car, and back on the heat
    // view it stayed there, kilometres from the data.
    const world = vehicleTab ? 'vehicle' : race.tab === 'race' ? 'race' : 'data';
    if (world !== this.cameraWorld) {
      this.worldCameras.set(this.cameraWorld, this.stashCamera());
      this.cameraWorld = world;
      const back = this.worldCameras.get(world);
      if (back) this.restoreCamera(back);
    }
    // Nobody followed until a follow says so this frame (`followCut.ts`).
    this.followAimSize = 0;
    let raceBuilt: ReturnType<RaceScene['build']> | null = null;
    let raceChanged = false;
    if (vehicleTab) {
      const [frame, changed] = this.vehicleStage.build(this.dataset, s.heat.scheme);
      raceBuilt = { ...frame, fixed: null, cars: new Map(), carDraws: [] };
      raceChanged = changed;
    } else if (boardTab) {
      const [frame, changed] = this.buildBoard(dt);
      raceBuilt = { ...frame, fixed: null, cars: new Map(), carDraws: [] };
      raceChanged = changed;
    } else if (raceTab) {
      this.advanceRace(race, dt);
      raceChanged =
        race !== this.raceBuiltFrom || raceClock.time !== this.raceBuiltAt || raceHover.value !== this.raceBuiltHover;
      this.raceBuiltFrom = race;
      this.raceBuiltAt = raceClock.time;
      this.raceBuiltHover = raceHover.value;
      // Before the camera update, so a chase camera is where the car is this
      // frame rather than the last.
      raceBuilt = this.raceScene.build(race, raceClock.time, s.level?.kind === 'model', raceHover.value);
      this.follow(race, raceBuilt.cars, dt);
    }
    // Publish on the transitions rather than every frame: the scrubber reads the
    // engine directly for smoothness, but the store has to be correct whenever
    // anything else might read it — pausing, looping, or reaching the end.
    if (playing !== this.wasPlaying) this.publishPlayhead();
    this.wasPlaying = playing;
    // The board's own scene turns its rotors whether or not its plan plays.
    advanceSpin(dt, raceTab ? boardTab || (race.tab === 'race' && race.replay.playing) : playing);

    const { width, height } = this.resizeCanvas();
    this.camera.invertY = s.camera.invertY;
    this.camera.descendKey = s.camera.descendKey ?? 'none';
    this.camera.wheelAction = s.camera.wheel ?? 'zoom';
    const mirror = s.camera.mirror;
    const want: [number, number, number] = [mirror.x ? -1 : 1, mirror.y ? -1 : 1, mirror.z ? -1 : 1];
    if (want.some((v, i) => v !== this.mirror[i])) this.setMirror(want);
    // Fly speed is owned by two things — the slider and the mouse wheel — so it
    // is pushed down only when the *store* changed. Assigning it unconditionally
    // would overwrite every wheel notch before the sync-back below could see it,
    // which silently breaks wheel-to-adjust-speed while looking correct.
    if (s.camera.flySpeed !== this.lastStoreFlySpeed) {
      this.camera.speed = s.camera.flySpeed;
      this.lastStoreFlySpeed = s.camera.flySpeed;
    }
    // Pushed down only when the *store* changed, so a projection the camera chose
    // itself — via a preset, or the scale-preserving switch — is not immediately
    // overwritten by a stale store value on the same frame.
    if (s.camera.projection !== this.lastStoreProjection) {
      this.lastStoreProjection = s.camera.projection;
      this.camera.setProjection(s.camera.projection);
    }
    this.camera.gamepad = s.camera.gamepad;
    if (!raceTab) this.followTrack(s, dt);
    else this.camera.followHeld = false;
    // The turntable places the camera about the vehicle as a follow does: a drag turns it there, never pans.
    if (vehicleTab) this.camera.followHeld = true;
    if (vehicleTab) {
      if (this.vehicleStage.takeFrameRequest()) this.frameDataset(false);
      this.vehicleStage.orbit(this.camera, dt, this.mirror);
    }
    this.viewFar = this.farForView(s.camera.far, s, raceTab);
    this.viewNear = this.nearForView(s.camera.near, this.viewFar, s, raceTab);
    // A followed unit is never cut by the near plane, however close the camera comes (`followNear.ts`).
    if (!raceTab) this.viewNear = nearForFollow(this.viewNear, [this.camera.position.x, this.camera.position.y, this.camera.position.z], this.followedPoint(s), this.dataset ? unitsPerMetre(this.dataset) : 1);
    // Out of a cockpit the unit's own figure is clipped away, as Tacview hides it.
    if (this.rigNear > 0) this.viewNear = Math.max(this.viewNear, this.rigNear);
    // A parallel view draws what lies behind the camera's position too, as far
    // back as the scene reaches (`FlyCamera.orthoBack`).
    this.camera.orthoBack = this.camera.projection === 'orthographic' && !raceTab ? this.viewFar : 0;
    // The parallel view's cut (`FlyCamera.cut`): the store's unless the wheel
    // moved it, and measured from where the scene starts along the view.
    // The race tab is cut on its laps' track; the tactics board draws the level, and is cut like the views.
    this.syncCut(s, vehicleTab, race.tab === 'race' ? race : null);
    this.camera.update(dt, width / height, s.camera.fov, this.viewNear, this.viewFar);
    // The pad's "frame" button is a request rather than an action, so the camera
    // does not need to know about the dataset.
    if (this.camera.frameRequested) {
      this.camera.frameRequested = false;
      this.frameDataset(true);
    }
    // Keep the UI's fly-speed box in sync with the wheel and with framing.
    if (Math.abs(this.camera.speed - this.lastStoreFlySpeed) > 1e-6) {
      this.lastStoreFlySpeed = this.camera.speed;
      useStore.getState().patchCamera({ flySpeed: this.camera.speed });
    }

    const cam = this.camera.camera;
    const [mx, my, mz] = this.mirror;
    this.mirrorMat.makeScale(mx, my, mz);
    this.viewMirrored.multiplyMatrices(cam.matrixWorldInverse, this.mirrorMat);
    this.viewProj.multiplyMatrices(cam.projectionMatrix, this.viewMirrored);
    this.pickViewProj.set(this.viewProj.elements);
    // The vehicle heatmap's plates name the one under the pointer.
    if (vehicleTab) this.vehicleStage.hover(this.cursorPx, ...this.cssSize(), this.pickViewProj);
    if (renderer.reverseZ) this.viewProj.premultiply(this.depthRemap);
    this.viewProjArr.set(this.viewProj.elements);
    this.viewArr.set(this.viewMirrored.elements);
    this.projArr.set(cam.projectionMatrix.elements);
    // What turns the plain view into `viewProj` (the depth remap included), for the native viewport
    // to carry the camera on; none in a mirrored view (its view is no plain turn).
    if (mx === 1 && my === 1 && mz === 1) {
      this.clockProjMat.copy(cam.projectionMatrix);
      if (renderer.reverseZ) this.clockProjMat.premultiply(this.depthRemap);
      this.clockProjArr.set(this.clockProjMat.elements);
    } else this.clockProjArr.fill(0);
    this.camPos[0] = cam.position.x * mx;
    this.camPos[1] = cam.position.y * my;
    this.camPos[2] = cam.position.z * mz;
    this.camPose[0] = this.camera.yaw;
    this.camPose[1] = this.camera.pitch;
    this.camPose[2] = this.camera.roll;
    // The same view relative to the camera's (32-bit) position, for figures: see
    // FrameParams.viewProjRel. The translation is folded in while still double.
    this.originArr.set(this.camPos);
    {
      const e = this.viewProj.elements;
      const [ox, oy, oz] = this.originArr;
      this.viewProjRelArr.set(e);
      for (let r = 0; r < 4; r++) this.viewProjRelArr[12 + r] = e[r] * ox + e[4 + r] * oy + e[8 + r] * oz + e[12 + r];
    }
    // The race tab's cars from a car file: placed now the camera is, for each car's level of detail.
    this.raceCarBatches = null;
    if (raceBuilt && race.tab === 'race' && (raceBuilt.carDraws.length || this.raceCars.busy)) {
      const hgt = Math.max(1, this.canvas.height);
      const tanHalf = Math.tan((s.camera.fov * Math.PI) / 360);
      const ortho = this.camera.projection !== 'perspective';
      const orthoPx = hgt / Math.max(1e-6, this.camera.orthoHeight);
      this.raceCarBatches = this.raceCars.frame(
        raceBuilt.carDraws,
        { eye: this.camPos, pxPerMetre: (d) => (ortho ? orthoPx : hgt / (2 * d * tanHalf)) },
        this.originArr,
      );
    }
    // The view axis, read out of the view matrix's third row rather than
    // recomputed from yaw and pitch: the matrix is the thing the projection
    // actually uses, so anything derived from it cannot disagree with what is on
    // screen. Negated because a view matrix looks down -Z.
    const m = this.viewMirrored.elements;
    this.camFwd[0] = -m[2];
    this.camFwd[1] = -m[6];
    this.camFwd[2] = -m[10];

    // A line lays down far less heat per sample than a sprite where samples are
    // close together, and none at all where someone stood still - so the
    // saturation metered for points leaves lines all but black, and the other
    // way round. Meter again when the kind of heat changes, in the heat mode it
    // changed to: box replay draws no heat, and metering there would leave the
    // next heat mode with a saturation for nothing.
    // The mode (heat, difference, team heat count differently) and the display (spots, paint, cloud) are part of
    // the kind: kept from another, the scale was that one's, and two viewers who switched at different moments of
    // their metering saw one picture on two scales.
    const heatKind = raceTab || s.mode === 'team' ? null : s.mode === 'heat-lines' ? `lines|${this.linesKey}` : `points|${s.mode}|${s.heat.display}|${s.heat.wedgeOpening < 360 ? 'wedge' : 'disc'}`;
    if (heatKind !== null && heatKind !== this.meteredKind) {
      if (this.meteredKind !== null && this.dataset) this.meterSoon();
      this.meteredKind = heatKind;
    }

    // ---- visible time range
    //
    // In `all` mode the playhead is ignored entirely, which is what makes it a
    // different question ("where does this happen") rather than just scrubbing
    // to the end. In `lifetime` windowing the range is a superset bounded by the
    // longest gap in the data, and the shader narrows it per row.
    const tl = s.timeline;
    const showAll = tl.mode === 'all' || !this.dataset?.time;
    const maxLife = this.dataset
      ? Math.max(this.dataset.maxLifetimeGap, tl.defaultLifetime)
      : tl.defaultLifetime;
    // The end of the window of `fixed` and its length: before the playhead, or a span with ends of its own.
    const fixed = fixedWindow(tl, this.playhead);
    const timeHi = showAll ? range[1] : tl.window === 'fixed' ? fixed.end : this.playhead;
    let timeLo = range[0];
    if (!showAll) {
      if (tl.window === 'fixed') timeLo = Math.max(range[0], timeHi - fixed.seconds);
      else if (tl.window === 'lifetime') timeLo = Math.max(range[0], timeHi - maxLife);
    }
    // Line heat played back: every route drawn up to where its person is now,
    // with the heat fading over the window behind them - the whole route so
    // far in a cumulative window. The rows it needs reach past the playhead by
    // the longest segment, for the segments people are in the middle of.
    const lineTrail =
      !raceTab && !showAll && s.mode === 'heat-lines' && this.routes !== null
        ? { now: timeHi, tail: tl.window === 'cumulative' ? 1e30 : Math.max(1e-3, tl.window === 'fixed' ? fixed.seconds : tl.windowSeconds) }
        : null;
    if (lineTrail) {
      timeLo = tl.window === 'cumulative' ? range[0] : Math.max(range[0], timeHi - lineTrail.tail);
    }
    const rowsHi = lineTrail ? timeHi + this.routes!.maxSeconds : timeHi;
    const useLifetime =
      !lineTrail && !showAll && tl.window === 'lifetime' && !!this.dataset?.lifetime;
    const lifetimeParams = useLifetime
      ? {
          now: this.playhead,
          defaultLifetime: tl.defaultLifetime,
          fadeOut: Math.max(0, Math.min(1, tl.fadeOut)),
        }
      : null;

    // ---- team weights, the difference split and column filters
    //
    // Only difference mode has two sides, so a column split is inert elsewhere.
    // Under one the group table is visibility only, and both are sent: the column
    // decides the sign, the groups still decide who is drawn.
    const heatMode = heatModeFor(s.mode, s.lines);
    // And what a chart's mark lights while it is pointed at (state/litStore.ts).
    const filters = drawnFilters(s.filters);
    const { teamSign, split } = frameSignTables(
      this.dataset,
      heatMode,
      s.positiveTeams,
      s.negativeTeams,
      s.teamVisibility,
      filters,
      s.split,
      this.signScratch,
    );
    // Each group of the Compare window in its colour (R3-7): the "By group" heat, coloured by the groups' column. Drawn
    // from the rows alone: a tile pyramid knows the teams, not the groups.
    const byGroup = heatMode === 'heat-teams' && split.mode === 3 && s.split.kind === 'categories' && !!s.split.pair?.each;
    // Each team's place in the palette, where teams are named after sides; the shaders read it in the second table.
    const teamSlots = heatMode === 'heat-teams' && split.mode === 0 ? activeTeamSlots() : null;
    const groupCount = byGroup && s.split.kind === 'categories' ? (s.split.pair?.groups.length ?? 1) : 0;
    // The person filter is one of these: a slot over the person ids, so the heat
    // shows the selected people as the box replay does.
    const ownFilters = buildActiveFilters(this.dataset, filters, this.filterCache);
    const ownAndMisses = nmHeat ? [...ownFilters, nmHeat.filter] : ownFilters;
    const askedFilters = this.underNow && s.slice.clipHeat ? [...ownAndMisses, UNDER_FILTER] : ownAndMisses;
    // What the heat draws this frame: the filters asked for once their columns
    // are on the GPU for every chunk, the previous ones until then. Everything
    // below - the accumulation's signature, the sides' counts, the picking -
    // follows the drawn set, so a filter takes effect in one frame, whole.
    const activeFilters = renderer.prepareFilters ? renderer.prepareFilters(askedFilters) : askedFilters;
    this.live.filtersPending = renderer.filtersPending ?? false;
    // With what the split counts by a column: two groups of the Compare window are a handful of the rows, or come late.
    const drawnFilterKey = activeFilters.map((f) => f.key).join(';') + splitMeterKey(split, s.split);
    // Heat weighed by a value column (render/valueWeight.ts).
    const weight = nmHeat ? nmHeat.weight : valueWeight(this.dataset, s.heat.weightBy);
    // The difference as a rate (render/rateMap.ts): a share of counts, so the
    // sides keep their own weights - normalising them would make every place 50%.
    const rateMap = heatMode === 'heat-difference' && !raceTab && s.mode !== 'team' && s.heat.splitRate;
    const splitScale = this.updateSideCounts(
      now,
      heatMode === 'heat-difference' && !raceTab && s.mode !== 'team',
      s.heat.splitShares && !rateMap ? s.heat.splitPer : null,
      timeLo,
      rowsHi,
      activeFilters,
      teamSign,
      split,
    );
    // A filter can take what is drawn from every position to a hundred kills -
    // a density orders of magnitude lower, which the saturation metered for
    // all of it would leave all but invisible. Meter again, as on a load.
    // Metered once the heat draws the new filters, not while it still shows the old.
    if (filters !== this.meteredFilters || drawnFilterKey !== this.meteredFilterKey) {
      if (this.meteredFilters !== null && this.dataset) this.meterSoon();
      this.meteredFilters = filters;
      this.meteredFilterKey = drawnFilterKey;
    }

    // ---- colour LUT
    // Painted heat (render/worldHeat.ts) covers the surface by its opacity: the ramp's alpha scaled by it.
    const paintAlpha = s.heat.display === 'surface' && s.mode !== 'team' && !raceTab ? Math.max(0, Math.min(1, s.heat.surfaceOpacity)) : 1;
    const lutSig = `${JSON.stringify(s.heat.scheme)}|${paintAlpha}`;
    let lutDirty = false;
    if (lutSig !== this.lutSig) {
      this.lutSig = lutSig;
      this.lut = buildColorLut(s.heat.scheme, this.lut.length ? this.lut : undefined);
      if (paintAlpha < 1) for (let i = 3; i < this.lut.length; i += 4) this.lut[i] = Math.round(this.lut[i] * paintAlpha);
      lutDirty = true;
    }

    // ---- sprite ramp curve
    // Baked here rather than in the store so dragging a control point costs one
    // 256-entry evaluation per frame at most, and nothing at all once released.
    const curveSig = curveSignature(s.heat.curve);
    let curveDirty = false;
    if (curveSig !== this.curveSig) {
      this.curveSig = curveSig;
      this.curveLut = bakeCurveLut(
        s.heat.curve,
        CURVE_LUT_SIZE,
        this.curveLut.length === CURVE_LUT_SIZE ? this.curveLut : undefined,
      );
      curveDirty = true;
    }

    // ---- adaptive budget
    // Clamped only against the absurd — a tab regaining focus, a driver stall —
    // not against merely slow. The cap used to be 200ms, which is inside the
    // range this app genuinely reaches on a heavy level, and a controller whose
    // input saturates cannot tell "slow" from "very much worse than slow": the
    // budget controller's check for a climb making things worse compares against
    // a multiple of the frame time, and above a 133ms baseline that multiple sat
    // beyond the cap and could never be observed.
    this.smoothedFrameMs = this.smoothedFrameMs * 0.9 + Math.min(2000, dtRaw * 1000) * 0.1;
    // The controllers listen only to frames that drew. A converged view redraws
    // nothing but the composite, so its frames say nothing of what drawing costs,
    // and with the display's refresh holding them at the target they used to
    // read as a spell of calm: the controller probed upward, the probe changed
    // the resolution, the change threw the field away and redrew it, and the
    // redraw's slow frame cut it back - every second or so, on a view nobody
    // touched.
    const targetMs = 1000 / Math.max(15, s.budget.targetFps);
    if (this.lastFrameDrew) this.drawnFrameMs = this.drawnFrameMs * 0.9 + Math.min(2000, frameCostMs) * 0.1;
    let splatBudget = s.budget.splatsPerFrame;
    if (s.budget.adaptive && s.mode !== 'team') {
      // Not while every row is drawn: the sprite cap answers for the heat there.
      splatBudget = this.lastFrameDrew && !s.budget.exact ? this.budget.update(this.drawnFrameMs, targetMs) : this.budget.value;
    } else {
      this.budget.reset(s.budget.splatsPerFrame);
    }
    // What the heat pass cost: its GPU time where the device times it, which the
    // display's refresh cannot hide; the drawn frame's time otherwise.
    const passMs = (renderer as { gpuPassMs?: Record<string, number> }).gpuPassMs;
    const heatGpuMs = passMs?.heat;
    const heatCost = heatGpuMs !== undefined ? heatGpuMs : Math.min(2000, frameCostMs);
    // Less while a dataset or tracks are still arriving: their slices take
    // a few milliseconds of every frame meanwhile.
    const arriving = (renderer as { dataPending?: boolean }).dataPending || (renderer as { uploadsPending?: boolean }).uploadsPending ? ARRIVING_MS : 0;
    const heatBudgetMs =
      heatGpuMs === undefined
        ? targetMs
        : passMs?.scene !== undefined
          ? Math.max(1, targetMs * FRAME_GPU_SHARE - ['tracks', 'scene', 'structdepth', 'peel', 'composite'].reduce((a, n) => a + (passMs?.[n] ?? 0), 0) - arriving)
          : Math.max(1, targetMs * HEAT_GPU_SHARE - arriving);
    const spritePx = this.spritePixels(s, width, height);
    // Not for line heat: a route is drawn at least a few pixels wide however
    // coarse the buffer, so a coarser level changes how much heat a thin route
    // leaves, and a camera move that changed the level showed as a flicker.
    // With the automatic off the resolution is the user's alone: no level for the sprites' size or cost.
    const level =
      s.mode === 'heat-lines' || !s.budget.adaptive
        ? 1
        : this.heatLevel.update(spritePx, this.lastFrameDrew && s.mode !== 'team' ? heatCost : null, heatBudgetMs, this.nearSpritePx);
    // The resolution: the user's, the budget's second stage, and the level for
    // the sprites' size. A change of it throws the field away, so it is taken up
    // only on a frame that starts over anyway - the camera moving, or the user
    // changing it - and never on a still view, which would redraw for nothing.
    // The budget's second stage in powers of two too, so its levels are ones the
    // renderers keep targets for. Not with every row drawn: there the level and
    // the sprite cap answer to the heat's own cost, and a third control on the
    // same cost, reading the whole frame's time, only fights them.
    const budgetScale = s.budget.exact
      ? 1
      : Math.pow(2, Math.round(Math.log2(Math.max(0.25, this.budget.resolutionScale))));
    const wantHeatScale = s.budget.heatScale * budgetScale * level;
    if (this.heatScaleUsed === 0 || this.camera.moved || this.heatScaleUserSet !== s.budget.heatScale) {
      this.heatScaleUsed = wantHeatScale;
      this.heatScaleUserSet = s.budget.heatScale;
      this.live.budgetScale = budgetScale;
      this.live.heatLevel = level;
    }
    const effectiveHeatScale = this.heatScaleUsed;
    this.live.heatScale = effectiveHeatScale;
    // A typical sprite's radius in heat texels: whether the heat can be binned (FrameParams.spriteTexels).
    this.spriteTexels = spritePx * effectiveHeatScale;

    // ---- grid extent, sized from the data rather than fixed
    const gridSpacing = this.dataset ? niceGridSpacing(this.dataset.bounds) : 10;
    // Keep the grid a modest multiple of the data's own footprint. Extending it
    // far past the data just fills the horizon with sub-pixel lines and moire.
    const dataExtent = this.dataset ? horizontalExtent(this.dataset.bounds) : gridSpacing * 20;
    const gridExtent = Math.max(gridSpacing * 8, Math.min(dataExtent * 1.5, gridSpacing * 120));

    // ---- ruler
    //
    // The reference plane is the map's own elevation when there is one, so a
    // measurement lands where the background says the ground is.
    const planeY =
      s.level?.kind === 'image' ? s.level.elevation : this.dataset ? this.dataset.bounds.minY : 0;
    let overlayVerts: Float32Array | null = null;
    let overlayVertCount = 0;
    if (this.measureEnabled) {
      if (this.cursorPx) {
        const [cw, ch] = this.cssSize();
        const ndcX = (this.cursorPx.x / cw) * 2 - 1;
        const ndcY = 1 - (this.cursorPx.y / ch) * 2;
        // The camera's ray is in display space; the ruler is in world space.
        const hit = screenToPlane(cam, ndcX, ndcY, planeY * my);
        this.measure.cursor = hit ? { x: hit.x * mx, y: hit.y * my, z: hit.z * mz } : null;
      }
      const ov = buildOverlay(this.measure, gridSpacing * 0.15, this.overlayBuf);
      this.overlayBuf = ov.data;
      overlayVerts = ov.data;
      overlayVertCount = ov.count;
    } else if (this.measure.cursor) {
      this.measure.cursor = null;
      this.measure.heat = null;
    }
    // The pick marker: a cross whose arms are a fixed fraction of its distance,
    // so it reads the same size on screen near and far.
    const marker = raceTab ? null : this.inspector.marker;
    if (marker) {
      const reach = Math.hypot(marker.x - this.camPos[0], marker.y - this.camPos[1], marker.z - this.camPos[2]);
      const ov = appendCross(this.overlayBuf, overlayVertCount, marker, Math.max(1e-3, reach * 0.025));
      this.overlayBuf = ov.data;
      overlayVerts = ov.data;
      overlayVertCount = ov.count;
    }
    // The user's volumes, their handles and the shape being drawn.
    const vols = useVolumeStore.getState();
    const volGest = this.volumeGestures;
    let volumeSig = '';
    if (!raceTab && (vols.volumes.length > 0 || volGest.busy)) {
      // One someone else in the session moves glides there, and the heat in it (`frameVolumes`); counts go by where it is already.
      const gliding = volumeGlides.step();
      const drawn = shownVolumes();
      if (gliding) {
        this.volumeRev++;
        this.invalidate(1);
      }
      const sel = drawn.find((v) => v.id === vols.selected) ?? null;
      const ov = appendVolumeOverlay(this.overlayBuf, overlayVertCount, {
        volumes: drawn,
        selected: vols.selected,
        handles: sel && sel.visible ? volGest.handles(sel) : [],
        hover: volGest.hover,
        draft: volGest.draft(),
        polygon: volGest.polygonPoints(),
        markerSize: (p) => Math.max(1e-3, Math.hypot(p[0] - this.camPos[0], p[1] - this.camPos[1], p[2] - this.camPos[2]) * 0.008),
      });
      this.overlayBuf = ov.data;
      overlayVerts = ov.data;
      overlayVertCount = ov.count;
      volumeSig = `${this.volumeRev}|${volGest.version}`;
    }
    const volumeDraw = raceTab ? null : this.frameVolumes();
    // The battles' objectives: which, and the zones' state at the playhead, which redraws the scene when it changes
    // (every frame while they are being laid on the ground).
    const objectives = useObjectivesStore.getState();
    // Null while the data's matches are worked out between frames (`matchesSteps`): nothing drawn yet, not the layout.
    const battles =
      !raceTab && objectives.on && this.dataset ? objectiveSources(this.dataset, this.objectiveGames(objectives.lite), objectives.timelines, s.filters, s.team.session, true) : [];
    // Battles of several modes shown at once: none of their objectives, unless all are asked for.
    let objectiveSrc: ObjectiveSource[] = battles ? objectivesOfOneMode(battles, objectives.allModes) : [];
    // A many-match load's objectives, and the shown battle's capture zones, read when first wanted (`objectivesLazy.ts`).
    if (!raceTab && objectives.on && this.dataset) {
      wantObjectives();
      if (objectiveSrc.length === 1 && !objectiveSrc[0].timeline) wantTimeline(objectiveSrc[0].match);
    }
    // Without a battle's own objectives, the level's layout for the data's mode (`state/levelLayoutsStore.ts`);
    // on the tactics board too, as the plan's reference, with or without data.
    if (battles && !objectiveSrc.length && (!raceTab || boardTab) && objectives.on) {
      const layout = levelLayoutSource(s.level);
      if (layout) objectiveSrc = [layout];
    }
    if (!objectiveSrc.length) this.objectiveDraw.clear();
    // The layout's spawn points one by one, wherever a level is drawn; made again only when they change.
    // The data notes' pins (notes/pins.ts) beside them, in the same draw: in the heat and the replay.
    const spawnDraw = this.markMerge.merge(vehicleTab || (raceTab && !boardTab) ? null : this.frameSpawns(s, objectiveSrc), raceTab ? null : this.frameNotePins(s));
    if (spawnDraw !== this.spawnDrawn) {
      this.spawnDrawn = spawnDraw;
      this.invalidate(2);
    }
    if (this.objectiveDraw.pending) this.invalidate(2);
    const objectiveState = objectiveSrc.length ? stateKey(objectiveSrc, this.playhead) : '';
    const objectiveSig = objectiveSrc.length ? `${objectives.rev}|${objectiveSrc.map((o) => o.match).join(',')}|${objectiveState}|${this.objectiveDraw.pending ? now : ''}` : '';
    this.objectivesShown = objectiveSrc;
    this.objectiveStateShown = objectiveState;
    this.objectiveStateAt = this.playhead;

    // ---- what invalidates the accumulation buffer
    const groundY = this.dataset ? this.dataset.bounds.minY : 0;
    const h = s.heat;
    // The exposure follower's glide is drawn from here and written to the store
    // once, as it lands. Written every frame it re-rendered every panel reading
    // the heat settings sixty times a second for the length of the glide, which
    // is CPU the frame did not have. A saturation set by hand meanwhile wins.
    if (this.follower.from !== null && h.saturation !== this.follower.from) this.follower.cancel();
    const glide = this.follower.value(now);
    if (glide !== null && this.follower.from === null) useStore.getState().patchHeat({ saturation: glide });
    const saturation = glide ?? h.saturation;
    this.shownSaturation = saturation;
    // Computed before the signatures because it belongs in one: the gain is the
    // units the buffer is written in, so a change to it invalidates everything
    // already accumulated.
    this.frameGain = this.heatGain(renderer, h);
    // Rows standing in for the tiles in part of the view (heatTiles/rowWindow.ts): the
    // two fade into each other once the rows are on the GPU, each frame drawn whole.
    let rowFade = 1;
    let tileHole: [number, number, number, number] | null = null;
    const win = this.heatTileSource?.window ?? null;
    if (win && win.dataset === this.dataset && this.dataset && !byGroup) {
      if (win.t0 < 0 && !((renderer as { dataPending?: boolean }).dataPending ?? false)) win.t0 = now;
      const a = win.t0 < 0 ? 0 : Math.min(1, (now - win.t0) / ROW_FADE_MS);
      rowFade = win.dir === 'in' ? a : 1 - a;
      tileHole = win.rect;
      if (a >= 1) win.done = true;
      else this.invalidate(1);
    }
    const geometrySig = [
      // Tiles arrived or still uploading: drawn again.
      this.heatTileSource ? `tiles:${this.heatTileSource.version}:${this.heatTileSeq}` : '',
      tileHole ? `hole:${tileHole.join(',')}:${rowFade}` : '',
      raceTab ? 'race' : s.mode === 'heat-lines' ? `heat-lines|${heatMode}` : s.mode,
      // Which routes line heat draws.
      this.linesKey,
      h.radius,
      h.centerIntensity,
      h.edgeIntensity,
      h.falloff,
      h.minPixelRadius,
      h.maxPixelRadius,
      // Whether a clamped sprite keeps its heat changes every clamped sprite.
      h.zoomInvariant ? 1 : 0,
      h.groundProjected ? 1 : 0,
      h.smoothRamp ? 1 : 0,
      // Each chunk of a dataset still arriving, as it lands: see the renderers'
      // `flushDataUpload`.
      (renderer as { dataGeneration?: number }).dataGeneration ?? 0,
      // The units the accumulation buffer is written in.
      this.frameGain,
      // The curve changes the shape of every sprite, so accumulated heat from the
      // old shape is no longer an estimate of anything.
      h.useCurve ? `curve:${curveSig}` : '',
      // Distance culling changes which rows contribute, so it invalidates the
      // accumulated field. Its cost is one signature entry, not a rebuild.
      h.cullNear,
      h.cullFar,
      h.cullPlanar ? 1 : 0,
      // Occlusion and the slice both change how much each row contributes, and
      // both are resolved per point while splatting — so the accumulated field
      // was written under the old setting and is no longer an estimate of
      // anything. Left out of this list, they appear to do nothing at all: the
      // engine keeps the converged field and only recomposites it.
      h.occlusion,
      h.hideBehindGround ? 1 : 0,
      anyCut(s.slice) ? `cut:${cutKey(this.cutNow?.level)}:${cutKey(this.cutNow?.data)}` : '',
      groundY,
      width,
      height,
      effectiveHeatScale,
      signKey(teamSign),
      signKey(teamSlots),
      // The split decides which rows contribute and with what sign, so a change
      // invalidates accumulated heat outright.
      `${split.mode}:${split.column ?? ''}:${signKey(split.sign)}:${split.positiveRange.join(',')}:${split.negativeRange.join(',')}`,
      // Each side's weight, when the sides are normalised to their totals.
      splitScale.join(','),
      // A rate map accumulates three sums where the difference has one.
      rateMap ? 'rate' : '',
      // So does weighing rows by value.
      weight ? `${weight.column}:${weight.scale}` : '',
      // Switching between all/play or changing the expiry rule invalidates the
      // accumulated field outright, so these belong here rather than in the
      // window signature that only triggers a blend.
      showAll ? 'all' : 'play',
      useLifetime ? 'life' : tl.window,
      // A filter change alters which rows contribute, so accumulated heat is
      // no longer an estimate of anything and must be discarded.
      drawnFilterKey,
      // So does the volumes filter.
      volumeDraw ? volumeDraw.key : '',
      // The wedge reshapes every sprite, and the direction field accumulates
      // beside the heat: both start over when their settings or the bearings do.
      this.directions.sig(),
    ].join('|');
    const windowSig =
      `${timeLo}|${timeHi}|` +
      // The fade scales each row's contribution, so changing it changes the field
      // and the accumulation has to start over.
      (useLifetime ? `${tl.defaultLifetime}|${tl.fadeOut}` : '');
    // Saturation and the ramp are applied at composite time, so changing them
    // must redraw but must NOT throw away accumulated heat. The team settings
    // ride along here for the same reason: they change what gets drawn without
    // invalidating any accumulated heat.
    const teamCfg = s.team;
    const compositeSig = [
      saturation,
      h.response,
      h.floor,
      // The bars' look is laid on at their draw, never in the field: a change must draw a frame, or switching to a
      // log height or dragging the bar height changed nothing on screen until the camera moved (2026-12-06).
      h.display === 'bars' ? `${h.barStyle},${h.barSize},${h.barHeight},${h.barHeightScale},${h.barGlowFrom},${h.barGlow}` : '',
      lutSig,
      // Culling the level redraws the scene and leaves the heat field alone —
      // which is what this signature is for. In `geometrySig` it would throw away
      // a converged field to change something the field does not depend on.
      h.cullGeometry ? 1 : 0,
      s.showGrid,
      s.showAxes,
      gridSpacing,
      teamCfg.cubeSize,
      teamCfg.interpolate ? 1 : 0,
      teamCfg.showLookDirection ? 1 : 0,
      // Which hits keep their marks ("Show hits that"): a change draws a frame while paused.
      teamCfg.hitMarkHide,
      teamCfg.lookLength,
      teamCfg.trailSeconds,
      // Redraws the scene without touching the heat field: the session decides
      // which cubes and trails exist, and cubes are not accumulated.
      teamCfg.session,
      teamCfg.showRawSamples ? 1 : 0,
      tl.defaultLifetime,
      // Depth of field is applied at composite, so changing it must redraw but
      // must not throw away accumulated heat.
      s.camera.dof.enabled ? 1 : 0,
      s.camera.dof.maxBlur,
      s.camera.dof.aperture,
      s.camera.dof.autoFocus ? this.camera.focusDistance : s.camera.dof.focusDistance,
      // The pick marker is overlay, drawn with the scene: moving it must redraw.
      marker ? `${marker.x},${marker.y},${marker.z}` : '',
      // The volumes' outlines and handles, likewise.
      volumeSig,
      objectiveSig,
      // The engagement ranges' choices and who they are drawn for.
      rangeSig(),
      // How wide the walls open before the unit followed.
      useReplayStore.getState().seeThrough ?? '',
    ].join('|');

    // A level arriving a slice a frame is drawn once all of it is there, and the
    // view may be still by then, so that frame has to draw the scene.
    // In the app too, whose viewport makes a level ready on its own time and shows a big one a slab a scene.
    this.forceRenderFrames = Math.max(this.forceRenderFrames, this.sceneAgain.frames(renderer));
    const forced = this.forceRenderFrames > 0;
    if (forced) this.forceRenderFrames--;
    const geometryChanged = forced || geometrySig !== this.geometrySig;
    const windowChanged = windowSig !== this.windowSig;
    const compositeChanged = compositeSig !== this.compositeSig;
    const cameraMoved = this.camera.moved;
    this.camera.moved = false;
    this.geometrySig = geometrySig;
    this.windowSig = windowSig;
    this.compositeSig = compositeSig;

    // ---- what the buffer already holds
    //
    // A cumulative window only ever grows, so the rows already accumulated stay
    // visible and the frame need only add the ones that just became visible.
    // Everything else — a sliding window, a seek backwards, a camera move — makes
    // the buffer's contents wrong and forces a fresh estimate.
    const rowRange =
      heatRows && s.mode !== 'team'
        ? gpuRange(heatRows, candidateRange(heatRows, timeLo, rowsHi), renderer)
        : ([0, 0] as [number, number]);
    // Not with a moving head: a segment drawn part-way last frame is drawn
    // further this one, so adding to what is there would count it twice.
    const growing = !showAll && tl.window === 'cumulative' && !useLifetime && !lineTrail;
    // Surface or volume heat (render/worldHeat.ts): the rows go into a grid in the world instead of onto the screen.
    // No rows but an octree (heat bricks): the cloud from its bricks, on a renderer that takes sums laid elsewhere.
    const bricksAsked =
      !this.dataset && !!this.heatBrickSource && s.heat.display === 'volume' && s.mode !== 'team' && !raceTab && !rateMap && !!(renderer as { worldHeatUpload?: boolean }).worldHeatUpload;
    const worldAsked = worldHeatKind(s.heat.display, !!this.dataset, s.mode, raceTab, rateMap, 'worldHeatLimits' in renderer) ?? (bricksAsked ? 'volume' : null);
    if (!worldAsked && this.worldWasOn) {
      this.worldFrames.clear();
      (renderer as { releaseWorldHeat?: () => void }).releaseWorldHeat?.();
    }
    this.worldWasOn = worldAsked !== null;
    const direction = raceTab || s.mode === 'team' ? null : this.directions.frame(window.devicePixelRatio || 1, now);
    const worldLines = !raceTab && s.mode === 'heat-lines' && this.routes !== null;
    const worldStamp = worldLines || (!!direction && direction.half < Math.PI) || (worldAsked !== null && rateMap) || (!!this.dataset && rowRange[1] - rowRange[0] <= SPARSE_ROWS);
    // Its pipelines compile off the frame; until they are there the sprites go on being drawn.
    let worldKind = worldAsked;
    if (worldKind && !(renderer as { worldHeatPrepare?: (k: WorldHeatKind, lines: boolean, stamp: boolean) => boolean }).worldHeatPrepare?.(worldKind, worldLines, worldStamp)) {
      worldKind = null;
      this.invalidate(1);
    }
    // The sprites stay until the first paint or cloud is shown, then fade out under it (`WORLD_FADE_MS`); drawn
    // whole each frame of the fade, since the paint is laid over them in the same buffer.
    const worldShown = !!worldKind && !!(renderer as { worldHeatShown?: boolean }).worldHeatShown;
    if (worldShown && !this.worldWasShown) this.worldFadeStart = now;
    this.worldWasShown = worldShown;
    const worldFade = worldShown ? Math.min(1, Math.max(0, (now - this.worldFadeStart) / WORLD_FADE_MS)) : 0;
    const worldSprites = !worldKind || worldFade < 1;
    const mustReset = !s.budget.progressive || cameraMoved || geometryChanged || (!!worldKind && worldShown && worldSprites);
    // A base thinned while the camera moved is drawn again, whole, once it
    // stops: it is kept and only extended from, and the thinning would stay.
    const canExtend =
      growing &&
      !mustReset &&
      !(this.baseThinned && !cameraMoved) &&
      this.accumRowLo === rowRange[0] &&
      this.accumRowHi >= 0 &&
      rowRange[1] >= this.accumRowHi;

    // ---- sampling plan
    let plan: ChunkDrawPlan[] = EMPTY_PLAN;
    let candidateRows = 0;
    let submitted = 0;
    let sampleWeight = 1;
    let runFrames = 0;
    // Rows this frame is responsible for: the whole window normally, only the
    // newly-visible tail when extending.
    const planLo = canExtend ? this.accumRowHi : rowRange[0];
    const planHi = rowRange[1];

    // A frame that starts a fresh estimate draws *everything*, budget aside.
    //
    // This is the rule that stops a moving camera glittering, and it is stated
    // here as a rule rather than left to the budget controller to arrive at,
    // because a controller can only ever arrive at it approximately and
    // temporarily. Accumulation is what removes the sampling grain, a camera move
    // discards the accumulation, and so a moving frame is a single estimate whose
    // noise is set entirely by how much of the data it drew. Draw a quarter and
    // you see a quarter, in bright weighted dots.
    //
    // Everything else tried here treats the symptom. Raising the default budget
    // helps until a dataset is bigger than the new default. Teaching the adaptive
    // controller to climb out of its floor works — measured, it reached exactness
    // on a 14M-row load — but it is a feedback loop with a frame-time target, so
    // on a heavier level it settles somewhere lower, oscillates while it hunts,
    // and the grain comes and goes. And telling someone to switch the adaptive
    // budget off and type 16M works right up until they reload the page, because
    // none of these settings are persisted: that is exactly how this came back
    // after being fixed.
    //
    // The cost is real and it is the right way round. A frame the camera moved on
    // is transient — nobody reads a value off it — so spending time to make it
    // *correct* is worth more than spending it to make it *quick*, and the
    // alternative is not a faster picture but a wrong one. The frame the camera
    // stops on is the one that gets read, and this makes that frame exact
    // immediately rather than after a second of settling.
    // Unconditional, for the rows this frame is responsible for.
    //
    // Narrowing it to "the camera moved" was tried and it reintroduces the
    // problem at the other end of the gesture. The frame the camera moves on is
    // then exact, but the frames *after* it merge partial estimates into that
    // exact one at 1/n — so letting go of the mouse produces three or four frames
    // of diluted picture before the accumulation catches up. Barely a tenth of a
    // second, and precisely the shimmer this is supposed to remove.
    //
    // Exact everywhere means the accumulator has nothing to do in the ordinary
    // case: `convergeFrames` comes out at one, the very next frame is idle, and
    // the whole progressive machinery is left where it is still needed — a window
    // holding more rows than one draw plan can carry.
    //
    // What this costs is the configured `Sprites / frame` becoming a floor rather
    // than a ceiling. That is a real loss of control and it is the right trade:
    // the setting exists to bound frame cost, the bound is already there in the
    // draw plan's own capacity, and the levers that actually matter for cost —
    // the time window, the filters, the distance cull — all reduce the candidate
    // rows themselves rather than sampling them more thinly.
    //
    // And every row means every row, every frame, in every heat mode, whatever the camera does (2026-11-28). A
    // sprite cap steered by the heat's GPU time used to stand here: it cut the rows a frame drew when a view
    // turned onto dense data, scaled with the sprites' size on screen and ramped a new scene up from a few
    // hundred thousand, so which rows a moving frame drew depended on the camera's angle and distance. With
    // small sprites that showed as tracks coming apart into dots, different ones from every pose. The frame's
    // cost is held without leaving rows out: the heat is binned (every row counted at a fixed cost whatever the
    // sprites' size, `webgpu/heatBin.ts`) and its resolution follows the sprites' size and the cost
    // (`HeatLevel`). What a load cannot hold is left out once, as it loads (whole matches, `data/memory.ts`),
    // never per frame. A window played over time draws every row in it too (`everyRowBudget`).
    if (this.dataset && s.mode !== 'team') splatBudget = everyRowBudget(splatBudget, planHi - planLo, s.budget.exact || !showAll);

    this.live.planCap = 0;
    // The direction field's arrows are drawn over paint and cloud too, from the rows the sprites would draw.
    if (this.dataset && s.mode !== 'team' && (worldSprites || (direction?.field ?? 0) > 0)) {
      // A run of accumulation keeps the sprite count it started with and takes
      // the blocks in turn, so that when it ends every row has been drawn once.
      // See `PlanOptions.runFrame`.
      const fresh = mustReset || canExtend || growing || windowChanged;
      if (fresh || this.runSplats === 0) this.runSplats = splatBudget;
      // The budget counts disc-sized sprites; a narrow wedge costs a share of one.
      const share = this.directions.costShare();
      const maxBlocks = renderer.maxPlanBlocks ?? MAX_PLAN_BLOCKS;
      const r = planFrame({
        rowLo: planLo,
        rowHi: planHi,
        splatsPerFrame: Math.min(maxBlocks * SAMPLE_BLOCK, Math.round((fresh ? splatBudget : this.runSplats) / share)),
        frameIndex: this.frameIndex,
        maxBlocks,
        // A frame that starts over, or a sliding window's, draws the run's first
        // share; the tail a growing window adds is drawn the old way, whole.
        runFrame: canExtend ? undefined : fresh ? 0 : this.accumFrames,
      });
      plan = r.plan;
      candidateRows = r.candidateRows;
      this.live.planCap = r.candidateRows > maxBlocks * SAMPLE_BLOCK ? maxBlocks * SAMPLE_BLOCK : 0;
      submitted = r.submittedSprites;
      sampleWeight = r.sampleWeight;
      runFrames = r.frames ?? 0;
    }

    // Keep the planned figure for the readout: once accumulation converges the
    // frame stops splatting, and reporting the resulting 0 would read as a bug.
    const plannedSubmitted = submitted;
    const convergeFrames =
      submitted > 0 ? Math.max(1, runFrames || Math.ceil(candidateRows / submitted)) : 1;
    const converged = this.accumFrames >= convergeFrames;

    let accumMode: FrameParams['accumMode'];
    let blendAlpha = 1;
    // Idle: converged and nothing that affects the picture changed. The frame
    // still has to redraw the canvas — see `compositeOnly` — but it draws nothing
    // new into the scene or heat buffers, so it costs one fullscreen pass.
    let compositeOnly = false;
    if (mustReset) {
      accumMode = 'reset';
      this.accumFrames = 1;
    } else if (canExtend) {
      // Add the tail. Nothing decays, so the field builds up exactly — and when
      // the playhead stops the tail is empty and there is simply nothing left to
      // arrive, which is why pausing no longer changes the picture.
      accumMode = 'extend';
      this.accumFrames = 1;
      compositeOnly = candidateRows === 0 && !compositeChanged;
      if (candidateRows === 0) plan = EMPTY_PLAN;
    } else if (growing) {
      // A growing window whose buffer is not extendable yet — first frame of
      // playback, or just after a seek. Lay down the base in one go and extend
      // from it, rather than taking the moving-average path: that path is checked
      // after this one, so without this branch a growing window would re-estimate
      // itself every frame and never become extendable at all.
      accumMode = 'reset';
      this.accumFrames = 1;
    } else if (windowChanged && lineTrail) {
      // Played-back lines move: the heads are somewhere else every frame, and a
      // moving average would smear each into a streak of its own. Each frame is
      // drawn whole instead - the tail is the fade the picture asks for.
      accumMode = 'reset';
      this.accumFrames = 1;
    } else if (windowChanged) {
      // A window that slides has to be re-estimated; an exponential moving average
      // is unbiased in steady state and far quieter than starting over each frame.
      accumMode = 'ema';
      this.accumFrames = 1;
      blendAlpha = EMA_ALPHA;
    } else if (converged) {
      // Nothing left to add; hold what the buffer already has.
      accumMode = 'mean';
      blendAlpha = 0;
      plan = EMPTY_PLAN;
      compositeOnly = !compositeChanged;
    } else {
      // Running mean: 1/n on the nth frame merges this estimate into the average
      // of the previous n-1 without the buffer ever exceeding one field's worth.
      accumMode = 'mean';
      this.accumFrames += 1;
      blendAlpha = 1 / this.accumFrames;
    }

    // Record what the buffer will represent after this frame. Only a growing
    // window can be extended from; anything else invalidates it.
    if (!growing) {
      this.accumRowLo = -1;
      this.accumRowHi = -1;
    } else if (accumMode === 'extend') {
      this.accumRowHi = Math.max(this.accumRowHi, planHi);
    } else {
      // A fresh estimate of the whole window, extendable from here. If the window
      // was too large to splat in one frame this base carries the sampler's noise
      // and keeps it — but it keeps it *steadily*, which is the point: a static
      // grain reads as texture, while re-estimating every frame reads as flicker.
      this.accumRowLo = rowRange[0];
      this.accumRowHi = planHi;
      // Only a base thinned by the cap while moving is redrawn, once: one
      // past the floor even at rest stays as it is.
      this.baseThinned = cameraMoved && submitted < candidateRows;
    }

    // The team view's units move with the playhead even when no heat changes. In
    // team mode the cumulative window has no rows to add, so the extend branch
    // above calls the frame idle; without this the figures froze while playing
    // and moved only when the camera did.
    // The vehicle tab draws its own scene: the replay's units are not built under it (nothing would draw them).
    const teamDrawn = s.mode === 'team' && !vehicleTab;
    if (teamDrawn && this.dataset && this.playhead !== this.teamDrawnAt) compositeOnly = false;
    // Likewise when a session member watching as video moved its camera: its figures are built from it (`memberFigures.ts`).
    const membersSig = memberCamerasSig(renderer.memberCameras?.());
    if (teamDrawn && this.dataset && membersSig !== this.membersSig) compositeOnly = false;
    this.membersSig = membersSig;
    // Whose explosions and shots: another unit followed or selected shows its match's, paused too.
    if (teamDrawn && this.dataset) {
      const was = this.effectScope;
      this.findEffectScope(s, this.dataset);
      if (was !== this.effectScope) compositeOnly = false;
    }
    // A new detail distance or figure setting: built again, paused with the camera still too.
    const figureSig = figureBuildSig(s.team, useDetailDistance.getState().distance);
    if (teamDrawn && this.dataset && figureSig !== this.figureSig) compositeOnly = false;
    this.figureSig = figureSig;
    // An ability's colour, its numbers or the uses themselves have come in, another part of them is shown.
    const abilitySig = teamDrawn ? this.abilitySigNow(s) : '';
    if (abilitySig !== this.abilitySig) compositeOnly = false;
    this.abilitySig = abilitySig;
    // A dataset of many thousands of units (an overlay of many matches): every
    // unit placed by the GPU, the CPU only sets the playhead (gpuTracks/).
    const gpuAsked = teamDrawn && !showAll && !s.team.showRawSamples && s.team.figures ? this.gpuStoreFor(s, renderer) : null;
    // Its tracks have just been built (or built anew, the models here), or every unit's place is asked for: drawn
    // though the replay is paused and the camera still. Without it no unit showed until something moved.
    if (gpuAsked && (gpuAsked !== this.gpuTracksParams?.store || (performance.now() < this.allTracksUntil && !this.allTracks.settled))) compositeOnly = false;

    if (plan === EMPTY_PLAN) submitted = 0;
    this.live.accumMode = compositeOnly ? 'skip' : accumMode;

    // ---- team viewer geometry
    let cubes: Float32Array | null = null;
    let cubeCount = 0;
    let trailVerts: Float32Array | null = null;
    let trailVertCount = 0;
    let keptTrails: KeptTrails | null = null;
    let trailsLeft = 0;
    let rawSamples = false;
    // Still being built (a slice a frame): neither path draws the units yet, and frames keep coming until it is done.
    const gpuPending = gpuAsked === undefined;
    if (gpuPending || slicePending()) this.invalidate(2);
    // Meanwhile the store of the same data the last frames placed their units from (its teams lined up anew, the
    // same rows handed over again): the units stay drawn instead of going for the frames it takes (check-figure-flicker.mjs).
    const held = gpuPending && this.lastGpuStore && sameData(this.lastGpuStore.dataset, this.dataset) ? this.lastGpuStore : null;
    const gpuStore = gpuAsked ?? held;
    if (!compositeOnly) {
      this.gpuTracksParams = null;
      this.effectsAt = null;
      this.weaponsAt = null;
      this.lastKnownAt = null;
      this.workedOutAt = null;
    }
    if (gpuStore && !compositeOnly) {
      this.figureTris = null;
      this.figureBatches = null;
      this.memberFigures = null;
      this.pickCubes = null;
      this.gpuFrame(s, gpuStore);
    }
    // Skipped on an idle frame: nothing draws it, and rebuilding one cube per
    // person every frame while the view sits still is the one cost that would make
    // recompositing-when-idle worth avoiding.
    if (teamDrawn && !compositeOnly) this.teamDrawnAt = this.playhead;
    const linesMade = !!(teamDrawn && this.cursor && !gpuStore && !gpuPending);
    if (!compositeOnly) this.rimsHow = rimsWay(linesMade && !!this.damageNow && !!this.dataset, teamDrawn, this.inRooms || this.planOn);
    if (!compositeOnly && !(linesMade && (showAll || s.team.showRawSamples))) this.sampleBoxes.reset();
    if (linesMade && this.cursor && !compositeOnly) {
      // Every round played as one match: the sides of the round on (the store has those of the one picked).
      if (s.team.session < 0 && this.dataset) showTeamsAt(this.dataset, showAll ? range[0] : this.playhead);
      const visible = this.personVisibility(s.teamVisibility, drawnFilters(s.filters));
      // `all` mode ignores the playhead, so the cursor is placed at the end and
      // every sample in range is drawn rather than one live position per person.
      const cursorAt = showAll ? range[1] : this.playhead;
      // Which match is being played back. Set before the cursor is moved: it is
      // part of what a track *is*, not a filter over one, so changing it has to
      // invalidate the cursors rather than be applied to their results.
      this.cursor.setSession(s.team.session);
      this.cursor.update(cursorAt);

      const drawEverySample = showAll || s.team.showRawSamples;
      let motion: MotionModel | null = null;
      // Data units a pixel covers at a point, for figures and weapons kept a few pixels big at distance.
      const eye: [number, number, number] = [this.camPos[0], this.camPos[1], this.camPos[2]];
      const hgt = Math.max(1, this.cssSize()[1]);
      const focal = hgt / (2 * Math.tan((s.camera.fov * Math.PI) / 360));
      const ortho = this.camera.projection !== 'perspective' ? this.camera.orthoHeight / hgt : 0;
      const pixelSize = ortho ? () => ortho : (x: number, y: number, z: number) => Math.hypot(x - eye[0], y - eye[1], z - eye[2]) / focal;
      if (drawEverySample) {
        const span = showAll
          ? Number.POSITIVE_INFINITY
          : tl.window === 'fixed'
            ? tl.windowSeconds
            : Number.POSITIVE_INFINITY;
        rawSamples = true;
        cubes = new Float32Array(0);
        this.frameSamples(s, renderer, this.cursor.samplesIn(cursorAt, span), visible);
        // Every moment of the recording, and nobody's place now.
        this.cutUnits = [];
      } else {
        // The lifetime is what decides how long someone with no further samples
        // keeps being drawn, so it doubles as the staleness cut-off here.
        const live = this.cursor.buildCubes(
          cursorAt,
          s.team.interpolate,
          tl.defaultLifetime,
          visible,
          // Figures leave when their data does (`data/despawn.ts`).
          // Null for the few frames their rows are indexed in (`endsSoon`): the figures held as with no ends.
          s.team.figures && this.dataset ? endsSoon(this.dataset) : null,
          s.team.figures && this.dataset ? bodiesSoon(this.dataset) : null,
        );
        cubes = live.data;
        cubeCount = live.count;
        // On their curves rather than straight from sample to sample, turned the short way round.
        if (s.team.interpolate && this.dataset) {
          const ds = this.dataset;
          // Ships and vehicles keep their hull's heading; only fliers turn their nose onto their flight (`noseOnFlight`).
          motion = this.motion.refine(ds, cubes, CUBE_STRIDE, cubeCount, this.cursor.cubeRows, cursorAt, s.team.session, (row) => this.figureReplay.noseOn(ds, row), s.team.fogMode === 'off');
          cubeCount = this.motion.count;
        }
        // The volumes filter: the replay shows the units the heat would.
        if (cubes) {
          cubeCount = this.filterCubes(cubes, cubeCount, CUBE_STRIDE, this.cursor.cubeRows, motion ? this.motion.poses : null, motion ? this.motion.posed : null, motion ? this.motion.exact : null);
          if (motion) this.motion.count = cubeCount;
        }
      }
      this.pickCubes = {
        data: cubes,
        stride: CUBE_STRIDE,
        count: cubeCount,
        rows: this.cursor.cubeRows,
        size: s.team.cubeSize,
        nearest: drawEverySample ? (screen, click, radiusPx) => this.sampleBoxes.nearest(screen, click, radiusPx) : undefined,
        // Filled in below when the boxes are drawn as figures: a click picks the figure it lands on.
        figureHit: undefined as ((origin: [number, number, number], dir: [number, number, number]) => number) | undefined,
      };
      // The live tracks, for the labels and the follow camera.
      const tracks: typeof this.liveTracks = [];
      const pid = this.dataset?.personId ?? null;
      if (!drawEverySample) {
        const { posed, poses } = this.motion;
        // In double precision where the motion model placed it (`MotionRefiner.exact`).
        const ex = motion ? this.motion.exact : null;
        for (let i = 0; i < cubeCount; i++) {
          const row = this.cursor.cubeRows[i];
          const o = i * CUBE_STRIDE;
          // With its attitude where the motion model has one, for the cockpit view and the radar cones.
          const q = motion && posed[i] ? [poses[i * 4], poses[i * 4 + 1], poses[i * 4 + 2], poses[i * 4 + 3]] : null;
          const x = ex ? ex[i * 3] : cubes[o];
          const y = ex ? ex[i * 3 + 1] : cubes[o + 1];
          const z = ex ? ex[i * 3 + 2] : cubes[o + 2];
          tracks.push({ person: pid && row >= 0 ? pid[row] : i, row, x, y, z, yaw: cubes[o + 6], pitch: cubes[o + 7], q });
        }
      }
      this.liveTracks = tracks;
      // Clicks still answer every person; only the drawing changes.
      this.figureTris = null;
      this.figureBatches = null;
      this.memberFigures = null;
      const liveCubes = cubes;
      const liveCount = cubeCount;
      if (s.team.figures && this.dataset && !drawEverySample) {
        // Each live box as its figure; what has none stays a box. A data unit is
        // a metre unless the data says how big one tracked thing is (a CS2 player
        // is 32 units across, about 0.8 m). True size up close, and never
        // smaller on screen than `figurePixels`, as Tacview draws them.
        const units = unitsPerMetre(this.dataset);
        const fr = this.figureReplay;
        const damage = this.damageNow;
        const figureOptions: FigureReplayOptions = {
          scale: units * Math.max(0.01, s.team.figureScale),
          unknown: fr.knowsTypes(this.dataset) ? 'box' : 'soldier',
          minPixels: s.team.figurePixels,
          // "Model detail": automatic (the governor), high (never a game model's finest level), highest (it wherever full).
          finePx: s.team.modelDetail === 'high' ? Infinity : s.team.modelDetail === 'highest' ? fullFloorPx(useDetailDistance.getState().distance) : this.fineGovern(),
          fullPx: this.fullGovern(this.figureVertices, s.team.modelDetail),
          pixelSize,
          poses: motion ? this.motion.poses : undefined,
          posed: motion ? this.motion.posed : undefined,
          time: cursorAt,
          farMode: FAR_MODE_ID[s.team.farMode],
          fogOff: s.team.fogMode === 'off',
          symbolThreshold: symbolThreshold(s.team.figurePixels, s.team.symbolPx),
          symbolPx: s.team.symbolPx,
          // Positions in double precision, written relative to the frame's
          // origin: see FrameParams.viewProjRel.
          exact: motion ? this.motion.exact : undefined,
          origin: this.originArr,
          session: s.team.session,
          ...(damage ? { extra: (b: InstanceBatches) => void drawFits(damage.changes, cursorAt + damage.offset, b, this.originArr, units, this.levelTop()) } : {}),
        };
        // The session members watching as video, each from its own camera (`memberFigures.ts`); this view's build last.
        const memberCams = renderer.memberCameras?.() ?? [];
        this.memberFigures = memberCams.length ? buildMemberFigures(fr, memberCams, this.dataset, cubes, cubeCount, this.cursor.cubeRows, figureOptions, useDetailDistance.getState().distance) : null;
        fr.build(this.dataset, cubes, cubeCount, this.cursor.cubeRows, figureOptions);
        this.noteDetailNow(figureOptions.fullPx ?? FULL_FROM_PX, performance.now());
        // What the events leave behind for a while, in the thrower's colour.
        const d = this.dataset;
        if (s.team.gadgets !== false) this.effects.build(d, cursorAt, s.team.session, units, (row) => {
          const p = d.personId ? d.personId[row] : 0;
          return unitColor(d, p);
        }, fr.tris, (row) => this.effectScope === SCOPE_ALL || (this.effectScope !== SCOPE_NONE && this.together?.ids?.(row) === this.effectScope));
        this.figureTris = { data: fr.tris.data, count: fr.tris.count };
        this.figureBatches = fr.batches.list;
        let verts = 0;
        for (const b of fr.batches.list) verts += b.count * (b.verts ?? b.mesh.count);
        this.figureVertices = verts;
        if (this.pickCubes) this.pickCubes.figureHit = (o, dir) => fr.hit(o, dir);
        cubes = fr.rest;
        cubeCount = fr.restCount;
      }
      // Weapons, shots, hits and kills, onto the figures' triangles (or their own without figures).
      if (s.team.weapons && this.dataset && !drawEverySample && liveCubes) {
        const d = this.dataset;
        const fr = this.figureReplay;
        const out = this.figureTris ? fr.tris : this.weaponTris;
        if (!this.figureTris) {
          this.weaponTris.reset();
          fr.kindsDrawn.length = liveCount;
          for (let i = 0; i < liveCount; i++) {
            const row = this.cursor.cubeRows[i];
            fr.kindsDrawn[i] = row < 0 ? '' : (fr.kindOf(d, row) ?? fr.specialOf(d, row));
          }
        }
        const inspector = this.inspector;
        // With the figures, the balls (bursts, fireballs) go as instances of one mesh beside them.
        this.weaponBalls.reset();
        const weaponView: WeaponView = {
          t: cursorAt,
          session: s.team.session,
          scope: this.effectScope,
          shots: s.team.shots !== false,
          explosions: s.team.explosions !== false,
          eye,
          pixelSize,
          motion: motion ?? MotionModel.of(d, s.team.session),
          kindOfRow: (row) => fr.kindOf(d, row),
          colorOfPerson: (p) => this.cursor!.personColor(p),
          ground: (a, dir, len) => {
            if (!inspector.surfaceState.ready) return undefined;
            const hit = inspector.surfaceHit({ origin: { x: a[0], y: a[1], z: a[2] }, dir: { x: dir[0], y: dir[1], z: dir[2] } });
            if (!hit) return null;
            const along = (hit.x - a[0]) * dir[0] + (hit.y - a[1]) * dir[1] + (hit.z - a[2]) * dir[2];
            return along >= 0 && along <= len ? along : null;
          },
          balls: this.figureTris && this.figureBatches ? { batches: this.weaponBalls, origin: this.originArr } : null,
          figureMesh: (k) => {
            const tpl = fr.templateOf(k);
            return tpl ? meshOf(tpl) : null;
          },
          personShown: visible,
          unitsHidden: s.team.unitsHidden,
        };
        const live: LiveBoxes = { cubes: liveCubes, stride: CUBE_STRIDE, count: liveCount, rows: this.cursor.cubeRows, kinds: fr.kindsDrawn };
        this.weaponsAt = { base: out.count, d, view: weaponView, live };
        const drawn = this.weapons.build(d, weaponView, live, out);
        if (this.weaponBalls.total > 0 && this.figureBatches) this.figureBatches = [...this.figureBatches, ...this.weaponBalls.list];
        if (this.figureTris) this.figureTris = { data: fr.tris.data, count: fr.tris.count };
        else if (drawn > 0) this.figureTris = { data: this.weaponTris.data, count: this.weaponTris.count };
      }
      // Fires burning on the units, onto the same triangles.
      if (s.team.fires && this.dataset && !drawEverySample && this.liveTracks.length) this.drawFires(this.dataset, null, cursorAt, eye, pixelSize);
      // The shots that struck the units, marked on them.
      if (s.team.hitMarks && this.dataset && !drawEverySample && this.liveTracks.length) this.drawHitMarks(this.dataset, null, cursorAt, eye, pixelSize);
      else this.hitMarkLayer.drawn.count = 0;
      if (s.team.trailSeconds > 0 && !drawEverySample) {
        // Along the same curves the boxes move on, where there is one; else sample to sample.
        // Kept where the native viewport draws them: each frame sends only what changed (`keptTrails.ts`).
        if (this.dataset) {
          const own = renderer.keptTrails ? null : this.ownTrails;
          const kept = renderer.keptTrails ?? own!.kept;
          this.keepTrails(kept, this.dataset, motion, cursorAt, s.team.trailSeconds, s.team.session);
          if (own) {
            own.draw();
            trailVerts = own.lines.data;
            trailVertCount = own.lines.count;
            trailsLeft = own.lines.left;
            if (own.kept.filling) this.invalidate(1);
          } else keptTrails = kept;
        }
      }
      // Drop lines, as Tacview draws them: from each live track straight down
      // to the data's floor, so a height reads in a 3D view.
      if (this.dataset && dropLinesOn(this.dataset, useReplayStore.getState().dropLines) && this.liveTracks.length) {
        const floor = this.dataset.bounds.minY;
        const n = this.liveTracks.length;
        const need = (trailVertCount + n * 2) * 7;
        if (this.dropBuf.length < need) this.dropBuf = new Float32Array(need * 2);
        if (trailVerts && trailVertCount) this.dropBuf.set(trailVerts.subarray(0, trailVertCount * 7));
        let o = trailVertCount * 7;
        const weaponMarks = s.team.weaponMarks;
        for (let i = 0; i < n; i++) {
          const tr = this.liveTracks[i];
          if (tr.y - floor < 1) continue;
          // None under decoys and shells; under weapons only when asked for.
          const dom = this.domainOfRow(tr.row);
          if (isEffectDomain(dom) || (isWeaponDomain(dom) && !weaponMarks)) continue;
          const c = i * CUBE_STRIDE;
          const col = this.pickCubes ? [this.pickCubes.data[c + 3], this.pickCubes.data[c + 4], this.pickCubes.data[c + 5]] : [0.8, 0.8, 0.8];
          for (const y of [tr.y, floor]) {
            this.dropBuf[o++] = tr.x;
            this.dropBuf[o++] = y;
            this.dropBuf[o++] = tr.z;
            this.dropBuf[o++] = col[0];
            this.dropBuf[o++] = col[1];
            this.dropBuf[o++] = col[2];
            this.dropBuf[o++] = y === floor ? 0.15 : 0.55;
          }
        }
        trailVerts = this.dropBuf;
        trailVertCount = o / 7;
      }
      // Tacview's display aids: velocity vectors, the path ahead, radar cones, locks, engagement domes.
      if (this.dataset && this.liveTracks.length) {
        const live = this.pickCubes;
        const aids = this.tactical.build(this.dataset, this.liveTracks, cursorAt, s.team.session, (i) => (live ? live.data.subarray(i * CUBE_STRIDE + 3, i * CUBE_STRIDE + 6) : [0.8, 0.8, 0.8]), trailVerts, trailVertCount);
        if (aids) {
          trailVerts = aids.data;
          trailVertCount = aids.count;
        }
      }
      // Aim and shells: each volley's aim point, dispersion ellipse, target and where the shells fell.
      const salvoScope = useReplayStore.getState().aids.salvos;
      if (salvoScope !== 'off' && this.dataset && !drawEverySample) {
        const lines = this.salvos.build(this.dataset, cursorAt, salvoScope, trailVerts, trailVertCount);
        if (lines) [trailVerts, trailVertCount] = [lines.data, lines.count];
      } else if (this.salvos.labels.length) this.salvos.labels = [];
      // Near misses: a line from the shooter, a ring as big as the gap (Display -> Near misses).
      if (useNearMiss.getState().matchMarks && this.dataset && !drawEverySample) {
        const lines = this.nearMisses.build(this.dataset, cursorAt, s.team.session, trailVerts, trailVertCount);
        if (lines) [trailVerts, trailVertCount] = [lines.data, lines.count];
      }
      // The engagement ranges: shells round the units in question, cut where they cannot see.
      this.rangeDraw = null;
      const rs = useReplayStore.getState();
      if (rs.ranges.on && this.dataset && this.liveTracks.length && !drawEverySample) {
        const d = this.dataset;
        if (this.rangeLayer.step(d)) this.forceRenderFrames = Math.max(this.forceRenderFrames, 1);
        const index = unitsOf(d);
        const selected = new Set<number>();
        if (rs.follow !== null) selected.add(rs.follow);
        if (rs.targetPerson !== null) selected.add(rs.targetPerson);
        if (rs.pair) for (const p of rs.pair) selected.add(p);
        const fr = this.figureReplay;
        // Where each looks for the view cone and a drone's camera: the data's view (a player's camera, a sight) on top of the hull's heading.
        const view = rs.ranges.view || rs.ranges.sensors ? (aimSoon(d)?.view ?? null) : null;
        // Where turrets and guns point, for the sensors and sights that turn with them.
        const turret = rs.ranges.sensors ? aimSoon(d) : null;
        const now = { yaw: NaN, pitch: NaN };
        const tracks = this.liveTracks.map((tr) => {
          if (rs.selected && index.units[index.personUnit[tr.person]]?.key === rs.selected) selected.add(tr.person);
          let look: [number, number, number] | null = null;
          if (view && tr.row >= 0 && Number.isFinite(view.at(tr.row, cursorAt, now).yaw)) {
            const yaw = tr.yaw + now.yaw;
            const pitch = (tr.pitch ?? 0) + (Number.isFinite(now.pitch) ? now.pitch : 0);
            look = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
          }
          let tur: [number, number, number] | null = null;
          let gun: [number, number, number] | null = null;
          if (turret && tr.row >= 0 && Number.isFinite(turret.at(tr.row, cursorAt, now).yaw)) {
            const yaw = tr.yaw + now.yaw;
            const hp = tr.pitch ?? 0;
            const gp = hp + (Number.isFinite(now.pitch) ? now.pitch : 0);
            tur = [Math.sin(yaw) * Math.cos(hp), Math.sin(hp), -Math.cos(yaw) * Math.cos(hp)];
            gun = [Math.sin(yaw) * Math.cos(gp), Math.sin(gp), -Math.cos(yaw) * Math.cos(gp)];
          }
          return { person: tr.person, row: tr.row, x: tr.x, y: tr.y, z: tr.z, fwd: axesOfTrack(tr).fwd, look, turret: tur, gun, team: d.personTeam ? d.personTeam[tr.person] : -1 };
        });
        this.rangeDraw = this.rangeLayer.build(d, tracks, {
          settings: rs.ranges,
          kindOf: (row) => fr.kindOf(d, row),
          vehicleOf: (p) => {
            const u = index.units[index.personUnit[p]];
            return u ? vehicleOf(u, p) : '';
          },
          selected,
          colourOf: (p) => this.cursor!.personColor(p) as [number, number, number],
          camera: this.camPos,
          origin: this.originArr,
          // The game's distances: in World of Warships twice its models' scale (`gameUnitsPerMetreOf`).
          k: gameUnitsPerMetreOf(d),
          t: cursorAt,
          floorY: d.bounds.minY,
          views: this.live.backend === 'webgl2' ? GL_VIEWS : MAX_VIEWS,
        });
      } else this.rangeLayer.clearInfo();
      // The tactical display's range rings and altitude ladders.
      const look = useReplayStore.getState().look;
      if (look.on && this.dataset && this.liveTracks.length && (look.rings || look.ladders)) {
        const lines = this.lookLines(this.dataset, look, trailVerts, trailVertCount);
        trailVerts = lines.data;
        trailVertCount = lines.count;
      }
      // The holes are outlined where they are in sight, depth tested: not through the walls, never over a face.
      if (this.rimsHow === 'depth' && this.damageNow && this.dataset) {
        const lines = this.rimsNear.after(trailVerts, trailVertCount, this.rimsInSight(), this.camPos, unitsPerMetre(this.dataset), rimsReach(this.inRooms, this.planOn));
        if (lines) [trailVerts, trailVertCount] = [lines.data, lines.count];
      }
    }

    // The battles' objectives: in the replay on the ground with the trails, in the heatmap over the heat
    // (kept for the idle frames, which draw them again over the same picture). In the replay faintly over
    // everything as well: laid on the ground a point every few metres, a line between two of them dips
    // under every rise of it, and a ring behind a hill was gone; now what the ground hides still shows.
    // Their filled shapes - zones' discs, edges and capture bands, spawns', markers' - are triangles made only
    // when a zone changes: on the ground with the figures in the replay, their edges over everything as well.
    // The board draws the level's layout over its own scene; the race and vehicle tabs draw none.
    if (!objectiveSrc.length || (raceBuilt && !boardTab)) {
      this.objectiveTop = null;
      this.objectiveTopTris = null;
    } else if (s.mode === 'team') {
      if (!compositeOnly) {
        // The lines (areas, targets' crosses) only over the picture: not copied in with the trails every frame.
        const ob = this.frameObjectives(s, objectiveSrc, null, 0);
        this.objectiveTop = this.objectiveXray(ob.data, 0, ob.count, OBJECTIVE_LINES);
        this.objectiveTopTris = this.objectiveDraw.top;
      }
    } else if (!compositeOnly || !this.objectiveTop) {
      const ob = this.frameObjectives(s, objectiveSrc, null, 0);
      this.objectiveTop = ob.data && ob.count ? { data: ob.data, count: ob.count } : null;
      this.objectiveTopTris = this.objectiveDraw.top;
    }

    let sceneTris: Float32Array | null = null;
    let sceneTriVertCount = 0;
    if (!raceBuilt && s.mode === 'team' && this.figureTris && this.figureTris.count > 0) {
      sceneTris = this.figureTris.data;
      sceneTriVertCount = this.figureTris.count;
    }
    // Where the units out of sight were last seen ("Last known") and which places are no recorded ones, after everything else on the triangles.
    if (!compositeOnly && !raceBuilt && s.mode === 'team' && this.dataset && s.team.figures && !s.team.showRawSamples && (s.team.fogMode === 'lastKnown' || workedOutRows(this.dataset))) {
      if (s.team.fogMode === 'lastKnown') this.drawLastKnown(s, this.dataset);
      if (workedOutRows(this.dataset)) this.drawWorkedOut(s, this.dataset);
      if (this.figureTris && this.figureTris.count > 0) {
        sceneTris = this.figureTris.data;
        sceneTriVertCount = this.figureTris.count;
      }
    }
    noteLeftOut('trails', !raceBuilt && s.mode === 'team' ? trailsLeft : 0);
    noteLeftOut('samples', !raceBuilt && s.mode === 'team' && rawSamples ? this.sampleBoxes.left : 0);
    noteLeftOut('views', this.rangeDraw ? this.rangeLayer.uncut : 0);
    noteLeftOut('fires', !raceBuilt && s.mode === 'team' ? this.fireLayer.left : 0);
    noteLeftOut('hitMarks', !raceBuilt && s.mode === 'team' && this.hitMarkLayer.drawn.count ? this.hitMarkLayer.left : 0);
    // The fires and hit marks as each video member's camera sees them: built with the host's camera they grew in a
    // member's picture as the host flew away (user test 2026-12-20, `memberEffects.ts`).
    if (!compositeOnly) this.memberTris = !raceBuilt && s.mode === 'team' ? this.buildMemberEffects(renderer) : null;
    // Above the engine's own time as well: the names over the view (`ui/replay/AbilityOverlay.tsx`) are of the playhead.
    if (!compositeOnly) this.abilityDraw = !raceBuilt && !raceTab && teamDrawn ? this.frameAbilities(s, this.playhead) : null;
    const objGround = !raceBuilt && s.mode === 'team' ? withTeamFloor(objectiveSrc.length ? this.objectiveDraw.ground : null, showAll ? NaN : this.playhead, s.team.session) : null;
    // In the replay every objective mark goes under the units, none over the picture (`FrameParams.objectivesUnder`).
    const objectivesUnder =
      !raceBuilt && s.mode === 'team' && objectiveSrc.length ? { lines: this.objectiveTop?.data ?? null, lineCount: this.objectiveTop?.count ?? 0 } : null;
    // The people walls and floors hide, with them (`peopleThrough.ts`).
    const through = !raceBuilt && !raceTab && s.mode === 'team' && this.peopleShowThrough(s);
    const fr = this.figureReplay;
    const people = through && this.figureBatches && fr.peopleCount ? { data: fr.peopleDrawn, count: fr.peopleCount } : null;
    // The ones the graphics card places, it draws itself; the frame's parameters are made anew each frame.
    const peoplePlaced = through && !!this.gpuTracksParams;
    if (this.gpuTracksParams) this.gpuTracksParams.people = peoplePlaced;
    const underAll = objectivesUnder ?? (people || peoplePlaced ? { lines: null, lineCount: 0 } : null);
    if (raceBuilt) {
      plan = EMPTY_PLAN;
      submitted = 0;
      cubes = null;
      cubeCount = 0;
      trailVerts = raceBuilt.lines.data;
      trailVertCount = raceBuilt.lines.count;
      keptTrails = null;
      sceneTris = raceBuilt.tris.data;
      sceneTriVertCount = raceBuilt.tris.count;
      compositeOnly = !(raceChanged || geometryChanged || cameraMoved || compositeChanged || this.raceCars.busy);
    }

    // What a click on a data point is answered against: the rows this frame
    // draws, by the rules the shader applies to them.
    if (this.dataset && !raceTab && s.mode !== 'team') {
      const [rowLo, rowHi] = candidateRange(heatRows ?? this.dataset, timeLo, timeHi);
      this.drawn = {
        rowLo,
        rowHi,
        filters: activeFilters,
        teamSign,
        useSign: teamSign !== null || split.mode !== 0,
        splitMode: split.mode,
        splitColumn: split.column,
        splitSign: split.sign,
        splitPositive: split.positiveRange,
        splitNegative: split.negativeRange,
        lifetime: lifetimeParams ? { now: lifetimeParams.now, defaultLifetime: lifetimeParams.defaultLifetime } : null,
        cull:
          h.cullNear > 0 || h.cullFar > 0
            ? {
                near: Math.max(0, h.cullNear),
                far: Math.max(0, h.cullFar),
                planar: h.cullPlanar,
                eye: { x: this.camPos[0], y: this.camPos[1], z: this.camPos[2] },
                forward: { x: this.camFwd[0], y: this.camFwd[1], z: this.camFwd[2] },
              }
            : null,
        // A cut that leaves nothing of the heat outside it hides those rows;
        // one that only dims them still draws them.
        clip: hardCut(this.cutNow?.data),
        // The parallel view's cut, by the projection's planes (`orthoCutPlanes`).
        cut: this.camera.projection === 'orthographic' && this.camera.cutOn
          ? {
              near: this.camera.camera.near,
              far: this.camera.camera.far,
              eye: { x: this.camPos[0], y: this.camPos[1], z: this.camPos[2] },
              forward: { x: this.camFwd[0], y: this.camFwd[1], z: this.camFwd[2] },
            }
          : null,
        groundY: h.groundProjected ? groundY : null,
      };
    } else {
      this.drawn = null;
    }
    if (raceTab || s.mode !== 'team') this.pickCubes = null;

    // The tactical display: the match replay only.
    const lookOn = !raceTab && s.mode === 'team' && !!this.dataset && useReplayStore.getState().look.on;
    // Heat tiles for this view: LOD rings about the camera, coarse first (heatTiles/lod.ts).
    let heatTiles: FrameParams['heatTiles'] = null;
    const tileChannels = this.heatTileSource?.info?.channelNames ?? [];
    const teamColors = heatMode === 'heat-teams' && (byGroup || (this.dataset?.teamLabels.length ?? 0) > 0 || (!this.dataset && tileChannels.length > 1));
    // The rate map's overall share from the tiles' root when they are drawn alone (no rows to count sides in).
    let tileShare: number | null = null;
    if (this.heatTileSource && !raceTab && !byGroup) {
      // A split pyramid's channels under the rows' group rules (heatTiles/channels.ts).
      const tileInfo = this.heatTileSource.info;
      const rule = s.split;
      // A difference by another column: the channels of a pyramid split by it, signed as its rows would be.
      const columnSigns =
        heatMode === 'heat-difference' && rule.kind !== 'teams'
          ? columnSplitSigns(
              rule,
              { names: tileChannels, other: !!tileInfo?.otherChannel, splitColumn: tileInfo?.splitColumn, splitRanges: tileInfo?.splitRanges },
              rule.kind === 'categories' ? (this.dataset?.attrs.find((a) => a.name === rule.column)?.categories ?? null) : null,
            )
          : null;
      const rules: ChannelRules = {
        names: tileChannels,
        groups: this.dataset?.teamLabels ?? null,
        mode: heatMode,
        teamSign,
        positive: s.positiveTeams,
        negative: s.negativeTeams,
        visibility: s.teamVisibility,
        // A column split the pyramid is not split by (yet) draws no group difference meanwhile.
        splitMode: rule.kind !== 'teams' && split.mode === 0 ? 1 : split.mode,
        splitScale,
        teamColors,
        other: !!tileInfo?.otherChannel,
        rate: !!rateMap,
        columnSigns,
      };
      this.heatTileSource.setChannelWeights(tileChannelWeights(rules));
      if (rateMap && !this.dataset) {
        const sides = tileSides(rules);
        tileShare = sides ? this.heatTileSource.sideShare(sides) : null;
      }
      const perspective = s.camera.projection === 'perspective';
      const pxPerUnit = this.projArr[5] * height * 0.5;
      // The cells drawn as the rows' sprites (heatTiles/source.ts, `kernel`), the ramp's curve too.
      const d = this.heatTileSource.frame(
        { viewProj: this.viewProjArr, cameraPos: this.camPos, perspective, pxPerUnit, cellPx: 0, maxTiles: 0 },
        {
          radius: h.radius,
          minPx: h.minPixelRadius,
          maxPx: h.maxPixelRadius,
          pxPerUnit,
          perspective,
          centre: h.centerIntensity,
          edge: h.edgeIntensity,
          falloff: h.falloff,
          smoothRamp: h.smoothRamp,
          keepMass: h.zoomInvariant,
          curve: h.useCurve ? this.curveLut : null,
          curveKey: this.curveSig,
        },
      );
      if (d) {
        // A count is that many rows' sprites, every frame whole: a row's weight when all are drawn.
        d.scale = this.frameGain;
        // Heat laid on the ground (`groundProjected`): the rows draw at one height, the tiles too.
        if (h.groundProjected) d.sv = 0;
        // The rate map's sums, when the tiles carry them (a pyramid split by group); else no tiles in its target.
        d.rate = !!rateMap && !!d.weights?.rate;
        d.hole = tileHole;
        d.holeWeight = 1 - rowFade;
        heatTiles = d;
        // Tiles alone (no rows): exposed from them once their first view is drawn, as a load is.
        // Once a pick (`meterId`): a time window's pyramid keeps the exposure, the follower adapts it at rest.
        if (!this.dataset && d.tiles.length > 0 && this.heatTileMetered !== this.heatTileSource.meterId && this.heatTileSource.info?.complete) {
          this.heatTileMetered = this.heatTileSource.meterId;
          this.autoExposePending = AUTO_EXPOSE_AFTER_FRAMES;
        }
      }
    }
    let worldHeat: WorldHeatDraw | null = null;
    if (worldKind && this.dataset) {
      const lineHeat = worldLines;
      // Bars stand on a field of their own grain (`barWidth`): the heat's radius sets the spots, the paint and the
      // cloud, never a bar's width or height (user test 2026-12-12, H1).
      const wr = worldRadiusFor(worldKind, h);
      // A renderer that stamps every row (WebGL2) takes fewer a frame.
      const worldRowsHint = (renderer as { worldHeatRowsPerFrame?: (g: WorldGrid, radius: number, lines: boolean) => number }).worldHeatRowsPerFrame;
      let barsMaxNow = BARS_MAX;
      const wf = this.worldFrames.frame(
        {
          kind: worldKind,
          projectDown: worldKind === 'surface' && h.projectDown,
          dataset: this.dataset,
          clip: s.level?.kind === 'model' ? s.level.bounds : null,
          radius: wr,
          kernel: { centre: h.centerIntensity, edge: h.edgeIntensity, falloff: h.falloff, smooth: h.smoothRamp, curve: h.useCurve ? this.curveLut : null },
          kernelKey: [h.centerIntensity, h.edgeIntensity, h.falloff, h.smoothRamp ? 1 : 0, h.useCurve ? curveSig : ''].join(':'),
          channels: teamColors || rateMap ? 4 : 1,
          stamp: worldStamp,
          // Everything the grid's rows and their weights depend on, as `geometrySig` but nothing of the view.
          sig: [
            heatMode,
            lineHeat ? `lines:${this.linesKey}` : '',
            (renderer as { dataGeneration?: number }).dataGeneration ?? 0,
            this.frameGain,
            h.groundProjected ? `ground:${groundY}` : '',
            signKey(teamSign),
            `${split.mode}:${split.column ?? ''}:${signKey(split.sign)}:${split.positiveRange.join(',')}:${split.negativeRange.join(',')}`,
            splitScale.join(','),
            weight ? `${weight.column}:${weight.scale}` : '',
            showAll ? 'all' : 'play',
            useLifetime ? 'life' : tl.window,
            drawnFilterKey,
            volumeDraw ? volumeDraw.key : '',
            this.directions.sig(),
            teamColors ? `team:${this.teamPalette.neutral}:${this.teamPalette.slices}:${signKey(teamSlots)}` : '',
            rateMap ? 'rate' : '',
          ].join('|'),
          windowKey: `${windowSig}|${lifetimeParams ? lifetimeParams.now : ''}|${lineTrail ? lineTrail.now : ''}`,
          cut: this.cutNow?.data,
          rowLo: rowRange[0],
          rowHi: rowRange[1],
          growing,
          now,
          weight: this.frameGain,
          budgetBytes: worldBudget((renderer as { gpuBudgetBytes?: number }).gpuBudgetBytes ?? 0, renderer.gpuBytesUsed),
          limits: (renderer as unknown as { worldHeatLimits: { maxBinding: number; max3D: number } }).worldHeatLimits,
          rowsPerFrame: worldRowsHint ? (g) => worldRowsHint.call(renderer, g, wr, lineHeat) : undefined,
          // No new build while the last is folded: it would zero the sums the fold still reads (`PlannerInput.hold`).
          folding: !!(renderer as { worldHeatFolding?: boolean }).worldHeatFolding,
          maxBars: (barsMaxNow = this.barsMax()),
          volume: {
            opacity: Math.max(0, Math.min(1, h.volumeOpacity)),
            band: h.volumeBand.on ? [Math.min(h.volumeBand.lo, h.volumeBand.hi), Math.max(h.volumeBand.lo, h.volumeBand.hi)] : null,
          },
          // Bars (render/worldBars.ts): each stands where its heat is; the shape and the height are the user's.
          bars: { style: h.barStyle, height: h.barHeight, sharpness: h.barSharpness, ground: null, log: h.barHeightScale === 'log', glowFrom: h.barGlowFrom, glow: h.barGlow },
        },
        (lo, hi) => planFrame({ rowLo: lo, rowHi: hi, splatsPerFrame: hi - lo, frameIndex: 0, maxBlocks: renderer.maxPlanBlocks }).plan,
      );
      worldHeat = { ...wf.draw, sprites: worldSprites, fade: worldFade, rate: !!rateMap };
      // Bars: the heat of a bar of one row, the log height's foot (worldBars.ts barHeightOf), and the tallest's
      // height from the action's size rather than the grid's (`BarsLook.span`).
      let barsWidth: number | undefined;
      if (worldHeat.bars) {
        const lay = barLayout(wf.draw.grid, wf.draw.radius, barsMaxNow, h.barStyle === 'hexagons');
        this.barsOneRow = barOneRow(this.rowMass(h, wf.draw.radius), lay);
        barsWidth = lay.width;
        const box = this.actionBox(this.dataset);
        const span = Math.max(box.maxX - box.minX, box.maxZ - box.minZ);
        worldHeat.bars = { ...worldHeat.bars, oneRow: this.barsOneRow, span: Number.isFinite(span) && span > 0 ? span : 0, max: barsMaxNow };
      }
      if (worldSprites) {
        this.invalidate(1);
        compositeOnly = false;
      }
      // The grid is built a slice of rows a frame and folded a few layers a frame: frames keep coming until the
      // new field is shown, and its first is metered once it is.
      const r = renderer as { worldHeatFolding?: boolean; worldHeatSwaps?: number };
      const busy = wf.busy || wf.changed || !!r.worldHeatFolding;
      if (busy) {
        this.invalidate(1);
        compositeOnly = false;
      }
      this.worldBusy = busy || worldSprites;
      if (wf.firstReady) this.worldMeterAt = (r.worldHeatSwaps ?? 0) + 1;
      // Metered once the field is shown alone: during the first one's fade the target still holds the sprites,
      // and a meter caught part-way exposed for a mix of the two (how far along depended on the frame timing).
      if (this.worldMeterAt > 0 && !worldSprites && (r.worldHeatSwaps ?? 0) >= this.worldMeterAt) {
        this.worldMeterAt = 0;
        this.meterSoon();
        // The field shown is whole: metered from this frame, not eight on, or the new bars are seen on the old scale.
        if (this.autoExposePending > 0) this.autoExposePending = 1;
      }
      this.live.worldHeat = {
        kind: worldKind,
        cells: wf.draw.grid.nx * wf.draw.grid.ny * wf.draw.grid.nz,
        ready: wf.draw.ready && !r.worldHeatFolding && (r.worldHeatSwaps ?? 1) > 0,
        rows: wf.draw.plan.reduce((a, p) => a + p.blockCount * SAMPLE_BLOCK, 0),
        cell: wf.draw.grid.cell,
        radius: wr,
        barWidth: barsWidth,
      };
    } else if (worldKind && bricksAsked && this.heatBrickSource) {
      const r = renderer as { worldHeatFolding?: boolean; worldHeatSwaps?: number; worldHeatUploaded?: number; worldHeatUploading?: boolean };
      const bf = this.brickFrames.frame(this.heatBrickSource, {
        radius: h.radius,
        kernel: { centre: h.centerIntensity, edge: h.edgeIntensity, falloff: h.falloff, smooth: h.smoothRamp, curve: h.useCurve ? this.curveLut : null },
        kernelKey: [h.centerIntensity, h.edgeIntensity, h.falloff, h.smoothRamp ? 1 : 0, h.useCurve ? curveSig : ''].join(':'),
        weight: this.frameGain,
        sumScale: WORLD_SCALE,
        budgetBytes: worldBudget((renderer as { gpuBudgetBytes?: number }).gpuBudgetBytes ?? 0, renderer.gpuBytesUsed),
        limits: (renderer as unknown as { worldHeatLimits: { maxBinding: number; max3D: number } }).worldHeatLimits,
        cameraPos: this.camPos,
        now,
        idsOnly: !!(renderer as { worldHeatLaysBricks?: boolean }).worldHeatLaysBricks,
        volume: {
          opacity: Math.max(0, Math.min(1, h.volumeOpacity)),
          band: h.volumeBand.on ? [Math.min(h.volumeBand.lo, h.volumeBand.hi), Math.max(h.volumeBand.lo, h.volumeBand.hi)] : null,
        },
      });
      if (bf) {
        worldHeat = { ...bf.draw, cut: this.cutNow?.data, sprites: worldSprites, fade: worldFade };
        const up = bf.draw.upload;
        // Written whole: the copy here goes (the GPU has it).
        if (up && (r.worldHeatUploaded ?? 0) === up.version) this.heatBrickSource.uploaded(up.version);
        const busy = bf.busy || !!r.worldHeatUploading || !!r.worldHeatFolding || (!!up && (r.worldHeatUploaded ?? 0) !== up.version);
        if (busy || worldSprites) {
          this.invalidate(1);
          compositeOnly = false;
        }
        this.worldBusy = busy || worldSprites;
        // The first whole field of an octree and grid: the exposure metered once it is shown alone.
        const meterKey = `${this.heatBrickSource.info?.key}|${bf.draw.gridKey}`;
        // Metered once it is shown alone (the tiles under it faded out), as the rows' first field is.
        if (!busy && !worldSprites && up && this.brickMetered !== meterKey && !snapshot().heat.exposureLocked) {
          this.brickMetered = meterKey;
          this.autoExposePending = AUTO_EXPOSE_AFTER_FRAMES;
          this.autoExposeWaited = 0;
          this.meterRetries = 0;
        }
        const g = bf.draw.grid;
        this.live.worldHeat = { kind: 'volume', cells: g.nx * g.ny * g.nz, ready: !busy && !!(renderer as { worldHeatShown?: boolean }).worldHeatShown, rows: bf.rows, bricks: bf.bricks, brickKey: this.heatBrickSource.info?.key, settled: !busy };
      } else {
        this.live.worldHeat = null;
        this.worldBusy = true;
        this.invalidate(1);
      }
    } else {
      this.live.worldHeat = null;
      // Asked for but its pipelines still compiling: not converged either.
      this.worldBusy = worldAsked !== null;
    }
    const params: FrameParams = {
      worldHeat,
      viewProj: this.viewProjArr,
      viewProjRel: this.viewProjRelArr,
      origin: this.originArr,
      view: this.viewArr,
      proj: this.projArr,
      clockProj: this.clockProjArr,
      cameraPos: this.camPos,
      cameraPose: this.camPose,
      cameraForward: this.camFwd,
      perspective: s.camera.projection === 'perspective',
      width,
      height,
      heatScale: effectiveHeatScale,
      // The race tab draws no heat: box-replay mode is the one that skips it.
      mode: raceTab ? 'team' : heatMode,
      lineHeat: !raceTab && s.mode === 'heat-lines' && this.routes !== null,
      lineTrail,
      heat: {
        radius: h.radius,
        centerIntensity: h.centerIntensity,
        edgeIntensity: h.edgeIntensity,
        falloff: h.falloff,
        saturation,
        floor: Math.max(0, Math.min(1, h.floor)),
        minPixelRadius: h.minPixelRadius,
        maxPixelRadius: h.maxPixelRadius,
        zoomInvariant: h.zoomInvariant,
        groundProjected: h.groundProjected,
        groundY,
        signed: heatMode === 'heat-difference' || !!weight?.signed,
        teamColors,
        rate: rateMap
          ? {
              overall: tileShare ?? overallShare(this.sideCounts.positive, this.sideCounts.negative),
              prior: Math.max(0, h.ratePrior),
              minSamples: Math.max(0, h.rateMinSamples),
              span: Math.min(1, Math.max(0.01, h.rateSpan)),
            }
          : null,
        // Every group, including the hidden ones. See HeatUniforms.teamCount. By group: the Compare window's groups,
        // none of them "unassigned", in the groups' palette.
        teamCount: byGroup ? Math.max(1, groupCount) : Math.max(1, this.dataset?.teamLabels.length ?? 1),
        teamNeutral: byGroup ? -1 : this.teamPalette.neutral,
        teamSlices: byGroup ? teamHueCount(groupCount) : this.teamPalette.slices,
        ...(byGroup ? { teamPalette: teamPaletteIndex(groupPaletteId()) } : {}),
        teamBoost: Math.max(0, h.teamBoost),
        smoothRamp: h.smoothRamp,
        useCurve: h.useCurve,
        response: HEAT_RESPONSE_CODE[h.response] ?? 0,
        cullNear: Math.max(0, h.cullNear),
        cullFar: Math.max(0, h.cullFar),
        cullPlanar: h.cullPlanar,
        cullGeometry: h.cullGeometry,
        // Meaningless with the data flattened onto one plane: every point would
        // then sit exactly on the ground it is being tested against.
        occlusion: h.groundProjected ? 0 : occlusionStrength(h.occlusion),
        occlusionFloor: h.groundProjected ? 0 : occlusionFloor(h.occlusion),
        occludedExtra: OCCLUDED_EXTRA_WALL,
        // Flattening puts every point on the plane it would be tested against,
        // so there is nothing behind the ground any more. A level with no
        // geometry has no ground either.
        hideBehindGround:
          h.hideBehindGround && !h.groundProjected && Boolean(s.level) && !this.underNow,
      },
      plan,
      candidateRows,
      submittedSprites: submitted,
      // Rows fading in for (or out to) the tiles weigh their share.
      sampleWeight: sampleWeight * rowFade,
      accumMode,
      compositeOnly,
      blendAlpha,
      heatGain: this.frameGain,
      heatTiles,
      spriteTexels: this.spriteTexels,
      accumFrames: this.accumFrames,
      timeLo,
      timeHi,
      lifetime: lifetimeParams,
      teamSign,
      // A column split supplies the sign itself, so it does not need a group
      // column to exist — which is the point: comparing two files works on data
      // with no teams at all, where it is this split that makes the mode
      // available (`splitHasTwoSides`).
      useTeamSign: teamSign !== null || split.mode !== 0,
      splitMode: split.mode,
      splitColumn: split.column,
      splitSign: teamSlots ?? split.sign,
      splitPositive: split.positiveRange,
      splitNegative: split.negativeRange,
      splitScale,
      weightColumn: weight?.column ?? null,
      weightScale: weight?.scale ?? 1,
      filters: activeFilters,
      cubes,
      cubeCount,
      sampleBoxes: this.sampleBoxes,
      cubeSize: s.team.cubeSize,
      showLookDirection: s.team.showLookDirection,
      lookLength: s.team.lookLength,
      colorLut: this.lut,
      colorLutDirty: lutDirty,
      curveLut: this.curveLut,
      curveLutDirty: curveDirty,
      // Not over a world backdrop: the grid and the axes lie at height 0, which
      // is sea level there, and drawn on the sea they fight it for depth far
      // off and show as dashed lines across the water.
      // The tactical display draws its own grid on the ground; the line grid would only glow as stripes under it.
      // The vehicle stage has a floor only under a vehicle: with none, the grid seen edge-on is just stripes.
      showGrid: !lookOn && s.showGrid && (vehicleTab ? this.vehicleStage.box !== null : !onEarth(s.level)),
      showAxes: !lookOn && s.showAxes && !vehicleTab && !onEarth(s.level),
      gridSpacing,
      gridExtent,
      trailVerts,
      trailVertCount,
      keptTrails,
      sceneTris,
      sceneTriVertCount,
      sceneStatic: raceBuilt?.fixed ?? null,
      // The vehicle tab's surface and marks: meshes the GPU keeps, a frame hands on their instances only (`vehicle/stage.ts`).
      figureBatches: boardTab ? this.boardFigures() : vehicleTab ? this.vehicleStage.frameBatches(this.originArr) : raceBuilt ? this.raceCarBatches : s.mode === 'team' ? this.figureBatches : null,
      memberFigures: !boardTab && !raceBuilt && s.mode === 'team' ? this.memberFigures : null,
      memberTris: !boardTab && !raceBuilt && s.mode === 'team' ? this.memberTris : null,
      gpuTracks: !raceBuilt && s.mode === 'team' ? this.gpuTracksParams : null,
      symbols: !raceBuilt && s.mode === 'team' && s.team.figures ? this.symbolParams(s) : null,
      overlayVerts,
      overlayVertCount,
      topVerts: this.directions.top(objectivesUnder ? null : this.objectiveTop)?.data ?? null,
      topVertCount: this.directions.top(objectivesUnder ? null : this.objectiveTop)?.count ?? 0,
      topStatic: this.staticTop(),
      topTris: this.objectiveTopTris?.data ?? null,
      groundTris: objGround?.data ?? null,
      spawnMarks: spawnDraw,
      abilityFx: this.abilityDraw,
      objectiveZones:
        (!raceBuilt || boardTab) && objectiveSrc.length && this.objectiveDraw.zones
          ? { ...this.objectiveDraw.zones, ground: s.mode === 'team', xray: s.mode === 'team' ? this.throughWalls() : 1 }
          : null,
      groundTriCount: objGround?.count ?? 0,
      objectivesUnder: underAll,
      people,
      topTriCount: this.objectiveTopTris?.count ?? 0,
      direction,
      level: vehicleTab ? null : this.underGround(lookOn ? tacticalLevel(buildLevelDraw(s.level, this.levelDrawBias(), this.levelFocalPx(s))) : this.levelNow(buildLevelDraw(s.level, this.levelDrawBias(), this.levelFocalPx(s)))),
      terrain: vehicleTab ? null : this.terrainFrame(s.level),
      post: lookOn ? this.lookPost(s) : null,
      // Auto-focus uses whatever the view was last framed on, which is the only
      // distance the camera can honestly claim to be looking at.
      dof:
        s.camera.dof.enabled && s.camera.dof.maxBlur > 0
          ? {
              focus: s.camera.dof.autoFocus
                ? this.camera.focusDistance
                : Math.max(1e-3, s.camera.dof.focusDistance),
              aperture: Math.max(1e-3, s.camera.dof.aperture),
              maxBlur: s.camera.dof.maxBlur,
            }
          : null,
      // The projection's own: a parallel view's reaches behind the camera
      // (`orthoBack`), and the cut moves both (`orthoCutPlanes`).
      near: this.camera.camera.near,
      far: this.camera.camera.far,
      cut: this.cutNow,
      followCut: this.followCutNow(),
      figureCut: this.figureCutNow(),
      volumes: volumeDraw,
      // Where the volumes cut the level: in every mode, the race tab aside.
      volumeContours: raceTab ? null : volumeContourDraw(useVolumeStore.getState().volumes, this.volumeLayout()),
      ranges: !raceBuilt && !raceTab && s.mode === 'team' && !gpuStore ? this.rangeDraw : null,
    };

    renderer.render(params);
    // Long trails are filled backwards over some frames (`keptTrails.ts`): the next one goes on.
    if (keptTrails?.filling) this.invalidate(1);
    if (this.sampleBoxes.filling) this.invalidate(1);
    // Views of the engagement ranges still to take: more frames until they are.
    if (renderer.rangesPending && params.ranges) this.forceRenderFrames = Math.max(this.forceRenderFrames, 1);
    // The native viewport reads and uploads the tiles itself: drawn again until it has them all
    // (a still view would otherwise hold the first frame's, drawn before they were in).
    if (heatTiles && (heatTiles.uploadsPending || ((renderer as { tilesPending?: boolean }).tilesPending ?? false))) {
      this.heatTileSeq++;
      this.forceRenderFrames = Math.max(this.forceRenderFrames, 1);
    }
    this.frameIndex++;
    // A getter on the renderer; the atlas and the tiles' edges arrive between
    // uploads, so it is read every frame rather than at them.
    this.live.levelBytes = renderer.levelBytes;
    this.live.worldBytes = (renderer as { worldHeatBytes?: number }).worldHeatBytes ?? 0;
    this.live.heatBytes = (renderer as { heatBytes?: number }).heatBytes ?? 0;
    this.live.heatList = (renderer as { heatList?: { rows: number; max: number; rounds: number } | null }).heatList ?? null;
    this.live.heatSums = (renderer as { heatSums?: import('./native/nativeRenderer').HeatSums | null }).heatSums ?? null;
    this.live.heatLineSums = (renderer as { heatLineSums?: import('./native/nativeRenderer').HeatSums | null }).heatLineSums ?? null;
    this.lastFrameDrew = !compositeOnly && plan.length > 0;
    this.live.frames = this.frameIndex;

    // Auto-expose once the field has had a few frames to build. Counted in
    // rendered frames rather than on a timer so it cannot fire against an empty
    // buffer on a slow machine — and counted on *every* frame, because a dataset
    // small enough to draw in one pass converges immediately and would otherwise
    // never reach the threshold at all.
    // Not while the dataset is still arriving: a field of part of it would be
    // exposed too bright for the whole.
    // Tiles alone: not while the native viewport is still reading the view's tiles (a field of a
    // few of them would expose far too bright).
    const tilesWaiting = !this.dataset && ((renderer as { tilesPending?: boolean }).tilesPending ?? false);
    const dataPending = ((renderer as { dataPending?: boolean }).dataPending ?? false) || tilesWaiting;
    // Nor while paint, cloud or bars still show the field before (or the spots fading out): switching to the bars was
    // metered on what stood there first and again on the bars, and the scale went up and down.
    const fieldComing = worldAsked !== null && !!this.dataset && !tl.playing && (!worldKind || this.worldBusy || this.worldMeterAt > 0) && this.autoExposeWaited < FOLLOW_WAIT_FRAMES;
    if (fieldComing && this.autoExposePending > 0) this.autoExposeWaited++;
    else if (this.autoExposePending > 0 && (this.dataset || this.heatTileSource || this.heatBrickSource) && !dataPending) {
      // Metered once the field holds every row it is going to (the frames a plan takes, the sprite
      // cap's included), or a second past that at most (a playing window never settles): a field
      // of part of the rows was metered at whatever share the cap had reached by then, so the same
      // load exposed 8 % apart on two GPUs, and the web drifted 1 % from load to load.
      const whole = this.accumFrames >= convergeFrames || this.autoExposeWaited >= AUTO_EXPOSE_WAIT_FRAMES;
      if (this.autoExposePending > 1 || whole) this.autoExposePending--;
      else this.autoExposeWaited++;
      if (this.autoExposePending === 0) {
        this.autoExposeWaited = 0;
        void this.autoExpose();
      }
    }
    // Following the view: meter again once the camera has come to rest, and
    // glide to the result. Heat modes only - the box replay has no field.
    const follow = !raceTab && s.mode !== 'team' && !!this.dataset && h.followExposure && !h.exposureLocked;
    // And once the rows it counts have grown or shrunk past the dead band: another time window, a match played on.
    // Spots add up as their area: wider ones are more heat too (paint, cloud and bars meter a new radius themselves).
    const amount = (rowRange[1] - rowRange[0]) * (worldKind ? 1 : h.radius * h.radius);
    const due = this.follower.frame(cameraMoved, follow, amount);
    if (cameraMoved || !follow) this.followDue = null;
    if (due !== null) {
      this.followDue = due;
      this.followWaited = 0;
    }
    // As the first meter: once the field at rest holds every row, or a second on at most (a field
    // of part of them metered differently per GPU - the directions case 6027 on the web, 4805 natively).
    if (this.followDue !== null && !this.followMetering && this.autoExposePending === 0) {
      // Paint, cloud and bars: the field of the rows asked for, not the one shown until it is built. While time
      // plays there is always a next one under way; the one shown is a moment old and whole.
      const built = tl.playing || (!this.worldBusy && (worldAsked === null || !!worldKind));
      if ((this.accumFrames >= convergeFrames && built) || this.followWaited++ >= FOLLOW_WAIT_FRAMES) {
        const g = this.followDue;
        this.followDue = null;
        void this.followExposure(g);
      }
    }
    // What the split drew, for the panel: the rows on each side, and chunks left
    // out because the split's column could not be put on the GPU for them.
    if (heatMode === 'heat-difference' && !raceTab && s.mode !== 'team') {
      // Read only after a frame that splatted: a composite-only frame leaves
      // the renderer's count from the last splat and draws no chunks itself.
      if (!compositeOnly) {
        this.splitChunks = {
          skipped: split.mode !== 0 && !split.problem ? (renderer.splitSkippedChunks ?? 0) : 0,
          total: plan.length,
        };
      }
      publishSplitStatus({
        positive: this.sideCounts.positive,
        negative: this.sideCounts.negative,
        exact: this.sideCounts.exact,
        positiveMatches: this.sideCounts.positiveMatches ?? 0,
        negativeMatches: this.sideCounts.negativeMatches ?? 0,
        skippedChunks: this.splitChunks.skipped,
        chunks: this.splitChunks.total,
      });
    }
    // An idle frame did not rebuild the cubes, so report the count still on
    // screen rather than the 0 it computed.
    if (!compositeOnly) this.lastCubeCount = cubeCount;

    this.probeCursor(now);
    this.publish(
      now,
      dtRaw,
      plannedSubmitted,
      candidateRows,
      convergeFrames,
      converged,
      compositeOnly ? this.lastCubeCount : cubeCount,
      splatBudget,
    );
  }

  // ------------------------------------------------------------------ race

  /**
   * Playback ran past an end of `range`: on in the next round where the data has rounds (as the viewer chose,
   * `match/roundPlay.ts`), else around again (`loop`) or stopped there. Returns the range played now.
   */
  private runOut(range: [number, number], back: boolean, loop: boolean): [number, number] {
    const s = useStore.getState();
    const on = runOutOfRound(this.dataset, s.mode, s.team.session, this.playhead, back);
    if (typeof on === 'number') {
      this.playhead = on;
      return playedRange(this.dataset, s.mode, useStore.getState().team.session);
    }
    if (loop && on === undefined) this.playhead = back ? range[1] : range[0];
    else {
      this.playhead = back ? range[0] : range[1];
      useStore.getState().setPlaying(false);
    }
    return range;
  }

  /** Run the replay clock: forward while playing (from the session's clock where one drives), looping or stopping at the end. */
  private advanceRace(race: RaceState, dt: number): void {
    if (!race.replay.playing) return;
    const end = replayLength(race);
    const clocked = this.raceSessionClock?.() ?? null;
    if (clocked !== null && Number.isFinite(clocked)) {
      let t = clocked;
      if (t > end) {
        if (race.replay.loop && end > 0) t %= end;
        else {
          t = end;
          race.patchReplay({ playing: false });
        }
      }
      raceClock.advance(Math.max(0, t));
      return;
    }
    let t = raceClock.time + dt * race.replay.speed;
    if (t > end) {
      if (race.replay.loop) t = 0;
      else {
        t = end;
        race.patchReplay({ playing: false });
      }
    }
    raceClock.advance(t);
  }

  /**
   * Chase the followed car: behind it and above, looking along its heading.
   * Eased, so the camera does not shake with every wobble of the heading.
   */
  private follow(race: RaceState, cars: Map<string, { x: number; y: number; z: number; course: number }>, dt: number): void {
    if (!race.follow) {
      this.chase = null;
      return;
    }
    const car = cars.get(race.follow);
    if (!car) return;
    const back = 2.5 + race.view.carScale * 4;
    const up = 0.9 + race.view.carScale * 1.1;
    // The car as the camera sees it, through the axis mirror.
    const [mx, my, mz] = this.mirror;
    const course = Math.atan2(Math.sin(car.course) * mx, Math.cos(car.course) * mz);
    // The camera looks along -Z at yaw 0: forward = (-sin yaw, -cos yaw).
    const yaw = Math.atan2(-Math.sin(course), -Math.cos(course));
    const target = {
      x: car.x * mx - Math.sin(course) * back,
      y: car.y * my + up,
      z: car.z * mz - Math.cos(course) * back,
      yaw,
    };
    const c = this.chase ?? target;
    const k = 1 - Math.exp(-dt / RACE_CHASE_SECONDS);
    let dyaw = target.yaw - c.yaw;
    while (dyaw > Math.PI) dyaw -= 2 * Math.PI;
    while (dyaw < -Math.PI) dyaw += 2 * Math.PI;
    this.chase = {
      x: c.x + (target.x - c.x) * k,
      y: c.y + (target.y - c.y) * k,
      z: c.z + (target.z - c.z) * k,
      yaw: c.yaw + dyaw * k,
    };
    this.camera.position.set(this.chase.x, this.chase.y, this.chase.z);
    this.camera.yaw = this.chase.yaw;
    this.camera.pitch = -Math.atan2(up, back) * 0.8;
    this.camera.moved = true;
    this.aimAt(car.x, car.y, car.z, Math.max(race.view.carScale, 1), FIGURE_CUT_CLEAR_M.ground / 2);
  }

  /**
   * The match replay's follow camera: an orbit around the followed unit that
   * goes where it goes. Dragging turns the view around it, the wheel and W/S
   * move in and out (`followDistance`), A/D and Q/E orbit. In chase mode the
   * orbit turns with the unit's heading - behind it stays behind it - and in
   * orbit mode it keeps its own direction, as Tacview's two external views.
   *
   * The camera's own yaw and pitch are the orbit angles: what the user turned
   * since the last frame is read off them, and the keyboard's flying off the
   * position it moved to. The unit is taken where it is at this frame's
   * playhead (`followedNow`), on the same curve its figure is drawn from, so it
   * holds still in the view; only the chase heading is eased, over time.
   */
  private sidesKey = '';
  private readonly sides = new Float32Array(64);

  /** The far-off glyphs' settings this frame, and the CPU path's glyphs (`symbols/`). */
  private symbolParams(s: ReturnType<typeof snapshot>): SymbolParams {
    const t = s.team;
    const labels = this.dataset?.teamLabels ?? [];
    const key = `${t.symbolStyle}|${t.mySide}|${t.symbolOthers}|${labels.join('\u0001')}`;
    if (key !== this.sidesKey) {
      sideTable(t.symbolStyle, { mySide: t.mySide, teams: labels.length, others: t.symbolOthers, labels }, this.sides);
      this.sidesKey = key;
    }
    return { style: SYMBOL_STYLE_ID[t.symbolStyle], mode: FAR_MODE_ID[t.farMode], ticks: t.symbolTicks, sides: this.sides, cpu: this.gpuTracksParams ? null : this.figureReplay.glyphs };
  }

  /** A row's far-off domain (`figures/symbolClass.ts`); -1 without a row. */
  private domainOfRow(row: number): number {
    const d = this.dataset;
    if (!d || row < 0) return -1;
    return (this.figureReplay.wordOf(d, row, this.figureReplay.kindOf(d, row)) >>> 16) & 15;
  }

  /** Where the followed unit is in the view's (mirrored) space; null when nothing is followed or it is not live. */
  private followedPoint(s: ReturnType<typeof snapshot>): [number, number, number] | null {
    const follow = useReplayStore.getState().follow;
    if (follow === null || s.mode !== 'team') return null;
    const t = this.liveTracks.find((x) => x.person === follow);
    if (!t) return null;
    const [mx, my, mz] = this.mirror;
    return [t.x * mx, t.y * my, t.z * mz];
  }

  /**
   * The followed unit where it is at this frame's playhead, on the curve the
   * figures are drawn from - the GPU tracks' own evaluation, or the motion model -
   * rather than where the last frame's tracks had it. Following last frame's
   * position put the camera a frame's travel behind the figure, a lag that
   * changed with every frame's length and shook the unit on screen. Its attitude
   * is the last frame's: it turns slowly enough that a frame does not show.
   */
  private followedNow(person: number, s: ReturnType<typeof snapshot>): (typeof this.liveTracks)[number] | undefined {
    const last = this.liveTracks.find((x) => x.person === person);
    const d = this.dataset;
    if (!d) return last;
    const store = this.lastGpuStore;
    if (store && this.gpuTracksParams) {
      const i = store.trackOf[person] ?? -1;
      const pose = this.gpuPose;
      if (i < 0 || !evaluateTrack(store, i, this.playhead, s.timeline.defaultLifetime, pose)) return last;
      const f = pose.f;
      return { person, row: last?.row ?? -1, x: pose.x, y: pose.y, z: pose.z, yaw: Math.atan2(f[0], -f[2]), pitch: Math.asin(Math.max(-1, Math.min(1, f[1]))), q: null };
    }
    const m = s.team.interpolate && last ? MotionModel.of(d, s.team.session) : null;
    if (!m || !last || !m.at(person, this.playhead, s.team.session, this.followSample, matchOfRow(d, last.row))) return last;
    const p = this.followSample;
    return { ...last, x: p.x, y: p.y, z: p.z };
  }

  /** The same as somebody else measured it, for until the level's index is there. */
  floorHint: { d: Dataset; m: number } | null = null;
  private overFloor: { d: Dataset; level: unknown; m: number } | null = null;

  /** How far over the floor this recording's people points lie, m (`personEye.ts`), from those alive now; asked once a recording and level. */
  private peopleOverFloor(units: number): number | null {
    const d = this.dataset;
    if (!d) return null;
    const level = this.inspector.drawnLevel;
    if (this.overFloor?.d === d && this.overFloor.level === level) return this.overFloor.m;
    const people = this.liveTracks.filter((x) => onFoot(d, x.person)).slice(0, 48);
    const m = pointOverFloor(people.length, (i) => {
      const { x, y, z } = people[i];
      const hit = this.inspector.firstSolid(x, y + 0.3 * units, z, x, y - 2.7 * units, z);
      return hit === null ? null : hit * 3 - 0.3;
    });
    if (m !== null) this.overFloor = { d, level, m };
    return m ?? (this.floorHint?.d === d ? this.floorHint.m : null);
  }

  private followTrack(s: ReturnType<typeof snapshot>, dt: number): void {
    const r = useReplayStore.getState();
    const follow = r.follow;
    const c = this.camera;
    const rigMode = r.followMode !== 'chase' && r.followMode !== 'orbit' ? (r.followMode as RigMode) : null;
    this.rigNear = 0;
    // The follow places the camera: a parallel view's drags turn about the unit then, not pan (`FlyCamera.followHeld`).
    c.followHeld = follow !== null && s.mode === 'team';
    // Only the cockpit and fixed views roll the camera; let go, it is level again.
    if ((follow === null || s.mode !== 'team' || !rigMode) && c.roll !== 0) {
      c.roll = 0;
      c.moved = true;
    }
    if (follow === null || s.mode !== 'team') {
      this.followCam = null;
      this.followPull.reset();
      this.followRig.release();
      return;
    }
    const t = this.followedNow(follow, s);
    if (!t) return;
    const parallel = c.projection === 'orthographic';
    const units = this.dataset ? unitsPerMetre(this.dataset) : 1;
    const [mx, my, mz] = this.mirror;
    if (rigMode) {
      this.followCam = null;
      const ax = axesOfTrack(t);
      const m = (v: [number, number, number]): [number, number, number] => [v[0] * mx, v[1] * my, v[2] * mz];
      const tt = r.targetPerson !== null ? this.liveTracks.find((x) => x.person === r.targetPerson && x.person !== follow) : undefined;
      // The eye a little ahead of the unit's middle and above it, as far as its figure is drawn bigger.
      const size = this.figureScaleAt(follow) * units;
      // Somebody on foot looks from eye height, straight over the feet however far the head is down.
      const eyes = (rigMode === 'cockpit' || rigMode === 'padlock') && !(this.dataset && cameraTracks(this.dataset).persons[follow]) && onFoot(this.dataset, follow);
      const lift = eyes ? eyeOverPoint(this.peopleOverFloor(units)) * size : 0;
      const zoom = this.followRig.update(c, {
        mode: rigMode,
        person: follow,
        pos: [t.x * mx, (t.y + lift) * my, t.z * mz],
        fwd: m(ax.fwd),
        up: m(ax.up),
        target: tt ? [tt.x * mx, tt.y * my, tt.z * mz] : null,
        distance: Math.max(1, r.followDistance) * units,
        units,
        eyeAhead: 0,
        eyeUp: eyes ? 0 : 0.5 * size,
        reset: r.viewReset,
      });
      if (rigMode === 'cockpit' || rigMode === 'padlock') this.rigNear = cockpitClip(this.dataset, follow) * size;
      else this.aimAt(t.x, t.y, t.z, size, this.followClearOf(follow));
      if (zoom !== 1) r.setFollowDistance(r.followDistance * zoom);
      return;
    }
    this.followRig.release();
    const target = { x: t.x * mx, y: t.y * my, z: t.z * mz };
    // The unit's heading as a camera yaw: box yaw is a compass heading, forward (sin, 0, -cos) in the world.
    const headYaw = Math.atan2(-Math.sin(t.yaw) * mx, Math.cos(t.yaw) * mz);
    const wrap = (a: number) => {
      while (a > Math.PI) a -= 2 * Math.PI;
      while (a < -Math.PI) a += 2 * Math.PI;
      return a;
    };
    let f = this.followCam;
    if (!f) {
      // Starting: behind and a little above in chase, from where the camera already looks in orbit.
      const rel = r.followMode === 'chase' ? 0 : wrap(c.yaw - headYaw);
      // A parallel view keeps its tilt: following in the isometric view stays isometric, in the top view looks straight down.
      const pitch0 = parallel ? c.pitch : -0.3;
      f = { person: follow, fx: target.x, fy: target.y, fz: target.z, head: headYaw, rel, yaw: headYaw + rel, pitch: pitch0, px: c.position.x, py: c.position.y, pz: c.position.z };
      // Nothing turned yet.
      c.yaw = f.yaw;
      c.pitch = f.pitch;
    }
    // What the user did since the last frame: turned the camera (a drag, the pad) ...
    const dyaw = wrap(c.yaw - f.yaw);
    let pitch = c.pitch;
    // ... or flew it with the keyboard: forward and back zoom, sideways and up and down orbit.
    const mvx = c.position.x - f.px;
    const mvy = c.position.y - f.py;
    const mvz = c.position.z - f.pz;
    let rel = f.rel + dyaw;
    let distance = r.followDistance;
    if (Math.hypot(mvx, mvy, mvz) > 1e-9) {
      const cp = Math.cos(f.pitch);
      const fwd = [-Math.sin(f.yaw) * cp, Math.sin(f.pitch), -Math.cos(f.yaw) * cp];
      const along = mvx * fwd[0] + mvy * fwd[1] + mvz * fwd[2];
      const side = mvx * Math.cos(f.yaw) - mvz * Math.sin(f.yaw);
      const rise = mvy - along * fwd[1];
      const m = Math.hypot(mvx, mvy, mvz);
      if (Math.abs(along) > m * 0.3) distance *= along > 0 ? 0.975 : 1 / 0.975;
      if (Math.abs(side) > m * 0.3) rel -= Math.sign(side) * 0.025;
      // A parallel view's W and S move along the screen's up (`moveOrtho`),
      // which would tilt it here: they size the view about the unit instead.
      if (Math.abs(rise) > m * 0.3) {
        if (parallel) c.zoomOrtho(rise > 0 ? 0.975 : 1 / 0.975);
        else pitch -= Math.sign(rise) * 0.02;
      }
      if (distance !== r.followDistance) r.setFollowDistance(distance);
    }
    // Following tilts no further than nearly straight down - but a parallel view keeps the tilt it has.
    if (!parallel) pitch = Math.max(-1.45, Math.min(1.2, pitch));
    // A new life of the unit somewhere else: no glide across the map to it.
    const jump = f.person !== follow;
    // On the unit itself, which is on its curve at this frame's playhead
    // (`followedNow`): any easing of the position leaves it a speed-dependent
    // distance off the middle of the view. The heading still swings round
    // gently, over a time constant rather than a share of each frame, so how
    // far it swings does not depend on how fast frames come; it turns the
    // view about the unit and never moves it on screen.
    const fx = target.x;
    const fy = target.y;
    const fz = target.z;
    const head = jump ? headYaw : f.head + wrap(headYaw - f.head) * (1 - Math.exp(-dt / CHASE_HEADING_SECONDS));
    const chase = r.followMode === 'chase';
    const yaw = chase ? head + rel : c.yaw;
    if (!chase) rel = wrap(yaw - head);
    const want = Math.max(1, r.followDistance) * units;
    const cp = Math.cos(pitch);
    const ux = Math.sin(yaw) * cp, uy = -Math.sin(pitch), uz = Math.cos(yaw) * cp;
    // In front of a wall between the unit and the camera, gliding (`followPull.ts`); a parallel view is not pulled.
    const scale = this.figureScaleAt(follow) * units;
    // The camera turns about the unit's chest, not its feet (`followPivotM`): pulled in close by a wall it stays
    // behind the shoulder instead of sinking to the knees. Up is the view's up (a view mirrored upside down: -y).
    const pivotUp = parallel ? 0 : followPivotM(this.followShape(follow)) * scale;
    const way = this.followWay;
    way[0] = ux;
    way[1] = uy;
    way[2] = uz;
    const eye = this.followEyeAt;
    const feet = this.followFeet;
    feet[0] = fx;
    feet[1] = fy;
    feet[2] = fz;
    followEye(feet, pivotUp, my, way, want, eye);
    const pivotY = fy + (my < 0 ? -1 : 1) * pivotUp;
    const hit = parallel ? null : this.inspector.firstSolid(fx * mx, pivotY * my, fz * mz, eye[0] * mx, eye[1] * my, eye[2] * mz);
    const back = this.followPull.step(want, clearDistance(hit, want, scale), dt, jump || !this.followCam);
    followEye(feet, pivotUp, my, way, back, eye);
    const px = eye[0];
    const py = eye[1];
    const pz = eye[2];
    c.position.set(px, py, pz);
    c.yaw = yaw;
    c.pitch = pitch;
    c.moved = true;
    this.followCam = { person: follow, fx, fy, fz, head, rel, yaw, pitch, px, py, pz };
    this.aimAt(t.x, t.y, t.z, this.figureScaleAt(follow) * units, this.followClearOf(follow));
  }

  /** The unit the camera follows this frame, where it stands in the level's (unmirrored) space and how big, in data units a metre (`followCut.ts`). */
  private aimAt(x: number, y: number, z: number, size: number, clearM: number): void {
    this.followAim[0] = x;
    this.followAim[1] = y;
    this.followAim[2] = z;
    this.followAimSize = size;
    this.followClear = clearM * size;
  }

  /** How far the figures' cut stays clear of the unit followed, metres at true size: its own size by its shape. */
  private followClearOf(person: number): number {
    return FIGURE_CUT_CLEAR_M[this.followShape(person)] ?? FIGURE_CUT_CLEAR_M.ground;
  }

  private shapeOf = { person: -1, dataset: null as Dataset | null, shape: 'ground' as string };
  /** The unit's shape (person, ground, jet...) for the follow camera, kept while it stays the same unit; asked again until the units are worked out. */
  private followShape(person: number): string {
    const d = this.dataset;
    const c = this.shapeOf;
    if (c.person === person && c.dataset === d) return c.shape;
    const index = d ? unitsSoon(d) : null;
    if (!d || !index) return 'ground';
    const u = index.units[index.personUnit[person]];
    c.person = person;
    c.dataset = d;
    c.shape = u ? unitShape(d, u) : 'ground';
    return c.shape;
  }

  /** The figures' cut this frame (`FrameParams.figureCut`): none while nobody is followed or in a parallel view. */
  private figureCutNow(): Float32Array | null {
    if (!(this.followAimSize > 0) || this.camera.projection === 'orthographic') return null;
    return figureCutFor(this.camPos, this.followAim, this.followAimSize, this.followClear, this.figureCutLanes, this.mirror[1], this.openingHalf(), this.openingShare);
  }

  /** Half the picture's height: in a parallel view data units, else the tangent of half its angle. */
  private openingHalf(): number {
    return this.camera.projection === 'orthographic' ? this.camera.orthoHeight * 0.5 : Math.tan((useStore.getState().camera.fov * Math.PI) / 360);
  }

  /** The size the opening has by itself this frame, a share of the picture's height. */
  private ownOpeningNow(): number {
    return ownOpening(this.followAimSize, this.camera.projection === 'orthographic', this.camPos, this.followAim, this.mirror[1], this.followClear, this.openingHalf());
  }

  /** How wide the walls open before the unit followed, a share of the picture's height; null while no camera follows one from outside. */
  openingNow(): number | null {
    return this.followAimSize > 0 ? (useReplayStore.getState().seeThrough ?? this.ownOpeningNow()) : null;
  }

  /** The follow cut this frame (`FrameParams.followCut`): from the camera to the unit followed; null while nobody is, or the viewer leaves the level whole. */
  private followCutNow(): Float32Array | null {
    if (!(this.followAimSize > 0)) {
      this.opening.rest();
      return null;
    }
    this.openingShare = this.opening.step(useReplayStore.getState().seeThrough, this.ownOpeningNow(), performance.now());
    if (this.opening.moving) this.forceRenderFrames = Math.max(this.forceRenderFrames, 1);
    return frameFollowCut(this.followAimSize, this.camera.projection === 'orthographic', this.camPos, this.followAim, this.mirror[1], this.followCutLanes, this.followClear, this.openingHalf(), this.openingShare);
  }

  /** The scene's scale for the tactical display: the level's bounds where it has a model, else the data's. */
  private lookScene(s: ReturnType<typeof snapshot>): { extent: number; heightRange: number; floor: number; unitsPerMetre: number } {
    const b = s.level?.kind === 'model' ? s.level.bounds : (this.dataset?.bounds ?? null);
    const upm = this.dataset ? unitsPerMetre(this.dataset) : 1;
    if (!b) return { extent: 1000 * upm, heightRange: 100 * upm, floor: 0, unitsPerMetre: upm };
    return { extent: Math.max(b.maxX - b.minX, b.maxZ - b.minZ), heightRange: b.maxY - b.minY, floor: b.minY, unitsPerMetre: upm };
  }

  private lookPost(s: ReturnType<typeof snapshot>): PostDraw {
    const now = performance.now();
    return postDrawFor(useReplayStore.getState().look, this.lookScene(s), now / 1000, 1 - (now - this.lookCutAt) / 450);
  }

  private lookLines(d: Dataset, look: TacticalLook, base: Float32Array | null, baseCount: number): { data: Float32Array; count: number } {
    if (this.airOf?.d !== d) {
      const index = unitsOf(d);
      const air = new Uint8Array(index.personUnit.length);
      for (let p = 0; p < air.length; p++) {
        const u = index.units[index.personUnit[p]];
        air[p] = u && unitCategory(d, u) === 'air' ? 1 : 0;
      }
      this.airOf = { d, air };
    }
    const air = this.airOf.air;
    const cam = this.camera.position;
    const [mx, my, mz] = this.mirror;
    const cubes = this.pickCubes;
    const follow = useReplayStore.getState().follow;
    const tracks: LookTrack[] = [];
    let followed: LookTrack | null = null;
    this.liveTracks.forEach((t, i) => {
      const c = i * CUBE_STRIDE;
      const tr: LookTrack = {
        x: t.x,
        y: t.y,
        z: t.z,
        colour: cubes ? cubes.data.subarray(c + 3, c + 6) : [0.8, 0.8, 0.8],
        air: air[t.person] === 1,
        near: (t.x * mx - cam.x) ** 2 + (t.y * my - cam.y) ** 2 + (t.z * mz - cam.z) ** 2,
      };
      tracks.push(tr);
      if (t.person === follow) followed = tr;
    });
    const sc = this.lookScene(snapshot());
    // Without a model level the data's floor; a level's lowest point otherwise.
    const floor = this.dataset ? this.dataset.bounds.minY : sc.floor;
    return tacticalLines(tracks, followed, { floor, extent: sc.extent, unitsPerMetre: sc.unitsPerMetre, rings: look.rings, ladders: look.ladders, quality: look.quality, tint: LOOK_TINT[look.colour] }, base, baseCount, this.lookBuf);
  }

  /** Put the camera at a point of the data looking at another: the director's flyby, which holds the camera still while the unit passes. */
  placeCamera(from: { x: number; y: number; z: number }, at: { x: number; y: number; z: number }): void {
    const [mx, my, mz] = this.mirror;
    const c = this.camera;
    const px = from.x * mx, py = from.y * my, pz = from.z * mz;
    const dx = at.x * mx - px, dy = at.y * my - py, dz = at.z * mz - pz;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-9) return;
    c.position.set(px, py, pz);
    // Forward is (-sin yaw cos pitch, sin pitch, -cos yaw cos pitch), as the follow camera has it.
    c.yaw = Math.atan2(-dx, -dz);
    c.pitch = Math.asin(Math.max(-1, Math.min(1, dy / len)));
    c.moved = true;
  }

  /** Bring a spot of the track into view: a ball of `radius` around it, keeping the view direction. */
  frameAround(x: number, y: number, z: number, radius: number): void {
    const b = { minX: x - radius, minY: y - radius, minZ: z - radius, maxX: x + radius, maxY: y + radius, maxZ: z + radius };
    this.camera.frame(this.toDisplay(b), snapshot().camera.fov, true, this.leftInset());
  }

  /**
   * The camera's yaw, pitch and roll (radians) of the picture on screen with this frame, for page
   * layers drawn by angle (the cockpit's pitch ladder): the native viewport's shown picture, as
   * `project`, else the camera's own.
   */
  displayPose(): { yaw: number; pitch: number; roll: number } {
    const p = this.renderer?.displayPose;
    if (p) return { yaw: p[0], pitch: p[1], roll: p[2] };
    return { yaw: this.camera.yaw, pitch: this.camera.pitch, roll: this.camera.roll };
  }

  /** Where a world point lands on the canvas, in CSS pixels; null behind the camera. */
  project(x: number, y: number, z: number): { x: number; y: number } | null {
    const out = { x: 0, y: 0 };
    return this.projectTo(x, y, z, out) ? out : null;
  }

  /**
   * `project` into `out` (false where it is behind the camera or cut away): nothing made a call, for
   * thousands of points a frame (the labels). `size`: the view's CSS size, when the caller has it.
   */
  projectTo(x: number, y: number, z: number, out: { x: number; y: number }, size?: readonly [number, number]): boolean {
    // By the camera of the picture on screen with this frame: the native viewport shows its pictures
    // in step with the page, a frame or more after the camera moved (`displayViewProj`). The depth
    // remap of reverse-Z changes only the depth row, which this does not read.
    const e = this.renderer?.displayViewProj ?? this.viewProj.elements;
    const cx = e[0] * x + e[4] * y + e[8] * z + e[12];
    const cy = e[1] * x + e[5] * y + e[9] * z + e[13];
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];
    if (w <= 1e-6) return false;
    if (this.cutAway(x, y, z)) return false;
    const [cssW, cssH] = size ?? this.cssSize();
    out.x = (cx / w * 0.5 + 0.5) * cssW;
    out.y = (1 - (cy / w * 0.5 + 0.5)) * cssH;
    return true;
  }

  // ------------------------------------------------------------------ helpers

  private publish(
    now: number,
    dtRaw: number,
    splats: number,
    candidates: number,
    convergeFrames: number,
    converged: boolean,
    cubes: number,
    budget: number,
  ): void {
    this.fpsAccum += dtRaw;
    this.fpsFrames++;
    // The quality switch reads the frame this measured (ui/motion.ts).
    noteFrame(dtRaw * 1000, now);
    const live = this.live;
    live.playhead = this.playhead;
    live.playheadAt = this.playheadAt;
    live.frameMs = this.smoothedFrameMs;
    live.splats = splats;
    live.candidates = candidates;
    live.accumFrames = this.accumFrames;
    live.convergeFrames = convergeFrames;
    // Surface and volume heat still building or folding a field is not converged either.
    live.converged = converged && !this.worldBusy;
    live.cubes = cubes;
    live.budget = Math.round(budget);
    if (this.fpsAccum >= 0.4) {
      live.fps = this.fpsFrames / this.fpsAccum;
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }
    // The store only needs these for panels that re-render rarely.
    if (now - this.lastPublish > 500) {
      this.lastPublish = now;
      useStore.getState().reportStats({
        fps: live.fps,
        frameMs: live.frameMs,
        splatsSubmitted: live.splats,
        candidateRows: live.candidates,
        accumFrames: live.accumFrames,
        // Republished rather than set once at init, so the store reflects the
        // live backend even if something raced the initial report.
        backend: live.backend,
      });
    }
  }

  /**
   * The canvas's size in CSS pixels as read at the start of this frame, for
   * `project` and `toScreen`. Read there, per point, it was a layout read after
   * the labels' style writes: a forced layout per label, 2000 a frame.
   */
  private cssW = 0;
  private cssH = 0;

  /**
   * The view's size in CSS pixels as this frame read it: for what runs every frame or on a timer (the session's
   * camera, overlays), where reading the canvas's size after other writes forced a layout of the whole page.
   */
  viewSize(): [number, number] {
    return this.cssSize();
  }

  private cssSize(): [number, number] {
    return this.sizeKnown || this.cssW > 0 ? [this.cssW, this.cssH] : [this.canvas.clientWidth, this.canvas.clientHeight];
  }

  /**
   * The canvas's CSS size, kept by a ResizeObserver: read in its callback, where the page's layout is fresh, never in
   * the frame. Read in the frame (`resizeCanvas`), it forced a layout of the whole page each time React had just
   * changed it - 13 ms of the app's level-arrival frame (frameLayoutReads.test.ts).
   */
  private sizeObserver: ResizeObserver | null = null;
  private sizeKnown = false;

  private readCssSize(): void {
    this.cssW = this.canvas.clientWidth;
    this.cssH = this.canvas.clientHeight;
    this.sizeKnown = true;
  }

  private resizeCanvas(): { width: number; height: number } {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!this.sizeObserver && typeof ResizeObserver !== 'undefined') {
      this.sizeObserver = new ResizeObserver(() => this.readCssSize());
      this.sizeObserver.observe(this.canvas);
    }
    // Until the observer's first answer (and without one), read here as before.
    if (!this.sizeKnown) {
      this.cssW = this.canvas.clientWidth;
      this.cssH = this.canvas.clientHeight;
    }
    // A video render's own size (render/record.ts): the drawing buffer at it, whatever the window.
    const fixed = this.renderSize;
    const w = fixed ? fixed.width : Math.max(1, Math.round(this.cssW * dpr));
    const h = fixed ? fixed.height : Math.max(1, Math.round(this.cssH * dpr));
    const c = this.drawCanvas;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    return { width: w, height: h };
  }

  /** Whether a person is shown by the legend and the filters now: what the page writes over the view goes by it too. */
  shownPersons(): (person: number) => boolean {
    const s = useStore.getState();
    return this.personVisibility(s.teamVisibility, drawnFilters(s.filters));
  }

  private personVisibility(
    visibility: Record<number, boolean>,
    filters: FilterSpec[],
  ): (person: number) => boolean {
    const ds = this.dataset;
    const personTeam = ds?.personTeam ?? null;
    const personFilter = filters.find((f) => f.kind === 'persons');
    const allowedPersons =
      personFilter && personFilter.kind === 'persons' ? new Set(personFilter.allowed) : null;
    const teamFilter = filters.find((f) => f.kind === 'teams');
    const allowedTeams =
      teamFilter && teamFilter.kind === 'teams' ? new Set(teamFilter.allowed) : null;
    // Kinds of units sent out switched off in the legend (`data/unitGroups.ts`).
    const offUnits = ds ? hiddenUnitPersons(ds, useStore.getState().team.unitsHidden) : null;

    return (p: number) => {
      if (allowedPersons && !allowedPersons.has(p)) return false;
      if (offUnits && offUnits[p]) return false;
      if (!personTeam) return true;
      const t = personTeam[p];
      if (visibility[t] === false) return false;
      if (allowedTeams && !allowedTeams.has(t)) return false;
      return true;
    };
  }
}

/**
 * Per-frame appearance for the background, resolved from the level.
 *
 * The image footprint is recomputed each frame rather than cached, because the
 * anchors are live controls — dragging them has to move the map immediately.
 */
/** What the engagement ranges are drawn with, for the scene's signature: empty while they are off. */
function rangeSig(): string {
  const r = useReplayStore.getState();
  if (!r.ranges.on) return '';
  // The settings change only by being replaced: written out once a change.
  if (rangeSigOf.ranges !== r.ranges) rangeSigOf = { ranges: r.ranges, json: JSON.stringify(r.ranges) };
  return `${rangeSigOf.json}|${r.selected}|${r.follow}|${r.targetPerson}|${r.pair}`;
}
/** The ground's opacity while what lies under it is shown. */
const GROUND_GHOST = 0.08;

let rangeSigOf: { ranges: unknown; json: string } = { ranges: null, json: '' };

/** `focalPx`: the view's focal length in pixels (0: not a perspective view), which the ground wire's fade goes by. */
function buildLevelDraw(level: Level | null, bias = 1, focalPx = 0): LevelDraw | null {
  if (!level) return null;
  const noStructure = {
    faceOpacity: 0,
    wireOpacity: 0,
    tint: [1, 1, 1] as [number, number, number],
    showFaces: false,
    showWire: false,
    flat: false,
    textured: false,
  };
  const flat = {
    slope: 0,
    contourSpacing: 0,
    contourStrength: 0,
    contourIndexEvery: 0,
    elevationRange: 0,
    lowY: 0,
    highY: 1,
  };
  if (level.kind === 'image') {
    const q = mapQuadFromAnchors(level);
    // Degenerate anchors would place the quad at NaN and lose the whole frame.
    if (q.degenerate) return null;
    return {
      kind: 'image',
      rect: [q.minX, q.minZ, q.maxX, q.maxZ],
      y: q.y,
      flipV: level.flipZ,
      opacity: level.opacity,
      desaturate: level.desaturate,
      brightness: level.brightness,
      wireframe: false,
      vertexColours: false,
      texture: false,
      groundWireOpacity: 0,
      groundWireFade: [1e9, 1e9 + 1],
      relief: flat,
      water: { opacity: 0, tint: [1, 1, 1], show: false },
      structure: noStructure,
      tiles: { colours: false, texture: false, water: false, faces: false, wire: false },
    };
  }
  const groundExtent = Math.max(
    level.bounds.maxX - level.bounds.minX,
    level.bounds.maxZ - level.bounds.minZ,
  );
  const structure = structureDraw(level);
  return {
    kind: 'model',
    rect: [0, 0, 0, 0],
    y: 0,
    flipV: false,
    opacity: level.opacity,
    desaturate: level.desaturate,
    brightness: level.brightness,
    wireframe: level.wireframe,
    vertexColours: level.showColours === true && !!level.colours,
    texture: level.showTexture !== false && !!level.uvs && !!level.atlas,
    groundWireOpacity: level.groundWireOpacity ?? 0,
    // Out to where its lines are a few pixels apart (`groundWire.ts`): nearer, the far ground was a white
    // band of them. Without a perspective, out to a quarter of the level's width.
    groundWireFade: groundWireFadeOf(groundEdgeLength(level.vertices, level.indices), focalPx) ?? [groundExtent * 0.06, groundExtent * 0.25],
    relief: reliefDraw(level),
    water: waterDraw(level),
    structure,
    plants: { ...plantsDraw(level, structure), bias },
    // The same switches with the same defaults, unresolved: a tile brings its
    // own colours, imagery, water and buildings whatever this level holds.
    tiles: {
      colours: level.showColours === true,
      texture: level.showTexture !== false,
      water: level.showWater ?? true,
      faces: level.showStructureFaces ?? true,
      wire: level.showStructureWire ?? true,
    },
  };
}

/**
 * Occluded heat is never *gone*, only dim — except at the very top of the slider.
 *
 * Two failures, in opposite directions, and the second was caused by fixing the
 * first.
 *
 * Linear was unusable. The shader multiplies an occluded point's contribution by
 * `1 - strength`, so a slider at 0.8 left a fifth of it, and a fifth of a
 * saturated field is still saturated — measured on the probe, the linear slider
 * removed 7% of the heat behind a wall at 0.5 and 19% at 0.8. A control whose
 * only useful position is the far end reads as broken.
 *
 * So it was curved to a fourth power, and 0.8 then removed everything. Which is
 * also wrong, and worse: a heatmap of a building is *mostly* behind something,
 * and hiding it completely means the map shows an empty room where the data says
 * people walked. You cannot even tell there is something to look at, so you have
 * no reason to reach for the slice tool that would show you.
 *
 * Hence a floor. Occluded heat keeps a small fraction of its brightness, enough
 * to read as "something is in there" and far too little to be mistaken for what
 * is in front of it. Only a slider pinned at exactly 1.0 removes it outright,
 * because that is an explicit request rather than a default.
 */
const MIN_OCCLUDED_VISIBILITY = 0.006;

/**
 * Dimming applied per surface *beyond* the first.
 *
 * Half. Gentler than the first surface on purpose: the slider is calibrated so
 * one wall leaves a few per cent, and a few per cent compounded is nothing by
 * the third wall — every interior would sit on the floor and the wall count
 * would stop meaning anything. Halving keeps four steps that are all visible and
 * all distinguishable.
 */
const OCCLUDED_EXTRA_WALL = 0.5;

/**
 * The slider, curved, as the fraction of brightness the *first* surface removes.
 *
 * Squared rather than to the fourth power. At the fourth power the default 0.8
 * left 0.16% — indistinguishable from erased, which is the failure the floor
 * exists to prevent, and it left no headroom at all for extra surfaces to dim
 * into. Squared, 0.8 leaves 4% and 0.5 leaves 25%, and the range above 0.9 is
 * there for anyone who wants a wall to be nearly opaque.
 */
function occlusionStrength(slider: number): number {
  const s = Math.max(0, Math.min(1, slider));
  if (s >= 1) return 1;
  return 1 - (1 - s) ** 2;
}

/**
 * The visibility an occluded point keeps however many walls are in front of it.
 *
 * Applied to the compounded result rather than to the per-wall factor, because
 * flooring the factor and then raising it to the power of the wall count is not
 * a floor: three walls at 0.06 each come to 0.0002, which is erased. Zero only
 * at a slider pinned to 1.0, which is an explicit request to hide.
 */
function occlusionFloor(slider: number): number {
  return slider >= 1 ? 0 : MIN_OCCLUDED_VISIBILITY;
}

/** Round the grid step to a 1/2/5 x 10^n value covering the data sensibly. */
function niceGridSpacing(bounds: {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}): number {
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
  if (!Number.isFinite(span) || span <= 0) return 10;
  const target = span / 40;
  const mag = Math.pow(10, Math.floor(Math.log10(target)));
  const norm = target / mag;
  const step = norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10;
  return step * mag;
}

export { CUBE_STRIDE };

/** Whether the level is a world backdrop: a model level placed on the earth. */
function onEarth(level: Level | null): boolean {
  return level?.kind === 'model' && !!level.placement;
}

/**
 * The rows a frame draws, in the renderer's rows. They are the page's, except
 * when the renderer holds every row of a load the core built while the page
 * keeps every k-th (`fullNative`): page row `p` is then the core's row `p * k`
 * (or `coreRow[p]` where the copy is thinned per person), so the range widens
 * to the core rows between, which may reach past the window at either end up
 * to the next page row.
 */
function gpuRange(ds: Dataset, r: [number, number], renderer: unknown): [number, number] {
  const info = ds.native;
  if (!info || info.pageStep <= 1 || !(renderer as { fullNative?: boolean }).fullNative) return r;
  const at = info.coreRow;
  if (at && at.length === ds.count) {
    const lo = r[0] <= 0 ? 0 : at[r[0] - 1] + 1;
    const hi = r[1] >= ds.count ? info.rows : Math.min(info.rows, at[r[1]]);
    return [lo, hi];
  }
  const k = info.pageStep;
  const lo = r[0] <= 0 ? 0 : (r[0] - 1) * k + 1;
  const hi = r[1] >= ds.count ? info.rows : Math.min(info.rows, r[1] * k);
  return [lo, hi];
}

/** Milliseconds a frame spends on a new dataset's action box (`stepFraming`). */
const FRAMING_MS = 2;
