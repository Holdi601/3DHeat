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
 * - `RetryPace`: how long to wait before the next try. A connection that joins and drops again at once keeps waiting
 *   longer (one member went round three times a second, 2026-12-21); one that held starts from the shortest wait.
 * - `dropText`: a drop in words, for the problem report ("reconnecting" alone said nothing).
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

  /** How long nothing has come (null before anything did). */
  silentFor(now: number): number | null {
    return this.lastHeard === null ? null : now - this.lastHeard;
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

export class RetryPace {
  /** Tries since the connection last held. */
  tries = 0;
  private joinedAt: number | null = null;

  constructor(private readonly steadyMs = 10_000) {}

  reset(): void {
    this.tries = 0;
    this.joinedAt = null;
  }

  joined(now: number): void {
    this.joinedAt = now;
  }

  /** The connection dropped (or a try failed): how long to wait before the next. */
  dropped(now: number): number {
    if (this.joinedAt !== null && now - this.joinedAt >= this.steadyMs) this.tries = 0;
    this.joinedAt = null;
    this.tries++;
    return Math.min(10_000, 500 * 2 ** Math.min(5, this.tries - 1));
  }
}

/** WebSocket close codes worth a word. */
const CLOSE_WORDS: Record<number, string> = {
  1000: 'closed normally',
  1001: 'the server went away',
  1002: 'protocol error',
  1005: 'closed, no code given',
  1006: 'cut without a word',
  1008: 'refused by a rule',
  1009: 'a message too big',
  1011: 'the server failed',
  1012: 'the server restarts',
};

/** A drop in words: how it closed, how long it had held and how long nothing had come before. */
export function dropText(d: { code: number; reason?: string; heldMs: number | null; silentMs: number | null }): string {
  const s = (ms: number) => `${Math.round(ms / 1000)} s`;
  const parts = [`${CLOSE_WORDS[d.code] ?? 'closed'} (${d.code})`];
  if (d.reason) parts.push(d.reason.slice(0, 120));
  if (d.heldMs !== null) parts.push(`joined for ${s(d.heldMs)}`);
  if (d.silentMs !== null) parts.push(`last heard ${s(d.silentMs)} before`);
  return parts.join(', ');
}
