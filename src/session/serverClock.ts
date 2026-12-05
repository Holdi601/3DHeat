/**
 * The session server's clock as this viewer reads it: smooth and never going back.
 *
 * Every member reads one playback clock from it (`viewSync.ts`): a start time and a speed said with the
 * server's time they hold from, and each frame's data time worked out from them. So it has to be steady
 * more than exact: the ping's answers say where the server's clock is (the one with the shortest round
 * trip of the last few is the truest: the least time queued on the way), and a new estimate is taken over
 * gently, a few milliseconds a second, so the playback never jumps when a late ping says something a
 * little different. The very first estimate (or one far off) is taken at once.
 */

/** How many answers are kept to pick the truest from. */
const KEEP = 12;
/** How fast a new estimate is taken over: ms of the server's clock per second (2 %, not seen in playback). */
const SLEW = 20;
/** An estimate this far off is taken at once, ms (the first, or the computer's clock set meanwhile). */
const SNAP = 1000;

export class ServerClock {
  private samples: { off: number; rtt: number }[] = [];
  /** The offset taken over (server ms less local ms), and the one it moves toward. */
  private off: number;
  private target: number;
  private has = false;
  private last: number;

  constructor(
    private perf: () => number = () => performance.now(),
    private origin: number = performance.timeOrigin,
    wall: () => number = () => Date.now(),
  ) {
    this.last = this.perf();
    // Until the server answered: this computer's own clock.
    this.off = this.target = wall() - (this.origin + this.last);
  }

  /** A ping's answer: the server's time `serverMs`, the ping sent at `sentPerf` and answered at `recvPerf` (performance.now()). */
  sample(serverMs: number, sentPerf: number, recvPerf: number): void {
    const rtt = recvPerf - sentPerf;
    if (!(serverMs > 0) || !(rtt >= 0) || rtt > 10_000) return;
    this.samples.push({ off: serverMs + rtt / 2 - (this.origin + recvPerf), rtt });
    if (this.samples.length > KEEP) this.samples.shift();
    const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this.now();
    this.target = best.off;
    if (!this.has || Math.abs(this.target - this.off) > SNAP) this.off = this.target;
    this.has = true;
  }

  /** Whether the server has answered at least once. */
  get known(): boolean {
    return this.has;
  }

  /** The shortest round trip of the answers kept, ms (Infinity before any). */
  get rtt(): number {
    return this.samples.length ? Math.min(...this.samples.map((s) => s.rtt)) : Infinity;
  }

  /** The server's time now, ms since 1970: smooth, and never less than it said before. */
  now(): number {
    const p = Math.max(this.last, this.perf());
    const step = ((p - this.last) / 1000) * SLEW;
    this.last = p;
    this.off += Math.max(-step, Math.min(step, this.target - this.off));
    return this.origin + p + this.off;
  }

  /** Forgets the answers (a new connection: perhaps another server). */
  reset(): void {
    this.samples = [];
    this.has = false;
  }
}
