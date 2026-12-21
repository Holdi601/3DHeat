/**
 * A full page of the docks (ui/shell/fullPage.ts): under the top bar, which
 * stays, a column at the left with the way back first - always at the same
 * place, naming what waits - and the page beside it.
 */

import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { mapTitle } from '../../data/mapNames';
import { t, useLang } from '../../i18n';
import { sessionsAreRounds } from '../../match/rounds';
import { coverStage } from '../../render/native/stageCover';
import { useSessionStore } from '../../session/store';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { usePlaySpan } from '../Timeline';
import { useAutoLevel } from '../panels/autoLevel';
import { usePlayhead } from '../replay/hooks';
import { useFullPage } from '../shell/fullPage';
import type { Workspace } from '../shell/keys';
import { Icon } from '../shell/Icon';
import { workspaceLabel } from '../shell/Shell';
import { useWayBack } from '../shell/wayBack';

/** What the view behind the page shows. */
export interface Waiting {
  tab: Workspace;
  /** The match, the map or the laps by name; empty when nothing is open. */
  name: string;
  round?: number | null;
  /** Seconds into the round or the match. */
  time?: number;
  filters?: number;
  going?: 'paused' | 'playsOn' | 'live';
}

/** The two lines of the button: where it leads, and what waits there. */
export function waitingText(w: Waiting, tabName: (tab: Workspace) => string): [string, string] {
  const tab = tabName(w.tab);
  const own = w.tab === 'plan' || w.tab === 'vehicle' || w.tab === 'globe';
  if (!w.name && !own) return [t('docks.back.start'), t('docks.back.nothing')];
  const to = t('docks.back.to', { name: w.name || tab });
  if (w.tab === 'match') {
    const s = Math.max(0, Math.floor(w.time ?? 0));
    const at = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    return [to, [w.round != null ? t('docks.back.round', { round: w.round }) : '', at, t(`docks.back.${w.going ?? 'paused'}`)].filter(Boolean).join(' · ')];
  }
  const how = w.filters ? t('docks.back.filters', { count: w.filters }) : t('docks.back.asLeft');
  return [to, w.name ? `${tab} · ${how}` : how];
}

/** What waits behind the page now. */
function useWaiting(): Waiting {
  const tab = useRaceStore((s) => s.tab);
  const laps = useRaceStore((s) => s.laps);
  const filters = useStore((s) => s.filters.length);
  const level = useStore((s) => s.level?.name ?? '');
  const wanted = useAutoLevel((s) => s.wanted);
  const playsOn = useFullPage((s) => s.playsOn);
  const live = useSessionStore((s) => s.state !== 'off');
  // The clock as the time bar shows it (ui/Timeline.tsx).
  const { dataset: d, round, range } = usePlaySpan();
  const session = useStore((s) => s.team.session);
  const now = usePlayhead(500);
  if (tab === 'race') return { tab, name: laps.length ? laps[0].track || laps[0].label : '' };
  if (!d) return { tab, name: '' };
  if (tab === 'match') {
    // A session that is one round is named by its number already: the match is its name without it.
    const name = round?.match || (!sessionsAreRounds(d) && d.sessionLabels[session]) || d.name;
    return { tab, name, round: round?.number ?? null, time: now - range[0], going: live ? 'live' : playsOn ? 'playsOn' : 'paused' };
  }
  if (tab === 'heat') return { tab, name: (wanted?.map ? mapTitle(wanted.game ?? '', wanted.map) : level) || d.name, filters };
  return { tab, name: '' };
}

/** The words of the way back: where it leads, and what waits there. */
function useBackWords(): { to: string; waits: string; tip: string } {
  useLang();
  const [to, waits] = waitingText(useWaiting(), workspaceLabel);
  return { to, waits, tip: `${to}\n${t('docks.back.tip')} (Esc)` };
}

/** The first line of them, for the classic Library's own button. */
export function BackWords() {
  const { to, tip } = useBackWords();
  return <span title={tip}>{to}</span>;
}

export function BackButton({ onBack }: { onBack: () => void }) {
  const { to, waits, tip } = useBackWords();
  return (
    <button type="button" className="full-back" title={tip} data-usage="cmd:back" data-testid="full-back" onClick={onBack}>
      <Icon name="chevron" size={16} />
      <span>
        <b>{to}</b>
        <small>{waits}</small>
      </span>
      <kbd>Esc</kbd>
    </button>
  );
}

/** The column at the left of every full page: the way back, then what is the page's own. */
export function FullSide({ onBack, children }: { onBack: () => void; children?: ReactNode }) {
  return (
    <div className="full-side">
      <BackButton onBack={onBack} />
      {children}
    </div>
  );
}

/** While a page is up the keys are its own (ui/viewKeys.ts); on return they are where they were. */
export function usePageKeys(page: RefObject<HTMLElement | null>, on = true): void {
  useEffect(() => {
    if (!on) return;
    const had = document.activeElement as HTMLElement | null;
    if (!page.current?.contains(had)) page.current?.focus({ preventScroll: true });
    return () => {
      if (had?.isConnected && had !== document.body) had.focus({ preventScroll: true });
    };
  }, [page, on]);
}

export function FullPage({ id, title, about, side, onBack, children }: { id: string; title: string; about?: string; side?: ReactNode; onBack: () => void; children: ReactNode }) {
  const page = useRef<HTMLElement>(null);
  useWayBack(`full-${id}`, onBack);
  usePageKeys(page);
  // Over the whole view: the native viewport under it rests meanwhile.
  useEffect(() => {
    coverStage(id, true);
    return () => coverStage(id, false);
  }, [id]);
  return (
    <section className="full-page" ref={page} tabIndex={-1} aria-label={title} data-testid={`full-${id}`} data-usage-area={id}>
      <FullSide onBack={onBack}>{side}</FullSide>
      <div className="full-main">
        <header>
          <h2>{title}</h2>
          {about && <span>{about}</span>}
        </header>
        {children}
      </div>
    </section>
  );
}
