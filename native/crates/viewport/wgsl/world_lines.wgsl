

fn depthBehind(a : f32, b : f32) -> bool { return a < b; }
fn depthSky(d : f32) -> bool { return d <= 0.0; }
fn depthToDistance(d : f32, n : f32, f : f32, persp : bool) -> f32 {
  if (persp) { return (n * f) / max(1e-30, n + d * (f - n)); }
  return f - d * (f - n);
}
fn towardCamera(d : f32, bias : f32) -> f32 { return d + max(bias, d * 5e-7); }
fn depthError(z : f32, n : f32) -> f32 { return abs(z) * 1e-6; }

struct HeatUniforms {
  viewProj      : mat4x4<f32>,
  // viewport.xy, pixel clamp min/max
  viewportClamp : vec4<f32>,
  // chunk AABB minimum xyz, then the fraction of a row's life spent fading out.
  // The fade rides in this spare lane rather than a new vec4 — see the note on
  // HEAT_UNIFORM_BYTES about the cost of adding one.
  aabbMin       : vec4<f32>,
  // chunk AABB size xyz, then the number of groups the hue circle is split
  // between. Another spare lane put to work for the same reason as above.
  aabbSize      : vec4<f32>,
  // radius, proj11, centre intensity, edge intensity
  shape         : vec4<f32>,
  // falloff, weight, ground Y, playhead
  shape2        : vec4<f32>,
  // chunk time min, time scale, life scale, default lifetime
  timeCfg       : vec4<f32>,
  // minRow, maxRow, blockShift, flags
  rowCfg        : vec4<u32>,
  // x: 1 when this chunk's rows are filtered by their pass bits (passBits); y-w spare.
  filterModes   : vec4<u32>,
  // Spare: the filters are folded into the pass bits, so any number fit.
  filterRangeA  : vec4<f32>,
  filterRangeB  : vec4<f32>,
  // x: rows per filter slot in the packed filter buffer.
  // y: this chunk's base index in the packed block-start buffer.
  // z: bit pattern of the far distance-cull bound, as f32. Stored here rather
  //    than in a new vec4 because the struct is already one full ring slot.
  // w: difference split mode — 0 by group, 1 by category, 2 by range.
  filterCfg     : vec4<u32>,
  // camera xyz, near distance-cull bound
  camCull       : vec4<f32>,
  // split positive range xy, negative range zw (mode 2 only)
  splitRanges   : vec4<f32>,
  // x: how much a datapoint behind level geometry is suppressed, 0..1
  // y: camera near   z: camera far
  // w: scene-to-heat resolution ratio, for reading the depth texture when the
  //    heat target has been throttled below canvas size
  depthCfg      : vec4<f32>,
  // The cut's low corner (cut/draw.ts), w what is left outside; the other lanes are the last of the struct.
  cutLo         : vec4<f32>,
  // x: dimming per surface beyond the first — see occlusionExtra in the engine
  // y: least visibility an occluded point keeps, whatever the surface count
  // z: how many peeled depth layers are valid this frame
  // w: 1 to cut points behind the terrain outright — see structDepth
  occlusionCfg  : vec4<f32>,
  // xyz: the unit vector the camera looks along
  // w: 1 to measure the cull distances along it rather than from the eye
  cullPlane     : vec4<f32>,
  // x: the group index that means "no group", or -1. Given no hue at all.
  // y: slice permutation stride, coprime with the group count. 1 = identity.
  // z, w: the weight of a positive row and of a negative one in a signed field
  //       (see sideScales), 1 and 1 unless each side is normalised to its total.
  teamCfg       : vec4<f32>,
  // Line heat: the box segment starts are quantised to - all of the data, not
  // this chunk, since a segment can start in another chunk. w lanes spare.
  lineMin       : vec4<f32>,
  lineSize      : vec4<f32>,
  // Directional heat: x half the wedge's opening (PI: the disc), y the
  // softness of its sides, both radians; z the norm that keeps a wedge's heat
  // its disc's; w 1 for the direction-field pass (see DirectionDraw).
  dirCfg        : vec4<f32>,
  // x: the wedge's heat centroid ahead of the row, fraction of radius.
  // y: slot of the value weight in the packed filter values, negative off; z its scale. w spare.
  dirCfg2       : vec4<f32>,
  // x 1: a row of this chunk is a cell of pre-summed rows (the desktop app's sums): it makes
  // its bin cell dense, folded from the sums, never kept as a sparse row. yzw spare.
  binCfg        : vec4<f32>,
  // The cut's high corner, w 1 with a slab; the slab's direction on the ground, from, to.
  cutHi         : vec4<f32>,
  cutSlab       : vec4<f32>,
};

@group(0) @binding(0) var<uniform> u : HeatUniforms;

