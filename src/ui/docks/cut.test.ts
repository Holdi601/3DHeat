import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bandOf, storeysOfBand } from '../../cut/moves';
import type { CutPlace } from '../../cut/place';
import { storeysAt } from '../../cut/storeys';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { cleanedInput, deadKeySpent, noteDeadKey } from '../deadKey';
import { useShell } from '../shell/shellStore';
import { cutToSpot, eyeLevel, following, followLook, forgetCuts, pushSide, setBox, setCutEngine, setTakes, slabDeep, spots, stepCut, toggleBox, toggleCut, toggleFollowFloor, toggleSide, useCut } from './cut';
import type { Engine } from '../../render/engine';
import type { Dataset } from '../../state/types';
import { cutHeldWheel, cutKeyDown, cutKeyUp, cutWheel, installCutKeys, TAP_MS } from './cutKeys';

const words = vi.hoisted(() => [] as string[]);
vi.mock('../shell/kit', () => ({ toast: (text: string) => void words.push(text) }));

const place: CutPlace = { storeys: storeysAt([{ floor: -3, short: 'B' }, { floor: 0 }, { floor: 3 }], 1), minY: -3, maxY: 7, unitsPerMetre: 1, heights: null, outside: null };
const base = { enabled: false, axis: 'y' as const, center: 0, thickness: 500, outsideOpacity: 0, clipHeat: true, clipLevel: undefined, mapTop: undefined };
const slice = () => useStore.getState().slice;
/** The storeys cut to: '0' the lowest; 'all' with nothing cut. */
const cut = () => (slice().enabled ? String(storeysOfBand(place, bandOf(slice()))?.join('-') ?? 'free') : 'all').replace(/^(\d)-\1$/, '$1');
const said = () => words.join(' | ');

let now = 0;
const key = (code: string, o: Partial<KeyboardEvent> = {}) => ({ code, key: code === 'Backquote' ? 'Dead' : code, repeat: false, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, target: null, timeStamp: (now += 20), ...o }) as KeyboardEvent;
const keyOf = key;
const wheel = (deltaY: number, o: Partial<WheelEvent> = {}) => ({ deltaX: 0, deltaY, deltaMode: 0, shiftKey: false, ...o }) as WheelEvent;
const tap = () => (cutKeyDown(key('Backquote')), cutKeyUp(key('Backquote')));

beforeEach(() => {
  vi.stubGlobal('window', globalThis);
  forgetCuts();
  words.length = 0;
  useCut.setState({ place, drawn: null, units: null, follow: true, released: false, followed: null, held: false, exact: false });
  useStore.setState({ slice: base });
  useShell.setState({ layout: 'docks' });
  useRaceStore.setState({ tab: 'match' });
});

