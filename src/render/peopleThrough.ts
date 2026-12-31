/**
 * People behind walls and floors in the match replay: each one's shape as a plain blob in their team's colour, drawn
 * after the level without depth and before the figures (`FrameParams.objectivesUnder`), as a game's spectator view
 * outlines them. Where a person is in plain sight their figure paints over it.
 *
 * One instance a person, its corners made in the vertex shader: from the engine's list (`FrameParams.people`), or,
 * where the graphics card places the units, from the figures' own instances (`GpuTracksParams.people`), so that nothing
 * is worked out or sent a person however many matches are loaded together.
 */

import { STANCE_MARK } from '../figures/personRig';

/** Numbers a person takes in the list (`FigureReplay.people`): feet x, y, z, how big they are drawn (units a metre), r, g, b, alpha. */
export const PERSON_STRIDE = 8;
const ALPHA = 0.62;
/** A standing person, metres: shoulders and shins as the two rounds of the blob. */
const TOP = { y: 1.5, r: 0.2 };
const LOW = { y: 0.25, r: 0.1 };
/** Corners of each half round. */
const ARC = 5;
const POINTS = 2 * (ARC + 1);
export const VERTS_A_PERSON = (POINTS - 2) * 3;
/** The outline's corners: across, up, and the height of their round, for a person one unit a metre. */
export const CORNERS: [number, number, number][] = Array.from({ length: POINTS }, (_, j) => {
  const up = j <= ARC;
  const a = Math.PI * ((up ? j : j - 1) / ARC);
  const e = up ? TOP : LOW;
  return [Math.cos(a) * e.r, Math.sin(a) * e.r, e.y];
});

const f = (x: number) => x.toFixed(6);

/** The corner vertex `v` is: the triangles fan out from the first one. */
export const cornerOf = (v: number) => (v % 3 === 0 ? 0 : Math.floor(v / 3) + (v % 3));

/** Vertex `v` of the blob of a person at `at` (feet, units a metre), as the shaders make it; `viewProj` tells the way of an orthographic view. */
export function blobVertex(at: ArrayLike<number>, v: number, eye: ArrayLike<number>, viewProj: ArrayLike<number>): [number, number, number] {
  const [across, up, height] = CORNERS[cornerOf(v)];
  const k = at[3];
  let r = [1, 0, 0];
  let u = [0, 1, 0];
  const norm = (a: number[]) => {
    const l = Math.hypot(...a) || 1;
    return a.map((x) => x / l);
  };
  if (viewProj[3] === 0 && viewProj[7] === 0 && viewProj[11] === 0) {
    r = norm([viewProj[0], viewProj[4], viewProj[8]]);
    u = norm([viewProj[1], viewProj[5], viewProj[9]]);
  } else {
    const w = norm([at[0] - eye[0], at[1] + k - eye[1], at[2] - eye[2]]);
    const l = Math.hypot(w[2], w[0]);
    // Straight down any way across does.
    if (l > 1e-4) r = [-w[2] / l, 0, w[0] / l];
    u = [-r[2] * w[1], r[2] * w[0] - r[0] * w[2], r[0] * w[1]];
  }
  return [0, 1, 2].map((a) => at[a] + (r[a] * across + u[a] * up + (a === 1 ? height : 0)) * k) as [number, number, number];
}

const CORNER_LIST = (vec: string) => CORNERS.map((c) => `${vec}(${c.map(f).join(', ')})`).join(', ');

/**
 * `vsPeople` draws the engine's list, `vsPlaced` the instances the place shader wrote (`gpuTracks/shader.ts`): of
 * those only the living, known by the stance word and the colour, which a wreck carries negated.
 */