fn cutAway(p : vec3<f32>) -> bool {
  if (any(p < u.cutLo.xyz) || any(p > u.cutHi.xyz)) { return true; }
  if (u.cutHi.w < 0.5) { return false; }
  let s = dot(p.xz, u.cutSlab.xy);
  return s < u.cutSlab.z || s > u.cutSlab.w;
}

const TEAM_PAL_COUNT : u32 = 4u;
var<private> TEAM_PAL : array<vec3<f32>, 26> = array<vec3<f32>, 26>(vec3<f32>(0.633081, -0.050381, -0.157431), vec3<f32>(0.628962, 0.173425, 0.106689), vec3<f32>(0.665982, -0.127789, 0.022112), vec3<f32>(0.500276, 0.159695, -0.092602), vec3<f32>(0.500039, 0.031769, -0.181990), vec3<f32>(0.499600, 0.082919, 0.099391), vec3<f32>(0.666403, 0.174624, -0.062976), vec3<f32>(0.666125, 0.023723, 0.132763), vec3<f32>(0.534435, -0.090149, 0.107512), vec3<f32>(0.659281, 0.068486, 0.129925), vec3<f32>(0.599090, -0.055567, -0.119931), vec3<f32>(0.532905, 0.184104, 0.000348), vec3<f32>(0.665982, -0.127789, 0.022112), vec3<f32>(0.499599, 0.093327, -0.159699), vec3<f32>(0.500542, -0.083401, 0.099817), vec3<f32>(0.666728, 0.092297, -0.160173), vec3<f32>(0.700000, -0.035060, -0.109525), vec3<f32>(0.700000, 0.097934, 0.060283), vec3<f32>(0.700000, -0.094102, 0.066105), vec3<f32>(0.700000, 0.002621, 0.114970), vec3<f32>(0.700000, 0.074993, -0.087184), vec3<f32>(0.700000, -0.093873, -0.066430), vec3<f32>(0.700000, 0.114771, -0.007251), vec3<f32>(0.700000, -0.082631, 0.079982), vec3<f32>(0.700000, 0.082591, 0.080023), vec3<f32>(0.700000, -0.000258, -0.115000));
var<private> TEAM_PAL_START : array<u32, 4> = array<u32, 4>(0u, 0u, 9u, 16u);
var<private> TEAM_PAL_LEN : array<u32, 4> = array<u32, 4>(0u, 9u, 7u, 10u);
// One bearing byte a row, four to a word; 255 is "no direction".
@group(0) @binding(16) var<storage, read> dirs : array<u32>;
// The user's volumes, as a filter: see volumes/gpu.ts. A uniform block of its
// own, written once a frame, rather than lanes of the per-chunk ring slot.

@group(0) @binding(15) var volTex : texture_2d<u32>;

// The block's k-th vector: cfg at 0, then the matrices, the infos, the outline points.
fn volAt(k : i32) -> vec4<f32> {
  return bitcast<vec4<f32>>(textureLoad(volTex, vec2<i32>(k & 1023, k / 1024), 0));
}
fn volCfg() -> vec4<f32> { return volAt(0); }
fn volM(j : i32) -> vec4<f32> { return volAt(1 + j); }
fn volInfo(i : i32) -> vec4<f32> { return volAt(769 + i); }

fn volPoint(k : i32) -> vec2<f32> {
  let v = volAt(1025 + (k >> 1u));
  if ((k & 1) == 0) { return v.xy; }
  return v.zw;
}

fn volHolds(i : i32, p : vec3<f32>) -> bool {
  let info = volInfo(i);
  let ph = vec4<f32>(p, 1.0);
  let uy = dot(volM(i * 3 + 1), ph);
  let code = i32(info.x + 0.5);
  if (code == 4) {
    if (abs(uy) > 1.0) { return false; }
    let start = i32(info.z + 0.5);
    let n = i32(info.w + 0.5);
    var inside = false;
    var b = volPoint(start + n - 1);
    for (var k = 0; k < n; k = k + 1) {
      let a = volPoint(start + k);
      if ((a.y > p.z) != (b.y > p.z) && p.x < (b.x - a.x) * (p.z - a.y) / (b.y - a.y) + a.x) { inside = !inside; }
      b = a;
    }
    return inside;
  }
  let ux = dot(volM(i * 3), ph);
  let uz = dot(volM(i * 3 + 2), ph);
  if (code == 1) { return abs(ux) <= 1.0 && abs(uy) <= 1.0 && abs(uz) <= 1.0; }
  if (code == 2) { return ux * ux + uy * uy + uz * uz <= 1.0; }
  return ux * ux + uz * uz <= 1.0 && abs(uy) <= 1.0;
}

