// Back in by itself (2026-12-20: after a restart the friend was gone): a member's place is kept for the tab, and in
// the app for its next start too, with the way in (the invite, and another machine's address behind the bridge).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keptPlace } from './client';
import { connLabel, reconnectHint } from './connText';

class Mem {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

const KEY = 'heat3d.session.resume';
const place = (at: number, more: Record<string, unknown> = {}) => JSON.stringify({ url: 'http://127.0.0.1:9000', name: 'Ann', resume: 'r'.repeat(64), at, ...more });

describe("a member's kept place", () => {
  let ss: Mem;
  let ls: Mem;
  beforeEach(() => {
    ss = new Mem();
    ls = new Mem();
    vi.stubGlobal('sessionStorage', ss);
    vi.stubGlobal('localStorage', ls);
  });

  it("a reloaded tab takes its place up within ten minutes, a browser never from another tab's storage", () => {
    ss.setItem(KEY, place(1000));
    expect(keptPlace(1000 + 9 * 60_000, false)?.name).toBe('Ann');
    expect(keptPlace(1000 + 11 * 60_000, false)).toBeNull();
    ss.removeItem(KEY);
    ls.setItem(KEY, place(1000));
    expect(keptPlace(2000, false)).toBeNull();
  });

  it('the app takes it up at its next start, with the invite and the remote address for its bridge', () => {
    ls.setItem(KEY, place(1000, { invite: 'i'.repeat(64), remote: { url: 'https://203.0.113.25:7878', fp: 'f'.repeat(64) } }));
    const k = keptPlace(1000 + 3 * 3600_000, true)!;
    expect(k.invite).toBe('i'.repeat(64));
    expect(k.remote).toEqual({ url: 'https://203.0.113.25:7878', fp: 'f'.repeat(64) });
    expect(keptPlace(1000 + 25 * 3600_000, true)).toBeNull();
  });
});

describe('the connection in words', () => {
  it('says which try it is on and what is happening', () => {
    expect(connLabel('reconnecting', 3)).toMatch(/3/);
    expect(reconnectHint('reconnecting', 'draw')).toMatch(/by yourself/);
    expect(reconnectHint('joined', 'draw')).toBeNull();
  });
});
