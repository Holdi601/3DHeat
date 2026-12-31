/**
 * The columns a table of a hero game (Dota, Deadlock, VALORANT, Rainbow Six) says its abilities in: what was used, on
 * whom, the point aimed at and when it was ordered. Filled on a few rows of a match, so the first rows of a file have
 * them empty and a load by what varies there would leave them out: no thrown circle was drawn for Deadlock.
 */
export const ABILITY_COLUMNS = ['text', 'other', 'value', 'target', 'orderTime', 'toX', 'toY', 'toZ', 'dirX', 'dirY', 'dirZ', 'item', 'detail', 'inferred', 'placedX', 'placedY', 'placedZ', 'effectId', 'effectLevel'];

const NAMES = new Set(ABILITY_COLUMNS.map((c) => c.toLowerCase()));
/** Numbers whatever the first rows look like (empty ones look like words). */
const NUMBERS = /^(value|ordertime|effectlevel|(to|dir|placed)[xyz])$/i;
/** A table with one of these beside its events and their words has abilities in it. */
const AIMED = /^(ordertime|tox|placedx)$/i;

/** The ability columns of a table, as it spells them, and which of them are numbers; none for a table without abilities. */
export function abilityColumnsOf(columns: readonly string[]): { name: string; number: boolean | null }[] {
  const has = (re: RegExp) => columns.some((c) => re.test(c.trim()));
  if (!has(/^event$/i) || !has(/^text$/i) || !has(AIMED)) return [];
  return columns.filter((c) => NAMES.has(c.trim().toLowerCase())).map((name) => ({ name, number: NUMBERS.test(name.trim()) || null }));
}
