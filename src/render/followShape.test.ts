/** The follow camera started before the units are known: it takes the person for a person as soon as they are. */

import { expect, it, vi } from 'vitest';

let ready = false;
vi.mock('../ui/replay/units', async (real) => ({ ...(await real<typeof import('../ui/replay/units')>()), unitsSoon: () => (ready ? { units: [{}], personUnit: Int32Array.of(0) } : null) }));
vi.mock('../ui/replay/objectType', async (real) => ({ ...(await real<typeof import('../ui/replay/objectType')>()), unitShape: () => 'person' }));

import { Engine } from './engine';
import { FIGURE_CUT_CLEAR_M } from './followCut';

it('turns about the chest and cuts by the size of the person followed since before the units were worked out', () => {
  const e = Object.assign(Object.create(Engine.prototype), { dataset: {}, shapeOf: { person: -1, dataset: null, shape: 'ground' } }) as { followShape(p: number): string; followClearOf(p: number): number };
  expect(e.followShape(0)).toBe('ground');
  expect(e.followClearOf(0)).toBe(FIGURE_CUT_CLEAR_M.ground);
  ready = true;
  expect(e.followShape(0)).toBe('person');
  expect(e.followClearOf(0)).toBe(FIGURE_CUT_CLEAR_M.person);
});
