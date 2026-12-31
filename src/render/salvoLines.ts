/**
 * Aim and shells in the replay (`salvo/volleys.ts`): for each volley of the units in scope, from the moment it
 * is fired until a few seconds after the shells land,
 *
 * - the aim point (a cross on the water) and the dispersion ellipse round it, as the shells meet the water, with
 *   the ring half of all shells fall within;
 * - where the target was when the shells arrived (its outline), and where its course and speed at the shot would
 *   have taken it (a dashed diamond, joined to the outline: the target's own manoeuvre);
 * - after the shells land, each shell's end (`salvo/aimLines.ts`): a thin line from the aim point to it and a small
 *   cross there, coloured by where it lay against the target (hit, short, over, beside, another ship), solid as the
 *   replay recorded them; and one thick dashed arrow from the aim point to where the aim should have gone (the lead),
 *   its words over the view (`ui/salvo/SalvoLabels.tsx`, from `labels`);
 * - each shell's flight from its gun to its end while it flies (faint afterwards for the newest volley).
 *
 * Where the shooter's influences (or the target's on shells fired at it) change the spread by the game's factors, a
 * second ellipse, violet, shows the spread with them (`influence/spread.ts`).
 *
 * What the model works out (the ellipse, the lead, the arrow) is dashed; what the replay recorded (the shells' ends)
 * is solid. Of each shooter the last `aids.salvoKeep` volleys stay drawn (`keptVolleys`), older ones dimmer and
 * without their ellipse and lead.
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
import { aimEnds, aimFix, keptVolleys, type AimEnd, type AimFix, type EndKind } from '../salvo/aimLines';
import { rowsOf } from '../state/lineage';
import { influencesOf } from '../influence/store';
import { spreadWith } from '../influence/spread';

const STRIDE = 7;
/** Seconds after its shells land that `volleysAt` still counts a volley (tools look for a busy moment with it). */
export const HOLD = 6;
/** Segments of an ellipse. */
const SEGS = 48;
/** Lifted off the water so the lines are not lost in it (world units). */
const LIFT = 0.05;

const AMBER = [1, 0.78, 0.25];
const PALE = [1, 0.92, 0.7];
const RED = [1, 0.35, 0.3];
const CYAN = [0.4, 0.85, 1];
/** The spread with what was on: a colour of its own (cyan is the lead).*/
const VIOLET = [0.78, 0.62, 1];

/** The colours of the shells' ends (the panel's legend shows the same, `endColour`). */
export const END_COLOURS: Record<EndKind, readonly [number, number, number]> = {
  hit: [0.45, 1, 0.45],
  other: [0.95, 0.96, 1],
  short: [1, 0.55, 0.15],
  over: [0.72, 0.5, 1],
  beside: [1, 0.45, 0.72],
  free: [0.8, 0.82, 0.86],
};
/** Segments of a shell's flight arc. */
const ARC = 16;

/** A correction arrow's words, drawn over the view where `at` is on the screen. */
export interface SalvoLabel {
  at: Vec3;
  fix: AimFix;
  upright: boolean;
}

/** The volleys in flight or just landed at `t`. Sorted by time, so a binary search finds the window. */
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

/** Older kept volleys are drawn at this share of the newest's strength. */
const OLDER = 0.5;

export class SalvoLayer {
  private buf = new Float32Array(0);
  private n = 0;
  /** The correction arrows' words of the last build (the newest volley of each shooter drawn). */
  labels: SalvoLabel[] = [];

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

  private cross(p: Vec3, f: [number, number], r: [number, number], size: number, col: ArrayLike<number>, alpha: number): void {
    this.line([p[0] - r[0] * size, p[1], p[2] - r[1] * size], [p[0] + r[0] * size, p[1], p[2] + r[1] * size], col, alpha);
    this.line([p[0] - f[0] * size, p[1], p[2] - f[1] * size], [p[0] + f[0] * size, p[1], p[2] + f[1] * size], col, alpha);
  }

  /**
   * The lines for the volleys in scope at `t`, after `base` (the trails so far, copied in front). Null when there
   * is nothing to draw, so the caller keeps its own buffer.
   */
  build(d: Dataset, t: number, scope: Scope, base: Float32Array | null, baseCount: number): { data: Float32Array; count: number } | null {
    this.labels = [];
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
    const shown = keptVolleys(log.volleys, t, r.aids.salvoKeep).filter((k) => inScope(k.v.person));
    if (!shown.length) return null;
    this.n = 0;
    if (base && baseCount) {
      this.reserve(baseCount);
      this.buf.set(base.subarray(0, baseCount * STRIDE));
      this.n = baseCount;
    }
    const scale = d.axes?.scale || 1;
    // What was on that changed the spread, for the newest volleys' second ellipse (worked out, dashed).
    const infl = influencesOf(rowsOf(d));
    for (const k of shown) {
      const f = k.newest && infl.spans.length ? spreadWith(infl, k.v.session, k.v.person, k.v.targetPerson, k.v.time).factor : 1;
      this.volley(k.v, t, scale, k.fade * (k.newest ? 1 : OLDER), k.newest, f);
    }
    return { data: this.buf, count: this.n };
  }

