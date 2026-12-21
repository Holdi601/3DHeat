/**
 * The pure measures of `qa-all-games.mjs`, run in the page (installed there from their source) and tested in
 * `qa-metrics.test.mjs`. Plain functions without closures, so each one's source works on its own.
 */

/** The `p` quantile (0..1) of `a`, 0 for none. */
export function quantile(a, p) {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0;
}

/**
 * Flicker of a still view: over RGBA frames of one size, the share of pixels that change (by more than 24 in a
 * channel) from one frame to the next, and of those that change and come back (within 8) on the frame after:
 * `flipFrac`. A still view that is drawn the same every frame has neither; motion that goes one way changes pixels
 * without flipping them back.
 */
export function flipStats(frames) {
  if (frames.length < 3) return { flipFrac: 0, changedFrac: 0 };
  const n = frames[0].length;
  let flips = 0;
  let changed = 0;
  for (let i = 2; i < frames.length; i++) {
    const a = frames[i - 2];
    const b = frames[i - 1];
    const c = frames[i];
    for (let p = 0; p < n; p += 4) {
      const ab = Math.max(Math.abs(a[p] - b[p]), Math.abs(a[p + 1] - b[p + 1]), Math.abs(a[p + 2] - b[p + 2]));
      if (ab <= 24) continue;
      changed++;
      const ac = Math.max(Math.abs(a[p] - c[p]), Math.abs(a[p + 1] - c[p + 1]), Math.abs(a[p + 2] - c[p + 2]));
      if (ac <= 8) flips++;
    }
  }
  const px = (n / 4) * (frames.length - 2);
  return { flipFrac: flips / px, changedFrac: changed / px };
}

/**
 * Jitter of played units: each track a list of `{ t, x, y, yaw }` per frame (t the playhead, x/y on screen,
 * yaw radians). Each sample against the straight path between its neighbours at its playhead: the distance in
 * pixels and the heading difference in degrees. A unit moving smoothly is on that path to well under a pixel
 * (a turn bends it by v^2 dt^2 / r); a unit that jumps back and forth is off it by the jump.
 */
export function smoothDeviation(tracks) {
  const px = [];
  const deg = [];
  let worst = null;
  tracks.forEach((tr, k) => {
    for (let i = 1; i + 1 < tr.length; i++) {
      const a = tr[i - 1];
      const b = tr[i];
      const c = tr[i + 1];
      // Neighbours far apart in time (it was off the picture between) say nothing about the path.
      if (!(c.t > a.t) || c.t - a.t > 0.5 || b.t < a.t || b.t > c.t) continue;
      const u = (b.t - a.t) / (c.t - a.t);
      const d = Math.hypot(b.x - (a.x + (c.x - a.x) * u), b.y - (a.y + (c.y - a.y) * u));
      px.push(d);
      let dy = c.yaw - a.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      let e = b.yaw - (a.yaw + dy * u);
      e = Math.abs(Math.atan2(Math.sin(e), Math.cos(e))) * (180 / Math.PI);
      deg.push(e);
      if (!worst || d > worst.px) worst = { track: k, px: d, t: b.t };
    }
  });
  const q = (a, p) => {
    const s = [...a].sort((x, y) => x - y);
    return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0;
  };
  return { px99: q(px, 0.99), deg99: q(deg, 0.99), samples: px.length, worst };
}

/** Source that defines these functions as `globalThis.__qa` in a page. */
export const pageSource = `globalThis.__qa = { quantile: ${quantile}, flipStats: ${flipStats}, smoothDeviation: ${smoothDeviation} };`;
