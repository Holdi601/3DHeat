/**
 * Pre-summed heat (docs/heat-binning.md, "Pre-summed heat"): a load's rows summed once into a
 * sparse grid of cells over the load's box, so an overview frame bins a level's cells instead of
 * every row. The shader is shared with the desktop app (`native/crates/viewport/src/presum.rs`,
 * exported as `wgsl/presum.wgsl`); the helpers here are the same rules as presum.rs's, for the
 * browser's `GpuPresum` (presumGpu.ts).
 *
 * Bindings stay within WebGPU's default of 8 storage buffers an entry point: the hash's keys, its
 * index, the cells' keys and the levels' counters share one buffer (`H`), and rows and a finer
 * level's cells are summed by two entry points (`csAccumRows`, `csAccumCells`).
 */

import { SAMPLE_BLOCK } from '../types';

/** The plan's chunk number for the active level's cells. */
export const PRESUM_CHUNK = 0xffffff00;
/** Bytes of the shader's `Params`. */
export const PRESUM_PARAM_BYTES = 160;
/** The most time leaves, the most group bits (64 groups; more are summed together), the most lane bits. */
export const PRESUM_LEAVES_MAX = 32;
export const PRESUM_GROUP_BITS_MAX = 6;
export const PRESUM_LANE_BITS_MAX = 10;
/** Words of the counters a level takes in `H` (cells, failed, largest group, lane, |value|, a lane not whole, spare). */
export const PRESUM_COUNTER_WORDS = 8;
/** The most levels a build makes. */
export const PRESUM_MAX_LEVELS = 17;
/** Bits of the longest axis at the finest level. */
export const PRESUM_TOP_BITS = 12;
/** The largest a cell may be against a sprite's radius on screen. */
export const PRESUM_CELL = 0.125;
/** The cells (and the rows of the leaves a window cuts) cost at most this share of the rows. */
export const PRESUM_COST_SHARE = 0.5;
/** A finest level whose cells are more than this share of the rows saves nothing: built coarser. */
export const PRESUM_MAX_CELL_SHARE = 0.25;
/** The coarser levels' cells as a share of the finest level's, for the leaves' budget. */
const LEVELS_SHARE = 2.0;
/** A row's value at most this many fixed-point steps. */
const VALUE_STEPS = 2 ** 30;

