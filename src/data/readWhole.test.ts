import { describe, expect, it } from 'vitest';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { wholeBuffer, WHOLE_READ_MAX } from './readWhole';
import { scanFile } from '../vehicle/mass/scan';

/** A file that counts the reads made of it (each one an open of the file in a browser). */
function counted(bytes: Uint8Array, name: string): { file: File; reads: () => number } {
  let reads = 0;
  const wrap = (b: Blob): Blob => {
    const slice = b.slice.bind(b);
    const ab = b.arrayBuffer.bind(b);
    return Object.assign(b, {
      slice: (s?: number, e?: number) => wrap(slice(s, e)),
      arrayBuffer: () => {
        reads++;
        return ab();
      },
    });
  };
  const file = wrap(new File([bytes as BlobPart], name, { lastModified: 1 })) as File;
  return { file, reads: () => reads };
}

/** A War Thunder-like table: positions and a few hits on a tank. */
function table(): Uint8Array {
  const rows: Record<string, unknown>[] = [];
  for (let t = 0; t < 2000; t++) {
    rows.push({ time: t, event: 'position', player: 'b', team: '2', life: 'b#1', Vehicle: 'ussr_t_72b3', x: 0, y: 0, z: 0, turretYaw: 0.1, gunPitch: 0 });
    if (t % 50 === 0)
      rows.push({ time: t + 0.5, event: 'shot', player: 'a', team: '1', life: 'a#1', Vehicle: 'us_m1a2_sep', x: 800, y: 0, z: 0, other: 'b', otherVehicle: 'ussr_t_72b3', otherLife: 'b#1', targetX: 0, targetY: 1, targetZ: 0, hitLocalX: 3, hitLocalY: 1, hitLocalZ: 0, hitDirX: -1, hitDirY: 0, hitDirZ: 0, hitOutcome: 'penetration', calibre: 120, ammoType: 'APFSDS', ammoName: 'dart' });
  }
  const types: Record<string, 'DOUBLE' | 'FLOAT' | 'STRING'> = {
    time: 'DOUBLE', event: 'STRING', player: 'STRING', team: 'STRING', life: 'STRING', Vehicle: 'STRING', x: 'FLOAT', y: 'FLOAT', z: 'FLOAT',
    other: 'STRING', otherVehicle: 'STRING', otherLife: 'STRING', targetX: 'FLOAT', targetY: 'FLOAT', targetZ: 'FLOAT', hitLocalX: 'FLOAT', hitLocalY: 'FLOAT', hitLocalZ: 'FLOAT',
    hitDirX: 'FLOAT', hitDirY: 'FLOAT', hitDirZ: 'FLOAT', hitOutcome: 'STRING', calibre: 'FLOAT', ammoType: 'STRING', ammoName: 'STRING', turretYaw: 'FLOAT', gunPitch: 'FLOAT',
  };
  const columnData = Object.entries(types).map(([name, type]) => ({ name, type, data: rows.map((r) => (r[name] ?? null) as never) }));
  return new Uint8Array(parquetWriteBuffer({ columnData }));
}

describe('a file read in one go (network shares open slowly)', () => {
  it('the hit scan reads its file once, not once a column chunk', async () => {
    const { file, reads } = counted(table(), 'm.parquet');
    const block = await scanFile(file, 0, null, { pose: true });
    expect(block?.cols.n).toBe(40);
    expect(reads()).toBe(1);
  });

  it('one buffer a table; a table past the limit is read in parts, as before', async () => {
    const { file, reads } = counted(new Uint8Array(1000), 'a.parquet');
    const a = wholeBuffer(file);
    expect(wholeBuffer(file)).toBe(a);
    await a.slice(0, 10);
    await a.slice(500, 900);
    expect(reads()).toBe(1);
    const big = { size: WHOLE_READ_MAX + 1, name: 'big.parquet', slice: () => new Blob([]) } as unknown as File;
    expect(wholeBuffer(big)).not.toBe(wholeBuffer(big));
  });
});
