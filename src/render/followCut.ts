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
 * A parallel view has a tube instead of the cone. How wide the opening is the viewer chooses
 * (`replayStore.seeThrough`): by itself (what the unit needs, below), a share of the picture's height, or 0: none.
 *
 * A cone with its tip at the camera is one circle of the same size on the screen wherever the surface lies along the
 * way, so a wall right at the camera opens no wider in the picture than one by the unit. It ends at the unit: the wall
 * behind it stays, and so does the floor it stands on (`keepGround`).
 */

/** The cone's radius at the unit, as a share of the camera's distance to it: a circle of about 9 degrees about it. */
export const FOLLOW_CUT_SHARE = 0.16;
/** Never narrower at the unit than this many metres (times the size its figure is drawn): a person's shoulders and head. */
export const FOLLOW_CUT_MIN_M = 0.75;
/** The cone ends this many metres (times the figure's size) in front of the unit's middle, and at most this share of the way; from above further down, to the far end of a vehicle and into the bush someone stands in. */
export const FOLLOW_CUT_SHORT_M = 0.35;
export const FOLLOW_CUT_SHORT_MAX = 0.4;
/** At least this many times the unit's own half size: a tank or a plane is seen whole between trees, not its middle alone. */
export const FOLLOW_CUT_ROOM = 1.2;
/** Nor wider there than this many metres (times its size), or that room: from far off the share alone would open half a wood. */
export const FOLLOW_CUT_MAX_M = 2;
/** Never wider than this share of half the picture's height: close up the opening stays inside the picture, the level round it. */
export const FOLLOW_CUT_WIDEST = 0.8;
/** A parallel view's opening, as a share of half its height: as big on the screen as the cone's. */
export const FOLLOW_CUT_PARALLEL_SHARE = 0.28;
/** Aimed at the unit's chest, not its feet, metres (times its size) above where it stands. */
export const FOLLOW_CUT_AIM_UP_M = 0.9;
/** The rim, in pixels: how wide the darkened line where the cut goes through a surface is. */
export const FOLLOW_CUT_RIM_PX = 1.5;
/** How dark that rim is at its darkest: a share of the surface's colour taken away. */
export const FOLLOW_CUT_RIM_SHADE = 0.45;

/** How far over the ground at the unit the cut keeps, metres (times its size): the grass and the bumps it stands on. */
export const FOLLOW_CUT_GROUND_M = 0.3;
/** Under a big unit more, this share of its half size: the bumps under a tank are its own size. */
export const FOLLOW_CUT_GROUND_SHARE = 0.15;
/** How steep the ground round the unit is taken to rise: 4 m in 10, so a slope of up to 28 % stays whole in every direction. */
export const FOLLOW_CUT_RISE = 0.4;

/**
 * Lanes of the cut: its far end x, y, z and its radius there (0 cuts nothing, below 0 it is as wide all the way: a
 * parallel view's); then what of it stays, the ground in front of the unit (`keepGround`).
 */
export const FOLLOW_CUT_LANES = 8;
/** The figures' cut has the first four alone. */
export const FIGURE_CUT_LANES = 4;
/** The lanes of nothing cut. */
export const NO_FOLLOW_CUT = new Float32Array(FOLLOW_CUT_LANES);
export const NO_FIGURE_CUT = new Float32Array(FIGURE_CUT_LANES);

/**
 * The cut for a camera at `eye` following a unit standing at `unit` (both in the level's space), its figure drawn
 * `size` times true size, `units` data units a metre, `up` the sign of up along y in that space (-1 in a view mirrored
 * upside down); `reach` the unit's half size in data units as drawn, `half` the tangent of half the picture's angle up
 * (0: not known); written into `out`, which is returned. Null when the camera is on the unit (a cockpit) or nothing is
 * finite. `share`: the opening's width as a share of the picture's height, the same from every distance; null: by itself.
 */
