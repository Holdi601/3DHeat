/**
 * Compute-binning heat: one atomic add per row into a screen-space grid (rows
 * of a workgroup that share a cell summed first, one add for them all), then
 * one pass that folds the sprite's kernel over the grid.
 *
 * Splatting costs every row a triangle and every texel it covers a fragment, so
 * it tops out near 2e9 rows a second at a pixel or two and far lower with large
 * sprites. Binning costs a row a few atomics whatever its size, and the fold
 * costs the grid's texels times the kernel's footprint whatever the row count:
 * twenty to forty times the rows per frame on the same GPU (see
 * docs/heat-binning.md for the measurements).
 *
 * What the splat does per row is kept exactly: the bin shader is the splat's
 * vertex shader, derived from its text (`binWgsl`), so filters, groups, the
 * split and its sides, value weights, lifetime fades, the slice, volumes,
 * culling, clamps and the zoom-invariant weight are the same code. What differs:
 *
 * - The kernel is applied per grid cell, not per row. The fold uses the
 *   kernel averaged over a cell (`K_eff`, built by `LUT_WGSL`), which is the
 *   expected splat of a row anywhere in the cell, so the converged field is the
 *   splat's and not one shifted to cell centres.
 * - Under perspective each row's radius differs. A cell keeps the weighted mean
 *   radius of its rows; rows in one cell are at nearly one depth, so this is
 *   the splat's radius except where near and far rows share a texel.
 * - Occlusion is tested at the row's centre where its whole footprint agrees
 *   (the centre and 8 points on its rim). A row across a depth edge - a wall's
 *   outline, a hill's, the ground in front of it seen from low down - is binned
 *   with its depth in a class of its own, and the fold tests that depth against
 *   each texel's, as the splat's fragments do (a dense cell at its nearest row's
 *   depth). These were splatted from the list: on 17 real matches over their
 *   level that was 6.7M of 6.8M rows and 50-140 ms a frame.
 * - Rows larger than `BIN_RMAX` texels, and rows across a depth edge, go to a
 *   list and are splatted exactly (`listHeatWgsl`). The list has room for every
 *   row of the plan (`listRounds`), in rounds where they would not all fit.
 *
 * Line heat, directional wedges, the direction field and the rate map stay on
 * the splat path: their kernels are not one radial function of distance.
 */
import { CURVE_U0, CURVE_U1 } from '../../state/curve';
import { TEAM_LIGHTNESS } from '../colors';
import { FLAG_CONSERVE, FLAG_HAS_DIRS, FLAG_PERSPECTIVE, FLAG_SMOOTH_RAMP, FLAG_TEAM_COLORS, FLAG_USE_CURVE, HEAT_WGSL } from './shaders';

/** Largest sprite radius, in heat texels, that is binned; larger ones are splatted from a list. */
export const BIN_RMAX = 32;
/** Cells round the target, so a row just off screen still adds its rim. */
export const BIN_APRON = BIN_RMAX + 1;
/** Radius step of the kernel table, texels. */
export const LUT_STEP = 0.125;
export const LUT_LEVELS = BIN_RMAX / LUT_STEP + 2;
/** Offsets 0..BIN_RMAX on each axis. */
export const LUT_SIDE = BIN_RMAX + 1;
/** Tile of the radius bound, texels. */
export const TILE = 16;
/**
 * Block of the fold's skip, cells a side (a tile holds 4 x 4): each block keeps the
 * largest reach of its cells, and the fold reads none of a block's cells where
 * that reach falls short of the texel. Exact: a cell adds nothing past its reach.
 */
export const BIN_BLOCK = 4;
/** Words of the tile buffers: a tile's reach, then its blocks' (`tileWords`). */
export function tileWords(gw: number, gh: number): number {
  const tiles = Math.ceil(gw / TILE) * Math.ceil(gh / TILE);
  return tiles * (1 + (TILE / BIN_BLOCK) ** 2);
}
/** Fixed-point scales: a row's weight, and weight times radius. */
export const SCALE_W = 65536;
export const SCALE_R = 2048;
/** Plan entries (chunks in one frame) the list can serve. */
export const BIN_SLOTS = 256;
/** Words before the list's rows: counters, then capacities. */
export const LIST_HEAD = BIN_SLOTS * 2;
/**
 * Rows the list holds at first. It grows with the plan (`listRowsFor`): every
 * plan entry gets room for all of its rows, so no listed row is ever turned
 * away. Its size is the card's: as many rows as one storage binding and one
 * buffer of the device hold (`listMaxRows`); only past that - a card with small
 * limits - the entries are binned and splatted in rounds that each fit
 * (`GpuHeatBin.rounds`). A row takes 4 bytes there, a quarter of what the row
 * itself holds on the card, so the list never outgrows the rows it serves.
 */
export const BIN_LIST_ROWS = 4 * 1024 * 1024;

/** Rows the device's limits let the list hold: one storage binding, one buffer, less the counters. */
export function listMaxRows(limits: { maxStorageBufferBindingSize: number; maxBufferSize: number }): number {
  return Math.max(0, Math.floor(Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize) / 4) - LIST_HEAD);
}

/**
 * Each plan entry's list base and the rounds that bin and splat them: an entry
 * has room for all its rows (`slots[i]`), so the list never overflows. Entries
 * go into one round while their rows fit `capacity`; a round starts its bases
 * over at 0, as its rows are splatted before the next round is binned.
 */
export function listRounds(slots: number[], capacity: number): { bases: number[]; rounds: number[][] } {
  const bases: number[] = [];
  const rounds: number[][] = [];
  let base = 0;
  slots.forEach((n, i) => {
    if (!rounds.length || (base > 0 && base + n > capacity)) {
      rounds.push([]);
      base = 0;
    }
    bases.push(base);
    rounds[rounds.length - 1].push(i);
    base += n;
  });
  return { bases, rounds };
}

/** The list's rows for a plan: all of them, as far as the card's limits (`listMaxRows`) let it. */
export function listRowsFor(slots: number[], maxRows: number): number {
  const total = slots.reduce((a, b) => a + b, 0);
  return Math.min(maxRows, Math.max(BIN_LIST_ROWS, total));
}

/**
 * Rows a cell keeps exactly. A cell holding no more than this many is folded
 * from their own positions and radii, as the splat would draw them; only a
 * fuller cell uses its sums through the averaged kernel. A sparse field - the
 * rim of the data, one sample a person - is then the splat's to the texel.
 */
export const BIN_SPARSE = 8;

/** Bits of `BinParams.grid.w`. */
export const BIN_RADIUS = 1;
export const BIN_ABS = 2;
export const BIN_TEAM = 4;

/** Replace `from` with `to` in `src`, exactly once, or fail loudly at load. */
function swapOnce(src: string, from: string, to: string, what: string): string {
  const at = src.indexOf(from);
  if (at < 0 || src.indexOf(from, at + 1) >= 0) throw new Error(`heat bin shader: ${what} not found once`);
  return src.slice(0, at) + to + src.slice(at + from.length);
}

const PARAMS_WGSL = /* wgsl */ `
struct BinParams {
  // grid width, height, apron, flags (1 radius channel, 2 |w| channel, 4 team)
  grid  : vec4<u32>,
  // words a channel plane, channel of the radius, of |w|, first team channel
  // (the offset sums, x and y, are always channels 1 and 2)
  chan  : vec4<u32>,
  // weight scale, radius scale, the radius when it is uniform, the pass weight
  scale : vec4<f32>,
  // tiles across, tiles down, target width, target height
  tiles : vec4<u32>,
  // word of the count plane, word of the first slot, slots a cell, words a slot
  sparse : vec4<u32>,
  // the kernel: centre intensity, edge intensity, falloff, ramp flags
  kern  : vec4<f32>,
  // rows across a depth edge (the edge class): word of their first channel plane, word of
  // their depth plane, 1 when binned so; spare
  edge  : vec4<u32>,
  // the occlusion, as the splat's uniforms have it: depthCfg.x, occlusionCfg.x, .y, .z
  occ   : vec4<f32>,
  // occlusionCfg.w (cut behind the ground), depthCfg.w (scene texels a heat texel), the
  // coarse cells' ratio (FOLD_COARSE_RATIO: a 2 x 2 or 4 x 4 block of cells is folded as one
  // where its rows' radius is at least this many times its side; 0 never), spare
  occ2  : vec4<f32>,
};
`;

/** Bytes of `BinParams`. */
export const BIN_PARAM_BYTES = 144;

/**
 * The fold's coarse cells: a block of 2 x 2 (or 4 x 4) cells whose rows' sprites are at least this
 * many times its side is folded as one row at its rows' mean position, with their summed weight and
 * mean radius, corrected by the spread of the rows round that mean (their second moment through the
 * kernel's curvature) - a tap a block instead of one a cell. Close in, where every texel holds rows
 * and sprites are 8 to 32 texels wide, the fold's taps fall four- to sixteenfold (`tests/presum.rs`,
 * docs/heat-binning.md). 0 turns it off.
 */
export const FOLD_COARSE_RATIO = 4;
/**
 * Floats an entry of the coarse cells holds: the summed channels; mean x, y, radius, least radius;
 * the rows' spread round the mean (xx, yy, xy), their largest radius.
 */
export const COARSE_FLOATS = 12;
/** The step (in radii) of the kernel's slope and curvature at a coarse cell. */
const COARSE_STEP = 1 / 32;
/** Bytes of the coarse cells for a grid of `tw` x `th` tiles: 8 x 8 blocks of 2 x 2 a tile, then 4 x 4 of 4 x 4. */
export function coarseBytes(tw: number, th: number): number {
  return Math.max(16, tw * th * (64 + 16) * COARSE_FLOATS * 4);
}

const VS_HEAD = '@vertex\nfn vsHeat(@builtin(vertex_index) vid : u32) -> VsOut {\n  var out : VsOut;\n  let sprite = vid / 3u;\n  let corner = vid % 3u;';

/**
 * The bin pass: the splat's vertex shader up to where it would place the
 * sprite, then the row's weight into its cell.
 */
