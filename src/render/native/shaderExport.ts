/**
 * The WebGPU engine's shaders and constants, as the native viewport takes them.
 *
 * The native renderer (`native/crates/viewport`) runs the same WGSL the page
 * does, compiled by naga instead of Dawn: the splat, the compute binning of
 * Stage 0 (bin, resolve, kernel table, fold, listed splat), the filter pass,
 * the accumulation merge, the composite, the level's mesh, the lines, the figures,
 * the cubes and their look lines, the far-off glyphs, the capture zones' discs,
 * the spawn marks, the volumes' contours, the engagement ranges (shells, the
 * units' views, the ground they see), the GPU tracks' place and finish passes. The texts are
 * built here from the same sources, constants and all, and written beside the
 * crate as `.wgsl` files with a `generated.rs` of the numbers the Rust side
 * packs uniforms by. `shaderExport.test.ts` keeps the committed copies equal to
 * what this builds (`UPDATE_WGSL=1` rewrites them).
 */

import { CUT_LANES } from '../../cut/draw';
import {
  BIN_APRON,
  BIN_BLOCK,
  BIN_LIST_ROWS,
  BIN_PARAM_BYTES,
  BIN_MAX_BYTES,
  BIN_RMAX,
  BIN_SLOTS,
  BIN_SPARSE,
  BIN_ABS,
  BIN_RADIUS,
  BIN_TEAM,
  COARSE_FLOATS,
  FOLD_COARSE_RATIO,
  FOLD_WGSL,
  LIST_HEAD,
  LUT_LEVELS,
  LUT_SIDE,
  LUT_STEP,
  LUT_WGSL,
  RESOLVE_WGSL,
  SCALE_R,
  SCALE_W,
  TILE,
  binWgsl,
  listHeatWgsl,
} from '../webgpu/heatBin';
import {
  COMPOSITE_UNIFORM_BYTES,
  COMPOSITE_WGSL,
  CUBE_WGSL,
  DECAY_WGSL,
  FILTER_PASS_WGSL,
  FLAG_CONSERVE,
  FLAG_GROUND_PROJECTED,
  FLAG_HAS_DIRS,
  FLAG_PERSPECTIVE,
  FLAG_RATE,
  FLAG_SMOOTH_RAMP,
  FLAG_TEAM_COLORS,
  FLAG_USE_CURVE,
  FLAG_USE_LIFETIME,
  FLAG_USE_TEAM_SIGN,
  HEAT_UNIFORM_BYTES,
  HEAT_WGSL,
  LINE_HEAT_WGSL,
  LINE_WGSL,
  BOX_WGSL,
  SAMPLE_BOX_WGSL,
  LOOK_WGSL,
  MAP_UNIFORM_BYTES,
  PEEL_BOX_WGSL,
  TERRAIN_WGSL,
  MAP_WGSL,
  MERGE_WGSL,
  MESH_WGSL,
  PEEL_UNIFORM_BYTES,
  PEEL_WGSL,
  WIRE_WGSL,
} from '../webgpu/shaders';
import { ARROW_WGSL, STREAM_WGSL } from '../webgpu/dirField';
import { FIELD_ARROW_VERTS } from '../dirFieldShared';
import { CHUNK_ROWS, FILTER_MASK_WIDTH, HEAT_DEPTH_LAYERS, MAX_PLAN_BLOCKS, SAMPLE_BLOCK } from '../types';
import { PEEL_EPSILON_REVERSE } from '../depth';
import { LEVEL_GLASS_OPACITY } from '../level';
import { ATLAS_MIP_LEVELS } from '../../data/atlas';
import { LEVEL_DROP, LEVEL_IMAGE, LEVEL_INDICES, LEVEL_MAP, LEVEL_MESH, LEVEL_NONE, LEVEL_SURFACE, LEVEL_TILES } from './levelMessages';
import { LEVEL_BOXES, LEVEL_TERRAIN, LEVEL_TERRAIN_TILE, TERRAIN_LAYERS } from './nativeTerrain';
import { LEVEL_PLANTS, LEVEL_PLANT_EDGES, LEVEL_PLANT_INDICES, LEVEL_PLANT_TREES, PLANTS_HEAD } from './nativePlants';
import { EDGE_SPAN } from '../plantEdges';
import { PEEL_PLANT_WGSL_VS, PLANT_FLOATS, PLANT_SPAN, PLANT_WGSL_VS, WIRE_PLANT_WGSL_VS } from '../plants';
import { BOX_FLOATS } from '../../world/terrainObjects';
import { INSTANCE_FLOATS as TERRAIN_INSTANCE_FLOATS } from '../../world/terrainStream';
import { LUT_HEIGHT, LUT_WIDTH } from '../colors';
import { CURVE_LUT_SIZE } from '../../state/curve';
import { GPU_VOLUMES, VOL_TEX_ROWS, VOL_TEX_WIDTH } from '../../volumes/gpu';
import { figureWgsl, SEE_THROUGH_BELOW } from '../figureShaders';
import { INSTANCE_STRIDE, MESH_STRIDE } from '../../figures/instances';
import { ATLAS_HEIGHT, ATLAS_WIDTH } from '../symbols/atlas';
import { SYMBOL_UNIFORM_FLOATS, symbolWgsl } from '../symbols/shaders';
import { GLOBE_DRAW_BYTES, GLOBE_FRAME_BYTES, GLOBE_HEAT_WGSL, GLOBE_KIND, GLOBE_SHOW_WGSL, GLOBE_SKY_WGSL, GLOBE_TILE_WGSL } from '../../globe/native/globeWgsl';
import { GLOBE_FRAME_F32, GLOBE_FRAME_F64, GLOBE_HEAT, GLOBE_HEAT_SLICE, GLOBE_MSG, GLOBE_QUIET, GLOBE_SKY, GLOBE_TILE_HEAD, GLOBE_TILE_IMAGE, GLOBE_TILE_UVS } from '../../globe/native/globePacket';
import {
  FRAME_FIELDS,
  FRAME_WORDS,
  PACKET_MAGIC,
  PACKET_VERSION,
  SECTION,
  WORLD_NO_LEVEL,
  WORLD_PROJECT_DOWN,
  WORLD_PUBLISH,
  WORLD_RELEASE,
  WORLD_RESET,
  WORLD_STAMP as WORLD_FLAG_STAMP,
  WORLD_UNIFORM_Y,
  WORLD_SPRITES,
  WORLD_RATE as WORLD_FLAG_RATE,
} from './framePacket';
import { ZONE_MIN_PX, ZONE_STATE_FLOATS, ZONE_UNIFORM_BYTES, ZONE_VERTEX_FLOATS, ZONE_WGSL } from '../zoneShaders';
import { SPAWN_INSTANCE_FLOATS, SPAWN_UNIFORM_FLOATS, spawnWgsl } from '../spawnMarks';
import { FX_FLOATS, FX_UNIFORM_FLOATS, FX_WGSL } from '../abilityFxShaders';
import { CONTOUR_UNIFORM_BYTES, volumeContourWgsl } from '../volumeContours';
import { SHELL_UNIFORM_BYTES, SHELL_WGSL } from '../../ranges/shellShaders';
import { SHELL_FLOATS } from '../../ranges/shells';
import { FINISH_WGSL, MARKS_WGSL, PLACE_WGSL, TRAIL_WGSL } from '../gpuTracks/shader';
import { PEOPLE_BIT, TRACKS_UNIFORM_BYTES } from '../gpuTracks/gpuLayout';
import { PEOPLE_BLOB_WGSL, PERSON_STRIDE, VERTS_A_PERSON } from '../peopleThrough';
import { TRAIL_TOLERANCE_PX } from '../gpuTracks/trailWalk';
import { EVENT_F32, EVENT_VERTS, EVENT_WGSL } from '../gpuTracks/events';
import { TRACK_U32 } from '../gpuTracks/store';
import { HEAT_TILES_WGSL, TILE_INST_FLOATS, TILE_LAYERS, TILE_LAYERS_RGBA, TILE_UPLOADS_PER_FRAME } from '../webgpu/heatTilesPass';
import { TILE as HEAT_TILE } from '../heatTiles/tileFormat';
import { POST_BLOCK_BYTES, POST_FLOATS, POST_WGSL } from '../post/tacticalPost';
import { CELLS_PER_RADIUS } from '../worldHeat';
import {
  FOLD_TAPS_PER_FRAME,
  MARCH_STEPS,
  STAMP_MAX_CELLS,
  VIEW_BYTES as WORLD_VIEW_BYTES,
  WORLD_BLIT_WGSL,
  WORLD_FOLD_WGSL,
  WORLD_MARCH_WGSL,
  WORLD_PAINT_WGSL,
  WORLD_SCALE,
  W_LINES,
  W_PROJECT,
  W_RATE,
  W_STAMP,
  W_TEAM,
  worldLineWgsl,
  worldPointWgsl,
} from '../webgpu/worldHeat';
import { BAR_BYTES, BAR_LEAST_PX, BARS_FOLD_BYTES, BARS_FOLD_WGSL, BARS_HALO_WGSL, BARS_SAMPLES, BARS_VIEW_BYTES, barsDrawWgsl } from '../webgpu/worldBars';
import { PRESUM_CHUNK, PRESUM_COUNTER_WORDS, PRESUM_PARAM_BYTES, PRESUM_WGSL } from '../webgpu/presum';
import { BAR_TALL, BARS_LISTED, BARS_MAX, COLUMN_VERTS, HALO_SCALE, HEX_VERTS } from '../worldBars';
import { CAPTURE_UNIFORM_BYTES, CAPTURE_WGSL, GROUND_UNIFORM_BYTES, GROUND_WGSL, MAX_VIEWS, VIEW_FACE, VIEW_LAYERS } from '../../ranges/viewshedShaders';
import { LABELS_WGSL, LABEL_ATLAS_RESET, LABEL_KEEP_ITEMS, LABEL_USES, LABEL_USE_WORDS, LABEL_RUN_ITEMS, LABEL_RUN_SPRITES, LABEL_SPRITE_WORDS, LABEL_RUN_GLYPHS, LABEL_GLYPH_WORDS, LABEL_BOX, LABEL_GPU_WORDS, LABEL_GROUP_WORDS, LABEL_ITEM_WORDS, LABEL_LINE, LABEL_NONE, LABEL_SNAP, LABEL_SPRITE, LABEL_TRI } from './labels/format';

