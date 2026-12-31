/**
 * What a filter asks of a row: its side, its player, or one column. A column is asked once, whether by a from-to or by
 * single values (rounds 3 and 7): a filter put on it takes the place of the other kind too, or the two together let
 * nothing through (round 5 asked for while 3 and 7 are picked).
 */

import type { FilterSpec } from './types';

export const filterSlot = (f: FilterSpec): string => (f.kind === 'range' || f.kind === 'categories' ? `c:${f.column}` : f.kind);

/** The same thing asked of a row: its side, its player, or the same column. */
export const sameSlot = (a: FilterSpec, b: FilterSpec): boolean => filterSlot(a) === filterSlot(b);
