/**
 * The native viewport's stall watch (FB12-R1). The page reads the viewport's
 * snapshot after every frame it sends, and the snapshot is answered at once
 * from a copy, whether or not the viewport's thread still draws. A thread
 * that stopped drawing without saying so (a surface it cannot set up again, a
 * driver wait that never ends) left the picture frozen for good. Here: frames
 * sent while shown, and the last packet drawn (`lastSeq`) has not moved for
 * `STALL_MS`, is a viewport stalled - handed to the web engine like a lost one.
 *
 * Time in which the page itself stood still does not count: it read no answer then, and a viewport that had drawn
 * everything was let go right after a long calculation.
 */

/** Longer than the viewport's own bounded waits (its catch-up with the GPU is at most 20 s). */
export const STALL_MS = 25_000;
/** Between two looks at most this much counts: a longer pause is the page's own, not the viewport's. */
export const LOOK_MS = 1000;

export class StallWatch {
  private drawn = -1;
  /** When the first frame was sent that the viewport has not drawn yet; null while it keeps up. */
  private waitingSince: number | null = null;
  /** When it was last looked at (`stalled`). */
  private looked: number | null = null;

  constructor(private readonly stallMs = STALL_MS) {}

  /** A frame packet went out (`hidden`: the viewport was told not to draw). */
  sent(now: number, hidden: boolean): void {
    if (hidden) this.waitingSince = null;
    else this.waitingSince ??= now;
  }

  /** A snapshot came back: `lastSeq` the last packet the viewport drew. */
  answered(lastSeq: number | undefined, seqSent: number): void {
    const s = lastSeq ?? -1;
    if (s !== this.drawn || s >= seqSent) this.waitingSince = null;
    this.drawn = s;
  }

  /** Why the viewport counts as stalled at `now`, or null. */
  stalled(now: number, hidden: boolean): string | null {
    const still = this.looked === null ? 0 : now - this.looked - LOOK_MS;
    this.looked = now;
    if (still > 0 && this.waitingSince !== null) this.waitingSince += still;
    if (hidden || this.waitingSince === null) return null;
    const ms = now - this.waitingSince;
    return ms >= this.stallMs ? `the viewport drew nothing for ${Math.round(ms / 1000)} s` : null;
  }
}
