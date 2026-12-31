/**
 * The World map's setup, run without a browser: the view opens with a
 * recording loaded, and goes to it. An error in the setup takes the whole page
 * down, and flying off before everything was made did (2026-12-31).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StateCreator } from 'zustand/vanilla';

const effects = vi.hoisted(() => [] as Array<() => (() => void) | void>);
const refs = vi.hoisted(() => ({ next: () => null as unknown }));

vi.mock('react', async (real) => {
  const r = await real<typeof import('react')>();
  return {
    ...r,
    useEffect: (f: () => void) => void effects.push(f),
    useRef: () => ({ current: refs.next() }),
    useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => undefined],
  };
});
// A store read in a component, without React: what it holds now.
vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  const make = (init: StateCreator<object>) => {
    const s = createStore(init);
    return Object.assign((pick?: (v: unknown) => unknown) => (pick ? pick(s.getState()) : s.getState()), s);
  };
  return { create: (init?: StateCreator<object>) => (init ? make(init) : make) };
});
/** Anything may be read from it and called on it. */
const anything = vi.hoisted(() => (): unknown => {
  const f = Object.assign(() => undefined, {});
  return new Proxy(f, { get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'length' ? 0 : anything()), construct: () => anything() as object, apply: () => undefined });
});
vi.mock('../../globe/gl', () => ({ GlobeGl: class { gl = {}; makeBase() {} setHeat() {} setHeatWeights() {} free() {} dispose() {} } }));
vi.mock('../../globe/layers', () => ({ GlobeLayers: class { units = { stats: {} }; idle = true; dispose() {} } }));
vi.mock('../../globe/tiles', () => ({ workerSource: () => null, GlobeTiles: class { entries = new Map(); arrived = []; pending = 0; setOptions() {} heightAt() { return 0; } dispose() {} } }));

const { GlobeView } = await import('./GlobeView');
const { useGlobeStore } = await import('../../globe/store');
const { useGlobeUnits } = await import('../../globe/unitsStore');

const recording = (name: string) => ({ name, from: 0, to: 60, matches: [], box: [46.9, 7, 47, 7.2] as [number, number, number, number] });

/** Opens the tab; gives back how to leave it. */
function open(): () => void {
  effects.length = 0;
  (GlobeView as () => unknown)();
  const close = effects.map((f) => f()).filter((f): f is () => void => typeof f === 'function');
  return () => close.forEach((f) => f());
}

describe('opening the World map', () => {
  beforeEach(() => {
    refs.next = () => Object.assign(Object.create({}), { getContext: () => anything(), addEventListener() {}, removeEventListener() {}, focus() {}, clientWidth: 800, clientHeight: 600, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) });
    vi.stubGlobal('document', { activeElement: null, body: null, addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
  });

  it('works with a recording loaded, goes there once, and leaves the view alone after', () => {
    const flights = () => useGlobeStore.getState().fly?.seq ?? 0;
    // Looked at the earth before, without a recording: nobody is sent anywhere.
    open()();
    expect(flights()).toBe(0);
    // Come back with one, as after dropping a file on the map.
    useGlobeUnits.getState().set({ recording: recording('a.acmi') });
    const leave = open();
    expect(flights()).toBe(1);
    expect(useGlobeStore.getState().fly!.lat).toBeCloseTo(46.95, 5);
    // Another one while the map is open.
    useGlobeUnits.getState().set({ recording: recording('b.acmi') });
    expect(flights()).toBe(2);
    leave();
    open()();
    expect(flights()).toBe(2);
  });
});
