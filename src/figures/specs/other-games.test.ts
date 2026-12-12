import { describe, expect, it } from 'vitest';
import { CATALOG } from '../catalog';
import { figureFor } from '../match';

/**
 * Battlefield and DCS units that drew a generic class figure (or, by their class name, a figure of another domain)
 * until the 2026-12 catalogue round: each now gets its own figure or its real counterpart's. Names as the research
 * table and pydcs list them; types as the data's class names.
 */
const EXPECTED: [string, string, string][] = [
  // Battlefield.
  ['LVT (Water Buffalo)', 'apc_tracked', 'lvt-4'],
  ['M151 MUTT', 'light_utility', 'm151'],
  ['ZBD-09 (BF4 Chinese IFV)', 'ifv', 'zbl-08'],
  ['NJ2046 (Nanjing light vehicle)', 'light_utility', 'eq2050'],
  ['SUAV / UAV (BC2, BF3, BF4 commander)', 'drone_fixed', 'recon-micro-uav'],
  ['M10 Wolverine', 'tank_destroyer', 'm10-gmc'],
  ['M6 Linebacker', 'spaa_missile', 'm6-linebacker'],
  // DCS (CH asset pack).
  ['CHAP_ZTQ15', 'armor', 'ztq-15'],
  ['CHAP_UralTyphoon', 'truck', 'ural-typhoon-u'],
  ['CHAP_ZIL131', 'truck', 'zil-131-covered'],
];

describe('other games units added in the 2026-12 round', () => {
  it.each(EXPECTED)('%s (%s) is drawn as %s', (name, type, figure) => {
    expect(figureFor([name], [type])).toBe(figure);
  });

  it('builds the new figures at their published sizes', () => {
    // Longest extent: the gun forward where there is one.
    const size: [string, number][] = [['m151', 3.37], ['eq2050', 4.9], ['ural-typhoon-u', 8.99], ['zbl-08', 8.0], ['ztq-15', 9.2], ['lvt-4', 7.97], ['recon-micro-uav', 1.37]];
    for (const [name, longest] of size) {
      const t = CATALOG[name].build();
      const L = Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]);
      expect(Math.abs(L - longest) / longest, name).toBeLessThan(0.06);
    }
  });
});
