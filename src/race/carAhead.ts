/**
 * How far the next car ahead is, metre for metre, in a session file that holds the other cars: measured from where
 * they were at that moment. 0 with nobody ahead, as iRacing's own `CarDistAhead` has it.
 */

import type { LapTrace } from './lap';

/** Further ahead than this (m) is nobody: more than a second at any speed a car reaches. */
const FAR = 150;
/** Two samples of another car further apart than this (s) are a hole, not a drive. */
const HOLE = 1;

type Track = Record<string, Float32Array>;

/**
 * Adds `carAhead` to the laps of the session's own car. `starts`: when each lap begins on the clock of `others`, where
 * the file says so. Without it a clock that starts with the first lap is only believed where that lap is no whole one: a
 * recording begins on the grid or on the way out of the pits, and a reader that leaves out so short a piece leaves the
 * others' clock running through it (seen 2026-12-31: every car of a race was looked for where it had been on the grid).
 */
export function markCarsAhead(laps: LapTrace[], others: Track[], starts: readonly (number | undefined)[] = []): void {
  if (!others.length || (starts[0] === undefined && laps[0]?.complete)) return;
  let start = starts[0] ?? 0;
  for (let k = 0; k < laps.length; k++) {
    const c = laps[k].channels;
    const n = laps[k].count;
    if (k > 0) {
      const p = laps[k - 1].channels;
      const e = laps[k - 1].count - 1;
      const told = starts[k];
      start = told ?? start + p.time[e];
      // Each lap's clock starts at 0: only where it goes on from the one before is its place on the shared clock known.
      if (told === undefined && Math.hypot(c.x[0] - p.x[e], c.z[0] - p.z[e]) > 5 + 0.2 * (p.speed?.[e] ?? 0)) return;
    }
    const ahead = new Float32Array(n);
    for (const o of others) {
      let j = 0;
      for (let i = 0; i < n; i++) {
        const t = start + c.time[i];
        while (j < o.time.length - 2 && o.time[j + 1] < t) j++;
        const dt = o.time[j + 1] - o.time[j];
        if (t < o.time[j] || t > o.time[j + 1] || !(dt > 0) || dt > HOLE) continue;
        const f = (t - o.time[j]) / dt;
        const [vx, vz] = [o.x[j + 1] - o.x[j], o.z[j + 1] - o.z[j]];
        const [dx, dz] = [o.x[j] + f * vx - c.x[i], o.z[j] + f * vz - c.z[i]];
        const a = Math.max(0, i - 1);
        const b = Math.min(n - 1, i + 1);
        const [mx, mz] = [c.x[b] - c.x[a], c.z[b] - c.z[a]];
        const m = Math.hypot(mx, mz);
        const d = Math.hypot(dx, dz);
        if (!(m > 0) || d > FAR) continue;
        const forward = (dx * mx + dz * mz) / m;
        // Ahead on the same piece of road and going the same way, not beside it or on the way back.
        if (forward < 2 || Math.sqrt(Math.max(0, d * d - forward * forward)) > 3 + 0.3 * forward || vx * mx + vz * mz <= 0) continue;
        if (!ahead[i] || d < ahead[i]) ahead[i] = d;
      }
    }
    c.carAhead = ahead;
  }
}
