
struct MeshUniforms {
  viewProj : mat4x4<f32>,
  camera   : vec4<f32>,
  // fade start, fade end, opacity, brightness
  cfg      : vec4<f32>,
  // rgb tint, w = fresnel strength (0 for ground)
  tint     : vec4<f32>,
  // slope strength, contour spacing, contour strength, index-contour interval
  relief   : vec4<f32>,
  // elevation ramp strength, low Y, high Y, flat-normal flag
  elev     : vec4<f32>,
  // The cut (cut/draw.ts): low xyz and what is left outside it, high xyz and 1 with a slab, the slab on the ground.
  cutLo    : vec4<f32>,
  // The distance cull, applied to the level as well as to the heat: without it
  // the plane removes the datapoints and leaves the building standing in front
  // of them, which hides the thing the plane was moved there to reveal.
  //
  // xyz: the unit vector the camera looks along   w: 1 to measure along it
  cullAxis : vec4<f32>,
  // x: near bound   y: far bound   0 disables either.
  // z: 1 to shade with the level's captured vertex colour, 0 for grey.
  // w: 1 to draw the ground from its texture atlas, lighting softened; 2 to
  //    draw structures from it with the lighting whole.
  cullCfg  : vec4<f32>,
  cutHi    : vec4<f32>,
  cutSlab  : vec4<f32>,
  // The follow cut (followCut.ts): its far end xyz, its radius there; 0: nobody followed.
  follow   : vec4<f32>,
  // The ground that stays (keepGround); x 0: none.
  followKeep : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : MeshUniforms;

fn cutAway(p : vec3<f32>) -> bool {
  if (any(p < u.cutLo.xyz) || any(p > u.cutHi.xyz)) { return true; }
  if (u.cutHi.w < 0.5) { return false; }
  let s = dot(p.xz, u.cutSlab.xy);
  return s < u.cutSlab.z || s > u.cutSlab.w;
}

fn followGap(p : vec3<f32>) -> f32 {
  if (u.follow.w == 0.0) { return 1e20; }
  let d = u.follow.xyz - u.camera.xyz;
  let q = p - u.camera.xyz;
  let t = dot(q, d) / max(dot(d, d), 1e-20);
  if ((t <= 0.0 && u.follow.w > 0.0) || t >= 1.0) { return 1e20; }
  let side = length(q - d * t) - select(-u.follow.w, u.follow.w * t, u.follow.w > 0.0);
  if (u.followKeep.x == 0.0) { return side; }
  let len = length(d.xz);
  let way = select(vec2<f32>(1.0, 0.0), d.xz / max(len, 1e-6), len > 1e-6);
  let ahead = dot(q.xz, way);
  let aside = abs(q.x * way.y - q.z * way.x);
  let h = abs(u.followKeep.x);
  let toward = min(0.4, -u.followKeep.y / h) * max(0.0, h - ahead);
  let ground = u.followKeep.y + max(0.0, 0.4 * aside - u.followKeep.z) + 0.4 * max(0.0, ahead - h) + max(u.followKeep.z + min(toward, 0.0), toward);
  return max(side, ground - sign(u.followKeep.x) * q.y);
}
fn followAway(p : vec3<f32>) -> bool { return followGap(p) < 0.0; }
fn followEdge(p : vec3<f32>, span : f32) -> f32 {
  let g = followGap(p);
  return select(1.0 - smoothstep(0.0, 1.5, g / max(span, 1e-9)), 0.0, g < 0.0);
}

// The level's texture atlas and its tiles. Their own group, so the scene
// uniforms' bind group - shared with every other pipeline - does not have to
// know textures exist. A 1x1 placeholder is bound when the level has none.

// The level's atlas, or the renderer's opaque placeholder when there is none.
@group(1) @binding(0) var atlas : texture_2d<f32>;
@group(1) @binding(1) var atlasSampler : sampler;
@group(1) @binding(2) var<storage, read> tiles : array<vec4<f32>>;

fn tileRect(tile : u32) -> vec4<f32> {
  if (tile == 0u) { return vec4<f32>(0.0); }
  return tiles[tile - 1u];
}

fn sampleAtlasGrad(uv : vec2<f32>, tile : vec4<f32>, dx : vec2<f32>, dy : vec2<f32>) -> vec4<f32> {
  if (tile.z == 0.0) {
    return textureSampleGrad(atlas, atlasSampler, clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), dx, dy);
  }
  let size = abs(tile.zw);
  let local = select(clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), fract(uv), tile.zw > vec2<f32>(0.0));
  return textureSampleGrad(atlas, atlasSampler, tile.xy + local * size, dx * size, dy * size);
}