export const PRESUM_WGSL = /* wgsl */ `// Pre-summed heat (presum.rs, src/render/webgpu/presum.ts): a load's rows summed once into a sparse
// grid of cells, a cell a row of each group (and lane), with the rows' count - or, weighed by a value,
// the values' sum - in each time leaf (prefix sums) and the mean of their positions; a coarser level
// from the next finer one, 2 x 2 x 2 cells at a time. A frame draws one level's cells as rows (their
// count or sum the weight) instead of every row.
//
// Cells are keyed by a 32-bit word: the cell's coordinates at the level, then the lane (a column's
// value: the split's or the filters' column, every row of a cell sharing it), then the group. The
// hash holds key + 1 (0 is empty).

struct Params {
  // The source's box (rows: the chunk's; a finer level's cells: the grid's), xyz.
  cmin  : vec4<f32>,
  csize : vec4<f32>,
  // The grid's box minimum, and 65535 over its size, per axis.
  gmin  : vec4<f32>,
  ginv  : vec4<f32>,
  // Per axis: the bits a 16-bit coordinate drops at this level; w: the group bits.
  shift : vec4<u32>,
  // Per axis: the cell bits at this level; w: the group mask.
  bits  : vec4<u32>,
  // x: hash slots - 1, y: time leaves, z: source rows (or cells: their counter in lv.y), w: the source's first global row.
  cfg   : vec4<u32>,
  // x: rows a leaf, y: 1 when the source is a finer level's cells, z: the window's first leaf, w: its end.
  cfg2  : vec4<u32>,
  // x: this level's counters in H (H[x]: cells, [x + 1]: failed, [x + 2]: largest group, [x + 3]: largest
  // lane, [x + 4]: largest |value| (its bits), [x + 5]: a lane not a whole number), y: the source level's.
  lv    : vec4<u32>,
  // x: lane bits (0: none), y: 1 when weighed by a value, z: the value's fixed-point scale (f32 bits),
  // w: cells of the level (the lanes' slot in the weights).
  lane  : vec4<u32>,
};

@group(0) @binding(0) var<uniform> P : Params;
@group(0) @binding(1) var<storage, read> srcPos : array<u32>;
@group(0) @binding(2) var<storage, read> srcPrefix : array<f32>;
// The build's words: the hash's keys [0, slots), each slot's cell [slots, 2 slots), each cell's key
// [2 slots, 3 slots), then each level's counters (lv.x).
@group(0) @binding(3) var<storage, read_write> H : array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> sums : array<atomic<u32>>;
// A level being made: its leaves (count mode: a count a leaf, then in place their prefix sums;
// value mode: a 64-bit fixed-point sum a leaf, two words, whose prefix sums go to outPrefix). A
// frame's weights read a level's prefix sums here (u32 counts, or f32 bits by value).
@group(0) @binding(8) var<storage, read_write> leafCounts : array<atomic<u32>>;
@group(0) @binding(9) var<storage, read_write> outPos : array<u32>;
// A level's weights for the frame, then (with lanes) each cell's lane as a value column.
@group(0) @binding(10) var<storage, read_write> weights : array<f32>;
// Rows: the lane's column and the value's, one f32 a row (the chunk's filter columns).
@group(0) @binding(11) var<storage, read> laneCol : array<f32>;
@group(0) @binding(12) var<storage, read> valueCol : array<f32>;
// Each cell's rows (value mode, where the leaves hold the values): a finer level's, and the level's being made.
@group(0) @binding(13) var<storage, read> srcRows : array<u32>;
@group(0) @binding(14) var<storage, read_write> cellRows : array<atomic<u32>>;
// A finer level's cells' lanes, and the level's being made (f32: a column the filters read).
@group(0) @binding(15) var<storage, read> srcLanes : array<f32>;
@group(0) @binding(16) var<storage, read_write> outLanes : array<f32>;
// Value mode: the level's prefix sums, made from its leaves' 64-bit sums.
@group(0) @binding(17) var<storage, read_write> outPrefix : array<f32>;

// Slots a key may probe. Few are needed at the load the build keeps (at most 7 in 10 slots taken);
// past it the build starts again coarser, so a long search is only time lost: 4096 on a hash
// overfilled by the finest level's first count hung the browser's GPU (DXGI_ERROR_DEVICE_HUNG, 100M rows).
const PROBES = 512u;

fn hashOf(x0 : u32) -> u32 {
  var x = x0;
  x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u;
  return x;
}

fn at(gid : vec3<u32>, nwg : vec3<u32>) -> u32 {
  return gid.x + gid.y * nwg.x * 256u;
}

// How many the source holds: rows by the uniform, a finer level's cells by its counter.
fn srcCount() -> u32 {
  if (P.cfg2.y != 0u) { return atomicLoad(&H[P.lv.y]); }
  return P.cfg.z;
}

// A source row's (or cell's) place on the grid's 16-bit coordinates.
fn srcCoord(i : u32) -> vec3<u32> {
  let a = srcPos[i * 2u];
  let b = srcPos[i * 2u + 1u];
  let q = vec3<u32>(a & 0xffffu, a >> 16u, b & 0xffffu);
  if (P.cfg2.y != 0u) { return q; }
  let world = P.cmin.xyz + vec3<f32>(q) * (1.0 / 65535.0) * P.csize.xyz;
  return vec3<u32>(clamp(round((world - P.gmin.xyz) * P.ginv.xyz), vec3<f32>(0.0), vec3<f32>(65535.0)));
}

fn srcGroup(i : u32) -> u32 {
  return srcPos[i * 2u + 1u] >> 16u;
}

// A row's lane: its column's value, a whole number (0 without lanes).
fn rowLane(i : u32) -> u32 {
  if (P.lane.x == 0u) { return 0u; }
  let v = laneCol[i];
  if (!(v >= 0.0 && v <= 65535.0) || floor(v) != v) {
    atomicStore(&H[P.lv.x + 5u], 1u);
    return 0u;
  }
  return u32(v);
}

// A finer level's cell's lane, as kept.
fn cellLane(i : u32) -> u32 {
  if (P.lane.x == 0u) { return 0u; }
  return u32(srcLanes[i]);
}

fn cellKey(g : vec3<u32>, lane : u32, group : u32) -> u32 {
  let c = g >> P.shift.xyz;
  let k = (c.x << (P.bits.y + P.bits.z)) | (c.y << P.bits.z) | c.z;
  let l = (k << P.lane.x) | (lane & ((1u << P.lane.x) - 1u));
  return (l << P.shift.w) | (group & P.bits.w);
}

fn insert(key : u32) {
  // Once one key found no slot the count is done again coarser: the rest need not search.
  if (atomicLoad(&H[P.lv.x + 1u]) != 0u) { return; }
  var h = hashOf(key) & P.cfg.x;
  for (var n = 0u; n < PROBES; n++) {
    let r = atomicCompareExchangeWeak(&H[h], 0u, key + 1u);
    if (r.exchanged || r.old_value == key + 1u) { return; }
    if (r.old_value != 0u) { h = (h + 1u) & P.cfg.x; }
    // Another key gave up meanwhile: this one stops searching too (an overfull hash costs a few probes a row).
    if ((n & 31u) == 31u && atomicLoad(&H[P.lv.x + 1u]) != 0u) { return; }
  }
  atomicStore(&H[P.lv.x + 1u], 1u);
}

fn find(key : u32) -> u32 {
  var h = hashOf(key) & P.cfg.x;
  for (var n = 0u; n < PROBES; n++) {
    let k = atomicLoad(&H[h]);
    if (k == key + 1u) { return atomicLoad(&H[P.cfg.x + 1u + h]); }
    if (k == 0u) { break; }
    h = (h + 1u) & P.cfg.x;
  }
  return 0xffffffffu;
}

// Each source row's (cell's) key into the hash; the largest group and lane seen, to know the keys
// hold them, and the largest value, for its fixed point.
// The largest group, lane and value of a workgroup's rows, then one atomic each into the level's
// counters: an atomic a row on the same three words cost the build a contended atomic per row.
var<workgroup> wgMax : array<atomic<u32>, 3>;

@compute @workgroup_size(256)
fn csKeys(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(local_invocation_index) li : u32, @builtin(num_workgroups) nwg : vec3<u32>) {
  if (li < 3u) { atomicStore(&wgMax[li], 0u); }
  workgroupBarrier();
  let i = at(gid, nwg);
  if (i < srcCount()) {
    let group = srcGroup(i);
    atomicMax(&wgMax[0], group);
    var lane = 0u;
    if (P.cfg2.y != 0u) { lane = cellLane(i); } else { lane = rowLane(i); }
    atomicMax(&wgMax[1], lane);
    if (P.lane.y != 0u && P.cfg2.y == 0u) {
      let v = abs(valueCol[i]);
      // Not a number: as large as can be, which leaves the sums unbuilt.
      atomicMax(&wgMax[2], select(0x7f800000u, bitcast<u32>(v), v <= 3.4e38));
    }
    insert(cellKey(srcCoord(i), lane, group));
  }
  workgroupBarrier();
  if (li < 3u) {
    let m = atomicLoad(&wgMax[li]);
    if (m != 0u) { atomicMax(&H[P.lv.x + 2u + li], m); }
  }
}

// A workgroup's cells counted in workgroup memory, then one atomic for their place in the list.
var<workgroup> wgCells : atomic<u32>;
var<workgroup> wgBase : u32;

// The hash's keys into a list: each cell's index, the cells counted.
@compute @workgroup_size(256)
fn csCompact(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(local_invocation_index) li : u32, @builtin(num_workgroups) nwg : vec3<u32>) {
  if (li == 0u) { atomicStore(&wgCells, 0u); }
  workgroupBarrier();
  let s = at(gid, nwg);
  var k = 0u;
  var mine = 0u;
  if (s <= P.cfg.x) {
    k = atomicLoad(&H[s]);
    if (k != 0u) { mine = atomicAdd(&wgCells, 1u); }
  }
  workgroupBarrier();
  if (li == 0u) {
    let n = atomicLoad(&wgCells);
    if (n != 0u) { wgBase = atomicAdd(&H[P.lv.x], n); }
  }
  workgroupBarrier();
  if (k == 0u) { return; }
  let e = wgBase + mine;
  atomicStore(&H[P.cfg.x + 1u + s], e);
  atomicStore(&H[(P.cfg.x + 1u) * 2u + e], k - 1u);
}

// A 64-bit sum from two 32-bit atomics.
fn add64(i : u32, v : u32) {
  if (v == 0u) { return; }
  let old = atomicAdd(&sums[i], v);
  if (old + v < old) { atomicAdd(&sums[i + 1u], 1u); }
}

// g (16 bits) times w (32 bits) into a 64-bit sum.
fn add64x(i : u32, g : u32, w : u32) {
  add64(i, g * (w & 0xffffu));
  let hp = g * (w >> 16u);
  add64(i, hp << 16u);
  if ((hp >> 16u) != 0u) { atomicAdd(&sums[i + 1u], hp >> 16u); }
}

// An amount at the value's fixed-point scale into a leaf's 64-bit two's-complement sum (value
// mode): a row's (at most 2^30) or a finer cell's leaf (up to 2^60), split into its two words.
fn addValue(i : u32, v : f32) {
  let q = round(v * bitcast<f32>(P.lane.z));
  if (q == 0.0) { return; }
  var hi = floor(q / 4294967296.0);
  var lo = q - hi * 4294967296.0;
  if (lo < 0.0) { hi -= 1.0; lo += 4294967296.0; }
  if (lo >= 4294967296.0) { hi += 1.0; lo -= 4294967296.0; }
  let l = u32(lo);
  let old = atomicAdd(&leafCounts[i], l);
  let carry = select(0u, 1u, old + l < old);
  let h = bitcast<u32>(i32(hi)) + carry;
  if (h != 0u) { atomicAdd(&leafCounts[i + 1u], h); }
}

// A source's cell, or none (counted as failed).
fn cellOf(g : vec3<u32>, lane : u32, group : u32) -> u32 {
  let e = find(cellKey(g, lane, group));
  if (e == 0xffffffffu) { atomicStore(&H[P.lv.x + 1u], 2u); }
  return e;
}

// Its position times its rows into the cell's sums (and by value its rows).
fn addPosition(e : u32, g : vec3<u32>, total : u32) {
  if (P.lane.y != 0u) { atomicAdd(&cellRows[e], total); }
  add64x(e * 6u, g.x, total);
  add64x(e * 6u + 2u, g.y, total);
  add64x(e * 6u + 4u, g.z, total);
}

// Each row into its cell: its count (or value) into its time leaf, its position into the cell's sums.
@compute @workgroup_size(256)
fn csAccumRows(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  let i = at(gid, nwg);
  if (i >= P.cfg.z) { return; }
  let g = srcCoord(i);
  let e = cellOf(g, rowLane(i), srcGroup(i));
  if (e == 0xffffffffu) { return; }
  let leaves = P.cfg.y;
  let leaf = min((P.cfg.w + i) / P.cfg2.x, leaves - 1u);
  if (P.lane.y != 0u) {
    addValue((e * leaves + leaf) * 2u, valueCol[i]);
  } else {
    atomicAdd(&leafCounts[e * leaves + leaf], 1u);
  }
  addPosition(e, g, 1u);
}

// Each cell of the finer level into its cell: each leaf's count (or value), its position times its rows.
@compute @workgroup_size(256)
fn csAccumCells(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  let i = at(gid, nwg);
  if (i >= atomicLoad(&H[P.lv.y])) { return; }
  let g = srcCoord(i);
  let e = cellOf(g, cellLane(i), srcGroup(i));
  if (e == 0xffffffffu) { return; }
  let leaves = P.cfg.y;
  var total = 0u;
  if (P.lane.y != 0u) {
    var prev = 0.0;
    for (var l = 0u; l < leaves; l++) {
      let p = srcPrefix[i * leaves + l];
      if (p != prev) { addValue((e * leaves + l) * 2u, p - prev); }
      prev = p;
    }
    total = srcRows[i];
  } else {
    var prev = 0u;
    for (var l = 0u; l < leaves; l++) {
      let p = bitcast<u32>(srcPrefix[i * leaves + l]);
      if (p != prev) { atomicAdd(&leafCounts[e * leaves + l], p - prev); }
      prev = p;
    }
    total = prev;
  }
  addPosition(e, g, total);
}

fn wide(i : u32) -> f32 {
  return f32(atomicLoad(&sums[i + 1u])) * 4294967296.0 + f32(atomicLoad(&sums[i]));
}

// A leaf's signed 64-bit fixed-point sum as a float.
fn leafValue(i : u32) -> f32 {
  let lo = atomicLoad(&leafCounts[i]);
  let hi = atomicLoad(&leafCounts[i + 1u]);
  if (hi == 0u) { return f32(lo); }
  if (hi == 0xffffffffu) { return -f32(0u - lo); }
  return f32(bitcast<i32>(hi)) * 4294967296.0 + f32(lo);
}

// Each cell's leaves into prefix sums (count mode: rows up to the end of each leaf, as u32 bits;
// value mode: the values' sum, f32), its rows' mean position, its group into a row as the chunks pack
// theirs (x | y << 16, z | group << 16), and its lane.
@compute @workgroup_size(256)
fn csFinish(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  let e = at(gid, nwg);
  if (e >= atomicLoad(&H[P.lv.x])) { return; }
  let leaves = P.cfg.y;
  var rows = 0u;
  if (P.lane.y != 0u) {
    let scale = 1.0 / bitcast<f32>(P.lane.z);
    var acc = 0.0;
    for (var l = 0u; l < leaves; l++) {
      acc += leafValue((e * leaves + l) * 2u) * scale;
      outPrefix[e * leaves + l] = acc;
    }
    rows = atomicLoad(&cellRows[e]);
  } else {
    var acc = 0u;
    for (var l = 0u; l < leaves; l++) {
      acc += atomicLoad(&leafCounts[e * leaves + l]);
      atomicStore(&leafCounts[e * leaves + l], acc);
    }
    rows = acc;
  }
  let n = max(f32(rows), 1.0);
  let c = vec3<u32>(clamp(round(vec3<f32>(wide(e * 6u), wide(e * 6u + 2u), wide(e * 6u + 4u)) / n), vec3<f32>(0.0), vec3<f32>(65535.0)));
  let key = atomicLoad(&H[(P.cfg.x + 1u) * 2u + e]);
  let group = key & P.bits.w;
  outPos[e * 2u] = c.x | (c.y << 16u);
  outPos[e * 2u + 1u] = c.z | (group << 16u);
  if (P.lane.x != 0u) {
    let lane = (key >> P.shift.w) & ((1u << P.lane.x) - 1u);
    outLanes[e] = f32(lane);
    weights[P.lane.w + e] = f32(lane);
  }
}

// A frame's weights: each cell's rows (or values) in the window's leaves [cfg2.z, cfg2.w).
@compute @workgroup_size(256)
fn csWeights(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  let i = at(gid, nwg);
  if (i >= P.cfg.z) { return; }
  let leaves = P.cfg.y;
  var hi = 0u;
  if (P.cfg2.w > 0u) { hi = atomicLoad(&leafCounts[i * leaves + P.cfg2.w - 1u]); }
  var lo = 0u;
  if (P.cfg2.z > 0u) { lo = atomicLoad(&leafCounts[i * leaves + P.cfg2.z - 1u]); }
  if (P.lane.y != 0u) {
    weights[i] = bitcast<f32>(hi) - bitcast<f32>(lo);
  } else {
    weights[i] = f32(hi - lo);
  }
}
`;

