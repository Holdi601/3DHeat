import { describe, expect, it } from 'vitest';
import { parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { decompress } from 'fzstd';
import { COMPRESSORS } from './parquetCodecs';
import { asyncBufferFromFile, previewParquet, readParquetColumns } from './parquet';
import { profileParquet } from './columnProfile';
import { readColumns } from '../overlay/lean/columns';

/**
 * A valid ZSTD frame holding `data` in raw (stored) blocks. No compressor is bundled, and
 * the readers only have to decode ZSTD, so a frame of raw blocks is enough for a real
 * ZSTD parquet: the codec field says ZSTD and every page goes through the decompressor.
 */
function zstdRaw(data: Uint8Array): Uint8Array {
  const BLOCK = 128 * 1024;
  const blocks = Math.max(1, Math.ceil(data.length / BLOCK));
  const out = new Uint8Array(4 + 1 + 4 + blocks * 3 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0xfd2fb528, true); // magic
  out[4] = 0xa0; // 4-byte content size, single segment, no checksum, no dictionary
  view.setUint32(5, data.length, true);
  let at = 9;
  for (let b = 0; b < blocks; b++) {
    const chunk = data.subarray(b * BLOCK, Math.min(data.length, (b + 1) * BLOCK));
    const header = (chunk.length << 3) | (0 << 1) | (b === blocks - 1 ? 1 : 0); // raw block
    out[at] = header & 0xff;
    out[at + 1] = (header >> 8) & 0xff;
    out[at + 2] = (header >> 16) & 0xff;
    out.set(chunk, at + 3);
    at += 3 + chunk.length;
  }
  return out;
}

/** A synthetic positions table, ZSTD-compressed like the CS2 / Squad / Dota converters write it. */
function zstdTable(n: number): File {
  const buf = parquetWriteBuffer({
    columnData: [
      { name: 'time', data: Float64Array.from({ length: n }, (_, i) => i / 8), type: 'DOUBLE' },
      { name: 'x', data: Float64Array.from({ length: n }, (_, i) => i * 2), type: 'DOUBLE' },
      { name: 'y', data: Float64Array.from({ length: n }, (_, i) => -i), type: 'DOUBLE' },
      { name: 'team', data: Array.from({ length: n }, (_, i) => (i % 2 ? 'CT' : 'T')), type: 'STRING' },
    ],
    codec: 'ZSTD',
    compressors: { ZSTD: zstdRaw },
    rowGroupSize: 1000,
  });
  return new File([buf], 'synthetic.parquet');
}

describe('ZSTD parquet tables', () => {
  it('the fixture really is ZSTD (hyparquet alone refuses it)', async () => {
    expect(Array.from(decompress(zstdRaw(new Uint8Array([1, 2, 3]))))).toEqual([1, 2, 3]);
    const file = zstdTable(50);
    const buf = asyncBufferFromFile(file);
    const md = await parquetMetadataAsync(buf);
    expect(md.row_groups[0].columns[0].meta_data?.codec).toBe('ZSTD');
    await expect(parquetReadObjects({ file: buf, metadata: md })).rejects.toThrow(/ZSTD/);
    const rows = await parquetReadObjects({ file: buf, metadata: md, compressors: COMPRESSORS });
    expect(rows[3]).toMatchObject({ x: 6, team: 'CT' });
  });

  it('opens in the preview and loads its columns', async () => {
    const file = zstdTable(2500);
    const p = await previewParquet(file);
    expect(p.columns).toEqual(['time', 'x', 'y', 'team']);
    expect(p.rows[1]).toEqual(['0.125', '2', '-1', 'CT']);
    const xs = new Float32Array(p.numRows);
    const ids = new Uint32Array(p.numRows);
    const names: string[] = [];
    const intern = (s: string) => {
      const at = names.indexOf(s);
      return at >= 0 ? at : names.push(s) - 1;
    };
    await readParquetColumns(p.file, p.metadata, [{ name: 'x', numbers: xs }, { name: 'team', ids, intern }], p.numRows);
    expect(xs[2499]).toBe(4998);
    expect(names[ids[2498]]).toBe('T');
  });

  it('takes a text column for text though its first rows hold numbers (Deadlock names heroes later)', async () => {
    const n = 200;
    const write = (late: string) =>
      new File(
        [
          parquetWriteBuffer({
            columnData: [
              { name: 'x', data: Float64Array.from({ length: n }, (_, i) => i), type: 'DOUBLE' },
              { name: 'other', data: Array.from({ length: n }, (_, i) => (i < 100 ? (i % 3 ? '' : '6') : late)), type: 'STRING' },
            ],
            rowGroupSize: 50,
          }),
        ],
        'synthetic.parquet',
      );
    expect((await previewParquet(write('Paradox'))).numeric).toEqual([true, false]);
    // Numbers written as text stay numbers, a missing value among them too.
    expect((await previewParquet(write('12.5'))).numeric).toEqual([true, true]);
    expect((await previewParquet(write('N/A'))).numeric).toEqual([true, true]);
  });

  it('profiles and reads row windows (column picker, lean overlay)', async () => {
    const file = zstdTable(2500);
    const profile = await profileParquet(file);
    expect(profile.map((c) => c.name)).toContain('team');
    const md = await parquetMetadataAsync(asyncBufferFromFile(file));
    const cols = await readColumns(file, md, ['x', 'team'], 1200, 1210);
    expect(Array.from(cols.x as ArrayLike<number>)[0]).toBe(2400);
  });
});