const BLEND_MARK : f32 = 16.0;

// Layer j of the blend set whose head is head: its tile's rectangle, and the vertex's UV (and its derivatives)
// mapped to its own.
fn blendLayerAt(head : vec4<f32>, j : u32) -> u32 { return u32(head.x) + j * 3u; }
fn blendUv(at : u32, uv : vec2<f32>) -> vec2<f32> {
  let m = tiles[at + 1u];
  let o = tiles[at + 2u];
  return vec2<f32>(m.x * uv.x + m.y * uv.y + o.x, m.z * uv.x + m.w * uv.y + o.y);
}
fn blendDuv(at : u32, d : vec2<f32>) -> vec2<f32> {
  let m = tiles[at + 1u];
  return vec2<f32>(m.x * d.x + m.y * d.y, m.z * d.x + m.w * d.y);
}
fn blendLayers(head : vec4<f32>) -> u32 { return u32(clamp(head.z - BLEND_MARK, 0.0, 4.0)); }
fn blendShare(at : u32, weights : vec4<f32>) -> f32 { return weights[min(u32(tiles[at + 2u].z), 3u)]; }
// A blend set's chip mask (BLEND_MASK in its kind) and how much of a pixel its layer covers at that layer's share
// (data/atlas.ts chipEdge/chipCover): none at no share, the baked chips at all of it, the chips widening between.
fn blendIsMask(at : u32) -> bool { return tiles[at + 2u].w > 0.5; }
fn blendMaskCoverage(mask : f32, share : f32) -> f32 {
  let edge = 1.0 + 0.060 - (0.5 + 0.060) * clamp(share, 0.0, 1.0);
  return smoothstep(edge - 0.5 * 0.060, edge + 0.5 * 0.060, mask);
}

// A blend layer's tint (data/atlas.ts blendTable): the head's y is the table index of one vec4 a layer, its rgb
// multiplying the layer's texels (any value, above 1 too); 0 for a set without tints, which then reads nothing more.
fn blendTint(head : vec4<f32>, j : u32) -> vec3<f32> {
  if (head.y < 0.5) { return vec3<f32>(1.0); }
  return tiles[u32(head.y) + j].xyz;
}
fn blendTinted(s : vec4<f32>, head : vec4<f32>, j : u32) -> vec4<f32> { return vec4<f32>(s.rgb * blendTint(head, j), s.a); }

fn sampleAtlas(uv : vec2<f32>, tile : vec4<f32>) -> vec4<f32> {
  let dx = dpdx(uv);
  let dy = dpdy(uv);
  if (tile.z >= BLEND_MARK) {
    let at = blendLayerAt(tile, 0u);
    return blendTinted(sampleAtlasGrad(blendUv(at, uv), tiles[at], blendDuv(at, dx), blendDuv(at, dy)), tile, 0u);
  }
  return sampleAtlasGrad(uv, tile, dx, dy);
}

