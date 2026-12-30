/** Over the view while it leaves something out for want of room (`data/notDrawn.ts`): what, and how many. */

import { useNotDrawn, type LeftOutKind } from '../../data/notDrawn';
import { t, useLang } from '../../i18n';
import './notDrawnNote.css';

const KINDS: LeftOutKind[] = ['trails', 'samples', 'views', 'fires', 'hitMarks', 'marks', 'insightMarks'];

export function NotDrawnNote() {
  useLang();
  const left = useNotDrawn();
  const kinds = KINDS.filter((k) => (left[k] ?? 0) > 0);
  if (!kinds.length) return null;
  return (
    <div className="not-drawn-note" role="status" data-testid="not-drawn-note">
      {kinds.map((k) => (
        <div key={k}>{t(`render.notDrawn.${k}`, { count: left[k]! })}</div>
      ))}
    </div>
  );
}
