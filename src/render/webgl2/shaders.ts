import { CUT_GLSL, CUT_LINE, CUT_LINE_SHARE } from '../../cut/draw';
import { FOLLOW_CUT_GLSL, FOLLOW_CUT_RIM_SHADE } from '../followCut';
import { LINE_FADE_GLSL } from '../lineFade';
import { CUT_FACE_GLSL, PLAN_GLSL } from '../planLook';
import { CURVE_U0, CURVE_U1 } from '../../state/curve';
import { TEAM_CHROMA, TEAM_LIGHTNESS, teamPaletteLab } from '../colors';
import {
  BLOCK_TEX_WIDTH,
  FILTER_MASK_WIDTH,
  HEAT_DEPTH_LAYERS,
  PEEL_EPSILON,
  TILE_TABLE_WIDTH,
} from '../types';
import { VOLUME_GLSL } from '../../volumes/gpu';
import { SURFACE_FOOT } from '../figureShaders';
import { BLEND_LAYER_VEC4, BLEND_MARK, BLEND_MASK_SOFT } from '../../data/atlas';
import { surfaceLightGlsl } from '../surfaceLight';
import { SEE_THROUGH_BELOW } from '../figureShaders';
import { WEDGE_DISC_PX, WEDGE_FULL_PX, WEDGE_TIGHT_MAX } from '../direction';
import { DEPTH_GLSL, PEEL_EPSILON_REVERSE } from '../depth';
import { STRUCTURE_LIGHT_EXPONENT } from '../levelLight';
import { TINT_MARK_SRC, TINT_SPLIT_SRC } from '../levelTint';


/**
 * The team palettes (render/colors.ts TEAM_PALETTES) in Oklab, end to end,
 * with where each starts and how long it is; the heat pass indexes them by
 * uTeamPalette.
 */
const TEAM_PALETTE_GLSL = (() => {
  const { lab, starts, lengths } = teamPaletteLab();
  const f = (v: number) => v.toFixed(6);
  return [
    `const int TEAM_PAL_COUNT = ${starts.length};`,
    `const vec3 TEAM_PAL[${lab.length}] = vec3[${lab.length}](${lab.map((c) => `vec3(${c.map(f).join(', ')})`).join(', ')});`,
    `const int TEAM_PAL_START[${starts.length}] = int[${starts.length}](${starts.join(', ')});`,
    `const int TEAM_PAL_LEN[${lengths.length}] = int[${lengths.length}](${lengths.join(', ')});`,
  ].join('\n');
})();
/**
 * GLSL ES 3.00 sources for the WebGL2 backend.
 *
 * The heat pass is the whole ballgame, so a note on its shape: there are no
 * vertex attributes. Rows live in a quantised RGBA16UI texture and a sprite
 * reaches its row through `gl_VertexID` -> block -> row, with the block start
 * read from a tiny per-frame index texture. That indirection is what lets the
 * stochastic sampler draw an arbitrary scattered subset of a 400M-row dataset in
 * one `drawArrays` call, with reads still coalesced inside each 4096-row block.
 */

/**
 * The distance cull, for the level's own geometry.
 *
 * Shared between the mesh and wire shaders as a string, because the two have to
 * agree exactly: a cut that removed a wall's faces and left its wireframe, or cut
 * the ground at a different distance from the structures standing on it, would be
 * worse than no cut at all.
 *
 * Culling the geometry as well as the heat is what makes the plane useful rather
 * than merely tidy. With the heat cut and the level left whole you are looking at
 * datapoints through a building that is still in front of them, so the thing you
 * removed is the thing you wanted to see; with both cut the plane becomes a
 * section through the map and the points inside it sit against the walls and
 * floors they belong to.
 */
const CULL_UNIFORMS = `
uniform vec3  uCamPos;
uniform vec3  uCamFwd;
uniform vec2  uGeomCull;    // (near, far) world units; 0 disables either
uniform int   uCullPlanar;  // 1 = along the view axis, not from the eye
`;

const CULL_TEST = `
  if (uGeomCull.x > 0.0 || uGeomCull.y > 0.0) {
    float camDist = uCullPlanar == 1
      ? dot(vWorld - uCamPos, uCamFwd)
      : distance(vWorld, uCamPos);
    if (uGeomCull.x > 0.0 && camDist < uGeomCull.x) discard;
    if (uGeomCull.y > 0.0 && camDist > uGeomCull.y) discard;
  }
`;

export const FULLSCREEN_VS = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) << 1), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const POINT_HEAT_VS = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp isampler2D;

uniform mat4  uViewProj;
uniform vec3 uOrigin;
uniform vec2  uViewport;       // heat target size in pixels
uniform float uProj11;         // perspective: 1/tan(fovY/2); ortho: 2/frustumHeight
uniform int   uPerspective;    // 0 for an orthographic projection
uniform float uRadius;         // sprite radius, world units
uniform vec2  uPixelClamp;     // (min, max) sprite radius in pixels
uniform int   uConserve;       // 1: a clamped sprite keeps its heat (zoomInvariant)
uniform int   uTexMask;        // texture width - 1 (width is a power of two)
uniform int   uTexShift;       // log2(texture width)
uniform vec3  uAabbMin;
uniform vec3  uAabbSize;
uniform int   uMinRow;
uniform int   uMaxRow;
uniform int   uBandBase;       // first chunk row of the bound position and time band
uniform int   uBlockShift;     // log2(SAMPLE_BLOCK)
uniform int   uGroundProjected;
uniform float uGroundY;
uniform int   uSigned;
/**
 * Colour each sprite by its group instead of leaving the whole field one ramp.
 *
 * uTeamCount is every group, not the visible ones: deriving the divisor from
 * what happens to be switched on would recolour the entire map each time a group
 * was toggled, and two pictures with different palettes cannot be compared.
 */
uniform int   uTeamColors;
uniform float uTeamCount;
// The group index that means "no group", or -1. It abstains from the hue rather
// than taking a slice of its own — otherwise every AI row and every unreadable
// spawn comes out as one confident colour spread across the map.
uniform float uTeamNeutral;
// Slice permutation, coprime with the count. Consecutive ids are consecutive
// places, so the identity gave neighbouring teams near-identical hues.
uniform float uTeamSlices;
// Which team palette (render/colors.ts TEAM_PALETTES), by its index.
uniform float uTeamPalette;
${TEAM_PALETTE_GLSL}

/**
 * Reverse the low 16 bits: counting turned into repeated halving.
 *
 * GLSL ES 3.00 has no bitfieldReverse (that arrived in ES 3.1), so the five
 * steps are written out, identically to the WGSL copy.
 */
uint reverse16(uint x) {
  uint v = x & 0xffffu;
  v = ((v >> 1u) & 0x5555u) | ((v & 0x5555u) << 1u);
  v = ((v >> 2u) & 0x3333u) | ((v & 0x3333u) << 2u);
  v = ((v >> 4u) & 0x0f0fu) | ((v & 0x0f0fu) << 4u);
  v = ((v >> 8u) & 0x00ffu) | ((v & 0x00ffu) << 8u);
  return v & 0xffffu;
}
// Difference split: 0 by group, 1 by category of uSplitTex, 2 by its value range.
uniform int       uSplitMode;
uniform sampler2D uSplitTex;    // per-row value of the split column
uniform int       uSignWidth;   // entries of each table in uTeamSignTex, for clamping the index
uniform vec2      uSplitPos;    // positive range, mode 2
uniform vec2      uSplitNeg;    // negative range, mode 2
uniform vec2      uSideScale;   // weight of a positive row, of a negative one
// Heat weighed by value (render/valueWeight.ts): x 1 on, y the scale.
uniform sampler2D uWeightTex;   // per-row value of the weight column
uniform vec2      uWeightCfg;
uniform vec3  uCamPos;
uniform vec3  uCamFwd;         // unit view axis, for the planar cull
uniform vec2  uDistCull;       // (near, far) world units; far <= 0 disables
uniform int   uCullPlanar;     // 1 = measure along the view axis, not from the eye

uniform vec2  uNearFar;

// The cut of the world to draw (cut/draw.ts). Outside it, a point contributes uCutLo.w.
${CUT_GLSL}
// The user's volumes, as a filter: see volumes/gpu.ts.
${VOLUME_GLSL}

/**
 * Window depth this sprite must be in front of to count as visible.
 *
 * The comparison happens in *window depth*, not in world distance, and that is
 * the whole trick. Linearising both sides into metres and comparing there is the
 * obvious approach and it does not work: with a near plane of 0.1 and a far of
 * 24000 — ordinary values, picked by the calibration from the data's own extent
 * — a wall at 2000 units and a datapoint at 3000 sit at window depths of
 * 0.999950 and 0.999935. Expanding those back out through the projection turns a
 * 1.5e-5 difference into hundreds of metres of error, so the two came out 19
 * units apart instead of 1000 and no sensible tolerance could separate them.
 *
 * In window space the difference is small but *exact*, which is precisely how the
 * hardware depth test manages the same comparison.
 *
 * The bias converts the one tolerance that is genuinely in world units — the
 * sprite radius, standing for how far the level's approximation of a surface can
 * be from where the datapoint actually stood — into window units at this depth,
 * using dz/ddistance. Plus a few least-significant bits of the buffer, so a
 * datapoint resting exactly on a surface does not shadow itself. Towards the
 * camera is up under reverse-Z and down otherwise (render/depth.ts).
 */
${DEPTH_GLSL}
float occlusionThreshold(float windowZ, float viewDist) {
  float near = uNearFar.x;
  float far = uNearFar.y;
  // Rate of change of window depth per world unit at this distance. Clip control
  // stores z/w as it is; without it the [-1, 1] range is halved into [0, 1] - the
  // classic form keeps the factor of two it always had, a bias of two radii.
  float dzdd = (uPerspective == 1)
    ? (2.0 * near * far) / max(1e-9, viewDist * viewDist * (far - near))
    : 1.0 / max(1e-9, far - near);
#ifdef REVERSE_Z
  dzdd *= uPerspective == 1 ? 0.5 : 1.0;
#endif
  return towardCamera(windowZ, uRadius * dzdd);
}

uniform usampler2D uPosTex;      // xyz quantised to the chunk AABB, w = teamId
uniform isampler2D uBlockTex;    // per-frame block start rows
uniform sampler2D  uTeamSignTex; // teamId -> {-1, 0, +1}, then split category -> sign, in rows of ${FILTER_MASK_WIDTH}
uniform usampler2D uTimeTex;     // r = row time, g = lifetime (65535 = no successor)
// Directional heat (render/direction.ts): one bearing byte a row, 255 = none.
uniform usampler2D uDirTex;
uniform int   uHasDirs;          // 1 when this chunk's bearings are bound
uniform vec2  uWedge;            // (half opening, softness), radians; half >= PI is the disc
uniform float uWedgeShift;       // the wedge's heat centroid ahead of the row, fraction of radius
uniform int   uDirOut;           // 1: the direction-field pass, see DirectionDraw

uniform int   uUseLifetime;
uniform float uNow;              // playhead, dataset seconds
uniform float uChunkTimeMin;
uniform float uTimeScale;        // chunk time span / 65535
uniform float uLifeScale;        // lifetime cap / 65534
uniform float uDefaultLifetime;  // for rows whose person never reappears
uniform float uFadeIn;           // fraction of a row's life spent fading out

// Every live filter, folded into one byte a row (FILTER_PASS_FS) when one
// changes: any number of filters cost this one read a row.
uniform sampler2D uPassTex;
uniform int       uPassOn;

out vec2  vLocal;
out float vSign;
/** How much of this row's contribution survives its lifetime fade, 0..1. */
out float vFade;
/** How much survives being outside the slice, 0..1. */
out float vVisible;
/**
 * Distance from the camera at which this sprite's surface would have to be for
 * the sprite to count as hidden. Compared against the scene depth per fragment.
 *
 * Computed here because it depends only on the point: one calculation per sprite
 * rather than per pixel, with the fragment left to do a fetch and a compare.
 */
out float vOccludeAt;
/**
 * This sprite's group as a position on the Oklab colour plane, or (0,0).
 *
 * Two varyings rather than a lookup texture, because it is two trig calls from the
 * group index the position texture already carries in q.w — and this shader is
 * already at eight samplers, which is the floor the spec guarantees a vertex
 * stage. Flat across the sprite, so the interpolation costs nothing.
 */
out vec3  vTeamAB;
/**
 * The row's direction on screen: xy a unit vector in pixels, z how far the
 * sprite is a wedge rather than a disc (0 for a disc, small sprites included,
 * see WEDGE_DISC_PX), w 1 when the row has a direction at all.
 */
flat out vec4 vDir;
/** The sprite's drawn radius in pixels, so the wedge's edge can be antialiased by the pixel. */
flat out float vDirPx;

const vec2 CORNERS[6] = vec2[6](
  vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0),
  vec2( 1.0, -1.0), vec2(1.0,  1.0), vec2(-1.0, 1.0)
);