export function binWgsl(): string {
  let s = HEAT_WGSL;
  s = swapOnce(
    s,
    VS_HEAD,
    `${PARAMS_WGSL}
@group(0) @binding(17) var<uniform> bp : BinParams;
@group(0) @binding(18) var<storage, read_write> bins : array<atomic<u32>>;
@group(0) @binding(19) var<storage, read_write> list : array<atomic<u32>>;

fn binHash(x0 : u32) -> u32 {
  var x = x0;
  x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u;
  return x;
}
// Unbiased rounding to the fixed-point grid: a row too light for one step
// still adds its weight on average.
fn binRound(x : f32, h : u32) -> i32 {
  return i32(clamp(floor(x + f32(h & 0xffffffu) / 16777216.0), -2.0e9, 2.0e9));
}
// A 64-bit add from two 32-bit atomics: the carry out of the low word, and the
// sign extension of a negative amount, go into the high word.
fn binAdd(i : u32, q : i32) {
  if (q == 0) { return; }
  let uq = bitcast<u32>(q);
  let old = atomicAdd(&bins[i], uq);
  var hi = select(0u, 0xffffffffu, q < 0);
  if (old + uq < old) { hi = hi + 1u; }
  if (hi != 0u) { atomicAdd(&bins[i + 1u], hi); }
}

// What survives of a row at one texel of the target behind the level, as the
// splat's fragment stage has it: -1 cut (behind terrain), else the dimming.
fn binVisible(at : vec2<f32>, occludeAt : f32) -> f32 {
  let dsz = vec2<i32>(textureDimensions(sceneDepth));
  let dc = clamp(vec2<i32>(at * u.depthCfg.w), vec2<i32>(0), dsz - vec2<i32>(1));
  if (u.occlusionCfg.w > 0.5
      && depthBehind(occludeAt, textureLoad(sceneDepth, dc, 0))
      && !depthBehind(occludeAt, textureLoad(structDepth, dc, 0))) {
    return -1.0;
  }
  var vis = 1.0;
  if (u.depthCfg.x > 0.0) {
    if (depthBehind(occludeAt, textureLoad(sceneDepth, dc, 0))) {
      var walls = 1.0;
      let layers = u.occlusionCfg.z;
      if (layers > 0.5 && depthBehind(occludeAt, textureLoad(depthLayer0, dc, 0))) { walls += 1.0; }
      if (layers > 1.5 && depthBehind(occludeAt, textureLoad(depthLayer1, dc, 0))) { walls += 1.0; }
      if (layers > 2.5 && depthBehind(occludeAt, textureLoad(depthLayer2, dc, 0))) { walls += 1.0; }
      var gain = 1.0 - u.depthCfg.x;
      if (walls > 1.5) { gain = gain * pow(u.occlusionCfg.x, walls - 1.0); }
      vis = max(gain, u.occlusionCfg.y);
    }
  }
  return vis;
}

// A workgroup's rows gathered by cell before they reach the grid: rows that
// land together (a crowd, the same place in many matches, a far view) cost the
// grid one atomic a cell and channel instead of one a row. Amounts below 2^23
// only, so 256 of them sum within 32 bits; heavier rows go to the grid alone.
const WG_ROWS = 256u;
const WG_EMPTY = 0xffffffffu;
const WG_SMALL = 8388608;
var<workgroup> wgKey : array<atomic<u32>, 256>;
var<workgroup> wgCount : array<atomic<u32>, 256>;
var<workgroup> wgSum : array<atomic<i32>, 2048>;
var<workgroup> wgBase : array<u32, 256>;

// Where channel k of a cell's sums starts: weight, its x and y offsets, the
// radius, |weight|, then the three colour sums.
fn binAt(k : u32, cell : u32, edge : u32) -> u32 {
  var p = k;
  if (k == 3u) { p = bp.chan.y; } else if (k == 4u) { p = bp.chan.z; } else if (k >= 5u) { p = bp.chan.w + k - 5u; }
  return select(0u, bp.edge.x, edge != 0u) + p * bp.chan.x + cell * 2u;
}

// An amount past the fixed point's 32 bits (a row standing for many: a pre-summed cell of the
// desktop app, a large value weight), added as 64 bits from its float: the high word, then the
// low word rounded without bias, its carry into the high word.
fn binAddF(i : u32, x : f32, h : u32) {
  if (x == 0.0) { return; }
  let hi = floor(x / 4294967296.0);
  let lo = min(floor(x - hi * 4294967296.0 + f32(h & 0xffffu) / 65536.0), 4294967040.0);
  let ulo = u32(lo);
  let old = atomicAdd(&bins[i], ulo);
  var top = bitcast<u32>(i32(hi));
  if (old + ulo < old) { top = top + 1u; }
  if (top != 0u) { atomicAdd(&bins[i + 1u], top); }
}

// A heavy row's amounts, a channel each as the row's fixed-point amounts have them, added wide.
fn binAddWide(cell : u32, edge : u32, w : f32, off : vec2<f32>, r : f32, team : vec3<f32>, h : u32) {
  binAddF(binAt(0u, cell, edge), w * bp.scale.x, h);
  binAddF(binAt(1u, cell, edge), w * off.x * bp.scale.x, binHash(h + 6u));
  binAddF(binAt(2u, cell, edge), w * off.y * bp.scale.x, binHash(h + 7u));
  if ((bp.grid.w & ${BIN_RADIUS}u) != 0u) { binAddF(binAt(3u, cell, edge), abs(w) * r * bp.scale.y, binHash(h + 1u)); }
  if ((bp.grid.w & ${BIN_ABS}u) != 0u) { binAddF(binAt(4u, cell, edge), abs(w) * bp.scale.x, binHash(h + 2u)); }
  if ((bp.grid.w & ${BIN_TEAM}u) != 0u) {
    binAddF(binAt(5u, cell, edge), w * team.x * bp.scale.x, binHash(h + 3u));
    binAddF(binAt(6u, cell, edge), w * team.y * bp.scale.x, binHash(h + 4u));
    binAddF(binAt(7u, cell, edge), w * team.z * bp.scale.x, binHash(h + 5u));
  }
}

@compute @workgroup_size(256)
fn csBin(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>, @builtin(local_invocation_index) li : u32) {
  var out : VsOut;
  let sprite = gid.x + gid.y * nwg.x * 256u;
  // No early return: the workgroup meets at barriers below.
  let outOfRange = sprite >= bitcast<u32>(u.filterRangeA.x);
  let corner = 0u;`,
    'vertex head',
  );
  // Never bound here: binning is not used while rows carry a direction.
  s = swapOnce(
    s,
    `if ((flags & ${FLAG_HAS_DIRS}u) != 0u) { dirQ = (dirs[row >> 2u] >> ((row & 3u) * 8u)) & 0xffu; }`,
    '',
    'direction read',
  );
  const tailFrom = s.indexOf('  var clip = u.viewProj * vec4<f32>(p - u.camCull.xyz, 1.0);');
  if (tailFrom < 0) throw new Error('heat bin shader: splat tail not found');
  const tail = /* wgsl */ `  var clip = u.viewProj * vec4<f32>(p - u.camCull.xyz, 1.0);
  // A row that is not drawn stays in the workgroup until its last barrier, with no amounts.
  var ok = !(outOfRange || reject || fade <= 0.0 || visible <= 0.0 || clip.w <= 0.0);
  // The rasteriser's depth clip, which drops a whole sprite: all its corners share one depth.
  if (clip.z < 0.0 || clip.z > clip.w) { ok = false; }

  var w = 0.0;
  var pixRadius = 0.0;
  var win = vec2<f32>(0.0);
  var vis = 0.0;
  var occludeAt = 0.0;
  var edge = 0u;
  if (ok) {
    let near = u.depthCfg.y;
    let far = u.depthCfg.z;
    var dzdd = 1.0 / max(1e-9, far - near);
    if ((flags & ${FLAG_PERSPECTIVE}u) != 0u) {
      let dist = max(1e-6, clip.w);
      dzdd = (near * far) / max(1e-9, dist * dist * (far - near));
    }
    occludeAt = towardCamera(clip.z / clip.w, u.shape.x * dzdd);

    var denom = 1.0;
    if ((flags & ${FLAG_PERSPECTIVE}u) != 0u) { denom = clip.w; }
    let viewport = u.viewportClamp.xy;
    let trueRadius = u.shape.x * u.shape.y / denom * (viewport.y * 0.5);
    pixRadius = clamp(trueRadius, u.viewportClamp.z, u.viewportClamp.w);
    w = sgn * fade;
    if ((flags & ${FLAG_CONSERVE}u) != 0u) {
      let ratio = trueRadius / max(1e-6, pixRadius);
      w = w * ratio * ratio;
    }
    // Where the sprite's centre lands, in texels of the target.
    let ndc = clip.xy / clip.w;
    win = vec2<f32>((ndc.x * 0.5 + 0.5) * viewport.x, (0.5 - ndc.y * 0.5) * viewport.y);

    if (win.x + pixRadius < 0.0 || win.y + pixRadius < 0.0 || win.x - pixRadius > viewport.x || win.y - pixRadius > viewport.y) { ok = false; }
  }

  if (ok) {
    // Behind the level, at the centre. A sprite whose texels differ in that -
    // across a wall's edge - is partly dimmed by the splat, so it is splatted:
    // the rim is sampled at eight points, which at the radii binned is every
    // edge that matters.
    let big = pixRadius > ${BIN_RMAX.toFixed(1)};
    vis = binVisible(win, occludeAt);
    var straddles = false;
    if (!big && (u.occlusionCfg.w > 0.5 || u.depthCfg.x > 0.0)) {
      for (var k = 0u; k < 8u; k++) {
        let a = f32(k) * 0.78539816;
        if (binVisible(win + vec2<f32>(cos(a), sin(a)) * pixRadius * 0.98, occludeAt) != vis) { straddles = true; break; }
      }
    }
    if (straddles && !big && bp.edge.z != 0u) {
      // Binned with its depth instead (the edge class): the fold tests that against each
      // texel's, as the splat's fragments do. Its centre may be hidden and its rim not.
      edge = 1u;
    } else if (big || straddles) {
      // Splatted exactly from the list.
      let slot = u.filterModes.w;
      let at = atomicAdd(&list[slot], 1u);
      if (at < atomicLoad(&list[${BIN_SLOTS}u + slot])) {
        atomicStore(&list[${LIST_HEAD}u + u.filterModes.y + at], row);
        ok = false;
      } else if (big) {
        // The list is full: binned, a large one at the largest radius that folds
        // with its heat kept by area, one across an edge as its centre has it.
        let s = pixRadius / ${BIN_RMAX.toFixed(1)};
        w = w * s * s;
        pixRadius = ${BIN_RMAX.toFixed(1)};
      }
    }
    if (edge == 0u && vis <= 0.0) { ok = false; }
  }

  var cell = 0u;
  if (ok) {
    let apron = f32(bp.grid.z);
    let g = floor(win) + vec2<f32>(apron);
    if (g.x < 0.0 || g.y < 0.0 || g.x >= f32(bp.grid.x) || g.y >= f32(bp.grid.y)) {
      ok = false;
    } else {
      w = w * visible * select(vis, 1.0, edge != 0u);
      cell = u32(g.y) * bp.grid.x + u32(g.x);
    }
  }

  // The row's amounts in fixed point, a channel each (see binAt); 0 where a channel is off.
  var q = array<i32, 8>(0, 0, 0, 0, 0, 0, 0, 0);
  if (ok) {
    let h = binHash(row * 2654435761u + u.filterModes.z * 40503u + 1u);
    q[0] = binRound(w * bp.scale.x, h);
    // Where in the cell the weight lies, for the fold's first-moment term.
    let off = win - floor(win) - vec2<f32>(0.5);
    q[1] = binRound(w * off.x * bp.scale.x, binHash(h + 6u));
    q[2] = binRound(w * off.y * bp.scale.x, binHash(h + 7u));
    if ((bp.grid.w & ${BIN_RADIUS}u) != 0u) { q[3] = binRound(abs(w) * pixRadius * bp.scale.y, binHash(h + 1u)); }
    if ((bp.grid.w & ${BIN_ABS}u) != 0u) { q[4] = binRound(abs(w) * bp.scale.x, binHash(h + 2u)); }
    if ((bp.grid.w & ${BIN_TEAM}u) != 0u) {
      q[5] = binRound(w * out.teamAB.x * bp.scale.x, binHash(h + 3u));
      q[6] = binRound(w * out.teamAB.y * bp.scale.x, binHash(h + 4u));
      q[7] = binRound(w * out.teamAB.z * bp.scale.x, binHash(h + 5u));
    }
  }
  var small = ok;
  for (var k = 0u; k < 8u; k++) { if (abs(q[k]) >= WG_SMALL) { small = false; } }

  atomicStore(&wgKey[li], WG_EMPTY);
  atomicStore(&wgCount[li], 0u);
  for (var k = 0u; k < 8u; k++) { atomicStore(&wgSum[k * WG_ROWS + li], 0); }
  workgroupBarrier();
  // Gathered: a slot for the cell (open addressing), the row's place among its
  // cell's rows, and its amounts into the slot's sums.
  var at = 0u;
  var rank = 0u;
  // The gathering key: the cell and whether its rows are across a depth edge.
  let mine = cell * 2u + edge;
  if (small) {
    at = binHash(mine) % WG_ROWS;
    loop {
      let r = atomicCompareExchangeWeak(&wgKey[at], WG_EMPTY, mine);
      if (r.exchanged || r.old_value == mine) { break; }
      if (r.old_value != WG_EMPTY) { at = (at + 1u) % WG_ROWS; }
    }
    rank = atomicAdd(&wgCount[at], select(1u, bp.sparse.z + 1u, u.binCfg.x > 0.5));
    for (var k = 0u; k < 8u; k++) { if (q[k] != 0) { atomicAdd(&wgSum[k * WG_ROWS + at], q[k]); } }
  }
  workgroupBarrier();
  // One invocation a gathered cell: its count and sums into the grid.
  let key = atomicLoad(&wgKey[li]);
  if (key != WG_EMPTY) {
    wgBase[li] = atomicAdd(&bins[bp.sparse.x + (key >> 1u)], atomicLoad(&wgCount[li]));
    for (var k = 0u; k < 8u; k++) { binAdd(binAt(k, key >> 1u, key & 1u), atomicLoad(&wgSum[k * WG_ROWS + li])); }
  }
  workgroupBarrier();
  var nth = WG_EMPTY;
  if (small) {
    nth = wgBase[at] + rank;
  } else if (ok) {
    // A row heavier than a half float holds (65504) makes its cell dense: folded from the sums,
    // never from a slot that would hold it at 65000. So does a pre-summed cell (binCfg.x): drawn
    // as one exact row it would cost the fold up to 8 kernel taps a cell where its rows cost one.
    nth = atomicAdd(&bins[bp.sparse.x + cell], select(1u, bp.sparse.z + 1u, abs(w) > 65000.0 || u.binCfg.x > 0.5));
    if (abs(w) * max(bp.scale.x, pixRadius * bp.scale.y) >= 2.0e9) {
      binAddWide(cell, edge, w, win - floor(win) - vec2<f32>(0.5), pixRadius, out.teamAB, binHash(row * 2654435761u + u.filterModes.z * 40503u + 1u));
    } else {
      for (var k = 0u; k < 8u; k++) { binAdd(binAt(k, cell, edge), q[k]); }
    }
  }
  // A cell's rows across an edge are tested at the depth of the nearest of them.
  if (ok && edge != 0u) { atomicMax(&bins[bp.edge.y + cell], bitcast<u32>(max(occludeAt, 0.0))); }
  // The first rows of a cell exactly: where in it, how heavy, how wide, what colour.
  // Position to a 256th of a texel, weight and radius as halves, and with team
  // colours the colour: two words a slot, three.
  if (ok && nth < bp.sparse.z) {
    let slot = bp.sparse.y + (cell * bp.sparse.z + nth) * bp.sparse.w;
    let f = clamp(win - floor(win), vec2<f32>(0.0), vec2<f32>(255.0 / 256.0));
    let light = u32(clamp(out.teamAB.z, 0.0, 1.0) * 65535.0 + 0.5);
    atomicStore(&bins[slot], u32(f.x * 256.0) | (u32(f.y * 256.0) << 8u) | (light << 16u));
    // A half tops out at 65504; a heavier row (a value weight) is held there.
    atomicStore(&bins[slot + 1u], pack2x16float(vec2<f32>(clamp(w, -65000.0, 65000.0), pixRadius)));
    if ((bp.grid.w & ${BIN_TEAM}u) != 0u) { atomicStore(&bins[slot + 2u], pack2x16float(out.teamAB.xy)); }
    // Its own depth where it is across an edge, 0 where its centre decided.
    if (bp.edge.z != 0u) { atomicStore(&bins[slot + bp.sparse.w - 1u], select(0u, bitcast<u32>(max(occludeAt, 1e-30)), edge != 0u)); }
  }
}
`;
  return s.slice(0, tailFrom) + tail;
}

