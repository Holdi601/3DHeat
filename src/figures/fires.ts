/**
 * Fires on units in box replay: flames and a column of smoke where the data
 * says a part of a unit burns (`data/fires.ts`), from the moment it caught
 * fire until it is out, carried with the unit as it moves - a wreck's too,
 * for as long as the data says it burns. Up close a flame (two tapering
 * tongues that flicker) and puffs of smoke rising and spreading; far off a
 * small glow kept a few pixels big, as the figures are.
 *
 * Where it burns: the point the data gives, in the unit's own frame (forward,
 * up, right); where it gives none, a tank's engine deck at the rear, an
 * aircraft's engine, a ship's deck. The data does not say which part a
 * point is, so a fire in a turret stays where it was lit on the hull.
 *
 * Flooding (`Fires.flood`) is drawn apart from fire, as water: blue-white
 * spray gushing at the waterline and a ring of foam, a blue glow far off,
 * never flames or smoke - so damage over time from water never reads as a
 * fire, nor either as a shell's impact.
 *
 * Built on the CPU into the scene's triangles (both backends draw them), for
 * the fires burning at the playhead only: all of them in the app, at most
 * `MAX_FIRES` in a browser (`left` says how many it leaves out). The
 * `MAX_NEAR` largest on screen in detail, the rest as glows; nothing is
 * allocated per frame but the triangle buffer's own growth.
 */

import type { VertexBuffer } from '../race/geometry';
import { burningAt, burnsIn, FireBody, type Fires } from '../data/fires';

/** Fires a browser draws a frame at most; and how many are drawn in detail, anywhere (the smaller ones on screen as glows). */
export const MAX_FIRES = 4096;
export const MAX_NEAR = 512;
/** Below this many pixels tall a fire is a glow. */
export const GLOW_PX = 8;
/** A glow's least size on screen, px. */
export const GLOW_MIN_PX = 5;
/** The faintest a glow gets, however far off (of its full strength). */
export const GLOW_LEAST = 0.3;
/** Smoke puffs a fire. */
const PUFFS = 4;

/** Where a fire with no place of its own burns (forward, up, right; metres), and how tall its flame is (m), by body. */
export const DEFAULT_PLACE: Record<FireBody, [number, number, number]> = {
  [FireBody.Ground]: [-2.2, 1.4, 0],
  [FireBody.Air]: [-1.5, 0, 0],
  [FireBody.Ship]: [0, 5, 0],
};
/** Shorter than this (m) a figure on the ground is a person: its fire burns on the body, half way up, no taller than it. */
export const PERSON_M = 2.4;
/** Where flooding with no place of its own is: amidships at the waterline. */
export const FLOOD_PLACE: [number, number, number] = [0, 0.5, 0];
export const FLAME_M: Record<FireBody, number> = { [FireBody.Ground]: 3, [FireBody.Air]: 3, [FireBody.Ship]: 7 };

/** A unit's place and attitude: position, forward and up (unit, square), in data space. */
export interface FirePose {
  x: number;
  y: number;
  z: number;
  f: [number, number, number];
  u: [number, number, number];
  /** Times true size the unit's figure is drawn (kept a few pixels big far off): the fire sits on it as drawn. */
  scale: number;
  /** The figure's length, m, where known (NaN not): a numbered zone's fire is placed along it. */
  length?: number;
}

export interface FireView {
  t: number;
  eye: ArrayLike<number>;
  /** Data units one pixel covers at a point. */
  pixelSize: (x: number, y: number, z: number) => number;
  /** Data units in a metre. */
  units: number;
  /** A person's pose at `t` into `out` (`body` what burns: aircraft take their pitch); false when it is not drawn now. */
  poseOf: (person: number, body: FireBody, out: FirePose) => boolean;
  /** The match the last `poseOf` was of, for a person of several loaded together; absent: any. */
  matchOf?: () => number;
  /** Whether a person's fires are drawn (`match/together.ts`: one match's of many); absent: all. */
  shown?: (person: number) => boolean;
}

