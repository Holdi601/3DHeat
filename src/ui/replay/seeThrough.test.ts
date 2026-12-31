import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSeeThrough, useReplayStore } from '../../state/replayStore';
import { SEE_THROUGH_MAX } from '../../render/followCut';
import { useCut } from '../docks/cut';
import { installSeeThroughWheel, seeThroughBy, SEE_THROUGH_STEP } from './seeThrough';

describe('the size of the circle through the walls', () => {
  it('is read as saved, and from the cut or left it was before', () => {
    expect(readSeeThrough({})).toBeNull();
    expect(readSeeThrough({ inTheWay: 'cut' })).toBeNull();
    expect(readSeeThrough({ inTheWay: 'leave' })).toBe(0);
    expect(readSeeThrough({ seeThrough: 0.4, inTheWay: 'leave' })).toBe(0.4);
    // Set back to automatic since: the old word no longer counts.
    expect(readSeeThrough({ seeThrough: null, inTheWay: 'leave' })).toBeNull();
    expect(readSeeThrough({ seeThrough: 7 })).toBe(SEE_THROUGH_MAX);
    for (const bad of ['0.4', -1, NaN, {}]) expect(readSeeThrough({ seeThrough: bad })).toBeNull();
  });

  it('goes in whole hundredths from off to its widest', () => {
    expect(seeThroughBy(0.28, SEE_THROUGH_STEP)).toBe(0.32);
    expect(seeThroughBy(0.04, -SEE_THROUGH_STEP)).toBe(0);
    expect(seeThroughBy(0, -SEE_THROUGH_STEP)).toBe(0);
    expect(seeThroughBy(0, SEE_THROUGH_STEP)).toBe(0.04);
    expect(seeThroughBy(0.79, SEE_THROUGH_STEP)).toBe(SEE_THROUGH_MAX);
  });
});

describe('Shift and the wheel while a camera follows a unit', () => {
  const canvas = {} as EventTarget;
  let own: number | null = 0.28;
  let hear: (e: unknown) => void = () => {};
  let off = () => {};
  const had = (globalThis as { window?: unknown }).window;
  const wheel = (e: Record<string, unknown>) => {
    let taken = false;
    hear({ target: canvas, shiftKey: true, ctrlKey: false, altKey: false, deltaX: 0, deltaY: 0, deltaMode: 0, preventDefault() {}, stopImmediatePropagation: () => void (taken = true), ...e });
    return taken;
  };
  const size = () => useReplayStore.getState().seeThrough;
  beforeEach(() => {
    own = 0.28;
    (globalThis as { window?: unknown }).window = { addEventListener: (_: string, f: typeof hear) => (hear = f), removeEventListener: vi.fn(), setTimeout: () => 0, clearTimeout() {} };
    useReplayStore.getState().patchSaved({ seeThrough: null });
    off = installSeeThroughWheel({ openingNow: () => (own === null ? null : (size() ?? own)) }, () => canvas);
  });
  afterEach(() => {
    off();
    (globalThis as { window?: unknown }).window = had;
    useReplayStore.getState().patchSaved({ seeThrough: null });
    useCut.setState({ held: false });
  });

  it('starts from the size seen and goes up and down to off, also where Shift turns the wheel sideways', () => {
    const distance = useReplayStore.getState().followDistance;
    expect(wheel({ deltaX: -100 })).toBe(true);
    expect(size()).toBe(0.32);
    wheel({ deltaY: -100 });
    expect(size()).toBe(0.36);
    for (let i = 0; i < 12; i++) wheel({ deltaY: 100 });
    expect(size()).toBe(0);
    wheel({ deltaY: -100 });
    expect(size()).toBe(0.04);
    expect(useReplayStore.getState().followDistance).toBe(distance);
  });

  it('adds up a touch pad\'s small steps', () => {
    for (let i = 0; i < 40; i++) wheel({ deltaY: -10 });
    expect(size()).toBeGreaterThan(0.38);
    expect(size()).toBeLessThanOrEqual(0.44);
  });

  it('leaves every other wheel to whom it belongs', () => {
    expect(wheel({ deltaY: -100, shiftKey: false })).toBe(false);
    expect(wheel({ deltaY: -100, ctrlKey: true })).toBe(false);
    expect(wheel({ deltaY: -100, target: {} })).toBe(false);
    useCut.setState({ held: true });
    expect(wheel({ deltaY: -100 })).toBe(false);
    useCut.setState({ held: false });
    // Nobody followed from outside: the view's own.
    own = null;
    expect(wheel({ deltaY: -100 })).toBe(false);
    expect(size()).toBeNull();
  });
});
