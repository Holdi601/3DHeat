/** "Show hits that" (hitShow.ts): four groups of outcomes as bits, and the mark draw skipping the hidden ones. */

import { describe, expect, it } from 'vitest';
import { OUTCOMES } from '../vehicle/hits';
import { groupBits, groupShown, HIT_SHOW, withGroup } from './hitShow';

describe('which hits keep their marks', () => {
  it('four groups over the outcomes, an unknown outcome in none of them', () => {
    const all = HIT_SHOW.reduce((m, g) => m | groupBits(g), 0);
    expect(all & (1 << OUTCOMES.indexOf('hit'))).toBe(0);
    for (const o of ['kill', 'module', 'critical', 'severe', 'damage', 'nodamage'] as const) expect(all & (1 << OUTCOMES.indexOf(o))).not.toBe(0);
    // No outcome in two groups.
    const sum = HIT_SHOW.reduce((n, g) => n + groupBits(g).toString(2).split('1').length - 1, 0);
    expect(sum).toBe(6);
  });

  it('a tick takes a group out and puts it back', () => {
    let hide = 0;
    expect(HIT_SHOW.every((g) => groupShown(hide, g))).toBe(true);
    hide = withGroup(hide, 'nothing', false);
    expect(groupShown(hide, 'nothing')).toBe(false);
    expect(groupShown(hide, 'killed')).toBe(true);
    expect((hide >> OUTCOMES.indexOf('nodamage')) & 1).toBe(1);
    hide = withGroup(hide, 'critical', false);
    expect((hide >> OUTCOMES.indexOf('module')) & 1).toBe(1);
    hide = withGroup(withGroup(hide, 'nothing', true), 'critical', true);
    expect(hide).toBe(0);
  });
});
