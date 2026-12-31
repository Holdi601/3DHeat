

// The level's atlas, or the renderer's opaque placeholder when there is none.
@group(1) @binding(0) var atlas : texture_2d<f32>;
@group(1) @binding(1) var atlasSampler : sampler;
@group(1) @binding(2) var<storage, read> tiles : array<vec4<f32>>;

fn tileRect(tile : u32) -> vec4<f32> {
  if (tile == 0u) { return vec4<f32>(0.0); }
  return tiles[tile - 1u];
}

fn sampleAtlasGrad(uv : vec2<f32>, tile : vec4<f32>, dx : vec2<f32>, dy : vec2<f32>) -> vec4<f32> {
  if (tile.z == 0.0) {
    return textureSampleGrad(atlas, atlasSampler, clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), dx, dy);
  }
  let size = abs(tile.zw);
  let local = select(clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), fract(uv), tile.zw > vec2<f32>(0.0));
  return textureSampleGrad(atlas, atlasSampler, tile.xy + local * size, dx * size, dy * size);
}

const BLEND_MARK : f32 = 16.0;

// Layer j of the blend set whose head is head: its tile's rectangle, and the vertex's UV (and its derivatives)
// mapped to its own.
fn blendLayerAt(head : vec4<f32>, j : u32) -> u32 { return u32(head.x) + j * 3u; }
fn blendUv(at : u32, uv : vec2<f32>) -> vec2<f32> {
  let m = tiles[at + 1u];
  let o = tiles[at + 2u];
  return vec2<f32>(m.x * uv.x + m.y * uv.y + o.x, m.z * uv.x + m.w * uv.y + o.y);
}
fn blendDuv(at : u32, d : vec2<f32>) -> vec2<f32> {
  let m = tiles[at + 1u];
  return vec2<f32>(m.x * d.x + m.y * d.y, m.z * d.x + m.w * d.y);
}
fn blendLayers(head : vec4<f32>) -> u32 { return u32(clamp(head.z - BLEND_MARK, 0.0, 4.0)); }
fn blendShare(at : u32, weights : vec4<f32>) -> f32 { return weights[min(u32(tiles[at + 2u].z), 3u)]; }
// A blend set's chip mask (BLEND_MASK in its kind) and how much of a pixel its layer covers at that layer's share
// (data/atlas.ts chipEdge/chipCover): none at no share, the baked chips at all of it, the chips widening between.
fn blendIsMask(at : u32) -> bool { return tiles[at + 2u].w > 0.5; }
fn blendMaskCoverage(mask : f32, share : f32) -> f32 {
  let edge = 1.0 + 0.060 - (0.5 + 0.060) * clamp(share, 0.0, 1.0);
  return smoothstep(edge - 0.5 * 0.060, edge + 0.5 * 0.060, mask);
}

// A blend layer's tint (data/atlas.ts blendTable): the head's y is the table index of one vec4 a layer, its rgb
// multiplying the layer's texels (any value, above 1 too); 0 for a set without tints, which then reads nothing more.
fn blendTint(head : vec4<f32>, j : u32) -> vec3<f32> {
  if (head.y < 0.5) { return vec3<f32>(1.0); }
  return tiles[u32(head.y) + j].xyz;
}
fn blendTinted(s : vec4<f32>, head : vec4<f32>, j : u32) -> vec4<f32> { return vec4<f32>(s.rgb * blendTint(head, j), s.a); }

fn sampleAtlas(uv : vec2<f32>, tile : vec4<f32>) -> vec4<f32> {
  let dx = dpdx(uv);
  let dy = dpdy(uv);
  if (tile.z >= BLEND_MARK) {
    let at = blendLayerAt(tile, 0u);
    return blendTinted(sampleAtlasGrad(blendUv(at, uv), tiles[at], blendDuv(at, dx), blendDuv(at, dy)), tile, 0u);
  }
  return sampleAtlasGrad(uv, tile, dx, dy);
}

// A blend set's layers mixed by the vertex's weights; any other tile as sampleAtlas. Uniform control flow, as it.
fn sampleAtlasBlend(uv : vec2<f32>, tile : vec4<f32>, weights : vec4<f32>) -> vec4<f32> {
  let dx = dpdx(uv);
  let dy = dpdy(uv);
  if (tile.z < BLEND_MARK) { return sampleAtlasGrad(uv, tile, dx, dy); }
  // A chip mask (blendIsMask) shapes the edge between its layer and the rest instead of a crossfade.
  var maskSlot = 4u;
  var mask = 1.0;
  for (var j = 0u; j < blendLayers(tile); j = j + 1u) {
    let at = blendLayerAt(tile, j);
    if (blendIsMask(at)) {
      mask = sampleAtlasGrad(blendUv(at, uv), tiles[at], blendDuv(at, dx), blendDuv(at, dy)).r;
      maskSlot = min(u32(tiles[at + 2u].z), 3u);
    }
  }
  var sum = vec4<f32>(0.0);
  var total = 0.0;
  var masked = vec4<f32>(0.0);
  var maskedW = 0.0;
  for (var j = 0u; j < blendLayers(tile); j = j + 1u) {
    let at = blendLayerAt(tile, j);
    let w = select(blendShare(at, weights), 0.0, blendIsMask(at));
    if (w > 0.002) {
      let s = blendTinted(sampleAtlasGrad(blendUv(at, uv), tiles[at], blendDuv(at, dx), blendDuv(at, dy)), tile, j);
      if (min(u32(tiles[at + 2u].z), 3u) == maskSlot) {
        masked = s;
        maskedW = w;
      } else {
        sum = sum + w * s;
        total = total + w;
      }
    }
  }
  if (maskedW > 0.0) {
    if (total <= 0.0) { return masked; }
    return mix(sum / total, masked, blendMaskCoverage(mask, maskedW / (maskedW + total)));
  }
  if (total <= 0.0) {
    let at = blendLayerAt(tile, 0u);
    return blendTinted(sampleAtlasGrad(blendUv(at, uv), tiles[at], blendDuv(at, dx), blendDuv(at, dy)), tile, 0u);
  }
  return sum / total;
}


