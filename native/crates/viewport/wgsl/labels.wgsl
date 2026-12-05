
struct Item {
  p0: vec2f,
  p1: vec2f,
  p2: vec2f,
  kind: u32,
  pad0: u32,
  uv: vec4f,
  r: f32,
  dashOn: f32,
  dashOff: f32,
  phase: f32,
  clip: vec4f,
  c0: u32,
  c1: u32,
  c2: u32,
  c3: u32,
  c4: u32,
  opacity: f32,
  pad1: u32,
  pad2: u32,
};

struct View {
  size: vec2f,
  pad: vec2f,
};

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> items: array<Item>;
@group(0) @binding(2) var atlas: texture_2d<f32>;
@group(0) @binding(3) var smp: sampler;

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f,
  @location(1) @interpolate(flat) item: u32,
};

const CORNERS = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0), vec2f(0.0, 1.0));

fn rot(v: vec2f, a: f32) -> vec2f {
  let c = cos(a);
  let s = sin(a);
  return vec2f(v.x * c - v.y * s, v.x * s + v.y * c);
}

@vertex
fn vsLabel(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> Out {
  let it = items[ii];
  let k = CORNERS[vi];
  var at = it.p0;
  var local = vec2f(0.0);
  if (it.kind == 0u) {
    // A box: a pixel's margin round it for the edge's smoothing.
    local = mix(vec2f(-1.0), it.p1 + vec2f(1.0), k);
    at = it.p0 + local;
  } else if (it.kind == 1u) {
    local = k * it.p1;
    at = it.p0 + rot(local, it.r);
  } else if (it.kind == 2u) {
    // A line: along it from its start, across it from its middle, half a pixel more each side.
    let d = it.p1 - it.p0;
    let len = length(d);
    let dir = select(vec2f(1.0, 0.0), d / max(len, 1e-6), len > 1e-6);
    let n = vec2f(-dir.y, dir.x);
    let half = max(it.r, 1.0) * 0.5 + 1.0;
    local = vec2f(k.x * len, (k.y * 2.0 - 1.0) * half);
    at = it.p0 + dir * local.x + n * local.y;
  } else {
    if (vi == 1u) {
      at = it.p1;
    } else if (vi == 2u) {
      at = it.p2;
    } else if (vi > 2u) {
      at = it.p0;
    }
  }
  var o: Out;
  o.pos = vec4f(at.x / view.size.x * 2.0 - 1.0, 1.0 - at.y / view.size.y * 2.0, 0.0, 1.0);
  o.local = local;
  o.item = ii;
  return o;
}

fn premul(c: u32) -> vec4f {
  let v = unpack4x8unorm(c);
  return vec4f(v.rgb * v.a, v.a);
}

fn sdBox(p: vec2f, half: vec2f, r: f32) -> f32 {
  let q = abs(p) - half + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

@fragment
fn fsLabel(in: Out) -> @location(0) vec4f {
  let it = items[in.item];
  let px = in.pos.xy;
  if (px.x < it.clip.x || px.y < it.clip.y || px.x >= it.clip.z || px.y >= it.clip.w) {
    discard;
  }
  var c = vec4f(0.0);
  if (it.kind == 0u) {
    // A box: its background under the border (as CSS draws it), the border over it, a side's
    // colour where the border is nearest that side.
    let size = it.p1;
    let p = in.local;
    let r = min(it.r, min(size.x, size.y) * 0.5);
    let outer = clamp(0.5 - sdBox(p - size * 0.5, size * 0.5, r), 0.0, 1.0);
    let b = it.uv;
    let lo = vec2f(b.x, b.y);
    let hi = size - vec2f(b.z, b.w);
    let ih = max(hi - lo, vec2f(0.0)) * 0.5;
    var inner = 0.0;
    if (ih.x > 0.0 && ih.y > 0.0) {
      let ri = max(r - max(max(b.x, b.y), max(b.z, b.w)), 0.0);
      inner = clamp(0.5 - sdBox(p - (lo + hi) * 0.5, ih, min(ri, min(ih.x, ih.y))), 0.0, 1.0);
    }
    let bg = premul(it.c0);
    var side = it.c4;
    var best = 1e9;
    let e = 1e-3;
    if (b.x > 0.0) { let d = p.x / b.x; if (d < best) { best = d; side = it.c4; } }
    if (b.y > 0.0) { let d = p.y / b.y; if (d < best) { best = d; side = it.c1; } }
    if (b.z > 0.0) { let d = (size.x - p.x) / b.z; if (d < best) { best = d; side = it.c2; } }
    if (b.w > 0.0) { let d = (size.y - p.y) / b.w; if (d < best) { best = d; side = it.c3; } }
    let bc = premul(side);
    let edge = bc + bg * (1.0 - bc.a);
    let f = select(1.0, inner / max(outer, e), outer > e);
    c = mix(edge, bg, clamp(f, 0.0, 1.0)) * outer;
  } else if (it.kind == 1u) {
    let uv = it.uv.xy + in.local * (it.uv.zw / max(it.p1, vec2f(1e-6)));
    let t = textureSampleLevel(atlas, smp, uv / vec2f(textureDimensions(atlas)), 0.0);
    let tint = unpack4x8unorm(it.c0);
    let a = t.a * tint.a;
    c = vec4f(t.rgb * tint.rgb * a, a);
  } else if (it.kind == 2u) {
    let w = max(it.r, 0.0);
    let cover = clamp(max(w, 1.0) * 0.5 + 0.5 - abs(in.local.y), 0.0, 1.0) * min(w, 1.0);
    if (it.dashOn > 0.0) {
      let m = in.local.x + it.phase;
      let period = it.dashOn + it.dashOff;
      if (m - floor(m / period) * period >= it.dashOn) {
        discard;
      }
    }
    c = premul(it.c0) * cover;
  } else {
    c = premul(it.c0);
  }
  return c * it.opacity;
}
