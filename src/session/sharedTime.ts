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

/** A line's clock (`lineClock`): the time it plays now, eased; `line()` the line's own time now. Null: let go. */
export type LineClock = (() => number | null) & { line: () => number | null };

/**
 * A playback clock from a session's line (`a`: time `t` at the server's time `w`, at `rate`): the time it says
 * now, while `still()` (the play state it was made for holds), else null. Taken over from the clock played
 * before (`prev`, the same play state on a line read anew) without a hop: over half a second, longer for a
 * wider gap, so it plays at no less than half and no more than one and a half times its speed meanwhile.
 */
export function lineClock(
  a: { t: number; w: number; rate: number },
  serverNow: () => number,
  prev: (() => number | null) | null,
  still: () => boolean,
): LineClock {
  const lineAt = (now: number) => a.t + ((now - a.w) / 1000) * a.rate;
  let from: { at: number; dt: number; ms: number } | null = null;
  if (prev) {
    const was = prev();
    const now = serverNow();
    if (was !== null && Math.abs(was - lineAt(now)) < 2 * Math.max(1, Math.abs(a.rate))) {
      const dt = was - lineAt(now);
      from = { at: now, dt, ms: Math.max(500, (2000 * Math.abs(dt)) / Math.max(1e-3, Math.abs(a.rate))) };
    }
  }
  const clock = () => {
    if (!still()) return null;
    const now = serverNow();
    let v = lineAt(now);
    if (from) {
      const u = (now - from.at) / from.ms;
      if (u >= 1) from = null;
      else v += from.dt * (1 - u);
    }
    return v;
  };
  return Object.assign(clock, { line: () => (still() ? lineAt(serverNow()) : null) });
}
