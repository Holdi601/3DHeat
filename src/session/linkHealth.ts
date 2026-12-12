/**
 * The session connection's own health (FB12-R1: sessions that hung or looped until the app was restarted):
 *
 * - `LinkWatch`: a connection that stays "joined" while nothing comes back any more (a half-open socket after
 *   sleep or a Wi-Fi switch) is given up after `deadMs` of silence, so the client reconnects instead of showing
 *   a frozen session until the system's TCP timeout. A page that was itself blocked (a long load) does not count
 *   its own pause as silence.
 * - `ResyncGuard`: shared layers that still differ from the host's after fresh snapshots are not chased with a
 *   reconnect every second for ever (a server whose key order differed did exactly that); after `maxTries`
 *   reconnects in a row the client stays and says so once.
 * - `RetryTimer`: the one pending reconnect, cancelled by Leave / Join (a forgotten timer opened a second socket
 *   after Leave then Join and the join was refused).
 */

export class LinkWatch {
  private lastHeard: number | null = null;
  private lastCheck: number | null = null;

  constructor(
    private readonly deadMs = 20_000,
    /** A check this late after the last one means the page itself was blocked: silence not counted. */
    private readonly blockedMs = 10_000,
  ) {}

  /** A connection opened or anything arrived. */
  heard(now: number): void {
    this.lastHeard = now;
    this.lastCheck = now;
  }

  /** True when the connection is silent for too long and should be closed (and so reconnected). */
  dead(now: number): boolean {
    if (this.lastHeard === null) return false;
    if (this.lastCheck !== null && now - this.lastCheck > this.blockedMs) this.lastHeard = now;
    this.lastCheck = now;
    return now - this.lastHeard > this.deadMs;
  }
}

export class ResyncGuard {
  private tries = 0;
  private told = false;

  constructor(private readonly maxTries = 2) {}

  /** The layers differ from the host's: reconnect for a fresh snapshot (true), or stop trying (false). */
  differs(): boolean {
    if (this.tries >= this.maxTries) return false;
    this.tries++;
    return true;
  }

  /** The first time the guard gave up (to say so once). */
  giveUpNotice(): boolean {
    if (this.tries < this.maxTries || this.told) return false;
    this.told = true;
    return true;
  }

  /** The layers match the host's again. */
  same(): void {
    this.tries = 0;
    this.told = false;
  }
}

export class RetryTimer {
  private id: ReturnType<typeof setTimeout> | null = null;

  set(fn: () => void, ms: number): void {
    this.clear();
    this.id = setTimeout(() => {
      this.id = null;
      fn();
    }, ms);
  }

  clear(): void {
    if (this.id !== null) clearTimeout(this.id);
    this.id = null;
  }

  get pending(): boolean {
    return this.id !== null;
  }
}
