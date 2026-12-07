
// A bar: the field's channels over its footprint, the height it stands at (relative to the grid's bottom), its cell
// (bars across x times z, plus x).
struct Bar {
  v : vec4<f32>,
  base : f32,
  cell : u32,
  pad0 : u32,
  pad1 : u32,
};
fn oklabToSrgb(L : f32, a : f32, b : f32) -> vec3<f32> {
  let l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  let m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  let s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  let l = l_ * l_ * l_;
  let m = m_ * m_ * m_;
  let s = s_ * s_ * s_;
  let lin = clamp(vec3<f32>(
     4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ), vec3<f32>(0.0), vec3<f32>(1.0));
  // Per-channel clamp rather than a gamut-preserving projection. It shifts the
  // hue of a boosted mixture that leaves sRGB, which is a real inaccuracy, but the
  // alternative costs a search per pixel and the boost is a legibility control
  // being dragged by hand — it is looked at, not measured.
  return select(
    1.055 * pow(lin, vec3<f32>(1.0 / 2.4)) - 0.055,
    lin * 12.92,
    lin <= vec3<f32>(0.0031308),
  );
}


struct BarsView {
  // world to clip, relative to the camera's origin (FrameParams.viewProjRel)
  viewProj : mat4x4<f32>,
  // grid corner x, bottom y, corner z (origin-relative), a bar's width
  origin : vec4<f32>,
  // 1 / frame gain, saturation, signed, response (not the bars': they have their own scale)
  look : vec4<f32>,
  // floor, team colours, team boost, how far the bars have risen (0..1)
  look2 : vec4<f32>,
  // 1 hexagons (0 squares), the tallest bar's height, 0, bars across x
  shape : vec4<f32>,
  // a pixel's size in the world per unit of clip w, the least width of a bar in pixels, 1 when the
  // depth is reversed (nearer larger), 0
  px : vec4<f32>,
  // the colour scale's place the glow starts from, its strength, 1 for a log height, the log's span (barLogRange)
  glow : vec4<f32>,
};
@group(0) @binding(0) var<uniform> bv : BarsView;
@group(0) @binding(1) var<storage, read> bars : array<Bar>;
@group(0) @binding(2) var lutTex : texture_2d<f32>;
@group(0) @binding(3) var lutSamp : sampler;
// The scene's depth: a bar behind the level is cut away a pixel at a time (the bars' own depth is multisampled).
@group(0) @binding(4) var sceneDepth : texture_depth_2d;
// Every bar's mean density, empty ones too (the fold's meter): a far bar takes its neighbours' mean height.
@group(0) @binding(5) var barGrid : texture_2d<f32>;

struct VOut {
  @builtin(position) pos : vec4<f32>,
  // the teams' colour (team heat), and the palette's opacity at the bar's value (the faint end fades out)
  @location(0) team : vec4<f32>,
  // the normal, and the palette's row (the difference's other side 0.75)
  @location(1) normal : vec4<f32>,
  // a column's face (x, y across it: its edge lines), the height up the bar, the bar's place on the ramp at its tip
  @location(2) face : vec4<f32>,
};

struct FOut {
  @location(0) colour : vec4<f32>,
  // What glows, for the halo laid round it (GpuBars.halo).
  @location(1) glow : vec4<f32>,
};

// The colour at a place on the ramp: the palette (its negative row for the difference's other side), or the
// teams' mix.
fn rampColour(hv : vec4<f32>, t : f32) -> vec3<f32> {
  var row = 0.25;
  if (bv.look.z > 0.5 && hv.r < 0.0) { row = 0.75; }
  var rgb = textureSampleLevel(lutTex, lutSamp, vec2<f32>(t, row), 0.0).rgb;
  if (bv.look2.y > 0.5) {
    let w = max(abs(hv.r), 1e-6);
    let ab = vec2<f32>(hv.g, hv.b) / w * max(0.0, bv.look2.z);
    rgb = oklabToSrgb(clamp(abs(hv.a) / w, 0.0, 1.0), ab.x, ab.y);
  }
  return rgb;
}

const GAP = 0.14;

// A bar's height, 0..1 of the tallest: straight from the heat or on a log scale of it.
fn heightOf(v : f32) -> f32 {
  let k = abs(v * bv.look.x) / max(bv.look.y, 1e-6);
  if (bv.glow.z > 0.5) {
    // From a bar of one row to the tallest (worldBars.ts barHeightOf): ten times the heat, one step taller.
    let r = max(bv.glow.w, 1.0);
    return clamp(log(1.0 + k * r) / log(1.0 + r), 0.0, 1.0);
  }
  return clamp(k, 0.0, 1.0);
}

// A bar's neighbour's height; off the grid counts as empty.
fn heightAt(x : i32, z : i32) -> f32 {
  let d = vec2<i32>(textureDimensions(barGrid));
  if (x < 0 || z < 0 || x >= d.x || z >= d.y) { return 0.0; }
  return heightOf(textureLoad(barGrid, vec2<i32>(x, z), 0).r);
}