/** Bits a cell coordinate keeps per axis at the finest level: the longest axis `top`, the others so cells are about cubes, within `room` bits. */
export function gridBits(size: [number, number, number], top: number, room: number): [number, number, number] {
  const longest = Math.max(1e-9, ...size);
  const b: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const fewer = Math.max(0, Math.round(Math.log2(longest / Math.max(size[k], longest * 1e-6))));
    b[k] = Math.min(16, Math.max(0, top - fewer));
  }
  while (b[0] + b[1] + b[2] > room) {
    // The axis with the most bits (the first of equals), as presum.rs's max_by_key on (bits, 3 - k).
    let k = 0;
    for (let j = 1; j < 3; j++) if (b[j] > b[k]) k = j;
    b[k]--;
  }
  return b;
}

/** Bits for values 0..=`max` (`32 - leading zeros`). */
function bitsFor(max: number): number {
  return max <= 0 ? 0 : 32 - Math.clz32(max);
}

/** Group bits for groups 0..=`maxGroup`; null past `PRESUM_GROUP_BITS_MAX` (the groups summed together). */
export function groupBits(maxGroup: number): number | null {
  const bits = bitsFor(maxGroup);
  return bits <= PRESUM_GROUP_BITS_MAX ? bits : null;
}

/** Lane bits for lanes 0..=`maxLane` (at least 1 with lanes); null past `PRESUM_LANE_BITS_MAX`. */
export function laneBits(maxLane: number): number | null {
  const bits = Math.max(1, bitsFor(maxLane));
  return bits <= PRESUM_LANE_BITS_MAX ? bits : null;
}

