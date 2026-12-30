import { afterEach, describe, expect, it, vi } from 'vitest';
import { LinkWatch, ResyncGuard, RetryTimer, dropText, RetryPace } from './linkHealth';

describe('session link health (FB12-R1)', () => {
  afterEach(() => vi.useRealTimers());

  it('gives up a joined connection that stays silent', () => {
    const w = new LinkWatch(20_000, 10_000);
    w.heard(0);
    // Pings every 5 s, nothing answered.
    for (let t = 5_000; t <= 20_000; t += 5_000) expect(w.dead(t)).toBe(false);
    expect(w.dead(25_000)).toBe(true);
  });

  it('keeps a connection that answers', () => {
    const w = new LinkWatch(20_000, 10_000);
    w.heard(0);
    for (let t = 5_000; t <= 120_000; t += 5_000) {
      expect(w.dead(t)).toBe(false);
      w.heard(t + 100);
    }
  });

  it('does not count a blocked page as silence', () => {
    const w = new LinkWatch(20_000, 10_000);
    w.heard(0);
    expect(w.dead(5_000)).toBe(false);
    // The page itself froze for 40 s (a big load): its messages are still queued behind the check.
    expect(w.dead(45_000)).toBe(false);
    // Silent from there on (pings every 5 s): given up 20 s later.
    for (let t = 50_000; t <= 65_000; t += 5_000) expect(w.dead(t)).toBe(false);
    expect(w.dead(70_000)).toBe(true);
  });

  it('stops chasing shared layers that keep differing', () => {
    const g = new ResyncGuard(2);
    expect(g.differs()).toBe(true);
    expect(g.differs()).toBe(true);
    // A host digest every second from here on: no reconnect loop.
    for (let i = 0; i < 100; i++) expect(g.differs()).toBe(false);
    expect(g.giveUpNotice()).toBe(true);
    expect(g.giveUpNotice()).toBe(false);
    g.same();
    expect(g.differs()).toBe(true);
  });

  it('keeps one pending reconnect, cancelled by leave', () => {
    vi.useFakeTimers();
    const t = new RetryTimer();
    const fn = vi.fn();
    t.set(fn, 1000);
    t.set(fn, 2000);
    vi.advanceTimersByTime(5000);
    expect(fn).toHaveBeenCalledTimes(1);
    t.set(fn, 1000);
    expect(t.pending).toBe(true);
    t.clear();
    vi.advanceTimersByTime(5000);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(t.pending).toBe(false);
  });
});

describe('RetryPace', () => {
  it('waits longer each time a connection joins and drops at once (2026-12-21: three rounds a second for ever)', () => {
    const p = new RetryPace(10_000);
    const waits: number[] = [];
    let now = 0;
    for (let i = 0; i < 7; i++) {
      p.joined(now);
      waits.push(p.dropped((now += 100)));
    }
    expect(waits).toEqual([500, 1000, 2000, 4000, 8000, 10_000, 10_000]);
  });

  it('starts from the shortest wait once a connection held', () => {
    const p = new RetryPace(10_000);
    p.dropped(0);
    p.dropped(1000);
    p.joined(3000);
    expect(p.dropped(20_000)).toBe(500);
    expect(p.tries).toBe(1);
  });
});

describe('dropText', () => {
  it('says how the connection closed, how long it held and how long nothing came', () => {
    expect(dropText({ code: 1006, heldMs: 8200, silentMs: 400 })).toBe('cut without a word (1006), joined for 8 s, last heard 0 s before');
    expect(dropText({ code: 1001, reason: 'bye', heldMs: null, silentMs: null })).toBe('the server went away (1001), bye');
  });
});
