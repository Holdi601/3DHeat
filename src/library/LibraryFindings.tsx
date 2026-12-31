/**
 * What stands out in the matches chosen in the Library (`findings.ts`): how far the search is and the way out of it,
 * then the findings, strongest first, in the words of the Insights panel. None of the matches is open: a finding's own
 * matches open from here, for a look at them.
 */

import { useState } from 'react';
import { int, num, t, useLang } from '../i18n';
import type { Insight, InsightReport } from '../insights/types';
import { droppedLine, plainInsight, sessionUnit } from '../ui/insights/plain';
import { Sure } from '../ui/insights/Sure';
import '../ui/insights/insights.css';
import { canFind, cancelFindings, findIn, itemsOf, useFindings, type Findings } from './findings';
import { openItems } from './open';

/** Matches one finding opens at once: enough to see it, few enough to load in a moment. */
const OPEN_MOST = 20;

/** For two matches and more: one match is opened and searched in the viewer. */
export function FindButton({ ids, count }: { ids: () => number[]; count: number }) {
  const running = useFindings((s) => !!s.progress);
  if (count < 2) return null;
  const app = canFind();
  return (
    <button type="button" disabled={running || !app} title={t(app ? 'library.findings.runTitle' : 'library.findings.appOnly')} onClick={() => void findIn(ids())} data-usage="cmd:lib.findings" data-testid="lib-find">
      {t('library.findings.run', { count })}
    </button>
  );
}

function Progress({ p }: { p: NonNullable<Findings['progress']> }) {
  const pct = Math.floor(p.all * 100);
  return (
    <div className="ins-search">
      <div className="ins-search-head">
        <b>{t('insights.looking', { pct: `${num(pct, 0)}%` })}</b>
        <button type="button" onClick={cancelFindings} data-testid="lib-find-cancel">
          {t('insights.cancel')}
        </button>
      </div>
      <div className="ins-progress" role="progressbar" aria-label={t('library.findings.title')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <span style={{ transform: `scaleX(${p.all})` }} />
      </div>
      <div className="lib-hint" aria-live="polite">
        {p.search ? t(`insights.part.${p.search.part}`) : t('library.findings.reading', { done: p.done, count: p.of })}
        {p.waiting ? ` · ${t('insights.waiting')}` : ''} · {t('insights.goOn')}
      </div>
    </div>
  );
}

function Finding({ no, ins, report }: { no: number; ins: Insight; report: InsightReport }) {
  const [open, setOpen] = useState(false);
  const plain = plainInsight(ins, report, report.dataset.exposure === 'samples');
  const items = open ? itemsOf(ins).slice(0, OPEN_MOST) : [];
  return (
    <li className={`ins-item${open ? ' open' : ''}`}>
      <button type="button" className="ins-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="ins-line">
          <span className="ins-no" aria-hidden>
            {no}
          </span>
          <span className="ins-text">{plain.what}</span>
        </span>
        <span className="ins-tags">
          {ins.detector !== 'story' && ins.confidence.level !== 'high' && <Sure level={ins.confidence.level} />}
          {!open && plain.compare && <span className="ins-else">{plain.compare}</span>}
        </span>
      </button>
      {open && (
        <div className="ins-details">
          {plain.compare && <p className="ins-compare">{plain.compare}</p>}
          {plain.why && (
            <p className="ins-why">
              <b>{t('analysis.ins.why')}:</b> {plain.why}
            </p>
          )}
          {plain.todo && (
            <p className="ins-do">
              <b>{t('analysis.ins.do')}:</b> {plain.todo}
            </p>
          )}
          <p className="hint">{plain.evidence}</p>
          {items.length > 0 && (
            <button type="button" className="small" onClick={() => void openItems(items)} data-usage="cmd:lib.openFinding">
              {t('library.findings.open', { count: items.length })}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function LibraryFindings() {
  useLang();
  const s = useFindings();
  return s.open ? <FindingsPanel {...s} /> : null;
}

export function FindingsPanel({ progress, result, error, notReady }: Findings) {
  const r = result?.report;
  const left = result
    ? [
        [notReady, 'notReady'],
        [result.same, 'same'],
        [result.bare, 'bare'],
        [result.failed, 'unread'],
        [result.over, 'over'],
      ].filter(([n]) => Number(n) > 0)
    : [];
  return (
    <section className="lib-queue lib-findings" aria-label={t('library.findings.title')} data-testid="lib-findings">
      <header>
        <strong>{t('library.findings.title')}</strong>
        {r && (
          <span className="lib-hint">
            {!r.insights.length ? t('insights.none') : t('insights.summary', { n: int(r.insights.length), matches: int(r.dataset.matches), unit: sessionUnit(r) })}
          </span>
        )}
        <span className="lib-spacer" />
        <button type="button" className="small ghost" onClick={() => useFindings.setState({ open: false })} aria-label={t('library.close')}>
          ×
        </button>
      </header>
      <div className="lib-jobs">
        {progress && <Progress p={progress} />}
        {error && (
          <div className="lib-error" role="alert">
            {error}
          </div>
        )}
        {left.length > 0 && <div className="lib-hint">{left.map(([n, k]) => t(`library.findings.left.${k}`, { count: Number(n) })).join(' ')}</div>}
        {r && (
          <>
            <ol className="ins-list">
              {r.insights.map((ins, i) => (
                <Finding key={ins.id} no={i + 1} ins={ins} report={r} />
              ))}
            </ol>
            {droppedLine(r) && <div className="lib-hint">{droppedLine(r)}</div>}
          </>
        )}
      </div>
    </section>
  );
}

/** In the status line while a search runs and its panel is closed: how far it is, and the way back to it. */
export function FindingsStatus() {
  const p = useFindings((s) => (s.open ? null : s.progress));
  if (!p) return null;
  return (
    <button type="button" className="lib-link" onClick={() => useFindings.setState({ open: true })}>
      {t('insights.looking', { pct: `${num(Math.floor(p.all * 100), 0)}%` })}
    </button>
  );
}
