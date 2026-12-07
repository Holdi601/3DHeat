
struct SceneUniforms {
  viewProj : mat4x4<f32>,
  camera   : vec4<f32>,
  cfg      : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : SceneUniforms;
@group(1) @binding(0) var skinTex : texture_2d<f32>;
@group(1) @binding(1) var skinSampler : sampler;
// The surface atlas: normal x, y, roughness, metal (`figures/skinLayout.ts`).
@group(1) @binding(2) var surfaceTex : texture_2d<f32>;

struct FigureOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) colour : vec4<f32>,
  @location(1) world : vec3<f32>,
  @location(2) edge : vec3<f32>,
  @location(3) @interpolate(flat) solid : f32,
  @location(4) normal : vec3<f32>,
  @location(5) gloss : f32,
  @location(6) uv : vec2<f32>,
  // Whether the triangle is in the atlas, its cut-out threshold, its tint word; the team's colour.
  @location(7) @interpolate(flat) skin : vec3<f32>,
  @location(8) @interpolate(flat) team : vec3<f32>,
  // The figure's position from its origin, turned into the world (the tangent frame's derivatives).
  @location(9) local : vec3<f32>,
};
// 0 every part, 1 the solid parts only, 2 the see-through ones only (SEE_THROUGH_BELOW): a constant of the pipeline.
override alphaPass : f32 = 0.0;

fn shadeFigure(base : vec3<f32>, n : vec3<f32>, gloss : f32) -> vec3<f32> {
  if (n.x == 0.0 && n.y == 0.0 && n.z == 0.0) { return min(vec3<f32>(1.0), base * 1.0); }
  let sun = max(0.0, dot(n, vec3<f32>(0.4561, 0.7906, 0.4358)));
  let h = 0.5 + 0.5 * n.y;
  let up = max(0.0, n.y);
  let sheen = gloss * (0.07 + 0.3 * up * up);
  let ground = vec3<f32>(0.27, 0.26, 0.25);
  let light = 0.06 + ground + (vec3<f32>(0.46, 0.48, 0.52) - ground) * h + vec3<f32>(0.82, 0.8, 0.76) * sun;
  let c = base * light + sheen * vec3<f32>(0.78, 0.88, 1.0);
  return min(c, vec3<f32>(0.7)) + 0.3 * (1.0 - exp(-max(c - vec3<f32>(0.7), vec3<f32>(0.0)) / 0.3));
}

fn lookColour(own : vec3<f32>, team : vec3<f32>, tw : f32) -> vec3<f32> {
  var base = own;
  if (tw > 1.5) {
    let k = clamp(dot(own, vec3<f32>(0.299, 0.587, 0.114)) * 2.4, 0.35, 1.0);
    base = mix(own, min(team * k, vec3<f32>(1.0)), vec3<f32>(0.22));
  }
  if (tw - 2.0 * floor(tw * 0.5) > 0.5) { base = team * base; }
  return base;
}

fn edgeOf(code : f32) -> vec3<f32> {
  if (code < 0.5) { return vec3<f32>(1.0); }
  let c = u32(code - 0.5);
  let k = c % 3u;
  let m = c / 3u;
  let b = vec3<f32>(select(0.0, 1.0, k == 0u), select(0.0, 1.0, k == 1u), select(0.0, 1.0, k == 2u));
  return max(b, vec3<f32>(f32(m & 1u), f32((m >> 1u) & 1u), f32((m >> 2u) & 1u)));
}

fn edgeShade(e : vec3<f32>) -> f32 {
  let w = max(fwidth(e), vec3<f32>(1e-6));
  let px = e / w;
  let near = min(px.x, min(px.y, px.z));
  let across = mix(1.0 / w, vec3<f32>(1e6), step(vec3<f32>(0.999), e));
  let size = min(across.x, min(across.y, across.z));
  let line = (1.0 - smoothstep(0.35, 1.35, near)) * smoothstep(3.0, 9.0, size);
  return 1.0 - 0.5 * line;
}

