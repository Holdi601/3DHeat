@group(0) @binding(0) var glowTex : texture_2d<f32>;
@group(0) @binding(1) var samp : sampler;
struct FsOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};
@vertex
fn vsFull(@builtin(vertex_index) vid : u32) -> FsOut {
  var out : FsOut;
  let p = vec2<f32>(f32((vid & 1u) << 1u), f32(vid & 2u));
  out.uv = vec2<f32>(p.x, 1.0 - p.y);
  out.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  return out;
}
@fragment
fn fsHalo(in : FsOut) -> @location(0) vec4<f32> {
  let t = 1.0 / vec2<f32>(textureDimensions(glowTex));
  var s = textureSampleLevel(glowTex, samp, in.uv + vec2<f32>(-1.0, -1.0) * t, 0.0);
  s += textureSampleLevel(glowTex, samp, in.uv + vec2<f32>(1.0, -1.0) * t, 0.0);
  s += textureSampleLevel(glowTex, samp, in.uv + vec2<f32>(-1.0, 1.0) * t, 0.0);
  s += textureSampleLevel(glowTex, samp, in.uv + vec2<f32>(1.0, 1.0) * t, 0.0);
  return s * 0.25;
}