// A blend set's layers mixed by the vertex's weights; any other tile as sampleAtlas. Uniform control flow, as it.
fn sampleAtlasBlend(uv : vec2<f32>, tile : vec4<f32>, weights : vec4<f32>) -> vec4<f32> {
  let dx = dpdx(uv);
  let dy = dpdy(uv);
  if (tile.z < BLEND_MARK) { return sampleAtlasGrad(uv, tile, dx, dy); }
  // A chip mask (blendIsMask) shapes the edge between its layer and the rest instead of a crossfade.
  var maskSlot = 4u;
  var mask = 1.0;
  for (var j = 0u; j < blendLayers(tile); j = j + 1u) {
    let at = blendLayerAt(tile, j);
    if (blendIsMask(at)) {
      mask = sampleAtlasGrad(blendUv(at, uv), tiles[at], blendDuv(at, dx), blendDuv(at, dy)).r;
      maskSlot = min(u32(tiles[at + 2u].z), 3u);
    }
  }
  var sum = vec4<f32>(0.0);
  var total = 0.0;
  var masked = vec4<f32>(0.0);
  var maskedW = 0.0;
  for (var j = 0u; j < blendLayers(tile); j = j + 1u) {
    let at = blendLayerAt(tile, j);
    let w = select(blendShare(at, weights), 0.0, blendIsMask(at));
    if (w > 0.002) {
      let s = blendTinted(sampleAtlasGrad(blendUv(at, uv), tiles[at], blendDuv(at, dx), blendDuv(at, dy)), tile, j);
      if (min(u32(tiles[at + 2u].z), 3u) == maskSlot) {
        masked = s;
        maskedW = w;
      } else {
        sum = sum + w * s;
        total = total + w;
      }
    }
  }
  if (maskedW > 0.0) {
    if (total <= 0.0) { return masked; }
    return mix(sum / total, masked, blendMaskCoverage(mask, maskedW / (maskedW + total)));
  }
  if (total <= 0.0) {
    let at = blendLayerAt(tile, 0u);
    return blendTinted(sampleAtlasGrad(blendUv(at, uv), tiles[at], blendDuv(at, dx), blendDuv(at, dy)), tile, 0u);
  }
  return sum / total;
}


fn meshColour(colour : vec3<f32>) -> vec3<f32> { return colour; }
fn meshUv(uv : vec2<f32>) -> vec2<f32> { return uv; }
fn meshTile(tile : u32) -> vec4<f32> { return tileRect(tile); }
fn meshWeights(w : vec4<f32>) -> vec4<f32> { return w; }


@group(1) @binding(4) var surfaceTex : texture_2d<f32>;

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


// A blend set's first layer's tile, for the size of its texels; any other tile as it is.
fn surfaceTile(tile : vec4<f32>) -> vec4<f32> {
  if (tile.z >= BLEND_MARK) { return tiles[blendLayerAt(tile, 0u)]; }
  return tile;
}

fn surfaceWeight(duv1 : vec2<f32>, duv2 : vec2<f32>, tile : vec4<f32>) -> f32 {
  let dims = vec2<f32>(textureDimensions(surfaceTex));
  if (dims.x < 2.0) { return 0.0; }
  let size = select(vec2<f32>(1.0), abs(tile.zw), tile.z != 0.0) * dims;
  let foot = max(length(duv1 * size), length(duv2 * size));
  return 1.0 - smoothstep(4.0, 8.0, foot);
}

// The surface maps of a blend set's layers mixed as sampleAtlasBlend mixes their colours.
fn sampleSurfaceBlend(uv : vec2<f32>, tile : vec4<f32>, weights : vec4<f32>, dx : vec2<f32>, dy : vec2<f32>) -> vec4<f32> {
  if (tile.z < BLEND_MARK) { return sampleSurface(uv, tile, dx, dy); }
  var sum = vec4<f32>(0.0);
  var total = 0.0;
  for (var j = 0u; j < blendLayers(tile); j = j + 1u) {
    let at = blendLayerAt(tile, j);
    let w = select(blendShare(at, weights), 0.0, blendIsMask(at));
    if (w > 0.002) {
      sum = sum + w * sampleSurface(blendUv(at, uv), tiles[at], blendDuv(at, dx), blendDuv(at, dy));
      total = total + w;
    }
  }
  if (total <= 0.0) {
    let at = blendLayerAt(tile, 0u);
    return sampleSurface(blendUv(at, uv), tiles[at], blendDuv(at, dx), blendDuv(at, dy));
  }
  return sum / total;
}