// The mean height of a bar and its ring: six round a hexagon (odd rows half a bar right), eight round a square.
fn ringHeight(x : i32, z : i32, own : f32) -> f32 {
  var sum = own + heightAt(x - 1, z) + heightAt(x + 1, z);
  if (bv.shape.x > 0.5) {
    let o = select(-1, 0, (z & 1) == 1);
    sum += heightAt(x + o, z - 1) + heightAt(x + o + 1, z - 1) + heightAt(x + o, z + 1) + heightAt(x + o + 1, z + 1);
    return sum / 7.0;
  }
  sum += heightAt(x - 1, z - 1) + heightAt(x, z - 1) + heightAt(x + 1, z - 1) + heightAt(x - 1, z + 1) + heightAt(x, z + 1) + heightAt(x + 1, z + 1);
  return sum / 9.0;
}

@vertex
fn vsBars(@builtin(vertex_index) vid : u32, @builtin(instance_index) iid : u32) -> VOut {
  var out : VOut;
  let b = bars[iid];
  let cell = b.cell;
  let nx = max(1u, u32(bv.shape.w));
  let w = bv.origin.w;
  let col = f32(cell % nx);
  let rowI = cell / nx;
  var c = bv.origin.xz + (vec2<f32>(col, f32(rowI)) + vec2<f32>(0.5)) * w;
  // Hexagons: odd rows half a hexagon right, rows 1.5 corners apart (worldBars.ts hexCentre).
  if (bv.shape.x > 0.5) { c = bv.origin.xz + vec2<f32>(w * (col + 0.5 * f32(rowI & 1u)), 0.8660254 * w * f32(rowI)); }
  let foot = bv.origin.y + b.base;
  // Height and colour on one scale: straight from the heat (twice the heat, twice as tall) or on a log scale of it,
  // up to the scale's top - the tallest bar once the exposure has metered the bars (render/exposure.ts). Not the
  // composite's response: its saturating curve put the full height at two thirds of the colours, so every bar
  // past it stood equally tall (2026-12-06).
  let k = abs(b.v.r * bv.look.x) / max(bv.look.y, 1e-6);
  var hf = heightOf(b.v.r);
  // A bar only a few pixels across stands on pixels it partly covers, beside neighbours of other heights: as the
  // camera moves, tops and sides trade pixels and a far field of bars shimmers - more so on a log scale, where the
  // sparse edges of the heat stand tall too. So from 6 pixels across down to 2.5 a bar takes on the mean height of
  // its ring of neighbours (an empty one counting 0): the detail filtered to what the pixels can hold, smoothly with
  // the distance, never a jump (2026-12-07).
  let bpx = w / max(max((bv.viewProj * vec4<f32>(c.x, foot, c.y, 1.0)).w, 0.0) * bv.px.x, 1e-9);
  let lod = 1.0 - smoothstep(2.5, 6.0, bpx);
  if (lod > 0.0) { hf = mix(hf, ringHeight(i32(col), i32(rowI), hf), lod); }
  var t = hf;
  if (bv.look2.x > 0.0 && k > 1e-4) { t = mix(bv.look2.x, 1.0, hf); }
  let h = hf * bv.shape.y * bv.look2.w;
  var row = 0.25;
  if (bv.look.z > 0.5 && b.v.r < 0.0) { row = 0.75; }
  let alpha = textureSampleLevel(lutTex, lutSamp, vec2<f32>(t, row), 0.0).a;
  // Nothing to stand (or nothing the palette shows): outside the clip volume, so its triangles are dropped.
  if (!(h > 0.0) || alpha < 0.01) {
    out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
    return out;
  }
  // A pixel at the bar's distance, so a far bar never thins below the least width: a shape
  // thinner than a pixel comes and goes between pixels as the camera moves.
  let cw = (bv.viewProj * vec4<f32>(c.x, foot + 0.5 * h, c.y, 1.0)).w;
  let least = 0.5 * max(cw, 0.0) * bv.px.x * bv.px.y;
  // The gap between bars closes as it gets under two pixels: a gap a pixel wide falls between the samples one frame
  // and on them the next, and over a field of small glowing bars that shimmers as the camera moves (2026-12-06).
  let gap = GAP * smoothstep(0.75, 2.0, w * GAP / max(max(cw, 0.0) * bv.px.x, 1e-9));
  var local = vec3<f32>(0.0);
  var n = vec3<f32>(0.0, 1.0, 0.0);
  var face = vec2<f32>(0.5);
  var s = 1.0;
  if (bv.shape.x < 0.5) {
    // A column: the top, then four sides.
    let f = vid / 6u;
    let q = vid % 6u;
    let a = select(0.0, 1.0, q == 1u || q == 2u || q == 4u);
    let e = select(0.0, 1.0, q == 2u || q == 4u || q == 5u);
    let hw = max(0.5 * w * (1.0 - gap), least);
    let u = (a * 2.0 - 1.0) * hw;
    face = vec2<f32>(a, e);
    if (f == 0u) {
      local = vec3<f32>(u, 1.0, (e * 2.0 - 1.0) * hw);
    } else if (f == 1u) {
      local = vec3<f32>(hw, e, u);
      n = vec3<f32>(1.0, 0.0, 0.0);
    } else if (f == 2u) {
      local = vec3<f32>(-hw, e, u);
      n = vec3<f32>(-1.0, 0.0, 0.0);
    } else if (f == 3u) {
      local = vec3<f32>(u, e, hw);
      n = vec3<f32>(0.0, 0.0, 1.0);
    } else {
      local = vec3<f32>(u, e, -hw);
      n = vec3<f32>(0.0, 0.0, -1.0);
    }
    s = local.y;
  } else {
    // A hexagon: the top as six triangles from its middle, then six sides of two. Pointy-topped, its corners at
    // 30 + 60 i degrees, a corner R from the middle (the flat sides w / 2 away).
    let rc = max(0.5 * w * (1.0 - gap), least) * 1.1547005;
    if (vid < 18u) {
      let tri = vid / 3u;
      let corner = vid % 3u;
      if (corner == 0u) {
        local = vec3<f32>(0.0, 1.0, 0.0);
        face = vec2<f32>(0.5, 0.5);
      } else {
        let a = (f32(tri + corner - 1u) * 60.0 + 30.0) * 0.017453293;
        local = vec3<f32>(cos(a) * rc, 1.0, sin(a) * rc);
        face = vec2<f32>(0.5, 1.0);
      }
    } else {
      let v = vid - 18u;
      let f = v / 6u;
      let q = v % 6u;
      let a = select(0.0, 1.0, q == 1u || q == 2u || q == 4u);
      let e = select(0.0, 1.0, q == 2u || q == 4u || q == 5u);
      let ang = (f32(f) + a) * 60.0 + 30.0;
      let ar = ang * 0.017453293;
      local = vec3<f32>(cos(ar) * rc, e, sin(ar) * rc);
      let mid = (f32(f) * 60.0 + 60.0) * 0.017453293;
      n = vec3<f32>(cos(mid), 0.0, sin(mid));
      face = vec2<f32>(a, e);
    }
    s = local.y;
  }  let p = vec3<f32>(c.x + local.x, foot + local.y * h, c.y + local.z);
  out.pos = bv.viewProj * vec4<f32>(p, 1.0);
  // The colour runs up the scale from its cold end at the foot to the bar's own value at the tip (the fragment
  // shader reads the scale, so a column's side passes through every colour on the way).
  out.team = vec4<f32>(rampColour(b.v, 1.0), alpha);
  out.normal = vec4<f32>(n, row);
  out.face = vec4<f32>(face, s, t);
  return out;
}