fn volSelected(p : vec3<f32>) -> bool {
  let count = min(i32(volCfg().y + 0.5), 256);
  var inInclude = false;
  for (var i = 0; i < count; i = i + 1) {
    if (volInfo(i).y > 0.0) {
      if (!inInclude && volHolds(i, p)) { inInclude = true; }
    } else if (volHolds(i, p)) {
      return false;
    }
  }
  return volCfg().z < 0.5 || inInclude;
}

fn volKeep(p : vec3<f32>) -> bool {
  if (volCfg().x < 0.5) { return true; }
  let sel = volSelected(p);
  if (volCfg().x < 1.5) { return sel; }
  return !sel;
}

// Two u32 per row: x | y<<16, then z | team<<16.
@group(0) @binding(1) var<storage, read> positions : array<u32>;
// One u32 per row: quantised time | lifetime<<16.
@group(0) @binding(2) var<storage, read> times : array<u32>;
@group(0) @binding(3) var<storage, read> blockStarts : array<u32>;
/**
 * Two sign tables end to end, each half the array: per group, then per category
 * of a difference split by column. The groups are read in every split mode, so a
 * hidden group stays hidden however the difference is split.
 */
@group(0) @binding(4) var<storage, read> teamSign : array<f32>;
/**
 * All active filter columns packed end to end, filterCfg.x rows apiece.
 *
 * One binding rather than four because the vertex stage is limited to eight
 * storage buffers and this pass already needs five others. Packing costs a
 * rebuild when the *set* of filtered columns changes, but not when a threshold
 * moves — thresholds are uniforms, which is the case that has to stay free.
 */
@group(0) @binding(5) var<storage, read> filterValues : array<f32>;
/**
 * Every active filter folded into one bit a row (FILTER_PASS_WGSL), rebuilt
 * when a filter changes: any number of filters cost this one read a row.
 */
@group(0) @binding(6) var<storage, read> passBits : array<u32>;
/**
 * Baked sprite ramp, centre at u=0 and rim at u=1.
 *
 * A texture rather than an evaluation: solving a Bézier for x needs iteration,
 * and this is the hottest shader in the program. r16float so the interpolation is
 * smooth without 8-bit banding showing up in a large sprite.
 */
@group(0) @binding(7) var curveTex : texture_2d<f32>;
@group(0) @binding(8) var curveSamp : sampler;
/**
 * The depth the scene pass left behind, for hiding datapoints behind geometry.
 *
 * Read with textureLoad rather than sampled: a depth texture needs a
 * non-filtering sampler and integer levels, and there is nothing to interpolate
 * here — the question is what single pixel of the level is in front.
 */
@group(0) @binding(9) var sceneDepth : texture_depth_2d;

/**
 * Successive surfaces behind the nearest one, for counting walls.
 *
 * One comparison against the scene depth answers "is anything in front of this
 * point" and nothing more, so a point behind a single wall and a point four rooms
 * into a building dim identically and a whole interior reads as one faint smear.
 * These hold the 2nd, 3rd and 4th surface along each ray (see PEEL_WGSL), so the
 * count is available and the dimming can compound per surface.
 *
 * Separate bindings rather than a texture array: a depth texture array would have
 * to be one texture with array layers, and each peel pass needs its own layer as
 * a depth *attachment* while sampling the previous one — which a single array
 * texture cannot do without a copy per layer.
 */
@group(0) @binding(10) var depthLayer0 : texture_depth_2d;
@group(0) @binding(11) var depthLayer1 : texture_depth_2d;
@group(0) @binding(12) var depthLayer2 : texture_depth_2d;

/**
 * The nearest structure surface, so terrain can be told from a wall.
 *
 * The scene depth holds the nearest surface of any kind, and that conflation is
 * what left one occlusion control unable to serve both. A wall is looked through
 * on purpose — which corridor, which floor. A hill is not: behind it is the far
 * side of the map, most of the data on a large one, and it arrives with no depth
 * cue to place it and sums along the horizon into a band brighter than anything
 * in the foreground. Turning the dimmer up far enough to suppress that also
 * erases the building interior the dimmer exists to reveal.
 *
 * With this beside the scene depth: an occluder that is not a structure is
 * terrain, and terrain gets a cutoff instead.
 */
@group(0) @binding(13) var structDepth : texture_depth_2d;
// Where each row's segment starts, quantised to lineMin/lineSize: x | y<<16,
// then z | flags<<16. Flags: 1 a segment, 2 its route starts here, 4 it ends.
@group(0) @binding(14) var<storage, read> lineStarts : array<u32>;

const CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
  vec2<f32>( 1.0, -1.0), vec2<f32>(1.0,  1.0), vec2<f32>(-1.0, 1.0)
);