fn sampleSurface(uv : vec2<f32>, tile : vec4<f32>, dx : vec2<f32>, dy : vec2<f32>) -> vec4<f32> {
  if (tile.z == 0.0) {
    return textureSampleGrad(surfaceTex, atlasSampler, clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), dx, dy);
  }
  let size = abs(tile.zw);
  let local = select(clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), fract(uv), tile.zw > vec2<f32>(0.0));
  return textureSampleGrad(surfaceTex, atlasSampler, tile.xy + local * size, dx * size, dy * size);
}

// The lit colour with the maps: the level's light on the bent normal (shade), metals' colour into the highlight
// instead of the diffuse, the highlight from the key light. A rough non-metal gets no highlight at all.
fn surfaceShade(base : vec3<f32>, lit : f32, n : vec3<f32>, v : vec3<f32>, surf : vec4<f32>, sw : f32, bright : f32) -> vec3<f32> {
  let rough = surf.z;
  let metal = surf.w * sw;
  let gloss = max(metal, 1.0 - smoothstep(0.9, 1.0, rough)) * sw;
  let spec = surfaceSpecular(base, n, v, normalize(vec3<f32>(0.4, 0.85, 0.3)), rough, metal, vec3<f32>(0.55 * bright), vec3<f32>(0.6 * bright), vec3<f32>(0.3 * bright), 1.0);
  return base * lit * (1.0 - metal) + spec * gloss;
}


struct MeshOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) normal : vec3<f32>,
  @location(1) world : vec3<f32>,
  @location(2) colour : vec3<f32>,
  @location(3) uv : vec2<f32>,
  @location(4) @interpolate(flat) tile : vec4<f32>,
  // Painted ground's layer weights (a blend set's tile only); 0 elsewhere.
  @location(5) weights : vec4<f32>,
  // The position as seen from the camera. The derivatives are taken from it: 850 km from a map's middle a float32
  // steps 6 cm, a pixel near the camera spans 2 mm, and a face's normal from 'world' was noise (black dots).
  @location(6) near : vec3<f32>,
};

@vertex
fn vsMesh(
  @location(0) position : vec3<f32>,
  @location(1) normal : vec3<f32>,
  // Captured colour, in its own buffer; white on a mesh without (meshColour).
  @location(2) colour : vec3<f32>,
  // Texture coordinate into the atlas; -1 marks a vertex with none, and every vertex of a mesh without
  // (meshUv). A tiled vertex's is its image's own.
  @location(3) uv : vec2<f32>,
  // Its tile number, 0 for an atlas UV and on a mesh where nothing tiles (meshTile).
  @location(4) tile : u32,
  // Painted ground's layer weights, four bytes (ModelLevel.uvBlend); 0 on a mesh without (meshWeights).
  @location(5) weights : vec4<f32>,
) -> MeshOut {
  var out : MeshOut;
  out.normal = normal;
  out.world = position;
  out.near = position - u.camera.xyz;
  out.colour = meshColour(colour);
  out.uv = meshUv(uv);
  out.tile = meshTile(tile);
  out.weights = meshWeights(weights);
  out.pos = u.viewProj * vec4<f32>(position - u.camera.xyz, 1.0);
  return out;
}

/**
 * Is this world position outside the distance bounds?
 *
 * The level is cut by the same bounds as the heat, or the plane hides what it was
 * moved there to reveal: with the datapoints gone and the building still standing
 * in front of them there is nothing to read.
 */
fn cullsAway(world : vec3<f32>) -> bool {
  if (u.cullCfg.x <= 0.0 && u.cullCfg.y <= 0.0) { return false; }
  var camDist = distance(world, u.camera.xyz);
  if (u.cullAxis.w > 0.5) { camDist = dot(world - u.camera.xyz, u.cullAxis.xyz); }
  if (u.cullCfg.x > 0.0 && camDist < u.cullCfg.x) { return true; }
  if (u.cullCfg.y > 0.0 && camDist > u.cullCfg.y) { return true; }
  return false;
}