export function followCutFor(eye: ArrayLike<number>, unit: ArrayLike<number>, size: number, units: number, out: Float32Array, up = 1, reach = 0, half = 0, share: number | null = null): Float32Array | null {
  const s = (Number.isFinite(size) && size > 0 ? size : 1) * (Number.isFinite(units) && units > 0 ? units : 1);
  const w = up < 0 ? -1 : 1;
  const ax = unit[0] - eye[0];
  const ay = unit[1] + w * FOLLOW_CUT_AIM_UP_M * s - eye[1];
  const az = unit[2] - eye[2];
  const d = Math.hypot(ax, ay, az);
  if (!Number.isFinite(d) || d < FOLLOW_CUT_SHORT_M * s) return null;
  const end = cutEnd(d, w * (unit[1] - eye[1]), s, reach);
  const r = (share !== null && half > 0 ? share * half * d : ownRadius(d, s, reach, half)) * end;
  out[0] = eye[0] + ax * end;
  out[1] = eye[1] + ay * end;
  out[2] = eye[2] + az * end;
  out[3] = r;
  if (out.length >= FOLLOW_CUT_LANES) keepGround(eye, unit, s, up, out, reach);
  return out;
}

/** The opening's half width at the unit: `share` of the view, but what the unit needs, and no more than that from far off. */
function opening(share: number, s: number, reach: number): number {
  const need = Math.max(FOLLOW_CUT_MIN_M * s, FOLLOW_CUT_ROOM * reach);
  return Math.max(need, Math.min(share, FOLLOW_CUT_MAX_M * s));
}

/** The radius at the unit, `d` away, that the opening of a perspective view has by itself. */
function ownRadius(d: number, s: number, reach: number, half: number): number {
  const widest = half > 0 ? FOLLOW_CUT_WIDEST * half * d : Infinity;
  return Math.min(widest, opening(FOLLOW_CUT_SHARE * d, s, reach));
}

/** The same of a parallel view, half its height being `half`. */
const ownParallelRadius = (s: number, reach: number, half: number): number => Math.min(FOLLOW_CUT_WIDEST * half, opening(FOLLOW_CUT_PARALLEL_SHARE * half, s, reach));

/**
 * The opening's width as a share of the picture's height, as it is by itself (`frameFollowCut`'s arguments): where the
 * viewer's own size starts from. The nominal one where the picture's angle is not known.
 */
export function ownOpening(size: number, parallel: boolean, eye: ArrayLike<number>, unit: ArrayLike<number>, up: number, reach: number, half: number): number {
  if (!(half > 0)) return FOLLOW_CUT_PARALLEL_SHARE;
  if (parallel) return ownParallelRadius(size, reach, half) / half;
  const d = Math.hypot(unit[0] - eye[0], unit[1] + (up < 0 ? -1 : 1) * FOLLOW_CUT_AIM_UP_M * size - eye[1], unit[2] - eye[2]);
  return d > 0 && Number.isFinite(d) ? ownRadius(d, size, reach, half) / (half * d) : FOLLOW_CUT_PARALLEL_SHARE;
}

/** The widest the viewer can choose: the circle's width as a share of the picture's height, as the opening by itself stops at. */
export const SEE_THROUGH_MAX = FOLLOW_CUT_WIDEST;
/** How fast a new size is taken up: this much of the way is left after as many milliseconds. */
const GLIDE_MS = 45;
/** This near to the size wanted (a share of the picture's height: a pixel in a thousand high picture) it is there. */
const GLIDE_THERE = 0.001;

/** The opening on its way from one size to the next, so a notch of the wheel is no jump. Null is the size by itself. */
export class OpeningGlide {
  private goal: number | null | undefined = undefined;
  private shown = 0;
  private at = 0;
  /** Still on its way: another frame is needed. */
  moving = false;

  /** Nobody followed: the next one starts with the size wanted. */
  rest(): void {
    this.goal = undefined;
    this.moving = false;
  }

