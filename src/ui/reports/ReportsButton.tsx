/** "Reports" in the top row: one click to say what is broken, with the number of new answers on it (nothing without). */

import { t, useLang } from '../../i18n';
import { openReports, unread, useReports, useReportsWindow } from '../../reports/store';
import { Icon } from '../shell/Icon';
import './reports.css';

export function useReportsLabel(): { n: number; label: string } {
  useLang();
  const n = useReports((s) => unread(s.list));
  return { n, label: n ? t('reports.openUnread', { count: n }) : t('reports.open') };
}

export function ReportsButton({ className = '', size = 17 }: { className?: string; size?: number }) {
  const { n, label } = useReportsLabel();
  const on = useReportsWindow((s) => s.open !== null);
  return (
    <button type="button" className={`ghost icon-btn reports-btn ${className}${on ? ' on' : ''}`} aria-label={label} title={label} data-usage="panel:reports" data-testid="reports-open" onClick={() => openReports(n ? 'mine' : 'new')}>
      <Icon name="report" size={size} />
      {/* DESIGN.md RA-27: the word beside the icon where the top row has the room (reports.css). */}
      <span className="reports-word">{t('reports.word')}</span>
      {n > 0 && (
        <span className="reports-count" aria-hidden="true">
          {n}
        </span>
      )}
    </button>
  );
}
