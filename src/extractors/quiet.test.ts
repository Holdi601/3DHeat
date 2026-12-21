import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { quietReason, watchQuiet, type Quiet } from './quiet';

describe('the look for new maps keeps still', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('while something plays or others are in the session, not for a session of one', () => {
    expect(quietReason({ playing: false, joined: false, others: 0 })).toBeNull();
    expect(quietReason({ playing: true, joined: false, others: 0 })).toBe('playing');
    expect(quietReason({ playing: false, joined: true, others: 0 })).toBeNull();
    expect(quietReason({ playing: false, joined: true, others: 1 })).toBe('session');
    expect(quietReason({ playing: true, joined: true, others: 2 })).toBe('session');
    expect(quietReason({ playing: false, joined: false, others: 2 })).toBeNull();
  });

  it('says so at each change, again every half minute while it holds, and once when it is over', () => {
    let why: Quiet | null = null;
    const said: (Quiet | null)[] = [];
    const w = watchQuiet((x) => said.push(x), () => why);
    w.look();
    expect(said).toEqual([]);
    why = 'playing';
    w.look();
    w.look();
    expect(said).toEqual(['playing']);
    // Longer than the manager remembers it (90 s).
    vi.advanceTimersByTime(95_000);
    expect(said).toEqual(['playing', 'playing', 'playing', 'playing']);
    why = null;
    w.look();
    vi.advanceTimersByTime(95_000);
    expect(said.slice(4)).toEqual([null]);
    w.stop();
  });
});
