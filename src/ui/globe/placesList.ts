import type { Tally } from '../../globe/data';

/** A place in the data: a region with rows in it. */
export interface DataPlace {
  id: string;
  rows: number;
}

/** The regions that hold rows, most rows first (ties by id, so the order never jumps). */
export function placesOf(ids: readonly string[], tallies: readonly Tally[]): DataPlace[] {
  const out: DataPlace[] = [];
  for (let i = 0; i < ids.length && i < tallies.length; i++) if (tallies[i].rows > 0) out.push({ id: ids[i], rows: tallies[i].rows });
  return out.sort((a, b) => b.rows - a.rows || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
