import { describe, expect, it } from 'vitest';
import { CATALOG } from '../catalog';
import { figureFor } from '../match';
import { arma3RealVehicle } from '../../data/armaUnits';
import { SHIP_CLASSES } from './ship-classes';

/**
 * The 2026-12 catalogue round after the mil-sim one: World of Warships ships that drew a near class, Tacview / Falcon
 * BMS aircraft names that had no figure, and the mil-sim vehicles still on a generic one. Names as the games and the
 * recordings write them.
 */
const EXPECTED: [string[], string, string][] = [
  // World of Warships (index names and ship numbers).
  [['prsc110_pr_66_moskva'], 'ship', 'project-66'],
  [['3340678608'], 'ship', 'project-66'],
  [['pjsb011_mikasa_1905'], 'ship', 'mikasa'],
  [['prsb103_knyaz_suvorov'], 'ship', 'mikasa'],
  [['pasa106_ranger'], 'ship', 'ranger-cv4'],
  [['pasa026_independence'], 'ship', 'independence-cvl'],
  [['pasa002_bogue_1942'], 'ship', 'bogue'],
  [['pbsa106_furious'], 'ship', 'furious'],
  [['pjsa006_zuiho_1944'], 'ship', 'zuiho'],
  // Tacview / Falcon BMS aircraft.
  [['KC-10A'], 'Air+FixedWing', 'kc-10a'],
  [['B-2A'], 'Air+FixedWing', 'b-2a'],
  [['RC-135W'], 'Air+FixedWing', 'rc-135'],
  [['E-8C'], 'Air+FixedWing', 'e-8c'],
  [['An-12BK'], 'Air+FixedWing', 'an-12'],
  [['Y-8'], 'Air+FixedWing', 'an-12'],
  [['T-45C'], 'Air+FixedWing', 'bae-hawk'],
  [['EA-6B'], 'Air+FixedWing', 'ea-6b'],
  // Names that must not fall to the new figures.
  [['B-25J'], 'Air+FixedWing', 'b-25'],
  [['B-29'], 'Air+FixedWing', 'b-29'],
  [['KC-135'], 'Air+FixedWing', 'kc-135'],
  // Squad, Arma 3 and Arma Reforger.
  [['CTM131 Transport QJY88'], 'truck', 'faw-mv3'],
  [['CTM131 Logistics'], 'logistics', 'faw-mv3'],
  [['BMC 235 Transport'], 'truck', 'm1083-fmtv'],
  [['Lynx 8x8 Transport'], 'truck', 'man-hx'],
  [['Z7211_red_CIV'], 'truck', 'zetor-7211'],
  [['Van (Cargo)', arma3RealVehicle('Van (Cargo)', 'truck')].filter(Boolean) as string[], 'truck', 'iveco-daily'],
  [['UCAV Sentinel'], 'plane', 'x-47b'],
  [['Caesar BTT'], 'plane', 'yak-52'],
  [["Y-32 Xi'an (Infantry Transport)"], 'plane', 'v-22-osprey'],
  [['Water Scooter'], 'sea', 'jet-ski'],
];

describe('near-class ships, BMS aircraft and mil-sim vehicles (2026-12)', () => {
  it.each(EXPECTED)('%s (%s) is drawn as %s', (names, type, figure) => {
    expect(figureFor(names, [type])).toBe(figure);
  });

  it('builds the new figures at their published sizes', () => {
    // Longest extent: length or span, whichever is the greater.
    const size: [string, number][] = [
      ['mikasa', 131.7], ['project-66', 252.5], ['ranger-cv4', 234.4], ['independence-cvl', 189.7], ['bogue', 151.1], ['furious', 239.8], ['zuiho', 205.5],
      ['rc-135', 41.53], ['e-8c', 46.61], ['kc-10a', 55.35], ['an-12', 38.0], ['b-2a', 52.4], ['x-47b', 18.92],
      ['zetor-7211', 3.95], ['faw-mv3', 7.95], ['iveco-daily', 5.95],
    ];
    const off: string[] = [];
    for (const [name, longest] of size) {
      const t = CATALOG[name].build();
      const L = Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]);
      if (Math.abs(L - longest) / longest > 0.06) off.push(`${name} ${L.toFixed(2)} (${longest})`);
    }
    expect(off).toEqual([]);
  });

  it("stands Montana's superfiring turrets on barbettes", () => {
    // The 2026-12 ships were added after the pass that gives every raised gun its barbette: B and X floated.
    const s = SHIP_CLASSES.naval!['montana'];
    const at = (x: number) => (s.oneSide ?? []).some((o) => o.plan.some((p) => Math.abs(p[0] - x) < 4));
    expect(at(54)).toBe(true);
    expect(at(-45)).toBe(true);
  });
});