fn planned() -> bool { return u.cutHi.w < -2.5; }
fn planShade(p : vec3<f32>, n : vec3<f32>, back : bool) -> vec3<f32> {
  let metre = -u.cutHi.w - 3.0;
  let down = (u.cutHi.y - p.y) / metre;
  let flat_ = smoothstep(0.5, 0.75, abs(n.y));
  let off = max(max(u.cutSlab.xy - p.xz, p.xz - u.cutSlab.zw), vec2<f32>(0.0)) / metre;
  // Walls: darkest where they are cut, lighter toward the floor, where most of the furniture is; the two ways walls run apart.
  // Out of the building nothing is cut: a tree's leaves at the cut's height were as dark as a cut wall, black patches round it.
  let wall = mix(0.13, 0.42, clamp((down - 0.5) / 1.5 + (off.x + off.y) / 2.0, 0.0, 1.0)) * (1.0 + 0.22 * dot(n, vec3<f32>(0.8, 0.0, 0.6)));
  // Floors: the storey shown lightest, what lies on tables and shelves a shade under it, what lies deeper dimmer.
  let floor_ = mix(0.56, 0.74, smoothstep(1.2, 1.8, down)) * mix(1.0, 0.5, smoothstep(2.6, 7.0, down));
  var grey = mix(wall, floor_, flat_);
  // The inside of a wall, seen where it is cut: in the building, standing, in the band just under the cut. Elsewhere a
  // face seen from behind is a sheet - a leaf card, a trailer's roof, a bush or a planter on a floor - and was a black
  // patch in and beside the plan.
  if (back && off.x + off.y <= 0.0 && down < 1.0 && flat_ < 0.5) { grey = 0.05; }
  grey = mix(grey, 0.13, 0.72 * smoothstep(3.0, 16.0, length(off)));
  return vec3<f32>(0.97, 0.985, 1.0) * grey;
}

/** How much of a surface at this world position the cut leaves. */
fn cutFade(world : vec3<f32>) -> f32 {
  return select(1.0, u.cutLo.w, cutAway(world));
}

/** The line where the viewer's cut goes through a wall: from above, from the side, round a box. perPixel: what a pixel spans on it. */
fn cutLine(p : vec3<f32>, perPixel : vec3<f32>) -> f32 {
  if ((u.cutHi.w > -0.5 && u.cutHi.w < 1.5) || planned()) { return 0.0; }
  let f = max(perPixel, vec3<f32>(1e-9));
  let top = (u.cutHi.xyz - p) / f;
  let low = (p - u.cutLo.xyz) / f;
  var inside = min(top.y, min(min(top.x, top.z), min(low.x, low.z)));
  if (u.cutHi.w > 1.5) {
    let s = dot(p.xz, u.cutSlab.xy);
    inside = min(inside, min(s - u.cutSlab.z, u.cutSlab.w - s) / max(dot(perPixel.xz, abs(u.cutSlab.xy)), 1e-9));
  }
  return select(0.0, 1.0 - smoothstep(1.0, 2.0, inside), inside >= 0.0);
}

