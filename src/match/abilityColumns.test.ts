import { afterEach, describe, expect, it } from 'vitest';
import { setColumnAsk } from '../data/columnWant';
import { sliceBudget, WAIT } from '../data/slices';
import type { Dataset } from '../state/types';
import { castsOf } from './abilityHeat';
import { abilityUses, abilityUsesSteps } from './abilityUses';

const words = (name: string, ...w: string[]) => ({ name, kind: 'category', categories: [...new Set(w)], data: Uint32Array.from(w, (x) => [...new Set(w)].indexOf(x)) });
const numbers = (name: string, ...v: number[]) => ({ name, kind: 'number', data: Float32Array.from(v) });

/** A wall thrown at a point, the point's columns still in the file. */
function table(event = 'ability'): Dataset {
  return {
    id: 'd', count: 2, timeSorted: true, axes: { up: 'y', flipX: false, flipY: false, flipZ: false, scale: 1 },
    px: new Float32Array(2), py: new Float32Array(2), pz: new Float32Array(2), time: Float32Array.of(1, 2),
    personId: new Uint32Array(2), personLabels: ['Paradox'],
    attrs: [words('event', 'position', event), words('text', '', 'time_wall'), words('other', '', 'ability')],
  } as unknown as Dataset;
}
const late = () => [numbers('toX', NaN, 5), numbers('toY', NaN, 0), numbers('toZ', NaN, 7)] as unknown as Dataset['attrs'];

const ms = sliceBudget.ms;
afterEach(() => {
  sliceBudget.ms = ms;
  setColumnAsk(null);
});

describe('columns abilities are read from', () => {
  it('waits for where a cast was aimed when the load left it in the file', () => {
    sliceBudget.ms = 2;
    const d = table();
    let asked: readonly string[] = [];
    setColumnAsk((names) => ((asked = names), !d.attrs.some((a) => a.name === 'toX')));
    const g = abilityUsesSteps(d);
    expect(g.next()).toEqual({ value: WAIT, done: false });
    expect(asked).toEqual(expect.arrayContaining(['toX', 'dirX', 'target', 'orderTime']));
    // The heat of casts says nothing yet, and keeps nothing.
    expect(castsOf(d)).toEqual([]);
    d.attrs.push(...late());
    let r = g.next();
    while (!r.done) r = g.next();
    expect(r.value[0].at).toEqual([5, 0, 7]);
    expect(castsOf(d)[0].at).toEqual([5, 0, 7]);
  });

  it('never waits where it must answer now, nor asks for a table without abilities', () => {
    sliceBudget.ms = 2;
    setColumnAsk(() => true);
    expect(abilityUses(table())).toHaveLength(1);
    expect(abilityUsesSteps(table('shot')).next().done).toBe(true);
  });
});