// A sprite is one triangle round its unit circle: three vertices rather than a quad's six,
// and nearly every sprite of a large load is a pixel or two across, where vertices are
// the whole cost. The fragment stage discards past the circle, so the heat is the same.
const SPRITE_CORNERS = array<vec2<f32>, 3>(
  vec2<f32>(0.0, 2.0), vec2<f32>(-1.7320508, -1.0), vec2<f32>(1.7320508, -1.0)
);

/**
 * Reverse the low 16 bits: counting turned into repeated halving.
 *
 * reverse16(0,1,2,3,...) walks 0, ½, ¼, ¾, ⅛, ⅝, … of the range, so each new id
 * lands in the middle of the largest remaining gap. WGSL has reverseBits, but
 * this is written out to stay line-for-line identical with the GLSL copy, where
 * there is no such builtin in ES 3.00 — two spellings of one rule is how the two
 * backends drift apart.
 */
fn reverse16(x : u32) -> u32 {
  var v = x & 0xffffu;
  v = ((v >> 1u) & 0x5555u) | ((v & 0x5555u) << 1u);
  v = ((v >> 2u) & 0x3333u) | ((v & 0x3333u) << 2u);
  v = ((v >> 4u) & 0x0f0fu) | ((v & 0x0f0fu) << 4u);
  v = ((v >> 8u) & 0x00ffu) | ((v & 0x00ffu) << 8u);
  return v & 0xffffu;
}

struct VsOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) local : vec2<f32>,
  @location(1) sign : f32,
  /** How much of this row's contribution survives its lifetime fade, 0..1. */
  @location(2) fade : f32,
  /** How much survives being outside the slice slab, 0..1. */
  @location(3) visible : f32,
  /**
   * Depth this sprite must be in front of to count as visible.
   *
   * In *window depth*, not world distance. Linearising both sides into metres
   * and comparing there does not survive an ordinary near/far pair: at 0.1 and
   * 24000 a wall at 2000 units and a point at 3000 differ by 1.5e-5 in window
   * depth, and expanding that back out turns it into hundreds of metres of
   * error. Window space keeps the difference small but exact, which is how the
   * hardware depth test does the same job.
   */
  @location(4) occludeAt : f32,
  /**
   * This sprite's group as a position on the Oklab colour plane, or (0,0).
   *
   * Two interpolants rather than a lookup table binding, because it is two trig
   * calls from the group index the position buffer already carries and the vertex
   * stage is one storage buffer short of its limit as it is. Flat across the
   * sprite — all six of its vertices produce the same value — so the interpolation
   * is free.
   */
  @location(5) teamAB : vec3<f32>,
  @location(6) width : f32,
  /**
   * The row's direction on screen: xy a unit vector in pixels, z how far the
   * sprite is a wedge rather than a disc, w 1 when the row has a direction.
   */
  @location(7) @interpolate(flat) dir : vec4<f32>,
  /** The sprite's drawn radius in pixels, so the wedge's edge can be antialiased by the pixel. */
  @location(8) @interpolate(flat) dirPx : f32,
};

fn passFilters(row : u32) -> bool {
  if (u.filterModes.x == 0u) { return true; }
  return ((passBits[row >> 5u] >> (row & 31u)) & 1u) == 1u;
}


struct WorldParams {
  // grid corner x, bottom y, corner z, the sprite radius
  origin : vec4<f32>,
  // cell width, 1 / cell, layers, fixed-point scale
  cell   : vec4<f32>,
  // cells across x, layers, cells across z, flags (1 stamp, 2 team, 4 project down, 8 lines, 16 rate map)
  dims   : vec4<u32>,
  // the kernel: centre intensity, edge intensity, falloff, ramp flags
  kern   : vec4<f32>,
};
@group(0) @binding(17) var<uniform> wp : WorldParams;
@group(0) @binding(18) var<storage, read_write> grid : array<atomic<u32>>;
// The layers' edges, ny + 1 of them.
@group(0) @binding(19) var<storage, read> edges : array<f32>;