@fragment
fn fsBars(in : VOut) -> FOut {
  let sd = textureLoad(sceneDepth, vec2<i32>(in.pos.xy), 0);
  // Nearer larger when the depth is reversed. (Apart, so no comparison reads as a template list.)
  let farther = in.pos.z > sd + 2e-6;
  let nearer = sd * (1.0 - 1e-5) > in.pos.z;
  let behind = select(farther, nearer, bv.px.z > 0.5);
  let n = normalize(in.normal.xyz);
  let l = normalize(vec3<f32>(-0.35, 0.85, 0.4));
  let lit = 0.58 + 0.42 * max(dot(n, l), 0.0);
  let tc = clamp(in.face.w * in.face.z, 0.0, 1.0);
  var base = textureSampleLevel(lutTex, lutSamp, vec2<f32>(tc, in.normal.w), 0.0).rgb;
  if (bv.look2.y > 0.5) { base = in.team.rgb * (0.45 + 0.55 * tc); }
  // The hottest part of the scale glows in its own colour: lit by itself more than by the light.
  let g = bv.glow.y * smoothstep(bv.glow.x, max(bv.glow.x + 1e-3, 1.0), tc);
  var rgb = base * lit;
  {
    // A thin darker line round each face, a pixel wide, so neighbouring columns read apart.
    let fw = fwidth(in.face.xy);
    let d = min(in.face.xy, vec2<f32>(1.0) - in.face.xy) / max(fw, vec2<f32>(1e-6));
    let line = 1.0 - smoothstep(0.5, 1.5, min(d.x, d.y));
    // Faded out from faces of 12 pixels down to 5, never cut at once: a cut flickers on faces the camera brings to it.
    let far = 1.0 - smoothstep(0.08, 0.2, max(fw.x, fw.y));
    rgb = rgb * (1.0 - 0.3 * line * far);
  }
  // The glow after the lines: what lights itself has no dark rim, so a glowing top reads as one even light.
  rgb = rgb + base * 0.6 * g;
  // Behind the level: cut away (after the derivatives above, which want every pixel of the quad).
  if (behind) { discard; }
  var o : FOut;
  // Premultiplied, as the cloud's target is laid over the picture.
  o.colour = vec4<f32>(rgb * in.team.a, in.team.a);
  o.glow = vec4<f32>(base * g * in.team.a, 0.0);
  return o;
}
