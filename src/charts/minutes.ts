/**
 * The minutes a rate "a minute" divides by: those of the time shown, and of a mark that stands for one match or one
 * stretch of time, that match's or stretch's own. Shared by the charts (`aggregate.ts`) and the dashboards.
 */

export type Stretch = readonly [number, number];

/** What of the time is shown, per match (the data's whole span without matches): stretches of its clock, apart from each other. */
export type Shown = readonly (readonly Stretch[])[];

/** A mark's own time: one match, a stretch of the clock or (`match`) of the time into each match; neither: all of it. */
export interface TimeMark {
  session?: number;
  time?: { lo: number; hi: number; match: boolean };
}

/** Each match's time; one stretch where there are no matches. */
export function playedTime(start: ArrayLike<number> | null | undefined, end: ArrayLike<number> | null | undefined, range: Stretch): Stretch[] {
  return start && end && start.length ? Array.from(start, (a, m) => [a, end[m]] as Stretch) : [range];
}

/** `shown` with only what `keep` leaves of each match. */
export function cutShown(shown: Shown, keep: (match: number) => readonly Stretch[]): Shown {
  return shown.map((parts, m) => {
    if (!parts.length) return parts;
    const by = keep(m);
    return parts.flatMap(([a, b]) => by.map(([c, d]) => [Math.max(a, c), Math.min(b, d)] as const).filter(([lo, hi]) => hi > lo));
  });
}

const long = (parts: readonly Stretch[]) => parts.reduce((s, [a, b]) => s + Math.max(0, b - a), 0);

export function minutesShown(shown: Shown): number {
  return shown.reduce((s, parts) => s + long(parts), 0) / 60;
}

/**
 * The minutes of some marks together, each time counted once. A mark's stretch of time counts whole while only a part
 * of it is shown (never more than is shown): the bar the playhead is in would start each time at a rate of thousands.
 */
export function minutesOfMarks(played: readonly Stretch[], shown: Shown, marks: readonly TimeMark[]): number {
  const by = new Map<number, Map<string, TimeMark['time']>>();
  for (const k of marks) {
    let t = by.get(k.session ?? -1);
    if (!t) by.set(k.session ?? -1, (t = new Map()));
    t.set(k.time ? `${k.time.lo}|${k.time.match}` : '', k.time);
  }
  let s = 0;
  for (const [session, times] of by)
    for (let m = 0; m < played.length; m++) {
      if (session >= 0 && m !== session) continue;
      const here = long(shown[m]);
      if (!here || times.has('')) {
        s += here;
        continue;
      }
      const [a, b] = played[m];
      let own = 0;
      for (const t of times.values()) own += Math.max(0, Math.min(b, t!.hi + (t!.match ? a : 0)) - Math.max(a, t!.lo + (t!.match ? a : 0)));
      s += Math.min(here, own);
    }
  return s / 60;
}