fn wHash(x0 : u32) -> u32 {
  var x = x0;
  x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u;
  return x;
}
fn wRound(x : f32, h : u32) -> i32 {
  return i32(clamp(floor(x + f32(h & 0xffffffu) / 16777216.0), -2.0e9, 2.0e9));
}
// A 64-bit add from two 32-bit atomics, as the screen bins do (heatBin.ts).
fn wAdd(i : u32, q : i32) {
  if (q == 0) { return; }
  let uq = bitcast<u32>(q);
  let old = atomicAdd(&grid[i], uq);
  var hi = select(0u, 0xffffffffu, q < 0);
  if (old + uq < old) { hi = hi + 1u; }
  if (hi != 0u) { atomicAdd(&grid[i + 1u], hi); }
}
fn wLayer(y : f32) -> u32 {
  let ny = wp.dims.y;
  if ((wp.dims.w & 4u) != 0u || ny <= 1u) { return 0u; }
  var lo = 0u;
  var hi = ny;
  while (hi - lo > 1u) {
    let m = (lo + hi) / 2u;
    if (edges[m] <= y) { lo = m; } else { hi = m; }
  }
  return lo;
}
fn wCells() -> u32 { return wp.dims.x * wp.dims.y * wp.dims.z; }
fn wPut(cell : u32, v : f32, team : vec3<f32>, h : u32) {
  let s = wp.cell.w;
  if ((wp.dims.w & 16u) != 0u) {
    // The rate map's sums, as the splat writes them (shaders.ts fsHeat): the heat, the + side's heat, and the
    // square over the pass weight (team.x the side, team.y the pass weight).
    let a = abs(v);
    let plane = wCells() * 2u;
    wAdd(cell * 2u, wRound(a * s, h));
    wAdd(plane + cell * 2u, wRound(a * team.x * s, wHash(h + 1u)));
    wAdd(plane * 2u + cell * 2u, wRound(a * a / max(team.y, 1e-20) * s, wHash(h + 2u)));
    return;
  }
  wAdd(cell * 2u, wRound(v * s, h));
  if ((wp.dims.w & 2u) != 0u) {
    let plane = wCells() * 2u;
    wAdd(plane + cell * 2u, wRound(v * team.x * s, wHash(h + 1u)));
    wAdd(plane * 2u + cell * 2u, wRound(v * team.y * s, wHash(h + 2u)));
    wAdd(plane * 3u + cell * 2u, wRound(v * team.z * s, wHash(h + 3u)));
  }
}
// What rides with a row's heat: its group colour, or for the rate map its side and the pass weight.
fn worldTeam(teamAB : vec3<f32>, sgn : f32, flags : u32) -> vec3<f32> {
  if ((flags & 1024u) != 0u) { return vec3<f32>(select(0.0, 1.0, sgn > 0.0), u.shape2.y, 0.0); }
  return teamAB;
}
fn wRamp(d : f32) -> f32 {
  let flags = u32(wp.kern.w);
  var t : f32;
  if ((flags & 64u) != 0u) {
    t = textureSampleLevel(curveTex, curveSamp, vec2<f32>(mix(0.001953125, 0.998046875, d), 0.5), 0.0).r;
  } else {
    t = pow(max(0.0, 1.0 - d), wp.kern.z);
    if ((flags & 32u) != 0u) { t = smoothstep(0.0, 1.0, t); }
  }
  return mix(wp.kern.y, wp.kern.x, t);
}

