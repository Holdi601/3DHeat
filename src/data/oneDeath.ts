/**
 * One death a destruction. A game may write one destruction many times:
 * War Thunder writes a `death` row and one or more `dead` rows at once, and
 * more `dead` rows while the wreck burns, falls or is hit again - up to a
 * minute later - with the wreck's positions going on at `alive` 0 until it is
 * removed. Counted as they come, one tank lost reads as four, a shot-down
 * aircraft as ten.
 *
 * A track (a person in a session) that has died stays dead until it shows it
 * lives again:
 * - a spawn or revive event;
 * - an alive column above 0, a moment (`SETTLE`) after the death;
 * - where the data has no alive column, a position sample `REVIVE_GAP`
 *   seconds or more after the death (a respawn in a game that writes none).
 * Every death row of a dead track is the same death again. This is the one
 * rule every count of deaths uses (`repeatDeaths` on a table's rows,
 * `DeathOnce` on rows streamed in time order).
 */

/** Seconds after a death in which an alive sample does not count: one taken the same moment. */
export const SETTLE = 0.1;
/** Without an alive column, a sample this many seconds after a death is the unit back in play. */
export const REVIVE_GAP = 5;

export interface DeathRowsInput {
  n: number;
  /** Whether row r is a death (a death, dead, destroyed or crash row: one end). */
  isDeath: (r: number) => boolean;
  /** Whether row r is a spawn or revive. */
  isRevive: (r: number) => boolean;
  /** Whether row r is a position sample of its own track. */
  isPosition: (r: number) => boolean;
  /** The row's track: a person within a session; -1 for none. */
  track: (r: number) => number;
  /** Seconds, row-aligned, any order. */
  time: ArrayLike<number>;
  /** The alive column (1 alive, 0 dead, NaN not said), null where the data has none. */
  alive: ArrayLike<number> | null;
}

/** Whether row r shows its track alive, and how long after a death it must be to count. */
function lifeGap(inp: DeathRowsInput, r: number): number {
  if (inp.isRevive(r)) return 0;
  if (inp.alive) {
    const a = inp.alive[r];
    return a > 0 ? SETTLE : -1;
  }
  return inp.isPosition(r) ? REVIVE_GAP : -1;
}

/**
 * The death rows that repeat a death already counted, marked 1; null when
 * none does. Two passes over the rows: the deaths by track, then the signs of
 * life between them.
 */
export function repeatDeaths(inp: DeathRowsInput): Uint8Array | null {
  const { n, time } = inp;
  // Each track's deaths, in time order.
  const byTrack = new Map<number, number[]>();
  for (let r = 0; r < n; r++) {
    if (!inp.isDeath(r)) continue;
    const k = inp.track(r);
    if (k < 0 || !(time[r] === time[r])) continue;
    let l = byTrack.get(k);
    if (!l) byTrack.set(k, (l = []));
    l.push(r);
  }
  let many = false;
  for (const l of byTrack.values()) {
    if (l.length > 1) many = true;
    l.sort((a, b) => time[a] - time[b] || a - b);
  }
  if (!many) return null;
  // The latest sign of life before each death, from the death before it on: alive again in between.
  const lifeBefore = new Map<number, Float64Array>();
  for (const [k, l] of byTrack) if (l.length > 1) lifeBefore.set(k, new Float64Array(l.length).fill(-Infinity));
  for (let r = 0; r < n; r++) {
    const k = inp.track(r);
    const lb = k >= 0 ? lifeBefore.get(k) : undefined;
    if (!lb || inp.isDeath(r)) continue;
    const gap = lifeGap(inp, r);
    if (gap < 0) continue;
    const t = time[r];
    const l = byTrack.get(k)!;
    // The first death after t: the life sign falls in the stretch before it.
    let lo = 0;
    let hi = l.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (time[l[mid]] <= t) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0 || lo >= l.length) continue;
    // Alive only once far enough past the death before it.
    if (t >= time[l[lo - 1]] + gap && t > lb[lo]) lb[lo] = t;
  }
  const out = new Uint8Array(n);
  let any = false;
  for (const [k, l] of byTrack) {
    const lb = lifeBefore.get(k);
    if (!lb) continue;
    let dead = false;
    for (let j = 0; j < l.length; j++) {
      // A sign of life since the death before: this is a new death.
      if (j > 0 && lb[j] > -Infinity) dead = false;
      if (dead) {
        out[l[j]] = 1;
        any = true;
      } else dead = true;
    }
  }
  return any ? out : null;
}

/**
 * The same rule on rows streamed in time order per track (the mass summary
 * reads files row group by row group): `death` says whether a death row is a
 * new death, `row` hears every other row of the track.
 */
export class DeathOnce {
  private readonly since = new Map<number | string, number>();
  constructor(private readonly hasAlive: boolean) {}

  /** A death row of the track at t: true for a new death, false for the same one again. */
  death(track: number | string, t: number): boolean {
    if (this.since.has(track)) return false;
    this.since.set(track, t);
    return true;
  }

  /** Any other row of the track: a revive, or a sample with its alive value (NaN for none), may bring it back. */
  row(track: number | string, t: number, revive: boolean, position: boolean, alive: number): void {
    const s = this.since.get(track);
    if (s === undefined) return;
    if (revive) this.since.delete(track);
    else if (this.hasAlive ? alive > 0 && t >= s + SETTLE : position && t >= s + REVIVE_GAP) this.since.delete(track);
  }
}
