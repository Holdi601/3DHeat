/** The session's button in the side panel's top row: opens the panel, shows the connection's state. */

import { t, useLang } from '../../i18n';
import { useSessionStore } from '../../session/store';
import { inAppSession, useAppHosting } from '../../session/appHosting';
import { Icon } from '../shell/Icon';
import { connLabel } from '../../session/connText';

export function SessionButton() {
  useLang();
  const state = useSessionStore((s) => s.state);
  const panel = useSessionStore((s) => s.panel);
  const waiting = useSessionStore((s) => s.waiting.length);
  const looks = useSessionStore((s) => s.looks.length);
  // The app's own session, its host alone in it: "ready", the only sign of it while working alone.
  const alone = useSessionStore((s) => s.members.filter((m) => m.connected).length <= 1);
  const appOn = useAppHosting((s) => s.status?.phase === 'on');
  const ready = state === 'joined' && alone && appOn && inAppSession();
  const tries = useSessionStore((s) => s.tries);
  const label = ready ? t('session.app.ready') : `${t('session.title')}: ${connLabel(state, tries)}`;
  return (
    <button
      type="button"
      className={`ghost icon-btn session-btn ${state}${ready ? ' ready' : ''}${panel ? ' on' : ''}`}
      aria-expanded={panel}
      aria-label={label}
      title={label}
      data-testid="session-button"
      onClick={() => useSessionStore.getState().setPanel(!panel)}
    >
      <Icon name="people" />
      {state !== 'off' && <span className="session-btn-dot" aria-hidden="true" />}
      {waiting + looks > 0 && <span className="session-btn-count">{waiting + looks}</span>}
    </button>
  );
}