/** The splat for the rows the bin pass listed: row from the list instead of a block. */
export function listHeatWgsl(): string {
  return swapOnce(
    HEAT_WGSL,
    'let row = blockStarts[u.filterCfg.y + block] + local;',
    `let row = blockStarts[${LIST_HEAD}u + u.filterModes.y + sprite];`,
    'row',
  );
}

/** The grid in floats, its mean radius per cell, and the largest kernel reach a tile. */
export const RESOLVE_WGSL = /* wgsl */ `
${PARAMS_WGSL}
@group(0) @binding(0) var<uniform> bp : BinParams;
@group(0) @binding(1) var<storage, read> bins : array<u32>;
@group(0) @binding(2) var<storage, read_write> tiles : array<u32>;
@group(0) @binding(3) var sums : texture_storage_2d<rgba32float, write>;
@group(0) @binding(4) var radii : texture_storage_2d<rgba32float, write>;
@group(0) @binding(6) var edgeSums : texture_storage_2d<rgba32float, write>;
@group(0) @binding(7) var edgeRadii : texture_storage_2d<rgba32float, write>;
// The fold's coarse cells (FOLD_COARSE_RATIO): each tile's 8 x 8 blocks of 2 x 2 cells, then
// (after all tiles' of those) its 4 x 4 blocks of 4 x 4, ${COARSE_FLOATS} floats each.
@group(0) @binding(8) var<storage, read_write> coarse : array<vec4<f32>>;

var<workgroup> reach : atomic<u32>;
// Each cell's part of the coarse cells: its channels' sums; |w|, |w| x its position (x, y), |w| x
// its radius; its least radius (-1: rows across a depth edge, never folded coarse; 1e9: no rows).
var<workgroup> wgS : array<vec4<f32>, ${TILE * TILE}>;
var<workgroup> wgP : array<vec4<f32>, ${TILE * TILE}>;
// |w| x its position's square (x x, y y, x y), in the tile's own coordinates.
var<workgroup> wgV : array<vec4<f32>, ${TILE * TILE}>;
var<workgroup> wgMin : array<f32, ${TILE * TILE}>;
// Its largest radius.
var<workgroup> wgMax : array<f32, ${TILE * TILE}>;
// Each block's largest reach (the tile's 4 x 4 blocks), for the fold's skip.
var<workgroup> blockReach : array<atomic<u32>, ${(TILE / BIN_BLOCK) ** 2}>;

fn wide(i : u32) -> f32 {
  let lo = bins[i];
  let hi = bins[i + 1u];
  if (hi == 0u) { return f32(lo); }
  // Small negatives exactly, rather than as a difference of two huge numbers.
  if (hi == 0xffffffffu) { return -f32(0u - lo); }
  return f32(bitcast<i32>(hi)) * 4294967296.0 + f32(lo);
}

@compute @workgroup_size(${TILE}, ${TILE})
fn csResolve(@builtin(global_invocation_id) g : vec3<u32>, @builtin(local_invocation_index) li : u32, @builtin(local_invocation_id) lid : vec3<u32>, @builtin(workgroup_id) wg : vec3<u32>) {
  if (li == 0u) { atomicStore(&reach, 0u); }
  if (li < ${(TILE / BIN_BLOCK) ** 2}u) { atomicStore(&blockReach[li], 0u); }
  workgroupBarrier();
  // This cell's reach: the farthest texel (in cells, each axis) its rows add to.
  var cr = 0u;
  // Its part of the coarse cells (wgS, wgP, wgMin).
  var aS = vec4<f32>(0.0);
  var aP = vec4<f32>(0.0);
  var aV = vec4<f32>(0.0);
  var aMin = 1e9;
  var aMax = 0.0;
  if (g.x < bp.grid.x && g.y < bp.grid.y) {
    let cell = g.y * bp.grid.x + g.x;
    let plane = bp.chan.x;
    let count = bins[bp.sparse.x + cell];
    let dense = count > bp.sparse.z;
    let w = wide(cell * 2u) / bp.scale.x;
    var a = abs(w);
    if ((bp.grid.w & ${BIN_ABS}u) != 0u) { a = wide(bp.chan.z * plane + cell * 2u) / bp.scale.x; }
    var r = 0.0;
    var sum = vec4<f32>(w, 0.0, 0.0, 0.0);
    // The rows across a depth edge, a dense cell's: their own sums, radius and depth.
    var eSum = vec4<f32>(0.0);
    var eRad = vec4<f32>(0.0);
    if (dense && bp.edge.z != 0u) {
      let e = bp.edge.x;
      let ew = wide(e + cell * 2u) / bp.scale.x;
      var ea = abs(ew);
      if ((bp.grid.w & ${BIN_ABS}u) != 0u) { ea = wide(e + bp.chan.z * plane + cell * 2u) / bp.scale.x; }
      if (ea > 0.0) {
        var er = bp.scale.z;
        if ((bp.grid.w & ${BIN_RADIUS}u) != 0u) { er = (wide(e + bp.chan.y * plane + cell * 2u) / bp.scale.y) / ea; }
        er = clamp(er, 1e-3, ${BIN_RMAX.toFixed(1)});
        eSum = vec4<f32>(ew, 0.0, 0.0, 0.0);
        if ((bp.grid.w & ${BIN_TEAM}u) != 0u) {
          let t = e + bp.chan.w * plane + cell * 2u;
          eSum = vec4<f32>(ew, wide(t) / bp.scale.x, wide(t + plane) / bp.scale.x, wide(t + plane * 2u) / bp.scale.x);
        }
        eRad = vec4<f32>(er, wide(e + plane + cell * 2u) / bp.scale.x, wide(e + plane * 2u + cell * 2u) / bp.scale.x, bitcast<f32>(bins[bp.edge.y + cell]));
        cr = max(cr, u32(floor(er + 0.5)));
        // Rows across a depth edge are tested at each texel: their block is never folded coarse.
        aMin = -1.0;
      }
    }
    if (count > 0u && count <= bp.sparse.z) {
      // Folded from its rows: marked by their count, negative.
      r = -f32(count);
      var m = 0u;
      for (var k = 0u; k < count; k++) {
        let at = bp.sparse.y + (cell * bp.sparse.z + k) * bp.sparse.w;
        let pq = bins[at];
        let wr = unpack2x16float(bins[at + 1u]);
        m = max(m, u32(floor(wr.y + 0.5)));
        // As the fold draws the row: its weight on each channel, where in the cell it lies.
        var ab = vec2<f32>(0.0);
        if ((bp.grid.w & ${BIN_TEAM}u) != 0u) { ab = unpack2x16float(bins[at + 2u]); }
        aS += wr.x * vec4<f32>(1.0, ab.x, ab.y, f32(pq >> 16u) / 65535.0);
        let f = (vec2<f32>(f32(pq & 0xffu), f32((pq >> 8u) & 0xffu)) + vec2<f32>(0.5)) / 256.0;
        let p = vec2<f32>(lid.xy) + f;
        aP += abs(wr.x) * vec4<f32>(1.0, p, wr.y);
        aV += abs(wr.x) * vec4<f32>(p.x * p.x, p.y * p.y, p.x * p.y, 0.0);
        if (bp.edge.z != 0u && bins[at + bp.sparse.w - 1u] != 0u) { aMin = -1.0; }
        if (aMin >= 0.0) { aMin = min(aMin, wr.y); }
        aMax = max(aMax, wr.y);
      }
      cr = max(cr, m);
    } else if (count > 0u && a > 0.0) {
      r = bp.scale.z;
      if ((bp.grid.w & ${BIN_RADIUS}u) != 0u) { r = (wide(bp.chan.y * plane + cell * 2u) / bp.scale.y) / a; }
      r = clamp(r, 1e-3, ${BIN_RMAX.toFixed(1)});
      if ((bp.grid.w & ${BIN_TEAM}u) != 0u) {
        let t = bp.chan.w * plane + cell * 2u;
        sum = vec4<f32>(w, wide(t) / bp.scale.x, wide(t + plane) / bp.scale.x, wide(t + plane * 2u) / bp.scale.x);
      }
      cr = max(cr, u32(floor(r + 0.5)));
      // At its rows' mean offset in the cell (their first moment over their weight).
      let m = vec2<f32>(wide(plane + cell * 2u), wide(plane * 2u + cell * 2u)) / bp.scale.x;
      let off = select(vec2<f32>(0.0), clamp(m / w, vec2<f32>(-0.5), vec2<f32>(0.5)), abs(w) > 0.0);
      aS = sum;
      let p = vec2<f32>(lid.xy) + vec2<f32>(0.5) + off;
      aP = a * vec4<f32>(1.0, p, r);
      // Its rows spread over the cell as the cell's own fold takes them: evenly.
      aV = a * vec4<f32>(p.x * p.x + ${(1 / 12).toFixed(6)}, p.y * p.y + ${(1 / 12).toFixed(6)}, p.x * p.y, 0.0);
      if (aMin >= 0.0) { aMin = min(aMin, r); }
      aMax = max(aMax, r);
    }
    if (cr > 0u) {
      atomicMax(&reach, cr);
      atomicMax(&blockReach[(lid.y / ${BIN_BLOCK}u) * ${TILE / BIN_BLOCK}u + lid.x / ${BIN_BLOCK}u], cr);
    }
    textureStore(sums, vec2<i32>(g.xy), sum);
    // .w: 1 where the cell has rows across a depth edge in the edge textures.
    textureStore(radii, vec2<i32>(g.xy), vec4<f32>(r, wide(plane + cell * 2u) / bp.scale.x, wide(plane * 2u + cell * 2u) / bp.scale.x, select(0.0, 1.0, eRad.x > 0.0)));
    textureStore(edgeSums, vec2<i32>(g.xy), eSum);
    textureStore(edgeRadii, vec2<i32>(g.xy), eRad);
  }
  wgS[li] = aS;
  wgP[li] = aP;
  wgV[li] = aV;
  wgMin[li] = aMin;
  wgMax[li] = aMax;
  workgroupBarrier();
  // The tile's coarse cells: 64 blocks of 2 x 2 cells (invocations 0-63), 16 of 4 x 4 (64-79).
  if (li < 80u) {
    let big = li >= 64u;
    let k = select(li, li - 64u, big);
    let side = select(2u, 4u, big);
    let per = ${TILE}u / side;
    let o = vec2<u32>(k % per, k / per) * side;
    var cS = vec4<f32>(0.0);
    var cP = vec4<f32>(0.0);
    var cV = vec4<f32>(0.0);
    var cMin = 1e9;
    var cMax = 0.0;
    for (var y = 0u; y < side; y++) {
      for (var x = 0u; x < side; x++) {
        let j = (o.y + y) * ${TILE}u + o.x + x;
        cS += wgS[j];
        cP += wgP[j];
        cV += wgV[j];
        let mn = wgMin[j];
        cMax = max(cMax, wgMax[j]);
        cMin = select(min(cMin, mn), -1.0, mn < 0.0 || cMin < 0.0);
      }
    }
    let n = max(cP.x, 1e-30);
    let tile = wg.y * bp.tiles.x + wg.x;
    let blocks = bp.tiles.x * bp.tiles.y * ${(TILE / 2) ** 2}u;
    let at = select(tile * ${(TILE / 2) ** 2}u + k, blocks + tile * ${(TILE / 4) ** 2}u + k, big);
    let m = cP.yz / n;
    let v = cV.xyz / n - vec3<f32>(m.x * m.x, m.y * m.y, m.x * m.y);
    coarse[at * 3u] = cS;
    coarse[at * 3u + 1u] = vec4<f32>(vec2<f32>(wg.xy * ${TILE}u) + m, cP.w / n, cMin);
    coarse[at * 3u + 2u] = vec4<f32>(max(v.xy, vec2<f32>(0.0)), v.z, cMax);
  }
  if (li == 0u) { tiles[wg.y * bp.tiles.x + wg.x] = atomicLoad(&reach); }
  if (li < ${(TILE / BIN_BLOCK) ** 2}u) {
    let b = vec2<u32>(wg.x * ${TILE / BIN_BLOCK}u + li % ${TILE / BIN_BLOCK}u, wg.y * ${TILE / BIN_BLOCK}u + li / ${TILE / BIN_BLOCK}u);
    tiles[bp.tiles.x * bp.tiles.y + b.y * bp.tiles.x * ${TILE / BIN_BLOCK}u + b.x] = atomicLoad(&blockReach[li]);
  }
}

// Each tile's reach becomes the most any cell within ${BIN_RMAX} of it reaches (the tiles two
// round it), and its blocks' reach is copied beside it for the fold.
@group(0) @binding(5) var<storage, read_write> reachOut : array<u32>;

@compute @workgroup_size(8, 8)
fn csDilate(@builtin(global_invocation_id) g : vec3<u32>) {
  if (g.x >= bp.tiles.x || g.y >= bp.tiles.y) { return; }
  let nt = bp.tiles.x * bp.tiles.y;
  let bw = bp.tiles.x * ${TILE / BIN_BLOCK}u;
  for (var k = 0u; k < ${(TILE / BIN_BLOCK) ** 2}u; k++) {
    let b = (g.y * ${TILE / BIN_BLOCK}u + k / ${TILE / BIN_BLOCK}u) * bw + g.x * ${TILE / BIN_BLOCK}u + k % ${TILE / BIN_BLOCK}u;
    reachOut[nt + b] = tiles[nt + b];
  }
  var m = 0u;
  for (var dy = -${Math.ceil(BIN_RMAX / TILE)}; dy <= ${Math.ceil(BIN_RMAX / TILE)}; dy++) {
    for (var dx = -${Math.ceil(BIN_RMAX / TILE)}; dx <= ${Math.ceil(BIN_RMAX / TILE)}; dx++) {
      let x = i32(g.x) + dx;
      let y = i32(g.y) + dy;
      if (x < 0 || y < 0 || x >= i32(bp.tiles.x) || y >= i32(bp.tiles.y)) { continue; }
      m = max(m, tiles[u32(y) * bp.tiles.x + u32(x)]);
    }
  }
  reachOut[g.y * bp.tiles.x + g.x] = m;
}
`;