/** The shaders, by file name. */
export function nativeShaders(): Record<string, string> {
  return {
    'heat_splat.wgsl': HEAT_WGSL,
    'heat_line.wgsl': LINE_HEAT_WGSL,
    'dir_arrow.wgsl': ARROW_WGSL,
    'dir_stream.wgsl': STREAM_WGSL,
    'heat_bin.wgsl': binWgsl(),
    'heat_list.wgsl': listHeatWgsl(),
    'heat_resolve.wgsl': RESOLVE_WGSL,
    'heat_lut.wgsl': LUT_WGSL,
    'heat_fold.wgsl': FOLD_WGSL,
    'presum.wgsl': PRESUM_WGSL,
    'filter_pass.wgsl': FILTER_PASS_WGSL,
    'decay.wgsl': DECAY_WGSL,
    'merge.wgsl': MERGE_WGSL,
    'composite.wgsl': COMPOSITE_WGSL,
    'mesh.wgsl': MESH_WGSL,
    'map.wgsl': MAP_WGSL,
    'terrain.wgsl': TERRAIN_WGSL,
    'plants.wgsl': MESH_WGSL + PLANT_WGSL_VS,
    'peel_plant.wgsl': PEEL_WGSL + PEEL_PLANT_WGSL_VS,
    'box.wgsl': BOX_WGSL,
    'peel_box.wgsl': PEEL_BOX_WGSL,
    'wire.wgsl': WIRE_WGSL,
    'wire_plant.wgsl': WIRE_WGSL + WIRE_PLANT_WGSL_VS,
    'peel.wgsl': PEEL_WGSL,
    'line.wgsl': LINE_WGSL,
    'figure.wgsl': figureWgsl(),
    'figure_skin.wgsl': figureWgsl(true),
    'figure_skin_surface.wgsl': figureWgsl(true, true),
    'figure_guns.wgsl': figureWgsl(false, false, true),
    'figure_skin_guns.wgsl': figureWgsl(true, false, true),
    'figure_skin_surface_guns.wgsl': figureWgsl(true, true, true),
    'cube.wgsl': CUBE_WGSL,
    'look.wgsl': LOOK_WGSL,
    'sample_box.wgsl': SAMPLE_BOX_WGSL,
    'symbol.wgsl': symbolWgsl(),
    'zone.wgsl': ZONE_WGSL,
    'spawn.wgsl': spawnWgsl(),
    'ability_fx.wgsl': FX_WGSL,
    'volume_contour.wgsl': volumeContourWgsl(),
    'range_shell.wgsl': SHELL_WGSL,
    'range_ground.wgsl': GROUND_WGSL,
    'range_capture.wgsl': CAPTURE_WGSL,
    'tracks_place.wgsl': PLACE_WGSL,
    'tracks_finish.wgsl': FINISH_WGSL,
    'tracks_marks.wgsl': MARKS_WGSL,
    'tracks_trail.wgsl': TRAIL_WGSL,
    'tracks_events.wgsl': EVENT_WGSL,
    'people.wgsl': PEOPLE_BLOB_WGSL,
    'heat_tiles.wgsl': HEAT_TILES_WGSL,
    'post.wgsl': POST_WGSL,
    'world_bin.wgsl': worldPointWgsl(false),
    'world_stamp.wgsl': worldPointWgsl(true),
    'world_lines.wgsl': worldLineWgsl(),
    'world_fold.wgsl': WORLD_FOLD_WGSL,
    'world_paint.wgsl': WORLD_PAINT_WGSL,
    'world_march.wgsl': WORLD_MARCH_WGSL,
    'world_blit.wgsl': WORLD_BLIT_WGSL,
    'world_bars_fold.wgsl': BARS_FOLD_WGSL,
    'world_bars.wgsl': barsDrawWgsl(),
    'world_bars_halo.wgsl': BARS_HALO_WGSL,
    'labels.wgsl': LABELS_WGSL,
    'globe_tile.wgsl': GLOBE_TILE_WGSL,
    'globe_heat.wgsl': GLOBE_HEAT_WGSL,
    'globe_show.wgsl': GLOBE_SHOW_WGSL,
    'globe_sky.wgsl': GLOBE_SKY_WGSL,
  };
}