fn meshColour(colour : vec3<f32>) -> vec3<f32> { return colour; }
fn meshUv(uv : vec2<f32>) -> vec2<f32> { return uv; }
fn meshTile(tile : u32) -> vec4<f32> { return tileRect(tile); }
fn meshWeights(w : vec4<f32>) -> vec4<f32> { return w; }

struct PeelUniforms {
  viewProj : mat4x4<f32>,
  // xy: viewport in pixels, z: depth-compare epsilon, w: 1 once the atlas has
  // decoded, so its cut-out texels are not surfaces
  cfg      : vec4<f32>,
  // The cut (cut/draw.ts): low xyz and what is left outside it, high xyz and 1 with a slab, the slab on the ground.
  cutLo    : vec4<f32>,
  cutHi    : vec4<f32>,
  cutSlab  : vec4<f32>,
  camera   : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : PeelUniforms;

fn cutAway(p : vec3<f32>) -> bool {
  if (any(p < u.cutLo.xyz) || any(p > u.cutHi.xyz)) { return true; }
  if (u.cutHi.w < 0.5) { return false; }
  let s = dot(p.xz, u.cutSlab.xy);
  return s < u.cutSlab.z || s > u.cutSlab.w;
}

@group(0) @binding(1) var prevDepth : texture_depth_2d;

struct PeelOut {
  @builtin(position) pos : vec4<f32>,
  // -1 on a vertex with no texture.
  @location(0) uv : vec2<f32>,
  @location(1) @interpolate(flat) tile : vec4<f32>,
  @location(2) world : vec3<f32>,
};

@vertex
fn vsPeel(
  @location(0) position : vec3<f32>,
  @location(1) uv : vec2<f32>,
  @location(2) tile : u32,
) -> PeelOut {
  var out : PeelOut;
  out.pos = u.viewProj * vec4<f32>(position - u.camera.xyz, 1.0);
  out.uv = meshUv(uv);
  out.tile = meshTile(tile);
  out.world = position;
  return out;
}

@fragment
fn fsPeel(in : PeelOut) {
  // Sampled first: the mip level comes from the UV's derivatives, which are
  // only valid in uniform control flow, and both tests below discard. The clamp
  // keeps an untextured vertex's -1 a legal read; its result is not used.
  let alpha = sampleAtlas(in.uv, in.tile).a;
  let prev = textureLoad(prevDepth, vec2<i32>(in.pos.xy), 0);
  // Reverse-Z: at or in front of the last layer is at or above it, by a share of its depth (render/depth.ts).
  if (in.pos.z >= prev * (1.0 - u.cfg.z)) { discard; }
  if (u.cfg.w > 0.5 && (in.tile.z != 0.0 || in.uv.x >= 0.0) && alpha < 0.5) { discard; }
  // What is cut away hides nothing: neither gone nor as a trace does it stand before the heat.
  if (cutAway(in.world)) { discard; }
}

fn boxPoint(c : vec3<f32>, r0 : vec4<f32>, r1 : vec4<f32>, r2 : vec4<f32>) -> vec3<f32> {
  return vec3<f32>(dot(r0.xyz, c) + r0.w, dot(r1.xyz, c) + r1.w, dot(r2.xyz, c) + r2.w);
}
/** The same from the camera: its place taken off before the corner is added. */
fn boxNear(c : vec3<f32>, r0 : vec4<f32>, r1 : vec4<f32>, r2 : vec4<f32>) -> vec3<f32> {
  return vec3<f32>(dot(r0.xyz, c) + (r0.w - u.camera.x), dot(r1.xyz, c) + (r1.w - u.camera.y), dot(r2.xyz, c) + (r2.w - u.camera.z));
}

@vertex
fn vsPeelBox(
  @location(0) corner : vec3<f32>,
  @location(5) r0 : vec4<f32>,
  @location(6) r1 : vec4<f32>,
  @location(7) r2 : vec4<f32>,
) -> PeelOut {
  var out : PeelOut;
  out.world = boxPoint(corner, r0, r1, r2);
  // As 'vsBox', to the bit: a layer is told from the surface before it by a small share of its depth.
  out.pos = u.viewProj * vec4<f32>(boxNear(corner, r0, r1, r2), 1.0);
  out.uv = vec2<f32>(-1.0);
  out.tile = vec4<f32>(0.0);
  return out;
}