/**
 * The kernel averaged over a cell, `K_eff(ox, oy; r)`: the expected splat at a
 * texel offset (ox, oy) from the cell of a row of radius r anywhere in it. A
 * table over radius steps; the fold interpolates between two.
 */
export const LUT_WGSL = /* wgsl */ `
struct LutParams {
  // centre intensity, edge intensity, falloff, flags (rowCfg.w bits)
  shape : vec4<f32>,
};
@group(0) @binding(0) var<uniform> lp : LutParams;
// K_eff, then its first moment along x: J(o) = mean over the cell of u.x K(|o - u| / r).
@group(0) @binding(1) var<storage, read_write> lut : array<f32>;
@group(0) @binding(2) var curveTex : texture_2d<f32>;
@group(0) @binding(3) var curveSamp : sampler;

fn kernel(d : f32) -> f32 {
  if (d > 1.0) { return 0.0; }
  let flags = u32(lp.shape.w);
  var t : f32;
  if ((flags & ${FLAG_USE_CURVE}u) != 0u) {
    t = textureSampleLevel(curveTex, curveSamp, vec2<f32>(mix(${CURVE_U0}, ${CURVE_U1}, d), 0.5), 0.0).r;
  } else {
    t = pow(1.0 - d, lp.shape.z);
    if ((flags & ${FLAG_SMOOTH_RAMP}u) != 0u) { t = smoothstep(0.0, 1.0, t); }
  }
  return mix(lp.shape.y, lp.shape.x, t);
}

@compute @workgroup_size(64)
fn csLut(@builtin(global_invocation_id) g : vec3<u32>) {
  let n = ${LUT_LEVELS * LUT_SIDE * LUT_SIDE}u;
  if (g.x >= n) { return; }
  let level = g.x / ${LUT_SIDE * LUT_SIDE}u;
  let rest = g.x % ${LUT_SIDE * LUT_SIDE}u;
  let oy = f32(rest / ${LUT_SIDE}u);
  let ox = f32(rest % ${LUT_SIDE}u);
  let r = f32(level) * ${LUT_STEP};
  var sum = 0.0;
  var first = 0.0;
  if (r > 0.0) {
    for (var j = 0u; j < 32u; j++) {
      for (var i = 0u; i < 32u; i++) {
        let du = (f32(i) + 0.5) / 32.0 - 0.5;
        let dv = (f32(j) + 0.5) / 32.0 - 0.5;
        let k = kernel(length(vec2<f32>(ox - du, oy - dv)) / r);
        sum += k;
        first += du * k;
      }
    }
  }
  lut[g.x] = sum / 1024.0;
  lut[n + g.x] = first / 1024.0;
}
`;

