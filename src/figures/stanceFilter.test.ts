import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { stanceFilters, stanceKept, withStance } from './stanceFilter';

const num = (name: string, data: number[]): AttributeColumn => ({ name, kind: 'number', data: Float32Array.from(data), min: Math.min(...data), max: Math.max(...data) }) as AttributeColumn;
const set = (attrs: AttributeColumn[]): Dataset => ({ attrs, count: 3 }) as unknown as Dataset;

describe('Filter › Stance', () => {
  it('words: each stance the column has, by its categories', () => {
    const d = set([{ name: 'stance', kind: 'category', categories: ['stand', 'crouch', 'prone'], data: Uint32Array.from([0, 1, 2]), min: 0, max: 2 } as AttributeColumn]);
    expect(stanceFilters(d).map((s) => s.choice)).toEqual(['stand', 'crouch', 'prone']);
    expect(stanceFilters(d)[1].filter).toEqual({ kind: 'categories', column: 'stance', allowed: [1] });
  });

  it('a crouch share and in the air (Counter-Strike 2), with standing as the share\'s low end', () => {
    const d = set([num('crouch', [0, 0.4, 1]), num('inAir', [0, 1, 0])]);
    expect(stanceFilters(d).map((s) => s.choice)).toEqual(['stand', 'crouch', 'air']);
  });

  it('nothing the recording does not say', () => {
    expect(stanceFilters(set([num('speed', [1, 2])]))).toEqual([]);
    // Nobody ever crouched: no "crouched".
    expect(stanceFilters(set([num('crouch', [0, 0.1])])).map((s) => s.choice)).toEqual(['stand']);
  });

  it('one at a time; the same again takes it off; other filters stay', () => {
    const d = set([num('crouch', [0, 0.4, 1]), num('inAir', [0, 1, 0]), num('speed', [0, 1, 2])]);
    const speed = { kind: 'range' as const, column: 'speed', min: 1, max: 2 };
    const a = withStance([speed], d, 'crouch');
    expect(a.map((f) => stanceKept(f, d))).toEqual([null, 'crouch']);
    const b = withStance(a, d, 'air');
    expect(b.map((f) => stanceKept(f, d))).toEqual([null, 'air']);
    expect(withStance(b, d, 'air')).toEqual([speed]);
  });
});
