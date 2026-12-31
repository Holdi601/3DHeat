import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { figureSignsText, levelNow, withLevelNow } from './figureSigns';
import type { InfluenceSpan } from './types';

const span = (p: Partial<InfluenceSpan>): InfluenceSpan => ({
  row: 0, session: 0, unit: 'A', person: 0, id: 'x', name: 'X', kind: 'status', effect: 0, from: 0, to: null, by: '', bySlot: '',
  on: 'own', source: 'recorded', sizeSource: '', level: null, levelUnit: '', levelColumn: '', changes: [], ...p,
});

const ds = { attrs: [{ name: 'stamina', kind: 'number', data: new Float32Array([1, 0.6, NaN]), min: 0, max: 1 }] } as unknown as Dataset;

describe('signs at the figure', () => {
  it('reads the level from its column on the row now, the span\'s own level first', () => {
    expect(levelNow(ds, span({ levelColumn: 'stamina' }), 1)).toBeCloseTo(0.6);
    expect(levelNow(ds, span({ levelColumn: 'stamina' }), 2)).toBeNull();
    expect(levelNow(ds, span({ levelColumn: 'missing' }), 1)).toBeNull();
    expect(levelNow(ds, span({ level: 0.3, levelColumn: 'stamina' }), 1)).toBe(0.3);
    const [s] = withLevelNow(ds, [span({ levelColumn: 'stamina' })], 1);
    expect(s.level).toBeCloseTo(0.6);
  });

  it('writes helping first, then hindering, levels as a share, at most three and "+n"', () => {
    const on = [
      span({ id: 'tired', name: 'Tired', effect: -1, levelColumn: 'stamina' }),
      span({ id: 'boost', name: 'Boost', effect: 1 }),
      span({ id: 'boost', name: 'Boost', effect: 1 }),
      span({ id: 'crouch', name: 'Crouched', effect: 0 }),
      span({ id: 'hide', name: 'Hide', effect: 1, on: 'incoming' }),
    ];
    const text = figureSignsText(on, (s) => levelNow(ds, s, 1));
    expect(text).toBe('▲ Boost  ▼ Tired 60 %  ● Crouched  +1');
    expect(figureSignsText([], () => null)).toBe('');
  });
});