/** The fold: each texel gathers the cells within reach, through the averaged kernel. */
export const FOLD_WGSL = /* wgsl */ `
${PARAMS_WGSL}
@group(0) @binding(0) var<uniform> bp : BinParams;
@group(0) @binding(1) var sums : texture_2d<f32>;
@group(0) @binding(2) var radii : texture_2d<f32>;
@group(0) @binding(3) var<storage, read> reach : array<u32>;
@group(0) @binding(4) var<storage, read> lut : array<f32>;
@group(0) @binding(7) var<storage, read> bins : array<u32>;
@group(0) @binding(8) var curveTex : texture_2d<f32>;
@group(0) @binding(9) var curveSamp : sampler;
@group(0) @binding(10) var edgeSums : texture_2d<f32>;
@group(0) @binding(11) var edgeRadii : texture_2d<f32>;
@group(0) @binding(12) var sceneDepth : texture_depth_2d;
@group(0) @binding(13) var structDepth : texture_depth_2d;
@group(0) @binding(14) var depthLayer0 : texture_depth_2d;
@group(0) @binding(15) var depthLayer1 : texture_depth_2d;
@group(0) @binding(16) var depthLayer2 : texture_depth_2d;
// The coarse cells the resolve pass wrote (its binding 8).
@group(0) @binding(17) var<storage, read> coarse : array<vec4<f32>>;

// This texel's depths, for the rows across a depth edge (binVisible at one texel).
var<private> dScene : f32;
var<private> dStruct : f32;
var<private> dLayer : vec3<f32>;

// What survives at this texel of a row at depth z: 0 cut, else the dimming (the splat's fsHeat).
fn texelVisible(z : f32) -> f32 {
  if (bp.occ2.x > 0.5 && z < dScene && !(z < dStruct)) { return 0.0; }
  if (bp.occ.x > 0.0 && z < dScene) {
    var walls = 1.0;
    let layers = bp.occ.w;
    if (layers > 0.5 && z < dLayer.x) { walls += 1.0; }
    if (layers > 1.5 && z < dLayer.y) { walls += 1.0; }
    if (layers > 2.5 && z < dLayer.z) { walls += 1.0; }
    var gain = 1.0 - bp.occ.x;
    if (walls > 1.5) { gain = gain * pow(bp.occ.y, walls - 1.0); }
    return max(gain, bp.occ.z);
  }
  return 1.0;
}

// The splat's ramp (fsHeat), for the rows a sparse cell keeps.
fn kernel(d : f32) -> f32 {
  if (d > 1.0) { return 0.0; }
  let flags = u32(bp.kern.w);
  var t : f32;
  if ((flags & ${FLAG_USE_CURVE}u) != 0u) {
    t = textureSampleLevel(curveTex, curveSamp, vec2<f32>(mix(${CURVE_U0}, ${CURVE_U1}, d), 0.5), 0.0).r;
  } else {
    // Never below 0: the coarse cells' kernel(d + h) at the rim, its sum folded into 1 - d - h by the
    // compiler, came out a hair negative and pow of it NaN (two texels in 65536, tests/presum.rs).
    t = pow(max(1.0 - d, 0.0), bp.kern.z);
    if ((flags & ${FLAG_SMOOTH_RAMP}u) != 0u) { t = smoothstep(0.0, 1.0, t); }
  }
  return mix(bp.kern.y, bp.kern.x, t);
}

@vertex
fn vsFold(@builtin(vertex_index) vid : u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((vid & 1u) << 1u), f32(vid & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fsFold(@builtin(position) pos : vec4<f32>) -> @location(0) vec4<f32> {
  let apron = i32(bp.grid.z);
  let g = vec2<i32>(pos.xy) + vec2<i32>(apron);
  let reachHere = i32(reach[u32(g.y / ${TILE}) * bp.tiles.x + u32(g.x / ${TILE})]);
  if (reachHere == 0) { discard; }
  if (bp.edge.z != 0u) {
    let dsz = vec2<i32>(textureDimensions(sceneDepth));
    let dc = clamp(vec2<i32>(pos.xy * bp.occ2.y), vec2<i32>(0), dsz - vec2<i32>(1));
    dScene = textureLoad(sceneDepth, dc, 0);
    dStruct = textureLoad(structDepth, dc, 0);
    dLayer = vec3<f32>(textureLoad(depthLayer0, dc, 0), textureLoad(depthLayer1, dc, 0), textureLoad(depthLayer2, dc, 0));
  }
  var acc = vec4<f32>(0.0);
  // By blocks of ${BIN_BLOCK} x ${BIN_BLOCK} cells: a block whose cells reach no farther than it lies
  // from this texel is skipped unread, and in the others only the cells within their reach
  // are read. A row near the camera makes the tile's reach wide; the cells round it mostly
  // reach a few texels, and gathering all of them cost the fold the square of that reach.
  let nt = bp.tiles.x * bp.tiles.y;
  let bw = i32(bp.tiles.x * ${TILE / BIN_BLOCK}u);
  let lo = (g - vec2<i32>(reachHere)) / ${BIN_BLOCK};
  let hi = (g + vec2<i32>(reachHere)) / ${BIN_BLOCK};
  // FOLD_COARSE_RATIO, 0 for every cell on its own; negative: the coarse cells without their spread.
  let ratio = abs(bp.occ2.z);
  for (var by = lo.y; by <= hi.y; by++) {
    let y0 = by * ${BIN_BLOCK};
    let ry = max(0, max(y0 - g.y, g.y - (y0 + ${BIN_BLOCK - 1})));
    for (var bx = lo.x; bx <= hi.x; bx++) {
      let x0 = bx * ${BIN_BLOCK};
      let rx = max(0, max(x0 - g.x, g.x - (x0 + ${BIN_BLOCK - 1})));
      let lim = min(i32(reach[nt + u32(by * bw + bx)]), reachHere);
      if (lim < max(rx, ry)) { continue; }
      let cLo = max(vec2<i32>(x0, y0), g - vec2<i32>(lim));
      let cHi = min(vec2<i32>(x0, y0) + vec2<i32>(${BIN_BLOCK - 1}), g + vec2<i32>(lim));
      if (ratio <= 0.0) {
        acc += cellsHeat(g, cLo, cHi);
        continue;
      }
      // Where every row in the block is wider than ratio times it, the block is one point: its
      // sums at their mean position with their mean radius; else so its 2 x 2 parts each.
      let tile = u32(by / ${TILE / BIN_BLOCK}) * bp.tiles.x + u32(bx / ${TILE / BIN_BLOCK});
      let big = nt * ${(TILE / 2) ** 2}u + tile * ${(TILE / 4) ** 2}u + u32((by % ${TILE / BIN_BLOCK}) * ${TILE / BIN_BLOCK} + bx % ${TILE / BIN_BLOCK});
      if (coarseFits(g, big, vec2<i32>(x0, y0), ${BIN_BLOCK}, ratio)) {
        acc += coarseHeat(g, big);
        continue;
      }
      for (var j = 0; j < 2; j++) {
        for (var i = 0; i < 2; i++) {
          let s = vec2<i32>(bx * 2 + i, by * 2 + j);
          let at = tile * ${(TILE / 2) ** 2}u + u32((s.y % ${TILE / 2}) * ${TILE / 2} + s.x % ${TILE / 2});
          if (coarseFits(g, at, s * 2, 2, ratio)) {
            acc += coarseHeat(g, at);
            continue;
          }
          let lo2 = max(cLo, s * 2);
          let hi2 = min(cHi, s * 2 + vec2<i32>(1));
          if (lo2.x <= hi2.x && lo2.y <= hi2.y) { acc += cellsHeat(g, lo2, hi2); }
        }
      }
    }
  }
  acc = acc * bp.scale.w;
  if ((bp.grid.w & ${BIN_TEAM}u) != 0u) { return acc; }
  return vec4<f32>(acc.x, 0.0, 0.0, acc.x * ${TEAM_LIGHTNESS});
}

// The heat at texel g of the cells cLo..cHi.
fn cellsHeat(g : vec2<i32>, cLo : vec2<i32>, cHi : vec2<i32>) -> vec4<f32> {
  var acc = vec4<f32>(0.0);
  for (var cy = cLo.y; cy <= cHi.y; cy++) {
    for (var cx = cLo.x; cx <= cHi.x; cx++) {
      let dx = cx - g.x;
      let dy = cy - g.y;
      let c = vec2<i32>(cx, cy);
      let rad = textureLoad(radii, c, 0);
      let r = rad.r;
      if (r == 0.0 && rad.w == 0.0) { continue; }
      if (r < 0.0) {
        let n = u32(-r);
        for (var k = 0u; k < n; k++) {
          let at = bp.sparse.y + ((u32(c.y) * bp.grid.x + u32(c.x)) * bp.sparse.z + k) * bp.sparse.w;
          let pq = bins[at];
          let f = (vec2<f32>(f32(pq & 0xffu), f32((pq >> 8u) & 0xffu)) + vec2<f32>(0.5)) / 256.0;
          let wr = unpack2x16float(bins[at + 1u]);
          // The texel is -(dx, dy) from the cell: the cell is what is gathered.
          let d = length(vec2<f32>(f32(-dx), f32(-dy)) + vec2<f32>(0.5) - f) / max(wr.y, 1e-6);
          if (d > 1.0) { continue; }
          let v = kernel(d) * wr.x;
          var ab = vec2<f32>(0.0);
          if ((bp.grid.w & ${BIN_TEAM}u) != 0u) { ab = unpack2x16float(bins[at + 2u]); }
          var seen = 1.0;
          if (bp.edge.z != 0u) {
            let z = bins[at + bp.sparse.w - 1u];
            if (z != 0u) { seen = texelVisible(bitcast<f32>(z)); }
          }
          acc += v * seen * vec4<f32>(1.0, ab.x, ab.y, f32(pq >> 16u) / 65535.0);
        }
        continue;
      }
      if (r > 0.0) { acc += cellHeat(dx, dy, r, rad, textureLoad(sums, c, 0)); }
      if (rad.w != 0.0) {
        let er = textureLoad(edgeRadii, c, 0);
        acc += cellHeat(dx, dy, er.x, er, textureLoad(edgeSums, c, 0)) * texelVisible(er.w);
      }
    }
  }
  return acc;
}

// Whether the block of side cells at o is folded as one at texel g: every row in it at least ratio
// times the side wide, the texel at least a side away (the kernel's peak is where one point for
// the block is furthest from its rows), and with a hard edge (kern.y) every row's sprite covering
// the texel, none cut by its edge.
fn coarseFits(g : vec2<i32>, at : u32, o : vec2<i32>, side : i32, ratio : f32) -> bool {
  let minR = coarse[at * 3u + 1u].w;
  // No rows: nothing to fold (coarseHeat adds none).
  if (minR > 1e8) { return true; }
  let n = f32(side);
  if (minR < n * ratio) { return false; }
  let t = vec2<f32>(g) + vec2<f32>(0.5);
  let lo = vec2<f32>(o);
  let hi = lo + vec2<f32>(n);
  let near = length(max(max(lo - t, t - hi), vec2<f32>(0.0)));
  // Out of every row's reach: none adds (coarseHeat neither: its mean is as far and its radius no wider).
  if (near >= coarse[at * 3u + 2u].w) { return true; }
  if (near < n) { return false; }
  // Every row's sprite over the texel: a point for them is off where some of them end, at their rim.
  return length(max(abs(t - lo), abs(t - hi))) <= minR;
}

// A coarse cell's heat at texel g: its sums through the kernel at its mean position and radius, with
// the rows' spread c round it through the kernel's curvature there (the second term of the kernel's
// Taylor series, which a point for many rows leaves out: about 1 % of the heat at 2 x 2 cells of
// 8-texel rows, as one sign, and it adds up over the blocks).
fn coarseHeat(g : vec2<i32>, at : u32) -> vec4<f32> {
  let q = coarse[at * 3u + 1u];
  if (q.w > 1e8) { return vec4<f32>(0.0); }
  let v = vec2<f32>(g) + vec2<f32>(0.5) - q.xy;
  let rho = length(v);
  let d = rho / q.z;
  if (d >= 1.0) { return vec4<f32>(0.0); }
  var k = kernel(d);
  let h = ${COARSE_STEP};
  if (d > h && d + h <= 1.0 && bp.occ2.z > 0.0) {
    let c = coarse[at * 3u + 2u];
    let u = v / rho;
    // The spread along the way to the texel, and across it.
    let along = u.x * u.x * c.x + u.y * u.y * c.y + 2.0 * u.x * u.y * c.z;
    let kp = kernel(d + h);
    let km = kernel(d - h);
    let f1 = (kp - km) / (2.0 * h * q.z);
    let f2 = (kp + km - 2.0 * k) / (h * h * q.z * q.z);
    let corr = 0.5 * (f2 * along + f1 / rho * max(c.x + c.y - along, 0.0));
    // A term of the series, small beside the kernel's peak; anything else (not a number) is left out.
    if (abs(corr) < abs(bp.kern.x) + abs(bp.kern.y) + 1e-30) { k += corr; }
  }
  return k * coarse[at * 3u];
}

// A dense cell's heat at the texel -(dx, dy) from it: its rows' sums through the averaged
// kernel of their mean radius r, and their first moment (m.yz).
fn cellHeat(dx : i32, dy : i32, r : f32, m : vec4<f32>, sum : vec4<f32>) -> vec4<f32> {
      let ax = abs(dx);
      let ay = abs(dy);
      let s = i32(floor(r + 0.5));
      if (ax > s || ay > s) { return vec4<f32>(0.0); }
      let f = min(r / ${LUT_STEP}, ${(LUT_LEVELS - 1.001).toFixed(3)});
      let l0 = u32(f);
      let at = u32(ay * ${LUT_SIDE} + ax);
      let ta = u32(ax * ${LUT_SIDE} + ay);
      let L0 = l0 * ${LUT_SIDE * LUT_SIDE}u;
      let L1 = L0 + ${LUT_SIDE * LUT_SIDE}u;
      let J = ${LUT_LEVELS * LUT_SIDE * LUT_SIDE}u;
      let k = mix(lut[L0 + at], lut[L1 + at], fract(f));
      // The first moment: exact where the rows thin out across the cell
      // linearly, which is most of what is left between the cell's mean
      // kernel and the splat of its rows. The texel is at -(dx, dy).
      let jx = mix(lut[J + L0 + at], lut[J + L1 + at], fract(f)) * select(-1.0, 1.0, dx <= 0);
      let jy = mix(lut[J + L0 + ta], lut[J + L1 + ta], fract(f)) * select(-1.0, 1.0, dy <= 0);
      let tilt = 12.0 * (m.y * jx + m.z * jy);
      return k * sum + tilt * select(vec4<f32>(1.0, 0.0, 0.0, 0.0), sum / sum.x, sum.x != 0.0 && (bp.grid.w & ${BIN_TEAM}u) != 0u);
}

// Indirect draws for the listed rows, one a plan entry.
@group(0) @binding(5) var<storage, read> counts : array<u32>;
@group(0) @binding(6) var<storage, read_write> args : array<u32>;

@compute @workgroup_size(${BIN_SLOTS})
fn csArgs(@builtin(local_invocation_index) i : u32) {
  let n = min(counts[i], counts[${BIN_SLOTS}u + i]);
  args[i * 4u] = n * 3u;
  args[i * 4u + 1u] = 1u;
  args[i * 4u + 2u] = 0u;
  args[i * 4u + 3u] = 0u;
}
`;

