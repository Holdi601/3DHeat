

@group(0) @binding(0) var volTex : texture_2d<u32>;

// The block's k-th vector: cfg at 0, then the matrices, the infos, the outline points.
fn volAt(k : i32) -> vec4<f32> {
  return bitcast<vec4<f32>>(textureLoad(volTex, vec2<i32>(k & 1023, k / 1024), 0));
}
fn volCfg() -> vec4<f32> { return volAt(0); }
fn volM(j : i32) -> vec4<f32> { return volAt(1 + j); }
fn volInfo(i : i32) -> vec4<f32> { return volAt(769 + i); }

fn volPoint(k : i32) -> vec2<f32> {
  let v = volAt(1025 + (k >> 1u));
  if ((k & 1) == 0) { return v.xy; }
  return v.zw;
}

fn volHolds(i : i32, p : vec3<f32>) -> bool {
  let info = volInfo(i);
  let ph = vec4<f32>(p, 1.0);
  let uy = dot(volM(i * 3 + 1), ph);
  let code = i32(info.x + 0.5);
  if (code == 4) {
    if (abs(uy) > 1.0) { return false; }
    let start = i32(info.z + 0.5);
    let n = i32(info.w + 0.5);
    var inside = false;
    var b = volPoint(start + n - 1);
    for (var k = 0; k < n; k = k + 1) {
      let a = volPoint(start + k);
      if ((a.y > p.z) != (b.y > p.z) && p.x < (b.x - a.x) * (p.z - a.y) / (b.y - a.y) + a.x) { inside = !inside; }
      b = a;
    }
    return inside;
  }
  let ux = dot(volM(i * 3), ph);
  let uz = dot(volM(i * 3 + 2), ph);
  if (code == 1) { return abs(ux) <= 1.0 && abs(uy) <= 1.0 && abs(uz) <= 1.0; }
  if (code == 2) { return ux * ux + uy * uy + uz * uz <= 1.0; }
  return ux * ux + uz * uz <= 1.0 && abs(uy) <= 1.0;
}

fn volSelected(p : vec3<f32>) -> bool {
  let count = min(i32(volCfg().y + 0.5), 256);
  var inInclude = false;
  for (var i = 0; i < count; i = i + 1) {
    if (volInfo(i).y > 0.0) {
      if (!inInclude && volHolds(i, p)) { inInclude = true; }
    } else if (volHolds(i, p)) {
      return false;
    }
  }
  return volCfg().z < 0.5 || inInclude;
}

fn volKeep(p : vec3<f32>) -> bool {
  if (volCfg().x < 0.5) { return true; }
  let sel = volSelected(p);
  if (volCfg().x < 1.5) { return sel; }
  return !sel;
}

struct ContourUniforms {
  color : array<vec4<f32>, 256>,
  // clip to world, seen from the camera
  inv : mat4x4<f32>,
  // width, height, clear depth, the camera's x
  view : vec4<f32>,
  // Where the canvas starts in the target, pixels (the native viewport draws into the window); the camera's y and z.
  origin : vec4<f32>,
};
@group(0) @binding(1) var<uniform> cu : ContourUniforms;
@group(0) @binding(2) var depthTex : texture_depth_2d;

struct VsOut {
  @builtin(position) pos : vec4<f32>,
};

@vertex
fn vsContour(@builtin(vertex_index) vid : u32) -> VsOut {
  var out : VsOut;
  let p = vec2<f32>(f32((vid & 1u) << 1u), f32(vid & 2u));
  out.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  return out;
}

fn volEdge(i : i32, p : vec3<f32>) -> f32 {
  let info = volInfo(i);
  let ph = vec4<f32>(p, 1.0);
  let ux = dot(volM(i * 3), ph);
  let uy = dot(volM(i * 3 + 1), ph);
  let uz = dot(volM(i * 3 + 2), ph);
  let code = i32(info.x + 0.5);
  if (code == 1) { return max(max(abs(ux), abs(uy)), abs(uz)) - 1.0; }
  if (code == 2) { return length(vec3<f32>(ux, uy, uz)) - 1.0; }
  if (code == 4) {
    let start = i32(info.z + 0.5);
    let n = i32(info.w + 0.5);
    var d = 1e30;
    var inside = false;
    var b = volPoint(start + n - 1);
    for (var k = 0; k < n; k++) {
      let a = volPoint(start + k);
      let e = b - a;
      let q = p.xz - a;
      let h = clamp(dot(q, e) / max(dot(e, e), 1e-12), 0.0, 1.0);
      d = min(d, length(q - e * h));
      if ((a.y > p.z) != (b.y > p.z) && p.x < (b.x - a.x) * (p.z - a.y) / (b.y - a.y) + a.x) { inside = !inside; }
      b = a;
    }
    let halfH = 1.0 / max(1e-9, length(volM(i * 3 + 1).xyz));
    return max(select(d, -d, inside), (abs(uy) - 1.0) * halfH);
  }
  return max(length(vec2<f32>(ux, uz)) - 1.0, abs(uy) - 1.0);
}

@fragment
fn fsContour(in : VsOut) -> @location(0) vec4<f32> {
  let fp = in.pos.xy - cu.origin.xy;
  let px = vec2<i32>(fp);
  let depth = textureLoad(depthTex, px, 0);
  let ndc = vec2<f32>(fp.x / cu.view.x * 2.0 - 1.0, 1.0 - fp.y / cu.view.y * 2.0);
  let w = cu.inv * vec4<f32>(ndc, depth, 1.0);
  let near = w.xyz / w.w;
  let eye = vec3<f32>(cu.view.w, cu.origin.zw);
  let p = near + eye;
  // The place a pixel on, across and down: each volume's function is taken there too, instead of its derivative,
  // which no loop of a length of its own may take. So the loop ends at the volumes there are.
  let across = near + dpdx(near) + eye;
  let down = near + dpdy(near) + eye;
  let count = i32(volCfg().y + 0.5);
  let width = max(0.5, volCfg().w);
  var col = vec4<f32>(0.0);
  for (var i = 0; i < count; i++) {
    let f = volEdge(i, p);
    // Farther off than any line of this width reaches (a pixel changes f by at most 0.25 where a line is drawn).
    if (abs(f) > 0.25 * (0.5 * width + 1.0)) { continue; }
    let fw = abs(volEdge(i, across) - f) + abs(volEdge(i, down) - f);
    let a = select(1.0 - smoothstep(0.5 * width, 0.5 * width + 1.0, abs(f) / max(fw, 1e-12)), 0.0, fw > 0.25);
    let c = cu.color[i];
    let alpha = a * c.a;
    if (alpha > col.a) { col = vec4<f32>(c.rgb, alpha); }
  }
  if (depth == cu.view.z) { col.a = 0.0; }
  return col;
}
