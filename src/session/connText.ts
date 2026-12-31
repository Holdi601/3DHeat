/**
 * The connection's state in words, the same in the session panel, its button and the status line: while it is
 * getting back in, which try it is on, and what is happening (2026-12-20: "host restarting... reconnecting (try 3)").
 */

import { t } from '../i18n';
import type { ConnState, SessionRole } from './store';

/** Tries after which (about 40 seconds) the host's 3DHeat is taken to be closed, not just starting again. */
export const LONG_TRIES = 8;

export function connLabel(state: ConnState, tries: number): string {
  if (state === 'reconnecting' && tries > 0) return t('session.state.reconnectingTry', { n: tries });
  return t(`session.state.${state}`);
}

/** What is going on while it gets back in: the host's server restarting or the line gone; nothing to do. */
export function reconnectHint(state: ConnState, role: SessionRole | null, tries = 0): string | null {
  if (state !== 'reconnecting') return null;
  if (role !== 'host' && tries >= LONG_TRIES) return t('session.reconnect.memberLong');
  return role === 'host' ? t('session.reconnect.host') : t('session.reconnect.member');
}