// One row into the grid: the segment a..b (a point when they agree), its weight at each end, the route's caps
// (2 start, 4 end), its heading byte (255 none), its group colour.
fn worldAdd(a : vec3<f32>, b : vec3<f32>, wa : f32, wb : f32, caps : u32, dirQ : u32, team : vec3<f32>, row : u32) {
  let nx = i32(wp.dims.x);
  let ny = i32(wp.dims.y);
  let nz = i32(wp.dims.z);
  let inv = wp.cell.y;
  let h0 = wHash(row * 2654435761u + 977u);
  let isLine = (wp.dims.w & 8u) != 0u;
  if ((wp.dims.w & 1u) == 0u) {
    // One cell: the folds spread it.
    let g = vec2<i32>(floor((b.xz - wp.origin.xz) * inv));
    if (g.x < 0 || g.y < 0 || g.x >= nx || g.y >= nz) { return; }
    let j = i32(wLayer(b.y));
    wPut((u32(j) * u32(nz) + u32(g.y)) * u32(nx) + u32(g.x), wb, team, h0);
    return;
  }
  let r = wp.origin.w;
  let lo = min(a, b) - vec3<f32>(r);
  let hi = max(a, b) + vec3<f32>(r);
  let c0 = max(vec2<i32>(floor((lo.xz - wp.origin.xz) * inv)), vec2<i32>(0));
  let c1 = min(vec2<i32>(floor((hi.xz - wp.origin.xz) * inv)), vec2<i32>(nx - 1, nz - 1));
  let j0 = i32(wLayer(lo.y));
  let j1 = i32(wLayer(hi.y));
  if (c1.x < c0.x || c1.y < c0.y) { return; }
  let count = (c1.x - c0.x + 1) * (c1.y - c0.y + 1) * (j1 - j0 + 1);
  if (count > 4096) {
    let g = clamp(vec2<i32>(floor((b.xz - wp.origin.xz) * inv)), vec2<i32>(0), vec2<i32>(nx - 1, nz - 1));
    wPut((wLayer(b.y) * u32(nz) + u32(g.y)) * u32(nx) + u32(g.x), wb * wp.kern.x, team, h0);
    return;
  }
  let ab = b - a;
  let len2 = dot(ab, ab);
  var heading = vec2<f32>(0.0);
  let wedge = dirQ != 255u && u.dirCfg.x < 3.14159;
  if (wedge) {
    let br = f32(dirQ) * (6.28318530718 / 255.0);
    heading = vec2<f32>(sin(br), -cos(br));
  }
  let flatY = (wp.dims.w & 4u) != 0u;
  var k = 0u;
  for (var j = j0; j <= j1; j++) {
    let e0 = edges[j];
    let e1 = edges[j + 1];
    for (var z = c0.y; z <= c1.y; z++) {
      for (var x = c0.x; x <= c1.x; x++) {
        k++;
        let cxz = wp.origin.xz + (vec2<f32>(f32(x), f32(z)) + vec2<f32>(0.5)) * wp.cell.x;
        var d : f32;
        var t = 1.0;
        if (isLine && len2 > 1e-12) {
          // Height: the segment's middle within this layer, so a thick layer counts as near as its nearest part.
          let cy = select(clamp(mix(a.y, b.y, 0.5), e0, e1), mix(a.y, b.y, 0.5), flatY);
          let c = vec3<f32>(cxz.x, cy, cxz.y);
          t = dot(c - a, ab) / len2;
          if (t < 0.0) {
            if ((caps & 2u) == 0u) { continue; }
            d = distance(c, a);
          } else if (t > 1.0) {
            if ((caps & 4u) == 0u) { continue; }
            d = distance(c, b);
          } else {
            d = distance(c, a + ab * t);
          }
        } else {
          var dy = b.y - clamp(b.y, e0, e1);
          if (flatY) { dy = 0.0; }
          d = length(vec3<f32>(cxz.x - b.x, dy, cxz.y - b.z));
        }
        let du = d / r;
        if (du > 1.0) { continue; }
        var v = wRamp(du) * mix(wa, wb, clamp(t, 0.0, 1.0));
        if (wedge) {
          let o = cxz - b.xz;
          let dl = length(o);
          if (dl > r * 1e-4) {
            let off = acos(clamp(dot(o / dl, heading), -1.0, 1.0));
            let sw = max(u.dirCfg.y, 0.02);
            let e = clamp((off - (u.dirCfg.x - sw)) / (2.0 * sw), 0.0, 1.0);
            v = v * (1.0 - e * e * (3.0 - 2.0 * e)) * u.dirCfg.z;
          }
        }
        wPut((u32(j) * u32(nz) + u32(z)) * u32(nx) + u32(x), v, team, wHash(h0 + k * 7u));
      }
    }
  }
}