@fragment
fn fsMesh(in : MeshOut) -> @location(0) vec4<f32> {
  // Derivatives first, unconditionally: they are only defined in uniform
  // control flow, and everything below this point can discard.
  let dp1 = dpdx(in.near);
  let dp2 = dpdy(in.near);
  let faceRaw = cross(dp1, dp2);
  let duv1 = dpdx(in.uv);
  let duv2 = dpdy(in.uv);
  // The texture too: its mip level comes from the UV's derivatives, so it is
  // only valid in uniform control flow, and everything below can discard. A
  // vertex with no texture carries -1; the clamp keeps that a legal read and
  // its result is not used.
  let sampled = sampleAtlasBlend(in.uv, in.tile, in.weights);
  var texel = sampled.rgb;
  // A tiled UV may be negative; only an untiled one marks "no texture" with -1.
  let textured = in.tile.z != 0.0 || in.uv.x >= 0.0;
  if (cullsAway(in.world)) { discard; }
  if (u.cullCfg.w > 0.5 && textured) {
    // A cut-out texel - a leaf card's empty corner - is not there at all. The
    // atlas holds 255 for every opaque image's texels, so only cut-out images
    // ever discard, and their texels are 0 or 255 by their own material's
    // cutoff (settleAlpha in atlas.ts). An empty texel is black, so a sample
    // at a leaf's edge is darkened by its coverage; dividing it back out gives
    // the leaf's colour. At alpha 1 the division changes nothing.
    if (sampled.a < 0.5) { discard; }
    texel = sampled.rgb / sampled.a;
  }

  // Outside the cut a see-through level is fainter; a solid one is gone. A trace of it would have to leave pixels
  // out, and a pattern of dots shimmers as soon as the camera moves.
  let fade = cutFade(in.world);
  if (fade <= 0.0 || (u.cfg.z >= 0.999 && fade < 1.0)) { discard; }
  // Between the follow camera and the unit it follows nothing of the level is drawn (followCut.ts).
  if (followAway(in.world)) { discard; }

  var n = normalize(in.normal);
  if (u.elev.w > 0.0) {
    // The face's own normal, recovered from how the world position changes
    // across one pixel. An exported level is welded — one vertex where eight
    // triangles of a box corner meet — so the interpolated normal is the
    // average of everything meeting there, and every box comes out with
    // rounded corners. Oriented by the smooth normal, since the sign of that
    // cross product follows the winding, not the surface.
    let len = length(faceRaw);
    if (len > 1e-9) {
      let face = faceRaw / len;
      n = select(face, -face, dot(face, n) < 0.0);
    }
  }
  // Textured structures are lit from the side the camera sees. A sign or a
  // billboard is two coincident faces back to back, and which one wins the
  // depth test is down to rounding; lit by its own normal, the back one comes
  // out in dark triangles through the front.
  if (u.cullCfg.w > 1.5 && dot(n, u.camera.xyz - in.world) < 0.0) {
    n = -n;
  }
  // Ground seen from below is a ceiling: lit as the floor it is above, a room's ceiling was the brightest thing in it.
  // By the flat face: a hill's smooth normals turn away from the camera a little before its faces do.
  if (u.tint.w <= 0.0 && u.cullCfg.w < 1.5 && dot(faceRaw, n) * dot(faceRaw, -in.near) < 0.0) {
    n = -n;
  }
  // The texture's normal, roughness and metal (levelSurface), where the level has them and a pixel is near enough.
  var surf = vec4<f32>(0.5, 0.5, 1.0, 0.0);
  var sw = 0.0;
  if (u.cullCfg.w > 0.5 && textured) {
    sw = surfaceWeight(duv1, duv2, surfaceTile(in.tile));
    if (sw > 0.0) {
      surf = sampleSurfaceBlend(in.uv, in.tile, in.weights, duv1, duv2);
      n = normalize(mix(n, surfaceNormal(n, dp1, dp2, duv1, duv2, surf.xy, 1.0), sw));
    }
  }
  let key = max(0.0, dot(n, normalize(vec3<f32>(0.4, 0.85, 0.3))));
  let fill = max(0.0, dot(n, normalize(vec3<f32>(-0.5, 0.15, -0.7))));
  var lum = (0.26 + 0.55 * key + 0.14 * fill) * u.cfg.w;
  var alpha = u.cfg.z;

  // Ground relief. Terrain normals nearly all point up, so a key light alone
  // gives it one flat grey and a valley looks like a plateau.
  if (u.relief.x > 0.0) {
    // 0 on the flat, 1 on a vertical face; squared so only real relief darkens.
    let steep = 1.0 - clamp(abs(n.y), 0.0, 1.0);
    lum = lum * (1.0 - u.relief.x * steep * steep);
  }
  if (u.elev.x > 0.0) {
    let h = clamp((in.world.y - u.elev.y) / max(1e-4, u.elev.z - u.elev.y), 0.0, 1.0);
    lum = lum * (1.0 - u.elev.x * 0.5 + u.elev.x * h);
  }
  if (u.relief.y > 0.0 && u.relief.z > 0.0) {
    // Distance to the nearest contour measured in *lines*, so fwidth gives a
    // line one pixel wide at any zoom. A fixed-width band aliases into moire.
    let lines = in.world.y / u.relief.y;
    let dist = abs(fract(lines - 0.5) - 0.5) / max(1e-5, fwidth(lines));
    var line = 1.0 - smoothstep(0.0, 1.2, dist);
    var strength = u.relief.z;
    if (u.relief.w > 0.0) {
      let major = abs(fract(lines / u.relief.w - 0.5) - 0.5) / max(1e-5, fwidth(lines / u.relief.w));
      let heavy = 1.0 - smoothstep(0.0, 1.2, major);
      line = max(line, heavy);
      strength = strength * (1.0 + 0.6 * heavy);
    }
    lum = lum * (1.0 - clamp(line * strength, 0.0, 0.95));
  }

  if (u.tint.w > 0.0) {
    let view = normalize(u.camera.xyz - in.world);
    // Grazing angles approach 1, head-on approaches 0.
    let rim = pow(1.0 - abs(dot(n, view)), 3.0);
    lum = mix(lum, lum + 0.9, rim * u.tint.w);
    alpha = mix(alpha, min(1.0, alpha + 0.75), rim * u.tint.w);
  }
  // Grey unless asked otherwise. Colour in the level competes with the heat for
  // attention, which is why it is a switch — but a scanned racetrack is one flat
  // ribbon flowing into its surroundings, and no shading separates road from
  // verge. The relief cues stay applied underneath either way.
  // A colour raised by the tint mark multiplies the texture (extras.tintByVertexColor, levelTint.ts).
  let tinted = in.colour.r >= 1.5;
  let colour = select(in.colour, clamp(in.colour - vec3<f32>(2.0), vec3<f32>(0.0), vec3<f32>(1.0)), tinted);
  var base = mix(vec3<f32>(1.0), colour, u.cullCfg.z);
  var shadeOut = lum;
  if (u.cullCfg.w > 0.5 && textured) {
    // The texture carries the fine relief of its own ground already, so the
    // mesh lighting is applied gently - at full strength the two multiply and
    // the ground goes muddy. Brightness is taken out, softened with the cues,
    // and put back.
    base = texel * select(vec3<f32>(1.0), colour, tinted);
    let bright = max(u.cfg.w, 1e-3);
    if (u.cullCfg.w < 1.5) {
      shadeOut = bright * mix(1.0, (lum / bright) / 0.8, 0.45);
    } else {
      // A model's texture has no lighting baked in, so structures (2) keep it whole - in linear light: the texel
      // is sRGB, and darkening it by the light as it is made a dark rock or a wall in shade black (levelLight.ts).
      shadeOut = bright * pow(max(lum / bright, 0.0), 0.454545);
    }
  }
  if (sw > 0.0) {
    base = surfaceShade(base, shadeOut, n, normalize(u.camera.xyz - in.world), surf, sw, u.cfg.w);
    shadeOut = 1.0;
  }
  // A thin shade round the follow cut where it goes through a surface, so the hole reads as cut, not as missing.
  shadeOut = shadeOut * (1.0 - 0.45 * followEdge(in.world, max(length(dp1), length(dp2))));
  // Seen from behind, by the flat face: a corner's smooth normal turns away before its faces do.
  let behind = dot(faceRaw, in.normal) * dot(faceRaw, -in.near) < 0.0;
  // The open roofs from above: a plan, not a haze of see-through walls (planLook.ts).
  if (planned()) { return vec4<f32>(planShade(in.world, n, behind), u.cfg.z * fade); }
  // The inside of what the cut goes through (planLook.ts).
  if (behind && u.cfg.z >= 0.999 && !(u.cullCfg.w > 0.5 && textured) && cutAway(u.camera.xyz) && !cutAway(in.world)) { return vec4<f32>(vec3<f32>(0.048, 0.049, 0.05), 1.0); }
  let edge = 0.65 * cutLine(in.world, abs(dp1) + abs(dp2));
  return vec4<f32>(mix(u.tint.rgb * base * shadeOut, vec3<f32>(1.0, 0.83, 0.35), edge), mix(alpha * fade, 1.0, edge));
}

