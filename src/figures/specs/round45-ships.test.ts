import { describe, expect, it } from 'vitest';
import { CATALOG } from '../catalog';
import { figureFor } from '../match';
import { SHIP_CLASSES } from './ship-classes';

/**
 * World of Warships carriers that drew Colossus get their own figures (2026-12, third round): Saipan (also its earlier
 * version, the black camouflage and the Pan-Asian Sanzang on the same model), Weser and Rhein. Names as the converter
 * writes them: the ship number, or the recording player's index name.
 */
const EXPECTED: [string[], string][] = [
  [['pasa528_saipan'], 'saipan'],
  [['3741300720'], 'saipan'],
  [['pasa507_saipan_1946'], 'saipan'],
  [['pasa598_black_saipan'], 'saipan'],
  [['pzsa508_saipan_sanzang'], 'saipan'],
  [['pgsa106_weser'], 'weser'],
  [['4183799600'], 'weser'],
  [['pgsa104_rhein'], 'rhein'],
  [['4185896752'], 'rhein'],
  // Still Colossus: the real Colossus class and the Soviet paper carriers.
  [['pbsa528_colossus'], 'colossus'],
  [['prsa104_komsomolets'], 'colossus'],
];

describe('WoWs carriers with their own figure (2026-12, third round)', () => {
  it.each(EXPECTED)('%s is drawn as %s', (names, figure) => {
    expect(figureFor(names, ['ship'])).toBe(figure);
  });

  it('builds them at their published size', () => {
    // Longest extent: Saipan 208.3 m overall, Weser (Seydlitz) 210 m, Rhein 180 m (measured on the game's model).
    const size: [string, number][] = [['saipan', 208.3], ['weser', 210], ['rhein', 180]];
    const off: string[] = [];
    for (const [name, longest] of size) {
      const t = CATALOG[name].build();
      const L = Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]);
      if (Math.abs(L - longest) / longest > 0.06) off.push(`${name} ${L.toFixed(2)} (${longest})`);
    }
    expect(off).toEqual([]);
  });

  it("gives Project 66 the design's beam", () => {
    // Vasiliev and Morin (2013): 252.5 x 25.7 m; round 44 had 30.4 m from a secondary source.
    const s = SHIP_CLASSES.naval!['project-66'];
    expect(s.length).toBe(252.5);
    expect(s.beam).toBe(25.7);
  });
});
