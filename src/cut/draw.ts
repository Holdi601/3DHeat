/**
 * The cut as the renderers take it: one set of numbers for the level and one for everything recorded on it (heat,
 * units, trails, shots, marks), each a box in the world and a slab along a direction on the ground. They are the last
 * lanes of the uniforms every pass has already, so moving the cut moves numbers and rebuilds nothing.
 *
 * Whoever cuts - the viewer's band, the storey followed, the match's open roofs, the caster's camera - says it here,
 * and nothing else in the program clips the world by height.
 */

import type { SliceSettings } from '../state/store';
import { anyCut, boxFrom, sideFrom } from './side';

/** Lanes of one side of the cut: low xyz, what is left outside; high xyz, 1 with a slab (-1: a line where it goes through walls, 2: both); the slab's direction on the ground, from, to. */
export const CUT_LANES = 12;
/** Past any world. */
export const FAR = 1e20;

export interface CutDraw {
  /** What the level's passes take (`CUT_LANES`); null: the whole level stays. */
  level: Float32Array | null;
  /** What everything recorded takes; null: all of it stays. */
  data: Float32Array | null;
}

/** Whether a slice cuts anything by hand; else only the roofs are open. */
export { anyCut };

/** The colour of the line where the viewer's cut goes through a wall: the cut bar's amber. */
export const CUT_LINE = ['1.0', '0.83', '0.35'];
/** How much of it: a map full of crates and railings has a line at every one, and the heat has to stand out from them. */
export const CUT_LINE_SHARE = '0.65';

/** The lanes of nothing cut. */
export const NO_CUT = lanes({});

export interface CutBox {
  minX?: number;
  maxX?: number;
  minY?: number;
  maxY?: number;
  minZ?: number;
  maxZ?: number;
  /** What is left of what lies outside, 0..1. */
  outside?: number;
}

export function lanes(b: CutBox): Float32Array {
  return Float32Array.of(b.minX ?? -FAR, b.minY ?? -FAR, b.minZ ?? -FAR, b.outside ?? 0, b.maxX ?? FAR, b.maxY ?? FAR, b.maxZ ?? FAR, 0, 0, 0, 0, 0);
}

/** The lanes seen from an origin: for a pass that draws relative to the camera's. */
export function cutFrom(c: Float32Array | null | undefined, o: ArrayLike<number>, out: Float32Array, at = 0): void {
  out.set(c ?? NO_CUT, at);
  if (!c) return;
  for (let k = 0; k < 3; k++) {
    out[at + k] -= o[k];
    out[at + 4 + k] -= o[k];
  }
  const s = o[0] * c[8] + o[2] * c[9];
  out[at + 10] -= s;
  out[at + 11] -= s;
}

/** Whether a place is inside a side of the cut: the same test the shaders make (`CUT_WGSL`). */
export function insideCut(c: Float32Array | null | undefined, x: number, y: number, z: number): boolean {
  if (!c) return true;
  if (x < c[0] || y < c[1] || z < c[2] || x > c[4] || y > c[5] || z > c[6]) return false;
  if (c[7] < 0.5) return true;
  const s = x * c[8] + z * c[9];
  return s >= c[10] && s <= c[11];
}

/** What a cut from elsewhere (a session, a saved view) says of the parts a slice from before 2026-12-21 does not have. */
export function cutParts(v: unknown): Pick<SliceSettings, 'clipLevel' | 'mapTop' | 'under' | 'side' | 'box'> {
  const o = (v ?? {}) as { clipLevel?: unknown; mapTop?: unknown; under?: unknown; side?: unknown; box?: unknown };
  return {
    clipLevel: typeof o.clipLevel === 'boolean' ? o.clipLevel : undefined,
    mapTop: o.mapTop === null || (typeof o.mapTop === 'number' && Number.isFinite(o.mapTop)) ? o.mapTop : undefined,
    under: o.under === true ? true : undefined,
    side: sideFrom(o.side),
    box: boxFrom(o.box),
  };
}

export type CutSettings = Pick<SliceSettings, 'enabled' | 'axis' | 'center' | 'thickness' | 'outsideOpacity' | 'clipHeat'> &
  Partial<Pick<SliceSettings, 'clipLevel' | 'mapTop' | 'under' | 'side' | 'box'>>;

/**
 * The cut to draw: the viewer's own when there is one, else the level's alone at `roof` (a world height: the open
 * roofs, the caster's camera), else none. `underTop`: where the level is cut for what lies under ground, null while
 * that is not known; which rows and people lie there is a filter's work (`under.ts`), so the data is cut there too.
 */
export function cutDrawFor(sl: CutSettings, roof: number | null, underTop: number | null = null): CutDraw | null {
  const up = upright(sl, roof, underTop);
  if (!sl.side && !sl.box) return up;
  // The height is the band's, or every height; the roofs stay open.
  const outside = Math.max(0, Math.min(1, sl.outsideOpacity));
  return {
    level: (sl.clipLevel ?? true) ? aside((up?.level ?? lanes({ outside })).slice(), sl, true) : (up?.level ?? null),
    data: sl.clipHeat ? aside((up?.data ?? lanes({})).slice(), sl, false) : null,
  };
}

/** The side cut and the box beside a cut by height; `line`: where they go through walls is drawn. */
function aside(c: Float32Array, sl: CutSettings, line: boolean): Float32Array {
  const { side, box } = sl;
  if (box) {
    c[0] = Math.max(c[0], box.minX);
    c[4] = Math.min(c[4], box.maxX);
    c[2] = Math.max(c[2], box.minZ);
    c[6] = Math.min(c[6], box.maxZ);
  }
  if (side) {
    c[8] = side.x;
    c[9] = side.z;
    c[10] = side.from;
    c[11] = side.deep ? side.from + side.deep : FAR;
  }
  c[7] = side ? (line ? 2 : 1) : line ? -1 : 0;
  return c;
}

