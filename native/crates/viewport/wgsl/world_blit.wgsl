
@group(0) @binding(0) var cloud : texture_2d<f32>;
@group(0) @binding(1) var samp : sampler;
// x: how far the cloud has faded in over the sprites.
@group(0) @binding(2) var<uniform> blit : vec4<f32>;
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
fn fsBlit(in : FsOut) -> @location(0) vec4<f32> {
  return textureSampleLevel(cloud, samp, in.uv, 0.0) * blit.x;
}
