import { describe, expect, it } from 'vitest';
import { useObjectivesStore } from '../state/objectivesStore';
import { appSlices } from './viewSlices';

describe('the objectives in the layers slice', () => {
  const slice = appSlices(() => null).find((s) => s.key === 'layers')!;

  it("carries which kinds of objectives show and battles of several modes to a member", () => {
    const o = useObjectivesStore.getState();
    o.setAllModes(false);
    o.setLayer('spawns', true);
    const host = { ...(slice.capture() as Record<string, unknown>), objectiveAllModes: true, objectiveLayers: { ...o.layers, spawns: false } };
    slice.apply(host);
    const s = useObjectivesStore.getState();
    expect(s.allModes).toBe(true);
    expect(s.layers.spawns).toBe(false);
    expect(slice.capture()).toMatchObject({ objectiveAllModes: true, objectiveLayers: { spawns: false } });
  });

  it('keeps a kind it does not know out', () => {
    const before = { ...useObjectivesStore.getState().layers };
    slice.apply({ ...(slice.capture() as Record<string, unknown>), objectiveLayers: { nonsense: true } });
    expect(useObjectivesStore.getState().layers).toEqual(before);
  });
});
