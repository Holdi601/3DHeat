// Pre-summed heat (presum.rs), native only: a load's rows summed once into a sparse grid of
// cells, a cell a row of each group, with the rows' count in each time leaf (prefix sums) and
// the mean of their positions; a coarser level from the next finer one, 2 x 2 x 2 cells at a
// time. A frame draws one level's cells as rows (their count the weight) instead of every row.
//
// Cells are keyed by a 32-bit word: the cell's coordinates at the level, then the group. The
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
  // x: this level's counter (counters[x]: cells, [x + 1]: failed, [x + 2]: largest group), y: the source level's.
  lv    : vec4<u32>,
};

@group(0) @binding(0) var<uniform> P : Params;
@group(0) @binding(1) var<storage, read> srcPos : array<u32>;
@group(0) @binding(2) var<storage, read> srcPrefix : array<u32>;
@group(0) @binding(3) var<storage, read_write> hashKeys : array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> hashIndex : array<u32>;
@group(0) @binding(5) var<storage, read_write> counters : array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> entryKeys : array<u32>;
@group(0) @binding(7) var<storage, read_write> sums : array<atomic<u32>>;
@group(0) @binding(8) var<storage, read_write> leafCounts : array<atomic<u32>>;
@group(0) @binding(9) var<storage, read_write> outPos : array<u32>;
@group(0) @binding(10) var<storage, read_write> weights : array<f32>;

const PROBES = 4096u;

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
  if (P.cfg2.y != 0u) { return atomicLoad(&counters[P.lv.y]); }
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

fn cellKey(g : vec3<u32>, group : u32) -> u32 {
  let c = g >> P.shift.xyz;
  let k = (c.x << (P.bits.y + P.bits.z)) | (c.y << P.bits.z) | c.z;
  return (k << P.shift.w) | (group & P.bits.w);
}

fn insert(key : u32) {
  var h = hashOf(key) & P.cfg.x;
  for (var n = 0u; n < PROBES; n++) {
    let r = atomicCompareExchangeWeak(&hashKeys[h], 0u, key + 1u);
    if (r.exchanged || r.old_value == key + 1u) { return; }
    if (r.old_value != 0u) { h = (h + 1u) & P.cfg.x; }
  }
  atomicStore(&counters[P.lv.x + 1u], 1u);
}

fn find(key : u32) -> u32 {
  var h = hashOf(key) & P.cfg.x;
  for (var n = 0u; n < PROBES; n++) {
    let k = atomicLoad(&hashKeys[h]);
    if (k == key + 1u) { return hashIndex[h]; }
    if (k == 0u) { break; }
    h = (h + 1u) & P.cfg.x;
  }
  return 0xffffffffu;
}

// Each source row's (cell's) key into the hash; the largest group seen, to know the keys hold it.
@compute @workgroup_size(256)
fn csKeys(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  let i = at(gid, nwg);
  if (i >= srcCount()) { return; }
  let group = srcGroup(i);
  atomicMax(&counters[P.lv.x + 2u], group);
  insert(cellKey(srcCoord(i), group));
}

// The hash's keys into a list: each cell's index, the cells counted.
@compute @workgroup_size(256)
fn csCompact(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  let s = at(gid, nwg);
  if (s > P.cfg.x) { return; }
  let k = atomicLoad(&hashKeys[s]);
  if (k == 0u) { return; }
  let e = atomicAdd(&counters[P.lv.x], 1u);
  hashIndex[s] = e;
  entryKeys[e] = k - 1u;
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

// Each source row (cell) into its cell: its count into its time leaf (a cell's: each leaf's), its
// position times its count into the cell's sums.
@compute @workgroup_size(256)
fn csAccum(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  let i = at(gid, nwg);
  if (i >= srcCount()) { return; }
  let g = srcCoord(i);
  let e = find(cellKey(g, srcGroup(i)));
  if (e == 0xffffffffu) {
    atomicStore(&counters[P.lv.x + 1u], 2u);
    return;
  }
  let leaves = P.cfg.y;
  var total = 0u;
  if (P.cfg2.y == 0u) {
    let leaf = min((P.cfg.w + i) / P.cfg2.x, leaves - 1u);
    atomicAdd(&leafCounts[e * leaves + leaf], 1u);
    total = 1u;
  } else {
    var prev = 0u;
    for (var l = 0u; l < leaves; l++) {
      let p = srcPrefix[i * leaves + l];
      if (p != prev) { atomicAdd(&leafCounts[e * leaves + l], p - prev); }
      prev = p;
    }
    total = prev;
  }
  add64x(e * 6u, g.x, total);
  add64x(e * 6u + 2u, g.y, total);
  add64x(e * 6u + 4u, g.z, total);
}

fn wide(i : u32) -> f32 {
  return f32(atomicLoad(&sums[i + 1u])) * 4294967296.0 + f32(atomicLoad(&sums[i]));
}

// Each cell's leaves into prefix sums (rows up to the end of each leaf), its rows' mean position
// and its group into a row as the chunks pack theirs (x | y << 16, z | group << 16).
@compute @workgroup_size(256)
fn csFinish(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  let e = at(gid, nwg);
  if (e >= atomicLoad(&counters[P.lv.x])) { return; }
  let leaves = P.cfg.y;
  var acc = 0u;
  for (var l = 0u; l < leaves; l++) {
    acc += atomicLoad(&leafCounts[e * leaves + l]);
    atomicStore(&leafCounts[e * leaves + l], acc);
  }
  let n = max(f32(acc), 1.0);
  let c = vec3<u32>(clamp(round(vec3<f32>(wide(e * 6u), wide(e * 6u + 2u), wide(e * 6u + 4u)) / n), vec3<f32>(0.0), vec3<f32>(65535.0)));
  let group = entryKeys[e] & P.bits.w;
  outPos[e * 2u] = c.x | (c.y << 16u);
  outPos[e * 2u + 1u] = c.z | (group << 16u);
}

// A frame's weights: each cell's rows in the window's leaves [cfg2.z, cfg2.w).
@compute @workgroup_size(256)
fn csWeights(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  let i = at(gid, nwg);
  if (i >= P.cfg.z) { return; }
  let leaves = P.cfg.y;
  var hi = 0u;
  if (P.cfg2.w > 0u) { hi = atomicLoad(&leafCounts[i * leaves + P.cfg2.w - 1u]); }
  var lo = 0u;
  if (P.cfg2.z > 0u) { lo = atomicLoad(&leafCounts[i * leaves + P.cfg2.z - 1u]); }
  weights[i] = f32(hi - lo);
}
