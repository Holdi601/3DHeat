import { afterEach, describe, expect, it } from 'vitest';
import { nativeHandle } from './app-page.mjs';

/** A built app's page as the probe finds it: the native hook, no development handle, the workspace tabs as buttons. */
function builtPage() {
  const clicked = [];
  const store = { getState: () => ({ dataset: null }) };
  const replay = { getState: () => ({ followTo() {} }) };
  globalThis.__heat3dNative = { store: async () => store, replayStore: async () => replay };
  globalThis.document = { querySelector: (sel) => ({ click: () => clicked.push(sel) }) };
  return { clicked, store, replay };
}

afterEach(() => {
  delete globalThis.__3dheat;
  delete globalThis.__heat3dNative;
  delete globalThis.document;
});

describe('a probe in the built app', () => {
  it('gets its handle from the native hook: the stores, and the tabs by their buttons', async () => {
    const { clicked, store, replay } = builtPage();
    expect(await nativeHandle()).toBe('native');
    const h = globalThis.__3dheat;
    expect(h.useStore).toBe(store);
    expect((await h.modules['state/replayStore']()).useReplayStore).toBe(replay);
    const race = (await h.modules['state/raceStore']()).useRaceStore;
    race.getState().setTab('match');
    race.getState().setTab('heat');
    race.getState().setTab('vehicles');
    expect(clicked).toEqual(['[data-usage="ws:match"]', '[data-usage="ws:heat"]', '[data-usage="ws:vehicle"]']);
    // What the shim does not have is missing, not made up.
    expect(h.modules['ui/replay/units']).toBeUndefined();
  });

  it('keeps the development handle where the page has one', async () => {
    builtPage();
    const dev = { useStore: {}, modules: {} };
    globalThis.__3dheat = dev;
    expect(await nativeHandle()).toBe('dev');
    expect(globalThis.__3dheat).toBe(dev);
  });
});
