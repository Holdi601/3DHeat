import { describe, expect, it } from 'vitest';
import { readShort, rowsKnown } from './shortfall';

const load = { expectedRows: 1000, loaded: 1000, rejected: 0, stride: 1, filteredRows: 0 };

describe('the warning that rows are missing', () => {
  it('is not said for rows that have no position', () => {
    expect(readShort({ ...load, loaded: 470, rejected: 530 })).toBe(false);
  });
  it('is said when a part of the files was never read', () => {
    expect(readShort({ ...load, loaded: 190 })).toBe(true);
    expect(readShort({ ...load, loaded: 190, rejected: 200 })).toBe(true);
  });
  it('is not said for rows a stride or a filter left out', () => {
    expect(readShort({ ...load, loaded: 100, stride: 10 })).toBe(false);
    expect(readShort({ ...load, loaded: 20, rejected: 980, stride: 10 })).toBe(false);
    expect(readShort({ ...load, loaded: 5, filteredRows: 1000 })).toBe(false);
  });
  it('is not said from a count guessed by the size of the file', () => {
    expect(rowsKnown([{ name: 'a.parquet' }, { name: 'b.csv' }])).toBe(true);
    expect(rowsKnown([{ name: 'mission.json.gz' }])).toBe(false);
    expect(rowsKnown([{ name: 'a.parquet' }, { name: 'flight.zip.acmi' }])).toBe(false);
    expect(rowsKnown([{ name: 'ride.gpx' }])).toBe(false);
  });
  it('is not said without a count to compare with', () => {
    expect(readShort({ ...load, expectedRows: 0, loaded: 1 })).toBe(false);
  });
});
