/**
 * Which text columns a load keeps to filter by, by how many different values they hold. The core's `values_kept`
 * (native/crates/core/src/build.rs) says the same.
 *
 * Until 2026-12-31 a column of more than 4,096 values was not kept, so a load of 5,000 matches had no match column to
 * filter by. The filters take any number of values now (a bit each), so what matters is what the values are: names
 * and matches come back on many rows, a value every few rows is an id a row, of no use in a filter and a text each
 * on the page.
 */

/** Kept whatever the rows. */
export const FREE_VALUES = 4096;
/** Past `FREE_VALUES`: as many rows a value as this, at least, over the whole load. */
export const ROWS_A_VALUE = 64;
/** The most values a column can have at all: past 2^24 a filter's 32-bit float no longer tells two ids apart, and a JS `Map` is full. */
export const MAX_VALUES = 1 << 23;

/** Whether a text column of `values` values over `rows` rows is kept; one the person ticked is, whatever it holds. */
export function valuesKept(values: number, rows: number, byHand: boolean): boolean {
  return values <= FREE_VALUES || (values <= MAX_VALUES && (byHand || values * ROWS_A_VALUE <= rows));
}

/**
 * How many values a column may have once `rows` rows are read before the load gives it up, dictionary and all: a
 * column of ids grows its list of texts with every file, gigabytes of them over a hundred matches (FB12-R4).
 */
export function givenUpPast(max: number, rows: number): number {
  return Math.min(max, Math.max(1 << 20, Math.floor(rows / 8)));
}
