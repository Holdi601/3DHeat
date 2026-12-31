/**
 * The follow cut: while the camera follows a unit, the level between the camera and the unit is not drawn, so a wall,
 * a ceiling or a door frame behind the follow camera never hides who it follows (a person indoors in a replay, the
 * camera four metres behind them and the wall in between). Every game, every backend and the native viewport alike.
 *
 * The cut is a cone from the camera to a point just in front of the unit: four numbers, the cone's far end and its
 * radius there. The level's fragment shaders test each fragment against it (`FOLLOW_CUT_GLSL`, `followCutWgsl`) and
 * drop what lies inside, with a thin darkened rim where it goes through a surface. Nothing is worked out per vertex or
 * read back, and the numbers are written into a buffer kept for the purpose: the cost is a few multiplies in the
 * fragment stage of the level, and nothing at all while nobody is followed (a zero radius, which every program not
 * told of the cut has too).
 *
 * A cone with its tip at the camera is one circle of the same size on the screen wherever the surface lies along the
 * way, so a wall right at the camera opens no wider in the picture than one by the unit. It ends short of the unit:
 * the floor it stands on and the wall behind it stay.
 */

/** The cone's radius at the unit, as a share of the camera's distance to it: a circle of about 9 degrees about it. */
export const FOLLOW_CUT_SHARE = 0.16;
/** Never narrower at the unit than this many metres (times the size its figure is drawn): a person's shoulders and head. */
export const FOLLOW_CUT_MIN_M = 0.75;
/** The cone ends this many metres (times the figure's size) in front of the unit, and at most this share of the way. */
export const FOLLOW_CUT_SHORT_M = 0.6;
export const FOLLOW_CUT_SHORT_MAX = 0.4;
/** Aimed at the unit's chest, not its feet, metres (times its size) above where it stands. */
export const FOLLOW_CUT_AIM_UP_M = 0.9;
/** Nor wider there than this many metres (times that size), or this many times the unit's own reach: from far off the share alone would open half a wood. */
export const FOLLOW_CUT_MAX_M = 2;
export const FOLLOW_CUT_MAX_REACH = 1.2;
/** The cut stays this far above the ground the unit stands on, metres (times its size): from far off its circle is wider than a person is tall. */
export const FOLLOW_CUT_FLOOR_M = 0.1;
/** The rim, in pixels: how wide the darkened line where the cut goes through a surface is. */
export const FOLLOW_CUT_RIM_PX = 1.5;
/** How dark that rim is at its darkest: a share of the surface's colour taken away. */
export const FOLLOW_CUT_RIM_SHADE = 0.45;

/** Lanes of the cut: its far end x, y, z and its radius there; a radius of 0 cuts nothing. */
export const FOLLOW_CUT_LANES = 4;
/** The lanes of nothing cut. */
export const NO_FOLLOW_CUT = new Float32Array(FOLLOW_CUT_LANES);

/**
 * The cut for a camera at `eye` following a unit standing at `unit` (both in the level's space), its figure drawn
 * `size` times true size, `units` data units a metre, `clear` the unit's own reach in data units (0: a person's), `up` the sign of up along y in that space (-1 in a view mirrored
 * upside down); written into `out`, which is returned. Null when the camera is on the unit (a cockpit) or nothing is
 * finite.
 */