@compute @workgroup_size(256)
fn csWorld(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  var out : VsOut;
  let sprite = gid.x + gid.y * nwg.x * 256u;
  if (sprite >= bitcast<u32>(u.filterRangeA.x)) { return; }
  let corner = 0u;
  let blockShift = u.rowCfg.z;
  let block = sprite >> blockShift;
  let local = sprite & ((1u << blockShift) - 1u);
  // All chunks share one block-start buffer, so each starts at its own base.
  let row = blockStarts[u.filterCfg.y + block] + local;

  // Blocks may overhang the candidate range; collapse the overhang rather than
  // trimming the draw, so vertex-id to row stays a shift and a mask.
  var reject = row < u.rowCfg.x || row >= u.rowCfg.y;

  let packedA = positions[row * 2u];
  let packedB = positions[row * 2u + 1u];
  let qx = f32(packedA & 0xffffu);
  let qy = f32(packedA >> 16u);
  let qz = f32(packedB & 0xffffu);
  let team = packedB >> 16u;
  // The colour's group: the row's team, or under "each group in its colour" (split mode 3) its group of the Compare window.
  var hueId = team;

  var p = u.aabbMin.xyz + vec3<f32>(qx, qy, qz) * (1.0 / 65535.0) * u.aabbSize.xyz;
  // Inside or outside the volumes, at the row's true height: before the ground
  // projection flattens it.
  if (!volKeep(p)) { reject = true; }
  let flags = u.rowCfg.w;
  if ((flags & 2u) != 0u) { p.y = u.shape2.z; }

  // Distance culling. Slices the field to a shell around the camera, which is
  // how you read density inside a building without the roof and the far side of
  // the map summing on top of it.
  let cullNear = u.camCull.w;
  let cullFar = bitcast<f32>(u.filterCfg.z);
  //
  // Along the view axis rather than from the eye when asked, which turns the cut
  // from a sphere into a plane parallel to the screen: it stays put when the
  // camera turns, and leaves a flat face to read rather than a curved one.
  if (false && (cullNear > 0.0 || cullFar > 0.0)) {
    var dist = distance(u.camCull.xyz, p);
    if (u.cullPlane.w > 0.5) { dist = dot(p - u.camCull.xyz, u.cullPlane.xyz); }
    if (dist < cullNear) { reject = true; }
    if (cullFar > 0.0 && dist > cullFar) { reject = true; }
  }

  if (!passFilters(row)) { reject = true; }

  var sgn = 1.0;
  if ((flags & 4u) != 0u) {
    // Mode in the low byte, the slot its column landed in above it.
    let splitMode = u.filterCfg.w & 0xffu;
    let splitSlot = u.filterCfg.w >> 8u;
    // Each table is half the buffer. A group past its table still draws.
    let tableSize = arrayLength(&teamSign) / 2u;
    var groupSign = 1.0;
    if (team < tableSize) { groupSign = teamSign[team]; }
    if (splitMode == 0u) {
      sgn = groupSign;
    } else {
      // A split by column takes its sign from the column, but the groups still
      // decide who is drawn: their table then holds 1 shown, 0 hidden, so a
      // group unticked in the Teams list or left out of the group filter stays
      // hidden whichever way the difference is split.
      if (groupSign == 0.0) { reject = true; }
      // The split column rides the same packed per-row buffer the filters use.
      let v = filterValues[splitSlot * u.filterCfg.x + row];
      if (splitMode == 3u) {
        // Each group of the Compare window in its own colour (R3-7): the column holds the row's first group + 1
        // (0: in none), the second table which groups are shown. Every row counts 1; the group picks the hue.
        let gi = u32(max(0.0, v + 0.5));
        sgn = 0.0;
        if (gi > 0u && gi < tableSize) {
          sgn = teamSign[tableSize + gi];
          hueId = gi - 1u;
        }
      } else if (splitMode == 1u) {
        // The categories' signs are the second table. A category id past it
        // belongs to neither side and is rejected.
        let cat = u32(max(0.0, v + 0.5));
        sgn = 0.0;
        if (cat < tableSize) { sgn = teamSign[tableSize + cat]; }
      } else {
        // Rows in neither range are dropped, not counted as zero, so a split over
        // two of five values compares exactly those two.
        sgn = 0.0;
        if (v >= u.splitRanges.x && v <= u.splitRanges.y) { sgn = 1.0; }
        else if (v >= u.splitRanges.z && v <= u.splitRanges.w) { sgn = -1.0; }
      }
    }
    if (sgn == 0.0) { reject = true; }
    // Each side normalised to its own total, when asked: see sideScales.
    if (sgn > 0.0) { sgn = sgn * u.teamCfg.z; } else { sgn = sgn * u.teamCfg.w; }
  }
  if (u.dirCfg2.y >= 0.0) {
    // Heat weighed by value (render/valueWeight.ts). A row worth nothing draws
    // nothing; a net value carries its sign.
    let w = filterValues[u32(u.dirCfg2.y) * u.filterCfg.x + row] * u.dirCfg2.z;
    if (!(abs(w) > 0.0)) { reject = true; }
    sgn = sgn * w;
  }
  out.sign = sgn;
  out.dir = vec4<f32>(0.0);
  out.dirPx = 1.0;
  var dirQ = 255u;
  if ((flags & 512u) != 0u) { dirQ = (dirs[row >> 2u] >> ((row & 3u) * 8u)) & 0xffu; }
  // The direction field counts only rows that point somewhere.
  if (u.dirCfg.w > 0.5 && dirQ == 255u) { reject = true; }

  // Where this sprite's group sits on the Oklab colour plane.
  //
  // The centre of its slice of the circle, (i + 0.5) / n, not the edge: edges
  // put group 0 at hue 0 and — only when n is even — group n/2 exactly opposite
  // it, so a five-group map and a six-group map would disagree about what
  // "opposite" means. Centres keep the spacing even at every count.
  //
  // Indexed by the raw group id over the total group count, so hiding a group
  // leaves every other group's colour exactly where it was.
  //
  // While the groups fit in the team palette (render/colors.ts TEAM_PALETTES,
  // which one in dirCfg2.w) each takes its own colour, lightness and all, in z.
  var teamAB = vec3<f32>(0.0, 0.0, 0.7);
  let palette = min(u32(max(0.0, u.dirCfg2.w)), TEAM_PAL_COUNT - 1u);
  // A team's own place in the palette, plus one (render/colors.ts teamSlots): -1 is neutral, 0 by its place in the list.
  var slot = 0.0;
  if ((flags & 128u) != 0u && (u.filterCfg.w & 0xffu) == 0u) {
    let slotsAt = arrayLength(&teamSign) / 2u;
    if (hueId < slotsAt) { slot = teamSign[slotsAt + hueId]; }
  }
  if (slot != 0.0) {
    if (slot > 0.0) {
      let c = TEAM_PAL[TEAM_PAL_START[palette] + min(u32(slot), TEAM_PAL_LEN[palette]) - 1u];
      teamAB = vec3<f32>(c.y, c.z, c.x);
    }
  } else if ((flags & 128u) != 0u && f32(hueId) != u.teamCfg.x && max(1u, u32(u.aabbSize.w)) <= TEAM_PAL_LEN[palette]) {
    let c = TEAM_PAL[TEAM_PAL_START[palette] + hueId % max(1u, u32(u.aabbSize.w))];
    teamAB = vec3<f32>(c.y, c.z, c.x);
  } else if ((flags & 128u) != 0u && f32(hueId) != u.teamCfg.x) {
    let groups = max(1u, u32(u.aabbSize.w));
    let n = max(1u, u32(u.teamCfg.y));
    var slice = hueId % groups;
    if (n < groups) {
      // More groups than there are hues anyone can tell apart, so ids are placed
      // by repeated halving: 0, the far side, the quarter points, the eighths.
      // Reversing the bits of the id *is* that sequence, and it puts ids that are
      // close together — which here means neighbouring landing places — as far
      // apart on the circle as it allows.
      slice = (reverse16(hueId) * n) >> 16u;
    }
    let hue = (f32(slice) + 0.5) / f32(n) * 6.28318530718;
    teamAB = vec3<f32>(vec2<f32>(cos(hue), sin(hue)) * 0.115, 0.7);
  }
  out.teamAB = teamAB;

  var fade = 1.0;
  if ((flags & 8u) != 0u) {
    let tl = times[row];
    let rowTime = u.timeCfg.x + f32(tl & 0xffffu) * u.timeCfg.y;
    let lifeQ = tl >> 16u;
    // 65535 marks "this person never appears again", which is a viewing
    // decision rather than a duration, so it must survive quantisation.
    var life = u.timeCfg.w;
    if (lifeQ != 65535u) { life = f32(lifeQ) * u.timeCfg.z; }
    let age = max(0.0, u.shape2.w - rowTime);
    if (age > life) {
      reject = true;
    } else if (u.aabbMin.w > 0.0) {
      // Fade out over the last fraction of the row's life instead of vanishing.
      // A datapoint disappearing between one frame and the next reads as a
      // flicker rather than as a thing ending, and with one sample live per
      // person the whole field flickers at the sample rate.
      var t = 1.0;
      if (life > 0.0) { t = age / life; }
      let start = 1.0 - clamp(u.aabbMin.w, 0.0, 1.0);
      fade = 1.0 - smoothstep(start, 1.0, t);
    }
  }
  out.fade = fade;

  // Outside the cut: tested on the world position, as the level's own fragments are.
  var visible = 1.0;
  if (cutAway(p)) { visible = visible * u.cutLo.w; }
  out.visible = visible;

  // ---- the segment from the route's previous sample to this row
  let la = lineStarts[row * 3u];
  let lb = lineStarts[row * 3u + 1u];
  var lineFlags = lb >> 16u;
  if ((lineFlags & 1u) == 0u) { reject = true; }
  var a = u.lineMin.xyz
    + vec3<f32>(f32(la & 0xffffu), f32(la >> 16u), f32(lb & 0xffffu)) * (1.0 / 65535.0) * u.lineSize.xyz;
  if ((flags & 2u) != 0u) { a.y = u.shape2.z; }

  // ---- playback: a head moving between samples, and a tail that fades.
  // lineSize.w is how many seconds the tail lasts (0: not playing back), and
  // lineMin.w the playhead. A segment the playhead is inside of is drawn to
  // where the person is now, interpolated, with a round end - the moving point.
  var fadeA = 1.0;
  var fadeB = 1.0;
  let trail = u.lineSize.w;
  if (trail > 0.0) {
    let now = u.lineMin.w;
    let tB = u.timeCfg.x + f32(times[row] & 0xffffu) * u.timeCfg.y;
    let seconds = bitcast<f32>(lineStarts[row * 3u + 2u]);
    let tA = tB - seconds;
    if (tA >= now) { reject = true; }
    var tEnd = tB;
    if (tB > now && seconds > 0.0) {
      p = mix(a, p, clamp((now - tA) / seconds, 0.0, 1.0));
      tEnd = now;
      lineFlags = lineFlags | 4u;
    }
    fadeA = clamp(1.0 - (now - tA) / trail, 0.0, 1.0);
    fadeB = clamp(1.0 - (now - tEnd) / trail, 0.0, 1.0);
    if (fadeA <= 0.0 && fadeB <= 0.0) { reject = true; }
  }
  if (reject || fade <= 0.0 || visible <= 0.0) { return; }
  let w = sgn * fade * visible * u.shape2.y;
  worldAdd(a, p, w * fadeA, w * fadeB, lineFlags, 255u, worldTeam(out.teamAB, sgn, flags), row);
}