/** The value's fixed-point scale: a power of two putting the largest |value| at `VALUE_STEPS` or under; null where not finite. */
export function valueScale(maxAbs: number): number | null {
  if (!Number.isFinite(maxAbs)) return null;
  if (!(maxAbs > 0)) return 1;
  return 2 ** Math.min(120, Math.max(-120, Math.floor(Math.log2(VALUE_STEPS / maxAbs))));
}

/** Rows a leaf: the rows shared over the leaves, in whole blocks. */
export function leafRows(total: number, leaves: number): number {
  return Math.max(1, Math.ceil(Math.ceil(total / Math.max(1, leaves)) / SAMPLE_BLOCK)) * SAMPLE_BLOCK;
}

/** Bytes a cell holds with `leaves` time leaves: position, the leaves' sums, the frame's weight. */
export function cellBytes(leaves: number): number {
  return 8 + 4 * leaves + 4;
}

/** What the sums hold beside the rows' counts: a lane column and a value column; '' none. */
export interface PresumSpec {
  lane: string;
  weight: string;
}

/** Bytes a cell takes beside `cellBytes`: its rows (by value), its lane twice. */
export function specExtraBytes(s: PresumSpec): number {
  return (s.weight ? 4 : 0) + (s.lane ? 8 : 0);
}

