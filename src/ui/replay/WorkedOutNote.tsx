/**
 * Over the view of a recording whose places are partly worked out (`data/workedOut.ts`): what the dashed ring and the
 * wavy sign mean, and in the heat a button that counts the recorded places alone. Put away, it stays away for this data.
 */

import { useState } from 'react';
import { onlyRecorded, workedOutRows } from '../../data/workedOut';
import { t, useLang } from '../../i18n';
import { useStore } from '../../state/store';
import type { FilterSpec } from '../../state/types';
import './workedOutNote.css';

/** The filters with the recorded places alone, or without that again. */
export function toggleRecorded(filters: readonly FilterSpec[], only: FilterSpec): FilterSpec[] {
  const mine = (f: FilterSpec) => f.kind === 'categories' && only.kind === 'categories' && f.column === only.column;
  return filters.some(mine) ? filters.filter((f) => !mine(f)) : [...filters, only];
}

export function WorkedOutNote() {
  useLang();
  const d = useStore((s) => s.dataset);
  const mode = useStore((s) => s.mode);
  const filters = useStore((s) => s.filters);
  const [away, setAway] = useState<unknown>(null);
  if (!d || away === d || !workedOutRows(d)) return null;
  const only = onlyRecorded(d)!;
  const on = toggleRecorded(filters, only).length < filters.length;
  const figures = mode === 'team';
  return (
    <div className="worked-out-note" role="note" data-testid="worked-out-note">
      {figures && (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="2.6 2.1" />
        </svg>
      )}
      <span>{t(figures ? 'replay.workedOut.figures' : on ? 'replay.workedOut.only' : 'replay.workedOut.heat')}</span>
      {!figures && (
        <button type="button" className="small" aria-pressed={on} data-usage="view:onlyRecorded" onClick={() => useStore.getState().setFilters(toggleRecorded(filters, only))}>
          {t(on ? 'replay.workedOut.all' : 'replay.workedOut.leave')}
        </button>
      )}
      <button type="button" className="small link" title={t('replay.workedOut.close')} aria-label={t('replay.workedOut.close')} onClick={() => setAway(d)}>
        ×
      </button>
    </div>
  );
}