export function followCutFor(eye: ArrayLike<number>, unit: ArrayLike<number>, size: number, units: number, out: Float32Array, up = 1, clear = 0): Float32Array | null {
  const s = (Number.isFinite(size) && size > 0 ? size : 1) * (Number.isFinite(units) && units > 0 ? units : 1);
  const ax = unit[0] - eye[0];
  const az = unit[2] - eye[2];
  const flat = Math.hypot(ax, az);
  const sign = up < 0 ? -1 : 1;
  let ay = unit[1] + sign * FOLLOW_CUT_AIM_UP_M * s - eye[1];
  let d = Math.hypot(flat, ay);
  if (!Number.isFinite(d) || d < FOLLOW_CUT_SHORT_M * s) return null;
  const most = Math.max(FOLLOW_CUT_MAX_M * s, FOLLOW_CUT_MAX_REACH * clear);
  const wide = (far: number) => Math.max(Math.min(FOLLOW_CUT_SHARE * far, most), FOLLOW_CUT_MIN_M * s);
  // A circle wider than the unit's chest is high would open the ground before its feet (a hero seen from 20 m stood
  // on a black hole): it is raised then until it rests on the ground, all along the way.
  if (sign * (eye[1] - unit[1]) > FOLLOW_CUT_FLOOR_M * s) {
    const rest = (wide(d) * flat) / d + FOLLOW_CUT_FLOOR_M * s;
    if (rest > FOLLOW_CUT_AIM_UP_M * s) {
      ay = unit[1] + sign * rest - eye[1];
      d = Math.hypot(flat, ay);
    }
  }
  const end = 1 - Math.min(FOLLOW_CUT_SHORT_MAX, (FOLLOW_CUT_SHORT_M * s) / d);
  const r = wide(d) * end;
  out[0] = eye[0] + ax * end;
  out[1] = eye[1] + ay * end;
  out[2] = eye[2] + az * end;
  out[3] = r;
  return out;
}

/**
 * The frame's follow cut, the engine's choice of it: `size` the size of the unit followed (data units a metre times
 * the size its figure is drawn), 0 while nobody is followed; none in a parallel view, whose rays do not meet at an
 * eye. Written into `out`.
 */
export function frameFollowCut(size: number, parallel: boolean, eye: ArrayLike<number>, unit: ArrayLike<number>, up: number, out: Float32Array, clear = 0): Float32Array | null {
  if (!(size > 0) || parallel) return null;
  return followCutFor(eye, unit, size, 1, out, up, clear);
}

/**
 * Other figures in the way: the people (and vehicles) standing between the follow camera and who it follows are cut
 * like the level, for the view only (counts, labels and picking stay as they are). Their own cone ends short of the
 * unit followed by the unit's own size, so the unit's figure is never touched: half a metre for a person, a vehicle's
 * half length for the others (metres at true size, times the size its figure is drawn).
 */
export const FIGURE_CUT_CLEAR_M: Record<string, number> = { person: 0.5, weapon: 1, ground: 5, heli: 10, jet: 12, sea: 80 };
/** Past the unit's own size, a little more: a rifle held out, a turret turned. */
export const FIGURE_CUT_MARGIN_M = 0.3;

/**
 * The figures' cut for a camera at `eye` following a unit at `unit` (feet, the level's space): the same cone as the
 * level's (`followCutFor`), ending `clear` data units short of the unit's chest (its size: `FIGURE_CUT_CLEAR_M` times
 * units a metre times its drawn size), into `out`. Null where that leaves nothing (the camera inside that reach).
 */
export function figureCutFor(eye: ArrayLike<number>, unit: ArrayLike<number>, size: number, clear: number, out: Float32Array, up = 1): Float32Array | null {
  const s = Number.isFinite(size) && size > 0 ? size : 1;
  const ax = unit[0] - eye[0];
  const ay = unit[1] + (up < 0 ? -1 : 1) * FOLLOW_CUT_AIM_UP_M * s - eye[1];
  const az = unit[2] - eye[2];
  const d = Math.hypot(ax, ay, az);
  const reach = Math.max(0, clear) + FIGURE_CUT_MARGIN_M * s;
  if (!Number.isFinite(d) || d <= reach + 0.1 * s) return null;
  const end = 1 - reach / d;
  const r = Math.max(FOLLOW_CUT_SHARE * d, FOLLOW_CUT_MIN_M * s) * end;
  out[0] = eye[0] + ax * end;
  out[1] = eye[1] + ay * end;
  out[2] = eye[2] + az * end;
  out[3] = r;
  return out;
}

