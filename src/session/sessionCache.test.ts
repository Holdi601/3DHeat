import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLeft, enterSession, leftSession, sessionCache } from './sessionCache';

/** The browser's caches and locks, as far as this needs them; `held` by another tab. */
let stores: Set<string>;
let shared: Map<string, number>;
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  stores = new Set();
  shared = new Map();
  vi.stubGlobal('caches', {
    open: async (n: string) => (stores.add(n), { name: n }),
    keys: async () => [...stores],
    delete: async (n: string) => stores.delete(n),
  });
  vi.stubGlobal('navigator', {
    locks: {
      request: async (name: string, o: { mode?: string; ifAvailable?: boolean }, work: (l: object | null) => Promise<unknown>) => {
        if (o.mode !== 'shared') return work(shared.get(name) ? null : {});
        shared.set(name, (shared.get(name) ?? 0) + 1);
        await work({});
        shared.set(name, shared.get(name)! - 1);
      },
    },
  });
});
afterEach(async () => {
  await leftSession();
  vi.unstubAllGlobals();
});

describe("a member's copies of the host's recordings", () => {
  it('are kept while it is in the session, and gone when it leaves', async () => {
    expect(await sessionCache()).toBeNull();
    enterSession('http://a.test');
    await settle();
    expect(await sessionCache()).toMatchObject({ name: 'heat3d-session-data|http://a.test' });
    expect(stores.size).toBe(1);
    await leftSession();
    expect(stores.size).toBe(0);
    expect(await sessionCache()).toBeNull();
  });

  it('stay while another tab is in the session', async () => {
    enterSession('http://a.test');
    await sessionCache();
    shared.set('heat3d-session-data|http://a.test', shared.get('heat3d-session-data|http://a.test')! + 1);
    await leftSession();
    expect(stores.size).toBe(1);
  });

  it('left by a session that ended without this page: gone at the next start; what an earlier version kept is not touched', async () => {
    for (const n of ['heat3d-session-data|http://old.test', 'heat3d-session-data|http://a.test', 'heat3d-data-v1', 'something-else']) stores.add(n);
    await clearLeft('http://a.test');
    expect([...stores].sort()).toEqual(['heat3d-data-v1', 'heat3d-session-data|http://a.test', 'something-else']);
    await clearLeft();
    expect([...stores].sort()).toEqual(['heat3d-data-v1', 'something-else']);
  });
});
