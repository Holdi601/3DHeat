/** What a note is on, in words: its names, or "a player", "the match" where the session's host has not shared them. */

import { t } from '../i18n';
import { anchorSubject, type Anchor } from './anchors';

export function subjectText(a: Anchor): string {
  const said = anchorSubject(a);
  if ((a.kind === 'row' || a.kind === 'event') && a.sig.person === null && !(a.kind === 'event' && a.event)) return [t('notes.held.player'), a.sig.t !== null ? `${a.sig.t.toFixed(1)} s` : ''].filter(Boolean).join(' · ');
  if (said) return said;
  if (a.kind === 'unit') return t('notes.held.player');
  if (a.kind === 'match' || a.kind === 'round') return t('notes.held.match');
  return a.kind === 'insight' ? t('notes.held.finding') : '';
}