  /** The size to draw at `now` (ms): `goal` the one wanted, `own` what the opening has by itself this frame. */
  step(goal: number | null, own: number, now: number): number | null {
    if (goal !== this.goal) {
      if (this.goal !== undefined && !this.moving) {
        this.shown = this.goal ?? own;
        this.at = now - 1000 / 60;
        this.moving = true;
      }
      this.goal = goal;
    }
    if (!this.moving) return goal;
    const to = goal ?? own;
    this.shown = to + (this.shown - to) * Math.exp(-Math.min(50, Math.max(0, now - this.at)) / GLIDE_MS);
    this.at = now;
    if (Math.abs(this.shown - to) >= GLIDE_THERE) return this.shown;
    this.moving = false;
    return goal;
  }
}

/**
 * Where the cut ends, as a share of the way to the unit: just short of its middle seen from its own height; seen from
 * above (`v` below 0: how high the unit is over the eye) as much further as its far end lies behind its middle then.
 */
function cutEnd(d: number, v: number, s: number, reach: number): number {
  const down = v < 0 ? Math.min(1, -v / d) : 0;
  return 1 - Math.min(FOLLOW_CUT_SHORT_MAX, (FOLLOW_CUT_SHORT_M * s - Math.max(reach, FOLLOW_CUT_MIN_M * s) * down) / d);
}

/**
 * The ground that stays, into lanes 4 to 7: what lies under the line of sight to the unit hides nothing of it, and
 * without this the wide opening round a tank tore a hole in the ground it drives on, or in the hillside beside it.
 * The numbers of a height over the ground at the unit, under which nothing is cut, as the ground may rise:
 * past its sides and behind it by `FOLLOW_CUT_RISE`; toward the camera as much too, but never into the line of sight to
 * its feet (seen from under it, a storey above, that line goes down: the floor between is cut). Round its feet a little
 * more stays, the grass and the bumps; to its sides the rise starts where it passes that, so the bush in front of a
 * tank's side is no hillside. Lanes: how far the unit is ahead on the ground (below 0 where up is down), the height of
 * its feet over the eye, that little more, and 0.
 */
function keepGround(eye: ArrayLike<number>, unit: ArrayLike<number>, s: number, up: number, out: Float32Array, reach: number): void {
  const w = up < 0 ? -1 : 1;
  out[4] = w * Math.max(Math.hypot(unit[0] - eye[0], unit[2] - eye[2]), 1e-6);
  out[5] = w * (unit[1] - eye[1]);
  out[6] = Math.max(FOLLOW_CUT_GROUND_M * s, FOLLOW_CUT_GROUND_SHARE * reach);
  out[7] = 0;
}

/**
 * The cut of a parallel view, whose rays do not meet at an eye: a tube along the view, from anywhere over the unit (a
 * tree may stand higher than the camera is put) to just short of it. `halfHeight`: half the picture's height, data
 * units. The camera looks at the unit itself, so the tube goes through `eye` and `unit`.
 */
export function parallelCutFor(eye: ArrayLike<number>, unit: ArrayLike<number>, size: number, out: Float32Array, reach: number, halfHeight: number, up = 1, share: number | null = null): Float32Array | null {
  const ax = unit[0] - eye[0];
  const ay = unit[1] - eye[1];
  const az = unit[2] - eye[2];
  const d = Math.hypot(ax, ay, az);
  if (!Number.isFinite(d) || !(halfHeight > 0) || !(d > 0)) return null;
  const end = cutEnd(d, (up < 0 ? -1 : 1) * ay, size, reach);
  out[0] = eye[0] + ax * end;
  out[1] = eye[1] + ay * end;
  out[2] = eye[2] + az * end;
  out[3] = -(share !== null ? share * halfHeight : ownParallelRadius(size, reach, halfHeight));
  if (out.length >= FOLLOW_CUT_LANES) keepGround(eye, unit, size, up, out, reach);
  return out;
}