/** Most bytes the grid's sums may take; see `GpuHeatBin.fits`. */
export const BIN_MAX_BYTES = 768 * 1024 * 1024;

/** 64-bit sums a cell: weight and its offset in x and y, the radius, |weight|, the three colour sums. */
function channelsFor(f: { perspective: boolean; signed: boolean; team: boolean }): number {
  return 3 + (f.perspective ? 1 : 0) + (f.perspective && f.signed ? 1 : 0) + (f.team ? 3 : 0);
}

/** What one frame's binning needs from the renderer. */
export interface BinFrame {
  /** Target size in texels. */
  width: number;
  height: number;
  /** Rows' radii differ (perspective); otherwise every row has `uniformRadius`. */
  perspective: boolean;
  uniformRadius: number;
  signed: boolean;
  team: boolean;
  /** Sample weight times gain, the splat's `shape2.y`. */
  weight: number;
  /** Centre, edge, falloff and the ramp flags, for the kernel table. */
  centre: number;
  edge: number;
  falloff: number;
  rampFlags: number;
  curveDirty: boolean;
  /**
   * The level's occlusion, as the splat's uniforms carry it, or null with none:
   * rows across a depth edge are then binned with their depth (`binEdgeBytes`)
   * and the fold tests each texel, where they were splatted from the list.
   */
  occlusion: { dim: number; extra: number; floor: number; layers: number; cut: boolean; depthScale: number } | null;
}

/** Words a sparse slot takes: position, weight and radius, the team colour, the depth across an edge. */
export function slotWordsFor(f: { team: boolean; occlusion: unknown }): number {
  return (f.team ? 3 : 2) + (f.occlusion ? 1 : 0);
}

/** Bytes a cell of the grid takes (`GpuHeatBin.fits`): sums, count, sparse slots, and with occlusion the rows across an edge. */
export function binCellBytes(f: { perspective: boolean; signed: boolean; team: boolean; occlusion: unknown }): number {
  const ch = channelsFor(f);
  return ch * 8 + 4 + BIN_SPARSE * slotWordsFor(f) * 4 + (f.occlusion ? ch * 8 + 4 : 0);
}

/** Whether the splat path's ramp flags are among `flags`; for `BinFrame.rampFlags`. */
export function rampFlags(useCurve: boolean, smooth: boolean): number {
  return (useCurve ? FLAG_USE_CURVE : 0) | (smooth ? FLAG_SMOOTH_RAMP : 0);
}

