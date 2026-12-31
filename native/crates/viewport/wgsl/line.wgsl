
struct SceneUniforms {
  viewProj : mat4x4<f32>,
  // camera xyz, unused
  camera   : vec4<f32>,
  // fade start, fade end, size/length, brightness
  cfg      : vec4<f32>,
  // What only the level's passes read (MeshUniforms).
  level    : array<vec4<f32>, 3>,
  // The cut (cut/draw.ts): low xyz and what is left outside it, high xyz and 1 with a slab, the slab on the ground.
  cutLo    : vec4<f32>,
  level2   : array<vec4<f32>, 2>,
  cutHi    : vec4<f32>,
  cutSlab  : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : SceneUniforms;

fn cutAway(p : vec3<f32>) -> bool {
  if (any(p < u.cutLo.xyz) || any(p > u.cutHi.xyz)) { return true; }
  if (u.cutHi.w < 0.5) { return false; }
  let s = dot(p.xz, u.cutSlab.xy);
  return s < u.cutSlab.z || s > u.cutSlab.w;
}


fn lineBase(enc : f32) -> f32 {
  if (enc >= 0.0) { return enc; }
  let x = -enc;
  return (x - floor(x)) / 0.999;
}
fn lineAlpha(enc : f32, d : f32) -> f32 {
  if (enc >= 0.0) { return enc; }
  let x = -enc;
  let m = floor(x);
  let k = m / 8.0;
  return (x - m) / 0.999 * smoothstep(2.0 * k, 6.0 * k, d);
}

struct LineOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) colour : vec4<f32>,
  @location(1) world : vec3<f32>,
};

@vertex
fn vsLine(
  @location(0) position : vec3<f32>,
  @location(1) colour : vec4<f32>,
) -> LineOut {
  var out : LineOut;
  out.colour = colour;
  out.world = position;
  out.pos = u.viewProj * vec4<f32>(position - u.camera.xyz, 1.0);
  return out;
}

// 0 every triangle, 1 the solid ones only, 2 the see-through ones only (SEE_THROUGH_BELOW): a constant of the pipeline.
override alphaPass : f32 = 0.0;

@fragment
fn fsLine(in : LineOut) -> @location(0) vec4<f32> {
  if (alphaPass > 0.5 && (alphaPass < 1.5) != (lineBase(in.colour.a) >= 0.995)) { discard; }
  if (cutAway(in.world)) { discard; }
  let d = distance(in.world, u.camera.xyz);
  // A look line fades out near the camera (lineFade.ts).
  let fade = (1.0 - smoothstep(u.cfg.x, u.cfg.y, d)) * select(1.0, lineAlpha(in.colour.a, d) / max(lineBase(in.colour.a), 1e-6), in.colour.a < 0.0);
  if (fade <= 0.001) { discard; }
  return vec4<f32>(in.colour.rgb, lineBase(in.colour.a) * fade);
}
