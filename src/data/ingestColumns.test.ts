import { describe, expect, it } from 'vitest';
import { emptyColumnMapping } from '../state/types';
import { ingestCsv } from './ingest';

describe('several text files in one load', () => {
  const COLUMNS = ['time', 'x', 'y'];
  const mapping = { ...emptyColumnMapping(), x: 'x', y: 'y', time: 'time', axes: { up: 'z' as const, flipX: false, flipY: false, flipZ: false, scale: 1 } };
  const read = (text: string, columns = COLUMNS, m = mapping) => ingestCsv(new File([text], 'b.txt'), m, columns, () => {});

  it('a text that has no position columns is not one of the tables', async () => {
    await expect(read('a line\nanother line\n')).rejects.toThrow();
    await expect(read('day,paid,left\n1,20,30\n2,25,5\n')).rejects.toThrow();
  });

  it('columns are found by their names, in whatever order a file has them', async () => {
    const a = await read('time,x,y\n1,2,3\n');
    const b = await read('Y,note,X,time\r\n3,"a, b",2,1\r\n');
    for (const k of ['px', 'py', 'pz', 'time'] as const) expect(Array.from(b[k]!)).toEqual(Array.from(a[k]!));
  });

  it('files without a header row are read by place', async () => {
    const m = { ...mapping, x: '2', y: '3', time: '1' };
    expect((await read('4,5,6\n7,8,9\n', ['1', '2', '3'], m)).rows).toBe(1);
    await expect(read('a line\nanother line\n', ['1', '2', '3'], m)).rejects.toThrow();
  });
});