struct TerrainU {
  palette : array<vec4<f32>, 16>,
  // x: samples a tile row (side)
  cfg : vec4<f32>,
};
@group(2) @binding(0) var terrainHeights : texture_2d_array<u32>;
@group(2) @binding(1) var terrainClasses : texture_2d_array<u32>;
@group(2) @binding(2) var<uniform> tu : TerrainU;

fn terrainH(layer : i32, p : vec2<i32>, base : f32, stp : f32) -> f32 {
  return base + f32(textureLoad(terrainHeights, p, layer, 0).r) * stp;
}

fn terrainBilinear(layer : i32, q : vec2<f32>, base : f32, stp : f32) -> f32 {
  let top = tu.cfg.x - 2.0;
  let p0 = clamp(floor(q), vec2<f32>(0.0), vec2<f32>(top));
  let f = clamp(q - p0, vec2<f32>(0.0), vec2<f32>(1.0));
  let i = vec2<i32>(p0);
  let h00 = terrainH(layer, i, base, stp);
  let h10 = terrainH(layer, i + vec2<i32>(1, 0), base, stp);
  let h01 = terrainH(layer, i + vec2<i32>(0, 1), base, stp);
  let h11 = terrainH(layer, i + vec2<i32>(1, 1), base, stp);
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

@vertex
fn vsTerrain(
  // x, z in cells of the node; 1 for a skirt vertex
  @location(0) grid : vec3<f32>,
  // origin x, origin z, spacing, skirt depth
  @location(5) a : vec4<f32>,
  // layer, texel x, texel z, level
  @location(6) b : vec4<f32>,
  // height base, height step, morph start, morph end
  @location(7) c : vec4<f32>,
) -> MeshOut {
  var out : MeshOut;
  let layer = i32(b.x + 0.5);
  let g = grid.xy;
  let t0 = b.yz;
  let h0 = terrainH(layer, vec2<i32>(t0 + g + vec2<f32>(0.5)), c.x, c.y);
  let w0 = vec3<f32>(a.x + g.x * a.z, h0, a.y + g.y * a.z);
  let k = clamp((distance(w0, u.camera.xyz) - c.z) / max(c.w - c.z, 1e-3), 0.0, 1.0);
  let gm = g - fract(g * 0.5) * 2.0 * k;
  let q = t0 + gm;
  let h = terrainBilinear(layer, q, c.x, c.y);
  let sz = 1.0 + k;
  let hx0 = terrainBilinear(layer, q - vec2<f32>(sz, 0.0), c.x, c.y);
  let hx1 = terrainBilinear(layer, q + vec2<f32>(sz, 0.0), c.x, c.y);
  let hz0 = terrainBilinear(layer, q - vec2<f32>(0.0, sz), c.x, c.y);
  let hz1 = terrainBilinear(layer, q + vec2<f32>(0.0, sz), c.x, c.y);
  out.normal = normalize(vec3<f32>(hx0 - hx1, 2.0 * sz * a.z, hz0 - hz1));
  let cls = textureLoad(terrainClasses, vec2<i32>(round(q)), layer, 0).r;
  out.colour = tu.palette[min(cls, 15u)].rgb;
  var world = vec3<f32>(a.x + gm.x * a.z, h, a.y + gm.y * a.z);
  var near = vec3<f32>((a.x - u.camera.x) + gm.x * a.z, h - u.camera.y, (a.y - u.camera.z) + gm.y * a.z);
  if (grid.z > 0.5) { world.y = world.y - a.w; near.y = near.y - a.w; }
  out.world = world;
  out.near = near;
  out.uv = vec2<f32>(-1.0);
  out.tile = vec4<f32>(0.0);
  out.pos = u.viewProj * vec4<f32>(out.near, 1.0);
  return out;
}
