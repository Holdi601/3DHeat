import { describe, expect, it, vi } from 'vitest';
import { appSlices } from './viewSlices';
import { useReplayStore } from '../state/replayStore';
import { useStore } from '../state/store';
import { useInsightHighlight, sharedPlace, placeOf } from '../insights/highlight';
import type { Dataset } from '../state/types';

const slices = appSlices(() => null);
const sl = (k: string) => slices.find((s) => s.key === k)!;
// Only the names: the store's own subscribers (bounds, layers) are not part of this.
const withPeople = (labels: string[]) => vi.spyOn(useStore, 'getState').mockReturnValue({ ...useStore.getState(), dataset: { personLabels: labels } as unknown as Dataset });
// The highlight's pulse runs on the window's timers.
vi.stubGlobal('window', globalThis);

describe('the replay follow slice', () => {
  it('follows the same unit by its name, whatever its number here', () => {
    withPeople(['Anna', 'Ben', 'Cleo']);
    useReplayStore.setState({ follow: 2, followUnit: 'u7', followMode: 'cockpit', followDistance: 80, target: null });
    const v = sl('replayfollow').capture();
    expect(v).toMatchObject({ person: 'Cleo', unit: 'u7', mode: 'cockpit', distance: 80 });
    // A member whose data lists the people in another order.
    withPeople(['Cleo', 'Anna', 'Ben']);
    useReplayStore.setState({ follow: null, followUnit: null, followMode: 'chase', followDistance: 60 });
    sl('replayfollow').apply(v);
    const r = useReplayStore.getState();
    expect([r.follow, r.followUnit, r.followMode, r.followDistance]).toEqual([0, 'u7', 'cockpit', 80]);
  });

  it('stops following when the other stops, or follows someone not in this data', () => {
    withPeople(['Anna']);
    useReplayStore.setState({ follow: 0, followUnit: 'u1' });
    sl('replayfollow').apply({ person: null, unit: null, mode: 'chase', distance: 60, target: null });
    expect(useReplayStore.getState().follow).toBeNull();
    useReplayStore.setState({ follow: 0, followUnit: 'u1' });
    sl('replayfollow').apply({ person: 'Nobody', unit: 'u9', mode: 'warp', distance: 'far', target: 3 });
    const r = useReplayStore.getState();
    expect([r.follow, r.followUnit, r.followMode]).toEqual([null, null, 'chase']);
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
  });
});