describe('the cut key', () => {
  it('tapped with no cut yet takes the roof off, then is everything and back', () => {
    tap();
    expect(cut()).toBe('2');
    stepCut(-1);
    expect(cut()).toBe('1');
    tap();
    expect(cut()).toBe('all');
    tap();
    expect(cut()).toBe('1');
  });

  it('tapped first with someone selected, or a spot clicked, cuts to there', () => {
    spots.list = [{ kind: 'spot', y: -2, name: '' }, { kind: 'selected', y: 0.1, name: 'A' }];
    tap();
    expect(cut()).toBe('1');
    expect(cutToSpot('spot')).toBe(true);
    expect(cut()).toBe('0');
  });

  it('held gives the wheel to the cut wherever the pointer is, and is no tap then', () => {
    expect(cutHeldWheel(wheel(100))).toBe(false);
    cutKeyDown(key('Backquote'));
    // The system repeats a held key: still one press.
    expect(cutKeyDown(key('Backquote', { repeat: true }))).toBe(true);
    expect(cutHeldWheel(wheel(100))).toBe(true);
    expect(cut()).toBe('2');
    cutHeldWheel(wheel(100));
    expect(cut()).toBe('1');
    cutHeldWheel(wheel(-100, { shiftKey: true }));
    expect(cut()).toBe('1-2');
    // Shift turns the wheel sideways on some systems.
    cutHeldWheel(wheel(0, { deltaX: 100, shiftKey: true }));
    expect(cut()).toBe('1');
    // It goes on repeating after the wheel, and is no new press.
    cutKeyDown(key('Backquote', { repeat: true }));
    cutKeyUp(key('Backquote'));
    expect(cut()).toBe('1');
    expect(cutHeldWheel(wheel(100))).toBe(false);
  });

  it('held long without the wheel does nothing', () => {
    cutKeyDown(key('Backquote'));
    now += TAP_MS;
    cutKeyUp(key('Backquote'));
    expect(cut()).toBe('all');
  });

  it('is let go of with the window: a release outside is never seen', () => {
    const on = new Map<string, (e: unknown) => void>();
    const target = { addEventListener: (t: string, f: (e: unknown) => void) => on.set(t, f), removeEventListener: () => {} };
    vi.stubGlobal('window', target);
    vi.stubGlobal('document', { ...target, activeElement: null, visibilityState: 'visible' });
    const off = installCutKeys();
    const ev = Object.assign(key('Backquote'), { preventDefault: vi.fn(), stopPropagation: vi.fn() });
    on.get('keydown')!(ev);
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(useCut.getState().held).toBe(true);
    on.get('blur')!({});
    expect(useCut.getState().held).toBe(false);
    expect(cutHeldWheel(wheel(100))).toBe(false);
    expect(cut()).toBe('all');
    off();
    vi.unstubAllGlobals();
  });

  it('adds up the small steps of a touch pad to a notch, and starts over when it turns', () => {
    for (let i = 0; i < 5; i++) cutWheel(wheel(10));
    expect(cut()).toBe('all');
    cutWheel(wheel(10));
    expect(cut()).toBe('2');
    for (let i = 0; i < 5; i++) cutWheel(wheel(10));
    cutWheel(wheel(-10));
    expect(cut()).toBe('2');
  });

  it('is a letter in a text box, and nothing in the classic layout or without a map', () => {
    class Input {}
    vi.stubGlobal('HTMLInputElement', Input);
    const box = { tagName: 'INPUT', type: 'text' } as unknown as EventTarget;
    expect(cutKeyDown(key('Backquote', { target: box }))).toBe(false);
    useShell.setState({ layout: 'classic' });
    expect(cutKeyDown(key('Backquote'))).toBe(false);
    useShell.setState({ layout: 'docks' });
    useRaceStore.setState({ tab: 'race' });
    expect(cutKeyDown(key('Backquote'))).toBe(false);
    useRaceStore.setState({ tab: 'heat' });
    useCut.setState({ place: null });
    expect(cutKeyDown(key('Backquote'))).toBe(false);
  });

  it('has its other combinations: selection, follow, a storey up and down', () => {
    cutKeyDown(key('Backquote', { shiftKey: true, key: '°' }));
    expect(cut()).toBe('all');
    expect(said()).not.toBe('');
    spots.list = [{ kind: 'selected', y: 3.2, name: 'A' }];
    cutKeyDown(key('Backquote', { shiftKey: true, key: '°' }));
    expect(cut()).toBe('2');
    cutKeyDown(key('PageDown', { altKey: true }));
    expect(cut()).toBe('1');
    cutKeyDown(key('PageUp', { altKey: true }));
    expect(cut()).toBe('2');
    useCut.setState({ followed: 'A' });
    cutKeyDown(key('Backquote', { ctrlKey: true }));
    expect(useCut.getState().follow).toBe(false);
    // Held for none of them.
    expect(useCut.getState().held).toBe(false);
  });
});

describe('the dead key ^', () => {
  const typed = (data: string) => cleanedInput({ inputType: 'insertText', data } as InputEvent);
  it('leaves nothing on the next letter typed', () => {
    noteDeadKey({ key: 'Dead' });
    expect(typed('â')).toBe('a');
    // Once: the next one is the writer's own.
    expect(typed('â')).toBeNull();
    noteDeadKey({ key: 'Dead' });
    expect(typed('^t')).toBe('t');
    noteDeadKey({ key: 'Dead' });
    expect(typed('x')).toBeNull();
  });

  it('is spent on a key pressed in the view, and there is none on a US keyboard', () => {
    noteDeadKey({ key: 'Dead' });
    const key = (k: string, ctrlKey = false) => ({ key: k, ctrlKey, metaKey: false });
    deadKeySpent(key('Shift'), false);
    deadKeySpent(key('w'), false);
    expect(typed('â')).toBeNull();
    // The same with the keys as they come in: flown on after the tap, a letter written later is whole.
    tap();
    cutKeyDown(keyOf('KeyW'));
    expect(typed('â')).toBeNull();
    // Ctrl+K opens the search: the letter typed there is the first one.
    noteDeadKey({ key: 'Dead' });
    deadKeySpent(key('k', true), false);
    deadKeySpent(key('â'), true);
    expect(typed('â')).toBe('a');
    // A ^ typed into the box is meant.
    noteDeadKey({ key: 'Dead' });
    deadKeySpent(key('Dead'), true);
    expect(typed('â')).toBeNull();
    noteDeadKey({ key: '`' });
    expect(typed('à')).toBeNull();
  });
});

