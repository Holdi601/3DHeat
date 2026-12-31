/**
 * The game's own ground under what flies low, and how that carries over to the
 * globe's.
 *
 * The real ground is not the game's: on airfields of recorded missions the two
 * are up to 20 m apart. At its recorded height a parked aircraft hung in the
 * air or stood in the earth, and one landing touched down in nothing. So an
 * aircraft near the ground keeps its height over the ground, not over the sea.
 *
 * How high it is over the game's ground says the recording (a column such as
 * Tacview's `AGL`), or else the aircraft themselves: one that stands still for
 * some seconds, and rolls on from there, is on the ground, and so are vehicles.
 * Those places tell the ground of everything that flies low near them.
 */

import type { MotionModel } from '../figures/motion';
import { gearColumns } from '../figures/gearstate';
import { Domain } from '../figures/symbolClass';
import type { EarthPlace } from './earthPlace';

/** An aircraft's middle over the ground it stands on, metres: what a game says of its parked aircraft (1.4 to 2.5 m). */
export const REST_M = 1.8;
/** Standing still: less than this moved, metres, for as many seconds. */
const STILL_M = 0.3;
const STILL_S = 3;
/** Rolling: slower than this over the ground, and up or down, metres a second. */
const ROLL_MS = 35;
const ROLL_UP_MS = 1.5;
/** Nothing is this fast right after it rolled, metres a second. */
const FAST_MS = 90;
/** The highest airfields of the world lie lower, metres. */
const HIGHEST_M = 4500;
/** Seconds between two samples up to which the ground goes evenly from one to the other. */
const LONG_S = 5;
/** A cell of known ground, metres; one tells of the ground up to `NEAR` cells off whole, from `FAR` on not at all. */
const CELL_M = 200;
const NEAR = 8;
const FAR = 20;
/** Up to this high over the ground all of the difference counts, metres; it is gone `FADE` times the difference higher, at least at `GONE_M`. */
const LOW_M = 5;
const GONE_M = 60;
const FADE = 8;

const smooth = (k: number) => {
  const c = Math.max(0, Math.min(1, k));
  return c * c * (3 - 2 * c);
};

/**
 * How far something recorded at a height over the game's ground `floor` is
 * drawn higher over the globe's ground `ground` than recorded, metres: all of
 * the difference on the ground, none high up, no step between.
 */
export function lowLift(height: number, floor: number, ground: number, share = 1): number {
  const off = ground - floor;
  const gone = Math.max(GONE_M, Math.abs(off) * FADE);
  return off * share * (1 - smooth((height - floor - LOW_M) / (gone - LOW_M)));
}

/** The game's ground at a place: its height, and how much it is worth (0 to 1). */
export interface Floor {
  height: number;
  share: number;
}

export class GameGround {
  private readonly agl: ((row: number) => number) | null;
  /** By knot: 1 while an aircraft stands or rolls on the ground. */
  private readonly rolls: Uint8Array;
  /** Known ground by cell: the sum of its heights and how many; then the same looked up for any cell. */
  private readonly cells = new Map<number, [number, number]>();
  private readonly found = new Map<number, Floor>();
  /** Cells with a ship in or beside them: a deck is no ground. */
  private readonly ships = new Set<number>();
  private readonly side: number;

  private constructor(
    private readonly model: MotionModel,
    private readonly place: EarthPlace,
  ) {
    this.agl = gearColumns(model.d)?.agl ?? null;
    this.rolls = new Uint8Array(model.knots.length);
    this.side = CELL_M * model.units;
  }

  private static key(i: number, j: number): number {
    return i * 2_097_152 + j;
  }

  private cell(row: number): number {
    const { px, pz } = this.model.d;
    return GameGround.key(Math.floor(px[row] / this.side), Math.floor(pz[row] / this.side));
  }

  private know(row: number, height: number): void {
    const k = this.cell(row);
    const c = this.cells.get(k);
    if (c) {
      c[0] += height;
      c[1]++;
    } else this.cells.set(k, [height, 1]);
  }

