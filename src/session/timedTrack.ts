/**
 * Some numbers of someone else's (a camera), told a few times a second with the
 * time each was taken, shown smoothly: a little in the past, so that there is
 * nearly always a telling on either side - as far as the line makes it
 * necessary, found out from how late they come and changed only slowly - at
 * the pace they had; past the newest carried on along its motion for a moment.
 * What is shown follows that critically damped.
 */

/** Shown so far in the past, ms, at least and at most. */
const LAG_MS = 150;
const LAG_MAX_MS = 900;
/** How fast that changes, ms a second: seen as a motion a tenth faster or slower. */
const LAG_RATE = 100;
/** Carried on past the newest for at most this long, ms. */
const AHEAD_MS = 400;
/** After a still moment (nothing is told then) a motion begins this long before its first telling, ms. */
const STILL_MS = 400;
const LEAD_MS = 200;
const DAMP_S = 0.12;
const KEEP = 16;

export class TimedTrack {
  private frames: { t: number; v: number[] }[] = [];
  private pos: number[] = [];
  private vel: number[] = [];
  private shownAt = 0;
  /** How far in the past it is shown, and how old the last tellings were when the next one came, ms. */
  private lag = NaN;
  private late: number[] = [];

  /** `turns`: the numbers that go round, and after how much; `cut`: from here to there is a jump, not a way. */
  constructor(
    private readonly turns: Readonly<Record<number, number>>,
    private readonly cut: (a: number[], b: number[]) => boolean,
  ) {}

  /** `t`: the server's time it was taken; `server`: that time now. */
  push(t: number, v: number[], server: number): void {
    const last = this.frames[this.frames.length - 1];
    if (last && t <= last.t) return;
    // The one before had to last until now; not across a still moment, when nothing is told.
    if (last && t - last.t < STILL_MS) this.late.push(server - last.t);
    if (this.late.length > KEEP) this.late.shift();
    const n = v.map((x, i) => {
      const turn = this.turns[i];
      return turn && last ? x - turn * Math.round((x - last.v[i]) / turn) : x;
    });
    if (last && this.cut(last.v, n)) this.frames = [];
    this.frames.push({ t, v: n });
    if (this.frames.length > KEEP) this.frames.shift();
  }

  /** Where it is at the server's time `server`, ms. */
  private aim(server: number, dt: number): number[] | null {
    const f = this.frames;
    if (!f.length) return null;
    const want = Math.max(LAG_MS, Math.min(LAG_MAX_MS, Math.max(0, ...this.late)));
    if (!(this.lag === this.lag)) this.lag = want;
    this.lag += Math.max(-LAG_RATE * dt, Math.min(LAG_RATE * dt, want - this.lag));
    const at = server - this.lag;
    const b = f[f.length - 1];
    if (f.length === 1 || at <= f[0].t) return f[0].v;
    if (at >= b.t) {
      const a = f[f.length - 2];
      const u = Math.min(2, Math.min(AHEAD_MS, at - b.t) / Math.max(1, b.t - a.t));
      return b.v.map((x, i) => x + (x - a.v[i]) * u);
    }
    let i = f.length - 1;
    while (f[i - 1].t > at) i--;
    const [p, q] = [f[i - 1], f[i]];
    const from = q.t - p.t > STILL_MS ? q.t - LEAD_MS : p.t;
    const u = Math.max(0, (at - from) / Math.max(1, q.t - from));
    return q.v.map((x, k) => p.v[k] + (x - p.v[k]) * u);
  }

  /** What is shown at `now` (ms, any clock), the server's being `server`; null: nothing told yet. */
  shown(server: number, now: number): number[] | null {
    const dt = Math.min(0.25, Math.max(0, (now - this.shownAt) / 1000));
    this.shownAt = now;
    const to = this.aim(server, dt);
    if (!to) return null;
    if (!this.pos.length || this.cut(this.pos, to)) {
      this.pos = [...to];
      this.vel = to.map(() => 0);
      return this.pos;
    }
    if (dt > 0) {
      const w = 2 / DAMP_S;
      const x = w * dt;
      const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
      for (let i = 0; i < to.length; i++) {
        // A turn told once more round is the same place.
        const turn = this.turns[i];
        if (turn) this.pos[i] += turn * Math.round((to[i] - this.pos[i]) / turn);
        const c = this.pos[i] - to[i];
        const h = (this.vel[i] + w * c) * dt;
        this.vel[i] = (this.vel[i] - w * h) * e;
        this.pos[i] = to[i] + (c + h) * e;
      }
    }
    return this.pos;
  }
}
