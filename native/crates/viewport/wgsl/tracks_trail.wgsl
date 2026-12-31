
struct SceneUniforms {
  viewProj : mat4x4<f32>,
  camera   : vec4<f32>,
  cfg      : vec4<f32>,
  level    : array<vec4<f32>, 3>,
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


struct TrailOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) colour : vec4<f32>,
  @location(1) world : vec3<f32>,
};

@vertex
fn vsTrail(@location(0) position : vec4<f32>, @location(1) colour : vec4<f32>) -> TrailOut {
  var out : TrailOut;
  out.colour = colour;
  out.world = position.xyz;
  out.pos = u.viewProj * vec4<f32>(position.xyz - u.camera.xyz, 1.0);
  return out;
}

@fragment
fn fsTrail(in : TrailOut) -> @location(0) vec4<f32> {
  if (in.colour.a <= 0.002 || cutAway(in.world)) { discard; }
  return in.colour;
}