  /** Works it out, yielding now and then. `domain`: what kind of thing a unit is. */
  static *make(model: MotionModel, place: EarthPlace, domain: (person: number) => number): Generator<void, GameGround, void> {
    const g = new GameGround(model, place);
    const { start, knots, times, d } = model;
    const { py } = d;
    const persons = start.length - 1;
    const aircraft: number[] = [];
    for (let p = 0; p < persons; p++) {
      if ((p & 255) === 255) yield;
      const a = start[p];
      const b = start[p + 1];
      if (b <= a) continue;
      const dom = domain(p);
      if (dom === Domain.Air || dom === Domain.Heli) aircraft.push(p);
      else if (dom === Domain.Ground)
        for (let k = a; k < b; k++) {
          if ((k & 4095) === 4095) yield;
          g.know(knots[k], place.height(py[knots[k]]));
        }
      else if (dom === Domain.Sea)
        for (let k = a; k < b; k++) {
          if ((k & 4095) === 4095) yield;
          const c = g.cell(knots[k]);
          if (g.ships.has(c)) continue;
          for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) g.ships.add(c + i * 2_097_152 + j);
        }
    }
    let since = 0;
    for (const p of aircraft) {
      const a = start[p];
      const b = start[p + 1];
      // The recording says it itself.
      if (g.agl && Number.isFinite(g.agl(knots[a]))) continue;
      for (let k = a; k < b; ) {
        const to = g.still(k, b);
        if (times[to] - times[k] < STILL_S) {
          k++;
          since++;
        } else {
          let from = k;
          while (from > a && !g.rolls[from - 1] && g.rolling(from - 1)) from--;
          let end = to;
          while (end + 1 < b && g.rolling(end)) end++;
          // One that hangs in the sky and flies on at full speed is a recording that stopped for a while, no landing.
          const real = place.height(py[knots[k]]) < HIGHEST_M && !(from > a && g.speed(from - 1) > FAST_MS) && !(end + 1 < b && g.speed(end) > FAST_MS);
          if (real) for (let i = from; i <= end; i++) {
            if (g.ships.has(g.cell(knots[i]))) continue;
            g.rolls[i] = 1;
            g.know(knots[i], place.height(py[knots[i]]) - REST_M);
          }
          since += end - from + 1;
          k = end + 1;
        }
        if (since > 8192) {
          since = 0;
          yield;
        }
      }
    }
    return g;
  }

  /** The last knot up to which a unit stays where it is at knot `k`. */
  private still(k: number, end: number): number {
    const { knots, d, units } = this.model;
    const { px, py, pz } = d;
    const r = knots[k];
    const reach = STILL_M * units;
    let i = k;
    while (i + 1 < end && !this.model.end[i]) {
      const q = knots[i + 1];
      if (Math.abs(px[q] - px[r]) > reach || Math.abs(py[q] - py[r]) > reach || Math.abs(pz[q] - pz[r]) > reach) break;
      i++;
    }
    return i;
  }

  /** From knot `k` to the next one, metres a second over the ground; 0 where it does not go on. */
  private speed(k: number): number {
    const { knots, times, d, units, end } = this.model;
    const dt = times[k + 1] - times[k];
    return end[k] || !(dt > 0) ? 0 : Math.hypot(d.px[knots[k + 1]] - d.px[knots[k]], d.pz[knots[k + 1]] - d.pz[knots[k]]) / (units * dt);
  }

  /** Whether from knot `k` to the next one it goes as on wheels. */
  private rolling(k: number): boolean {
    const { knots, times, d, units, end } = this.model;
    const dt = times[k + 1] - times[k];
    return !end[k] && dt > 0 && this.speed(k) < ROLL_MS && Math.abs(d.py[knots[k + 1]] - d.py[knots[k]]) < ROLL_UP_MS * units * dt;
  }

  /** What the known ground around says of a cell, nearest first. */
  private around(i: number, j: number): Floor {
    const k = GameGround.key(i, j);
    let f = this.found.get(k);
    if (f) return f;
    f = { height: 0, share: 0 };
    let sum = 0;
    let weight = 0;
    for (let r = 0; r <= FAR; r++) {
      for (let a = -r; a <= r; a++)
        for (let b = -r; b <= r; b += Math.abs(a) === r ? 1 : Math.max(1, 2 * r)) {
          const c = this.cells.get(GameGround.key(i + a, j + b));
          if (!c) continue;
          const w = 1 / (0.05 + a * a + b * b);
          sum += w * (c[0] / c[1]);
          weight += w;
          if (!f.share) f.share = 1 - smooth((r - NEAR) / (FAR - NEAR));
        }
      // The nearest, and those around it.
      if (weight && r > 1.5 / Math.sqrt(weight)) break;
    }
    if (weight) f.height = sum / weight;
    if (this.found.size > 100_000) this.found.clear();
    this.found.set(k, f);
    return f;
  }

  /** What the aircraft and vehicles seen on the ground say of a place: between the cells' middles, so nothing steps at their borders. */
  private near(x: number, z: number, out: Floor): void {
    out.height = 0;
    out.share = 0;
    if (!this.cells.size) return;
    const fx = x / this.side - 0.5;
    const fz = z / this.side - 0.5;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    let height = 0;
    for (let c = 0; c < 4; c++) {
      const u = c & 1 ? fx - i : 1 - fx + i;
      const v = c & 2 ? fz - j : 1 - fz + j;
      const f = this.around(i + (c & 1), j + (c >> 1));
      out.share += u * v * f.share;
      height += u * v * f.share * f.height;
    }
    if (out.share > 0) out.height = height / out.share;
  }

  /** The game's ground at one of an aircraft's own samples, as itself says; NaN when it does not. */
  private own(k: number): number {
    const r = this.model.knots[k];
    const h = this.place.height(this.model.d.py[r]);
    const a = this.agl ? this.agl(r) : NaN;
    if (Number.isFinite(a)) return h - Math.max(0, a);
    return this.rolls[k] ? h - REST_M : NaN;
  }

  /** The game's ground under an aircraft at a moment, where it is then (the recording's x and z); false when nothing is known of it. */
  under(person: number, t: number, x: number, z: number, out: Floor): boolean {
    const m = this.model;
    const k = m.knotAt(person, t);
    if (k < 0) return false;
    out.share = 1;
    const a = this.own(k);
    if (m.end[k] || k + 1 >= m.start[person + 1] || t <= m.times[k]) {
      out.height = a;
      if (a === a) return true;
      this.near(x, z, out);
      return out.share > 0.001;
    }
    const b = this.own(k + 1);
    const step = m.times[k + 1] - m.times[k];
    const f = Math.min(1, (t - m.times[k]) / step);
    // Over a long step the ground between its ends is not known from them, unless it stood there.
    if (a === a && b === b && (step < LONG_S || Math.abs(a - b) < 1)) {
      out.height = a + (b - a) * f;
      return true;
    }
    this.near(x, z, out);
    // From what it said itself over to what the others say.
    const own = a === a ? 1 - Math.min(1, (f * step) / LONG_S) : 0;
    const next = b === b ? 1 - Math.min(1, ((1 - f) * step) / LONG_S) : 0;
    const told = Math.max(own, next);
    if (told > 0) {
      const h = own >= next ? a : b;
      const rest = (1 - told) * out.share;
      out.height = (h * told + out.height * rest) / (told + rest);
      out.share = told + rest;
    }
    return out.share > 0.001;
  }
}