export { FLAG_TEAM_COLORS };

export class GpuHeatBin {
  /** All pipelines compiled: until then the heat splats. */
  ready = false;
  failed = false;
  /** Names the buffers and textures bind groups hold: the sums buffer's and the grid's. */
  generation = '';
  private binsId = 0;
  binPipeline: GPUComputePipeline | null = null;
  private resolvePipeline: GPUComputePipeline | null = null;
  private dilatePipeline: GPUComputePipeline | null = null;
  private lutPipeline: GPUComputePipeline | null = null;
  private argsPipeline: GPUComputePipeline | null = null;
  private readonly foldPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  private readonly listPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();

  readonly params: GPUBuffer;
  private readonly lutParams: GPUBuffer;
  private readonly lut: GPUBuffer;
  list: GPUBuffer;
  /** Rows the list holds now (`listRowsFor`), and a name for it in bind group keys. */
  listRows = BIN_LIST_ROWS;
  listId = 0;
  /** This frame's rounds of plan entries (`listRounds`), set by `begin`. */
  rounds: number[][] = [];
  readonly args: GPUBuffer;
  bins: GPUBuffer | null = null;
  private tiles: GPUBuffer | null = null;
  private reach: GPUBuffer | null = null;
  private coarse: GPUBuffer | null = null;
  private sums: GPUTexture | null = null;
  private radii: GPUTexture | null = null;
  private edgeSums: GPUTexture | null = null;
  private edgeRadii: GPUTexture | null = null;
  /** The scene's depths the fold tests rows across an edge against (`setDepth`), and a name for them. */
  private depth: GPUTextureView[] = [];
  private depthKey = '';
  private gridW = 0;
  private gridH = 0;
  private gridId = 0;
  /**
   * The grid's textures for each target size lately used, most recent last: the
   * heat's level moves in powers of two with the sprites' size, and making a
   * grid on the frame a level changes was an allocation on the frame path.
   */
  private readonly grids = new Map<string, { sums: GPUTexture; radii: GPUTexture; edgeSums: GPUTexture; edgeRadii: GPUTexture; tiles: GPUBuffer; reach: GPUBuffer; coarse: GPUBuffer; id: number }>();
  private nextGrid = 0;
  private lutKey = '';
  private readonly paramScratch = new ArrayBuffer(BIN_PARAM_BYTES);
  private readonly head = new Uint32Array(LIST_HEAD);
  /** Bytes held, for the memory readout. */
  bytes = 0;
  /** The fold's coarse cells (`FOLD_COARSE_RATIO`); 0 folds every cell on its own. */
  coarseRatio = FOLD_COARSE_RATIO;

