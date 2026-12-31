import { describe, expect, it } from 'vitest';
import { ShotRows } from './shotRows';
import type { Shot } from './weapons';

const shot = (i: number, more: Partial<Shot> = {}): Shot => ({ t: i / 8, row: i, o: [i, 2, 3], dir: [0, 1, 0], speed: 850, range: 1500, arc: 0, gun: '', ...more });

describe('the shots as numbers side by side', () => {
  it('gives each back as it was added', () => {
    const l = new ShotRows();
    const all = Array.from({ length: 1000 }, (_, i) => shot(i, i % 3 === 0 ? { end: [i, -5, 0.5], person: i % 7 } : i % 3 === 1 ? { gun: 'torpedo', arc: 12 } : { gun: 'main' }));
    for (const s of all) l.add(s);
    l.done();
    expect(l.length).toBe(1000);
    expect(all.map((_, i) => l.get(i))).toEqual(all);
  });

  it('puts them in the order of time, those of one moment as they came', () => {
    const l = new ShotRows();
    for (const [row, t] of [[0, 5], [1, 2], [2, 5], [3, 1], [4, 2]]) l.add(shot(0, { row, t }));
    l.done();
    expect([0, 1, 2, 3, 4].map((i) => l.rowOf(i))).toEqual([3, 1, 4, 0, 2]);
    expect([0, 1, 2, 3, 4].map((i) => l.at(i))).toEqual([1, 2, 2, 5, 5]);
    expect(l.from(2)).toBe(1);
    expect(l.from(2.5)).toBe(3);
    expect(l.from(9)).toBe(5);
    expect(l.from(-1)).toBe(0);
  });

  it('is numbers in buffers, whatever their count: nothing for a collection to go through', () => {
    const l = new ShotRows();
    for (let i = 0; i < 5000; i++) l.add(shot(i));
    l.done();
    const held = Object.values(l).filter((v): v is ArrayBufferView => ArrayBuffer.isView(v));
    expect(held.reduce((n, a) => n + a.byteLength, 0)).toBe(5000 * 65);
    expect(Object.values(l).some(Array.isArray)).toBe(false);
  });
});
