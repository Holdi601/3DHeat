import { describe, expect, it } from 'vitest';
import { appSlices, SLICE_WORDS } from './viewSlices';
import { useReplayStore } from '../state/replayStore';
import { DEFAULT_LOOK } from '../render/tacticalLook';

// FB12-S3: the host turned on the tactical display ("Ace Combat" view) and the members' views stayed plain.
describe('the tactical display slice', () => {
  const slice = appSlices(() => null).find((s) => s.key === 'look');

  it('is shared, named in the UI', () => {
    expect(slice).toBeDefined();
    expect(SLICE_WORDS.look).toBe('replay');
  });

  it("carries the host's tactical display to a member", () => {
    useReplayStore.setState({ look: { ...DEFAULT_LOOK } });
    slice!.apply({ on: true, colour: 'amber', scan: false });
    const l = useReplayStore.getState().look;
    expect(l.on).toBe(true);
    expect(l.colour).toBe('amber');
    expect(l.scan).toBe(false);
    expect(slice!.capture()).toMatchObject({ on: true, colour: 'amber', scan: false });
  });

  it("keeps the member's own quality and camera director", () => {
    useReplayStore.setState({ look: { ...DEFAULT_LOOK, quality: 'low', director: false } });
    slice!.apply({ on: true, quality: 'high', director: true });
    const l = useReplayStore.getState().look;
    expect(l.on).toBe(true);
    expect(l.quality).toBe('low');
    expect(l.director).toBe(false);
    expect(slice!.capture()).not.toHaveProperty('quality');
    expect(slice!.capture()).not.toHaveProperty('director');
  });

  it('refuses what is not a look', () => {
    useReplayStore.setState({ look: { ...DEFAULT_LOOK } });
    slice!.apply({ on: 'yes', colour: 'purple' });
    slice!.apply(null);
    expect(useReplayStore.getState().look).toEqual(DEFAULT_LOOK);
  });
});
