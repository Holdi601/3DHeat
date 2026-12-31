/**
 * What the host's screen shows out of recordings it has not shared - the hits of the Vehicles tab, a heat map made
 * straight from files, a live match (`session/goesOut.ts`): the question whether the others see it, and in the session
 * panel what they do not see, with the way to show it after all.
 */

import { t, useLang } from '../../i18n';
import { answerOut, askAgain, outHeld, outWaiting, useGoesOut } from '../../session/goesOut';
import { useSessionStore } from '../../session/store';
import { useStore } from '../../state/store';
import { leanOverlayOf } from '../../overlay/lean/load';

export function OutAsk() {
  useLang();
  const s = useGoesOut();
  const joined = useSessionStore((x) => x.state === 'joined');
  const host = useSessionStore((x) => x.role === 'host');
  const next = joined ? outWaiting(s) : null;
  // A file on the World map is asked about by whoever opened it, the rest by the host.
  const out = host || next?.kind === 'place' ? next : null;
  if (!out) return null;
  return (
    <div className="session-room-card" role="alertdialog" aria-label={t('session.out.title')} data-testid="out-ask">
      <strong>{t('session.out.title')}</strong>
      <p>{t(`session.out.${out.kind}`, { n: out.n })}</p>
      <div className="session-actions">
        <button type="button" className="primary" onClick={() => answerOut(out.key, true)} data-testid="out-yes">
          {t('session.out.yes')}
        </button>
        <button type="button" onClick={() => answerOut(out.key, false)} data-testid="out-no">
          {t('session.out.no')}
        </button>
      </div>
    </div>
  );
}

/** The overlay of many matches on screen: nobody can say yet which recordings its parts are from, so it stays here. */
export function OverlayAlone() {
  useLang();
  const alone = useStore((s) => !!leanOverlayOf(s.dataset));
  const joined = useSessionStore((s) => s.state === 'joined');
  return joined && alone ? (
    <p className="session-hint" data-testid="overlay-alone">
      {t('session.out.overlayAlone')}
    </p>
  ) : null;
}

export function OutHeld() {
  useLang();
  const s = useGoesOut();
  const held = outHeld(s);
  return (
    <>
      <OverlayAlone />
      {held.map((o) => (
        <p key={o.key} className="session-hint" data-testid={`out-held-${o.kind}`}>
          {t(`session.out.held.${o.kind}`)}{' '}
          <button type="button" className="link" onClick={() => (o.kind === 'place' ? askAgain(o.key) : answerOut(o.key, true))}>
            {t('session.out.yes')}
          </button>
        </p>
      ))}
    </>
  );
}
