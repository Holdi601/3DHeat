/**
 * The Live card over the view: finds the 3DHeat Watcher, lists the games sending data now, and while one is
 * watched says how far behind the playhead runs, what just happened, and offers Back to live, Save and Stop.
 * See src/live/live.ts and docs/live.md.
 */

import { useState } from 'react';
import { int, num, t, useLang } from '../../i18n';
import { backToLive, closeLive, connect, saveRecording, stopWatching, useLive, watch } from '../../live/live';
import { sessionPlace, type LiveRow } from '../../live/protocol';

/** A feed row in a few words: what happened, and to or by whom. */
function feedText(r: LiveRow): string {
  const text = typeof r.text === 'string' ? r.text : typeof r.msg === 'string' ? r.msg : '';
  if (text) return text.slice(0, 90);
  const who = typeof r.player === 'string' ? r.player : '';
  return `${String(r.event ?? '').replace(/_/g, ' ')}${who ? ` · ${who}` : ''}`.slice(0, 90);
}

export function LiveCard() {
  useLang();
  const open = useLive((s) => s.open);
  const status = useLive((s) => s.status);
  const sessions = useLive((s) => s.sessions);
  const watching = useLive((s) => s.watching);
  const following = useLive((s) => s.following);
  const delay = useLive((s) => s.delay);
  const feed = useLive((s) => s.feed);
  const arrival = useLive((s) => s.arrivalMs);
  const fromHost = useLive((s) => s.fromHost);
  const error = useLive((s) => s.error);
  const [saved, setSaved] = useState<'no' | 'busy' | 'yes'>('no');
  if (!open) return null;
  const list = Object.values(sessions).filter((s) => !s.ended);
  const current = watching ? sessions[watching] : null;
  return (
    <div className="live-card" data-testid="live-card" role="region" aria-label={t('live.title')}>
      <div className="live-card-head">
        {watching ? <span className="live-badge" data-testid="live-badge">{t('live.badge')}</span> : <strong>{t('live.title')}</strong>}
        {current && <span className="live-card-game">{sessionLabel(current.info)}</span>}
        <button type="button" className="link live-close" onClick={() => closeLive()} title={t('live.close')} aria-label={t('live.close')}>
          ×
        </button>
      </div>
      {!watching && (
        <div className="live-card-body">
          {status === 'connecting' && <div>{t('live.connecting')}</div>}
          {status === 'down' && (
            <div>
              {t('live.down')}{' '}
              <button type="button" className="link" onClick={() => connect()}>
                {t('live.retry')}
              </button>
            </div>
          )}
          {status === 'old' && <div>{t('live.old')}</div>}
          {status === 'connected' && list.length === 0 && <div data-testid="live-waiting">{t('live.waiting')}</div>}
          {list.map((s) => (
            <div key={s.info.id} className="live-session">
              <span>{sessionLabel(s.info)}</span>
              <span className="live-dim">{t('live.rows', { rows: int(s.rows) })}</span>
              <button type="button" className="primary" data-testid="live-watch" onClick={() => void watch(s.info.id)}>
                {t('live.watch')}
              </button>
            </div>
          ))}
        </div>
      )}
      {watching && current && (
        <div className="live-card-body">
          <div className="live-dim" title={arrival !== null ? t('live.arrivalTitle', { ms: int(Math.max(0, arrival)) }) : undefined}>
            {fromHost ? t('live.fromHost') + ' · ' : ''}
            {t('live.behind', { seconds: num(delay, 1) })} · {t('live.rows', { rows: int(current.rows) })}
          </div>
          {feed.length > 0 && (
            <ul className="live-feed" data-testid="live-feed">
              {feed.slice(-5).map((r, i) => (
                <li key={`${feed.length}-${i}`}>{feedText(r)}</li>
              ))}
            </ul>
          )}
          <div className="live-actions">
            {!following && (
              <button type="button" className="primary" data-testid="live-back" onClick={() => backToLive()}>
                {t('live.backToLive')}
              </button>
            )}
            <button
              type="button"
              disabled={saved === 'busy'}
              onClick={() => {
                setSaved('busy');
                void saveRecording().then((ok) => setSaved(ok ? 'yes' : 'no'));
              }}
            >
              {saved === 'yes' ? t('live.saved') : t('live.save')}
            </button>
            <button type="button" onClick={() => stopWatching(true)} title={t('live.stopTitle')}>
              {t('live.stop')}
            </button>
          </div>
        </div>
      )}
      {error && <div className="live-error">{error}</div>}
    </div>
  );
}

function sessionLabel(info: { game: string; meta: Record<string, unknown> } & Parameters<typeof sessionPlace>[0]): string {
  const { map } = sessionPlace(info);
  return map ? `${info.game} · ${map}` : info.game;
}