// Above 1: the scene's triangles are shaded, and a flame gives light rather than takes it.
const OUTER: [number, number, number] = [1.7, 0.62, 0.08];
const INNER: [number, number, number] = [1.8, 1.35, 0.5];
const SMOKE: [number, number, number] = [0.17, 0.16, 0.15];
const GLOW: [number, number, number] = [1.8, 0.85, 0.15];
// Flooding: water, lit like the flames so it reads at night too.
const SPRAY: [number, number, number] = [0.35, 0.75, 1.6];
const SPRAY_CORE: [number, number, number] = [1.3, 1.5, 1.7];
const FOAM: [number, number, number] = [0.85, 0.95, 1.05];
const WATER_GLOW: [number, number, number] = [0.25, 0.65, 1.7];
/** Colours a legend gives fire and flooding (sRGB 0..1): the far glows'. */
/** The damage overview's (`DAMAGE_KIND_COLOURS` fire, flooding), so the scene and the panel agree. */
export const FIRE_LEGEND: [number, number, number] = [255 / 255, 130 / 255, 20 / 255];
export const FLOOD_LEGEND: [number, number, number] = [40 / 255, 120 / 255, 255 / 255];

/** A hull's length assumed where the figure's is not known, m. */
export const ZONE_HULL_M = 120;

/** Where along the hull zone `zone` of `zones` is, m forward of the middle: spread over the middle 80 %, zone 1 forward. */
export function zoneAlong(zone: number, zones: number, length = NaN): number {
  const l = Number.isFinite(length) && length > 0 ? length : ZONE_HULL_M;
  return l * (0.4 - (0.8 * (zone - 1)) / Math.max(1, zones - 1));
}

/** Unit circle for a puff, six triangles round. */
const RING = Array.from({ length: 7 }, (_, i) => [Math.cos((i * Math.PI) / 3), Math.sin((i * Math.PI) / 3)]);

export class FireLayer {
  /** `most`: how many fires a frame draws at most (`MAX_FIRES` in a browser, all of them in the app). */
  constructor(private readonly most = MAX_FIRES) {}

  /** Burning but not drawn last frame: past `most`. */
  left = 0;
  /** The last frame's fires that could be drawn in detail, by their height on screen, px. */
  private tall = new Float32Array(256);
  private talls = 0;
  /** At least this tall on screen, px, to be drawn in detail: the `MAX_NEAR` largest of the last frame. */
  private nearPx = GLOW_PX;
  private readonly pose: FirePose = { x: 0, y: 0, z: 0, f: [1, 0, 0], u: [0, 1, 0], scale: 1, length: NaN };
  /** Drawn last frame: in detail, as glows. */
  near = 0;
  far = 0;
  // The frame's scratch: the fire's point, the billboard's right and up.
  private px = 0;
  private py = 0;
  private pz = 0;
  private bx = 1;
  private bz = 0;
  private ux = 0;
  private uy = 1;
  private uz = 0;
  private out: VertexBuffer | null = null;

  /** Appends every fire burning at `v.t` to `out`; returns how many were drawn. */
  build(f: Fires, v: FireView, out: VertexBuffer): number {
    this.near = 0;
    this.far = 0;
    this.left = 0;
    this.talls = 0;
    if (!f.count) return 0;
    this.out = out;
    let n = 0;
    burningAt(f, v.t, Infinity, (k) => {
      if (n >= this.most) {
        if (!v.shown || v.shown(f.person[k])) this.left++;
      } else if (this.one(f, k, v)) n++;
    });
    this.nearPx = this.talls > MAX_NEAR ? Math.max(GLOW_PX, this.tall.subarray(0, this.talls).sort()[this.talls - MAX_NEAR]) : GLOW_PX;
    return n;
  }

  /** Whether a fire `px` tall on screen is drawn in detail: among the largest, by the frame before. */
  private inDetail(px: number): boolean {
    if (px < GLOW_PX) return false;
    if (this.talls === this.tall.length) {
      const more = new Float32Array(this.tall.length * 2);
      more.set(this.tall);
      this.tall = more;
    }
    this.tall[this.talls++] = px;
    return px >= this.nearPx && this.near < MAX_NEAR;
  }

