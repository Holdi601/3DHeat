/**
 * Rows that came ahead of a gap, until the gap is filled (`liveWorker.ts`): a member's packet lost or refused on the
 * way, or rows arriving while its snapshot downloads, must not cost the rows after them too, or every resend would
 * leave a new hole behind it.
 */

import type { LiveRow } from './protocol';
import type { LiveTable } from './table';

export class AheadRows {
  private readonly runs = new Map<number, LiveRow[]>();
  private n = 0;

  /** `max`: rows kept at most (past it the furthest ahead go: asked for again). */
  constructor(private readonly max = 400_000) {}

  get rows(): number {
    return this.n;
  }

  /** The first row kept ahead (Infinity: none). */
  get first(): number {
    let f = Infinity;
    for (const k of this.runs.keys()) f = Math.min(f, k);
    return f;
  }

  keep(from: number, rows: LiveRow[]): void {
    const had = this.runs.get(from);
    if (had && had.length >= rows.length) return;
    this.n += rows.length - (had?.length ?? 0);
    this.runs.set(from, rows);
    for (const k of [...this.runs.keys()].sort((a, b) => b - a)) {
      if (this.n <= this.max) break;
      this.n -= this.runs.get(k)!.length;
      this.runs.delete(k);
    }
  }

  /** What now joins on to the table (or it has already), added in order. Returns the rows added. */
  drain(t: LiveTable): number {
    let added = 0;
    for (const [from, rows] of [...this.runs].sort((a, b) => a[0] - b[0])) {
      if (from > t.received) break;
      this.runs.delete(from);
      this.n -= rows.length;
      if (from + rows.length > t.received) added += t.add(from, rows);
    }
    return added;
  }
}
