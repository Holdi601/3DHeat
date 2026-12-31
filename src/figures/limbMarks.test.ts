import { describe, expect, it } from 'vitest';
import { articulate, meshOf, MESH_STRIDE } from './instances';
import { CATALOG } from './catalog';
import { LimbMarks, standingHeight } from './limbMarks';
import { gaitWord, poseWord, speedQ, stanceWord, syntheticRig, WEAPON, ACTION } from './personRig';
import { SNAP_STRIDE, snapToFigure } from './snap';

/** How far a point is from a triangle. */
function offTriangle(p: number[], a: number[], b: number[], c: number[]): number {
  const sub = (x: number[], y: number[]) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
  const dot = (x: number[], y: number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const [e, f, g] = [sub(b, a), sub(c, a), sub(p, a)];
  const [ee, ff, ef, eg, fg] = [dot(e, e), dot(f, f), dot(e, f), dot(e, g), dot(f, g)];
  const mm = ee * ff - ef * ef;
  const [s, t] = [(ff * eg - ef * fg) / mm, (ee * fg - ef * eg) / mm];
  if (s >= 0 && t >= 0 && s + t <= 1) return Math.hypot(...[0, 1, 2].map((m) => g[m] - s * e[m] - t * f[m]));
  const edge = (x: number[], y: number[]) => {
    const d = sub(y, x);
    const r = sub(p, x);
    const q = Math.max(0, Math.min(1, dot(r, d) / (dot(d, d) || 1)));
    return Math.hypot(r[0] - q * d[0], r[1] - q * d[1], r[2] - q * d[2]);
  };
  return Math.min(edge(a, b), edge(b, c), edge(c, a));
}

describe('hit marks on people who move', () => {
  const t = CATALOG.soldier.build();
  t.rig ??= syntheticRig(t) ?? undefined;
  const mesh = meshOf(t);
  const D = mesh.data;
  // A shin, the other thigh, the chest, the head and a forearm, on the figure as built.
  const points = [[0, 0.3, -0.1], [0, 0.75, 0.1], [0.1, 1.3, 0], [0, 1.68, 0], [0.25, 1.2, 0.2]];
  const snapped = snapToFigure(t, Float32Array.from(points.flat()), new Float32Array(points.length).fill(NaN), new Float32Array(points.length * 3).fill(NaN));
  const at = (k: number) => Array.from(snapped.subarray(k * SNAP_STRIDE, k * SNAP_STRIDE + 6));

  it('lie on the limb they struck, whatever the person does', () => {
    expect(mesh.person).toBe(true);
    const marks = new LimbMarks(points.length);
    let most = 0;
    const poses: [number, number, number][] = [];
    for (let i = 0; i < 8; i++) poses.push([gaitWord(speedQ(4.5), i / 8), poseWord(1, 0, 0, 0, 0), stanceWord(0, false, 0, 0)]);
    poses.push([gaitWord(0, 0), poseWord(1, 0, 0, 0, 0), stanceWord(1, false, 0, 0)], [gaitWord(0, 0), poseWord(1, 0, 0.6, ACTION.weapon, WEAPON.ads / 63), stanceWord(0, false, 0, 0)], [gaitWord(0, 0), poseWord(1, 0, 0, ACTION.dead, 1), stanceWord(0, false, 0, 0)]);
    const out = [0, 0, 0];
    const v = [0, 0, 0];
    const corner: number[][] = [];
    for (const words of poses) {
      for (let k = 0; k < points.length; k++) {
        marks.frame();
        const [x, y, z, nx, ny, nz] = at(k);
        expect(marks.find(k, mesh, x, y, z, nx, ny, nz)).toBe(true);
        marks.turn(k, words, nx, ny, nz, out);
        const n = [...out];
        expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 6);
        marks.place(k, words, n[0], n[1], n[2], out);
        most = Math.max(most, Math.hypot(out[0] - x, out[1] - y, out[2] - z));
        // On a triangle as it is drawn now: its corners' shares give the place back.
        let is = Infinity;
        for (let p = 0; p < mesh.count * MESH_STRIDE; p += 3 * MESH_STRIDE) {
          for (let c = 0; c < 3; c++) {
            const q = p + c * MESH_STRIDE;
            articulate(D, q, D[q], D[q + 1], D[q + 2], words[0], words[1], true, v, 0, words[2]);
            corner[c] = [v[0], v[1], v[2]];
          }
          is = Math.min(is, offTriangle(out, corner[0], corner[1], corner[2]));
        }
        expect(is, `mark ${k}, words ${words}`).toBeLessThan(0.005);
      }
    }
    expect(most).toBeGreaterThan(0.5);
  });

  it('a head hit on one who crouched goes on the head, not on the chest', () => {
    expect(standingHeight('head', 1.1)).toBe(1.5);
    expect(standingHeight('Chest', 0.7)).toBe(1.05);
    expect(standingHeight('head', 1.7)).toBe(1.7);
    expect(standingHeight('left_leg', 0.2)).toBe(0.2);
    expect(standingHeight(null, 0.4)).toBe(0.4);
  });

  it('look up a few a frame, each once, again when put elsewhere', () => {
    const marks = new LimbMarks(20);
    const [x, y, z, nx, ny, nz] = at(0);
    const ready = () => Array.from({ length: 20 }, (_, k) => marks.find(k, mesh, x, y, z, nx, ny, nz)).filter(Boolean).length;
    let frames = 0;
    let n = 0;
    while (n < 20) {
      marks.frame();
      const more = ready();
      expect(more - n).toBeLessThan(8);
      n = more;
      expect(++frames).toBeLessThan(20);
    }
    marks.frame();
    marks.forget(3);
    for (let i = 0; i < 10; i++) marks.forget(i);
    expect(ready()).toBeLessThan(20);
  });
});
