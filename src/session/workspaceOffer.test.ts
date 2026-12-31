import { afterEach, expect, it, vi } from 'vitest';

vi.mock('./sessionOpen', () => ({
  // As the real one: the level is on the screen before the data is read.
  restoreSession: async () => {
    const { useStore } = await import('../state/store');
    useStore.setState({ level: { name: 'the test level' } as never });
  },
}));
import { SESSION_SCHEMA } from './sessionFile';
import { readWorkspace, restoreNow, restoreWorkspace, startWorkspaceKeep, useRestored, writeWorkspace } from './workspaceKeep';
import { useStore } from '../state/store';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useStore.setState({ level: null, dataset: null });
});

// The offer after a page stood still twice: its work was overwritten as soon as the level was back, without the data
// that was still being read - and a page that stood still then had nothing left to offer.
it('what is kept stays whole until its data is back, also after "Put it back"', async () => {
  vi.useFakeTimers();
  const m = new Map<string, string>();
  const bus = { addEventListener: () => {}, removeEventListener: () => {} };
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
  vi.stubGlobal('window', { ...bus, setInterval, clearInterval, setTimeout, clearTimeout });
  vi.stubGlobal('document', { ...bus, visibilityState: 'visible' });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async () => null });
  vi.stubGlobal('performance', { now: () => Date.now(), getEntriesByType: () => [{ type: 'reload' }] });
  m.set('heat3d.workspace.reloads', JSON.stringify([Date.now() - 60_000]));
  const file = { schema: SESSION_SCHEMA, savedAt: 1, name: '', docs: {}, views: [], current: null, data: [{ name: 'a.parquet', size: 1, fingerprint: 'ab' }], level: null, settings: { waitingRoom: true, follow: { mode: 'off', leader: '' }, invites: [], roles: [] } };
  writeWorkspace({ v: 1, savedAt: 1, tab: 'heat', file } as never);
  const engine = {} as never;
  const stop = startWorkspaceKeep(engine);
  await restoreWorkspace(engine);
  expect(useRestored.getState().what).toBe('offered');
  const back = restoreNow();
  await vi.advanceTimersByTimeAsync(20_000);
  await back;
  expect(useStore.getState().level).toBeTruthy();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(readWorkspace()?.file.data.map((d) => d.name)).toEqual(['a.parquet']);
  stop();
});