  constructor(
    private readonly device: GPUDevice,
    private readonly curveView: GPUTextureView,
    private readonly sampler: GPUSampler,
  ) {
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    this.params = device.createBuffer({ label: 'heat bin params', size: BIN_PARAM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.lutParams = device.createBuffer({ label: 'heat bin kernel params', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.lut = device.createBuffer({ label: 'heat bin kernel', size: LUT_LEVELS * LUT_SIDE * LUT_SIDE * 8, usage });
    this.list = device.createBuffer({ label: 'heat bin list', size: (LIST_HEAD + BIN_LIST_ROWS) * 4, usage: usage | GPUBufferUsage.COPY_SRC });
    this.args = device.createBuffer({ label: 'heat bin draws', size: BIN_SLOTS * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT });
    this.bytes = this.lut.size + this.list.size + this.args.size;
  }

  /** Compile every pipeline off the frame; `ready` once all are there. */
  async prewarm(formats: GPUTextureFormat[]): Promise<void> {
    const d = this.device;
    try {
      const bin = d.createShaderModule({ label: 'heat bin', code: binWgsl() });
      const list = d.createShaderModule({ label: 'heat bin list', code: listHeatWgsl() });
      const resolve = d.createShaderModule({ label: 'heat bin resolve', code: RESOLVE_WGSL });
      const lut = d.createShaderModule({ label: 'heat bin kernel', code: LUT_WGSL });
      const fold = d.createShaderModule({ label: 'heat bin fold', code: FOLD_WGSL });
      const compute = (module: GPUShaderModule, entryPoint: string, label: string) =>
        d.createComputePipelineAsync({ label, layout: 'auto', compute: { module, entryPoint } });
      const add: GPUBlendState = {
        color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      };
      const render = (module: GPUShaderModule, vs: string, fs: string, format: GPUTextureFormat, label: string) =>
        d.createRenderPipelineAsync({
          label: `${label} ${format}`,
          layout: 'auto',
          vertex: { module, entryPoint: vs },
          fragment: { module, entryPoint: fs, targets: [{ format, blend: add }] },
          primitive: { topology: 'triangle-list' },
        });
      const [b, r, dl, l, a] = await Promise.all([
        compute(bin, 'csBin', 'heat bin'),
        compute(resolve, 'csResolve', 'heat bin resolve'),
        compute(resolve, 'csDilate', 'heat bin reach'),
        compute(lut, 'csLut', 'heat bin kernel'),
        compute(fold, 'csArgs', 'heat bin draws'),
      ]);
      this.binPipeline = b;
      this.resolvePipeline = r;
      this.dilatePipeline = dl;
      this.lutPipeline = l;
      this.argsPipeline = a;
      for (const f of formats) {
        const [fp, lp] = await Promise.all([render(fold, 'vsFold', 'fsFold', f, 'heat fold'), render(list, 'vsHeat', 'fsHeat', f, 'heat list')]);
        this.foldPipelines.set(f, fp);
        this.listPipelines.set(f, lp);
      }
      this.ready = true;
    } catch (e) {
      this.failed = true;
      // eslint-disable-next-line no-console
      console.warn(`heat binning unavailable: ${String(e)}`);
    }
  }

  /**
   * Whether this frame's grid fits: within one storage binding, and within
   * `BIN_MAX_BYTES` - past that (a 4K canvas with team colours at full heat
   * resolution) the heat splats rather than take that much of the card.
   */
  fits(f: BinFrame): boolean {
    const cells = (f.width + 2 * BIN_APRON) * (f.height + 2 * BIN_APRON);
    const bytes = cells * binCellBytes(f) * 1.25;
    return bytes <= Math.min(BIN_MAX_BYTES, this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize);
  }

  canDraw(format: GPUTextureFormat): boolean {
    return this.ready && this.foldPipelines.has(format) && this.listPipelines.has(format);
  }

  listPipeline(format: GPUTextureFormat): GPURenderPipeline {
    return this.listPipelines.get(format)!;
  }

  /** Grid buffers for a target of `w`×`h` texels and `channels` 64-bit sums a cell. */
  private ensure(w: number, h: number, cellBytes: number): void {
    const gw = w + 2 * BIN_APRON;
    const gh = h + 2 * BIN_APRON;
    const binBytes = gw * gh * cellBytes;
    if (!this.bins || this.bins.size < binBytes) {
      this.bins?.destroy();
      // Grown only, with room: a change of mode or level should not reallocate each time.
      this.bins = this.device.createBuffer({ label: 'heat bins', size: Math.ceil(binBytes / 256) * 256, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.binsId++;
    }
    if (gw !== this.gridW || gh !== this.gridH || !this.sums) {
      const key = `${gw}x${gh}`;
      let grid = this.grids.get(key);
      if (grid) {
        this.grids.delete(key);
      } else {
        const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
        const tileBytes = Math.max(16, tileWords(gw, gh) * 4);
        grid = {
          sums: this.device.createTexture({ label: 'heat bin sums', size: [gw, gh], format: 'rgba32float', usage }),
          radii: this.device.createTexture({ label: 'heat bin radii', size: [gw, gh], format: 'rgba32float', usage }),
          edgeSums: this.device.createTexture({ label: 'heat bin edge sums', size: [gw, gh], format: 'rgba32float', usage }),
          edgeRadii: this.device.createTexture({ label: 'heat bin edge radii', size: [gw, gh], format: 'rgba32float', usage }),
          tiles: this.device.createBuffer({ label: 'heat bin tiles', size: tileBytes, usage: GPUBufferUsage.STORAGE }),
          reach: this.device.createBuffer({ label: 'heat bin reach', size: tileBytes, usage: GPUBufferUsage.STORAGE }),
          coarse: this.device.createBuffer({ label: 'heat bin coarse cells', size: coarseBytes(Math.ceil(gw / TILE), Math.ceil(gh / TILE)), usage: GPUBufferUsage.STORAGE }),
          id: ++this.nextGrid,
        };
      }
      this.grids.set(key, grid);
      while (this.grids.size > 2) {
        const [oldest, g] = this.grids.entries().next().value!;
        for (const t of [g.sums, g.radii, g.edgeSums, g.edgeRadii]) t.destroy();
        g.tiles.destroy();
        g.reach.destroy();
        g.coarse.destroy();
        this.grids.delete(oldest);
      }
      ({ sums: this.sums, radii: this.radii, edgeSums: this.edgeSums, edgeRadii: this.edgeRadii, tiles: this.tiles, reach: this.reach, coarse: this.coarse, id: this.gridId } = grid);
      this.gridW = gw;
      this.gridH = gh;
    }
    this.generation = `${this.binsId}:${this.gridId}:${this.listId}`;
    let gridBytes = 0;
    for (const g of this.grids.values()) gridBytes += g.sums.width * g.sums.height * 64 + g.tiles.size * 2 + g.coarse.size;
    this.bytes = this.lut.size + this.list.size + this.args.size + this.bins.size + gridBytes;
  }

  /**
   * Set the frame up: grid, parameters, kernel table, list capacities. `slots`
   * is each plan entry's sprite count; returns each one's list base. Encodes
   * the clears and the kernel table, if it changed, into `encoder`.
   */
  begin(encoder: GPUCommandEncoder, f: BinFrame, slots: number[]): number[] {
    const channels = channelsFor(f);
    const slotWords = slotWordsFor(f);
    this.ensure(f.width, f.height, binCellBytes(f));
    const gw = this.gridW;
    const gh = this.gridH;
    const plane = gw * gh * 2;
    const countAt = plane * channels;
    const slotAt = countAt + gw * gh;
    let next = 3;
    const chR = f.perspective ? next++ : 0;
    const chA = f.perspective && f.signed ? next++ : 0;
    const chT = f.team ? next : 0;
    const flags = (f.perspective ? BIN_RADIUS : 0) | (chA ? BIN_ABS : 0) | (f.team ? BIN_TEAM : 0);
    const u32 = new Uint32Array(this.paramScratch);
    const f32 = new Float32Array(this.paramScratch);
    u32.set([gw, gh, BIN_APRON, flags, plane, chR, chA, chT], 0);
    f32.set([SCALE_W, SCALE_R, Math.min(BIN_RMAX, f.uniformRadius), f.weight], 8);
    u32.set([Math.ceil(gw / TILE), Math.ceil(gh / TILE), f.width, f.height], 12);
    u32.set([countAt, slotAt, BIN_SPARSE, slotWords], 16);
    f32.set([f.centre, f.edge, f.falloff, f.rampFlags], 20);
    // The rows across a depth edge: their planes after the sparse slots, then their depths.
    const cells = gw * gh;
    const edgeAt = slotAt + cells * BIN_SPARSE * slotWords;
    const edgeDepthAt = edgeAt + plane * channels;
    const o = f.occlusion;
    u32.set([edgeAt, edgeDepthAt, o ? 1 : 0, 0], 24);
    f32.set([o?.dim ?? 0, o?.extra ?? 0, o?.floor ?? 0, o?.layers ?? 0], 28);
    f32.set([o?.cut ? 1 : 0, o?.depthScale ?? 1, this.coarseRatio, 0], 32);
    this.device.queue.writeBuffer(this.params, 0, this.paramScratch);

    // The list: counters zeroed, each entry room for all its rows, in rounds that fit.
    const rows = listRowsFor(slots, listMaxRows(this.device.limits));
    if (rows > this.listRows) {
      this.list.destroy();
      this.list = this.device.createBuffer({ label: 'heat bin list', size: (LIST_HEAD + rows) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      this.listRows = rows;
      this.listId++;
      this.groupCache.clear();
      this.generation = `${this.binsId}:${this.gridId}:${this.listId}`;
    }
    const { bases, rounds } = listRounds(slots, this.listRows);
    this.rounds = rounds;
    this.head.fill(0);
    slots.forEach((n, i) => {
      if (i < BIN_SLOTS) this.head[BIN_SLOTS + i] = Math.min(n, this.listRows);
    });
    this.device.queue.writeBuffer(this.list, 0, this.head);
    // The sums and the counts; a slot is read only below its cell's count.
    encoder.clearBuffer(this.bins!, 0, slotAt * 4);
    if (o) encoder.clearBuffer(this.bins!, edgeAt * 4, (plane * channels + cells) * 4);

    const lutKey = `${f.centre}|${f.edge}|${f.falloff}|${f.rampFlags}`;
    if (lutKey !== this.lutKey || (f.curveDirty && f.rampFlags & FLAG_USE_CURVE)) {
      this.lutKey = lutKey;
      this.device.queue.writeBuffer(this.lutParams, 0, new Float32Array([f.centre, f.edge, f.falloff, f.rampFlags]));
      const pass = encoder.beginComputePass({ label: 'heat bin kernel' });
      pass.setPipeline(this.lutPipeline!);
      pass.setBindGroup(0, this.device.createBindGroup({
        layout: this.lutPipeline!.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.lutParams } },
          { binding: 1, resource: { buffer: this.lut } },
          { binding: 2, resource: this.curveView },
          { binding: 3, resource: this.sampler },
        ],
      }));
      pass.dispatchWorkgroups(Math.ceil((LUT_LEVELS * LUT_SIDE * LUT_SIDE) / 64));
      pass.end();
    }
    return bases;
  }

  /** The bin pass's own bindings, beside the splat's. */
  binEntries(): GPUBindGroupEntry[] {
    return [
      { binding: 17, resource: { buffer: this.params } },
      { binding: 18, resource: { buffer: this.bins! } },
      { binding: 19, resource: { buffer: this.list } },
    ];
  }

  private readonly groupCache = new Map<string, { resolve: GPUBindGroup; dilate: GPUBindGroup; fold: Map<string, GPUBindGroup>; args: GPUBindGroup }>();

  private groups(format: GPUTextureFormat) {
    const key = this.generation;
    let g = this.groupCache.get(key);
    if (!g) {
      const d = this.device;
      // As many as there are grids, so switching between levels makes none.
      while (this.groupCache.size >= 8) this.groupCache.delete(this.groupCache.keys().next().value!);
      g = {
        resolve: d.createBindGroup({
          layout: this.resolvePipeline!.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.params } },
            { binding: 1, resource: { buffer: this.bins! } },
            { binding: 2, resource: { buffer: this.tiles! } },
            { binding: 3, resource: this.sums!.createView() },
            { binding: 4, resource: this.radii!.createView() },
            { binding: 6, resource: this.edgeSums!.createView() },
            { binding: 7, resource: this.edgeRadii!.createView() },
            { binding: 8, resource: { buffer: this.coarse! } },
          ],
        }),
        dilate: d.createBindGroup({
          layout: this.dilatePipeline!.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.params } },
            { binding: 2, resource: { buffer: this.tiles! } },
            { binding: 5, resource: { buffer: this.reach! } },
          ],
        }),
        fold: new Map(),
        args: d.createBindGroup({
          layout: this.argsPipeline!.getBindGroupLayout(0),
          entries: [
            { binding: 5, resource: { buffer: this.list, offset: 0, size: LIST_HEAD * 4 } },
            { binding: 6, resource: { buffer: this.args } },
          ],
        }),
      };
      this.groupCache.set(key, g);
    }
    const foldKey = `${format}|${this.depthKey}`;
    let fold = g.fold.get(foldKey);
    if (!fold) {
      while (g.fold.size >= 8) g.fold.delete(g.fold.keys().next().value!);
      fold = this.device.createBindGroup({
        layout: this.foldPipelines.get(format)!.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.params } },
          { binding: 1, resource: this.sums!.createView() },
          { binding: 2, resource: this.radii!.createView() },
          { binding: 3, resource: { buffer: this.reach! } },
          { binding: 4, resource: { buffer: this.lut } },
          { binding: 7, resource: { buffer: this.bins! } },
          { binding: 8, resource: this.curveView },
          { binding: 9, resource: this.sampler },
          { binding: 10, resource: this.edgeSums!.createView() },
          { binding: 11, resource: this.edgeRadii!.createView() },
          { binding: 17, resource: { buffer: this.coarse! } },
          ...this.depth.map((view, i) => ({ binding: 12 + i, resource: view })),
        ],
      });
      g.fold.set(foldKey, fold);
    }
    return { ...g, fold };
  }

  /**
   * The scene's depths for the fold: the scene, the structures, the three peeled
   * layers (each falling back to the scene's, as the splat binds them), named by
   * `key` (changes when any is made again).
   */
  setDepth(views: GPUTextureView[], key: string): void {
    this.depth = views;
    this.depthKey = key;
  }

  /** After a round's bin dispatches: the list's draws for it. */
  listDraws(pass: GPUComputePassEncoder, format: GPUTextureFormat): void {
    pass.setPipeline(this.argsPipeline!);
    pass.setBindGroup(0, this.groups(format).args);
    pass.dispatchWorkgroups(1);
  }

  /** After the bin dispatches: the grid in floats, each tile's reach. */
  resolve(pass: GPUComputePassEncoder, format: GPUTextureFormat): void {
    const g = this.groups(format);
    const tw = Math.ceil(this.gridW / TILE);
    const th = Math.ceil(this.gridH / TILE);
    pass.setPipeline(this.resolvePipeline!);
    pass.setBindGroup(0, g.resolve);
    pass.dispatchWorkgroups(tw, th);
    pass.setPipeline(this.dilatePipeline!);
    pass.setBindGroup(0, g.dilate);
    pass.dispatchWorkgroups(Math.ceil(tw / 8), Math.ceil(th / 8));
  }

  /** The fold, into the pass's target (additive, as the splat). */
  fold(pass: GPURenderPassEncoder, format: GPUTextureFormat): void {
    pass.setPipeline(this.foldPipelines.get(format)!);
    pass.setBindGroup(0, this.groups(format).fold);
    pass.draw(3);
  }

  /** Rows listed and rows that overflowed the list last frame, for probes; never on the frame path. */
  async readListCounts(slots: number): Promise<{ listed: number; overflow: number } | null> {
    const buf = this.device.createBuffer({ size: LIST_HEAD * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.list, 0, buf, 0, LIST_HEAD * 4);
    this.device.queue.submit([enc.finish()]);
    try {
      await buf.mapAsync(GPUMapMode.READ);
      const a = new Uint32Array(buf.getMappedRange().slice(0));
      buf.unmap();
      let listed = 0;
      let overflow = 0;
      for (let i = 0; i < Math.min(slots, BIN_SLOTS); i++) {
        listed += Math.min(a[i], a[BIN_SLOTS + i]);
        overflow += Math.max(0, a[i] - a[BIN_SLOTS + i]);
      }
      return { listed, overflow };
    } catch {
      return null;
    } finally {
      buf.destroy();
    }
  }

  /**
   * Give the grid back: the sums, the counts, the sparse rows and every level's
   * float copy. Called once the heat has not been binned for a while (a switch
   * to line heat, a small load), so the memory is not held for a path not in
   * use; a software adapter ran out of it with line heat on top.
   */
  release(): void {
    if (!this.bins && !this.grids.size) return;
    this.bins?.destroy();
    this.bins = null;
    for (const g of this.grids.values()) {
      for (const t of [g.sums, g.radii, g.edgeSums, g.edgeRadii]) t.destroy();
      g.tiles.destroy();
      g.reach.destroy();
      g.coarse.destroy();
    }
    this.grids.clear();
    this.groupCache.clear();
    this.sums = this.radii = this.edgeSums = this.edgeRadii = null;
    this.tiles = this.reach = this.coarse = null;
    this.gridW = this.gridH = 0;
    this.binsId++;
    this.bytes = this.lut.size + this.list.size + this.args.size;
  }

  dispose(): void {
    for (const b of [this.params, this.lutParams, this.lut, this.list, this.args, this.bins]) b?.destroy();
    for (const g of this.grids.values()) {
      for (const t of [g.sums, g.radii, g.edgeSums, g.edgeRadii]) t.destroy();
      g.tiles.destroy();
      g.reach.destroy();
      g.coarse.destroy();
    }
    this.grids.clear();
  }
}
