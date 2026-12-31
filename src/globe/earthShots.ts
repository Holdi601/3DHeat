/**
 * The shots of a recording on the globe: tracers, bursts, smoke behind
 * missiles, hits, explosions and burning units, worked out by the Match tab's
 * own `WeaponLayer` and `FireLayer` in the recording's coordinates. `earthUnits.ts` carries them
 * over to the earth together with the figures.
 *
 * The globe's ground is not the game's: vehicles and people are drawn some
 * metres higher or lower than recorded (on a flat map, hundreds). Their shots
 * go with them: what happens near the ground is moved as far as the units that
 * stand there were (`GroundShift`), what flies high stays where it was.
 */

import { FireBody, firesSoon } from '../data/fires';
import { matchOfRow } from '../data/matchRows';
import { FireLayer, MAX_FIRES } from '../figures/fires';
import { HitMarkLayer, hitMarksStep, MAX_MARKS } from '../figures/hitmarks';
import type { FigureReplay } from '../figures/replay';
import { InstanceBatches, meshOf } from '../figures/instances';
import type { MotionModel } from '../figures/motion';
import { VertexBuffer } from '../race/geometry';
import { NearMissLayer } from '../render/nearMissLines';
import { WeaponLayer, type LiveBoxes } from '../render/weapons';
import type { Dataset } from '../state/types';
import type { Vec3d } from './geodesy';

/** In the desktop app every fire is drawn, however many. */
const inApp = '__TAURI_INTERNALS__' in globalThis;

/** A square this wide shares one shift, metres. */
const SQUARE_M = 2000;
/** Up to this high over the units standing there things move all the way with them, from `HIGH_M` on not at all. */
const LOW_M = 5;
const HIGH_M = 40;

interface Square {
  i: number;
  j: number;
  /** The recorded height of what stands there, and how far it was moved, metres (sums until asked). */
  height: number;
  shift: number;
  n: number;
}

/** How far things near the ground are drawn above or below where they were recorded. */
export class GroundShift {
  private readonly squares = new Map<string, Square>();
  private readonly asked = new Map<string, Square | null>();
  private any = false;
  private readonly side: number;

  /** `units`: the recording's units in a metre. */
  constructor(units: number) {
    this.side = SQUARE_M * units;
  }

  reset(): void {
    this.squares.clear();
    this.asked.clear();
    this.any = false;
  }

  /** Something standing at x, z, recorded at a height and drawn `shift` metres higher. */
  add(x: number, z: number, height: number, shift: number): void {
    const i = Math.floor(x / this.side);
    const j = Math.floor(z / this.side);
    const k = `${i},${j}`;
    let s = this.squares.get(k);
    if (!s) this.squares.set(k, (s = { i, j, height: 0, shift: 0, n: 0 }));
    s.height += height;
    s.shift += shift;
    s.n++;
    if (Math.abs(shift) > 0.05) this.any = true;
  }

  /** The square of a place, or the nearest that has something standing. */
  private near(x: number, z: number): Square | null {
    const i = Math.floor(x / this.side);
    const j = Math.floor(z / this.side);
    const k = `${i},${j}`;
    let s = this.asked.get(k);
    if (s === undefined) {
      s = this.squares.get(k) ?? null;
      let best = Infinity;
      if (!s)
        for (const o of this.squares.values()) {
          const d = (o.i - i) ** 2 + (o.j - j) ** 2;
          if (d < best) {
            best = d;
            s = o;
          }
        }
      this.asked.set(k, s);
    }
    return s;
  }

  /** Metres to move something recorded at a height by. */
  at(x: number, z: number, height: number): number {
    if (!this.any) return 0;
    const s = this.near(x, z);
    if (!s) return 0;
    const k = Math.max(0, Math.min(1, (HIGH_M - (height - s.height / s.n)) / (HIGH_M - LOW_M)));
    return (s.shift / s.n) * k * k * (3 - 2 * k);
  }
}

export interface ShotsView {
  time: number;
  session: number;
  /** The eye and the point instances are relative to, in the recording's coordinates. */
  eye: Vec3d;
  origin: Vec3d;
  pixelSize: (x: number, y: number, z: number) => number;
  motion: MotionModel | null;
  colour: (person: number) => [number, number, number];
  shown?: Uint8Array | null;
}

/** How the marks of hits look (the Match tab's own settings, `TeamSettings`). */
export interface MarksLook {
  /** Seconds a mark stays; Infinity: as long as the unit is there. */
  seconds: number;
  float: boolean;
  hide: number;
  scale: number;
}

/** Work on the hit marks in one frame while they are made, ms. */
const MARK_MS = 2;
/** Half as wide as a near miss's line, pixels. */
const LINE_PX = 1.1;

export class EarthShots {
  private readonly layer = new WeaponLayer();
  /** Seven floats a vertex: place (the recording's coordinates), colour, alpha. */
  readonly tris = new VertexBuffer();
  /** Fireballs and smoke, an instance each. */
  readonly balls = new InstanceBatches();
  /** Things drawn in the last build. */
  count = 0;
  /** Vertices of `tris` that are where they were recorded; the fires after them already go with their units. */
  recorded = 0;
  /** From this vertex on `tris` are relative to the origin of the build: marks of a few centimetres, far from the recording's middle. */
  near = 0;
  /** The marks of the hits are still being worked out. */
  pending = false;
  /** Marks drawn in the last build. */
  marked = 0;
  private readonly marks = new HitMarkLayer(inApp ? Infinity : MAX_MARKS);
  private readonly misses = new NearMissLayer();
  private readonly fires = new FireLayer(inApp ? Infinity : MAX_FIRES);

  clear(): void {
    this.tris.reset();
    this.balls.reset();
    this.count = 0;
    this.recorded = 0;
    this.near = 0;
    this.marked = 0;
    this.pending = false;
  }

