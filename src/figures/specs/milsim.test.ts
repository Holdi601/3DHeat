import { describe, expect, it } from 'vitest';
import { CATALOG } from '../catalog';
import { figureFor } from '../match';
import { arma3RealVehicle } from '../../data/armaUnits';

/**
 * Squad, Arma 3 and Arma Reforger vehicles that drew a generic class figure (or nothing) until the 2026-12 catalogue
 * round, World of Warships ships drawn on a near class, and the Do 217 night fighters split from the glazed Do 217 E.
 * Names as the games' vehicle lists print them; types as the recordings write them.
 */
const EXPECTED: [string[], string, string][] = [
  // Squad.
  [['M1151 M2'], 'jeep', 'm1043-hmmwv-mg'],
  [['MTVR Transport'], 'truck', 'mtvr'],
  [['AAVP-7A1'], 'apc', 'aav-7a1'],
  [['UH-60M'], 'helicopter', 'uh-60a-black-hawk'],
  [['Tigr-M Kord'], 'mrap', 'gaz-tigr'],
  [['LAV 6'], 'ifv', 'lav-iii'],
  [['ASLAV-25'], 'ifv', 'lav-25'],
  [['Bushmaster PMV'], 'mrap', 'bushmaster'],
  [['LUVW G-Wagon'], 'jeep', 'g-wagon'],
  [['CSK-131 QJC88 RWS'], 'jeep', 'eq2050'],
  [['M1128 MGS'], 'tank', 'm1128-stryker-mgs'],
  [['FV107 Scimitar'], 'ifv', 'fv107-scimitar'],
  // Arma 3: the display name and the real vehicle the viewer reads from it.
  [['Strider HMG'], 'car', 'fennek'],
  [['Prowler (HMG)'], 'car', 'polaris-dagor'],
  [['MB 4WD'], 'car', 'g-wagon'],
  [['Zamak Transport (Covered)'], 'truck', 'kamaz-43101'],
  [['IFV-6c Panther'], 'apc', 'namer'],
  [['M5 Sandstorm MLRS'], 'tank', 'm270-mlrs'],
  [['Hunter HMG', arma3RealVehicle('Hunter HMG', 'car')], 'car', 'm-atv'],
  // Arma Reforger catalogue ids.
  [['M923A1_transport_covered'], 'truck', 'm939'],
  [['V2101_rally_03'], 'truck', 'vaz-2101'],
  [['S105_beige'], 'truck', 'skoda-105'],
  [['T601_blue_twoTone'], 'truck', 'trabant-601'],
  [['S1203_cargo_FIA'], 'truck', 'skoda-1203'],
  [['UAZ452_ambulance'], 'truck', 'uaz-452'],
  // World of Warships (ship numbers and index names).
  [['pasb017_montana_1945'], 'ship', 'montana'],
  [['pasa110_midway'], 'ship', 'midway'],
  [['pasa104_langley'], 'ship', 'langley'],
  [['pjsa104_hosho'], 'ship', 'hosho'],
  [['pbsa204_hermes'], 'ship', 'hermes'],
  [['pjsa518_kaga'], 'ship', 'kaga'],
  [['pgsa518_graf_zeppelin'], 'ship', 'graf-zeppelin'],
  [['pjsa718_akagi'], 'ship', 'akagi'],
  [['pbsc104_danae'], 'ship', 'danae'],
  [['pfsd017_le_hardi'], 'ship', 'le-hardi'],
  [['pasc001_erie_1936'], 'ship', 'erie'],
  // War Thunder: the Do 217 night fighters.
  [['do_217j_1'], 'aircraft', 'do-217j-1'],
  [['do_217j_2'], 'aircraft', 'do-217j'],
  [['do_217n_2'], 'aircraft', 'do-217n'],
  [['do_217e_2'], 'aircraft', 'do-217'],
];

describe('mil-sim, WoWs and Do 217 figures added in the 2026-12 round', () => {
  it.each(EXPECTED)('%s (%s) is drawn as %s', (names, type, figure) => {
    expect(figureFor(names, [type])).toBe(figure);
  });

  it('builds the new figures at their published sizes', () => {
    // Longest extent (the flight deck where it overhangs the hull, the guns forward, the radar aerials on the nose).
    const size: [string, number][] = [
      ['vaz-2101', 4.07], ['skoda-105', 4.16], ['trabant-601', 3.56], ['skoda-1203', 4.4], ['uaz-452', 4.36], ['g-wagon', 4.66], ['fennek', 5.58],
      ['bushmaster', 7.18], ['polaris-dagor', 4.55], ['mtvr', 7.95], ['lav-iii', 6.98],
      ['montana', 280.6], ['midway', 284], ['langley', 165.3], ['hosho', 163], ['hermes', 182.3], ['kaga', 247.6], ['graf-zeppelin', 255],
      ['do-217j-1', 19.0], ['do-217n', 19.0],
    ];
    const off: string[] = [];
    for (const [name, longest] of size) {
      const t = CATALOG[name].build();
      const L = Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]);
      if (Math.abs(L - longest) / longest > 0.06) off.push(`${name} ${L.toFixed(2)} (${longest})`);
    }
    expect(off).toEqual([]);
  });

  it('draws the radar aerials ahead of the night fighters solid nose', () => {
    const ext = (n: string) => {
      const t = CATALOG[n].build();
      return [0, 1, 2].map((k) => t.max[k] - t.min[k]);
    };
    // The J-2 is the J-1 with the Lichtenstein aerials: about three quarters of a metre longer, nothing else.
    const d = ext('do-217j').map((v, k) => v - ext('do-217j-1')[k]);
    expect(Math.max(...d)).toBeGreaterThan(0.5);
    expect(Math.max(...d)).toBeLessThan(1.0);
  });
});