fn articulate(v0 : vec3<f32>, yaw : f32, pitch0 : f32, point : bool, art0 : vec4<f32>, art1 : vec4<f32>, art2 : vec4<f32>) -> vec3<f32> {
  var v = v0;
  let kind = art0.x;
  // Landing gear up (GEAR_UP off the slot): a gear part folds into its pivot.
  let gearUp = pitch0 < -250.0 && pitch0 > -999.0;
  var pitch = pitch0;
  if (gearUp) { pitch = pitch0 + 200.0; }
  if (kind > 4.5) {
    if (gearUp && point) { return art0.yzw; }
    return v;
  }
  if (kind > 3.5) {
    var power = 1.0;
    if (pitch < -100.5) { power = clamp((-101.0 - pitch) / 98.0, 0.0, 1.0); }
    let a = u.camera.w * art1.w * power;
    let k = art1.xyz;
    var c0 = vec3<f32>(0.0);
    if (point) { c0 = art0.yzw; }
    let w = v - c0;
    return c0 + w * cos(a) + cross(k, w) * sin(a) + k * dot(k, w) * (1.0 - cos(a));
  }
  if (kind >= 1.5 && pitch > -50.0) {
    let d = vec3<f32>(cos(art1.w), 0.0, sin(art1.w));
    var tr = vec3<f32>(0.0);
    if (point) { tr = art1.xyz; }
    let w = v - tr;
    let along = dot(w, d);
    let side = w - d * along - vec3<f32>(0.0, w.y, 0.0);
    let a = pitch - art2.x;
    let c = cos(a);
    let s = sin(a);
    v = tr + d * (along * c - w.y * s) + vec3<f32>(0.0, along * s + w.y * c, 0.0) + side;
  }
  if (kind > 0.5 && kind < 2.5) {
    let a = yaw - art0.w;
    let c = cos(a);
    let s = sin(a);
    var cp = vec2<f32>(0.0);
    if (point) { cp = art0.yz; }
    let r = v.xz - cp;
    let q = cp + vec2<f32>(r.x * c - r.y * s, r.x * s + r.y * c);
    v = vec3<f32>(q.x, v.y, q.y);
  }
  return v;
}

fn surfaceNormal(n : vec3<f32>, dp1 : vec3<f32>, dp2 : vec3<f32>, duv1 : vec2<f32>, duv2 : vec2<f32>, xy : vec2<f32>, scale : f32) -> vec3<f32> {
  // dP/du and dP/dv from the two pixel steps (their scale does not matter), turned with the texture's own
  // handedness (a mirrored half of a model), laid into the surface.
  let det = duv1.x * duv2.y - duv2.x * duv1.y;
  if (det == 0.0) { return n; }
  let sg = sign(det);
  var t = (dp1 * duv2.y - dp2 * duv1.y) * sg;
  var b = (dp2 * duv1.x - dp1 * duv2.x) * sg;
  t = t - n * dot(n, t);
  b = b - n * dot(n, b);
  let tl = length(t);
  let bl = length(b);
  if (tl < 1e-30 || bl < 1e-30) { return n; }
  let c = xy * 2.0 - vec2<f32>(1.0);
  let z = sqrt(max(0.0, 1.0 - dot(c, c)));
  let k = c * scale;
  // +Y of the map is up in the image, the texture's v runs down: the bitangent is along -v.
  let p = t * (k.x / tl) - b * (k.y / bl) + n * z;
  let l = length(p);
  if (l < 1e-6) { return n; }
  return p / l;
}

