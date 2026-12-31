/** The words for a column's values in the viewer's language: "tank" is Tank / Panzer (DESIGN.md RA-14). */

import { t } from '../i18n';
import { CANON } from './canonical';
import { END_REASON, endReasonKey } from './outcome';

export const CANON_KEY: Record<string, string> = {
  [CANON.event]: 'event',
  [CANON.actor]: 'actor',
  [CANON.vehicleClass]: 'vehicleClass',
  [CANON.targetClass]: 'vehicleClass',
};

/** A value as the panel says it: an added column's or an end reason in the viewer's language, else as the data has it. */
export function valueLabel(column: string, value: string): string {
  const k = CANON_KEY[column];
  if (k && value) return t(`heat.filterPanel.${k}.${value}`);
  if (value && END_REASON.test(column.trim())) {
    const r = endReasonKey(value);
    if (r) return t(`heat.filterPanel.reason.${r}`);
  }
  return value;
}
