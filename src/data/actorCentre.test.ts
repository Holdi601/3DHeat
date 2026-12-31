import { describe, expect, it } from 'vitest';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { emptyColumnMapping } from '../state/types';
import { ingestParquet } from './ingestParquet';

// Ready or Not's columns: centimetres, z up, a person's row at the middle of their body, 92 cm over the floor (at -40).
const rows = [
  ['position', 'suspect', 52],
  ['hit', 'suspect', 52],
  ['nearmiss', 'officer', 52],
  // The muzzle and the place struck: in the world, whoever's row it is.
  ['shot', 'officer', 108],
  ['impact', 'suspect', 80],
  ['doorOpen', 'object', -40],
] as const;

function file(more: string[], hints?: object): File {
  const text = (name: string, of: (r: (typeof rows)[number], i: number) => string) => ({ name, data: rows.map(of), type: 'STRING' as const });
  const buf = parquetWriteBuffer({
    columnData: [
      { name: 'x', data: rows.map((_, i) => i), type: 'DOUBLE' as const },
      { name: 'y', data: rows.map(() => 5), type: 'DOUBLE' as const },
      { name: 'z', data: rows.map((r) => r[2]), type: 'DOUBLE' as const },
      text('event', (r) => r[0]),
      text('kind', (r) => r[1]),
      ...more.map((name) => text(name, () => '')),
    ],
    ...(hints ? { kvMetadata: [{ key: 'heat3d', value: JSON.stringify(hints) }] } : {}),
  });
  return new File([buf], 'm.parquet');
}

const heights = async (f: File) => {
  const mapping = { ...emptyColumnMapping(), x: 'x', y: 'y', z: 'z' };
  mapping.axes = { ...mapping.axes, up: 'z' };
  return Array.from((await ingestParquet(f, mapping, () => {})).py);
};

describe('people given by the middle of their body (Ready or Not)', () => {
  it('stand on the floor, while what lies in the world stays where it is', async () => {
    expect(await heights(file(['pawn', 'deathReason', 'fakeSurrender']))).toEqual([-40, -40, -40, 108, 80, -40]);
  });

  it('stand on it whichever of the two their file says it gives', async () => {
    const ron = ['pawn', 'deathReason', 'fakeSurrender'];
    expect(await heights(file(ron, { kind: 'readyornot-replay', people: { origin: 'feet' } }))).toEqual(rows.map((r) => r[2]));
    expect(await heights(file(ron, { kind: 'readyornot-replay', people: { origin: 'centre', halfHeight: 90 } }))).toEqual([-38, -38, -38, 108, 80, -40]);
    // Every version up to 0.3.9: no word of it, the middle.
    expect(await heights(file(ron, { kind: 'readyornot-replay', entity: { size: 60, metresPerUnit: 0.01 } }))).toEqual([-40, -40, -40, 108, 80, -40]);
  });

  it("another game's people stay as their table gives them", async () => {
    expect(await heights(file(['pawn']))).toEqual(rows.map((r) => r[2]));
  });
});