// A sprite is one triangle round its unit circle: three vertices rather than a quad's six,
// and nearly every sprite of a large load is a pixel or two across, where vertices are
// the whole cost. The fragment stage discards past the circle, so the heat is the same.
const vec2 SPRITE_CORNERS[3] = vec2[3](
  vec2(0.0, 2.0), vec2(-1.7320508, -1.0), vec2(1.7320508, -1.0)
);

void main() {
  int vid    = gl_VertexID;
  int sprite = vid / 3;
  int corner = vid - sprite * 3;

  int block = sprite >> uBlockShift;
  int local = sprite & ((1 << uBlockShift) - 1);
  // The block index texture is two-dimensional: a single row wide enough for
  // every block exceeds the maximum texture size on common drivers, and going
  // past that limit fails silently rather than loudly.
  ivec2 btc = ivec2(block & ${BLOCK_TEX_WIDTH - 1}, block >> ${Math.log2(BLOCK_TEX_WIDTH)});
  int row   = texelFetch(uBlockTex, btc, 0).r + local;

  // Blocks may overhang the candidate range; collapse the overhang instead of
  // trimming the draw, which keeps the vertex-id -> row map a shift and a mask.
  bool reject = (row < uMinRow || row >= uMaxRow);

  ivec2 tc = ivec2(row & uTexMask, row >> uTexShift);
  // Positions and times come in bands of their own (BAND_ROWS), the rest per chunk.
  int bandRow = row - uBandBase;
  ivec2 tb = ivec2(bandRow & uTexMask, bandRow >> uTexShift);
  uvec4 q = texelFetch(uPosTex, tb, 0);
  vec3 p = uAabbMin + vec3(q.xyz) * (1.0 / 65535.0) * uAabbSize;
  // Inside or outside the volumes, at the row's true height: before the ground
  // projection flattens it.
  if (!volKeep(p)) reject = true;
  if (uGroundProjected == 1) p.y = uGroundY;

  // Distance culling. Slices the field to a shell around the camera, which is
  // how you read density inside a building without the roof and the far side of
  // the map summing on top of it.
  //
  // Along the view axis rather than from the eye when asked, which turns the cut
  // from a sphere into a plane parallel to the screen. The sphere's edge curves
  // away across the frame and slides whenever the camera turns; the plane stays
  // where it was put, which is what makes it usable as a control you push back
  // and forth rather than a filter you set once.
  if (uDistCull.y > 0.0 || uDistCull.x > 0.0) {
    float dist = uCullPlanar == 1 ? dot(p - uCamPos, uCamFwd) : distance(uCamPos, p);
    if (dist < uDistCull.x) reject = true;
    if (uDistCull.y > 0.0 && dist > uDistCull.y) reject = true;
  }

  // Filters run before anything expensive; a rejected row costs one vertex
  // invocation and no fragments at all.
  if (uPassOn == 1 && texelFetch(uPassTex, tc, 0).r < 0.5) reject = true;

  float sgn = 1.0;
  // The colour's group: the row's team, or under "each group in its colour" (split mode 3) its group of the Compare window.
  uint hueId = q.w;
  if (uSigned == 1) {
    // The group's entry, from the first table. A group past it still draws.
    int g = int(q.w);
    float groupSign = g < uSignWidth ? texelFetch(uTeamSignTex, ivec2(g & ${FILTER_MASK_WIDTH - 1}, g >> ${Math.log2(FILTER_MASK_WIDTH)}), 0).r : 1.0;
    if (uSplitMode == 0) {
      sgn = groupSign;
    } else {
      // A split by column takes its sign from the column, but the groups still
      // decide who is drawn: the group row then holds 1 shown, 0 hidden, so a
      // group unticked in the Teams list or left out of the group filter stays
      // hidden whichever way the difference is split.
      if (groupSign == 0.0) reject = true;
      if (uSplitMode == 3) {
        // Each group of the Compare window in its own colour (R3-7): the column holds the row's first group + 1
        // (0: in none), the second table which groups are shown. Every row counts 1; the group picks the hue.
        int gi = int(texelFetch(uSplitTex, tc, 0).r + 0.5);
        sgn = (gi > 0 && gi < uSignWidth)
          ? texelFetch(uTeamSignTex, ivec2(gi & ${FILTER_MASK_WIDTH - 1}, (uSignWidth + gi) >> ${Math.log2(FILTER_MASK_WIDTH)}), 0).r
          : 0.0;
        if (gi > 0) hueId = uint(gi - 1);
      } else if (uSplitMode == 1) {
        // The categories' signs are the second table. A value past it is rejected
        // rather than fetched outside the texture.
        int cat = int(texelFetch(uSplitTex, tc, 0).r + 0.5);
        sgn = (cat >= 0 && cat < uSignWidth)
          ? texelFetch(uTeamSignTex, ivec2(cat & ${FILTER_MASK_WIDTH - 1}, (uSignWidth + cat) >> ${Math.log2(FILTER_MASK_WIDTH)}), 0).r
          : 0.0;
      } else {
        float v = texelFetch(uSplitTex, tc, 0).r;
        // Rows in neither range are dropped, not counted as zero, so a split over
        // two of five values compares exactly those two.
        sgn = (v >= uSplitPos.x && v <= uSplitPos.y)
          ? 1.0
          : ((v >= uSplitNeg.x && v <= uSplitNeg.y) ? -1.0 : 0.0);
      }
    }
    if (sgn == 0.0) reject = true;
    // Each side normalised to its own total, when asked: see sideScales.
    sgn *= sgn > 0.0 ? uSideScale.x : uSideScale.y;
  }
  if (uWeightCfg.x > 0.5) {
    // A row worth nothing draws nothing; a net value carries its sign.
    float w = texelFetch(uWeightTex, tc, 0).r * uWeightCfg.y;
    if (!(abs(w) > 0.0)) reject = true;
    sgn *= w;
  }
  vSign = sgn;
  vDir = vec4(0.0);
  vDirPx = 1.0;
  uint dirQ = uHasDirs == 1 ? texelFetch(uDirTex, tc, 0).r : 255u;
  // The direction field counts only rows that point somewhere.
  if (uDirOut == 1 && dirQ == 255u) reject = true;

  // Where this sprite's group sits on the Oklab colour plane: the *centre* of its
  // slice of the circle, (i + 0.5) / n. Edges would put group 0 at hue 0 and,
  // only when n is even, group n/2 exactly opposite it — so a five-group map and a
  // six-group map would disagree about what "opposite" means. Centres are evenly
  // spaced at every count.
  //
  // While the groups fit in the team palette (render/colors.ts TEAM_PALETTES)
  // each takes its own colour, lightness and all, in z.
  vTeamAB = vec3(0.0, 0.0, ${TEAM_LIGHTNESS});
  int palette = clamp(int(uTeamPalette), 0, TEAM_PAL_COUNT - 1);
  // A team's own place in the palette, plus one (render/colors.ts teamSlots): -1 is neutral, 0 by its place in the list.
  int slot = 0;
  if (uTeamColors == 1 && uSplitMode == 0 && int(hueId) < uSignWidth) {
    int at = uSignWidth + int(hueId);
    slot = int(texelFetch(uTeamSignTex, ivec2(at & ${FILTER_MASK_WIDTH - 1}, at >> ${Math.log2(FILTER_MASK_WIDTH)}), 0).r);
  }
  if (slot != 0) {
    if (slot > 0) {
      vec3 c = TEAM_PAL[TEAM_PAL_START[palette] + min(slot, TEAM_PAL_LEN[palette]) - 1];
      vTeamAB = vec3(c.y, c.z, c.x);
    }
  } else if (uTeamColors == 1 && float(hueId) != uTeamNeutral && int(max(1.0, uTeamCount)) <= TEAM_PAL_LEN[palette]) {
    vec3 c = TEAM_PAL[TEAM_PAL_START[palette] + int(hueId % uint(max(1.0, uTeamCount)))];
    vTeamAB = vec3(c.y, c.z, c.x);
  } else if (uTeamColors == 1 && float(hueId) != uTeamNeutral) {
    uint groups = uint(max(1.0, uTeamCount));
    uint n = uint(max(1.0, uTeamSlices));
    uint slice = hueId % groups;
    if (n < groups) {
      // See the WGSL copy: more groups than distinguishable hues, so ids are
      // placed by repeated halving instead of in order.
      slice = (reverse16(hueId) * n) >> 16;
    }
    float hue = (float(slice) + 0.5) / float(n) * 6.28318530718;
    vTeamAB = vec3(vec2(cos(hue), sin(hue)) * ${TEAM_CHROMA}, ${TEAM_LIGHTNESS});
  }

  float fade = 1.0;
  if (uUseLifetime == 1) {
    uvec2 tl = texelFetch(uTimeTex, tb, 0).rg;
    float rowTime = uChunkTimeMin + float(tl.r) * uTimeScale;
    // 65535 is the "no following sample" sentinel, not a duration.
    float life = (tl.g == 65535u) ? uDefaultLifetime : float(tl.g) * uLifeScale;
    // The row range already guarantees rowTime <= now up to quantisation error,
    // so clamping the age is enough — no separate lower-bound test needed.
    float age = max(0.0, uNow - rowTime);
    if (age > life) reject = true;
    else if (uFadeIn > 0.0) {
      // Fade out over the last uFadeIn of the row's life instead of vanishing.
      // A datapoint disappearing between one frame and the next reads as a
      // flicker rather than as a thing ending, and with one sample live per
      // person the whole field flickers at the sample rate.
      float t = life > 0.0 ? age / life : 1.0;
      float start = 1.0 - clamp(uFadeIn, 0.0, 1.0);
      fade = 1.0 - smoothstep(start, 1.0, t);
    }
  }
  vFade = fade;

  vec4 clip = uViewProj * vec4(p - uOrigin, 1.0);

  // ---- how much of this point survives the world it sits in
  float visible = 1.0;

  // Outside the cut. Checked on the world position, so it cuts the same
  // plane through the data as through the geometry.
  if (cutAway(p)) visible *= uCutLo.w;

  // The window depth this sprite must beat to count as in front of the level.
  // The comparison itself happens per fragment: sampling a depth texture from a
  // vertex shader reads far everywhere on some drivers — ANGLE's software
  // rasteriser among them — which made occlusion silently do nothing. Per
  // fragment is also more correct at a wall's edge, where a sprite that straddles
  // it should be partly hidden rather than all or nothing.
  //
  // Under perspective, clip.w *is* the view-space distance, so it needs no
  // reconstruction from depth — which is the other half of avoiding the precision
  // trap described in occlusionThreshold.
#ifdef REVERSE_Z
  float windowZ = clip.w > 0.0 ? clip.z / clip.w : 0.0;
#else
  float windowZ = clip.w > 0.0 ? (clip.z / clip.w) * 0.5 + 0.5 : 1.0;
#endif
  vOccludeAt = occlusionThreshold(windowZ, uPerspective == 1 ? max(1e-6, clip.w) : 1.0);
  vVisible = visible;

  // A row that contributes nothing is dropped rather than rasterised — which is
  // also the fast path for a hard cull, where occluded points cost one vertex
  // and no fragments at all.
  if (reject || fade <= 0.0 || visible <= 0.0 || clip.w <= 0.0) {
    vLocal = vec2(0.0);
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // degenerate, culled
    return;
  }

  // World radius -> pixels. Under perspective, clip.w is the view-space depth,
  // so size falls off with distance. Orthographic has no falloff: clip.w is 1
  // and the scale is the same everywhere, which is the point of using it.
  float denom = (uPerspective == 1) ? clip.w : 1.0;
  float trueRadius = uRadius * uProj11 / denom * (uViewport.y * 0.5);
  float pixRadius = clamp(trueRadius, uPixelClamp.x, uPixelClamp.y);
  // A clamped sprite keeps the heat its true size would add: weighted by the
  // area it lost or gained, so the field is density per world area at any zoom.
  // See HeatUniforms.zoomInvariant.
  if (uConserve == 1) {
    float ratio = trueRadius / max(1e-6, pixRadius);
    vFade = fade * ratio * ratio;
  }

  // The row's bearing on screen: where a step along it from the row lands.
  vec4 sdir = vec4(0.0);
  if (dirQ != 255u) {
    float b = float(dirQ) * (6.28318530718 / 255.0);
    vec4 c2 = uViewProj * vec4((p - uOrigin) + vec3(sin(b), 0.0, -cos(b)) * uRadius, 1.0);
    if (c2.w > 0.0) {
      vec2 sd = (c2.xy / c2.w - clip.xy / clip.w) * uViewport;
      float sl = length(sd);
      if (sl > 1e-3) {
        float wedge = uWedge.x < 3.14159 ? smoothstep(${WEDGE_DISC_PX.toFixed(2)}, ${WEDGE_FULL_PX.toFixed(2)}, pixRadius) : 0.0;
        sdir = vec4(sd / sl, wedge, 1.0);
      }
    }
  }
  vDir = sdir;
  vDirPx = pixRadius;
  // Its heat as far ahead of the row as the wedge at its true size puts it: a
  // sprite the clamps or the disc blend shrank is moved by what it lost.
  if (sdir.w > 0.0 && uWedge.x < 3.14159) {
    float shift = uWedgeShift * (trueRadius - sdir.z * pixRadius);
    clip.xy += sdir.xy * shift * (2.0 / uViewport) * clip.w;
  }
  if (uDirOut == 1 && sdir.w == 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec2 c = SPRITE_CORNERS[corner];
  // A narrow wedge drawn as the triangle round it rather than round the whole
  // disc: the sector, its soft sides and the pixel's antialiasing band along
  // each edge (see wedgeTriangle in render/direction.ts). A tenth of the
  // fragments for a 30 degree wedge, so the same frame time draws more rows.
  if (sdir.z >= 1.0 && uDirOut == 0 && uWedge.x + uWedge.y < ${WEDGE_TIGHT_MAX}) {
    float hs = uWedge.x + uWedge.y;
    float w = 0.75 / pixRadius;
    float sh = sin(hs);
    float ch = cos(hs);
    vec2 loc = vec2(-w / sh, 0.0);
    if (corner != 0) {
      float pp = (1.0 + w + w * sh) / ch;
      loc = vec2(pp * ch - w * sh, (corner == 1 ? 1.0 : -1.0) * (pp * sh + w * ch));
    }
    c = loc.x * sdir.xy + loc.y * vec2(-sdir.y, sdir.x);
  }
  vLocal = c;
  clip.xy += c * (pixRadius * 2.0 / uViewport) * clip.w;
  gl_Position = clip;
}
`;

/** Replace `from` with `to` in `src`, exactly once, or fail loudly at load. */
function swapOnce(src: string, from: string, to: string, what: string): string {
  const at = src.indexOf(from);
  if (at < 0 || src.indexOf(from, at + 1) >= 0) throw new Error(`line heat shader: ${what} not found once`);
  return src.slice(0, at) + to + src.slice(at + from.length);
}

/**
 * Line heat: each row splatted as the segment from its route's previous sample.
 *
 * The GLSL twin of the WGSL line shader, derived from the point shader the same
 * way and for the same reason - everything but the triangles stays shared. See
 * the WGSL copy for the shape: eighteen vertices, round caps only where a route
 * begins or ends, a body with the falloff across it.
 */
function lineHeatVs(): string {
  let s = POINT_HEAT_VS;
  s = swapOnce(
    s,
    'uniform usampler2D uPosTex;',
    `// Where each row's segment starts, quantised to uLineMin/uLineSize, and its
// flags in w: 1 a segment, 2 its route starts here, 4 it ends here.
uniform usampler2D uLineStartTex;
uniform vec3  uLineMin;
uniform vec3  uLineSize;
uniform float uTrail;            // playback tail, seconds; 0 when not playing back
uniform float uTrailNow;         // the playhead, dataset seconds
uniform usampler2D uPosTex;`,
    'position texture',
  );
  s = swapOnce(s, 'int sprite = vid / 3;\n  int corner = vid - sprite * 3;', 'int sprite = vid / 18;\n  int corner = vid - sprite * 18;', 'vertex split');
  // The half-width at each end; see the WGSL copy and LINE_HEAT_FS.
  s = swapOnce(s, 'out vec3  vTeamAB;', 'out vec3  vTeamAB;\nout float vWidth;', 'varyings');
  const from = s.indexOf('  vec4 clip = uViewProj * vec4(p - uOrigin, 1.0);');
  const to = s.lastIndexOf('}');
  if (from < 0 || to < from) throw new Error('line heat shader: splat tail not found');
  const tail = `  // ---- how much of this point survives the world it sits in
  float visible = 1.0;
  if (cutAway(p)) visible *= uCutLo.w;
  vVisible = visible;

  // ---- the segment from the route's previous sample to this row
  uvec4 ls = texelFetch(uLineStartTex, tc, 0);
  uint lineFlags = ls.y >> 16u;
  if ((lineFlags & 1u) == 0u) reject = true;
  vec3 a = uLineMin + vec3(float(ls.x & 0xffffu), float(ls.x >> 16u), float(ls.y & 0xffffu)) * (1.0 / 65535.0) * uLineSize;
  if (uGroundProjected == 1) a.y = uGroundY;

  // ---- playback: a head moving between samples, and a fading tail. See the
  // WGSL copy. uTrail is the tail in seconds, 0 when not playing back.
  float fadeA = 1.0;
  float fadeB = 1.0;
  if (uTrail > 0.0) {
    float tB = uChunkTimeMin + float(texelFetch(uTimeTex, tb, 0).r) * uTimeScale;
    float seconds = uintBitsToFloat(ls.z);
    float tA = tB - seconds;
    if (tA >= uTrailNow) reject = true;
    float tEnd = tB;
    if (tB > uTrailNow && seconds > 0.0) {
      p = mix(a, p, clamp((uTrailNow - tA) / seconds, 0.0, 1.0));
      tEnd = uTrailNow;
      lineFlags = lineFlags | 4u;
    }
    fadeA = clamp(1.0 - (uTrailNow - tA) / uTrail, 0.0, 1.0);
    fadeB = clamp(1.0 - (uTrailNow - tEnd) / uTrail, 0.0, 1.0);
    if (fadeA <= 0.0 && fadeB <= 0.0) reject = true;
  }
  vec4 clipA = uViewProj * vec4(a - uOrigin, 1.0);
  vec4 clipB = uViewProj * vec4(p - uOrigin, 1.0);

  // Cut at the near plane rather than dropped: see the WGSL copy.
  float wMin = max(1e-6, uNearFar.x);
  vWidth = 1.0;
  if (reject || fade <= 0.0 || visible <= 0.0 || (clipA.w < wMin && clipB.w < wMin)) {
    vLocal = vec2(0.0);
    vOccludeAt = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  if (clipA.w < wMin) clipA = mix(clipA, clipB, (wMin - clipA.w) / (clipB.w - clipA.w));
  if (clipB.w < wMin) clipB = mix(clipB, clipA, (wMin - clipB.w) / (clipA.w - clipB.w));

  int quad = corner / 6;
  vec2 c = CORNERS[corner - quad * 6];
  bool second = c.x > 0.0;
  bool atB = false;
  float along = 0.0;
  bool capped = true;
  if (quad == 0) {
    along = second ? 0.0 : -1.0;
    capped = (lineFlags & 2u) != 0u;
  } else if (quad == 1) {
    atB = second;
  } else {
    atB = true;
    along = second ? 1.0 : 0.0;
    capped = (lineFlags & 4u) != 0u;
  }
  if (!capped) {
    vLocal = vec2(0.0);
    vOccludeAt = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec4 clip = atB ? clipB : clipA;
#ifdef REVERSE_Z
  float windowZ = clip.z / clip.w;
#else
  float windowZ = (clip.z / clip.w) * 0.5 + 0.5;
#endif
  vOccludeAt = occlusionThreshold(windowZ, uPerspective == 1 ? max(1e-6, clip.w) : 1.0);

  // The width at each end is a sprite's radius at that end's distance.
  float denom = (uPerspective == 1) ? clip.w : 1.0;
  float trueRadius = uRadius * uProj11 / denom * (uViewport.y * 0.5);
  float pixRadius = clamp(trueRadius, uPixelClamp.x, uPixelClamp.y);
  // A clamped line keeps the heat its true width carries across: see the WGSL copy.
  float thin = uConserve == 1 ? trueRadius / max(1e-6, pixRadius) : 1.0;
  // The radius a cap's area is owed: see the WGSL copy.
  float capRadius = uConserve == 1 ? trueRadius : pixRadius;
  // Never thinner than two and a half pixels, dimmed by as much: see the WGSL copy.
  if (pixRadius < 2.5) {
    thin *= pixRadius / 2.5;
    pixRadius = 2.5;
  }
  fadeA *= thin;
  fadeB *= thin;

  // Along and across the segment on screen, in pixels.
  vec2 sa = clipA.xy / clipA.w * uViewport * 0.5;
  vec2 sb = clipB.xy / clipB.w * uViewport * 0.5;
  vec2 dir = sb - sa;
  float len = length(dir);
  dir = len < 1e-4 ? vec2(1.0, 0.0) : dir / len;
  vec2 across = vec2(-dir.y, dir.x);
  vec2 offset = (dir * along + across * c.y) * pixRadius;

  // Divided through by w, so it is interpolated linearly on screen: see the
  // WGSL copy for why perspective interpolation beads the line.
  vLocal = vec2(along, c.y * pixRadius);
  vWidth = pixRadius;
  vFade = fade * (atB ? fadeB : fadeA) * (quad == 1 ? 1.0 : capRadius / pixRadius);
  gl_Position = vec4(clip.xy / clip.w + offset * 2.0 / uViewport, clip.z / clip.w, 1.0);
`;
  return s.slice(0, from) + tail + s.slice(to);
}

export const HEAT_VS = POINT_HEAT_VS;

/**
 * One filter's pass over a chunk's rows, into the chunk's pass byte (R8, laid
 * out like the row textures: one texel a row). Drawn once per active filter with
 * multiplying blend over a target cleared to 1, so the result is every filter
 * ANDed - the rule of filterTables.ts `rowPasses`. Runs only when a filter
 * changes; the heat pass then reads one byte a row however many filters there are.
 */
export const FILTER_PASS_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uCol;   // the filter's per-row values
uniform sampler2D uMask;  // category allow-mask, rows of ${FILTER_MASK_WIDTH}, as many as its ids take
uniform int  uMode;       // 1 range, 2 categories
uniform vec2 uRange;
uniform int  uMaskLen;    // ids the mask holds
out vec4 outPass;
void main() {
  float v = texelFetch(uCol, ivec2(gl_FragCoord.xy), 0).r;
  bool ok;
  if (uMode == 1) {
    ok = v >= uRange.x && v <= uRange.y;
  } else {
    // An id past the mask was never allowed; it has a texel for every id.
    int c = int(v);
    ok = v >= 0.0 && c < uMaskLen &&
      texelFetch(uMask, ivec2(c & ${FILTER_MASK_WIDTH - 1}, c >> ${Math.log2(FILTER_MASK_WIDTH)}), 0).r > 0.5;
  }
  outPass = vec4(ok ? 1.0 : 0.0);
}
`;
export const LINE_HEAT_VS = lineHeatVs();

export const HEAT_FS = `#version 300 es
precision highp float;
// Integers default to mediump in a fragment shader and highp in a vertex one, so
// a uniform shared by both — uPerspective here — fails to *link* without this.
precision highp int;

in vec2  vLocal;
in float vSign;
in float vFade;
in float vVisible;
in float vOccludeAt;
in vec3  vTeamAB;
flat in vec4 vDir;
flat in float vDirPx;
uniform vec2  uWedge;
uniform float uWedgeNorm;
uniform int   uDirOut;
uniform int   uRate;            // 1: the rate map's three sums, see render/rateMap.ts

// Occlusion against the scene the level was drawn into. The depth texture is
// sampled here rather than in the vertex shader because a vertex-stage fetch of
// a depth texture returns nothing useful on some drivers, and because a sprite
// crossing a wall's edge should be partly hidden rather than entirely.
uniform sampler2D uSceneDepth;
${DEPTH_GLSL}
uniform float uOcclusion;      // 0 = show through walls, 1 = drop entirely
uniform float uOccludedExtra;  // dimming per surface beyond the first
uniform float uOcclusionFloor; // least visibility any occluded point keeps
uniform vec2  uViewport;

/**
 * Depth layers behind the first one, for counting walls rather than detecting
 * one.
 *
 * A single depth comparison answers "is anything in front of this point", which
 * dims a point behind one wall and a point behind four rooms of a building by
 * exactly the same amount — so a heatmap of an interior is uniformly faint and
 * says nothing about which floor or which corridor the data is on. Each of these
 * holds the next surface further from the camera than the previous one (see
 * PEEL_FS below — no backticks: this comment lives inside a template literal,
 * and a backtick here ends the shader source mid-string), so counting how many
 * of them the point is behind gives depth complexity, and the dimming compounds
 * per layer the way it does in reality.
 *
 * Three layers plus the scene's own depth is four walls of resolution, which
 * covers a building; beyond that the count saturates and the point sits at the
 * floor, which is the right answer anyway.
 */
uniform sampler2D uDepthLayers[${HEAT_DEPTH_LAYERS}];
uniform int uLayerCount;

/**
 * The nearest structure surface, so terrain can be told from a wall.
 *
 * One depth texture cannot answer both questions this pass needs to ask, and
 * conflating them is what made the dimmer read as broken. It holds the nearest
 * surface of any kind, so "something is in front of this point" is all it can
 * say — and terrain and walls want opposite treatment. You look through a wall
 * deliberately, to see which corridor and which floor the traffic was on. You
 * never want to look through a hill: what is behind it is the far side of the
 * map, and on a large one that is most of the data, arriving with no depth cue
 * to place it and summing along the horizon into a band brighter than anything
 * in front of you.
 *
 * With this beside the scene depth: an occluder that is not a structure is
 * terrain, and terrain gets a cutoff rather than a dimmer.
 */
uniform sampler2D uStructDepth;
uniform int uGroundCull;

uniform float uCenter;
uniform float uEdge;
uniform float uFalloff;
uniform float uWeight;   // candidateRows / submittedSprites
uniform int   uSmooth;   // 1 = S-curve the ramp instead of using it raw
uniform int   uUseCurve; // 1 = read the ramp from uCurveTex instead
uniform sampler2D uCurveTex; // baked Bezier ramp, centre at u=0, rim at u=1

layout(location = 0) out vec4 outHeat;

void main() {
  float d = length(vLocal);
  if (d > 1.0) discard;
  // Radial ramp: centre intensity at d=0, edge intensity at d=1.
  float t;
  if (uUseCurve == 1) {
    // A texture fetch, not an evaluation — solving a Bezier for x needs iteration
    // and this is the hottest shader in the program. Half a texel of inset keeps
    // the ends of the ramp exact under linear filtering.
    t = texture(uCurveTex, vec2(mix(${CURVE_U0}, ${CURVE_U1}, d), 0.5)).r;
  } else {
    t = pow(1.0 - d, uFalloff);
    if (uSmooth == 1) t = smoothstep(0.0, 1.0, t);
  }
  if (uOcclusion > 90.0) {
    float sz = texture(uSceneDepth, gl_FragCoord.xy / uViewport).r;
    float dbg = uOcclusion > 98.5 ? sz : (uOcclusion > 97.5 ? vOccludeAt : (DEPTH_BEHIND(vOccludeAt, sz) ? 1.0 : 0.0));
    outHeat = vec4(dbg, 0.0, 0.0, 0.0);
    return;
  }
  float visible = vVisible;
  vec2 uv = gl_FragCoord.xy / uViewport;
  // Behind the terrain: something opaque is in front, and it is not a structure.
  //
  // Tested before the wall count and independently of the dimmer, because it is
  // a different question with a different answer. Cut, not dimmed — there is no
  // reading of a heatmap in which the far side of a hill is wanted, and the
  // dimmer cannot be turned up far enough to suppress it without also erasing
  // the building interior it exists to reveal.
  if (uGroundCull == 1 && DEPTH_BEHIND(vOccludeAt, texture(uSceneDepth, uv).r)
      && !DEPTH_BEHIND(vOccludeAt, texture(uStructDepth, uv).r)) {
    discard;
  }
  if (uOcclusion > 0.0) {
    // How many surfaces stand between this sprite and the camera. The scene's
    // own depth is the first; the peeled layers are the rest.
    int walls = DEPTH_BEHIND(vOccludeAt, texture(uSceneDepth, uv).r) ? 1 : 0;
    if (walls > 0) {
      // Unrolled, and it has to be. GLSL ES 3.00 only permits a sampler array to
      // be indexed by a constant expression, and a loop counter is not one — the
      // loop version compiled nowhere, which surfaced as the engine silently
      // failing to initialise rather than as a shader error.
${Array.from(
  { length: HEAT_DEPTH_LAYERS },
  (_, i) => `      if (${i} < uLayerCount && DEPTH_BEHIND(vOccludeAt, texture(uDepthLayers[${i}], uv).r)) walls++;`,
).join('\n')}
      // The first surface dims hard; each one after it dims by a gentler,
      // separate factor. Two different numbers on purpose.
      //
      // One factor compounded cannot do this job. The slider is set so a single
      // wall leaves a few per cent — that is the look that reads as "behind
      // something" — and a few per cent compounded is 0.1% at two walls and
      // nothing at three, so every interior collapses to the visibility floor
      // and the wall count stops mattering again. Halving per extra surface
      // keeps four distinguishable steps inside a range that is all visible,
      // which is what makes a corridor read as nearer than the rooms behind it.
      float gain = 1.0 - uOcclusion;
      if (walls > 1) gain *= pow(uOccludedExtra, float(walls - 1));
      visible *= max(gain, uOcclusionFloor);
      if (visible <= 0.0) discard;
    }
  }

  float ramp = mix(uEdge, uCenter, t);
  // Density in R, and the group's colour *weighted by that density* in G and B.
  //
  // Weighted, because the composite wants the mean group colour at the pixel and a
  // mean is a weighted sum over the sum of the weights. Accumulating the colours
  // unweighted would let one sprite's faint rim count as much as another's centre,
  // so a pixel's hue would follow how many sprites grazed it rather than how much
  // of each group is there.
  //
  // Written in every mode. When the target is single-channel G and B are simply
  // discarded, which is what lets one program serve both.
  float v = ramp * uWeight * vSign * vFade * visible;
  // The wedge: the part of the disc facing the row's direction, its angular
  // weight scaled by uWedgeNorm so it adds what the disc adds (wedgeWeight).
  if (vDir.z > 0.0 && d > 1e-4) {
    float off = acos(clamp(dot(vLocal / d, vDir.xy), -1.0, 1.0));
    // The edge never sharper than a pixel where it is: a hard edge a pixel
    // could fall either side of would sparkle as the camera moved. Symmetric
    // about the edge and kept off the other one, so the heat is the same.
    float aa = min(0.75 / max(d * vDirPx, 1e-3), min(uWedge.x, 3.14159265 - uWedge.x));
    float sw = max(uWedge.y, aa);
    float e = clamp((off - (uWedge.x - sw)) / (2.0 * sw), 0.0, 1.0);
    v *= mix(1.0, (1.0 - e * e * (3.0 - 2.0 * e)) * uWedgeNorm, vDir.z);
  }
  if (uDirOut == 1) {
    // The direction field: the row's screen direction weighted by its heat, and
    // the weight, so a cell's mean is a division away.
    float a = abs(v);
    outHeat = vec4(a * vDir.x, a * vDir.y, a, 0.0);
    return;
  }
  if (uRate == 1) {
    // The rate map's sums (render/rateMap.ts): the heat, the + side's heat, and
    // the square over the pass's weight, from which the composite counts the rows.
    float a = abs(v);
    outHeat = vec4(a, vSign > 0.0 ? a : 0.0, a * a / max(uWeight, 1e-20), 0.0);
    return;
  }
  // And the group's lightness, weighted the same way, in A.
  outHeat = vec4(v, v * vTeamAB.x, v * vTeamAB.y, v * vTeamAB.z);
}
`;

export const COMPOSITE_FS = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uScene;
uniform sampler2D uHeat;
uniform sampler2D uLut;      // 256 x 2: row 0 positive, row 1 negative
uniform float uInvFrames;    // 1 / accumulated frames
uniform float uSaturation;   // heat that maps to the top of the ramp
uniform int   uSigned;
uniform int   uResponse;     // 0 = linear clamp, 1 = saturating, 2 = log
uniform float uFloor;        // ramp position for any pixel carrying heat at all

// Depth of field, applied to the scene only. uDof.x <= 0 disables it.
uniform sampler2D uSceneDepth;
uniform vec3 uDof;           // maxBlur px, focus distance, aperture
uniform vec2 uDepthRange;    // near, far
uniform vec2 uTexel;         // 1 / scene resolution
uniform int  uPerspectiveDepth;
// Team colours: read the mixture out of G,B instead of ramping through the LUT.
uniform int   uTeamColors;
uniform float uTeamBoost;
// The rate map (render/rateMap.ts): on, and overall share, prior rows, fewest rows, span.
uniform int   uRate;
uniform vec4  uRateCfg;

/**
 * Oklab to sRGB, Björn Ottosson's matrices plus the transfer function.
 *
 * A third copy of the same twelve constants — this one, the WGSL one, and
 * oklabToRgb in colors.ts — and the reason they are checked against each other
 * rather than trusted is that a single wrong sign here produces a picture that
 * looks like a palette choice rather than like a bug. The blue row's leading
 * -0.0041960863 was positive in an earlier draft and only a round-trip test
 * caught it.
 */
vec3 oklabToSrgb(float L, float a, float b) {
  float l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  float m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  float s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  vec3 lin = clamp(vec3(
     4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  ), 0.0, 1.0);
  // Per-channel clamp rather than a gamut-preserving projection: it shifts the hue
  // of a boosted mixture that leaves sRGB, which is a real inaccuracy, but the
  // alternative costs a search per pixel and the boost is a legibility control
  // dragged by hand — it is looked at, not measured.
  return mix(1.055 * pow(lin, vec3(1.0 / 2.4)) - 0.055,
             lin * 12.92,
             step(lin, vec3(0.0031308)));
}

${DEPTH_GLSL}
/** Depth sample -> distance from the camera along the view axis (either layout: render/depth.ts). */
float viewDistance(float depth) {
  return depthToDistance(depth, uDepthRange.x, uDepthRange.y, uPerspectiveDepth == 1);
}

// Blur radius in pixels for a pixel at distance d from the camera.
float circleOfConfusion(float dist) {
  float focus = max(1e-3, uDof.y);
  float band = max(1e-4, focus * uDof.z);
  return uDof.x * clamp(abs(dist - focus) / band, 0.0, 1.0);
}

/**
 * Gather-blur the scene by its own circle of confusion.
 *
 * Taps sit on a golden-angle spiral, which covers a disc far more evenly than a
 * grid at this few samples. Each tap is weighted by whether *its* blur circle
 * reaches the centre pixel, which is what stops a sharp foreground from being
 * smeared outward by the blurry background behind it — the classic depth-of-field
 * artefact, and the reason a plain radius-weighted blur looks wrong.
 */
vec3 sceneWithDof() {
  // Depth is read with integer fetches rather than sampled: interpolating depth
  // across a silhouette produces a distance that exists nowhere in the scene.
  ivec2 dims = textureSize(uSceneDepth, 0);
  ivec2 centre = ivec2(vUv * vec2(dims));
  ivec2 maxPx = dims - ivec2(1);
  float centreCoc = circleOfConfusion(viewDistance(texelFetch(uSceneDepth, centre, 0).r));
  vec3 sum = texture(uScene, vUv).rgb;
  float weight = 1.0;
  // Under a pixel of blur there is nothing to gather.
  if (centreCoc < 1.0) return sum;

  const int TAPS = 24;
  const float GOLDEN = 2.39996323;
  for (int i = 0; i < TAPS; i++) {
    float fi = float(i) + 0.5;
    // sqrt for equal-area spacing: without it the taps bunch at the centre.
    float r = sqrt(fi / float(TAPS)) * centreCoc;
    float a = fi * GOLDEN;
    vec2 offset = vec2(cos(a), sin(a)) * r;
    ivec2 tapPx = clamp(centre + ivec2(offset), ivec2(0), maxPx);
    float tapCoc = circleOfConfusion(viewDistance(texelFetch(uSceneDepth, tapPx, 0).r));
    float w = clamp(tapCoc - r + 1.0, 0.0, 1.0);
    sum += texture(uScene, vUv + offset * uTexel).rgb * w;
    weight += w;
  }
  return sum / max(1e-4, weight);
}

layout(location = 0) out vec4 outColor;

void main() {
  // Heat is deliberately not blurred: it is the sum of sprites at many depths, so
  // it has no single depth to be out of focus at, and blurring it by whatever
  // geometry happens to sit behind it would be wrong wherever it floats in front.
  vec3 scene = uDof.x > 0.0 ? sceneWithDof() : texture(uScene, vUv).rgb;
  vec4 hv = texture(uHeat, vUv);
  if (uRate == 1) {
    // The rate map: the + side's share here, pulled toward the overall share by
    // the rows it rests on, coloured by how far it lies above or below it. A copy
    // of rateComposite in render/rateMap.ts; the tests hold the two together.
    float rr = max(hv.r * uInvFrames, 0.0);
    float pp = max(hv.g * uInvFrames, 0.0);
    float ss = max(hv.b * uInvFrames, 1e-30);
    float n = rr * rr / ss;
    float raw = pp / max(rr, 1e-30);
    float m = max(uRateCfg.y, 0.0);
    float p = (raw * n + m * uRateCfg.x) / max(n + m, 1e-30);
    float d = p - uRateCfg.x;
    float rt = min(abs(d) / max(uRateCfg.w, 1e-6), 1.0);
    float lo = max(uRateCfg.z, 0.0);
    float fade = lo > 0.0 ? smoothstep(lo * 0.5, lo, n) : (rr > 1e-12 ? 1.0 : 0.0);
    if (uFloor > 0.0 && fade > 0.0) rt = mix(uFloor, 1.0, rt);
    vec4 rc = texture(uLut, vec2(rt, d < 0.0 ? 0.75 : 0.25));
    outColor = vec4(mix(scene, rc.rgb, rc.a * fade), 1.0);
    return;
  }
  float h = hv.r * uInvFrames;
  float k = abs(h) / max(uSaturation, 1e-6);
  float t;
  if (uResponse == 1) {
    // Saturating. Reproduces the feel of accumulating with alpha-over blending,
    // where each layer can only ever cover a fraction of what is left, so a
    // hotspot approaches the top of the ramp without a hard clip.
    t = 1.0 - exp(-k);
  } else if (uResponse == 2) {
    // Log. Compresses a long tail so a single extreme hotspot stops flattening
    // everything else to the bottom of the ramp.
    t = log2(1.0 + k * 7.0) / 3.0;
  } else {
    t = k;
  }
  t = clamp(t, 0.0, 1.0);
  // Lift anything that carries heat at all up to the floor, so one datapoint is
  // visible rather than sitting a hair above transparent. The threshold keeps
  // genuinely empty pixels empty; without it the floor would flood the frame.
  if (uFloor > 0.0 && k > 1e-4) t = mix(uFloor, 1.0, t);
  float row = (uSigned == 1 && h < 0.0) ? 0.75 : 0.25;
  vec4 c = texture(uLut, vec2(t, row));
  vec3 rgb = c.rgb;
  if (uTeamColors == 1) {
    // The mixture: the density-weighted mean of the groups present, recovered by
    // dividing the weighted sum in G,B by the weight in R.
    //
    // Dividing by the accumulated weight rather than by anything derived from the
    // ramp is what keeps the hue independent of how much data is here — a group's
    // colour does not drift as more of its own samples land — and it is why every
    // control that shapes density (the response curve, the saturation point, the
    // floor, the sprite ramp) goes on acting on t alone and keeps working
    // untouched. Hue and density ride separate axes deliberately.
    //
    // The frame gain cancels in the ratio, so neither side carries it.
    float w = max(abs(hv.r), 1e-6);
    vec2 ab = vec2(hv.g, hv.b) / w * max(0.0, uTeamBoost);
    // The groups' mean lightness from A: a palette colour keeps its own.
    rgb = oklabToSrgb(clamp(abs(hv.a) / w, 0.0, 1.0), ab.x, ab.y);
  }
  // Alpha still comes from the LUT even in team mode, which is the point of
  // separating the two axes: transparent where there is nothing, opaque at the top
  // of the ramp, with the colour saying who rather than how much.
  outColor = vec4(mix(scene, rgb, c.a), 1.0);
}
`;

/**
 * Multiplies the heat buffer by a constant, via blendFunc(ZERO, SRC_COLOR):
 * result = 0 * src + dst * src. That's the decay half of the EMA.
 */
/**
 * Adds a scaled copy of one heat target into another.
 *
 * The second half of merging a frame: the accumulator is scaled by `1 - alpha`
 * first, then this adds `alpha` of the frame just rendered. One multiply and one
 * add per pixel, so the arithmetic no longer degrades as more frames merge.
 */
export const BLEND_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSrc;
uniform float uScale;
layout(location = 0) out vec4 outColor;
// All four channels, not just R. In team mode G and B carry the weighted group
// colour, and merging the density while dropping the colour would leave the
// accumulator's ratio between them meaningless — a correctly bright picture
// coloured by whatever the last full frame happened to hold.
void main() { outColor = texture(uSrc, vUv) * uScale; }
`;

export const SCALE_FS = `#version 300 es
precision highp float;
uniform float uScale;
layout(location = 0) out vec4 outColor;
void main() { outColor = vec4(uScale); }
`;

/**
 * Georeferenced map plane.
 *
 * Desaturated and dimmed by default so the heat on top stays legible — the
 * background's job is to let you locate a hotspot, not to compete with it.
 */
export const MAP_VS = `#version 300 es
precision highp float;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
uniform vec4 uRect;   // minX, minZ, maxX, maxZ
uniform float uY;
uniform int uFlipV;
out vec2 vUv;
void main() {
  // Two triangles from gl_VertexID; no buffers needed for a quad.
  int id = gl_VertexID;
  vec2 c = vec2(float((id == 1 || id == 2 || id == 4)), float((id == 2 || id == 4 || id == 5)));
  vUv = vec2(c.x, uFlipV == 1 ? 1.0 - c.y : c.y);
  vec3 p = vec3(mix(uRect.x, uRect.z, c.x), uY, mix(uRect.y, uRect.w, c.y));
  gl_Position = uViewProj * vec4(p - uOrigin, 1.0);
}
`;

export const MAP_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uMap;
uniform float uOpacity;
uniform float uDesaturate;
uniform float uBrightness;
layout(location = 0) out vec4 outColor;
void main() {
  vec4 t = texture(uMap, vUv);
  // Rec.709 luma, so desaturation preserves perceived lightness.
  float l = dot(t.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 c = mix(t.rgb, vec3(l), clamp(uDesaturate, 0.0, 1.0)) * uBrightness;
  outColor = vec4(c, t.a * uOpacity);
}
`;

/**
 * A vertex's tile: the atlas rectangle its repeating texture wraps in.
 *
 * Shared by the mesh and peel vertex shaders. `aTile` is the vertex's tile
 * number, 0 for a vertex whose UV is already an atlas UV; a level with no
 * repeating texture binds no buffer there and the attribute reads its constant
 * 0. The rectangle is looked up once per vertex and handed on, the same at
 * every corner of a triangle.
 *
 * Interpolated, not flat, though interpolating three equal values changes
 * nothing that matters (a rounding in the last bit, a ten-thousandth of a texel
 * across an 8192-pixel atlas). GL takes a flat value from a triangle's last
 * corner and Direct3D from its first, and ANGLE has to square the two on
 * Direct3D: with this varying flat, a city level of 24 million triangles took
 * half a second a frame instead of 7 ms.
 */
const TILE_VS = `
layout(location = 4) in float aTile;
uniform highp sampler2D uTiles;
out vec4 vTile;
out vec4 vBlend;
vec4 tileRect(float tile) {
  int t = int(tile + 0.5) - 1;
  if (t < 0) return vec4(0.0);
  return texelFetch(uTiles, ivec2(t % ${TILE_TABLE_WIDTH}, t / ${TILE_TABLE_WIDTH}), 0);
}
`;

/**
 * Read the atlas at a fragment's UV, wrapping it into its tile if it has one.
 *
 * A tiled UV is the image's own, unbounded - 0 to 40 along a brick wall - and
 * is wrapped into the tile's rectangle here, per pixel: `rect.xy +
 * fract(uv) * rect.zw`. The mip level is taken from the *unwrapped* UV's
 * derivatives, scaled to the rectangle. Left to the hardware, the derivatives
 * would be those of the wrapped coordinate, which jumps by a whole tile at
 * every seam, and each seam would be drawn at the smallest mip as a line of
 * the image's average colour. The texels a read takes from past the
 * rectangle's edge are the gutter, which for a tile holds its own opposite
 * edge (composeAtlas), so the seam itself does not show either.
 *
 * A negative width or height clamps that axis instead. A vertex with no tile
 * (z = 0) reads its UV as an atlas UV, clamped as it always was: an
 * untextured vertex's -1 stays a legal read whose result is not used.
 *
 * Call it before anything can discard: the derivatives are only defined while
 * the whole quad is still running.
 */
const ATLAS_SAMPLE = `
uniform highp sampler2D uTiles;
vec4 sampleAtlasGrad(sampler2D atlas, vec2 uv, vec4 tile, vec2 dx, vec2 dy) {
  if (tile.z == 0.0) return textureGrad(atlas, clamp(uv, 0.0, 1.0), dx, dy);
  vec2 size = abs(tile.zw);
  vec2 local = mix(clamp(uv, 0.0, 1.0), fract(uv), step(0.0, tile.zw));
  return textureGrad(atlas, tile.xy + local * size, dx * size, dy * size);
}
// Painted ground (blendTable, as ATLAS_WGSL): a tile whose width is at least BLEND_MARK is a blend set's head.
const float BLEND_MARK = ${BLEND_MARK.toFixed(1)};
vec4 tableAt(int t) { return texelFetch(uTiles, ivec2(t % ${TILE_TABLE_WIDTH}, t / ${TILE_TABLE_WIDTH}), 0); }
int blendLayerAt(vec4 head, int j) { return int(head.x + 0.5) + j * ${BLEND_LAYER_VEC4}; }
vec2 blendUv(int at, vec2 uv) {
  vec4 m = tableAt(at + 1);
  vec4 o = tableAt(at + 2);
  return vec2(m.x * uv.x + m.y * uv.y + o.x, m.z * uv.x + m.w * uv.y + o.y);
}
vec2 blendDuv(int at, vec2 d) {
  vec4 m = tableAt(at + 1);
  return vec2(m.x * d.x + m.y * d.y, m.z * d.x + m.w * d.y);
}
int blendLayers(vec4 head) { return int(clamp(head.z - BLEND_MARK, 0.0, 4.0) + 0.5); }
float blendShare(int at, vec4 w) { return w[min(int(tableAt(at + 2).z + 0.5), 3)]; }
// A blend set's chip mask and its layer's cover (data/atlas.ts chipEdge/chipCover), as ATLAS_WGSL.
bool blendIsMask(int at) { return tableAt(at + 2).w > 0.5; }
float blendMaskCoverage(float mask, float share) {
  float edge = 1.0 + ${BLEND_MASK_SOFT.toFixed(3)} - (0.5 + ${BLEND_MASK_SOFT.toFixed(3)}) * clamp(share, 0.0, 1.0);
  return smoothstep(edge - 0.5 * ${BLEND_MASK_SOFT.toFixed(3)}, edge + 0.5 * ${BLEND_MASK_SOFT.toFixed(3)}, mask);
}
// A blend layer's tint, as ATLAS_WGSL: the head's y is the table index of one vec4 a layer (rgb, above 1 too), 0 none.
vec3 blendTint(vec4 head, int j) {
  if (head.y < 0.5) return vec3(1.0);
  return tableAt(int(head.y + 0.5) + j).xyz;
}
vec4 sampleBlendLayer(sampler2D atlas, vec2 uv, vec4 head, int j, vec2 dx, vec2 dy) {
  int at = blendLayerAt(head, j);
  vec4 s = sampleAtlasGrad(atlas, blendUv(at, uv), tableAt(at), blendDuv(at, dx), blendDuv(at, dy));
  return vec4(s.rgb * blendTint(head, j), s.a);
}
vec4 sampleAtlas(sampler2D atlas, vec2 uv, vec4 tile) {
  vec2 dx = dFdx(uv);
  vec2 dy = dFdy(uv);
  if (tile.z >= BLEND_MARK) return sampleBlendLayer(atlas, uv, tile, 0, dx, dy);
  return sampleAtlasGrad(atlas, uv, tile, dx, dy);
}
// A blend set's layers mixed by the vertex's weights, per pixel; any other tile as sampleAtlas.
vec4 sampleAtlasBlend(sampler2D atlas, vec2 uv, vec4 tile, vec4 weights) {
  vec2 dx = dFdx(uv);
  vec2 dy = dFdy(uv);
  if (tile.z < BLEND_MARK) return sampleAtlasGrad(atlas, uv, tile, dx, dy);
  int n = blendLayers(tile);
  // A chip mask (blendIsMask) shapes the edge between its layer and the rest instead of a crossfade.
  int maskSlot = 4;
  float mask = 1.0;
  for (int j = 0; j < 4; j++) {
    if (j >= n) break;
    int at = blendLayerAt(tile, j);
    if (blendIsMask(at)) {
      mask = sampleBlendLayer(atlas, uv, tile, j, dx, dy).r;
      maskSlot = min(int(tableAt(at + 2).z + 0.5), 3);
    }
  }
  vec4 sum = vec4(0.0);
  float total = 0.0;
  vec4 masked = vec4(0.0);
  float maskedW = 0.0;
  for (int j = 0; j < 4; j++) {
    if (j >= n) break;
    int at = blendLayerAt(tile, j);
    float w = blendIsMask(at) ? 0.0 : blendShare(at, weights);
    if (w > 0.002) {
      vec4 s = sampleBlendLayer(atlas, uv, tile, j, dx, dy);
      if (min(int(tableAt(at + 2).z + 0.5), 3) == maskSlot) {
        masked = s;
        maskedW = w;
      } else {
        sum += w * s;
        total += w;
      }
    }
  }
  if (maskedW > 0.0) {
    if (total <= 0.0) return masked;
    return mix(sum / total, masked, blendMaskCoverage(mask, maskedW / (maskedW + total)));
  }
  if (total <= 0.0) return sampleBlendLayer(atlas, uv, tile, 0, dx, dy);
  return sum / total;
}
`;

/**
 * A textured level's normal, roughness and metal maps (`data/atlas.ts` `composeSurface`), as the WebGPU mesh
 * shader reads them (`webgpu/shaders.ts` SURFACE_WGSL): off (`uSurfaceOn` 0) on a level without, which then
 * draws exactly as before.
 */
const SURFACE_GLSL = `
uniform sampler2D uSurface;
uniform float uSurfaceOn;
${surfaceLightGlsl()}
vec4 surfaceTile(vec4 tile) { return tile.z >= BLEND_MARK ? tableAt(blendLayerAt(tile, 0)) : tile; }
float surfaceWeight(vec2 duv1, vec2 duv2, vec4 tile) {
  if (uSurfaceOn < 0.5) return 0.0;
  vec2 size = (tile.z != 0.0 ? abs(tile.zw) : vec2(1.0)) * vec2(textureSize(uSurface, 0));
  float foot = max(length(duv1 * size), length(duv2 * size));
  return 1.0 - smoothstep(${SURFACE_FOOT[0].toFixed(1)}, ${SURFACE_FOOT[1].toFixed(1)}, foot);
}
vec4 sampleSurface(vec2 uv, vec4 tile, vec2 dx, vec2 dy) {
  if (tile.z == 0.0) return textureGrad(uSurface, clamp(uv, 0.0, 1.0), dx, dy);
  vec2 size = abs(tile.zw);
  vec2 local = mix(clamp(uv, 0.0, 1.0), fract(uv), step(0.0, tile.zw));
  return textureGrad(uSurface, tile.xy + local * size, dx * size, dy * size);
}
vec4 sampleSurfaceBlend(vec2 uv, vec4 tile, vec4 weights, vec2 dx, vec2 dy) {
  if (tile.z < BLEND_MARK) return sampleSurface(uv, tile, dx, dy);
  vec4 sum = vec4(0.0);
  float total = 0.0;
  int n = blendLayers(tile);
  for (int j = 0; j < 4; j++) {
    if (j >= n) break;
    int at = blendLayerAt(tile, j);
    float w = blendIsMask(at) ? 0.0 : blendShare(at, weights);
    if (w > 0.002) {
      sum += w * sampleSurface(blendUv(at, uv), tableAt(at), blendDuv(at, dx), blendDuv(at, dy));
      total += w;
    }
  }
  if (total <= 0.0) {
    int at = blendLayerAt(tile, 0);
    return sampleSurface(blendUv(at, uv), tableAt(at), blendDuv(at, dx), blendDuv(at, dy));
  }
  return sum / total;
}
vec3 surfaceShade(vec3 base, float lit, vec3 n, vec3 v, vec4 surf, float sw, float bright) {
  float rough = surf.z;
  float metal = surf.w * sw;
  float gloss = max(metal, 1.0 - smoothstep(0.9, 1.0, rough)) * sw;
  vec3 spec = surfaceSpecular(base, n, v, normalize(vec3(0.4, 0.85, 0.3)), rough, metal, vec3(0.55 * bright), vec3(0.6 * bright), vec3(0.3 * bright), 1.0);
  return base * lit * (1.0 - metal) + spec * gloss;
}
`;

export const MESH_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
// Captured colour, present only on a reconstruction export. The renderer binds
// a constant white buffer when the level has none, so this attribute is always
// backed and the shader needs no variant.
layout(location = 2) in vec3 aColour;
// Texture coordinate into the level's atlas; -1 marks a vertex with none. Always
// backed for the same reason the colour is. A tiled vertex's is its image's own.
layout(location = 3) in vec2 aUv;
${TILE_VS}
// Painted ground's layer weights (ModelLevel.uvBlend), normalised bytes; the constant 0 on a mesh without.
layout(location = 5) in vec4 aBlend;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
out vec3 vNormal;
out vec3 vWorld;
out vec3 vNear;
out vec3 vColour;
out vec2 vUv;
void main() {
  vNormal = aNormal;
  vWorld = aPos;
  vNear = aPos - uOrigin;
  vColour = aColour;
  vUv = aUv;
  vTile = tileRect(aTile);
  vBlend = aBlend;
  gl_Position = uViewProj * vec4(aPos - uOrigin, 1.0);
}
`;

/**
 * Level surfaces, in two looks selected by uFresnel.
 *
 * Structures get a Fresnel rim — bright where a surface turns away from the
 * viewer, nearly invisible face-on — which is what makes a building read as a
 * shell you can see the heat inside, rather than as a uniformly foggy box.
 *
 * The ground gets relief instead. A key light alone is not enough: terrain
 * normals nearly all point up, so lambert gives it one flat grey and a valley
 * looks like a plateau. Three cues fix that, and each answers a different
 * failure —
 *
 *   - **slope darkening**, which makes every bank and cliff visible at any
 *     camera angle, unlike a key light that flattens whenever you face the sun;
 *   - **contour lines**, the only cue that survives terrain too shallow to shade
 *     at all, drawn in screen space so they stay one pixel wide at any zoom;
 *   - **an elevation ramp**, faint, which gives high and low ground a different
 *     value so a whole hillside reads at a glance.
 *
 * All greyscale by default. Colour in the level competes with the heat, which
 * is the thing the viewer exists to show — so `uVertexColour` is off unless
 * asked for. It is asked for when geometry alone is not enough to tell one
 * surface from another: a scanned racetrack is a ribbon flowing into its
 * surroundings, and no amount of relief shading separates the road from the
 * verge beside it. The relief cues stay applied underneath either way, so the
 * shape is still readable when the colour is on.
 */
export const MESH_FS = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vWorld;
// The position as seen from the camera. The derivatives are taken from it: 850 km from a map's middle a float32
// steps 6 cm, a pixel near the camera spans 2 mm, and a face's normal from vWorld was noise (black dots).
in vec3 vNear;
in vec3 vColour;
in vec2 vUv;
in vec4 vTile;
in vec4 vBlend;
uniform vec3  uCameraPos;
uniform vec3  uTint;
uniform float uOpacity;
uniform float uBrightness;
uniform float uFresnel;
uniform float uFlatNormals;
uniform float uVertexColour;   // 0 grey, 1 the level's captured colour
// 0 no texture; 1 textured ground, mesh lighting softened; 2 textured
// structures, mesh lighting at full strength.
uniform float uTexture;
uniform sampler2D uAtlas;

// Ground relief. All zero gives the flat look, which is what water wants.
uniform float uSlope;
uniform float uContourSpacing;
uniform float uContourStrength;
uniform float uContourIndex;   // every nth line drawn heavier; 0 disables
uniform float uElevRange;
uniform vec2  uElevBand;       // (lowY, highY)

// The cut (cut/draw.ts): fade or discard whatever is outside it.
${CUT_GLSL}${PLAN_GLSL}${CULL_UNIFORMS}${FOLLOW_CUT_GLSL}
layout(location = 0) out vec4 outColor;
${ATLAS_SAMPLE}
${SURFACE_GLSL}
void main() {
  // Derivatives first, before anything can discard. A discarded fragment stops
  // contributing to its quad, and its neighbours' derivatives go with it.
  vec3 dp1 = dFdx(vNear);
  vec3 dp2 = dFdy(vNear);
  vec3 faceRaw = cross(dp1, dp2);
  vec2 duv1 = dFdx(vUv);
  vec2 duv2 = dFdy(vUv);
  // The texture read too, for the same reason: its mip level comes from the
  // UV's derivatives. A vertex with no texture carries -1, which the clamp keeps
  // a legal read; its result is simply not used.
  vec4 sampled = sampleAtlasBlend(uAtlas, vUv, vTile, vBlend);
  vec3 texel = sampled.rgb;
  // A tiled UV may be negative; only an untiled one marks "no texture" with -1.
  bool textured = vTile.z != 0.0 || vUv.x >= 0.0;
${CULL_TEST}
  if (uTexture > 0.0 && textured) {
    // A cut-out texel - a leaf card's empty corner - is not there at all. The
    // atlas holds 255 for every opaque image's texels, so only cut-out images
    // ever discard, and their texels are 0 or 255 by their own material's
    // cutoff (settleAlpha in atlas.ts). An empty texel is black, so a sample
    // at a leaf's edge is darkened by its coverage; dividing it back out gives
    // the leaf's colour. At alpha 1 the division changes nothing.
    if (sampled.a < 0.5) discard;
    texel = sampled.rgb / sampled.a;
  }
  float cutFade = 1.0;
  if (cutAway(vWorld)) {
    // A see-through level is fainter there; a solid one is gone. A trace of it would have to leave pixels out, and a
    // pattern of dots shimmers as soon as the camera moves.
    if (uCutLo.w <= 0.0 || uOpacity >= 0.999) discard;
    cutFade = uCutLo.w;
  }
  // Between the follow camera and the unit it follows nothing of the level is drawn (followCut.ts).
  if (followAway(vWorld)) discard;

  vec3 n = normalize(vNormal);
  if (uFlatNormals > 0.0) {
    // The face's own normal, from how the world position changes across one
    // pixel. Exact, free, and needs no second copy of the geometry — the
    // alternative is splitting every shared vertex, which quadruples a level's
    // vertex buffer to say something the rasteriser already knows.
    float len = length(faceRaw);
    if (len > 1e-9) {
      // Oriented by the smooth normal, because the sign of that cross product
      // follows the winding and the screen-space handedness rather than the
      // surface. A back face would otherwise light as if it faced the sun.
      vec3 face = faceRaw / len;
      n = dot(face, n) < 0.0 ? -face : face;
    }
  }
  // Textured structures are lit from the side the camera sees. A sign or a
  // billboard is two coincident faces back to back, and which one wins the
  // depth test is down to rounding; lit by its own normal, the back one comes
  // out in dark triangles through the front.
  if (uTexture > 1.5 && dot(n, uCameraPos - vWorld) < 0.0) n = -n;
  // Ground seen from below is a ceiling (MESH_WGSL, webgpu/shaders.ts).
  if (uFresnel <= 0.0 && uTexture < 1.5 && dot(faceRaw, n) * dot(faceRaw, -vNear) < 0.0) n = -n;
  // The texture's normal, roughness and metal (SURFACE_GLSL), where the level has them and a pixel is near enough.
  vec4 surf = vec4(0.5, 0.5, 1.0, 0.0);
  float sw = 0.0;
  if (uTexture > 0.0 && textured) {
    sw = surfaceWeight(duv1, duv2, surfaceTile(vTile));
    if (sw > 0.0) {
      surf = sampleSurfaceBlend(vUv, vTile, vBlend, duv1, duv2);
      n = normalize(mix(n, surfaceNormal(n, dp1, dp2, duv1, duv2, surf.xy, 1.0), sw));
    }
  }
  float key  = max(0.0, dot(n, normalize(vec3(0.4, 0.85, 0.3))));
  float fill = max(0.0, dot(n, normalize(vec3(-0.5, 0.15, -0.7))));
  float lum = (0.26 + 0.55 * key + 0.14 * fill) * uBrightness;

  if (uSlope > 0.0) {
    // 0 on the flat, 1 on a vertical face. Squared so gentle ground stays light
    // and only real relief darkens.
    float steep = 1.0 - clamp(abs(n.y), 0.0, 1.0);
    lum *= 1.0 - uSlope * steep * steep;
  }

  if (uElevRange > 0.0) {
    float h = clamp((vWorld.y - uElevBand.x) / max(1e-4, uElevBand.y - uElevBand.x), 0.0, 1.0);
    lum *= 1.0 - uElevRange * 0.5 + uElevRange * h;
  }

  if (uContourSpacing > 0.0 && uContourStrength > 0.0) {
    // Distance to the nearest contour, measured in lines rather than metres, so
    // fwidth gives a line one pixel wide however far away the ground is. Without
    // that a fixed-width band aliases into moire the moment you zoom out.
    float lines = vWorld.y / uContourSpacing;
    float d = abs(fract(lines - 0.5) - 0.5) / max(1e-5, fwidth(lines));
    float line = 1.0 - smoothstep(0.0, 1.2, d);
    float strength = uContourStrength;
    if (uContourIndex > 0.0) {
      // Index contours: every nth line heavier, as on a paper map.
      float major = abs(fract(lines / uContourIndex - 0.5) - 0.5) / max(1e-5, fwidth(lines / uContourIndex));
      line = max(line, (1.0 - smoothstep(0.0, 1.2, major)) * 1.0);
      strength *= 1.0 + 0.6 * (1.0 - smoothstep(0.0, 1.2, major));
    }
    lum *= 1.0 - clamp(line * strength, 0.0, 0.95);
  }

  float alpha = uOpacity;
  if (uFresnel > 0.0) {
    vec3 view = normalize(uCameraPos - vWorld);
    // Grazing angles approach 1, head-on approaches 0.
    float rim = pow(1.0 - abs(dot(n, view)), 3.0);
    lum = mix(lum, lum + 0.9, rim * uFresnel);
    alpha = mix(alpha, min(1.0, alpha + 0.75), rim * uFresnel);
  }
  // A colour raised by the tint mark multiplies the texture (extras.tintByVertexColor, levelTint.ts).
  bool tinted = vColour.r >= ${TINT_SPLIT_SRC};
  vec3 colour = tinted ? clamp(vColour - vec3(${TINT_MARK_SRC}), 0.0, 1.0) : vColour;
  vec3 base = mix(vec3(1.0), colour, uVertexColour);
  if (uTexture > 0.0 && textured) {
    // The texture already carries the fine relief of its own ground, baked in
    // from the game's detail normals, so the mesh lighting is applied gently -
    // at full strength the two multiply and the ground goes muddy.
    base = tinted ? texel * colour : texel;
    if (uTexture < 1.5) {
      // lum carries the brightness and the relief cues; take the cues out,
      // soften them, and put the brightness back. Contours survive at reduced
      // strength.
      float shaded = lum / max(uBrightness, 1e-3);
      lum = uBrightness * mix(1.0, shaded / 0.8, 0.45);
    } else {
      // A model's texture has no lighting baked into it, so structures (2)
      // keep the mesh lighting whole - in linear light: the texel is sRGB, and
      // darkening it by the light as it is made a dark rock or a wall in shade
      // black (levelLight.ts).
      float bright = max(uBrightness, 1e-3);
      lum = bright * pow(max(lum / bright, 0.0), ${STRUCTURE_LIGHT_EXPONENT});
    }
  }
  if (sw > 0.0) outColor = vec4(uTint * surfaceShade(base, lum, n, normalize(uCameraPos - vWorld), surf, sw, uBrightness), alpha * cutFade);
  else outColor = vec4(uTint * base * lum, alpha * cutFade);
  // A thin shade round the follow cut where it goes through a surface, so the hole reads as cut, not as missing.
  outColor.rgb *= 1.0 - ${FOLLOW_CUT_RIM_SHADE} * followEdge(vWorld, max(length(dp1), length(dp2)));
  // Seen from behind, by the flat face: a corner's smooth normal turns away before its faces do.
  bool behind = dot(faceRaw, vNormal) * dot(faceRaw, -vNear) < 0.0;
  // The open roofs from above: a plan, not a haze of see-through walls (planLook.ts).
  if (planned()) {
    outColor = vec4(planShade(vWorld, n, behind), uOpacity * cutFade);
    return;
  }
  // The inside of what the cut goes through (planLook.ts).
  if (behind && uOpacity >= 0.999 && !(uTexture > 0.5 && textured) && cutAway(uCameraPos) && !cutAway(vWorld)) {
    outColor = vec4(${CUT_FACE_GLSL}, 1.0);
    return;
  }
  // The line where the viewer's cut goes through a wall.
  if (uCutHi.w < -0.5 || uCutHi.w > 1.5) {
    vec3 span = abs(dp1) + abs(dp2);
    vec3 f = max(span, vec3(1e-9));
    vec3 top = (uCutHi.xyz - vWorld) / f;
    vec3 low = (vWorld - uCutLo.xyz) / f;
    float inside = min(top.y, min(min(top.x, top.z), min(low.x, low.z)));
    if (uCutHi.w > 1.5) {
      float s = dot(vWorld.xz, uCutSlab.xy);
      inside = min(inside, min(s - uCutSlab.z, uCutSlab.w - s) / max(dot(span.xz, abs(uCutSlab.xy)), 1e-9));
    }
    if (inside >= 0.0) outColor = mix(outColor, vec4(${CUT_LINE.join(', ')}, 1.0), ${CUT_LINE_SHARE} * (1.0 - smoothstep(1.0, 2.0, inside)));
  }
}
`;

/**
 * One layer of depth peeling: the nearest surface *behind* the previous layer.
 *
 * Run once per layer over the structure geometry, with the previous layer's depth
 * texture bound. Anything at or in front of that depth is discarded, so what
 * survives to the depth test is the next surface along the ray. Colour is never
 * written — only depth — so these passes cost geometry throughput and nothing
 * else.
 *
 * The epsilon is in window-depth units and has to be generous enough to reject
 * the previous surface despite the non-linear depth distribution, and small
 * enough not to skip a genuinely adjacent wall. A building's walls are metres
 * apart and a depth buffer's precision near the camera is far finer than that,
 * so there is a wide margin.
 *
 * A cut-out texel is no surface here either. A tree's leaf cards are quads whose
 * empty corners the colour pass discards (MESH_FS); peeled whole, those corners
 * would count as walls in front of whatever stands behind the foliage, and dim
 * heat the picture shows in plain view. So the same atlas read and the same
 * test, through the mesh's own UV attribute, whenever the atlas has decoded
 * (uTexture) - whether or not the structures are drawn from it. Foliage never
 * occludes heat, the shell look included. An opaque image is 255 throughout the
 * atlas and the blank texture bound without one is opaque, so nothing else
 * changes.
 */
export const PEEL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
// The mesh's UV attribute, at the location MESH_VS reads it from in the same
// VAO; -1 marks a vertex with no texture. Its tile likewise.
layout(location = 3) in vec2 aUv;
${TILE_VS}
uniform mat4 uViewProj;
uniform vec3 uOrigin;
out vec2 vUv;
out vec3 vWorld;
void main() {
  vUv = aUv;
  vWorld = aPos;
  vTile = tileRect(aTile);
  vBlend = vec4(0.0);
  gl_Position = uViewProj * vec4(aPos - uOrigin, 1.0);
}
`;

export const PEEL_FS = `#version 300 es
precision highp float;
in vec2 vUv;
in vec4 vTile;
in vec3 vWorld;
uniform sampler2D uPrevDepth;
uniform sampler2D uAtlas;
uniform float uTexture;        // above 0 once the atlas has decoded
uniform vec2 uViewport;
${CUT_GLSL}
${ATLAS_SAMPLE}
void main() {
  float prev = texture(uPrevDepth, gl_FragCoord.xy / uViewport).r;
  // Read before anything can discard, as in MESH_FS: the mip level comes from
  // the UV's derivatives. A vertex with no texture carries -1, which the clamp
  // keeps a legal read; its result is simply not used.
  float alpha = sampleAtlas(uAtlas, vUv, vTile).a;
#ifdef REVERSE_Z
  // Nearer is larger: at or in front of the last layer is at or above it, by a share of its depth (render/depth.ts).
  if (gl_FragCoord.z >= prev * (1.0 - ${PEEL_EPSILON_REVERSE})) discard;
#else
  if (gl_FragCoord.z <= prev + ${PEEL_EPSILON}) discard;
#endif
  if (uTexture > 0.0 && (vTile.z != 0.0 || vUv.x >= 0.0) && alpha < 0.5) discard;
  // What the cut takes away is no layer in front of the heat.
  if (cutAway(vWorld)) discard;
}
`;

/**
 * Edge overlays: constant tint, no shading, so edges stay crisp.
 *
 * With a distance fade, which the ground's triangle grid cannot do without. A
 * traced terrain is over a thousand cells across, so past a few hundred metres
 * its edges are closer together than the pixels drawing them and the whole
 * surface turns into a white moire sheet — brighter than the shading underneath,
 * so it erases the contours and the relief it was meant to complement. Fading
 * them out at the distance where they stop resolving keeps them a near-field cue,
 * which is the only thing they were ever useful as.
 *
 * Structure edges pass thresholds beyond any scene, i.e. no fade: there are far
 * fewer of them and they describe objects rather than a grid.
 */
export const WIRE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
uniform mat4  uViewProj;
uniform vec3 uOrigin;
uniform vec3  uCameraPos;
uniform float uFadeStart;
uniform float uFadeEnd;
out vec3  vWorld;
out float vFade;
void main() {
  vWorld = aPos;
  float d = distance(aPos, uCameraPos);
  vFade = 1.0 - smoothstep(uFadeStart, uFadeEnd, d);
  gl_Position = uViewProj * vec4(aPos - uOrigin, 1.0);
}
`;

/** `WIRE_VS` for the placed kinds drawn as structures: the corner placed by its tree's rows (`plantEdges.ts`). */
export const WIRE_PLANT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 5) in vec4 aRow0;
layout(location = 6) in vec4 aRow1;
layout(location = 7) in vec4 aRow2;
uniform mat4  uViewProj;
uniform vec3 uOrigin;
uniform vec3  uCameraPos;
uniform float uFadeStart;
uniform float uFadeEnd;
out vec3  vWorld;
out float vFade;
void main() {
  vWorld = vec3(dot(aRow0.xyz, aPos) + aRow0.w, dot(aRow1.xyz, aPos) + aRow1.w, dot(aRow2.xyz, aPos) + aRow2.w);
  vFade = 1.0 - smoothstep(uFadeStart, uFadeEnd, distance(vWorld, uCameraPos));
  gl_Position = uViewProj * vec4(vec3(dot(aRow0.xyz, aPos) + (aRow0.w - uOrigin.x), dot(aRow1.xyz, aPos) + (aRow1.w - uOrigin.y), dot(aRow2.xyz, aPos) + (aRow2.w - uOrigin.z)), 1.0);
}
`;

export const WIRE_FS = `#version 300 es
precision highp float;
in vec3  vWorld;
in float vFade;
uniform vec3  uTint;
uniform float uOpacity;
uniform vec3  uCameraPos;
${CUT_GLSL}${CULL_UNIFORMS}${FOLLOW_CUT_GLSL}
layout(location = 0) out vec4 outColor;
void main() {
  float fade = vFade;
  if (fade <= 0.0) discard;
${CULL_TEST}
  if (cutAway(vWorld)) {
    if (uCutLo.w <= 0.0) discard;
    fade *= uCutLo.w;
  }
  if (followAway(vWorld)) discard;
  outColor = vec4(uTint, uOpacity * fade);
}
`;

export const LINE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
out vec4 vColor;
out vec3 vWorld;
void main() {
  vColor = aColor;
  vWorld = aPos;
  gl_Position = uViewProj * vec4(aPos - uOrigin, 1.0);
}
`;

export const LINE_FS = `#version 300 es
precision highp float;
in vec4 vColor;
in vec3 vWorld;
uniform vec3  uCameraPos;
uniform float uFadeStart;
uniform float uFadeEnd;
// 0 every triangle, 1 the solid ones only, 2 the see-through ones only (SEE_THROUGH_BELOW).
uniform float uAlphaPass;
${CUT_GLSL}
${LINE_FADE_GLSL}
layout(location = 0) out vec4 outColor;
void main() {
  if (uAlphaPass > 0.5 && (uAlphaPass < 1.5) != (lineBase(vColor.a) >= ${SEE_THROUGH_BELOW})) discard;
  if (cutAway(vWorld)) discard;
  float d = distance(vWorld, uCameraPos);
  // A look line fades out near the camera (lineFade.ts).
  float fade = (1.0 - smoothstep(uFadeStart, uFadeEnd, d)) * (vColor.a < 0.0 ? lineAlpha(vColor.a, d) / max(lineBase(vColor.a), 1e-6) : 1.0);
  if (fade <= 0.001) discard;
  outColor = vec4(vColor.rgb, lineBase(vColor.a) * fade);
}
`;

export const CUBE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;     // unit cube, -0.5 .. 0.5
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 iPos;     // instance centre
layout(location = 3) in vec3 iColor;
layout(location = 4) in vec2 iOrient;  // yaw, pitch (radians)

uniform mat4  uViewProj;
uniform vec3 uOrigin;
uniform float uSize;

out vec3 vNormal;
out vec3 vColor;

void main() {
  float cy = cos(iOrient.x), sy = sin(iOrient.x);
  float cp = cos(iOrient.y), sp = sin(iOrient.y);
  // Yaw about world Y, then pitch about the rotated X.
  mat3 ry = mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy);
  mat3 rx = mat3(1.0, 0.0, 0.0, 0.0, cp, sp, 0.0, -sp, cp);
  mat3 rot = ry * rx;
  vNormal = rot * aNormal;
  vColor = iColor;
  gl_Position = uViewProj * vec4((iPos - uOrigin) + rot * (aPos * uSize), 1.0);
}
`;

/**
 * A raw sample's box by its three sides towards the eye (`SAMPLE_BOX_WGSL` says how they are found): drawn with the
 * indices of the cube's sides whose normal points up its axis, each turned to the eye. `uNearer` is which way the
 * depth goes towards the eye. A light a corner, as each side has corners of its own.
 */
export const SAMPLE_BOX_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 iPos;
layout(location = 3) in vec3 iColor;
layout(location = 4) in vec2 iOrient;

uniform mat4  uViewProj;
uniform vec3 uOrigin;
uniform float uSize;
uniform float uNearer;

out vec3 vColor;

void main() {
  float cy = cos(iOrient.x), sy = sin(iOrient.x);
  float cp = cos(iOrient.y), sp = sin(iOrient.y);
  mat3 ry = mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy);
  mat3 rx = mat3(1.0, 0.0, 0.0, 0.0, cp, sp, 0.0, -sp, cp);
  mat3 rot = ry * rx;
  vec4 c = uViewProj * vec4(iPos - uOrigin, 1.0);
  vec4 x = uViewProj * vec4(rot[0], 0.0);
  vec4 y = uViewProj * vec4(rot[1], 0.0);
  vec4 z = uViewProj * vec4(rot[2], 0.0);
  vec3 yz = cross(y.xyw, z.xyw);
  float d = -dot(x.xyw, yz);
  vec3 eye = vec3(dot(c.xyw, yz), dot(c.xyw, cross(z.xyw, x.xyw)), dot(c.xyw, cross(x.xyw, y.xyw))) * d;
  if (x.w == 0.0 && y.w == 0.0 && z.w == 0.0) eye = vec3(x.z, y.z, z.z) * uNearer;
  vec3 side = mix(vec3(-1.0), vec3(1.0), vec3(greaterThan(eye, vec3(0.0))));
  vec3 n = rot * (aNormal * side);
  float key  = max(0.0, dot(n, normalize(vec3(0.45, 0.8, 0.35))));
  float fill = max(0.0, dot(n, normalize(vec3(-0.5, 0.2, -0.6))));
  vColor = iColor * (0.34 + 0.62 * key + 0.18 * fill);
  gl_Position = uViewProj * vec4((iPos - uOrigin) + rot * (aPos * side * uSize), 1.0);
}
`;

export const SAMPLE_BOX_FS = `#version 300 es
precision highp float;
in vec3 vColor;
layout(location = 0) out vec4 outColor;
void main() { outColor = vec4(vColor, 1.0); }
`;

export const CUBE_FS = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vColor;
layout(location = 0) out vec4 outColor;
void main() {
  vec3 n = normalize(vNormal);
  // Two fixed lights plus ambient: enough to read cube orientation without
  // making the data look like a lit game scene.
  float key  = max(0.0, dot(n, normalize(vec3(0.45, 0.8, 0.35))));
  float fill = max(0.0, dot(n, normalize(vec3(-0.5, 0.2, -0.6))));
  float lum = 0.34 + 0.62 * key + 0.18 * fill;
  outColor = vec4(vColor * lum, 1.0);
}
`;

export const LOOK_VS = `#version 300 es
precision highp float;
layout(location = 0) in float aT;      // 0 at the cube, 1 at the tip
layout(location = 1) in vec3 iPos;
layout(location = 2) in vec3 iColor;
layout(location = 3) in vec2 iOrient;
uniform mat4  uViewProj;
uniform vec3 uOrigin;
uniform float uLength;
out vec4 vColor;
void main() {
  float cy = cos(iOrient.x), sy = sin(iOrient.x);
  float cp = cos(iOrient.y), sp = sin(iOrient.y);
  vec3 dir = vec3(sy * cp, sp, -cy * cp);
  vColor = vec4(mix(vec3(1.0), iColor, 0.35), mix(0.95, 0.0, aT));
  gl_Position = uViewProj * vec4((iPos - uOrigin) + dir * (aT * uLength), 1.0);
}
`;

export const LOOK_FS = `#version 300 es
precision highp float;
in vec4 vColor;
layout(location = 0) out vec4 outColor;
void main() { outColor = vColor; }
`;









/**
 * Line heat's fragment stage: the point splat's, with the across offset - carried
 * in pixels, beside the half-width it is measured against - turned into the 0..1
 * the falloff reads. See LINE_HEAT_VS.
 */
export const LINE_HEAT_FS = (() => {
  let s = HEAT_FS;
  s = swapOnce(s, 'in vec3  vTeamAB;', 'in vec3  vTeamAB;\nin float vWidth;', 'varyings');
  s = swapOnce(s, 'float d = length(vLocal);', 'float d = length(vec2(vLocal.x, vLocal.y / max(vWidth, 1e-6)));', 'fragment distance');
  return s;
})();

/**
 * A tiled terrain's ground (src/world/terrainStream.ts), drawn with MESH_FS:
 * one 32 x 32 grid instanced once per node, its heights read from the node's
 * tile - a layer of 16-bit samples - here, with the outer part of a node's
 * range sliding its odd vertices onto the even ones (src/world/terrainLod.ts).
 * The WebGPU renderer's `vsTerrain` does the same; see it for the why.
 */
export const TERRAIN_VS = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2DArray;
// x, z in cells of the node; 1 for a skirt vertex
layout(location = 0) in vec3 aGrid;
// origin x, origin z, spacing, skirt depth
layout(location = 5) in vec4 aA;
// layer, texel x, texel z, level
layout(location = 6) in vec4 aB;
// height base, height step, morph start, morph end
layout(location = 7) in vec4 aC;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
uniform vec3 uCameraPos;
uniform usampler2DArray uHeights;
uniform usampler2DArray uClasses;
uniform vec4 uPalette[16];
uniform float uSide;
out vec3 vNormal;
out vec3 vWorld;
out vec3 vNear;
out vec3 vColour;
out vec2 vUv;
out vec4 vTile;
out vec4 vBlend;

float terrainH(int layer, ivec2 p) {
  return aC.x + float(texelFetch(uHeights, ivec3(p, layer), 0).r) * aC.y;
}

float terrainBilinear(int layer, vec2 q) {
  vec2 p0 = clamp(floor(q), vec2(0.0), vec2(uSide - 2.0));
  vec2 f = clamp(q - p0, 0.0, 1.0);
  ivec2 i = ivec2(p0);
  float h00 = terrainH(layer, i);
  float h10 = terrainH(layer, i + ivec2(1, 0));
  float h01 = terrainH(layer, i + ivec2(0, 1));
  float h11 = terrainH(layer, i + ivec2(1, 1));
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

void main() {
  int layer = int(aB.x + 0.5);
  vec2 g = aGrid.xy;
  vec2 t0 = aB.yz;
  float h0 = terrainH(layer, ivec2(t0 + g + 0.5));
  vec3 w0 = vec3(aA.x + g.x * aA.z, h0, aA.y + g.y * aA.z);
  float k = clamp((distance(w0, uCameraPos) - aC.z) / max(aC.w - aC.z, 1e-3), 0.0, 1.0);
  vec2 gm = g - fract(g * 0.5) * 2.0 * k;
  vec2 q = t0 + gm;
  float h = terrainBilinear(layer, q);
  float sz = 1.0 + k;
  float hx0 = terrainBilinear(layer, q - vec2(sz, 0.0));
  float hx1 = terrainBilinear(layer, q + vec2(sz, 0.0));
  float hz0 = terrainBilinear(layer, q - vec2(0.0, sz));
  float hz1 = terrainBilinear(layer, q + vec2(0.0, sz));
  vNormal = normalize(vec3(hx0 - hx1, 2.0 * sz * aA.z, hz0 - hz1));
  uint cls = texelFetch(uClasses, ivec3(ivec2(round(q)), layer), 0).r;
  vColour = uPalette[int(min(cls, 15u))].rgb;
  vec3 world = vec3(aA.x + gm.x * aA.z, h, aA.y + gm.y * aA.z);
  vNear = vec3((aA.x - uOrigin.x) + gm.x * aA.z, h - uOrigin.y, (aA.y - uOrigin.z) + gm.y * aA.z);
  if (aGrid.z > 0.5) { world.y -= aA.w; vNear.y -= aA.w; }
  vWorld = world;
  vUv = vec2(-1.0);
  vTile = vec4(0.0);
  vBlend = vec4(0.0);
  gl_Position = uViewProj * vec4(vNear, 1.0);
}
`;

/**
 * A tiled terrain's placed objects: one unit cube instanced per object, each
 * instance three rows of the affine map onto its box (src/world/terrainObjects.ts).
 * Drawn with MESH_FS in the structure passes, and with PEEL_FS (PEEL_BOX_VS)
 * in the depth-peel layers. The WebGPU renderer's `vsBox` does the same.
 */
export const BOX_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aCorner;
layout(location = 1) in vec3 aNormal;
layout(location = 5) in vec4 aR0;
layout(location = 6) in vec4 aR1;
layout(location = 7) in vec4 aR2;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
out vec3 vNormal;
out vec3 vWorld;
out vec3 vNear;
out vec3 vColour;
out vec2 vUv;
out vec4 vTile;
out vec4 vBlend;
void main() {
  vec3 world = vec3(dot(aR0.xyz, aCorner) + aR0.w, dot(aR1.xyz, aCorner) + aR1.w, dot(aR2.xyz, aCorner) + aR2.w);
  vNormal = normalize(vec3(dot(aR0.xyz, aNormal), dot(aR1.xyz, aNormal), dot(aR2.xyz, aNormal)) + vec3(0.0, 1e-6, 0.0));
  vWorld = world;
  vNear = vec3(dot(aR0.xyz, aCorner) + (aR0.w - uOrigin.x), dot(aR1.xyz, aCorner) + (aR1.w - uOrigin.y), dot(aR2.xyz, aCorner) + (aR2.w - uOrigin.z));
  vColour = vec3(0.75);
  vUv = vec2(-1.0);
  vTile = vec4(0.0);
  vBlend = vec4(0.0);
  gl_Position = uViewProj * vec4(vNear, 1.0);
}
`;

export const PEEL_BOX_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aCorner;
layout(location = 5) in vec4 aR0;
layout(location = 6) in vec4 aR1;
layout(location = 7) in vec4 aR2;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
out vec2 vUv;
out vec4 vTile;
out vec4 vBlend;
out vec3 vWorld;
void main() {
  vUv = vec2(-1.0);
  vTile = vec4(0.0);
  vBlend = vec4(0.0);
  vWorld = vec3(dot(aR0.xyz, aCorner) + aR0.w, dot(aR1.xyz, aCorner) + aR1.w, dot(aR2.xyz, aCorner) + aR2.w);
  gl_Position = uViewProj * vec4(vec3(dot(aR0.xyz, aCorner) + (aR0.w - uOrigin.x), dot(aR1.xyz, aCorner) + (aR1.w - uOrigin.y), dot(aR2.xyz, aCorner) + (aR2.w - uOrigin.z)), 1.0);
}
`;

/**
 * A level's plants and placed models (`../plants.ts`): the shape's corner placed by its tree's three affine rows,
 * lit by `MESH_FS`. Its UV and tile as the level mesh's (`MESH_VS`): a level whose shapes have no texture leaves
 * those attributes off, and the renderer sets their constants (-1, 0).
 */
export const PLANT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColour;
layout(location = 3) in vec2 aUv;
${TILE_VS}
layout(location = 5) in vec4 aRow0;
layout(location = 6) in vec4 aRow1;
layout(location = 7) in vec4 aRow2;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
out vec3 vNormal;
out vec3 vWorld;
out vec3 vNear;
out vec3 vColour;
out vec2 vUv;
void main() {
  vec3 world = vec3(dot(aRow0.xyz, aPos) + aRow0.w, dot(aRow1.xyz, aPos) + aRow1.w, dot(aRow2.xyz, aPos) + aRow2.w);
  // Through the same rows and made unit again: exact for a turn and an even size, close for a stretched rock.
  vNormal = normalize(vec3(dot(aRow0.xyz, aNormal), dot(aRow1.xyz, aNormal), dot(aRow2.xyz, aNormal)) + vec3(0.0, 1e-6, 0.0));
  vWorld = world;
  vNear = vec3(dot(aRow0.xyz, aPos) + (aRow0.w - uOrigin.x), dot(aRow1.xyz, aPos) + (aRow1.w - uOrigin.y), dot(aRow2.xyz, aPos) + (aRow2.w - uOrigin.z));
  vColour = aColour;
  vUv = aUv;
  vTile = tileRect(aTile);
  vBlend = vec4(0.0);
  gl_Position = uViewProj * vec4(vNear, 1.0);
}
`;

/** The peeled layers' vertex stage for the kinds drawn as structures (`PEEL_FS`). */
export const PEEL_PLANT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 3) in vec2 aUv;
${TILE_VS}
layout(location = 5) in vec4 aRow0;
layout(location = 6) in vec4 aRow1;
layout(location = 7) in vec4 aRow2;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
out vec2 vUv;
out vec3 vWorld;
void main() {
  vUv = aUv;
  vTile = tileRect(aTile);
  vBlend = vec4(0.0);
  vWorld = vec3(dot(aRow0.xyz, aPos) + aRow0.w, dot(aRow1.xyz, aPos) + aRow1.w, dot(aRow2.xyz, aPos) + aRow2.w);
  gl_Position = uViewProj * vec4(vec3(dot(aRow0.xyz, aPos) + (aRow0.w - uOrigin.x), dot(aRow1.xyz, aPos) + (aRow1.w - uOrigin.y), dot(aRow2.xyz, aPos) + (aRow2.w - uOrigin.z)), 1.0);
}
`;