/** The figures' cut moved to a view relative to `origin` (`FrameParams.viewProjRel`), into `out`; none stays none. */
export function relativeCut(cut: ArrayLike<number> | null | undefined, origin: ArrayLike<number>, out: Float32Array): Float32Array {
  if (!cut || !(cut[3] > 0)) {
    out.fill(0);
    return out;
  }
  out[0] = cut[0] - origin[0];
  out[1] = cut[1] - origin[1];
  out[2] = cut[2] - origin[2];
  out[3] = cut[3];
  return out;
}

/** What the gap is past either end of the cone, or with nothing cut: far out of any rim. */
const NONE_GAP = '1e20';

/**
 * How far a place is out from the side of the cut, across its axis, in the level's units: the same number the shaders
 * work out (`followGap`). Below 0 it is cut away; Infinity past either end of the cone, or with nothing cut.
 */
export function followCutGap(cut: ArrayLike<number> | null | undefined, eye: ArrayLike<number>, x: number, y: number, z: number): number {
  if (!cut || !(cut[3] > 0)) return Infinity;
  const dx = cut[0] - eye[0], dy = cut[1] - eye[1], dz = cut[2] - eye[2];
  const qx = x - eye[0], qy = y - eye[1], qz = z - eye[2];
  const t = (qx * dx + qy * dy + qz * dz) / Math.max(dx * dx + dy * dy + dz * dz, 1e-20);
  if (t <= 0 || t >= 1) return Infinity;
  return Math.hypot(qx - dx * t, qy - dy * t, qz - dz * t) - cut[3] * t;
}

/** Whether a place is cut away (`followCutGap`). */
export function followCutAway(cut: ArrayLike<number> | null | undefined, eye: ArrayLike<number>, x: number, y: number, z: number): boolean {
  return followCutGap(cut, eye, x, y, z) < 0;
}

/**
 * The test as WGSL. `cut` and `eye` name the uniforms holding the cut's lanes and the camera's position.
 * `followGap`: how far a place is out from the cone's side, across the axis (below 0: cut away; 1e20: past
 * either end, or nothing cut). `followEdge`: 1 on the side of the cone, falling to 0 `FOLLOW_CUT_RIM_PX` pixels out,
 * `span` being what a pixel spans there; for the rim.
 */
export const followCutWgsl = (cut: string, eye: string): string => /* wgsl */ `
fn followGap(p : vec3<f32>) -> f32 {
  if (${cut}.w <= 0.0) { return ${NONE_GAP}; }
  let d = ${cut}.xyz - ${eye}.xyz;
  let q = p - ${eye}.xyz;
  let t = dot(q, d) / max(dot(d, d), 1e-20);
  if (t <= 0.0 || t >= 1.0) { return ${NONE_GAP}; }
  return length(q - d * t) - ${cut}.w * t;
}
fn followAway(p : vec3<f32>) -> bool { return followGap(p) < 0.0; }
fn followEdge(p : vec3<f32>, span : f32) -> f32 {
  let g = followGap(p);
  return select(1.0 - smoothstep(0.0, ${FOLLOW_CUT_RIM_PX.toFixed(1)}, g / max(span, 1e-9)), 0.0, g < 0.0);
}
`;

/** The test as GLSL: `uFollowCut` holds the lanes, `uCameraPos` the camera's position (every level program has it). */
export const FOLLOW_CUT_GLSL = /* glsl */ `
uniform vec4 uFollowCut;  // the follow cut (followCut.ts): its far end xyz, its radius there; 0: none
float followGap(vec3 p) {
  if (uFollowCut.w <= 0.0) return ${NONE_GAP};
  vec3 d = uFollowCut.xyz - uCameraPos;
  vec3 q = p - uCameraPos;
  float t = dot(q, d) / max(dot(d, d), 1e-20);
  if (t <= 0.0 || t >= 1.0) return ${NONE_GAP};
  return length(q - d * t) - uFollowCut.w * t;
}
bool followAway(vec3 p) { return followGap(p) < 0.0; }
float followEdge(vec3 p, float span) {
  float g = followGap(p);
  return g < 0.0 ? 0.0 : 1.0 - smoothstep(0.0, ${FOLLOW_CUT_RIM_PX.toFixed(1)}, g / max(span, 1e-9));
}
`;