function upright(sl: CutSettings, roof: number | null, underTop: number | null): CutDraw | null {
  if (sl.enabled && sl.under) {
    if (underTop === null) return null;
    return { level: (sl.clipLevel ?? true) ? lanes({ maxY: underTop }) : null, data: sl.clipHeat ? lanes({ maxY: underTop }) : null };
  }
  if (sl.enabled) {
    const lo = sl.center - sl.thickness * 0.5;
    const hi = sl.center + sl.thickness * 0.5;
    const side = (top: number, left: number): Float32Array =>
      sl.axis === 'x' ? lanes({ minX: lo, maxX: hi, outside: left }) : sl.axis === 'z' ? lanes({ minZ: lo, maxZ: hi, outside: left }) : lanes({ minY: lo, maxY: top, outside: left });
    const map = sl.clipLevel ?? true;
    // The cut bar's says where it goes; today's slab is as it was.
    const lined = (c: Float32Array) => (sl.axis === 'y' && sl.mapTop !== undefined && (c[7] = -1), c);
    if (!map && !sl.clipHeat) return null;
    const outside = Math.max(0, Math.min(1, sl.outsideOpacity));
    return {
      // A storey's data reaches up to the next floor, its map only to under the ceiling, or the rooms stay hidden.
      level: map ? lined(side(sl.axis === 'y' && sl.mapTop != null ? Math.min(hi, sl.mapTop) : hi, outside)) : null,
      // Today's panel leaves a trace of the heat too; the cut bar's says for itself what the map does, and the data is gone.
      data: sl.clipHeat ? side(hi, sl.mapTop === undefined ? outside : 0) : null,
    };
  }
  if (roof === null || !Number.isFinite(roof)) return null;
  return { level: lanes({ maxY: roof }), data: null };
}

/** The side of a cut that leaves nothing outside; null: none, or one that leaves a trace (today's slab at so many per cent). */
export function hardCut(c: Float32Array | null | undefined): Float32Array | null {
  return c && c[3] <= 0 ? c : null;
}

/** The same cut with nothing left outside: for depth, where a trace of a wall must not hide what stands behind it. */
export function solidCut(c: Float32Array | null | undefined): Float32Array | null {
  if (!c) return null;
  if (c[3] <= 0) return c;
  let s = solid.get(c);
  if (!s) solid.set(c, ((s = c.slice()), (s[3] = 0), s));
  return s;
}
const solid = new WeakMap<Float32Array, Float32Array>();

/**
 * What a trace of a solid wall leaves of this pixel, `left` being its share: how bright it is drawn, 0 for not at all.
 * Of each two by two pixels as many as the share needs, evenly spread and a little dimmed to make it exact, the same
 * ones for everything behind it: a calm grey, where scattered pixels flicker. Blended, a building's inner walls and
 * roofs - dozens behind one another - add up to a solid one again, and what a pass draws unblended is not faded at all.
 */
export const TRACE_WGSL = /* wgsl */ `
fn traceLight(pixel : vec2<f32>, left : f32) -> f32 {
  let q = vec2<u32>(pixel) & vec2<u32>(1u);
  let n = ceil(left * 4.0 - 0.001);
  return select(0.0, min(1.0, left * 4.0 / max(n, 1.0)), f32(2u * (q.x ^ q.y) + q.y) < n);
}
`;
export const TRACE_GLSL = /* glsl */ `
float traceLight(vec2 pixel, float left) {
  uvec2 q = uvec2(pixel) & uvec2(1u);
  float n = ceil(left * 4.0 - 0.001);
  return float(2u * (q.x ^ q.y) + q.y) < n ? min(1.0, left * 4.0 / max(n, 1.0)) : 0.0;
}
`;

/** The cut as a part of a key: what changes when the picture has to be made anew for it. */
export function cutKey(c: Float32Array | null | undefined): string {
  return c ? Array.from(c).join(',') : '';
}

/**
 * The test in the shaders. `lo`, `hi` and `slab` are where the uniforms of the pass hold the lanes.
 * With nothing cut the lanes are `NO_CUT`, and every test passes.
 */
export const cutWgsl = (lo: string, hi: string, slab: string): string => /* wgsl */ `
fn cutAway(p : vec3<f32>) -> bool {
  if (any(p < ${lo}.xyz) || any(p > ${hi}.xyz)) { return true; }
  if (${hi}.w < 0.5) { return false; }
  let s = dot(p.xz, ${slab}.xy);
  return s < ${slab}.z || s > ${slab}.w;
}
`;

export const CUT_GLSL = /* glsl */ `
uniform vec4 uCutLo;    // low xyz, what is left outside
uniform vec4 uCutHi;    // high xyz, 1 with a slab
uniform vec4 uCutSlab;  // direction on the ground, from, to
bool cutAway(vec3 p) {
  // A program nobody told of a cut has zeros here: nothing cut.
  if (uCutHi.x <= uCutLo.x) return false;
  if (any(lessThan(p, uCutLo.xyz)) || any(greaterThan(p, uCutHi.xyz))) return true;
  if (uCutHi.w < 0.5) return false;
  float s = dot(p.xz, uCutSlab.xy);
  return s < uCutSlab.z || s > uCutSlab.w;
}
`;
