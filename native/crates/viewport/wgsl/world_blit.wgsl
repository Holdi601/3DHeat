
@group(0) @binding(0) var cloud : texture_2d<f32>;
@group(0) @binding(1) var samp : sampler;
// x: how far the cloud has faded in over the sprites; y: the bars' halo strength (0: none); zw: a halo texel.
@group(0) @binding(2) var<uniform> blit : vec4<f32>;
// The bars' glow at a quarter of the picture's size (worldBars.ts), blurred here into a soft halo added over it.
@group(0) @binding(3) var halo : texture_2d<f32>;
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
  let c = textureSampleLevel(cloud, samp, in.uv, 0.0) * blit.x;
  if (blit.y <= 0.0) { return c; }
  // Thirteen taps on two rings and the centre, two and four halo texels out: a soft glow, added (no alpha), so it
  // lightens the level round the hottest bars without hiding it.
  var sum = textureSampleLevel(halo, samp, in.uv, 0.0).rgb * 0.2;
  for (var i = 0; i < 6; i++) {
    let a = f32(i) * 1.0471976 + 0.5;
    let d = vec2<f32>(cos(a), sin(a)) * blit.zw;
    sum += textureSampleLevel(halo, samp, in.uv + d * 1.5, 0.0).rgb * 0.08;
    sum += textureSampleLevel(halo, samp, in.uv + d * 3.5, 0.0).rgb * 0.0533;
  }
  // A third of it: a halo, never a white-out that hides the bars under it.
  return c + vec4<f32>(sum * (0.35 * blit.y * blit.x), 0.0);
}