fn surfaceSpecular(base : vec3<f32>, n : vec3<f32>, v : vec3<f32>, l : vec3<f32>, rough : f32, metal : f32, sunCol : vec3<f32>, sky : vec3<f32>, ground : vec3<f32>, ao : f32) -> vec3<f32> {
  let r = clamp(rough, 0.12, 1.0);
  let f0 = mix(vec3<f32>(0.04), base, clamp(metal, 0.0, 1.0));
  let h = normalize(l + v);
  let nl = max(dot(n, l), 0.0);
  let nh = max(dot(n, h), 0.0);
  let lh = max(dot(l, h), 0.0);
  let a = r * r;
  let a2 = a * a;
  let d = nh * nh * (a2 - 1.0) + 1.0;
  let spec = min(a2 / (3.14159265 * d * d) * nl * 0.25 / max(lh * lh, 0.05), 6.0);
  let nv = clamp(dot(n, v), 0.0, 1.0);
  let sharp = (1.0 - r) * (1.0 - r);
  let fres = f0 + (vec3<f32>(1.0) - f0) * (pow(1.0 - nv, 5.0) * sharp);
  let rd = reflect(-v, n);
  let env = mix(ground, sky, 0.5 + 0.5 * clamp(rd.y, -1.0, 1.0)) * (1.5 * (1.0 - 0.5 * r));
  return f0 * sunCol * spec + fres * env * ao;
}

fn surfaceLight(base : vec3<f32>, n : vec3<f32>, v : vec3<f32>, l : vec3<f32>, rough : f32, metal : f32, ao : f32, sunCol : vec3<f32>, sky : vec3<f32>, ground : vec3<f32>, ambient : f32) -> vec3<f32> {
  let nl = max(dot(n, l), 0.0);
  let hemi = vec3<f32>(ambient) + ground + (sky - ground) * (0.5 + 0.5 * n.y);
  let m = clamp(metal, 0.0, 1.0);
  let diffuse = base * (1.0 - m) * (hemi * ao + sunCol * nl);
  return diffuse + surfaceSpecular(base, n, v, l, rough, m, sunCol, sky, ground, ao);
}

fn shadeSurface(base : vec3<f32>, n : vec3<f32>, v : vec3<f32>, surf : vec4<f32>, gloss : f32) -> vec3<f32> {
  let up = max(0.0, n.y);
  let ground = vec3<f32>(0.27, 0.26, 0.25);
  var c = surfaceLight(base, n, v, vec3<f32>(0.4561, 0.7906, 0.4358), surf.z, surf.w, 1.0, vec3<f32>(0.82, 0.8, 0.76), vec3<f32>(0.46, 0.48, 0.52), ground, 0.06);
  c = c + gloss * (0.07 + 0.3 * up * up) * vec3<f32>(0.78, 0.88, 1.0);
  return min(c, vec3<f32>(0.7)) + 0.3 * (1.0 - exp(-max(c - vec3<f32>(0.7), vec3<f32>(0.0)) / 0.3));
}
@vertex
fn vsFigure(
  @location(0) position : vec3<f32>,
  @location(1) colour : vec4<f32>,
  @location(2) normal : vec4<f32>,
  @location(3) tint : f32,
  @location(4) origin : vec4<f32>,
  @location(5) forward : vec4<f32>,
  @location(6) upAxis : vec4<f32>,
  @location(7) team : vec4<f32>,
  @location(8) art0 : vec4<f32>,
  @location(9) art1 : vec4<f32>,
  @location(10) art2 : vec4<f32>,
) -> FigureOut {
  var out : FigureOut;
  // Not drawn: a dart's vertex of another domain's shape (`symbols/darts.ts`).
  var dom = 0.0;
  if (team.w <= -999.5) { dom = f32((u32(-team.w - 999.5) >> 16u) & 15u); }
  dom = max(dom, 1.0);
  if (origin.w <= 0.0 || (art2.y > 0.5 && abs(art2.y - 1.0 - dom) > 0.5)) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.colour = vec4<f32>(0.0);
    out.world = vec3<f32>(0.0);
    out.edge = vec3<f32>(1.0);
    out.solid = 1.0;
    out.normal = vec3<f32>(0.0);
    out.gloss = 0.0;
    out.uv = vec2<f32>(0.0);
    out.skin = vec3<f32>(0.0);
    out.team = vec3<f32>(0.0);
    out.local = vec3<f32>(0.0);
    return out;
  }
  let f = forward.xyz;
  let up = upAxis.xyz;
  let r = cross(f, up);
  let p = articulate(position, upAxis.w, team.w, true, art0, art1, art2) * origin.w;
  let local = f * p.x + up * p.y + r * p.z;
  let world = origin.xyz + local;
  out.local = local;
  let an = articulate(normal.xyz, upAxis.w, team.w, false, art0, art1, art2);
  let n = f * an.x + up * an.y + r * an.z;
  let tw = tint - 8.0 * floor(tint / 8.0);
  // The place in the atlas: -(1 + x * 4096 + y), 12 bits an axis (figures/skinLayout.ts packSkinUv).
  let q = max(-art2.w - 1.0, 0.0);
  let qx = floor(q / 4096.0);
  out.uv = vec2<f32>(qx, q - qx * 4096.0) / 4095.0;
  out.skin = vec3<f32>(select(0.0, 1.0, art2.w < -0.5), floor(tint / 8.0) / 255.0, tw);
  out.team = team.rgb;
  out.normal = n;
  out.gloss = normal.w;
  out.colour = vec4<f32>(colour.rgb, colour.a * forward.w);
  out.world = world;
  out.edge = edgeOf(art2.z);
  out.solid = select(0.0, 1.0, colour.a >= 0.995);
  out.pos = u.viewProj * vec4<f32>(world, 1.0);
  return out;
}

