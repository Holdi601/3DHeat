import { describe, expect, it } from 'vitest';
import type { ObjectiveLabel } from '../../render/objectives';
import { nowKey, objectivesNow } from './objectiveStates';

const l = (p: Partial<ObjectiveLabel>): ObjectiveLabel => ({
  x: 1,
  y: 2,
  z: 3,
  kind: 'zone',
  text: 'A',
  rgb: [1, 0, 0],
  priority: 4,
  ...p,
});

describe('Players › Objectives: each zone and site with its state now', () => {
  it('says who holds a zone, a capture under way, and which site is played', () => {
    const list = objectivesNow(
      [
        l({ text: 'C', owner: 0 }),
        l({ text: 'A', owner: 1 }),
        l({ text: 'B', owner: 2, progress: 0.4 }),
        l({ kind: 'site', text: 'Kitchen', owner: 255 }),
        l({ kind: 'spawn', text: '3' }),
        l({ kind: 'site', text: 'Attic', owner: 0 }),
      ],
      255,
    );
    expect(list.map((o) => [o.name, o.state, o.share])).toEqual([
      ['A', 'held', 0],
      ['Attic', 'waiting', 0],
      ['B', 'capturing', 40],
      ['C', 'neutral', 0],
      ['Kitchen', 'played', 0],
    ]);
  });

  it('changes its key only when what it says changes', () => {
    const a = objectivesNow([l({ owner: 1 })], 255);
    expect(nowKey(a)).toBe(nowKey(objectivesNow([l({ owner: 1, x: 9 })], 255)));
    expect(nowKey(a)).not.toBe(nowKey(objectivesNow([l({ owner: 2 })], 255)));
  });
});
