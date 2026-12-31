import { describe, expect, it } from 'vitest';
import { Dictionary } from './growable';
import { rifleOwnerColumns, rightBucksRifles } from './r6Names';

const col = (name: string, rows: string[]) => {
  const d = new Dictionary();
  return { name, d, ids: Uint32Array.from(rows, (s) => d.intern(s)) };
};
const said = (c: ReturnType<typeof col>) => Array.from(c.ids, (i) => c.d.labels[i]);

describe("the names of Buck's rifles in older Siege tables", () => {
  const table = () => [
    col('operator', ['Buck', 'Brava', 'Buck', 'Ash', '']),
    col('byOperator', ['', '', '', '', 'Buck']),
    col('event', ['kill', 'kill', 'kill', 'death', '']),
    col('otherOperator', ['Ash', 'Buck', 'Brava', 'Buck', '']),
    col('weapon', ['CAMRS', 'CAMRS', 'C8-SFW', 'CAMRS', '']),
    col('loadout', ['CAMRS|Mk1 9mm|Stun Grenade', 'CAMRS|Super Shorty', 'C8-SFW|Mk1 9mm', 'R4-C|5.7 USG', '']),
    col('byItem', ['', '', '', '', 'CAMRS']),
  ];
  const names = (more: string[] = []) => new Set(['operator', 'byOperator', 'event', 'otherOperator', 'weapon', 'loadout', 'byItem', 'pawn', ...more]);

  it('are put right, and nobody else is touched', () => {
    const t = table();
    expect(rightBucksRifles(t, names())).toBe(6);
    // The last one: Ash, killed by Buck.
    expect(said(t[4])).toEqual(['C8-SFW', 'CAMRS', 'CAMRS', 'C8-SFW', '']);
    expect(said(t[5])).toEqual(['C8-SFW|Mk1 9mm|Stun Grenade', 'CAMRS|Super Shorty', 'CAMRS|Mk1 9mm', 'R4-C|5.7 USG', '']);
    expect(said(t[6])).toEqual(['', '', '', '', 'C8-SFW']);
  });

  it('stay as they are in a table of the converter that has them right, and in other games', () => {
    for (const has of [names(['heldItem']), new Set(['operator', 'weapon'])]) {
      const t = table();
      expect(rightBucksRifles(t, has)).toBe(0);
      expect(said(t[4])).toEqual(['CAMRS', 'CAMRS', 'C8-SFW', 'CAMRS', '']);
    }
    expect(rifleOwnerColumns('byItem', names())).toEqual(['byOperator']);
    expect(rifleOwnerColumns('secondary', names())).toEqual([]);
  });
});