@fragment
fn fsFigure(in : FigureOut) -> @location(0) vec4<f32> {
  // Sampled before anything is left out, in uniform control flow.
  let tex = textureSample(skinTex, skinSampler, in.uv);
  let k = edgeShade(in.edge);
  let duv1 = dpdx(in.uv);
  let duv2 = dpdy(in.uv);
  let dp1 = dpdx(in.local);
  let dp2 = dpdy(in.local);
  if (alphaPass > 0.5 && (alphaPass < 1.5) != (in.solid > 0.5)) { discard; }
  let inAtlas = in.skin.x > 0.5;
  if (inAtlas && tex.a < in.skin.y) { discard; }
  let own = select(in.colour.rgb, tex.rgb, inAtlas);
  var base = lookColour(own, in.team, in.skin.z);
  if (in.team.r < 0.0) { base = -in.team * (0.55 + 0.9 * dot(own, vec3<f32>(0.299, 0.587, 0.114))); }
  let nl = length(in.normal);
  var nn = vec3<f32>(0.0);
  if (nl > 1e-6) { nn = in.normal / nl; }
  var lit = shadeFigure(base, nn, in.gloss);
  // Surface maps where the figure is near enough to show them (SURFACE_FOOT), faded in: no read past that.
  let ts = vec2<f32>(textureDimensions(surfaceTex));
  let foot = max(length(duv1 * ts), length(duv2 * ts));
  var w = 0.0;
  if (inAtlas && nl > 1e-6) { w = 1.0 - smoothstep(4.0, 8.0, foot); }
  if (w > 0.0) {
    let sm = textureSampleGrad(surfaceTex, skinSampler, in.uv, duv1, duv2);
    let sn = surfaceNormal(nn, dp1, dp2, duv1, duv2, sm.xy, 1.0);
    lit = mix(lit, shadeSurface(base, sn, normalize(u.camera.xyz - in.world), sm, in.gloss), vec3<f32>(w));
  }
  let a = in.colour.a * select(1.0, tex.a, inAtlas && in.solid < 0.5);
  let d = distance(in.world, u.camera.xyz);
  let fade = 1.0 - smoothstep(u.cfg.x, u.cfg.y, d);
  if (fade <= 0.001) { discard; }
  return vec4<f32>(lit * k, a * fade);
}