  /** A dashed line: `dash` world units on, as much off. */
  private dashed(a: Vec3, b: Vec3, c: ArrayLike<number>, alpha: number, dash: number): void {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const n = Math.min(60, Math.max(1, Math.floor(len / Math.max(dash, 1e-6))));
    for (let i = 0; i < n; i += 2) {
      const u0 = i / n;
      const u1 = Math.min(1, (i + 1) / n);
      this.line(
        [a[0] + (b[0] - a[0]) * u0, a[1] + (b[1] - a[1]) * u0, a[2] + (b[2] - a[2]) * u0],
        [a[0] + (b[0] - a[0]) * u1, a[1] + (b[1] - a[1]) * u1, a[2] + (b[2] - a[2]) * u1],
        c,
        alpha,
      );
    }
  }

  /** The correction: a thick dashed arrow (three lines side by side, a head) from `a` to `b`. */
  private arrow(a: Vec3, b: Vec3, side: [number, number], alpha: number): void {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    if (!(len > 0)) return;
    // Across the arrow on the level; an arrow straight up or down takes the line of fire's right hand.
    let px = -dz;
    let pz = dx;
    const pl = Math.hypot(px, pz);
    if (pl < len * 0.2) [px, pz] = [side[0] * len, side[1] * len];
    const k = 1 / (Math.hypot(px, pz) || 1);
    px *= k;
    pz *= k;
    const w = len * 0.012;
    const dash = len / 15;
    for (const o of [-w, 0, w]) this.dashed([a[0] + px * o, a[1], a[2] + pz * o], [b[0] + px * o, b[1], b[2] + pz * o], CYAN, alpha, dash);
    const h = Math.min(len * 0.25, len);
    const ux = dx / len;
    const uy = dy / len;
    const uz = dz / len;
    for (const s of [1, -1]) {
      const back: Vec3 = [b[0] - ux * h + px * h * 0.5 * s, b[1] - uy * h, b[2] - uz * h + pz * h * 0.5 * s];
      this.line(b, back, CYAN, alpha);
      this.line([b[0] + px * w, b[1], b[2] + pz * w], [back[0] + px * w, back[1], back[2] + pz * w], CYAN, alpha);
    }
  }

  /** A shell's flight from its gun to its end, as far as `u` (0..1) of it: an arc falling at the volley's angle. */
  private flight(from: Vec3, to: Vec3, fall: number, u: number, alpha: number): void {
    const D = Math.hypot(to[0] - from[0], to[2] - from[2]);
    // y = y0 + (y1 - y0) s + 4 A s (1 - s), its slope at the end -tan(fall).
    const tanF = Math.tan(Number.isFinite(fall) ? Math.min(Math.max(fall, 0.01), 1.4) : 0.15);
    const A = Math.max(0, (D * tanF + (to[1] - from[1])) / 4);
    const at = (s: number): Vec3 => [
      from[0] + (to[0] - from[0]) * s,
      from[1] + (to[1] - from[1]) * s + 4 * A * s * (1 - s),
      from[2] + (to[2] - from[2]) * s,
    ];
    const n = Math.max(1, Math.ceil(ARC * u));
    let prev = at(0);
    for (let i = 1; i <= n; i++) {
      const next = at(Math.min(u, i / ARC));
      this.line(prev, next, PALE, alpha);
      prev = next;
    }
  }

  /** Each end of a landed volley: a thin line from the aim point and a small cross, in its kind's colour. */
  private endLines(aim: Vec3, ends: AimEnd[], size: number, fade: number): void {
    for (const e of ends) {
      const col = END_COLOURS[e.kind];
      const p: Vec3 = [e.at[0], e.at[1] + LIFT, e.at[2]];
      // Solid: the replay's own end; fainter where it is the shell's recorded path carried to the water.
      this.line(aim, p, col, (e.recorded ? 0.75 : 0.5) * fade);
      this.line([p[0] - size, p[1], p[2] - size], [p[0] + size, p[1], p[2] + size], col, 0.9 * fade);
      this.line([p[0] - size, p[1], p[2] + size], [p[0] + size, p[1], p[2] - size], col, 0.9 * fade);
      if (e.kind === 'hit' || e.kind === 'other') this.line(p, [p[0], p[1] + size * 4, p[2]], col, fade);
    }
  }