  private one(f: Fires, k: number, v: FireView): boolean {
    if (v.shown && !v.shown(f.person[k])) return false;
    const p = this.pose;
    const body = f.body[k] as FireBody;
    p.scale = 1;
    p.length = NaN;
    if (!v.poseOf(f.person[k], body, p)) return false;
    if (v.matchOf && !burnsIn(f, k, v.matchOf())) return false;
    const flood = f.flood && f.flood[k] === 1;
    const person = !flood && body === FireBody.Ground && p.length < PERSON_M;
    let a = f.local[k * 3];
    let b = f.local[k * 3 + 1];
    let c = f.local[k * 3 + 2];
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) {
      [a, b, c] = flood ? FLOOD_PLACE : person ? [0, p.length / 2, 0] : DEFAULT_PLACE[body];
      // A numbered zone (World of Warships' fire and flood zones): its own stretch of the hull, so two fires at once
      // burn apart. Zone 1 forward, the last aft, the rest evenly between (the game numbers them, it does not name them).
      const zone = f.zone ? f.zone[k] : 0;
      const zones = f.zones ? f.zones[flood ? 1 : 0] : 0;
      if (zone > 0 && zones > 1) a = zoneAlong(zone, zones, p.length);
    }
    // Water comes in at the waterline, whatever height the hit that let it in struck.
    if (flood) b = Math.min(b, FLOOD_PLACE[1]);
    const m = v.units * (p.scale > 0 ? p.scale : 1);
    // Right = forward x up (`figures/kit.ts` poseFrame).
    const fx = p.f[0], fy = p.f[1], fz = p.f[2];
    const ux = p.u[0], uy = p.u[1], uz = p.u[2];
    const rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
    this.px = p.x + (fx * a + ux * b + rx * c) * m;
    this.py = p.y + (fy * a + uy * b + ry * c) * m;
    this.pz = p.z + (fz * a + uz * b + rz * c) * m;
    // A billboard turned to the eye about the vertical: right is level, across the line of sight.
    let dx = this.px - v.eye[0];
    let dy = this.py - v.eye[1];
    let dz = this.pz - v.eye[2];
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    const hl = Math.hypot(dx, dz);
    this.bx = hl > 1e-6 ? -dz / hl : 1;
    this.bz = hl > 1e-6 ? dx / hl : 0;
    // The puffs' up: across the line of sight too (they face the eye from above as well).
    this.ux = -this.bz * dy;
    this.uy = this.bz * dx - this.bx * dz;
    this.uz = this.bx * dy;
    const ul = Math.hypot(this.ux, this.uy, this.uz) || 1;
    this.ux /= ul;
    this.uy /= ul;
    this.uz /= ul;
    if (this.uy < 0) {
      this.ux = -this.ux;
      this.uy = -this.uy;
      this.uz = -this.uz;
    }
    const flame = person ? p.length : FLAME_M[body];
    const H = flame * m;
    const trueH = flame * v.units;
    const ps = v.pixelSize(this.px, this.py, this.pz);
    const seed = (k * 0.6180339887) % 1;
    // Small on screen at true size: a glow on the figure as drawn.
    if (!this.inDetail(ps > 0 ? trueH / ps : Infinity)) {
      const s = Math.max(trueH * 0.35, GLOW_MIN_PX * ps * 0.8);
      // The smaller the fire is on screen, the fainter: 130 of them over a far town were 130 yellow squares (2026-12-21).
      const faint = ps > 0 ? Math.max(GLOW_LEAST, Math.min(1, trueH / ps / GLOW_PX)) : 1;
      const flick = 0.85 + 0.15 * Math.sin(v.t * 9 + seed * 40);
      // Lifted half a flame (the figure's drawn size) above the point: over the deck of a figure kept big far off.
      this.glow(flood ? s * 0.3 : Math.max(s * 0.6, H * 0.5), s * flick, flood ? WATER_GLOW : GLOW, 0.95 * faint);
      this.far++;
      return true;
    }
    if (flood) {
      // Spray gushing up and falling back, low and wide; foam spreading on the water about it.
      const w1 = 0.8 + 0.2 * Math.sin(v.t * 7 + seed * 31);
      const w2 = 0.75 + 0.25 * Math.sin(v.t * 10 + seed * 17);
      this.tongue(H * 0.9, H * 0.45 * w1, SPRAY, 0.75);
      this.tongue(H * 0.45, H * 0.3 * w2, SPRAY_CORE, 0.9);
      for (let i = 0; i < PUFFS; i++) {
        const ph = (v.t * 0.35 + i / PUFFS + seed) % 1;
        this.puff(H * 0.05, H * 0.6 * (ph - 0.5), H * (0.3 + 0.9 * ph), FOAM, 0.5 * (1 - ph));
      }
      this.near++;
      return true;
    }
    // The flame: two tongues, the inner hotter, flickering out of step.
    const w1 = 0.85 + 0.15 * Math.sin(v.t * 11 + seed * 31);
    const w2 = 0.8 + 0.2 * Math.sin(v.t * 15 + seed * 17);
    this.tongue(H * 0.55, H * w1, OUTER, 0.85);
    this.tongue(H * 0.3, H * 0.62 * w2, INNER, 0.95);
    // The smoke: puffs rising from it and spreading, fading as they go.
    for (let i = 0; i < PUFFS; i++) {
      const ph = (v.t * 0.22 + i / PUFFS + seed) % 1;
      const r = H * (0.35 + 1.3 * ph);
      const up = H * (0.7 + 5.5 * ph);
      const drift = H * 1.2 * ph;
      this.puff(up, drift, r, SMOKE, 0.55 * (1 - ph) * Math.min(1, ph * 6));
    }
    this.near++;
    return true;
  }

  /** A flame's tongue: wide at its foot, pointed at its tip, upright. */
  private tongue(w: number, h: number, col: [number, number, number], alpha: number): void {
    const o = this.out!;
    const x = this.px, y = this.py, z = this.pz;
    const hw = w / 2;
    const bx = this.bx * hw, bz = this.bz * hw;
    const mid = h * 0.4;
    // Foot left, foot right, waist left, waist right, tip.
    const r = col[0], g = col[1], b = col[2];
    o.vertex(x - bx * 0.7, y, z - bz * 0.7, r, g, b, alpha);
    o.vertex(x + bx * 0.7, y, z + bz * 0.7, r, g, b, alpha);
    o.vertex(x + bx, y + mid, z + bz, r, g, b, alpha);
    o.vertex(x - bx * 0.7, y, z - bz * 0.7, r, g, b, alpha);
    o.vertex(x + bx, y + mid, z + bz, r, g, b, alpha);
    o.vertex(x - bx, y + mid, z - bz, r, g, b, alpha);
    o.vertex(x - bx, y + mid, z - bz, r, g, b, alpha);
    o.vertex(x + bx, y + mid, z + bz, r, g, b, alpha);
    o.vertex(x, y + h, z, r, g, b, alpha * 0.6);
  }

  /** A round glow facing the eye, centred `lift` above the fire: bright in the middle, gone at its edge. */
  private glow(lift: number, s: number, col: [number, number, number], alpha: number): void {
    const o = this.out!;
    const cx = this.px + this.ux * lift, cy = this.py + this.uy * lift, cz = this.pz + this.uz * lift;
    const [r, g, b] = col;
    for (let i = 0; i < 6; i++) {
      const c0 = RING[i], c1 = RING[i + 1];
      o.vertex(cx, cy, cz, r, g, b, alpha);
      o.vertex(cx + (this.bx * c0[0] + this.ux * c0[1]) * s, cy + this.uy * c0[1] * s, cz + (this.bz * c0[0] + this.uz * c0[1]) * s, r, g, b, 0);
      o.vertex(cx + (this.bx * c1[0] + this.ux * c1[1]) * s, cy + this.uy * c1[1] * s, cz + (this.bz * c1[0] + this.uz * c1[1]) * s, r, g, b, 0);
    }
  }

  /** A round puff facing the eye, `up` above the fire and drifted `drift` along the level right. */
  private puff(up: number, drift: number, rad: number, col: [number, number, number], alpha: number): void {
    if (alpha <= 0.01) return;
    const o = this.out!;
    const cx = this.px + this.bx * drift, cy = this.py + up, cz = this.pz + this.bz * drift;
    const [r, g, b] = col;
    for (let i = 0; i < 6; i++) {
      const c0 = RING[i], c1 = RING[i + 1];
      o.vertex(cx, cy, cz, r, g, b, alpha);
      o.vertex(cx + (this.bx * c0[0] + this.ux * c0[1]) * rad, cy + this.uy * c0[1] * rad, cz + (this.bz * c0[0] + this.uz * c0[1]) * rad, r, g, b, alpha * 0.4);
      o.vertex(cx + (this.bx * c1[0] + this.ux * c1[1]) * rad, cy + this.uy * c1[1] * rad, cz + (this.bz * c1[0] + this.uz * c1[1]) * rad, r, g, b, alpha * 0.4);
    }
  }
}
