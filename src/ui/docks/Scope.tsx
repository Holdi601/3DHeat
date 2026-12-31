/**
 * What is shown, first in the bar over the view: the map, and the match where
 * there is one. A click opens the page with the data, the map and the memory
 * (in Match: the matches and the units), where all of it is changed.
 */

import { mapTitle } from '../../data/mapNames';
import { sessionsAreLives } from '../../data/sessions';
import { int, t, useLang } from '../../i18n';
import { sessionsAreRounds } from '../../match/rounds';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { useAutoLevel } from '../panels/autoLevel';
import { usePlaySpan } from '../Timeline';
import { matchesHeld } from './mapRow';
import { openPage } from './pages';
import { Icon } from '../shell/Icon';

/** The two words of the button: the map, and the match or how many there are. Either may be empty. */
export function scopeWords(map: string, match: string, matches: number): [string, string] {
  const second = matches > 1 && !match ? t('docks.scope.matches', { count: matches }) : match;
  // A match named after its map says the map a second time: only what comes after it.
  const bare = map && second.toLowerCase().startsWith(map.toLowerCase()) ? second.slice(map.length).replace(/^[\s_.\-·:]+/, '') : second;
  if (map) return [map, bare];
  // Never the file's name (DESIGN.md RA-8): without a map or a match name, how many matches it holds.
  return [second || t('docks.scope.matches', { count: Math.max(1, matches) }), ''];
}

export function Scope({ d, tab }: { d: Dataset; tab: 'heat' | 'match' }) {
  useLang();
  const level = useStore((s) => s.level?.name ?? '');
  const wanted = useAutoLevel((s) => s.wanted);
  const session = useStore((s) => s.team.session);
  const { round } = usePlaySpan();
  const map = wanted?.map ? mapTitle(wanted.game ?? '', wanted.map) : level;
  const rounds = sessionsAreRounds(d);
  const lives = sessionsAreLives(d);
  const matches = rounds ? 1 : lives ? matchesHeld(d) : d.sessionLabels.length;
  const one = round?.match || (!rounds && !lives && (tab === 'match' || matches === 1) && d.sessionLabels[session]) || '';
  const [first, second] = scopeWords(map, one, matches);
  const whole = [first, second].filter(Boolean).join(' › ');
  return (
    <button type="button" className="ghost dock-scope" title={`${whole}${matches > 1 ? ` (${int(matches)})` : ''}\n${t(tab === 'match' ? 'docks.scope.titleMatch' : 'docks.scope.title')}`} data-usage="page:list" data-testid="dock-scope" onClick={() => openPage('list')}>
      {/* The mock's picker: the map's icon, map and match, a chevron (DESIGN.md RA-8). */}
      <Icon name="plan" size={14} />
      <b>{first}</b>
      {second && <span>{second}</span>}
      <Icon name="chevron" size={12} />
    </button>
  );
}