  build(d: Dataset, figures: FigureReplay, live: LiveBoxes, v: ShotsView): void {
    this.clear();
    const { shown } = v;
    this.count = this.layer.build(
      d,
      {
        t: v.time,
        session: v.session,
        eye: v.eye,
        pixelSize: v.pixelSize,
        motion: v.motion,
        kindOfRow: (row) => figures.kindOf(d, row),
        colorOfPerson: v.colour,
        balls: { batches: this.balls, origin: v.origin },
        figureMesh: (k) => {
          const f = figures.templateOf(k);
          return f ? meshOf(f) : null;
        },
        rowShown: shown ? (row) => !d.personId || shown[d.personId[row]] !== 0 : undefined,
      },
      live,
      this.tris,
    );
    this.recorded = this.near = this.tris.count;
  }

  /** Lines from the shooter to what a shot passed closely. After `build`: they are where they were recorded, too. */
  missed(d: Dataset, v: ShotsView): void {
    const lines = this.misses.build(d, v.time, v.session, null, 0);
    if (!lines) return;
    const { data } = lines;
    const { eye } = v;
    for (let i = 0; i + 1 < lines.count; i += 2) {
      const a = i * 7;
      const b = a + 7;
      const dir = [data[b] - data[a], data[b + 1] - data[a + 1], data[b + 2] - data[a + 2]];
      const corner: number[][] = [];
      for (const o of [a, b]) {
        const [x, y, z] = [data[o], data[o + 1], data[o + 2]];
        // Across the line and across the line of sight: as wide from every side.
        const s = [eye[0] - x, eye[1] - y, eye[2] - z];
        const c = [dir[1] * s[2] - dir[2] * s[1], dir[2] * s[0] - dir[0] * s[2], dir[0] * s[1] - dir[1] * s[0]];
        const k = (LINE_PX * v.pixelSize(x, y, z)) / (Math.hypot(c[0], c[1], c[2]) || 1);
        corner.push([x + c[0] * k, y + c[1] * k, z + c[2] * k], [x - c[0] * k, y - c[1] * k, z - c[2] * k]);
      }
      for (const q of [0, 1, 2, 2, 1, 3]) this.tris.vertex(corner[q][0], corner[q][1], corner[q][2], data[a + 3], data[a + 4], data[a + 5], data[a + 6]);
    }
    this.count++;
    this.recorded = this.near = this.tris.count;
  }

  /** The holes and scorches of the hits so far, on the figures as they are drawn. The last of a build. */
  mark(d: Dataset, figures: FigureReplay, units: number, look: MarksLook, v: ShotsView): void {
    this.near = this.tris.count;
    const marks = hitMarksStep(d, MARK_MS);
    this.pending = !marks;
    if (!marks?.count || !d.personId) return;
    const placed = new Map<number, (typeof figures.placed)[number]>();
    for (const e of figures.placed) if (e.row >= 0) placed.set(d.personId[e.row], e);
    const [ox, oy, oz] = v.origin;
    this.marked = this.marks.build(
      marks,
      {
        t: v.time,
        seconds: look.seconds,
        float: look.float,
        hide: look.hide,
        markScale: look.scale,
        session: v.session,
        eye: [v.eye[0] - ox, v.eye[1] - oy, v.eye[2] - oz],
        pixelSize: (x, y, z) => v.pixelSize(x + ox, y + oy, z + oz),
        units,
        dataset: d,
        kindOfRow: (row) => figures.kindOf(d, row),
        poseOf: (p, _, out) => {
          const e = placed.get(p);
          if (!e) return false;
          out.x = e.fr.o[0] - ox;
          out.y = e.fr.o[1] - oy;
          out.z = e.fr.o[2] - oz;
          for (let k = 0; k < 3; k++) {
            out.f[k] = e.fr.f[k];
            out.u[k] = e.fr.u[k];
          }
          out.scale = e.scale / units;
          out.row = e.row;
          out.kind = e.shown ? e.kind : '';
          out.real = e.shown;
          out.limbs = e.limbs;
          return true;
        },
      },
      this.tris,
    );
    this.count += this.marked;
  }

  /** Flames and smoke (or water coming in) on the units that burn, where the units are drawn. After `build`. */
  burn(d: Dataset, figures: FigureReplay, live: LiveBoxes, places: ArrayLike<number>, units: number, v: ShotsView): void {
    const fires = firesSoon(d);
    if (!fires.count || !d.personId) return;
    let row = -1;
    const of = new Map<number, number>();
    for (let i = 0; i < live.count; i++) if (live.rows[i] >= 0) of.set(d.personId[live.rows[i]], i);
    this.count += this.fires.build(
      fires,
      {
        t: v.time,
        eye: v.eye,
        pixelSize: v.pixelSize,
        units,
        matchOf: () => matchOfRow(d, row),
        poseOf: (p, body, out) => {
          const i = of.get(p);
          if (i === undefined) return false;
          row = live.rows[i];
          const o = i * live.stride;
          const yaw = Math.PI - live.cubes[o + 6];
          const pitch = body === FireBody.Air && Number.isFinite(live.cubes[o + 7]) ? live.cubes[o + 7] : 0;
          const [sy, cy, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
          out.x = places[i * 3];
          out.y = places[i * 3 + 1];
          out.z = places[i * 3 + 2];
          out.f = [sy * cp, sp, cy * cp];
          out.u = [-sy * sp, cp, -cy * sp];
          out.scale = figures.drawnScale.get(p) ?? 1;
          out.length = figures.drawnLength.get(p) ?? NaN;
          return true;
        },
      },
      this.tris,
    );
    this.near = this.tris.count;
  }
}
