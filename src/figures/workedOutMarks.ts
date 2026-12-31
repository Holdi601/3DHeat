/**
 * A dashed ring under every unit whose place the recording does not hold but its converter worked out
 * (`data/workedOut.ts`), in a light tone of its side's colour, so it stands out from the figure: beside a unit of a recorded place it is seen at once which is which.
 */

import type { VertexBuffer } from '../race/geometry';
import type { Dataset } from '../state/types';
import { workedOutAt, workedOutRows } from '../data/workedOut';
import { deadAt, type Deaths } from '../data/deaths';
import { matchOfSession } from '../data/matchRows';
import { dashedRing } from './lastKnown';
import { emptySample, type MotionModel } from './motion';

/** Metres across a ring, and the least pixels: under a soldier it is seen, under a tank it runs along its sides. */
export const RING_M = 3.2;
const RING_PX = 9;
/** Above the ground, metres, so it is not in it. */
const LIFT_M = 0.12;
const ALPHA = 0.95;
/** How far the side's colour goes to white. */
const PALE = 0.5;

export interface WorkedOutView {
  t: number;
  session: number;
  pixelSize: (x: number, y: number, z: number) => number;
  units: number;
  shown?: ((p: number) => boolean) | null;
  colourOf: (p: number) => readonly number[];
  deaths?: Deaths | null;
  /** The figure's half width in data units, where it is known. */
  halfOf?: (p: number, row: number) => number;
}

export class WorkedOutMarks {
  private readonly s = emptySample();
  private readonly light: [number, number, number] = [0, 0, 0];
  /** Units ringed at the last build. */
  count = 0;

  build(d: Dataset, m: MotionModel, v: WorkedOutView, out: VertexBuffer): number {
    this.count = 0;
    const rows = workedOutRows(d);
    if (!rows) return 0;
    const persons = d.personLabels.length;
    const match = matchOfSession(d, v.session);
    for (let p = 0; p < persons; p++) {
      if (v.shown && !v.shown(p)) continue;
      if (!workedOutAt(d, rows, p, v.t, match) || (v.deaths && deadAt(v.deaths, p, v.t, match)) || m.fadeAt(p, v.t) <= 0) continue;
      if (!m.at(p, v.t, v.session, this.s)) continue;
      // Its track is over: nothing stands there any more.
      const k = m.knotAt(p, v.t);
      if (k === m.start[p + 1] - 1 && v.t > m.times[k]) continue;
      const { x, y, z } = this.s;
      const ps = v.pixelSize(x, y, z);
      const r = Math.max(v.halfOf?.(p, m.knots[k]) ?? 0, (RING_M / 2) * v.units, (RING_PX / 2) * ps);
      const c = v.colourOf(p);
      for (let i = 0; i < 3; i++) this.light[i] = c[i] + (1 - c[i]) * PALE;
      dashedRing(out, x, y + LIFT_M * v.units, z, r, Math.max(r * 0.12, ps * 1.5), this.light, ALPHA);
      this.count++;
    }
    return this.count;
  }
}
