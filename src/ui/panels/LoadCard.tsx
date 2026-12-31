/**
 * The load card: after a pick, in the middle of the view where the eye is,
 * what was found and the one thing to do next - Load. While the load runs it
 * shows how far it is and Cancel, so a long one is never a still screen.
 *
 * The pick itself lives in the Source panel (preview, mapping, fit check);
 * the panel publishes a summary of it (`state/pendingLoad.ts`). The column
 * mapping stays in the panel, under Advanced unless the files leave the
 * columns in doubt: then the card says so and opens it.
 */

import { loader } from '../../data/loader';
import { formatBytes, formatDuration } from '../../data/memory';
import { formatCount } from '../../data/synth';
import { int, t, useLang } from '../../i18n';
import { usePendingLoad, type PendingWhole } from '../../state/pendingLoad';
import { useMatchSubset } from '../../state/matchSubset';
import { usePurpose } from '../../state/purpose';
import { useStore } from '../../state/store';
import { reveal } from '../shell/commands';
import { askLater, MapChoice, PurposeList } from './PurposeChoice';
import { SameMatchLines } from './SameMatch';
import { showMatchChoice } from './WholeMatches';
import { CloseX } from '../shell/wayBack';

/** How long the load takes, in words: under two seconds nobody needs a number ("about <1s"). */
export const loadsIn = (seconds: number) => (seconds < 2 ? t('app.loadCard.quick') : t('app.loadCard.about', { duration: formatDuration(seconds) }));

/**
 * Too big for memory: load some matches whole (recommended), or every match
 * thinned. Said in plain words, as the two keep different things.
 */
function WholeChoice({ whole }: { whole: PendingWhole }) {
  const setMode = useMatchSubset((s) => s.setMode);
  return (
    <div className="load-card-whole" role="radiogroup" aria-label={t('wholeMatches.how')} data-testid="load-card-whole">
      {whole.recommended && (
        <div className="hint">{t('wholeMatches.tooBig', { total: whole.total, need: formatBytes(whole.need), budget: formatBytes(whole.budget), fit: whole.fit })}</div>
      )}
      <label className={whole.on ? 'on' : ''}>
        <input type="radio" name="load-card-whole" checked={whole.on} disabled={whole.fit === 0 && !whole.on} onChange={() => setMode('whole')} data-testid="load-card-whole-on" />
        <span>
          <b>{t('wholeMatches.card.whole', { count: whole.on ? whole.count : whole.fit })}</b>
          {whole.recommended && <span className="whole-tag">{t('wholeMatches.recommended')}</span>}
          <br />
          <small>{t('wholeMatches.card.wholeHint', { order: t(`wholeMatches.order.${whole.order}`), left: Math.max(0, whole.total - (whole.on ? whole.count : whole.fit)) })}</small>
        </span>
      </label>
      <label className={!whole.on ? 'on' : ''}>
        <input type="radio" name="load-card-whole" checked={!whole.on} onChange={() => setMode('stride')} data-testid="load-card-whole-off" />
        <span>
          <b>{whole.stride > 1 ? t('wholeMatches.card.stride', { total: whole.total, stride: int(whole.stride) }) : t('wholeMatches.way.all', { total: whole.total })}</b>
          <br />
          <small>{whole.stride > 1 ? t('wholeMatches.way.strideHint') : t('wholeMatches.way.allHint')}</small>
        </span>
      </label>
      <button type="button" className="link" onClick={showMatchChoice}>
        {t('wholeMatches.card.choose')}
      </button>
    </div>
  );
}

/** The Source panel's column mapping, opened and in view: under Advanced when the columns were found. */
function showMapping(columns: 'ok' | 'unsure' | 'bad' | null): void {
  void reveal({ path: [columns === 'ok' ? 'heat.sourcePanel.mappingAdvanced' : 'heat.sourcePanel.mapping'] });
}

