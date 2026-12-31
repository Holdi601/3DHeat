
struct SceneUniforms {
  viewProj : mat4x4<f32>,
  camera   : vec4<f32>,
  cfg      : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : SceneUniforms;
@group(1) @binding(0) var<storage, read> boxes : array<u32>;

struct BoxOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) @interpolate(flat, first) colour : vec3<f32>,
};

const CORNER = array<vec3<f32>, 8>(
  vec3<f32>(0.5, 0.5, 0.5),
  // Of one side only: the first corner of its two triangles.
  vec3<f32>(0.5, -0.5, -0.5), vec3<f32>(-0.5, 0.5, -0.5), vec3<f32>(-0.5, -0.5, 0.5),
  vec3<f32>(0.5, 0.5, -0.5), vec3<f32>(-0.5, 0.5, 0.5), vec3<f32>(0.5, -0.5, 0.5),
  vec3<f32>(0.0),
);

fn number(i : u32) -> f32 { return bitcast<f32>(boxes[i]); }

@vertex
fn vsBox(@builtin(vertex_index) v : u32) -> BoxOut {
  var out : BoxOut;
  let i = (v >> 3u) * 6u;
  let corner = CORNER[v & 7u];
  let centre = vec3<f32>(number(i), number(i + 1u), number(i + 2u));
  let cy = cos(number(i + 4u));
  let sy = sin(number(i + 4u));
  let cp = cos(number(i + 5u));
  let sp = sin(number(i + 5u));
  // Yaw about world Y, then pitch about the rotated X.
  let ry = mat3x3<f32>(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy);
  let rx = mat3x3<f32>(1.0, 0.0, 0.0, 0.0, cp, sp, 0.0, -sp, cp);
  let rot = ry * rx;
  // Which way along each of the box's axes the eye lies: it is where the picture's x, y and w are all 0. Without
  // perspective (no axis has a w) it lies where the depth grows.
  let c = u.viewProj * vec4<f32>(centre - u.camera.xyz, 1.0);
  let x = u.viewProj * vec4<f32>(rot[0], 0.0);
  let y = u.viewProj * vec4<f32>(rot[1], 0.0);
  let z = u.viewProj * vec4<f32>(rot[2], 0.0);
  let yz = cross(y.xyw, z.xyw);
  let d = -dot(x.xyw, yz);
  let eye = vec3<f32>(dot(c.xyw, yz), dot(c.xyw, cross(z.xyw, x.xyw)), dot(c.xyw, cross(x.xyw, y.xyw))) * d;
  let flat_ = x.w == 0.0 && y.w == 0.0 && z.w == 0.0;
  let side = select(vec3<f32>(-1.0), vec3<f32>(1.0), select(eye, vec3<f32>(x.z, y.z, z.z), flat_) > vec3<f32>(0.0));
  out.pos = u.viewProj * vec4<f32>((centre - u.camera.xyz) + rot * (corner * side * u.cfg.z), 1.0);
  // Two fixed lights plus ambient, as the cubes'.
  let n = rot * (max(corner, vec3<f32>(0.0)) * 2.0 * side);
  let key = max(0.0, dot(n, normalize(vec3<f32>(0.45, 0.8, 0.35))));
  let fill = max(0.0, dot(n, normalize(vec3<f32>(-0.5, 0.2, -0.6))));
  out.colour = unpack4x8unorm(boxes[i + 3u]).rgb * (0.34 + 0.62 * key + 0.18 * fill);
  return out;
}

@fragment
fn fsBox(in : BoxOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.colour, 1.0);
}

struct BoxLookOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) colour : vec4<f32>,
};

@vertex
fn vsBoxLook(@builtin(vertex_index) v : u32) -> BoxLookOut {
  var out : BoxLookOut;
  let i = (v >> 1u) * 6u;
  let t = f32(v & 1u);
  let cp = cos(number(i + 5u));
  let dir = vec3<f32>(sin(number(i + 4u)) * cp, sin(number(i + 5u)), -cos(number(i + 4u)) * cp);
  out.colour = vec4<f32>(mix(vec3<f32>(1.0), unpack4x8unorm(boxes[i + 3u]).rgb, 0.35), mix(0.95, 0.0, t));
  out.pos = u.viewProj * vec4<f32>((vec3<f32>(number(i), number(i + 1u), number(i + 2u)) - u.camera.xyz) + dir * (t * u.cfg.z), 1.0);
  return out;
}

@fragment
fn fsBoxLook(in : BoxLookOut) -> @location(0) vec4<f32> {
  return in.colour;
}
