import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { bindActions, placesOf, shortcut, type Place } from './shortcuts';
import { DEAD_PX, MOVE_PX, WHEEL_CANDIDATES, WHEEL_SLOTS, chooseAndClose, itemOfKey, noteUse, resetCounts, sliceAt, slicePos, stillHolding, useWheel, wheelItems } from './radial';

const english: Record<string, string> = Object.assign(
  {},
  ...readdirSync(join(__dirname, '../../i18n/locales/en')).map((f) => JSON.parse(readFileSync(join(__dirname, '../../i18n/locales/en', f), 'utf8'))),
);
const press = (code: string, key = '') => ({ code, key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false });

describe('the quick wheel', () => {
  beforeEach(() => resetCounts());

  it('offers only shortcuts of the table that work on that tab, each with its words', () => {
    for (const [place, items] of Object.entries(WHEEL_CANDIDATES) as [Place, typeof WHEEL_CANDIDATES.heat][]) {
      for (const it of items) {
        const s = shortcut(it.shortcut);
        expect(s, it.id).toBeDefined();
        expect(placesOf(s!), `${it.id} on ${place}`).toContain(place);
        expect(english[it.label], it.label).toBeTruthy();
      }
      expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    }
  });

  it('puts the most used first, the usual order after, eight at most, only what can run', () => {
    const all = () => true;
    expect(wheelItems('heat', {}, all).map((i) => i.id)).toEqual(WHEEL_CANDIDATES.heat.slice(0, WHEEL_SLOTS).map((i) => i.id));
    const used = { 'display:3': 5, goTo: 9 };
    expect(wheelItems('heat', used, all).slice(0, 3).map((i) => i.id)).toEqual(['goTo', 'display:3', 'play']);
    expect(wheelItems('heat', {}, (id) => id !== 'play')[0].id).toBe('frame');
    expect(wheelItems('library', {}, all)).toEqual([]);
  });

  it('keeps the match ring in fixed places: back west, forward east, keys 1-8 clockwise from north (R3-12)', () => {
    const all = () => true;
    const ids = wheelItems('match', { play: 99, bookmark: 50 }, all).map((i) => i.id);
    expect(ids).toEqual(['resetView', 'followView', 'nextEvent', 'goTo', 'noteHere', 'map', 'prevEvent', 'toStart']);
    expect(ids.indexOf('nextEvent') - ids.indexOf('prevEvent')).toBe(-4);
    // A slot whose action cannot run now takes the most used of the rest; the others stay where they are.
    const some = wheelItems('match', { play: 99 }, (id) => id !== 'map').map((i) => i.id);
    expect(some[5]).toBe('play');
    expect(some[2]).toBe('nextEvent');
    expect(some[6]).toBe('prevEvent');
  });

  it('counts uses on this machine, by the wheel and by the keys', () => {
    noteUse('plan', 'tools:4');
    noteUse('plan', 'tools:4');
    noteUse('plan', 'not-on-the-wheel');
    expect(wheelItems('plan', undefined, () => true)[0].id).toBe('tools:4');
    // The digits are the heat's on every tab (2026-12-20): on the board a digit is no tool.
    expect(itemOfKey('plan', press('Digit5', '5'))).toBe(null);
    // The marking keys on the board are its Draw, Erase and Measure.
    expect(itemOfKey('plan', press('KeyB', 'b'))).toBe('tools:6');
    expect(itemOfKey('plan', press('KeyU', 'u'))).toBe('tools:8');
    expect(itemOfKey('plan', press('KeyO', 'o'))).toBe('tools:4');
    expect(itemOfKey('heat', press('Digit7', '7'))).toBe('display:2');
    expect(itemOfKey('heat', press('Digit2', '2'))).toBe('modes:1');
    expect(itemOfKey('heat', press('KeyK', 'k'))).toBe('play');
  });

  it('points by direction: up is the first slice, then clockwise; the middle is nothing', () => {
    expect(sliceAt(0, -100, 8, DEAD_PX)).toBe(0);
    expect(sliceAt(100, 0, 8, DEAD_PX)).toBe(2);
    expect(sliceAt(0, 100, 8, DEAD_PX)).toBe(4);
    expect(sliceAt(-100, -100, 8, DEAD_PX)).toBe(7);
    expect(sliceAt(5, 5, 8, DEAD_PX)).toBe(-1);
    for (let i = 0; i < 6; i++) {
      const p = slicePos(i, 6, 100);
      expect(sliceAt(p.x, p.y, 6, DEAD_PX)).toBe(i);
    }
  });

  it('tells a held middle press from a drag of the camera', () => {
    expect(stillHolding(100, 100, 100 + MOVE_PX - 1, 100)).toBe(true);
    expect(stillHolding(100, 100, 100, 100 + MOVE_PX)).toBe(false);
  });

  it('runs the picked action with which one it is, and closes', () => {
    const got: (number | undefined)[] = [];
    const unbind = bindActions({ tools: (arg) => got.push(arg), undo: () => got.push(-1) });
    try {
      expect(useWheel.getState().show('plan', 10, 10, 'mouse')).toBe(true);
      const i = useWheel.getState().items.findIndex((x) => x.id === 'tools:4');
      expect(chooseAndClose(i)).toBe(true);
      expect(got).toEqual([4]);
      expect(useWheel.getState().open).toBe(false);
      // Let go in the middle: nothing.
      useWheel.getState().show('plan', 10, 10, 'mouse');
      expect(chooseAndClose(-1)).toBe(false);
      expect(got).toEqual([4]);
    } finally {
      unbind();
    }
  });
});
