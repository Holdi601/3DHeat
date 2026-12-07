/**
 * A light, cheap surface model for textured models and levels with normal and
 * metal/roughness maps (glTF `normalTexture`, `metallicRoughnessTexture`): one
 * function set in WGSL and GLSL ES 3.0, written once here so the figures
 * (`figureShaders.ts`), the level (`webgpu/shaders.ts`, `webgl2/shaders.ts`)
 * and the race cars share the same look. Not a full PBR stack: the scene's sun
 * and hemisphere stay the light, with a GGX-shaped sun highlight from the
 * roughness, metals taking their colour into the highlight and a reflection
 * of the hemisphere, and the map's occlusion on the ambient part only.
 *
 * No tangent attribute: the tangent frame is built per pixel from how the
 * position and the texture coordinate change across the pixel (the derivatives
 * are taken by the caller, in uniform control flow, and handed in). The normal
 * map is read as glTF has it (+Y up in the image; texture v runs down), only
 * its x and y kept (the atlases hold two channels of it), z rebuilt.
 *
 * With roughness 1, metal 0 and occlusion 1 `surfaceLight` is within a few
 * hundredths of the figures' Lambert sun plus hemisphere (`figures/light.ts`
 * `shade` without its sheen), so a material without maps looks as it did. `surfaceLightRef` is the same
 * arithmetic in JavaScript (tests).
 */

type V3 = [number, number, number];

/** The smallest roughness the highlight is drawn with (a mirror's highlight would be a pixel and flicker). */
export const ROUGH_MIN = 0.12;
/** The sun highlight's largest value (times the sun's colour): no fireflies on a mirror-like part. */
export const SPEC_MAX = 6;
/** How bright the hemisphere's reflection is against its diffuse light (metals need it to keep their colour). */
export const ENV_GAIN = 1.5;
/** A dielectric's reflectance face-on. */
export const F0_DIELECTRIC = 0.04;

const f = (v: number) => {
  const s = String(Number(v.toPrecision(9)));
  return /[.eE]/.test(s) ? s : `${s}.0`;
};

/**
 * WGSL: `surfaceNormal(n, dp1, dp2, duv1, duv2, xy, scale)` (`xy` the map's red and green as read, 0..1),
 * `surfaceSpecular(base, n, v, l, rough, metal, sunCol, sky, ground, ao)` (the highlight and the hemisphere's
 * reflection) and `surfaceLight(base, n, v, l, rough, metal, ao, sunCol, sky, ground, ambient)` (all of it).
 */
export function surfaceLightWgsl(): string {
  return /* wgsl */ `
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
  let r = clamp(rough, ${f(ROUGH_MIN)}, 1.0);
  let f0 = mix(vec3<f32>(${f(F0_DIELECTRIC)}), base, clamp(metal, 0.0, 1.0));
  let h = normalize(l + v);
  let nl = max(dot(n, l), 0.0);
  let nh = max(dot(n, h), 0.0);
  let lh = max(dot(l, h), 0.0);
  let a = r * r;
  let a2 = a * a;
  let d = nh * nh * (a2 - 1.0) + 1.0;
  let spec = min(a2 / (3.14159265 * d * d) * nl * 0.25 / max(lh * lh, 0.05), ${f(SPEC_MAX)});
  let nv = clamp(dot(n, v), 0.0, 1.0);
  let sharp = (1.0 - r) * (1.0 - r);
  let fres = f0 + (vec3<f32>(1.0) - f0) * (pow(1.0 - nv, 5.0) * sharp);
  let rd = reflect(-v, n);
  let env = mix(ground, sky, 0.5 + 0.5 * clamp(rd.y, -1.0, 1.0)) * (${f(ENV_GAIN)} * (1.0 - 0.5 * r));
  return f0 * sunCol * spec + fres * env * ao;
}

fn surfaceLight(base : vec3<f32>, n : vec3<f32>, v : vec3<f32>, l : vec3<f32>, rough : f32, metal : f32, ao : f32, sunCol : vec3<f32>, sky : vec3<f32>, ground : vec3<f32>, ambient : f32) -> vec3<f32> {
  let nl = max(dot(n, l), 0.0);
  let hemi = vec3<f32>(ambient) + ground + (sky - ground) * (0.5 + 0.5 * n.y);
  let m = clamp(metal, 0.0, 1.0);
  let diffuse = base * (1.0 - m) * (hemi * ao + sunCol * nl);
  return diffuse + surfaceSpecular(base, n, v, l, rough, m, sunCol, sky, ground, ao);
}
`;
}

