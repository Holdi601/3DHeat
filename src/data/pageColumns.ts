import type { ColumnMapping } from '../state/types';
import { onDemandEligible } from './columnSource';
import { coreColumnsPerRow, MAX_TAB_ARRAY_BYTES } from './memory';

/**
 * Columns a very large load of the native core leaves in the files, so every row still fits the page.
 *
 * The core's columns are mapped into the page, one copy, but a page has room for only so many
 * (`MAX_TAB_ARRAY_BYTES`): past it the page kept every k-th row. Columns that no view reads by itself - the raw
 * values beside the measured ones, a gun sight's own angles, an engine's gauges - are left out first. They stay in
 * the Filters panel's list and are read by the core when picked there (`columnStore.ts`).
 *
 * The names are those of the converters that nothing in the viewer names. A name here that a view starts to read
 * would be missing there on a large load: `pageColumns.test.ts` searches the source for each.
 */
export const UNREAD_COLUMNS: readonly string[] = [
  // War Thunder
  'extrapolated', 'moved', 'xRaw', 'yRaw', 'zRaw', 'headingRaw', 'pitchRaw', 'rollRaw', 'hitFlags', 'fireKind',
  'engineCondition', 'vario', 'manifoldPressure', 'oilTemperature', 'headTemperature', 'gunPitchRaw', 'aimDistance',
  'cameraMode', 'sensorModes', 'sensorContacts', 'opticX', 'opticY', 'opticZ', 'lockX', 'lockY', 'lockZ', 'sightX',
  'sightY', 'sightZ', 'rewardType', 'shellValue', 'shellPointX', 'shellPointY', 'shellPointZ', 'shellDirX', 'shellDirY',
  'shellDirZ', 'shellLocalX', 'shellLocalY', 'shellLocalZ', 'shellLocalDirX', 'shellLocalDirY', 'shellLocalDirZ',
  'afterHitMessage', 'afterHitFlags', 'afterHitValue', 'afterHitCount', 'damagedPartIds', 'damagedGroups', 'damagedFlags',
  'partGroup', 'hitPartNumber', 'damagedFrom',
  // DCS and Tacview
  'sortieResult', 'sortieKills', 'closingSpeed', 'flightTime', 'hitMiss',
];

const UNREAD = new Set(UNREAD_COLUMNS.map((c) => c.toLowerCase()));

/** The page's room for a load's columns before some stay in the files: half of what a tab holds, the rest is the roles', the level's, the figures' and the workers'. */
export const PAGE_COLUMN_ROOM = MAX_TAB_ARRAY_BYTES / 2;

/** `m` with as many of its unread columns left in the files as brings `rows` rows under `room`; `m` itself when they fit. */
export function leaveInFiles(m: ColumnMapping, rows: number, fileCount: number, room = PAGE_COLUMN_ROOM): ColumnMapping {
  let over = rows * coreColumnsPerRow(m, fileCount) - room;
  if (!(over > 0)) return m;
  const clauses = new Set((m.rowFilter ?? []).map((c) => c.column));
  const later: string[] = [];
  for (const c of m.extra) {
    if (over <= 0) break;
    if (!UNREAD.has(c.trim().toLowerCase()) || !onDemandEligible(c) || clauses.has(c)) continue;
    later.push(c);
    over -= rows * (m.extraNumeric[c] === false ? 2 : 4);
  }
  if (!later.length) return m;
  return { ...m, extra: m.extra.filter((c) => !later.includes(c)), onDemand: [...(m.onDemand ?? []), ...later] };
}
