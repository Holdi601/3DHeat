import { describe, expect, it, vi } from 'vitest';
import { appSlices } from './viewSlices';
import { useRaceStore } from '../state/raceStore';
import { useInsightHighlight, sharedPlace, placeOf } from '../insights/highlight';
import { useNotDrawn } from '../data/notDrawn';
import type { Dataset } from '../state/types';

const slices = appSlices(() => null);
const sl = (k: string) => slices.find((s) => s.key === k)!;
// The highlight's pulse runs on the window's timers.
vi.stubGlobal('window', globalThis);

describe('what a camera follows is not a shared view setting (S5)', () => {
  it('no slice carries the unit followed in the replay or the car chased in the race view', () => {
    expect(slices.some((s) => s.key === 'replayfollow')).toBe(false);
    useRaceStore.setState({ follow: 'lap-1' });
    const race = sl('race').capture() as Record<string, unknown>;
    expect('follow' in race).toBe(false);
    // The host's race view coming in (an older viewer's, with its chased car) leaves this viewer's camera alone.
    useRaceStore.setState({ follow: null });
    sl('race').apply({ ...race, follow: 'lap-9' });
    expect(useRaceStore.getState().follow).toBeNull();
  });
});

describe('the insight slice', () => {
  it("draws the picked finding's place from what another viewer sends", () => {
    const ds = { px: new Float32Array([1.2, 5.6]), py: new Float32Array([0, 2]), pz: new Float32Array([3.3, -4.4]) } as unknown as Dataset;
    const f = { x: 10.123, z: -5, radius: 20, floor: 0, ceil: 8, rows: new Int32Array([0, 1]), count: 2, fitted: true, hull: [[0, 0], [10, 0], [10, 10]] as [number, number][] };
    const shared = sharedPlace(f, ds);
    expect(shared.points).toEqual([[1, 0, 3], [6, 2, -4]]);
    expect(shared.x).toBe(10.12);
    useInsightHighlight.setState({ id: null, lines: null, place: null });
    sl('insight').apply({ id: 'ins-1', place: shared });
    const h = useInsightHighlight.getState();
    expect(h.id).toBe('ins-1');
    expect(h.lines?.count).toBeGreaterThan(0);
    expect(h.place).toEqual(sharedPlace(placeOf(shared), null));
    expect(sl('insight').capture()).toEqual({ id: 'ins-1', place: h.place });
    // Closed by the other, or nonsense: nothing shown.
    sl('insight').apply(null);
    expect(useInsightHighlight.getState().id).toBeNull();
    sl('insight').apply({ id: 'x', place: { x: 'a', points: 3 } });
    expect(useInsightHighlight.getState().id).toBeNull();
    // The sender marked only some of the events: said here too, and gone with the finding.
    sl('insight').apply({ id: 'y', place: { ...shared, more: 700 } });
    expect(useNotDrawn.getState().insightMarks).toBe(700);
    sl('insight').apply({ id: 'y', place: { ...shared, more: 'many' } });
    expect(useNotDrawn.getState().insightMarks ?? 0).toBe(0);
    sl('insight').apply(null);
  });
});
