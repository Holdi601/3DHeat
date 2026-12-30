/**
 * Aim and shells in the replay (`salvo/volleys.ts`): for each volley of the units in scope, from the moment it
 * is fired until a few seconds after the shells land,
 *
 * - the aim point (a cross on the water) and the dispersion ellipse round it, as the shells meet the water, with
 *   the ring half of all shells fall within;
 * - where the target was when the shells arrived (its outline), and where its course and speed at the shot would
 *   have taken it (a dashed diamond, joined to the outline: the target's own manoeuvre);
 * - after the shells land, each shell's place in the ellipse on the water (small crosses), and the shells that
 *   struck a ship where they did (bright, the target's in the hit colour).
 *
 * A single shell judged in the upright plane at its target (War Thunder, `isUpright`): its path from the muzzle to
 * where it ended, the place it passed the target (an upright cross), the target's box on the ground, and its end:
 * green on the target, white elsewhere.
 *
 * Lines on the line buffer the trails use (7 floats a vertex: x y z r g b a), so every viewport draws them as it
 * draws the trails: WebGPU, WebGL2 and the app. Worked out from the playhead alone, so every member of a session
 * draws the same at the same moment. A few hundred lines a volley at most, and only volleys in flight or just
 * landed: no per-row work in the frame.
 */

import type { Dataset } from '../state/types';
import { useReplayStore, type Scope } from '../state/replayStore';
import { unitsSoon } from '../ui/replay/units';
import { unitCategory } from '../ui/replay/objectType';
import { volleysSoon, type Vec3, type Volley } from '../salvo/volleys';
import { isUpright, ringRadius } from '../salvo/verdict';

const STRIDE = 7;
/** Seconds a volley stays drawn after its shells land, the last `FADE` of them fading. */
export const HOLD = 6;
const FADE = 2;
/** Segments of an ellipse. */
const SEGS = 48;
/** Lifted off the water so the lines are not lost in it (world units). */
const LIFT = 0.05;

const AMBER = [1, 0.78, 0.25];
const PALE = [1, 0.92, 0.7];
const RED = [1, 0.35, 0.3];
const CYAN = [0.4, 0.85, 1];
const WHITE = [0.95, 0.96, 1];
const GREEN = [0.45, 1, 0.45];

/** The volleys drawn at `t`: fired by then and not yet faded. Sorted by time, so a binary search finds the window. */
export function volleysAt(vs: readonly Volley[], t: number, longest = 60): Volley[] {
  let lo = 0;
  let hi = vs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (vs[m].time < t - longest - HOLD) lo = m + 1;
    else hi = m;
  }
  const out: Volley[] = [];
  for (let i = lo; i < vs.length && vs[i].time <= t; i++) {
    const v = vs[i];
    const land = v.time + (Number.isFinite(v.seconds) ? v.seconds : 10);
    if (t <= land + HOLD) out.push(v);
  }
  return out;
}

export class SalvoLayer {
  private buf = new Float32Array(0);
  private n = 0;

  private reserve(verts: number): void {
    const need = (this.n + verts) * STRIDE;
    if (this.buf.length >= need) return;
    const next = new Float32Array(Math.max(need, this.buf.length * 2, 4096));
    next.set(this.buf.subarray(0, this.n * STRIDE));
    this.buf = next;
  }

  private line(a: Vec3, b: Vec3, c: ArrayLike<number>, alpha: number): void {
    this.reserve(2);
    let o = this.n * STRIDE;
    const B = this.buf;
    B[o++] = a[0];
    B[o++] = a[1];
    B[o++] = a[2];
    B[o++] = c[0];
    B[o++] = c[1];
    B[o++] = c[2];
    B[o++] = alpha;
    B[o++] = b[0];
    B[o++] = b[1];
    B[o++] = b[2];
    B[o++] = c[0];
    B[o++] = c[1];
    B[o++] = c[2];
    B[o++] = alpha;
    this.n += 2;
  }

  private ellipse(c: Vec3, f: [number, number], r: [number, number], side: number, along: number, col: ArrayLike<number>, alpha: number): void {
    let px = 0;
    let pz = 0;
    for (let i = 0; i <= SEGS; i++) {
      const a = (i / SEGS) * Math.PI * 2;
      const s = Math.cos(a) * side;
      const g = Math.sin(a) * along;
      const x = c[0] + r[0] * s + f[0] * g;
      const z = c[2] + r[1] * s + f[1] * g;
      if (i > 0) this.line([px, c[1], pz], [x, c[1], z], col, alpha);
      px = x;
      pz = z;
    }
  }

