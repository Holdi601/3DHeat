import { afterEach, describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { useStore } from '../../state/store';
import { useRaceStore } from '../../state/raceStore';
import { isOverlay } from '../../match/overlay';
import { applyOverlay } from './FigureOverlay';
import { unitsReady } from './units';

/**
 * The figure overlay shown (capacity benchmark 2026-12-13, 20 million rows): the timeline's marks worked
 * out the new dataset's unit index whole in their first render, one 206 ms task. The overlay is shown
 * with its unit index worked out already, in steps.
 */

/** `n` rows of five players in three rounds (sessions), two teams. */
function synth(n: number): Dataset {
  let seed = 5;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  return {
    id: 'units',
    count: n,
    name: 'synthetic',
    px: Float32Array.from({ length: n }, () => rnd() * 100),
    py: Float32Array.from({ length: n }, () => rnd() * 10),
    pz: Float32Array.from({ length: n }, () => rnd() * 100),
    time: Float32Array.from({ length: n }, (_, i) => i * 0.1),
    yaw: null,
    pitch: null,
    personId: Uint32Array.from({ length: n }, (_, i) => i % 5),
    personLabels: ['a', 'b', 'c', 'd', 'e'],
    teamId: Uint16Array.from({ length: n }, (_, i) => (i % 5) % 2),
    teamLabels: ['T', 'CT'],
    sessionId: Uint32Array.from({ length: n }, (_, i) => Math.floor((i * 3) / n)),
    sessionLabels: ['r1', 'r2', 'r3'],
    timeRange: [0, (n - 1) * 0.1],
    timeSorted: true,
    attrs: [],
    warnings: [],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 100, maxY: 10, maxZ: 100 },
  } as unknown as Dataset;
}

describe('the figure overlay shown', () => {
  afterEach(() => {
    useStore.setState({ dataset: null });
    applyOverlay();
  });

  it('comes with its unit index worked out (no panel works it out whole in a render)', async () => {
    const d = synth(30_000);
    useRaceStore.setState({ tab: 'heat' });
    useStore.setState({ dataset: d, mode: 'team' });
    applyOverlay();
    const end = Date.now() + 20_000;
    while (!isOverlay(useStore.getState().dataset) && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    const shown = useStore.getState().dataset!;
    expect(isOverlay(shown)).toBe(true);
    expect(unitsReady(shown)).not.toBeNull();
  }, 30_000);
});