describe('follow my floor', () => {
  const at = (y: number, t: number, who: number | null = 7) => followLook(who, 'Juno', who === null ? null : y, t);

  it('is on while someone is followed, and its cut goes with them', () => {
    at(0.1, 0);
    at(0.1, 0.1);
    expect(cut()).toBe('1');
    expect(said()).toBe('');
    for (let t = 0.2; t < 1.2; t += 0.1) at(3.1, t);
    expect(cut()).toBe('2');
    expect(said()).toContain('Juno');
    at(0, 2, null);
    expect(cut()).toBe('all');
  });

  it('lets go when the cut is moved by hand, says so, and comes back by its button', () => {
    at(0.1, 0);
    at(0.1, 0.1);
    stepCut(-1);
    expect(following()).toBe(false);
    expect(said()).not.toBe('');
    at(0.1, 0.2);
    expect(cut()).toBe('0');
    toggleFollowFloor();
    at(0.1, 0.3);
    expect(cut()).toBe('1');
    // The user's own cut stays when they stop following.
    stepCut(-1);
    at(0, 1, null);
    expect(cut()).toBe('0');
  });

  it('comes back with the key: everything, then the one followed again', () => {
    at(0.1, 0);
    at(0.1, 0.1);
    toggleCut();
    at(0.1, 0.2);
    expect(cut()).toBe('all');
    toggleCut();
    expect(following()).toBe(true);
    for (let t = 0.3; t < 1.3; t += 0.1) at(3.1, t);
    expect(cut()).toBe('2');
  });
});

describe('the one followed is out of the house', () => {
  const look = (y: number, t: number, outside: boolean) => followLook(7, 'Juno', y, t, false, false, outside);

  it('and everything is shown, until they are in again', () => {
    look(3.1, 0, false);
    look(3.1, 0.1, false);
    expect(cut()).toBe('2');
    for (let t = 0.2; t < 1.6; t += 0.1) look(3.1, t, true);
    expect([cut(), useCut.getState().outside, following()]).toEqual(['all', true, true]);
    for (let t = 1.6; t < 2.4; t += 0.1) look(0.1, t, false);
    expect([cut(), useCut.getState().outside]).toEqual(['1', false]);
  });
});

describe('the one followed is knocked out', () => {
  const look = (y: number | null, t: number, fell = false, who = 7, name = 'Juno') => followLook(who, name, y, t, false, fell);

  it('and the cut stays where they fell, says so, and goes nowhere by itself', () => {
    look(3.1, 0);
    look(3.1, 0.1);
    expect(cut()).toBe('2');
    // The body slides down the stairs, the row ends: neither moves it.
    for (let t = 0.2; t < 3; t += 0.2) look(t < 2 ? 0 : null, t, true);
    expect([cut(), useCut.getState().fell, following()]).toEqual(['2', true, true]);
    expect(said()).toBe('');
    // The next round: there again, on another floor, at once and without a word.
    look(0.1, 40);
    look(0.1, 40.1);
    expect([cut(), useCut.getState().fell]).toEqual(['1', false]);
    expect(said()).toBe('');
  });

  it('and goes with the camera to the next player, and says whose floor it is', () => {
    look(3.1, 0);
    look(3.1, 0.1);
    look(3.1, 0.2, true);
    look(0.1, 0.3, false, 8, 'Mara');
    look(0.1, 0.4, false, 8, 'Mara');
    expect([cut(), useCut.getState().fell, useCut.getState().followed]).toEqual(['1', false, 'Mara']);
    expect(said()).toContain('Mara');
  });
});

