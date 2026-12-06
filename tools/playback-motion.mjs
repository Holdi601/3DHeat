/**
 * Playback measured on each viewer of a session, for the session smoke tests (`smoke-session-cross.mjs`,
 * `smoke-session-sharemany.mjs`).
 *
 * `sample` runs in the page: every frame for `ms`, the playhead the engine drew and when it worked it out
 * (`live.playheadAt`), read as the server's time; then what the viewer plays (range, mode, the line it
 * plays from, the sync's last events). `motionOf` turns that into how evenly the playhead moved against the
 * one clock, the frame times, and the line it played from (data time less the clock, modulo the range when
 * it loops). `apart` says how far each viewer's moment is from the first's, in ms of the clock, a loop's
 * wrap taken into account.
 */

/**
 * In the page: samples a playback for `ms` - the data's (`what` "play", the default), the race replay's
 * ("race") or the tactics board's ("board"): each frame's time, as the frame worked it out.
 */
export function sample(arg) {
  const { ms, what = "play" } = typeof arg === "number" ? { ms: arg } : arg;
  return new Promise((done) => {
    const h = window.__heat3dSession;
    const c = h.client;
    const e = c.engine;
    const store = h.viewer ?? window.__3dheat.useStore;
    const read = () => {
      if (what === "race") {
        const r = h.race.getState().replay;
        return [h.raceClock.time, r.playing ? r.speed : 0];
      }
      if (what === "board") {
        const p = h.plan.getState();
        return [
          p.playing ? (e.boardPlayTime ?? p.playTime) : (p.scrub ?? p.playTime),
          p.playing ? 1 : 0,
        ];
      }
      const tl = store.getState().timeline;
      return [
        e.live.playhead,
        tl.playing ? tl.speed * (tl.reverse ? -1 : 1) : 0,
      ];
    };
    const out = [];
    let lastAt = -1;
    const t0 = performance.now();
    const step = () => {
      const now = performance.now();
      const at = e.live.playheadAt;
      // One row per frame drawn, timed when the frame worked the playhead out (a slow frame's playhead
      // is the time it was made for, not when a later callback reads it); the race's and the board's
      // clocks move in the same frame.
      if (at && at !== lastAt) {
        lastAt = at;
        const [t, rate] = read();
        out.push([at, t, c.clock.now() - (now - at), rate]);
      }
      if (now - t0 < ms) requestAnimationFrame(step);
      else {
        const s = store.getState();
        const ds = s.dataset;
        let range = what === "play" ? (ds?.timeRange ?? [0, 0]) : [0, 0];
        const k = s.team?.session ?? -1;
        if (
          s.mode === "team" &&
          k >= 0 &&
          ds?.sessionStart &&
          k < ds.sessionStart.length &&
          ds.sessionEnd[k] > ds.sessionStart[k]
        )
          range = [ds.sessionStart[k], ds.sessionEnd[k]];
        const view = c.view;
        done({
          rows: out,
          span: [Math.round(t0), Math.round(now)],
          range: [range[0], range[1]],
          loop: what === "play" && !!s.timeline.loop,
          mode: s.mode,
          session: k,
          match: k >= 0 ? (ds?.sessionLabels?.[k] ?? null) : null,
          seek: [s.timeline.seekNonce, e.seekShown],
          driven:
            typeof e.sessionClock === "function" && e.sessionClock() !== null,
          anchor:
            view?.anchors?.get?.(
              what === "race"
                ? "raceplay"
                : what === "board"
                  ? "boardplay"
                  : "play",
            ) ?? null,
          events: (view?.events ?? []).slice(-25),
        });
      }
    };
    requestAnimationFrame(step);
  });
}

/** How one viewer's playback moved (`sample`'s result). */
export function motionOf(r) {
  const rows = r.rows;
  const span = r.loop ? r.range[1] - r.range[0] : 0;
  let hop = 0;
  let hopAt = 0;
  const frames = [];
  const lines = [];
  for (let i = 1; i < rows.length; i++) {
    const [p0, t0, w0] = rows[i - 1];
    const [p1, t1, w1, rate] = rows[i];
    frames.push(p1 - p0);
    if (!rate) continue;
    let line = t1 - (rate * w1) / 1000;
    if (span > 0) line = ((line % span) + span) % span;
    lines.push(line);
    // A loop back to the start is not a hop.
    if (span > 0 && Math.abs(t1 - t0) > span / 2) continue;
    if (Math.abs(t1 - t0) > Math.abs(rate) * 30) continue;
    const h =
      (Math.abs(t1 - t0 - (rate * (w1 - w0)) / 1000) / Math.abs(rate)) * 1000;
    if (h > hop) [hop, hopAt] = [h, Math.round(p1)];
  }
  frames.sort((x, y) => x - y);
  const rate = rows[rows.length - 1]?.[3] || 1;
  // The line's middle, taken round the loop: the sample most others are closest to.
  const near = (a, b) =>
    span > 0
      ? Math.abs(((a - b + span * 1.5) % span) - span / 2)
      : Math.abs(a - b);
  let line = lines[0] ?? 0;
  if (lines.length > 2) {
    const pick = lines.filter((_, i) => i % Math.ceil(lines.length / 40) === 0);
    let best = Infinity;
    for (const a of pick) {
      const d = [...lines.map((b) => near(a, b))].sort((x, y) => x - y)[
        lines.length >> 1
      ];
      if (d < best) [best, line] = [d, a];
    }
  }
  return {
    hopMs: Math.round(hop),
    hopAt,
    p99: Math.round(frames[Math.floor(frames.length * 0.99)] ?? 0),
    max: Math.round(frames[frames.length - 1] ?? 0),
    frames: frames.length,
    line,
    rate,
    span,
  };
}

/** Each viewer's moment less the first viewer's, ms of the clock (round a loop the short way). */
export function apart(motion) {
  const m0 = motion[0];
  return motion.map((m) => {
    let d = m.line - m0.line;
    const span = m0.span || m.span;
    if (span > 0) d = ((d + span * 1.5) % span) - span / 2;
    return Math.round((d / Math.abs(m0.rate || 1)) * 1000);
  });
}

/** What a viewer plays, for the log when the moments differ. */
export function playState(r) {
  return {
    sampled: r.span,
    range: r.range.map((x) => Math.round(x * 10) / 10),
    loop: r.loop,
    mode: r.mode,
    session: r.session,
    match: r.match,
    seek: r.seek,
    driven: r.driven,
    anchor: r.anchor,
    events: r.events,
  };
}
