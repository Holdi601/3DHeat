/**
 * Over the view while something it should show has not reached it (`data/handover.ts`): what is missing, how much of it,
 * how often it was tried. It goes away by itself once all is there.
 */

import { t, useLang } from '../../i18n';
import { useHandover, waitingByKind } from '../../data/handover';
import './handoverNote.css';

/** Bytes as megabytes, one decimal below ten (never "0 MB" for something missing). */
export function megabytes(bytes: number): number {
  const mb = bytes / 1e6;
  return mb >= 10 ? Math.round(mb) : Math.max(0.1, Math.round(mb * 10) / 10);
}

export function HandoverNote() {
  useLang();
  const waiting = useHandover((s) => s.waiting);
  const kinds = waitingByKind(waiting);
  if (!kinds.length) return null;
  return (
    <div className="handover-note" role="status" data-testid="handover-note">
      {kinds.map((w) => (
        <div key={w.kind}>
          {t(w.kind === 'units' && !w.count ? 'render.handover.models' : `render.handover.${w.kind}`, { count: w.count, mb: megabytes(Math.max(0, w.bytes - w.sent)), tries: w.tries })}
        </div>
      ))}
      <div className="handover-note-hint">{t('render.handover.hint')}</div>
    </div>
  );
}
