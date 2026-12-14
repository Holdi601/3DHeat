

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

@group(0) @binding(0) var<uniform> bp : BinParams;
@group(0) @binding(1) var<storage, read> bins : array<u32>;
@group(0) @binding(2) var<storage, read_write> tiles : array<u32>;
@group(0) @binding(3) var sums : texture_storage_2d<rgba32float, write>;
@group(0) @binding(4) var radii : texture_storage_2d<rgba32float, write>;
@group(0) @binding(6) var edgeSums : texture_storage_2d<rgba32float, write>;
@group(0) @binding(7) var edgeRadii : texture_storage_2d<rgba32float, write>;
// The fold's coarse cells (FOLD_COARSE_RATIO): each tile's 8 x 8 blocks of 2 x 2 cells, then
// (after all tiles' of those) its 4 x 4 blocks of 4 x 4, 12 floats each.
@group(0) @binding(8) var<storage, read_write> coarse : array<vec4<f32>>;

var<workgroup> reach : atomic<u32>;
// Each cell's part of the coarse cells: its channels' sums; |w|, |w| x its position (x, y), |w| x
// its radius; its least radius (-1: rows across a depth edge, never folded coarse; 1e9: no rows).
var<workgroup> wgS : array<vec4<f32>, 256>;
var<workgroup> wgP : array<vec4<f32>, 256>;
// |w| x its position's square (x x, y y, x y), in the tile's own coordinates.
var<workgroup> wgV : array<vec4<f32>, 256>;
var<workgroup> wgMin : array<f32, 256>;
// Its largest radius.
var<workgroup> wgMax : array<f32, 256>;
// Each block's largest reach (the tile's 4 x 4 blocks), for the fold's skip.
var<workgroup> blockReach : array<atomic<u32>, 16>;

fn wide(i : u32) -> f32 {
  let lo = bins[i];
  let hi = bins[i + 1u];
  if (hi == 0u) { return f32(lo); }
  // Small negatives exactly, rather than as a difference of two huge numbers.
  if (hi == 0xffffffffu) { return -f32(0u - lo); }
  return f32(bitcast<i32>(hi)) * 4294967296.0 + f32(lo);
}

@compute @workgroup_size(16, 16)
fn csResolve(@builtin(global_invocation_id) g : vec3<u32>, @builtin(local_invocation_index) li : u32, @builtin(local_invocation_id) lid : vec3<u32>, @builtin(workgroup_id) wg : vec3<u32>) {
  if (li == 0u) { atomicStore(&reach, 0u); }
  if (li < 16u) { atomicStore(&blockReach[li], 0u); }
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
    if ((bp.grid.w & 2u) != 0u) { a = wide(bp.chan.z * plane + cell * 2u) / bp.scale.x; }
    var r = 0.0;
    var sum = vec4<f32>(w, 0.0, 0.0, 0.0);
    // The rows across a depth edge, a dense cell's: their own sums, radius and depth.
    var eSum = vec4<f32>(0.0);
    var eRad = vec4<f32>(0.0);
    if (dense && bp.edge.z != 0u) {
      let e = bp.edge.x;
      let ew = wide(e + cell * 2u) / bp.scale.x;
      var ea = abs(ew);
      if ((bp.grid.w & 2u) != 0u) { ea = wide(e + bp.chan.z * plane + cell * 2u) / bp.scale.x; }
      if (ea > 0.0) {
        var er = bp.scale.z;
        if ((bp.grid.w & 1u) != 0u) { er = (wide(e + bp.chan.y * plane + cell * 2u) / bp.scale.y) / ea; }
        er = clamp(er, 1e-3, 32.0);
        eSum = vec4<f32>(ew, 0.0, 0.0, 0.0);
        if ((bp.grid.w & 4u) != 0u) {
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
        if ((bp.grid.w & 4u) != 0u) { ab = unpack2x16float(bins[at + 2u]); }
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
      if ((bp.grid.w & 1u) != 0u) { r = (wide(bp.chan.y * plane + cell * 2u) / bp.scale.y) / a; }
      r = clamp(r, 1e-3, 32.0);
      if ((bp.grid.w & 4u) != 0u) {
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
      aV = a * vec4<f32>(p.x * p.x + 0.083333, p.y * p.y + 0.083333, p.x * p.y, 0.0);
      if (aMin >= 0.0) { aMin = min(aMin, r); }
      aMax = max(aMax, r);
    }
    if (cr > 0u) {
      atomicMax(&reach, cr);
      atomicMax(&blockReach[(lid.y / 4u) * 4u + lid.x / 4u], cr);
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
    let per = 16u / side;
    let o = vec2<u32>(k % per, k / per) * side;
    var cS = vec4<f32>(0.0);
    var cP = vec4<f32>(0.0);
    var cV = vec4<f32>(0.0);
    var cMin = 1e9;
    var cMax = 0.0;
    for (var y = 0u; y < side; y++) {
      for (var x = 0u; x < side; x++) {
        let j = (o.y + y) * 16u + o.x + x;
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
    let blocks = bp.tiles.x * bp.tiles.y * 64u;
    let at = select(tile * 64u + k, blocks + tile * 16u + k, big);
    let m = cP.yz / n;
    let v = cV.xyz / n - vec3<f32>(m.x * m.x, m.y * m.y, m.x * m.y);
    coarse[at * 3u] = cS;
    coarse[at * 3u + 1u] = vec4<f32>(vec2<f32>(wg.xy * 16u) + m, cP.w / n, cMin);
    coarse[at * 3u + 2u] = vec4<f32>(max(v.xy, vec2<f32>(0.0)), v.z, cMax);
  }
  if (li == 0u) { tiles[wg.y * bp.tiles.x + wg.x] = atomicLoad(&reach); }
  if (li < 16u) {
    let b = vec2<u32>(wg.x * 4u + li % 4u, wg.y * 4u + li / 4u);
    tiles[bp.tiles.x * bp.tiles.y + b.y * bp.tiles.x * 4u + b.x] = atomicLoad(&blockReach[li]);
  }
}

// Each tile's reach becomes the most any cell within 32 of it reaches (the tiles two
// round it), and its blocks' reach is copied beside it for the fold.
@group(0) @binding(5) var<storage, read_write> reachOut : array<u32>;

@compute @workgroup_size(8, 8)
fn csDilate(@builtin(global_invocation_id) g : vec3<u32>) {
  if (g.x >= bp.tiles.x || g.y >= bp.tiles.y) { return; }
  let nt = bp.tiles.x * bp.tiles.y;
  let bw = bp.tiles.x * 4u;
  for (var k = 0u; k < 16u; k++) {
    let b = (g.y * 4u + k / 4u) * bw + g.x * 4u + k % 4u;
    reachOut[nt + b] = tiles[nt + b];
  }
  var m = 0u;
  for (var dy = -2; dy <= 2; dy++) {
    for (var dx = -2; dx <= 2; dx++) {
      let x = i32(g.x) + dx;
      let y = i32(g.y) + dy;
      if (x < 0 || y < 0 || x >= i32(bp.tiles.x) || y >= i32(bp.tiles.y)) { continue; }
      m = max(m, tiles[u32(y) * bp.tiles.x + u32(x)]);
    }
  }
  reachOut[g.y * bp.tiles.x + g.x] = m;
}
