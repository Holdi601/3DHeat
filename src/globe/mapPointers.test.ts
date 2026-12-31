import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MapPointers } from './mapPointers';

const at = (pointerId: number, pointerType: string, clientX = 0, clientY = 0) => ({ pointerId, pointerType, clientX, clientY });

describe('what is down on the World map', () => {
  it('two fingers are two', () => {
    const p = new MapPointers();
    expect(p.press(at(1, 'touch'))).toBe(true);
    expect(p.press(at(2, 'touch', 50))).toBe(true);
    expect(p.size).toBe(2);
    expect(p.lift(1)).toBe(true);
    expect(p.size).toBe(1);
  });

  it('a palm beside the pen is none, whether it came after or before', () => {
    const p = new MapPointers();
    p.press(at(1, 'touch'));
    expect(p.press(at(7, 'pen', 100))).toBe(true);
    expect([...p.keys()]).toEqual([7]);
    expect(p.press(at(2, 'touch', 300))).toBe(false);
    expect(p.size).toBe(1);
    // The palm lifts: nothing ends. The pen lifts: what still rests there does not begin to drag.
    expect(p.lift(1)).toBe(false);
    expect(p.lift(7)).toBe(true);
    expect(p.size).toBe(0);
    expect(p.get(2)).toBeUndefined();
    expect(p.press(at(3, 'touch'))).toBe(true);
  });

  it('is what the map asks', () => {
    const view = readFileSync(new URL('../ui/globe/GlobeView.tsx', import.meta.url), 'utf8');
    expect(view).toMatch(/new MapPointers\(\)/);
    expect(view).toMatch(/if \(!pointers\.press\(e\)\) return;/);
  });
});
