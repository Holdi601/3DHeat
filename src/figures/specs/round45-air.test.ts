import { describe, expect, it } from 'vitest';
import { CATALOG } from '../catalog';
import { figureFor } from '../match';

/**
 * Round two of the Tacview / Falcon BMS aircraft that had no figure of their own (2026-12), and the two IL-2 Great War
 * fighters that drew a near relative. Names as the recordings and the game write them.
 */
const EXPECTED: [string[], string, string][] = [
  [['C-5'], 'Air+FixedWing', 'c-5m'],
  [['C-5M Super Galaxy'], 'Air+FixedWing', 'c-5m'],
  [['An-124'], 'Air+FixedWing', 'an-124'],
  [['Y-20'], 'Air+FixedWing', 'y-20'],
  [['A400M'], 'Air+FixedWing', 'a400m'],
  [['C-160'], 'Air+FixedWing', 'c-160'],
  [['P-3C'], 'Air+FixedWing', 'p-3c'],
  [['P-3C Orion'], 'Air+FixedWing', 'p-3c'],
  [['OV-10A'], 'Air+FixedWing', 'ov-10a'],
  [['KJ-200'], 'Air+FixedWing', 'kj-200'],
  [['EA-6B'], 'Air+FixedWing', 'ea-6b'],
  [['T-50'], 'Air+FixedWing', 't-50-golden-eagle'],
  [['FA-50'], 'Air+FixedWing', 't-50-golden-eagle'],
  [['F-CK-1'], 'Air+FixedWing', 'f-ck-1'],
  [['K-8'], 'Air+FixedWing', 'k-8'],
  [['U-2S'], 'Air+FixedWing', 'u-2s'],
  [['SR-71'], 'Air+FixedWing', 'sr-71a'],
  [['Albatros D.II'], 'Air+FixedWing', 'albatros-d2'],
  [['Nieuport 11.C1'], 'Air+FixedWing', 'nieuport-11'],
  // Names that must not fall to the new figures.
  [['T-50'], 'Ground+Heavy+Armor+Vehicle+Tank', 't-50'],
  [['C_5'], 'Weapon+Rocket', 's-5'],
  [['KJ-2000'], 'Air+FixedWing', 'a-50'],
  [['A-6E'], 'Air+FixedWing', 'a-6e'],
  [['Albatros D.III'], 'Air+FixedWing', 'albatros-d3'],
  [['Nieuport 17.C1'], 'Air+FixedWing', 'nieuport-17'],
  [['U-2VS'], 'Air+FixedWing', 'u-2-po-2'],
];

describe('Tacview / BMS aircraft, round two, and the IL-2 near relatives (2026-12)', () => {
  it.each(EXPECTED)('%s (%s) is drawn as %s', (names, type, figure) => {
    expect(figureFor(names, [type])).toBe(figure);
  });

  it('builds the new figures at their published sizes', () => {
    // Longest extent: length or span, whichever is the greater.
    const size: [string, number][] = [
      ['c-5m', 75.31], ['an-124', 73.3], ['y-20', 47.0], ['a400m', 45.1], ['c-160', 40.0], ['p-3c', 35.61], ['ov-10a', 12.67], ['kj-200', 38.0],
      ['ea-6b', 18.24], ['t-50-golden-eagle', 13.14], ['f-ck-1', 14.21], ['k-8', 11.6], ['u-2s', 31.39], ['sr-71a', 32.74],
      ['albatros-d2', 8.5], ['nieuport-11', 7.55],
    ];
    const off: string[] = [];
    for (const [name, longest] of size) {
      const t = CATALOG[name].build();
      const L = Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]);
      if (Math.abs(L - longest) / longest > 0.06) off.push(`${name} ${L.toFixed(2)} (${longest})`);
    }
    expect(off).toEqual([]);
  });

  it('keeps the near relatives apart: the D.II and the Nieuport 11 smaller than their successors', () => {
    const span = (n: string) => { const t = CATALOG[n].build(); return Math.max(t.max[0] - t.min[0], t.max[2] - t.min[2]); };
    expect(span('nieuport-11')).toBeLessThan(span('nieuport-17') - 0.4);
    expect(span('albatros-d2')).toBeLessThan(span('albatros-d3') - 0.3);
  });
});