/**
 * The frame's follow cut, the engine's choice of it: `size` the size of the unit followed (data units a metre times
 * the size its figure is drawn), 0 while nobody is followed; `share` the opening's size as the viewer set it (`followCutFor`; 0: the level whole); `reach` its half size
 * as drawn, data units; `half` the tangent of half the picture's angle up, or in a parallel view half its height in
 * data units. Written into `out`.
 */
export function frameFollowCut(size: number, parallel: boolean, eye: ArrayLike<number>, unit: ArrayLike<number>, up: number, out: Float32Array, reach = 0, half = 0, share: number | null = null): Float32Array | null {
  if (!(size > 0) || share === 0) return null;
  return parallel ? parallelCutFor(eye, unit, size, out, reach, half, up, share) : followCutFor(eye, unit, size, 1, out, up, reach, half, share);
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
 * `half` and `share` as the level's, whose circle it keeps to when the viewer sets one.
 */
export function figureCutFor(eye: ArrayLike<number>, unit: ArrayLike<number>, size: number, clear: number, out: Float32Array, up = 1, half = 0, share: number | null = null): Float32Array | null {
  if (share === 0) return null;
  const s = Number.isFinite(size) && size > 0 ? size : 1;
  const ax = unit[0] - eye[0];
  const ay = unit[1] + (up < 0 ? -1 : 1) * FOLLOW_CUT_AIM_UP_M * s - eye[1];
  const az = unit[2] - eye[2];
  const d = Math.hypot(ax, ay, az);
  const reach = Math.max(0, clear) + FIGURE_CUT_MARGIN_M * s;
  if (!Number.isFinite(d) || d <= reach + 0.1 * s) return null;
  const end = 1 - reach / d;
  const r = (share !== null && half > 0 ? share * half * d : Math.max(FOLLOW_CUT_SHARE * d, FOLLOW_CUT_MIN_M * s)) * end;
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
  if (!cut || !cut[3]) return Infinity;
  const dx = cut[0] - eye[0], dy = cut[1] - eye[1], dz = cut[2] - eye[2];
  const qx = x - eye[0], qy = y - eye[1], qz = z - eye[2];
  const t = (qx * dx + qy * dy + qz * dz) / Math.max(dx * dx + dy * dy + dz * dz, 1e-20);
  if ((t <= 0 && cut[3] > 0) || t >= 1) return Infinity;
  const side = Math.hypot(qx - dx * t, qy - dy * t, qz - dz * t) - (cut[3] > 0 ? cut[3] * t : -cut[3]);
  if (!cut[4]) return side;
  const len = Math.hypot(dx, dz);
  const ux = len > 1e-6 ? dx / len : 1;
  const uz = len > 1e-6 ? dz / len : 0;
  const ahead = qx * ux + qz * uz;
  const aside = Math.abs(qx * uz - qz * ux);
  const h = Math.abs(cut[4]);
  const toward = Math.min(FOLLOW_CUT_RISE, -cut[5] / h) * Math.max(0, h - ahead);
  const ground = cut[5] + Math.max(0, FOLLOW_CUT_RISE * aside - cut[6]) + FOLLOW_CUT_RISE * Math.max(0, ahead - h) + Math.max(cut[6] + Math.min(toward, 0), toward);
  return Math.max(side, ground - Math.sign(cut[4]) * qy);
}

/** Whether a place is cut away (`followCutGap`). */
export function followCutAway(cut: ArrayLike<number> | null | undefined, eye: ArrayLike<number>, x: number, y: number, z: number): boolean {
  return followCutGap(cut, eye, x, y, z) < 0;
}

/**
 * The test as WGSL. `cut` and `eye` name the uniforms holding the cut's first four lanes and the camera's position,
 * `keep` the other four (none: the figures', who stand on the ground and are not it).
 * `followGap`: how far a place is out from the cone's side, across the axis (below 0: cut away; 1e20: past
 * either end, or nothing cut). `followEdge`: 1 on the side of the cone, falling to 0 `FOLLOW_CUT_RIM_PX` pixels out,
 * `span` being what a pixel spans there; for the rim.
 */
export const followCutWgsl = (cut: string, eye: string, keep = ''): string => /* wgsl */ `
fn followGap(p : vec3<f32>) -> f32 {
  if (${cut}.w == 0.0) { return ${NONE_GAP}; }
  let d = ${cut}.xyz - ${eye}.xyz;
  let q = p - ${eye}.xyz;
  let t = dot(q, d) / max(dot(d, d), 1e-20);
  if ((t <= 0.0 && ${cut}.w > 0.0) || t >= 1.0) { return ${NONE_GAP}; }
  let side = length(q - d * t) - select(-${cut}.w, ${cut}.w * t, ${cut}.w > 0.0);${keep && `
  if (${keep}.x == 0.0) { return side; }
  let len = length(d.xz);
  let way = select(vec2<f32>(1.0, 0.0), d.xz / max(len, 1e-6), len > 1e-6);
  let ahead = dot(q.xz, way);
  let aside = abs(q.x * way.y - q.z * way.x);
  let h = abs(${keep}.x);
  let toward = min(${FOLLOW_CUT_RISE}, -${keep}.y / h) * max(0.0, h - ahead);
  let ground = ${keep}.y + max(0.0, ${FOLLOW_CUT_RISE} * aside - ${keep}.z) + ${FOLLOW_CUT_RISE} * max(0.0, ahead - h) + max(${keep}.z + min(toward, 0.0), toward);
  return max(side, ground - sign(${keep}.x) * q.y);`}${keep ? '' : `
  return side;`}
}
fn followAway(p : vec3<f32>) -> bool { return followGap(p) < 0.0; }
fn followEdge(p : vec3<f32>, span : f32) -> f32 {
  let g = followGap(p);
  return select(1.0 - smoothstep(0.0, ${FOLLOW_CUT_RIM_PX.toFixed(1)}, g / max(span, 1e-9)), 0.0, g < 0.0);
}
`;

/** The test as GLSL: `uFollowCut` holds the lanes, `uCameraPos` the camera's position (every level program has it). */
export const FOLLOW_CUT_GLSL = /* glsl */ `
uniform vec4 uFollowCut;  // the follow cut (followCut.ts): its far end xyz, its radius there; 0: none, below 0: a tube
uniform vec4 uFollowKeep; // the ground that stays (followCut.ts keepGround); x 0: none
float followGap(vec3 p) {
  if (uFollowCut.w == 0.0) return ${NONE_GAP};
  vec3 d = uFollowCut.xyz - uCameraPos;
  vec3 q = p - uCameraPos;
  float t = dot(q, d) / max(dot(d, d), 1e-20);
  if ((t <= 0.0 && uFollowCut.w > 0.0) || t >= 1.0) return ${NONE_GAP};
  float side = length(q - d * t) - (uFollowCut.w > 0.0 ? uFollowCut.w * t : -uFollowCut.w);
  if (uFollowKeep.x == 0.0) return side;
  float len = length(d.xz);
  vec2 ahd = len > 1e-6 ? d.xz / len : vec2(1.0, 0.0);
  float ahead = dot(q.xz, ahd);
  float aside = abs(q.x * ahd.y - q.z * ahd.x);
  float h = abs(uFollowKeep.x);
  float toward = min(${FOLLOW_CUT_RISE}, -uFollowKeep.y / h) * max(0.0, h - ahead);
  float ground = uFollowKeep.y + max(0.0, ${FOLLOW_CUT_RISE} * aside - uFollowKeep.z) + ${FOLLOW_CUT_RISE} * max(0.0, ahead - h) + max(uFollowKeep.z + min(toward, 0.0), toward);
  return max(side, ground - sign(uFollowKeep.x) * q.y);
}
bool followAway(vec3 p) { return followGap(p) < 0.0; }
float followEdge(vec3 p, float span) {
  float g = followGap(p);
  return g < 0.0 ? 0.0 : 1.0 - smoothstep(0.0, ${FOLLOW_CUT_RIM_PX.toFixed(1)}, g / max(span, 1e-9));
}
`;