const SCREAM = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();

/** The Rust constants: the engine's numbers and the packet's layout. */
export function nativeConstants(): string {
  const lines: string[] = [
    '// Generated by src/render/native/shaderExport.ts (UPDATE_WGSL=1 npx vitest run src/render/native). Do not edit.',
    '#![allow(dead_code)]',
    '',
  ];
  const int = (name: string, v: number) => lines.push(`pub const ${name}: u32 = ${v};`);
  const flt = (name: string, v: number) => lines.push(`pub const ${name}: f32 = ${Number.isInteger(v) ? `${v}.0` : String(v)};`);
  int('PACKET_MAGIC', PACKET_MAGIC);
  int('PACKET_VERSION', PACKET_VERSION);
  for (const [k, v] of Object.entries(SECTION)) int(`SECTION_${SCREAM(k)}`, v);
  int('SAMPLE_BLOCK', SAMPLE_BLOCK);
  int('MAX_PLAN_BLOCKS', MAX_PLAN_BLOCKS);
  int('CHUNK_ROWS', CHUNK_ROWS);
  int('FILTER_MASK_WIDTH', FILTER_MASK_WIDTH);
  int('HEAT_UNIFORM_BYTES', HEAT_UNIFORM_BYTES);
  int('COMPOSITE_UNIFORM_BYTES', COMPOSITE_UNIFORM_BYTES);
  int('VOLUME_BLOCK_FLOATS', GPU_VOLUMES.floats);
  int('VOLUME_TEX_WIDTH', VOL_TEX_WIDTH);
  int('VOLUME_TEX_ROWS', VOL_TEX_ROWS);
  int('POST_FLOATS', POST_FLOATS);
  int('POST_BLOCK_BYTES', POST_BLOCK_BYTES);
  int('LUT_WIDTH', LUT_WIDTH);
  int('LUT_HEIGHT', LUT_HEIGHT);
  int('CURVE_LUT_SIZE', CURVE_LUT_SIZE);
  int('MESH_STRIDE', MESH_STRIDE);
  int('INSTANCE_STRIDE', INSTANCE_STRIDE);
  flt('SEE_THROUGH_BELOW', SEE_THROUGH_BELOW);
  int('ATLAS_WIDTH', ATLAS_WIDTH);
  int('ATLAS_HEIGHT', ATLAS_HEIGHT);
  int('SYMBOL_UNIFORM_FLOATS', SYMBOL_UNIFORM_FLOATS);
  int('ZONE_VERTEX_FLOATS', ZONE_VERTEX_FLOATS);
  int('ZONE_STATE_FLOATS', ZONE_STATE_FLOATS);
  int('ZONE_UNIFORM_BYTES', ZONE_UNIFORM_BYTES);
  flt('ZONE_MIN_PX', ZONE_MIN_PX);
  int('SPAWN_INSTANCE_FLOATS', SPAWN_INSTANCE_FLOATS);
  int('SPAWN_UNIFORM_FLOATS', SPAWN_UNIFORM_FLOATS);
  int('FX_FLOATS', FX_FLOATS);
  int('FX_UNIFORM_FLOATS', FX_UNIFORM_FLOATS);
  int('CONTOUR_UNIFORM_BYTES', CONTOUR_UNIFORM_BYTES);
  int('MAX_GPU_VOLUMES', GPU_VOLUMES.volumes);
  int('SHELL_FLOATS', SHELL_FLOATS);
  int('SHELL_UNIFORM_BYTES', SHELL_UNIFORM_BYTES);
  int('GROUND_UNIFORM_BYTES', GROUND_UNIFORM_BYTES);
  int('CAPTURE_UNIFORM_BYTES', CAPTURE_UNIFORM_BYTES);
  int('MAX_VIEWS', MAX_VIEWS);
  int('VIEW_FACE', VIEW_FACE);
  int('VIEW_LAYERS', VIEW_LAYERS);
  int('FIELD_ARROW_VERTS', FIELD_ARROW_VERTS);
  int('HEAT_DEPTH_LAYERS', HEAT_DEPTH_LAYERS);
  int('PEEL_UNIFORM_BYTES', PEEL_UNIFORM_BYTES);
  int('CUT_LANES', CUT_LANES);
  int('MAP_UNIFORM_BYTES', MAP_UNIFORM_BYTES);
  for (const [k, v] of Object.entries({ LABEL_GROUP_WORDS, LABEL_ITEM_WORDS, LABEL_GPU_WORDS, LABEL_NONE, LABEL_SNAP, LABEL_ATLAS_RESET, LABEL_KEEP_ITEMS, LABEL_USES, LABEL_USE_WORDS, LABEL_RUN_ITEMS, LABEL_RUN_SPRITES, LABEL_SPRITE_WORDS, LABEL_RUN_GLYPHS, LABEL_GLYPH_WORDS, LABEL_BOX, LABEL_SPRITE, LABEL_LINE, LABEL_TRI })) int(k, v);
  for (const [k, v] of Object.entries({ LEVEL_NONE, LEVEL_MESH, LEVEL_IMAGE, LEVEL_MAP, LEVEL_DROP, LEVEL_INDICES, LEVEL_SURFACE, LEVEL_TILES, LEVEL_TERRAIN, LEVEL_TERRAIN_TILE, LEVEL_BOXES, TERRAIN_LAYERS, BOX_FLOATS, LEVEL_PLANTS, LEVEL_PLANT_TREES, LEVEL_PLANT_INDICES, LEVEL_PLANT_EDGES, PLANT_FLOATS, PLANT_SPAN, EDGE_SPAN, PLANTS_HEAD })) int(k, v);
  int('TERRAIN_INSTANCE_FLOATS', TERRAIN_INSTANCE_FLOATS);
  for (const [k, v] of Object.entries(GLOBE_MSG)) int(`GLOBE_MSG_${SCREAM(k)}`, v);
  for (const [k, v] of Object.entries(GLOBE_KIND)) flt(`GLOBE_KIND_${SCREAM(k)}`, v);
  for (const [k, v] of Object.entries({ GLOBE_TILE_HEAD, GLOBE_TILE_UVS, GLOBE_TILE_IMAGE, GLOBE_HEAT_SLICE, GLOBE_SKY, GLOBE_QUIET, GLOBE_HEAT, GLOBE_FRAME_F64, GLOBE_FRAME_F32, GLOBE_FRAME_BYTES, GLOBE_DRAW_BYTES })) int(k, v);
  int('ATLAS_MIP_LEVELS', ATLAS_MIP_LEVELS);
  flt('PEEL_EPSILON_REVERSE', PEEL_EPSILON_REVERSE);
  flt('LEVEL_GLASS_OPACITY', LEVEL_GLASS_OPACITY);
  int('TRACKS_UNIFORM_BYTES', TRACKS_UNIFORM_BYTES);
  flt('TRAIL_TOLERANCE_PX', TRAIL_TOLERANCE_PX);
  int('TRACKS_EVENT_F32', EVENT_F32);
  int('TRACKS_EVENT_VERTS', EVENT_VERTS);
  int('TRACKS_PEOPLE_BIT', PEOPLE_BIT);
  int('PERSON_STRIDE', PERSON_STRIDE);
  int('VERTS_A_PERSON', VERTS_A_PERSON);
  int('TRACK_U32', TRACK_U32);
  int('TILE_LAYERS', TILE_LAYERS);
  int('TILE_LAYERS_RGBA', TILE_LAYERS_RGBA);
  int('TILE_UPLOADS_PER_FRAME', TILE_UPLOADS_PER_FRAME);
  int('TILE_INST_FLOATS', TILE_INST_FLOATS);
  int('TILE_SIDE', HEAT_TILE);
  for (const [k, v] of Object.entries({
    FLAG_PERSPECTIVE,
    FLAG_GROUND_PROJECTED,
    FLAG_USE_TEAM_SIGN,
    FLAG_USE_LIFETIME,
    FLAG_SMOOTH_RAMP,
    FLAG_USE_CURVE,
    FLAG_TEAM_COLORS,
    FLAG_CONSERVE,
    FLAG_HAS_DIRS,
    FLAG_RATE,
  }))
    int(k, v);
  int('BIN_RMAX', BIN_RMAX);
  int('BIN_APRON', BIN_APRON);
  int('BIN_SLOTS', BIN_SLOTS);
  int('BIN_LIST_HEAD', LIST_HEAD);
  int('BIN_LIST_ROWS', BIN_LIST_ROWS);
  int('BIN_PARAM_BYTES', BIN_PARAM_BYTES);
  int('BIN_SPARSE', BIN_SPARSE);
  int('BIN_TILE', TILE);
  int('BIN_BLOCK', BIN_BLOCK);
  int('BIN_FLAG_RADIUS', BIN_RADIUS);
  int('BIN_FLAG_ABS', BIN_ABS);
  int('BIN_FLAG_TEAM', BIN_TEAM);
  flt('BIN_FOLD_COARSE_RATIO', FOLD_COARSE_RATIO);
  int('BIN_COARSE_FLOATS', COARSE_FLOATS);
  int('PRESUM_CHUNK_INDEX', PRESUM_CHUNK);
  int('PRESUM_PARAM_BYTES', PRESUM_PARAM_BYTES);
  int('PRESUM_COUNTER_WORDS', PRESUM_COUNTER_WORDS);
  int('BIN_MAX_BYTES', BIN_MAX_BYTES);
  int('BIN_LUT_LEVELS', LUT_LEVELS);
  int('BIN_LUT_SIDE', LUT_SIDE);
  flt('BIN_LUT_STEP', LUT_STEP);
  flt('BIN_SCALE_W', SCALE_W);
  flt('BIN_SCALE_R', SCALE_R);
  flt('WORLD_SCALE', WORLD_SCALE);
  int('WORLD_STAMP_MAX_CELLS', STAMP_MAX_CELLS);
  int('WORLD_FOLD_TAPS_PER_FRAME', FOLD_TAPS_PER_FRAME);
  int('WORLD_MARCH_STEPS', MARCH_STEPS);
  int('WORLD_CELLS_PER_RADIUS', CELLS_PER_RADIUS);
  int('WORLD_VIEW_BYTES', WORLD_VIEW_BYTES);
  int('BARS_MAX', BARS_MAX);
  int('BARS_LISTED', BARS_LISTED);
  flt('BAR_TALL', BAR_TALL);
  int('BARS_VIEW_BYTES', BARS_VIEW_BYTES);
  int('BARS_FOLD_BYTES', BARS_FOLD_BYTES);
  int('BAR_BYTES', BAR_BYTES);
  int('BAR_COLUMN_VERTS', COLUMN_VERTS);
  int('BAR_HEX_VERTS', HEX_VERTS);
  int('BARS_SAMPLES', BARS_SAMPLES);
  int('BARS_HALO_SCALE', HALO_SCALE);
  flt('BAR_LEAST_PX', BAR_LEAST_PX);
  for (const [k, v] of Object.entries({ W_STAMP, W_TEAM, W_PROJECT, W_LINES, W_RATE })) int(`WORLD_${k}`, v);
  for (const [k, v] of Object.entries({ WORLD_RELEASE, WORLD_RESET, WORLD_FLAG_STAMP, WORLD_PUBLISH, WORLD_UNIFORM_Y, WORLD_PROJECT_DOWN, WORLD_NO_LEVEL, WORLD_SPRITES, WORLD_FLAG_RATE })) int(k, v);
  lines.push('');
  lines.push('/// Where each of the frame section\'s numbers sits (src/render/native/framePacket.ts FRAME_FIELDS).');
  let at = 0;
  for (const [name, n] of FRAME_FIELDS) {
    lines.push(`pub const F_${SCREAM(name)}: usize = ${at};`);
    at += n;
  }
  lines.push(`pub const FRAME_WORDS: usize = ${FRAME_WORDS};`);
  return `${lines.join('\n')}\n`;
}
