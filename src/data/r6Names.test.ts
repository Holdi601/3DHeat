import { describe, expect, it } from 'vitest';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { emptyColumnMapping } from '../state/types';
import { Dictionary } from './growable';
import { ingestParquet } from './ingestParquet';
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

  it('are named right too where the column that says whose stays in the file', async () => {
    const s = (name: string, data: string[]) => ({ name, data, type: 'STRING' as const });
    const n = (name: string, data: number[]) => ({ name, data, type: 'DOUBLE' as const });
    const columnData = [n('time', [0, 1]), n('x', [0, 1]), n('y', [0, 1]), s('player', ['P', 'P']), s('pawn', ['', '']), s('event', ['', 'kill']), s('operator', ['Buck', 'Buck']), s('otherOperator', ['', 'Ash']), s('weapon', ['CAMRS', 'CAMRS'])];
    const file = new File([parquetWriteBuffer({ columnData })], 'r6.parquet');
    const block = await ingestParquet(file, { ...emptyColumnMapping(), x: 'x', y: 'y', time: 'time', personId: 'player', extra: ['weapon'], onDemand: ['operator', 'otherOperator'], extraNumeric: { weapon: false } }, () => {});
    const weapon = block.attrs.find((a) => a.name === 'weapon')!;
    expect(Array.from(weapon.data as Uint32Array, (i) => (weapon as { categories: readonly string[] }).categories[i])).toEqual(['C8-SFW', 'C8-SFW']);
    expect(block.attrs.map((a) => a.name)).toEqual(['weapon']);
  });
});