/** Whether sums built for `built` draw a frame that needs `want`. */
export function specServes(built: PresumSpec, want: PresumSpec): boolean {
  return built.weight === want.weight && (want.lane === '' || built.lane === want.lane);
}

/** The most leaves (a power of two, 1 to 32) for `cells` at the finest level within `budget` bytes. */
export function leavesFor(cells: number, budget: number, extra: number): number {
  let l = PRESUM_LEAVES_MAX;
  while (l > 1 && cells * LEVELS_SHARE * (cellBytes(l) + extra) > budget) l /= 2;
  return l;
}

/** A window of rows as whole leaves [a, b) and the rows of the leaves it cuts. */
export interface PresumWindow {
  a: number;
  b: number;
  edges: [number, number][];
}

export function splitWindow(g0: number, g1In: number, rowsALeaf: number, leaves: number, total: number): PresumWindow | null {
  const g1 = Math.min(g1In, total);
  if (g1 <= g0) return null;
  const bound = (j: number) => (j >= leaves ? total : Math.min(j * rowsALeaf, total));
  let a = -1;
  for (let j = 0; j <= leaves; j++) {
    if (bound(j) >= g0) {
      a = j;
      break;
    }
  }
  let b = -1;
  for (let j = leaves; j >= 0; j--) {
    if (bound(j) <= g1) {
      b = j;
      break;
    }
  }
  if (a < 0 || b < 0 || b <= a) return null;
  const edges: [number, number][] = [];
  if (g0 < bound(a)) edges.push([g0, bound(a)]);
  if (bound(b) < g1) edges.push([bound(b), g1]);
  return { a, b, edges };
}

