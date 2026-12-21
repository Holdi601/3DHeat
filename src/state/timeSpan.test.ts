import { afterEach, describe, expect, it } from 'vitest';
import { currentScope } from '../volumes/scope';
import { useStore } from './store';
import { fixedWindow, spanBetween, spanFrom, spanOf, spanRound } from './timeSpan';
import type { Dataset } from './types';

const tl = (p = {}) => ({ mode: 'play' as const, window: 'fixed' as const, windowSeconds: 30, playing: false, span: null, ...p });

describe('a span of time', () => {
  it('stands where it was put, wherever the playhead is', () => {
    expect(fixedWindow(tl(), 100)).toEqual({ end: 100, seconds: 30 });
    expect(fixedWindow(tl({ span: [20, 60] }), 100)).toEqual({ end: 60, seconds: 40 });
    expect(spanOf(tl({ span: [20, 60], window: 'cumulative' }))).toBeNull();
    expect(spanOf(tl({ span: [20, 60], mode: 'all' }))).toBeNull();
  });

  it('builds up from its start while it is played', () => {
    expect(fixedWindow(tl({ span: [20, 60], playing: true }), 35)).toEqual({ end: 35, seconds: 15 });
    expect(fixedWindow(tl({ span: [20, 60], playing: true }), 61)).toEqual({ end: 60, seconds: 40 });
  });

  it('swaps its ends when one is dragged over the other, stays inside and has a least length', () => {
    expect(spanBetween(60, 20, [0, 100])).toEqual([20, 60]);
    expect(spanBetween(-5, 120, [0, 100])).toEqual([0, 100]);
    expect(spanBetween(50, 50, [0, 100])).toEqual([50, 51]);
    expect(spanBetween(100, 100, [0, 100])).toEqual([99, 100]);
    expect(spanRound(50, [0, 100])).toEqual([37.5, 62.5]);
    expect(spanRound(2, [0, 100])).toEqual([0, 25]);
    expect(spanRound(99, [0, 100])).toEqual([75, 100]);
  });

  it('takes from a session or a saved view only two times in order', () => {
    expect(spanFrom([1, 2])).toEqual([1, 2]);
    for (const v of [null, undefined, [2, 1], [1], [1, NaN], ['1', '2'], { 0: 1, 1: 2 }]) expect(spanFrom(v)).toBeNull();
  });
});

describe('the span in the store', () => {
  afterEach(() => useStore.setState({ dataset: null }));

  it('ends with any other way of showing the time, not with a new speed', () => {
    const { patchTimeline } = useStore.getState();
    const span = () => useStore.getState().timeline.span ?? null;
    patchTimeline({ mode: 'play', window: 'fixed', span: [1, 5] });
    patchTimeline({ speed: 2 });
    expect(span()).toEqual([1, 5]);
    patchTimeline({ window: 'cumulative' });
    expect(span()).toBeNull();
    patchTimeline({ mode: 'play', window: 'fixed', span: [1, 5] });
    patchTimeline({ mode: 'all' });
    expect(span()).toBeNull();
  });

  it('is what the numbers count, in a heat and not in the figure replay', () => {
    const d = { count: 0, time: new Float32Array(0), timeRange: [0, 100], attrs: [], sessionId: null } as unknown as Dataset;
    useStore.setState({ dataset: d, mode: 'heat-simple' });
    useStore.getState().patchTimeline({ mode: 'play', window: 'fixed', span: [20, 60] });
    expect(currentScope(useStore.getState(), 90)).toMatchObject({ timeLo: 20, timeHi: 60 });
    useStore.setState({ mode: 'team' });
    expect(currentScope(useStore.getState(), 90)).toMatchObject({ timeHi: 90 });
    useStore.setState({ mode: 'heat-simple' });
  });
});
