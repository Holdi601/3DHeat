import { describe, expect, it } from 'vitest';
import type { ObjectiveLabel } from '../../render/objectives';
import { textOf } from './ObjectiveLabels';

const label = (text: string): ObjectiveLabel => ({ x: 0, y: 0, z: 0, kind: 'target', text, rgb: [1, 1, 1], priority: 1 });

describe("an objective's label", () => {
  it('says what a level names it (25 labels of a Dota level all read "target")', () => {
    expect(textOf(label('Bounty rune'))).toBe('Bounty rune');
  });
  it('says what it is where nothing names it', () => {
    expect(textOf(label('')).length).toBeGreaterThan(0);
  });
});
