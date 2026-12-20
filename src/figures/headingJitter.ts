/**
 * How steadily a replayed unit turns, frame by frame: the static check behind
 * "ships jitter in Match replay" (World of Warships, 2026-12). A heading read
 * each frame of a 60 fps playback; its rate against what the unit can turn.
 *
 * - `worst`: the fastest turn between two frames, degrees a second;
 * - `fast`: frames turning faster than `limit` (a ship turns at most ~12 deg/s);
 * - `flips`: frames where the turn reverses its sense by more than `flipBy`
 *   deg/s: a heading shaking left-right-left rather than turning.
 *
 * Frames where the sampler has nothing (a gap, before spawn) restart the count.
 */

export interface HeadingJitter {
  frames: number;
  worst: number;
  fast: number;
  flips: number;
}

export function headingJitter(
  /** The unit's heading in radians at `t`, null where it is not shown. */
  headingAt: (t: number) => number | null,
  from: number,
  to: number,
  opts: { fps?: number; limit?: number; flipBy?: number } = {},
): HeadingJitter {
  const fps = opts.fps ?? 60;
  const limit = opts.limit ?? 30;
  const flipBy = opts.flipBy ?? 4;
  const out: HeadingJitter = { frames: 0, worst: 0, fast: 0, flips: 0 };
  let prev = NaN;
  let prevRate = NaN;
  const steps = Math.floor((to - from) * fps);
  for (let i = 0; i <= steps; i++) {
    const h = headingAt(from + i / fps);
    if (h === null || !Number.isFinite(h)) {
      prev = NaN;
      prevRate = NaN;
      continue;
    }
    if (Number.isFinite(prev)) {
      let d = (h - prev) % (2 * Math.PI);
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      const rate = ((d * 180) / Math.PI) * fps;
      out.frames++;
      if (Math.abs(rate) > out.worst) out.worst = Math.abs(rate);
      if (Math.abs(rate) > limit) out.fast++;
      if (Number.isFinite(prevRate) && Math.sign(rate) !== Math.sign(prevRate) && Math.abs(rate - prevRate) > flipBy) out.flips++;
      prevRate = rate;
    }
    prev = h;
  }
  return out;
}