/** What decides a level's fit: the frame's view and sprite. */
export interface PresumView {
  perspective: boolean;
  /** The projection's y scale (`proj[5]`). */
  proj5: number;
  heatW: number;
  heatH: number;
  /** The widest a sprite is drawn, heat texels. */
  maxPx: number;
  /** The sprite's radius, world units. */
  radius: number;
  camera: [number, number, number];
  ground: boolean;
}

/** The radius a cell is held against (presum.rs `held_radius`); null close in. */
export function heldRadius(v: PresumView, boxMin: number[], boxMax: number[]): number | null {
  if (!(v.radius > 0) || !(v.proj5 > 0) || !(v.heatH > 0)) return null;
  if (!v.perspective) {
    const pxPerUnit = v.proj5 * v.heatH * 0.5;
    const px = v.radius * pxPerUnit;
    return px > v.maxPx ? v.maxPx / pxPerUnit : v.radius;
  }
  let d2 = 0;
  for (let k = 0; k < 3; k++) {
    if (v.ground && k === 1) continue;
    const c = v.camera[k];
    const e = c < boxMin[k] ? boxMin[k] - c : c > boxMax[k] ? c - boxMax[k] : 0;
    d2 += e * e;
  }
  if (v.ground) {
    const e = v.camera[1] - boxMin[1];
    d2 += e * e;
  }
  const d = Math.sqrt(d2);
  const aspect = v.heatW / v.heatH;
  const tan2 = (1 + aspect * aspect) / (v.proj5 * v.proj5);
  const depth = d / Math.sqrt(1 + tan2);
  if (!(depth > 1e-6)) return null;
  const px = (v.radius * v.proj5 * v.heatH * 0.5) / depth;
  return px > v.maxPx ? (v.radius * v.maxPx) / px : v.radius;
}

/** A level's cell edge in world units (the largest of the axes that count). */
export function cellEdge(size: number[], bits: number[], ground: boolean): number {
  let m = 0;
  for (let k = 0; k < 3; k++) if (!(ground && k === 1)) m = Math.max(m, size[k] / 2 ** bits[k]);
  return m;
}

/** The coarsest level whose cells are at most `frac` of `radius`, keeping `prev` within a band. */
export function chooseLevel(edges: number[], radius: number, frac: number, prev: number | null): number | null {
  const mark = frac * radius;
  let best = -1;
  for (let k = edges.length - 1; k >= 0; k--) {
    if (edges[k] <= mark) {
      best = k;
      break;
    }
  }
  if (best < 0) return null;
  if (prev !== null && prev < edges.length) {
    if (prev > best && edges[prev] <= mark * 1.2) return prev;
    if (prev < best && edges[best] > mark * 0.83) return prev;
  }
  return best;
}
