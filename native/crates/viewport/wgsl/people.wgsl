
struct SceneUniforms {
  viewProj : mat4x4<f32>,
  camera   : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : SceneUniforms;

// The outline's corner q of a person at `at`, facing the eye, or as the picture lies (its right and up) in an orthographic view.
fn blobAt(at : vec4<f32>, q : vec3<f32>, eye : vec3<f32>, ortho : bool, right : vec3<f32>, top : vec3<f32>) -> vec3<f32> {
  var r = vec3<f32>(1.0, 0.0, 0.0);
  var up = vec3<f32>(0.0, 1.0, 0.0);
  if (ortho) {
    r = normalize(right);
    up = normalize(top);
  } else {
    let w = normalize(at.xyz + vec3<f32>(0.0, at.w, 0.0) - eye);
    let l = length(w.xz);
    if (l > 0.0001) { r = vec3<f32>(-w.z / l, 0.0, w.x / l); }
    up = vec3<f32>(-r.z * w.y, r.z * w.x - r.x * w.z, r.x * w.y);
  }
  return at.xyz + (r * q.x + up * q.y + vec3<f32>(0.0, q.z, 0.0)) * at.w;
}

// Vertex v of the blob, seen from the camera.
fn blobNear(at : vec4<f32>, v : u32) -> vec3<f32> {
  var corners = array<vec3<f32>, 12>(vec3<f32>(0.200000, 0.000000, 1.500000), vec3<f32>(0.161803, 0.117557, 1.500000), vec3<f32>(0.061803, 0.190211, 1.500000), vec3<f32>(-0.061803, 0.190211, 1.500000), vec3<f32>(-0.161803, 0.117557, 1.500000), vec3<f32>(-0.200000, 0.000000, 1.500000), vec3<f32>(-0.100000, 0.000000, 0.250000), vec3<f32>(-0.080902, -0.058779, 0.250000), vec3<f32>(-0.030902, -0.095106, 0.250000), vec3<f32>(0.030902, -0.095106, 0.250000), vec3<f32>(0.080902, -0.058779, 0.250000), vec3<f32>(0.100000, -0.000000, 0.250000));
  let c = v % 3u;
  var j = 0u;
  if (c != 0u) { j = v / 3u + c; }
  let m = u.viewProj;
  let ortho = m[0].w == 0.0 && m[1].w == 0.0 && m[2].w == 0.0;
  return blobAt(vec4<f32>(at.xyz - u.camera.xyz, at.w), corners[j], vec3<f32>(0.0), ortho, vec3<f32>(m[0].x, m[1].x, m[2].x), vec3<f32>(m[0].y, m[1].y, m[2].y));
}

struct Out {
  @builtin(position) pos : vec4<f32>,
  @location(0) colour : vec4<f32>,
};

@vertex
fn vsPeople(@builtin(vertex_index) v : u32, @location(0) at : vec4<f32>, @location(1) colour : vec4<f32>) -> Out {
  return Out(u.viewProj * vec4<f32>(blobNear(at, v), 1.0), vec4<f32>(colour.rgb, colour.a * 0.620000));
}

@vertex
fn vsPlaced(@builtin(vertex_index) v : u32, @location(0) at : vec4<f32>, @location(1) way : vec4<f32>, @location(2) up : vec4<f32>, @location(3) team : vec4<f32>) -> Out {
  if (up.x < 8388607.500000 || any(team.rgb < vec3<f32>(0.0))) { return Out(vec4<f32>(0.0, 0.0, 2.0, 1.0), vec4<f32>(0.0)); }
  return Out(u.viewProj * vec4<f32>(blobNear(at, v), 1.0), vec4<f32>(team.rgb, way.w * 0.620000));
}

@fragment
fn fsPeople(in : Out) -> @location(0) vec4<f32> {
  return in.colour;
}