describe('the cuts from the side', () => {
  const box = { minX: 2, maxX: 6, minZ: 1, maxZ: 4 };
  beforeEach(() => {
    useStore.setState({ dataset: { bounds: { minX: 0, maxX: 40, minY: -3, maxY: 7, minZ: 0, maxZ: 20 } } as unknown as Dataset, level: null });
    // Looking along +x, at the middle of the map.
    setCutEngine({ canvas: { clientWidth: 100, clientHeight: 80 }, worldAt: () => ({ x: 20, y: 0, z: 10 }), planeAt: (_x: number, y: number) => ({ x: 20 + (40 - y), y: 0, z: 10 }), cameraPose: () => ({ position: { x: 0, y: 9, z: 10 }, forward: { x: 1, y: 0, z: 0 } }) } as unknown as Engine);
    return () => (setCutEngine(null), useStore.setState({ dataset: null }));
  });

  it('are on and off by one press, facing the one looking, beside the storey', () => {
    stepCut(-1);
    expect(cutKeyDown(key('Backslash'))).toBe(true);
    expect(slice().side).toMatchObject({ x: 1, z: 0, from: 20 });
    expect(cut()).toBe('2');
    // Held down it repeats: one press.
    cutKeyDown(key('Backslash', { repeat: true }));
    expect(slice().side).toBeTruthy();
    expect(cutKeyDown(key('BracketRight', { altKey: true }))).toBe(true);
    expect(slice().side!.from).toBeGreaterThan(20);
    pushSide(500);
    expect(slice().side!.from).toBe(40);
    slabDeep(3);
    expect(slice().side!.deep).toBe(3);
    toggleSide();
    expect([slice().side, cut()]).toEqual([undefined, '2']);
    // With none there the keys stay what they are elsewhere.
    expect(cutKeyDown(key('BracketRight', { altKey: true }))).toBe(false);
  });

  it('go with everything, and come back with it', () => {
    stepCut(-1);
    toggleSide();
    setBox(box);
    tap();
    expect([slice().enabled, slice().side, slice().box]).toEqual([false, undefined, undefined]);
    tap();
    expect([cut(), slice().side?.from, slice().box]).toEqual(['2', 20, box]);
    // The height alone taken away leaves them.
    stepCut(1);
    expect([cut(), slice().box]).toEqual(['all', box]);
    tap();
    expect(slice().box).toBeUndefined();
  });

  it('leave the floor followed alone', () => {
    followLook(7, 'Juno', 0.1, 0);
    followLook(7, 'Juno', 0.1, 0.1);
    toggleSide();
    setBox(box);
    expect([following(), cut()]).toEqual([true, '1']);
    for (let t = 0.2; t < 1.2; t += 0.1) followLook(7, 'Juno', 3.1, t);
    expect([cut(), slice().side?.from, slice().box]).toEqual(['2', 20, box]);
  });

  it('the box is drawn by the next drag on the map, and there is none at eye level', () => {
    toggleBox();
    expect(useCut.getState().boxing).toBe(true);
    setBox(box);
    expect([useCut.getState().boxing, slice().box]).toEqual([false, box]);
    eyeLevel(true);
    expect(slice().box).toBeUndefined();
    eyeLevel(false);
    expect(slice().box).toEqual(box);
    toggleBox();
    expect([slice().box, useCut.getState().boxing]).toEqual([undefined, false]);
  });
});

describe('what the cut takes', () => {
  it('is the map, the data or both, never neither', () => {
    const takes = () => [slice().clipLevel ?? true, slice().clipHeat];
    setTakes('data');
    expect(takes()).toEqual([true, false]);
    setTakes('map');
    expect(takes()).toEqual([false, true]);
    setTakes('data');
    expect(takes()).toEqual([true, false]);
    setTakes('data');
    expect(takes()).toEqual([true, true]);
  });

  it('leaves a trace of the map at first, and what was set after that', () => {
    stepCut(-1);
    expect(slice().outsideOpacity).toBeGreaterThan(0);
    useStore.getState().patchSlice({ outsideOpacity: 0 });
    toggleCut();
    toggleCut();
    expect(slice().outsideOpacity).toBe(0);
  });
});
