import { describe, expect, it } from 'vitest';
import { CATALOG } from '../catalog';
import { figureFor } from '../match';
import { arma3RealVehicle } from '../../data/armaUnits';

/**
 * The mil-sim vehicles that still drew a generic class figure (or none) after the 2026-12 rounds: Squad's Minsk and
 * RHIBs, Arma 3's boats, its Truck, UGV Stomper and SDV. Names and types as the vehicle lists write them; Arma 3's
 * names go with their real counterpart, as the OCAP reader gives it.
 */
const arma = (n: string, t: string) => [n, arma3RealVehicle(n, t)].filter(Boolean);
const EXPECTED: [string[], string, string][] = [
  [['Minsk 400'], 'bike', 'minsk-125'],
  [['RHIB Transport'], 'boat', 'rhib-7m'],
  [['RHIB Logistics'], 'boat', 'rhib-7m'],
  [['RHIB DShK'], 'boat', 'rhib-7m-dshk'],
  [arma('Assault Boat', 'sea'), 'sea', 'zodiac-f470'],
  [arma('Rescue Boat', 'sea'), 'sea', 'zodiac-f470'],
  [arma('RHIB', 'sea'), 'sea', 'nsw-rib'],
  [arma('Truck', 'truck'), 'truck', 'light-cabover-truck'],
  [arma('UGV Stomper', 'car'), 'car', 'crusher-ugv'],
  [arma('SDV', 'sea'), 'sea', 'sdv-mk8'],
  // A bare class word with nothing better after it stays the class figure; Battlefield's RHIB is still the generic one.
  [['Truck'], 'truck', 'truck'],
  [['RHIB'], 'boat', 'rhib'],
  [['Truck', 'M939'], 'truck', 'm939'],
];

describe('mil-sim leftovers (2026-12, round 45)', () => {
  it.each(EXPECTED)('%s (%s) is drawn as %s', (names, type, figure) => {
    expect(figureFor(names, [type])).toBe(figure);
  });

  it('builds them at their published sizes', () => {
    // Longest extent: length or span, whichever is the greater.
    const size: [string, number][] = [
      ['minsk-125', 1.97], ['rhib-7m', 7.21], ['rhib-7m-dshk', 7.21], ['nsw-rib', 11.0], ['zodiac-f470', 4.7],
      ['light-cabover-truck', 6.0], ['crusher-ugv', 5.11], ['sdv-mk8', 6.7],
    ];
    const off: string[] = [];
    for (const [name, longest] of size) {
      const t = CATALOG[name].build();
      const L = Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]);
      if (Math.abs(L - longest) / longest > 0.06) off.push(`${name} ${L.toFixed(2)} (${longest})`);
    }
    expect(off).toEqual([]);
  });
});