export const PEOPLE_BLOB_WGSL = /* wgsl */ `
struct SceneUniforms {
  viewProj : mat4x4<f32>,
  camera   : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : SceneUniforms;

// The outline's corner q of a person at \`at\`, facing the eye, or as the picture lies (its right and up) in an orthographic view.
fn blobAt(at : vec4<f32>, q : vec3<f32>, eye : vec3<f32>, ortho : bool, right : vec3<f32>, top : vec3<f32>) -> vec3<f32> {
  var r = vec3<f32>(1.0, 0.0, 0.0);
  var up = vec3<f32>(0.0, 1.0, 0.0);
  if (ortho) {
    r = normalize(right);
    up = normalize(top);
  } else {
    let w = normalize(at.xyz + vec3<f32>(0.0, at.w, 0.0) - eye);
    let l = length(w.xz);
    if (l > 0.0001) { r = vec3<f32>(-w.z / l, 0.0, w.x / l); }
    up = vec3<f32>(-r.z * w.y, r.z * w.x - r.x * w.z, r.x * w.y);
  }
  return at.xyz + (r * q.x + up * q.y + vec3<f32>(0.0, q.z, 0.0)) * at.w;
}

// Vertex v of the blob, seen from the camera.
fn blobNear(at : vec4<f32>, v : u32) -> vec3<f32> {
  var corners = array<vec3<f32>, ${POINTS}>(${CORNER_LIST('vec3<f32>')});
  let c = v % 3u;
  var j = 0u;
  if (c != 0u) { j = v / 3u + c; }
  let m = u.viewProj;
  let ortho = m[0].w == 0.0 && m[1].w == 0.0 && m[2].w == 0.0;
  return blobAt(vec4<f32>(at.xyz - u.camera.xyz, at.w), corners[j], vec3<f32>(0.0), ortho, vec3<f32>(m[0].x, m[1].x, m[2].x), vec3<f32>(m[0].y, m[1].y, m[2].y));
}

struct Out {
  @builtin(position) pos : vec4<f32>,
  @location(0) colour : vec4<f32>,
};

@vertex
fn vsPeople(@builtin(vertex_index) v : u32, @location(0) at : vec4<f32>, @location(1) colour : vec4<f32>) -> Out {
  return Out(u.viewProj * vec4<f32>(blobNear(at, v), 1.0), vec4<f32>(colour.rgb, colour.a * ${f(ALPHA)}));
}

@vertex
fn vsPlaced(@builtin(vertex_index) v : u32, @location(0) at : vec4<f32>, @location(1) way : vec4<f32>, @location(2) up : vec4<f32>, @location(3) team : vec4<f32>) -> Out {
  if (up.x < ${f(STANCE_MARK - 0.5)} || any(team.rgb < vec3<f32>(0.0))) { return Out(vec4<f32>(0.0, 0.0, 2.0, 1.0), vec4<f32>(0.0)); }
  return Out(u.viewProj * vec4<f32>(blobNear(at, v), 1.0), vec4<f32>(team.rgb, way.w * ${f(ALPHA)}));
}

@fragment
fn fsPeople(in : Out) -> @location(0) vec4<f32> {
  return in.colour;
}
`;

export const PEOPLE_BLOB_VS = /* glsl */ `#version 300 es
precision highp float;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
uniform vec3 uCameraPos;
layout(location = 0) in vec4 aAt;
layout(location = 1) in vec4 aColour;
out vec4 vColour;

vec3 blobAt(vec4 at, vec3 q, vec3 eye, bool ortho, vec3 right, vec3 top) {
  vec3 r = vec3(1.0, 0.0, 0.0);
  vec3 up = vec3(0.0, 1.0, 0.0);
  if (ortho) {
    r = normalize(right);
    up = normalize(top);
  } else {
    vec3 w = normalize(at.xyz + vec3(0.0, at.w, 0.0) - eye);
    float l = length(w.xz);
    if (l > 0.0001) { r = vec3(-w.z / l, 0.0, w.x / l); }
    up = vec3(-r.z * w.y, r.z * w.x - r.x * w.z, r.x * w.y);
  }
  return at.xyz + (r * q.x + up * q.y + vec3(0.0, q.z, 0.0)) * at.w;
}

// Vertex v of the blob, seen from the camera.
vec3 blobNear(vec4 at, int v) {
  vec3 corners[${POINTS}] = vec3[${POINTS}](${CORNER_LIST('vec3')});
  int c = v % 3;
  int j = 0;
  if (c != 0) { j = v / 3 + c; }
  mat4 m = uViewProj;
  bool ortho = m[0].w == 0.0 && m[1].w == 0.0 && m[2].w == 0.0;
  return blobAt(vec4(at.xyz - uOrigin, at.w), corners[j], uCameraPos - uOrigin, ortho, vec3(m[0].x, m[1].x, m[2].x), vec3(m[0].y, m[1].y, m[2].y));
}

void main() {
  vColour = vec4(aColour.rgb, aColour.a * ${f(ALPHA)});
  gl_Position = uViewProj * vec4(blobNear(aAt, gl_VertexID), 1.0);
}
`;

export const PEOPLE_BLOB_FS = /* glsl */ `#version 300 es
precision highp float;
in vec4 vColour;
out vec4 outColour;
void main() { outColour = vColour; }
`;

/** The living people among placed instances (`INSTANCE_STRIDE` numbers each, relative to `origin`), added to `out` from person `n` on: as `vsPlaced` picks them. */
export function placedPeople(data: Float32Array, count: number, stride: number, origin: ArrayLike<number>, out: Float32Array, n: number): number {
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    if (data[o + 8] < STANCE_MARK - 0.5 || data[o + 12] < 0 || data[o + 13] < 0 || data[o + 14] < 0) continue;
    const c = n++ * PERSON_STRIDE;
    for (let a = 0; a < 3; a++) {
      out[c + a] = data[o + a] + origin[a];
      out[c + 4 + a] = data[o + 12 + a];
    }
    out[c + 3] = data[o + 3];
    out[c + 7] = data[o + 7];
  }
  return n;
}
