import { describe, expect, it } from 'vitest';
import { settledRows } from './nativeRenderer';

// The viewport settles a load once every planned row is on the card or left off it. A card that
// refused chunks (capacity benchmark 2026-12-14, a forced full card at 100M rows: 25.2M on the card,
// 74.8M left off) left the page waiting for rows that never came: `dataPending` stayed true.
describe('settledRows', () => {
  const gen = 7;

  it('is not settled while rows are still on their way', () => {
    expect(settledRows(100, gen, { dataGen: gen, residentRows: 40, droppedRows: 0 })).toBeNull();
  });

  it('is settled with every planned row on the card', () => {
    expect(settledRows(100, gen, { dataGen: gen, residentRows: 100, droppedRows: 0 })).toBe(100);
  });

  it('is settled when a full card left the rest off, with only the rows on the card counted', () => {
    expect(settledRows(100_000_000, gen, { dataGen: gen, residentRows: 25_165_824, droppedRows: 74_834_176 })).toBe(25_165_824);
  });

  it('counts the plan, not the rows past the budget the page never planned', () => {
    // 600 rows loaded, 400 planned by the budget: the viewport left the other 200 off as well.
    expect(settledRows(400, gen, { dataGen: gen, residentRows: 400, droppedRows: 200 })).toBe(400);
  });

  it('says nothing for a snapshot of an older load or no plan', () => {
    expect(settledRows(100, gen, { dataGen: gen - 1, residentRows: 100, droppedRows: 0 })).toBeNull();
    expect(settledRows(0, gen, { dataGen: gen, residentRows: 0, droppedRows: 0 })).toBeNull();
  });
});