  private cross(p: Vec3, f: [number, number], r: [number, number], size: number, col: ArrayLike<number>, alpha: number): void {
    this.line([p[0] - r[0] * size, p[1], p[2] - r[1] * size], [p[0] + r[0] * size, p[1], p[2] + r[1] * size], col, alpha);
    this.line([p[0] - f[0] * size, p[1], p[2] - f[1] * size], [p[0] + f[0] * size, p[1], p[2] + f[1] * size], col, alpha);
  }

  /**
   * The lines for the volleys in scope at `t`, after `base` (the trails so far, copied in front). Null when there
   * is nothing to draw, so the caller keeps its own buffer.
   */
  build(d: Dataset, t: number, scope: Scope, base: Float32Array | null, baseCount: number): { data: Float32Array; count: number } | null {
    if (scope === 'off') return null;
    const log = volleysSoon(d);
    if (!log || !log.volleys.length) return null;
    const r = useReplayStore.getState();
    const index = unitsSoon(d);
    const selected = new Set<number>();
    if (r.follow !== null) selected.add(r.follow);
    if (r.targetPerson !== null) selected.add(r.targetPerson);
    if (r.pair) for (const p of r.pair) selected.add(p);
    const inScope = (p: number): boolean => {
      if (scope === 'all') return true;
      const u = index ? index.units[index.personUnit[p]] : undefined;
      if (scope === 'selected') return selected.has(p) || (!!u && u.key === r.selected);
      return !!u && unitCategory(d, u) === scope;
    };
    const shown = volleysAt(log.volleys, t).filter((v) => inScope(v.person));
    if (!shown.length) return null;
    this.n = 0;
    if (base && baseCount) {
      this.reserve(baseCount);
      this.buf.set(base.subarray(0, baseCount * STRIDE));
      this.n = baseCount;
    }
    const scale = d.axes?.scale || 1;
    for (const v of shown) this.volley(v, t, scale);
    return { data: this.buf, count: this.n };
  }

  /** A single shell on land (see the file's note). */
  private shell(v: Volley, t: number, land: number, fade: number, scale: number): void {
    const f = v.fwd;
    const rt = v.right;
    // Marks sized by the target (a tank, a person), in data units through the load's scale.
    const tl = (v.targetLength > 0 ? v.targetLength : 6.5) * scale;
    const size = 0.1 * tl;
    const p = v.aim;
    // Where it passed the target: an upright cross across the line of fire.
    this.line([p[0] - rt[0] * size, p[1], p[2] - rt[1] * size], [p[0] + rt[0] * size, p[1], p[2] + rt[1] * size], AMBER, fade);
    this.line([p[0], p[1] - size, p[2]], [p[0], p[1] + size, p[2]], AMBER, fade);
    if (v.targetAt) {
      const g: Vec3 = [v.targetAt[0], v.targetAt[1] + LIFT, v.targetAt[2]];
      const tf = v.targetFwd ?? f;
      const tr: [number, number] = [-tf[1], tf[0]];
      const hl = ((v.targetLength > 0 ? v.targetLength : 6.5) * scale) / 2;
      const hb = ((v.targetBeam > 0 ? v.targetBeam : 3.3) * scale) / 2;
      const k = (a: number, b: number): Vec3 => [g[0] + tf[0] * a + tr[0] * b, g[1], g[2] + tf[1] * a + tr[1] * b];
      const box = [k(hl, -hb), k(hl, hb), k(-hl, hb), k(-hl, -hb)];
      for (let i = 0; i < 4; i++) this.line(box[i], box[(i + 1) % 4], RED, 0.85 * fade);
      if (v.lead) {
        const q: Vec3 = [v.lead[0], v.lead[1] + LIFT, v.lead[2]];
        const s = Math.max(hb * 0.5, 0.3);
        const dia: Vec3[] = [
          [q[0] + s, q[1], q[2]],
          [q[0], q[1], q[2] + s],
          [q[0] - s, q[1], q[2]],
          [q[0], q[1], q[2] - s],
        ];
        for (let i = 0; i < 4; i++) this.line(dia[i], dia[(i + 1) % 4], CYAN, 0.8 * fade);
      }
    }
    const end = v.ends[0];
    const to = end ? end.at : p;
    // The path: from the muzzle, as far as the shell has flown.
    if (v.from) {
      const u = land > v.time ? Math.min(1, Math.max(0, (t - v.time) / (land - v.time))) : 1;
      const head: Vec3 = [v.from[0] + (to[0] - v.from[0]) * u, v.from[1] + (to[1] - v.from[1]) * u, v.from[2] + (to[2] - v.from[2]) * u];
      this.line(v.from, head, PALE, 0.7 * fade);
    }
    if (t < land || !end) return;
    const m = 0.08 * tl;
    const col = end.onTarget ? GREEN : WHITE;
    this.line([to[0] - m, to[1], to[2] - m], [to[0] + m, to[1], to[2] + m], col, fade);
    this.line([to[0] - m, to[1], to[2] + m], [to[0] + m, to[1], to[2] - m], col, fade);
    this.line(to, [to[0], to[1] + m * 3, to[2]], col, fade);
  }