export function LoadCard() {
  useLang();
  const pending = usePendingLoad((s) => s.pending);
  const go = usePendingLoad((s) => s.go);
  const dismiss = usePendingLoad((s) => s.dismiss);
  const active = useStore((s) => s.load.active);
  const label = useStore((s) => s.load.label);
  const fraction = useStore((s) => s.load.fraction);
  const rowsSoFar = useStore((s) => s.load.rowsSoFar);
  const error = useStore((s) => s.load.error);
  const mapChosen = useMatchSubset((s) => !!s.choice.filter.map);
  const purpose = usePurpose((s) => s.chosen);
  if (!pending) return null;

  const what = [
    pending.game,
    pending.map,
    // What Load loads, all of one kind: matches, rows and bytes of the same matches.
    pending.matchesOf != null ? t('wholeMatches.card.ofTotal', { count: pending.matches, total: pending.matchesOf }) : t('app.loadCard.matches', { count: pending.matches }),
    pending.rows !== null ? t('app.loadCard.rows', { rows: formatCount(pending.rows) }) : null,
    formatBytes(pending.bytes),
  ].filter(Boolean);

  return (
    <div className="load-card" data-testid="load-card" role="dialog" aria-label={t('app.loadCard.title')}>
      {/* Busy before Load is pressed too: the files' columns and rows are read first. */}
      {!active && <CloseX way="load" title={t('app.loadCard.notNow')} onClose={() => dismiss?.()} />}
      <h2>{active ? (pending.rows === null ? t('app.loadCard.reading') : t('app.loadCard.loading')) : t('app.loadCard.title')}</h2>
      <div className="load-card-what" title={pending.name}>
        {what.join(' · ')}
      </div>
      {active ? (
        <>
          <div className="hint">{rowsSoFar > 0 ? t('heat.sourcePanel.progressRows', { label, rows: formatCount(rowsSoFar) }) : label}</div>
          <div className="bar">
            <div style={{ width: `${((fraction ?? 0) * 100).toFixed(1)}%` }} />
          </div>
          <div className="load-card-actions">
            <button type="button" data-testid="load-card-cancel" onClick={() => loader.dispose()}>
              {t('heat.sourcePanel.cancel')}
            </button>
          </div>
        </>
      ) : (
        <>
          {/* Two recordings of one match change what is loaded: asked before anything else. */}
          <SameMatchLines loaded={false} />
          {/* First the question: what the files are loaded for decides what is read (`data/purpose.ts`). */}
          {pending.purposes && <PurposeList key={pending.name} offers={pending.purposes} later={askLater(pending, purpose)} />}
          {!pending.hits && (
          <>
          <ul className="load-card-checks">
            <li className={pending.columns === 'ok' ? 'ok' : pending.columns === 'bad' ? 'bad' : 'warn'}>
              {pending.columns === null
                ? t('app.loadCard.columnsReading')
                : pending.columns === 'ok'
                  ? t('app.loadCard.columnsOk')
                  : pending.columns === 'bad'
                    ? t('app.loadCard.columnsBad')
                    : t('app.loadCard.columnsUnsure')}
            </li>
            {pending.verdict && (
              <li className={pending.verdict === 'fits' ? 'ok' : pending.verdict === 'tight' ? 'warn' : 'bad'}>
                {pending.verdict === 'fits'
                  ? t('app.loadCard.fits')
                  : pending.verdict === 'tight'
                    ? t('app.loadCard.tight')
                    : t('app.loadCard.tooBig')}
                {pending.stride > 1 ? ` ${t('app.loadCard.stride', { stride: int(pending.stride) })}` : ''}
                {pending.seconds !== null && pending.verdict !== 'too-big' ? ` · ${loadsIn(pending.seconds)}` : ''}
              </li>
            )}
          </ul>
          {pending.whole && <WholeChoice whole={pending.whole} />}
          {pending.maps && (pending.verdict === 'too-big' || pending.whole?.recommended || mapChosen) && <MapChoice maps={pending.maps} />}
          </>
          )}
          {error && <div className="err">{error}</div>}
          <div className="load-card-actions">
            <button type="button" className="primary" data-testid="load-card-go" disabled={!pending.canLoad} onClick={() => go?.()}>
              {pending.hits ? t('purpose.loadHits') : pending.whole?.on ? t('wholeMatches.loadButton', { count: pending.whole.count }) : t('app.loadCard.load')}
            </button>
            <button type="button" className="link" onClick={() => showMapping(pending.columns)}>
              {t('app.loadCard.advanced')}
            </button>
            <button type="button" className="link" onClick={() => dismiss?.()}>
              {t('app.loadCard.notNow')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
