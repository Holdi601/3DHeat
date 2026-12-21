/**
 * What a defender puts on the level, as a mesh in its own frame (x along its
 * width, y up its height, z out of it): a reinforced wall's steel plates, a
 * reinforced hatch's, a barricade's boards. Built here, not taken from the
 * game; its size is the replay's. With holes, cut where the replay says.
 */

import { MESH_STRIDE, newMesh, type FigureMesh } from '../figures/instances';
import type { FitKind, LevelFit } from '../world/levelChanges';
import { cutMesh, type CutHole } from './meshCut';

type Rgb = [number, number, number];

/** What each kind is drawn in; the panel's legend shows the same. */
export const FIT_COLOURS: Record<FitKind, Rgb> = {
  wall: [0.42, 0.5, 0.6],
  hatch: [0.42, 0.5, 0.6],
  barricade: [0.62, 0.42, 0.22],
};

/** A box's twelve triangles, corners with their normals. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, out: number[]): void {
  const c = [
    [x0, y0, z0],
    [x1, y1, z1],
  ];
  for (let a = 0; a < 3; a++) {
    const b = (a + 1) % 3;
    const d = (a + 2) % 3;
    for (const s of [0, 1]) {
      const n = [0, 0, 0];
      n[a] = s ? 1 : -1;
      const at = (i: number, j: number) => {
        const p = [0, 0, 0];
        p[a] = c[s][a];
        p[b] = c[i][b];
        p[d] = c[j][d];
        return p;
      };
      const q = s ? [at(0, 0), at(1, 0), at(1, 1), at(0, 1)] : [at(0, 0), at(0, 1), at(1, 1), at(1, 0)];
      for (const i of [0, 1, 2, 0, 2, 3]) out.push(...q[i], ...n);
    }
  }
}

/** A panel's pieces by their lightness. */
function pieces(what: FitKind, s: readonly number[]): { shade: number; tris: Float32Array }[] {
  const [x0, y0, x1, y1] = s;
  const dark: number[] = [];
  const light: number[] = [];
  const mid: number[] = [];
  if (what === 'barricade') {
    // Boards across, the last under the top edge, held by two uprights.
    const n = Math.max(3, Math.round((y1 - y0) / 0.24));
    const h = (y1 - y0) / n;
    for (let i = 0; i < n; i++) box(x0, y0 + i * h + 0.008, -0.02, x1, y0 + (i + 1) * h - 0.008, 0.02, i % 2 ? light : mid);
    const w = Math.min(0.12, (x1 - x0) / 6);
    for (const x of [x0 + (x1 - x0) * 0.2, x0 + (x1 - x0) * 0.8 - w]) box(x, y0, -0.035, x + w, y1, 0.035, dark);
  } else {
    // A plate with raised panels on both sides.
    box(x0, y0, -0.03, x1, y1, 0.03, dark);
    const cols = Math.max(2, Math.round((x1 - x0) / 0.6));
    const rows = Math.max(2, Math.round((y1 - y0) / 0.75));
    const w = (x1 - x0) / cols;
    const h = (y1 - y0) / rows;
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) box(x0 + i * w + 0.025, y0 + j * h + 0.025, -0.045, x0 + (i + 1) * w - 0.025, y0 + (j + 1) * h - 0.025, 0.045, (i + j) % 2 ? light : mid);
  }
  return [
    { shade: 0.55, tris: Float32Array.from(dark) },
    { shade: 0.92, tris: Float32Array.from(mid) },
    { shade: 1.08, tris: Float32Array.from(light) },
  ];
}

/** Whole panels by kind and size: every one alike is an instance of one mesh. */
const whole = new Map<string, FigureMesh>();
/** Each panel's last cut one. */
const cut = new WeakMap<LevelFit, { n: number; mesh: FigureMesh }>();

/** A panel with its first `holes` holes. */
export function fitMesh(f: LevelFit, holes: number): FigureMesh {
  if (holes > 0) {
    const c = cut.get(f);
    if (c && c.n === holes) return c.mesh;
    const mesh = build(f.what, f.size, f.holes.slice(0, holes).map((h) => local(f, h)));
    cut.set(f, { n: holes, mesh });
    return mesh;
  }
  const key = `${f.what}|${f.size.join()}`;
  let m = whole.get(key);
  if (!m) whole.set(key, (m = build(f.what, f.size, [])));
  return m;
}

function build(what: FitKind, size: readonly number[], holes: CutHole[]): FigureMesh {
  const col = FIT_COLOURS[what];
  const parts = pieces(what, size).map((p) => ({ shade: p.shade, tris: cutMesh({ tris: p.tris, edges: new Float32Array(0) }, holes).tris }));
  const count = parts.reduce((n, p) => n + p.tris.length / 6, 0);
  const data = new Float32Array(count * MESH_STRIDE);
  let o = 0;
  for (const { shade, tris } of parts) {
    for (let i = 0; i < tris.length; i += 6, o += MESH_STRIDE) {
      data[o] = tris[i];
      data[o + 1] = tris[i + 1];
      data[o + 2] = tris[i + 2];
      for (let k = 0; k < 3; k++) data[o + 3 + k] = Math.min(1, col[k] * shade);
      data[o + 6] = 1;
      data[o + 7] = tris[i + 3];
      data[o + 8] = tris[i + 4];
      data[o + 9] = tris[i + 5];
      data[o + 10] = what === 'barricade' ? 0.05 : 0.35;
    }
  }
  return newMesh(data, count);
}

/** A hole in the panel's own frame. */
function local(f: LevelFit, h: CutHole): CutHole {
  const z = [f.along[1] * f.up[2] - f.along[2] * f.up[1], f.along[2] * f.up[0] - f.along[0] * f.up[2], f.along[0] * f.up[1] - f.along[1] * f.up[0]];
  const to = (v: ArrayLike<number>): [number, number, number] => [
    v[0] * f.along[0] + v[1] * f.along[1] + v[2] * f.along[2],
    v[0] * f.up[0] + v[1] * f.up[1] + v[2] * f.up[2],
    v[0] * z[0] + v[1] * z[1] + v[2] * z[2],
  ];
  const p = to([h.p[0] - f.p[0], h.p[1] - f.p[1], h.p[2] - f.p[2]]);
  return h.box && h.axes ? { p, box: h.box, axes: [to(h.axes[0]), to(h.axes[1]), to(h.axes[2])] } : { p, r: h.r };
}