  private volley(v: Volley, t: number, scale: number): void {
    const flight = Number.isFinite(v.seconds) ? v.seconds : 10;
    const land = v.time + flight;
    const fade = t > land + HOLD - FADE ? Math.max(0, (land + HOLD - t) / FADE) : 1;
    if (fade <= 0) return;
    const f = v.fwd;
    const rt = v.right;
    if (isUpright(v)) {
      this.shell(v, t, land, fade, scale);
      return;
    }
    const c: Vec3 = [v.aim[0], v.aim[1] + LIFT, v.aim[2]];
    const es = v.ellipseSide;
    const ea = v.ellipseAlong;
    if (es > 0 && ea > 0) {
      this.ellipse(c, f, rt, es, ea, AMBER, 0.9 * fade);
      const half = ringRadius(v.sigma, 0.5);
      this.ellipse(c, f, rt, es * half, ea * half, PALE, 0.45 * fade);
    }
    this.cross(c, f, rt, Math.max(es * 0.18, 0.3), AMBER, fade);
    // The target where the shells arrived, and where its course led.
    const L = (Number.isFinite(v.targetLength) ? v.targetLength : 12) * scale;
    if (v.targetAt && v.targetFwd) {
      const p: Vec3 = [v.targetAt[0], v.targetAt[1] + LIFT, v.targetAt[2]];
      const tf = v.targetFwd;
      const tr: [number, number] = [-tf[1], tf[0]];
      const hl = L / 2;
      const hb = L / 14;
      const k = (a: number, b: number): Vec3 => [p[0] + tf[0] * a + tr[0] * b, p[1], p[2] + tf[1] * a + tr[1] * b];
      const bow = k(hl, 0);
      const ps = k(hl * 0.7, -hb);
      const ss = k(hl * 0.7, hb);
      const sp = k(-hl, -hb);
      const sb = k(-hl, hb);
      const col = RED;
      const a = 0.85 * fade;
      this.line(bow, ps, col, a);
      this.line(bow, ss, col, a);
      this.line(ps, sp, col, a);
      this.line(ss, sb, col, a);
      this.line(sp, sb, col, a);
      if (v.lead) {
        const q: Vec3 = [v.lead[0], v.lead[1] + LIFT, v.lead[2]];
        const s = Math.max(L * 0.12, 0.3);
        const dia: Vec3[] = [
          [q[0] + s, q[1], q[2]],
          [q[0], q[1], q[2] + s],
          [q[0] - s, q[1], q[2]],
          [q[0], q[1], q[2] - s],
        ];
        for (let i = 0; i < 4; i++) this.line(dia[i], dia[(i + 1) % 4], CYAN, 0.8 * fade);
        const dist = Math.hypot(q[0] - p[0], q[2] - p[2]);
        if (dist > s) {
          const n = Math.min(40, Math.max(2, Math.floor(dist / Math.max(s * 0.6, 1e-3))));
          for (let i = 0; i < n; i += 2) {
            const u0 = i / n;
            const u1 = Math.min(1, (i + 1) / n);
            this.line(
              [q[0] + (p[0] - q[0]) * u0, q[1], q[2] + (p[2] - q[2]) * u0],
              [q[0] + (p[0] - q[0]) * u1, q[1], q[2] + (p[2] - q[2]) * u1],
              CYAN,
              0.6 * fade,
            );
          }
        }
      }
    }
    if (t < land) return;
    // Landed: each shell's place in the ellipse on the water, and the ends on ships.
    const m = Math.max(es * 0.05, 0.12);
    for (let i = 0; i < v.shellH.length; i++) {
      const s = v.shellH[i] * es;
      const g = v.shellV[i] * ea;
      const p: Vec3 = [c[0] + rt[0] * s + f[0] * g, c[1], c[2] + rt[1] * s + f[1] * g];
      this.line([p[0] - m, p[1], p[2] - m], [p[0] + m, p[1], p[2] + m], WHITE, 0.85 * fade);
      this.line([p[0] - m, p[1], p[2] + m], [p[0] + m, p[1], p[2] - m], WHITE, 0.85 * fade);
    }
    for (const e of v.ends) {
      if (!e.hit) continue;
      const p: Vec3 = [e.at[0], e.at[1] + LIFT, e.at[2]];
      this.cross(p, f, rt, m * 2, e.onTarget ? GREEN : WHITE, fade);
      this.line(p, [p[0], p[1] + m * 6, p[2]], e.onTarget ? GREEN : WHITE, fade);
    }
  }
}
