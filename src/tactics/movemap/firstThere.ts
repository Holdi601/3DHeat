/**
 * Who is first where: from each side's start to every named place of the
 * level, the seconds of the fastest way the movement map allows. A place is
 * reached at the first of its spots.
 */

import type { MoveMap } from "./format";
import { profileFor, fieldFor } from "./query";
import { placeOf, spotX, spotZ, type MoveField } from "./route";

export interface Arrival {
  place: string;
  /** Seconds from each start; Infinity where it is not reached. */
  seconds: number[];
  /** The spot of the place reached first by anyone. */
  at: { x: number; y: number; z: number };
}

/** The starts the map knows: its sides' spawns. */
export function startsOf(m: MoveMap): string[] {
  return m.obs?.origins ?? Object.keys(m.head.spawns ?? {});
}

/** Each named place with its times, the closest races first; a place nobody reaches is left out. */
export function arrivals(m: MoveMap, fields: readonly Pick<MoveField, "t">[]): Arrival[] {
  const names = m.obs?.places ?? [];
  const best = names.map(() => fields.map(() => Infinity));
  const first = names.map(() => ({ t: Infinity, s: -1 }));
  for (let s = 0; s < m.y.length; s++) {
    const p = placeOf(m, s);
    if (p < 0 || p >= names.length) continue;
    fields.forEach((f, k) => {
      const t = f.t[s];
      if (t < best[p][k]) best[p][k] = t;
      if (t < first[p].t) first[p] = { t, s };
    });
  }
  const gap = (a: Arrival) => (a.seconds.length < 2 ? a.seconds[0] : Math.abs(a.seconds[0] - a.seconds[1]));
  return names
    .map((place, p): Arrival | null =>
      first[p].s < 0 ? null : { place, seconds: best[p], at: { x: spotX(m, first[p].s), y: m.y[first[p].s], z: spotZ(m, first[p].s) } },
    )
    .filter((a): a is Arrival => !!a)
    .sort((a, b) => {
      const [ga, gb] = [gap(a), gap(b)];
      return Number.isFinite(ga) || Number.isFinite(gb) ? (Number.isFinite(ga) ? ga : 1e12) - (Number.isFinite(gb) ? gb : 1e12) : 0;
    });
}

/** Works them out from the start (a worker's step: two walks over the whole map). */
export function firstThere(m: MoveMap, cls: string, knife: boolean): Arrival[] {
  const p = profileFor(m, cls, knife);
  return arrivals(m, startsOf(m).map((_, origin) => fieldFor(m, { kind: "spawn", origin }, p)));
}
