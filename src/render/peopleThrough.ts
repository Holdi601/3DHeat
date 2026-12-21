/**
 * People behind walls and floors in the match replay: each one's shape as a plain blob in their team's colour, drawn
 * after the level without depth and before the figures (`FrameParams.objectivesUnder`), as a game's spectator view
 * outlines them. Where a person is in plain sight their figure paints over it. A few triangles a person, made for the
 * frame: no pass, no pipeline and no upload of their own.
 */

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
/** The outline's corners, three each: across, up, and the height of their round, for a person one unit a metre. */
const CORNERS = Float64Array.from(
  Array.from({ length: POINTS }, (_, j) => {
    const up = j <= ARC;
    const a = Math.PI * ((up ? j : j - 1) / ARC);
    const e = up ? TOP : LOW;
    return [Math.cos(a) * e.r, Math.sin(a) * e.r, e.y];
  }).flat(),
);

/**
 * The blobs of everyone in front of the eye, however many, seven floats a vertex, after `from` vertices of `out`; the
 * array it was written to (a bigger one when `out` is short) and the vertices.
 */
export function peopleTriangles(people: Float32Array, count: number, eye: ArrayLike<number>, forward: ArrayLike<number>, ortho: boolean, out: Float32Array, from = 0): { data: Float32Array; count: number } {
  const need = (from + count * VERTS_A_PERSON) * 7;
  if (out.length < need) {
    const next = new Float32Array(Math.ceil(need * 1.5));
    next.set(out.subarray(0, from * 7));
    out = next;
  }
  const px = new Array<number>(POINTS);
  const py = new Array<number>(POINTS);
  const pz = new Array<number>(POINTS);
  let o = from * 7;
  for (let i = 0; i < count; i++) {
    const c = i * PERSON_STRIDE;
    const k = people[c + 3];
    // Wholly behind the eye: not in the picture.
    if (!ortho && (people[c] - eye[0]) * forward[0] + (people[c + 1] - eye[1]) * forward[1] + (people[c + 2] - eye[2]) * forward[2] < -2 * k) continue;
    // The way the eye looks at them, and the screen's right and up there.
    let [fx, fy, fz] = ortho ? [forward[0], forward[1], forward[2]] : [people[c] - eye[0], people[c + 1] + k - eye[1], people[c + 2] - eye[2]];
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl;
    fy /= fl;
    fz /= fl;
    // Right: forward x up; straight down any way across does.
    let [rx, rz] = [-fz, fx];
    const rl = Math.hypot(rx, rz);
    [rx, rz] = rl > 1e-4 ? [rx / rl, rz / rl] : [1, 0];
    const [ux, uy, uz] = [-rz * fy, rz * fx - rx * fz, rx * fy];
    for (let j = 0; j < POINTS; j++) {
      const dr = CORNERS[j * 3] * k;
      const du = CORNERS[j * 3 + 1] * k;
      const h = CORNERS[j * 3 + 2] * k;
      px[j] = people[c] + rx * dr + ux * du;
      py[j] = people[c + 1] + h + uy * du;
      pz[j] = people[c + 2] + rz * dr + uz * du;
    }
    const alpha = people[c + 7] * ALPHA;
    for (let j = 1; j < POINTS - 1; j++) {
      for (const v of [0, j, j + 1]) {
        out[o++] = px[v];
        out[o++] = py[v];
        out[o++] = pz[v];
        out[o++] = people[c + 4];
        out[o++] = people[c + 5];
        out[o++] = people[c + 6];
        out[o++] = alpha;
      }
    }
  }
  return { data: out, count: o / 7 };
}
