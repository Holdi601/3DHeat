/**
 * How sure a difference is, in words anyone reads: three dots and "very likely
 * no coincidence", "likely no coincidence" or "may be chance". The numbers of
 * the tests (p, q, intervals) are for those who ask: shown only while "For
 * experts" is open (`useExpert`), the same switch everywhere it is offered.
 */

import { create } from 'zustand';
import { num, t } from '../../i18n';
import { sureOf, type SureLevel } from '../../insights/sure';
import './insights.css';

const DOTS: Record<SureLevel, number> = { high: 3, medium: 2, low: 1 };

/** Whether the experts' numbers are open: kept while the page is. */
export const useExpert = create<{ open: boolean }>(() => ({ open: false }));

/** `short`: the dots alone, the words as the tooltip and for a screen reader. */
export function Sure({ level, short }: { level: SureLevel; short?: boolean }) {
  const words = t(`insights.sure.${level}`);
  return (
    <span className={`ins-conf ${level}`} title={short ? words : level === 'low' ? t('insights.conf.lowTitle') : undefined} role={short ? 'img' : undefined} aria-label={short ? words : undefined}>
      <span className="ins-dots" aria-hidden>
        {[1, 2, 3].map((d) => (
          <i key={d} className={d <= DOTS[level] ? 'on' : ''} />
        ))}
      </span>
      {!short && words}
    </span>
  );
}

export const qText = (q: number) => (q < 0.001 ? '< 0.001' : num(q, 3));

/** A table's cell: the dots, and beside them the number while the experts' numbers are open. */
export function SureCell({ q }: { q: number }) {
  const open = useExpert((s) => s.open);
  if (!Number.isFinite(q)) return <>—</>;
  return (
    <>
      <Sure level={sureOf(q)} short />
      {open && <span className="ins-q">q {qText(q)}</span>}
    </>
  );
}

/** Shows and hides the experts' numbers of the table it stands under. */
export function ExpertSwitch() {
  const open = useExpert((s) => s.open);
  return (
    <button type="button" className="link" aria-pressed={open} onClick={() => useExpert.setState({ open: !open })}>
      {t(open ? 'insights.expertHide' : 'insights.expert')}
    </button>
  );
}
