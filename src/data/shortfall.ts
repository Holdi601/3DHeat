import { detectFormat } from './sourcePreview';

/**
 * How close to the expected row count still counts as a complete load.
 *
 * Not 1: a text file's row count is estimated from its size. 5% is well below
 * any of the real shortfalls seen - the one that prompted this was 81%.
 */
const SHORTFALL_TOLERANCE = 0.95;

/**
 * Whether the files say how many rows they hold: a Parquet file's footer does, a CSV's lines near enough. A recording's
 * or a track's count is guessed from its size before it is read (`measureSelection`), and a zipped one's by a factor of
 * two and more: a mission of 34,282 rows, all of them loaded, read "53% missing".
 */
export function rowsKnown(files: readonly { name: string }[]): boolean {
  return files.every((f) => ['parquet', 'csv'].includes(detectFormat(f.name)));
}

/**
 * Whether a load read materially fewer rows than its files hold. Rows that were
 * read and left out are not missing: those without a position (an Arma soldier
 * before joining, 53% of a mission), those a stride skipped or a filter took out.
 */
export function readShort(o: { expectedRows: number; loaded: number; rejected: number; stride: number; filteredRows: number }): boolean {
  if (!(o.expectedRows > 0)) return false;
  // The Parquet reader counts the rows a stride skipped among the rejected ones, others do not (`rowsDecoded`).
  const read = Math.max(o.loaded + Math.max(0, o.rejected), o.loaded * Math.max(1, Math.floor(o.stride)), o.filteredRows);
  return read < o.expectedRows * SHORTFALL_TOLERANCE;
}
