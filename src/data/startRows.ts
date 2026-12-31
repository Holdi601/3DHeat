import type { ColumnMapping } from '../state/types';
import { activeClauses } from './rowFilter';

/**
 * Whether a load may lack the rows people started from (`Dataset.startsCut`). The sides of a map are told from the
 * first row of each person in each match and round (`teamSides.ts`): a load of every k-th row, or one whose row
 * filter picks rows within a match (a stretch of time, only the kills), has other first rows, and the sides told
 * from those can come out the wrong way round.
 */

/** Columns whose values hold for a whole match, or for a person in it: a filter on them leaves no first row out. */
const WHOLE_PART = /^(map|level|location|(game)?_?mode|(match|session|game|mission|campaign|round)_?(id|name|type|mode|num|number|index|no)?|server|patch|version|build|platform|source|outcome|result|winner|(map)?side|team(_?id|_?name)?|spawnteam|faction|coalition|country|nation|player(_?id|_?name)?|bot|isbot)$/i;

export function cutsStarts(m: Pick<ColumnMapping, 'rowFilter' | 'sessionId' | 'personId' | 'teamId'>, stride: number): boolean {
  if (stride > 1) return true;
  return activeClauses(m.rowFilter).some((c) => c.column !== m.sessionId && c.column !== m.personId && c.column !== m.teamId && !WHOLE_PART.test(c.column));
}