  /** The correction arrow and its words (the newest volley of a shooter, landed). */
  private fix(v: Volley, scale: number, fade: number, upright: boolean): void {
    const f = aimFix(v, scale);
    if (!f) return;
    const a: Vec3 = [v.aim[0], v.aim[1] + LIFT * 2, v.aim[2]];
    const b: Vec3 = [f.to[0], f.to[1] + LIFT * 2, f.to[2]];
    this.arrow(a, b, v.right, 0.95 * fade);
    this.labels.push({ at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], fix: f, upright });
  }

  /** A single shell on land (see the file's note). */
  private shell(v: Volley, t: number, land: number, fade: number, scale: number, newest: boolean): void {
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
        for (let i = 0; i < 4; i++) this.dashed(dia[i], dia[(i + 1) % 4], CYAN, 0.8 * fade, s / 3);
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
    if (t < land) return;
    if (end) this.endLines(p, aimEnds(v, scale), 0.08 * tl, fade);
    if (newest) this.fix(v, scale, fade, true);
  }

  private volley(v: Volley, t: number, scale: number, fade0: number, newest: boolean, spread = 1): void {
    const flight = Number.isFinite(v.seconds) ? v.seconds : 10;
    const land = v.time + flight;
    const fade = fade0;
    if (fade <= 0) return;
    const f = v.fwd;
    const rt = v.right;
    if (isUpright(v)) {
      this.shell(v, t, land, fade, scale, newest);
      return;
    }
    const c: Vec3 = [v.aim[0], v.aim[1] + LIFT, v.aim[2]];
    const es = v.ellipseSide;
    const ea = v.ellipseAlong;
    // The model's: the ellipse and its half ring, dashed; for the shooter's newest volley only (older kept ones show
    // where they were aimed and where their shells ended, so a row of them stays readable).
    if (newest && es > 0 && ea > 0) {
      this.ellipse(c, f, rt, es, ea, AMBER, 0.9 * fade);
      const half = ringRadius(v.sigma, 0.5);
      this.ellipse(c, f, rt, es * half, ea * half, PALE, 0.45 * fade);
      // With what was on (upgrades, skills, consumables; the target's on shells fired at it): the game's factors.
      if (Math.abs(spread - 1) > 1e-3) this.ellipse(c, f, rt, es * spread, ea * spread, VIOLET, 0.85 * fade);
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
      if (v.lead && newest) {
        const q: Vec3 = [v.lead[0], v.lead[1] + LIFT, v.lead[2]];
        const s = Math.max(L * 0.12, 0.3);
        const dia: Vec3[] = [
          [q[0] + s, q[1], q[2]],
          [q[0], q[1], q[2] + s],
          [q[0] - s, q[1], q[2]],
          [q[0], q[1], q[2] - s],
        ];
        for (let i = 0; i < 4; i++) this.dashed(dia[i], dia[(i + 1) % 4], CYAN, 0.8 * fade, s / 3);
        if (Math.hypot(q[0] - p[0], q[2] - p[2]) > s) this.dashed(q, p, CYAN, 0.6 * fade, Math.max(s * 0.6, 1e-3));
      }
    }
    const ends = aimEnds(v, scale);
    // The shells' flights: while they fly, and faintly afterwards for the shooter's newest volley.
    const u = land > v.time ? Math.min(1, Math.max(0, (t - v.time) / (land - v.time))) : 1;
    if (u < 1 || newest) {
      const a = (u < 1 ? 0.55 : 0.18) * fade;
      for (const e of ends) if (e.from) this.flight(e.from, e.at, v.fall, u, a);
    }
    if (t < land) return;
    // Landed: each shell's end with its line from the aim point, and the correction.
    this.endLines(c, ends, Math.max(es * 0.05, 0.12), fade);
    if (newest) this.fix(v, scale, fade, false);
  }

  /** An ellipse on the water, dashed: the model's spread, not a recorded place. */
  private ellipse(c: Vec3, f: [number, number], r: [number, number], side: number, along: number, col: ArrayLike<number>, alpha: number): void {
    let px = 0;
    let pz = 0;
    for (let i = 0; i <= SEGS; i++) {
      const a = (i / SEGS) * Math.PI * 2;
      const s = Math.cos(a) * side;
      const g = Math.sin(a) * along;
      const x = c[0] + r[0] * s + f[0] * g;
      const z = c[2] + r[1] * s + f[1] * g;
      if (i > 0 && i % 2 === 1) this.line([px, c[1], pz], [x, c[1], z], col, alpha);
      px = x;
      pz = z;
    }
  }
}
