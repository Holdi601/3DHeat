import { beforeEach, describe, expect, it, vi } from 'vitest';

// The figure catalogue's index (21 ms whole with a game's model pack) is never built whole in a frame: built between
// frames from startup on, and a caller that cannot wait only finishes a build under way.
describe('the figure catalogue index', () => {
  beforeEach(() => vi.resetModules());

  it('a caller that cannot wait finishes the build under way, not a new one', async () => {
    const { figureForName, matchIndexBuilt, matchIndexSteps } = await import('./match');
    expect(matchIndexBuilt()).toBe(false);
    const a = matchIndexSteps();
    let steps = 0;
    for (let i = 0; i < 3 && !a.next().done; i++) steps++;
    expect(steps).toBe(3);
    expect(matchIndexBuilt()).toBe(false);
    // The tactical shapes asking now: what is left is done here, and the stepped part is not done again.
    expect(figureForName('F-16C')).toBe('f-16c');
    expect(matchIndexBuilt()).toBe(true);
    expect(a.next().done).toBe(true);
    // A later warm-up step finds it built.
    expect(matchIndexSteps().next().done).toBe(true);
  }, 60_000);

  it('is warmed at startup, before any data comes', async () => {
    const { matchIndexBuilt } = await import('./match');
    const { installMatchWarm } = await import('../ui/replay/warmMatch');
    const { figurePackReady } = await import('./catalog');
    expect(matchIndexBuilt()).toBe(false);
    const off = installMatchWarm({ getState: () => ({ dataset: null }), subscribe: () => () => {} });
    await figurePackReady;
    await new Promise((r) => setTimeout(r, 0));
    expect(matchIndexBuilt()).toBe(true);
    off();
  }, 60_000);
});
