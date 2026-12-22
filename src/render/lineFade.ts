/**
 * Look lines fade out near the camera. A person's view cone or look line seen from close by, the person facing the
 * camera, runs its edges toward the eye and across the whole picture (through faces in a room). Those lines carry
 * their fade in their alpha: negative, `-(M + a)`, with `a` the alpha (0..1) and `M` the world's units per metre in
 * eighths (at least 1). The line shaders (`LINE_WGSL`, the WebGL2 `LINE_FS`) take `a` at full strength from
 * `NEAR_FADE_M[1]` metres from the camera and none nearer than `NEAR_FADE_M[0]`. Every other line keeps a plain alpha.
 */

/** Metres from the camera: no look line nearer than the first, at full strength from the second. */
export const NEAR_FADE_M: readonly [number, number] = [2, 6];
/** `a` is kept just under 1, so its whole part stays `M`. */
const KEEP = 0.999;

/** A look line's alpha with its fade near the camera (`k`: the world's units per metre). */
export function nearFaded(alpha: number, k: number): number {
  const m = Math.max(1, Math.round(k * 8));
  return -(m + Math.min(1, Math.max(0, alpha)) * KEEP);
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** A line's alpha before its near fade (the shaders' check for see-through lines reads it). */
export function lineBase(enc: number): number {
  if (enc >= 0) return enc;
  const x = -enc;
  return (x - Math.floor(x)) / KEEP;
}

/** A line's alpha at `d` world units from the camera, as the shaders draw it (`lineAlpha`). */
export function lineAlpha(enc: number, d: number): number {
  if (enc >= 0) return enc;
  const x = -enc;
  const m = Math.floor(x);
  const k = m / 8;
  return ((x - m) / KEEP) * smooth(NEAR_FADE_M[0] * k, NEAR_FADE_M[1] * k, d);
}

const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

/** The shaders' `lineBase` and `lineAlpha`, GLSL ES 3.0. */
export const LINE_FADE_GLSL = `
float lineBase(float enc) {
  if (enc >= 0.0) return enc;
  float x = -enc;
  return (x - floor(x)) / ${f(KEEP)};
}
float lineAlpha(float enc, float d) {
  if (enc >= 0.0) return enc;
  float x = -enc;
  float m = floor(x);
  float k = m / 8.0;
  return (x - m) / ${f(KEEP)} * smoothstep(${f(NEAR_FADE_M[0])} * k, ${f(NEAR_FADE_M[1])} * k, d);
}`;

/** The same in WGSL. */
export const LINE_FADE_WGSL = `
fn lineBase(enc : f32) -> f32 {
  if (enc >= 0.0) { return enc; }
  let x = -enc;
  return (x - floor(x)) / ${f(KEEP)};
}
fn lineAlpha(enc : f32, d : f32) -> f32 {
  if (enc >= 0.0) { return enc; }
  let x = -enc;
  let m = floor(x);
  let k = m / 8.0;
  return (x - m) / ${f(KEEP)} * smoothstep(${f(NEAR_FADE_M[0])} * k, ${f(NEAR_FADE_M[1])} * k, d);
}`;