/** The same three functions in GLSL ES 3.0. */
export function surfaceLightGlsl(): string {
  return `
vec3 surfaceNormal(vec3 n, vec3 dp1, vec3 dp2, vec2 duv1, vec2 duv2, vec2 xy, float scale) {
  float det = duv1.x * duv2.y - duv2.x * duv1.y;
  if (det == 0.0) return n;
  float sg = sign(det);
  vec3 t = (dp1 * duv2.y - dp2 * duv1.y) * sg;
  vec3 b = (dp2 * duv1.x - dp1 * duv2.x) * sg;
  t -= n * dot(n, t);
  b -= n * dot(n, b);
  float tl = length(t);
  float bl = length(b);
  if (tl < 1e-30 || bl < 1e-30) return n;
  vec2 c = xy * 2.0 - 1.0;
  float z = sqrt(max(0.0, 1.0 - dot(c, c)));
  vec2 k = c * scale;
  vec3 p = t * (k.x / tl) - b * (k.y / bl) + n * z;
  float l = length(p);
  return l < 1e-6 ? n : p / l;
}

vec3 surfaceSpecular(vec3 base, vec3 n, vec3 v, vec3 l, float rough, float metal, vec3 sunCol, vec3 sky, vec3 ground, float ao) {
  float r = clamp(rough, ${f(ROUGH_MIN)}, 1.0);
  vec3 f0 = mix(vec3(${f(F0_DIELECTRIC)}), base, clamp(metal, 0.0, 1.0));
  vec3 h = normalize(l + v);
  float nl = max(dot(n, l), 0.0);
  float nh = max(dot(n, h), 0.0);
  float lh = max(dot(l, h), 0.0);
  float a = r * r;
  float a2 = a * a;
  float d = nh * nh * (a2 - 1.0) + 1.0;
  float spec = min(a2 / (3.14159265 * d * d) * nl * 0.25 / max(lh * lh, 0.05), ${f(SPEC_MAX)});
  float nv = clamp(dot(n, v), 0.0, 1.0);
  float smoothness = (1.0 - r) * (1.0 - r);
  vec3 fres = f0 + (1.0 - f0) * (pow(1.0 - nv, 5.0) * smoothness);
  vec3 rd = reflect(-v, n);
  vec3 env = mix(ground, sky, 0.5 + 0.5 * clamp(rd.y, -1.0, 1.0)) * (${f(ENV_GAIN)} * (1.0 - 0.5 * r));
  return f0 * sunCol * spec + fres * env * ao;
}

vec3 surfaceLight(vec3 base, vec3 n, vec3 v, vec3 l, float rough, float metal, float ao, vec3 sunCol, vec3 sky, vec3 ground, float ambient) {
  float nl = max(dot(n, l), 0.0);
  vec3 hemi = vec3(ambient) + ground + (sky - ground) * (0.5 + 0.5 * n.y);
  float m = clamp(metal, 0.0, 1.0);
  vec3 diffuse = base * (1.0 - m) * (hemi * ao + sunCol * nl);
  return diffuse + surfaceSpecular(base, n, v, l, rough, m, sunCol, sky, ground, ao);
}
`;
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const norm = (a: V3): V3 => scale(a, 1 / Math.max(1e-12, Math.hypot(a[0], a[1], a[2])));

/** `surfaceNormal` in JavaScript. */
export function surfaceNormalRef(n: V3, dp1: V3, dp2: V3, duv1: [number, number], duv2: [number, number], xy: [number, number], k = 1): V3 {
  const det = duv1[0] * duv2[1] - duv2[0] * duv1[1];
  if (det === 0) return n;
  const sg = Math.sign(det);
  let t = scale(add(scale(dp1, duv2[1]), scale(dp2, -duv1[1])), sg);
  let b = scale(add(scale(dp2, duv1[0]), scale(dp1, -duv2[0])), sg);
  t = add(t, scale(n, -dot(n, t)));
  b = add(b, scale(n, -dot(n, b)));
  const tl = Math.hypot(...t);
  const bl = Math.hypot(...b);
  if (tl < 1e-30 || bl < 1e-30) return n;
  const c = [xy[0] * 2 - 1, xy[1] * 2 - 1];
  const z = Math.sqrt(Math.max(0, 1 - c[0] * c[0] - c[1] * c[1]));
  return norm(add(add(scale(t, (c[0] * k) / tl), scale(b, (-c[1] * k) / bl)), scale(n, z)));
}

/** `surfaceLight` in JavaScript. */
export function surfaceLightRef(base: V3, n: V3, v: V3, l: V3, rough: number, metal: number, ao: number, sunCol: V3, sky: V3, ground: V3, ambient: number): V3 {
  const r = Math.min(1, Math.max(ROUGH_MIN, rough));
  const m = Math.min(1, Math.max(0, metal));
  const nl = Math.max(0, dot(n, l));
  const h = norm(add(l, v));
  const nh = Math.max(0, dot(n, h));
  const lh = Math.max(0, dot(l, h));
  const a2 = r ** 4;
  const d = nh * nh * (a2 - 1) + 1;
  const spec = Math.min((a2 / (Math.PI * d * d)) * nl * 0.25 / Math.max(lh * lh, 0.05), SPEC_MAX);
  const nv = Math.min(1, Math.max(0, dot(n, v)));
  const smooth = (1 - r) ** 2;
  const rd = add(scale(n, 2 * dot(n, v)), scale(v, -1));
  const up = 0.5 + 0.5 * Math.min(1, Math.max(-1, rd[1]));
  const out: V3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const f0 = F0_DIELECTRIC + (base[c] - F0_DIELECTRIC) * m;
    const hemi = ambient + ground[c] + (sky[c] - ground[c]) * (0.5 + 0.5 * n[1]);
    const fres = f0 + (1 - f0) * (1 - nv) ** 5 * smooth;
    const env = (ground[c] + (sky[c] - ground[c]) * up) * ENV_GAIN * (1 - 0.5 * r);
    out[c] = base[c] * (1 - m) * (hemi * ao + sunCol[c] * nl) + f0 * sunCol[c] * spec + fres * env * ao;
  }
  return out;
}
