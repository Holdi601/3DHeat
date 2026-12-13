/**
 * The session's playback clock is said in the data's own time, not in each viewer's dataset time. A dataset counts
 * its time from its own first row (`timeOrigin`, or `epochMs` for wall-clock data): two viewers of the same live
 * game whose tables began at different rows (a member that joined late, or caught up from a snapshot) had their
 * time 0 seconds apart, and played that far apart on "one" clock - the member clamped to its newest row, then
 * hopping as its table filled in (agent gpu-checks, 2026-12-13, smoke-session-live).
 */

/** The source's own time of a dataset's time 0, seconds (0 without a dataset). */
export function datasetOrigin(d: { epochMs?: number | null; timeOrigin?: number } | null | undefined): number {
  if (!d) return 0;
  if (typeof d.epochMs === 'number' && Number.isFinite(d.epochMs)) return d.epochMs / 1000;
  return typeof d.timeOrigin === 'number' && Number.isFinite(d.timeOrigin) ? d.timeOrigin : 0;
}

/**
 * A clock in this viewer's dataset time read as the source's (`origin()` read on each call: a live table's time 0
 * moves as earlier rows arrive), and back.
 */
export function sharedClock(local: () => number | null, origin: () => number): () => number | null {
  return () => {
    const v = local();
    return v === null ? null : v + origin();
  };
}
