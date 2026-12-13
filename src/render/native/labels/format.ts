/**
 * The page's in-world labels as the native viewport draws them (`SECTION.labels`,
 * `native/crates/viewport/src/labels.rs`): the words, boxes, lines and HUD marks the page lays out,
 * drawn in the viewport's own picture with the camera that picture is drawn with, so they stay on
 * their place in the world in every presented frame.
 *
 * The section (u32 words, f32 where it says so):
 *   flags (bit 0: the atlas starts over, bit 1: the items are the last ones sent and not in it), the atlas's side in texels, the patch count, then per
 *   patch x, y, w, h and w * h texels (RGBA8, red in the low byte, not premultiplied);
 *   the anchors' base (the camera's place, three f64 as six words, low word first), the anchor
 *   count and the anchors (three f32 each, relative to the base);
 *   the group count and the groups (`GROUP_WORDS` each); the item count and the items (`ITEM_WORDS` each);
 *   with `LABEL_USES` set, the kept visuals: the count of new ones and each (its id, its run count and
 *   the runs: `LABEL_RUN_ITEMS`, a count and that many items, or `LABEL_RUN_SPRITES`, a count and that
 *   many sprites of `LABEL_SPRITE_WORDS`, or `LABEL_RUN_GLYPHS`, a count, a tint and that many glyphs of
 *   `LABEL_GLYPH_WORDS`), the count of those let go and their ids, then the uses
 *   (`LABEL_USE_WORDS` each: the visual's id, its anchor, its offset x and y (f32), its opacity (f32)).
 *
 * A visual is a label's look, made once (its boxes and glyphs, placed from its top left): the viewport
 * keeps it until it is let go or the atlas starts over, and each frame says only where each one goes
 * (a use, placed as a snapped group is). Words that stay the same are sent once, not every frame.
 *
 * A group is where a label sits: its anchor (`NO_ANCHOR`: the canvas's top left), an offset in
 * device pixels from where that anchor lands on screen, and whether that place is rounded to a
 * whole pixel (text stays sharp). An item is one thing drawn, placed by up to three groups.
 */

/** Words a group takes: anchor, offset x, offset y (f32), flags. */
export const LABEL_GROUP_WORDS = 4;
/** Words an item takes. */
export const LABEL_ITEM_WORDS = 28;
/** An anchor or group that is none. */
export const LABEL_NONE = 0xffffffff;
/** A group's flag: its place rounded to whole device pixels. */
export const LABEL_SNAP = 1;
/** The section's flag: the atlas starts over (its old texels mean nothing). */
export const LABEL_ATLAS_RESET = 1;
/** The section's flag: no items in it, they are the last ones sent (only the anchors and groups moved). */
export const LABEL_KEEP_ITEMS = 2;
/** The section's flag: the kept visuals and their uses follow the items (an atlas start over forgets every visual). */
export const LABEL_USES = 4;
/** Words a use takes: visual id, anchor, offset x, offset y (f32, device pixels), opacity (f32). */
export const LABEL_USE_WORDS = 5;
/** A visual's run of whole items (`LABEL_ITEM_WORDS` each, their groups unused: the use's). */
export const LABEL_RUN_ITEMS = 0;
/** A visual's run of sprites (`LABEL_SPRITE_WORDS` each): unturned, unclipped, opacity 1. */
export const LABEL_RUN_SPRITES = 1;
/** Words a sprite of a visual takes: offset x, y (f32), atlas x | y << 16, w | h << 16 (texels, also its size), tint. */
export const LABEL_SPRITE_WORDS = 5;
/** A visual's run of glyphs of one tint (`LABEL_GLYPH_WORDS` each): sprites at whole pixels. */
export const LABEL_RUN_GLYPHS = 2;
/** Words a glyph of a visual takes: offset x | y << 16 (whole pixels, 16-bit signed), atlas x | y << 16, w | h << 16. */
export const LABEL_GLYPH_WORDS = 3;

/** Item kinds. */
export const LABEL_BOX = 0;
export const LABEL_SPRITE = 1;
export const LABEL_LINE = 2;
export const LABEL_TRI = 3;

/**
 * Item words: 0 kind, 1-3 the groups of its points (p0, p1, p2), 4-9 the points' offsets from
 * their groups (f32 pairs; a box's or a sprite's p1 is its size, not a place), 10-13 a sprite's
 * texels (x, y, w, h) or a box's border widths (left, top, right, bottom), 14 a box's corner
 * radius, a line's width or a sprite's turn (radians, about p0), 15-17 a line's dash (on, off,
 * phase), 18-21 the clip (x0, y0, x1, y1, device pixels from the canvas's top left), 22 the
 * colour (fill, a sprite's tint, a line's), 23-26 a box's border colours (top, right, bottom,
 * left), 27 the opacity (f32). Colours are RGBA8, red in the low byte, not premultiplied.
 */
export const LABEL_ITEM = {
  kind: 0,
  g0: 1,
  g1: 2,
  g2: 3,
  o0: 4,
  o1: 6,
  o2: 8,
  uv: 10,
  r: 14,
  dash: 15,
  clip: 18,
  color: 22,
  borders: 23,
  opacity: 27,
} as const;

/**
 * The viewport's own items, placed (`labels.rs`): 0-5 the points p0..p2 in the surface's device
 * pixels, 6 the kind, 8-11 texels or border widths, 12 radius/width/turn, 13-15 the dash, 16-19
 * the clip in the surface's pixels, 20-24 the colours, 25 the opacity.
 */
export const LABEL_GPU_WORDS = 28;

export const LABELS_WGSL = /* wgsl */ `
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
`;
