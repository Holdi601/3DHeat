/**
 * The shots of a recording on the globe: tracers, bursts, smoke behind
 * missiles, hits and explosions, worked out by the Match tab's own
 * `WeaponLayer` in the recording's coordinates. `earthUnits.ts` carries them
 * over to the earth together with the figures.
 *
 * The globe's ground is not the game's: vehicles and people are drawn some
 * metres higher or lower than recorded (on a flat map, hundreds). Their shots
 * go with them: what happens near the ground is moved as far as the units that
 * stand there were (`GroundShift`), what flies high stays where it was.
 */

import type { FigureReplay } from '../figures/replay';
import { InstanceBatches, meshOf } from '../figures/instances';
import type { MotionModel } from '../figures/motion';
import { VertexBuffer } from '../race/geometry';
import { WeaponLayer, type LiveBoxes } from '../render/weapons';
import type { Dataset } from '../state/types';
import type { Vec3d } from './geodesy';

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

export class EarthShots {
  private readonly layer = new WeaponLayer();
  /** Seven floats a vertex: place (the recording's coordinates), colour, alpha. */
  readonly tris = new VertexBuffer();
  /** Fireballs and smoke, an instance each. */
  readonly balls = new InstanceBatches();
  /** Things drawn in the last build. */
  count = 0;

  clear(): void {
    this.tris.reset();
    this.balls.reset();
    this.count = 0;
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
  }
}
