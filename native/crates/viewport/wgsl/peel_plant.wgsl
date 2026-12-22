

// The level's atlas, or the renderer's opaque placeholder when there is none.
@group(1) @binding(0) var atlas : texture_2d<f32>;
@group(1) @binding(1) var atlasSampler : sampler;
@group(1) @binding(2) var<storage, read> tiles : array<vec4<f32>>;

fn tileRect(tile : u32) -> vec4<f32> {
  if (tile == 0u) { return vec4<f32>(0.0); }
  return tiles[tile - 1u];
}

fn sampleAtlas(uv : vec2<f32>, tile : vec4<f32>) -> vec4<f32> {
  let dx = dpdx(uv);
  let dy = dpdy(uv);
  if (tile.z == 0.0) {
    return textureSampleGrad(atlas, atlasSampler, clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), dx, dy);
  }
  let size = abs(tile.zw);
  let local = select(clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), fract(uv), tile.zw > vec2<f32>(0.0));
  return textureSampleGrad(atlas, atlasSampler, tile.xy + local * size, dx * size, dy * size);
}


@group(1) @binding(3) var<uniform> backed : vec4<u32>;

fn meshColour(colour : vec3<f32>) -> vec3<f32> { return select(vec3<f32>(1.0), colour, backed.x != 0u); }
fn meshUv(uv : vec2<f32>) -> vec2<f32> { return select(vec2<f32>(-1.0), uv, backed.y != 0u); }
fn meshTile(tile : u32) -> vec4<f32> { return tileRect(select(0u, tile, backed.z != 0u)); }

struct PeelUniforms {
  viewProj : mat4x4<f32>,
  // xy: viewport in pixels, z: depth-compare epsilon, w: 1 once the atlas has
  // decoded, so its cut-out texels are not surfaces
  cfg      : vec4<f32>,
  // The cut (cut/draw.ts): low xyz and what is left outside it, high xyz and 1 with a slab, the slab on the ground.
  cutLo    : vec4<f32>,
  cutHi    : vec4<f32>,
  cutSlab  : vec4<f32>,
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
  out.pos = u.viewProj * vec4<f32>(position, 1.0);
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

@vertex
fn vsPeelPlant(
  @location(0) position : vec3<f32>,
  @location(3) uv : vec2<f32>,
  @location(4) tile : u32,
  @location(5) row0 : vec4<f32>,
  @location(6) row1 : vec4<f32>,
  @location(7) row2 : vec4<f32>,
) -> PeelOut {
  var out : PeelOut;
  out.world = vec3<f32>(dot(row0.xyz, position) + row0.w, dot(row1.xyz, position) + row1.w, dot(row2.xyz, position) + row2.w);
  out.pos = u.viewProj * vec4<f32>(out.world, 1.0);
  out.uv = meshUv(uv);
  out.tile = meshTile(tile);
  return out;
}
