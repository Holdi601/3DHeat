/**
 * The start page's first row (DESIGN.md RA-2, the mock's start page): the latest matches the Library found in the game
 * folders, as cards. "Watch now" on the first, "Watch" on the others; each opens on its own map. Nothing shows where
 * the Library is not there or has no matches, and the open buttons under it stay the way in.
 */

import { useEffect, useState } from 'react';
import { int, t, useLang } from '../../i18n';
import { lib, type Item } from '../../library/api';
import { date, gameName, kindName } from '../../library/games';
import { secondWords, shownTitle } from '../../library/look';
import { openItems } from '../../library/open';
import { refreshStatus, useLibrary } from '../../library/store';
import { Thumb } from '../../library/LibraryGrid';
import { Icon } from '../shell/Icon';

/** How many cards: one row at 1366 and up. */
export const LATEST = 4;

/** How often the row looks for new ones, ms: a match converted a moment ago shows here by itself. */
export const LOOK_MS = 5000;

const WORDS = { game: gameName, kind: kindName };

/** Started, how long, and the outcome, as one quiet line: "31.12.2026 21:40 · 14 min · Won". `started`: ms since 1970. */
export function latestLine(it: Pick<Item, 'started' | 'duration' | 'outcome'>): string {
  const parts: string[] = [];
  if (it.started) parts.push(date(it.started));
  if (it.duration && it.duration > 0) parts.push(t('start.latest.minutes', { n: int(Math.max(1, Math.round(it.duration / 60))) }));
  if (it.outcome) parts.push(it.outcome);
  return parts.join(' · ');
}

type Latest = { items: Item[]; total: number };

/** Asks for the latest matches now and every `LOOK_MS`, gives them when they changed; returns its stop. */
export function watchLatest(put: (l: Latest) => void): () => void {
  let stop = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refused = 0;
  let had = '';
  const later = () => {
    // No Library here (a plain web page): not asked for ever.
    if (!stop && refused < 5) timer = setTimeout(look, LOOK_MS);
  };
  const look = () => void (document.hidden ? Promise.resolve() : lib.items({ kind: ['match', 'recording'], missing: false }, 'started', true, 0, LATEST).then(
    (r) => {
      if (stop) return;
      refused = 0;
      const next = { items: r.items, total: r.total };
      const now = JSON.stringify(next);
      if (now !== had) put(next);
      had = now;
      // The pictures' token comes with the Library's status.
      if (r.items.some((it) => it.thumb) && !useLibrary.getState().status) void refreshStatus().catch(() => undefined);
    },
    () => void refused++,
  )).then(later);
  look();
  return () => {
    stop = true;
    clearTimeout(timer);
  };
}

export function useLatestMatches(): Latest | null {
  const [got, setGot] = useState<Latest | null>(null);
  useEffect(() => watchLatest(setGot), []);
  return got;
}

export function LatestMatches({ got }: { got: Latest | null }) {
  useLang();
  const token = useLibrary((s) => s.status?.thumbToken);
  if (!got || !got.items.length) return null;
  return (
    <section className="start-latest" aria-label={t('start.latest.title')} data-testid="start-latest">
      <header>
        <b>{t('start.latest.title')}</b>
        <span>{t('start.latest.found', { count: int(got.total) })}</span>
        <button type="button" className="link" data-usage="start:seeAll" onClick={() => useLibrary.getState().setOpen(true)}>
          {t('start.latest.seeAll')}
        </button>
      </header>
      <div className="start-latest-cards">
        {got.items.map((it, i) => (
          <article key={it.id} className={`start-card${i === 0 ? ' first' : ''}`} data-testid="start-card">
            <div className="start-card-thumb">
              <Thumb it={it} token={token} />
            </div>
            <small>{gameName(it.game)}</small>
            <b title={it.name}>{shownTitle(it, WORDS)}</b>
            <span>{secondWords(it, shownTitle(it, WORDS)).join(' › ')}</span>
            <span>{latestLine(it)}</span>
            <button type="button" className={i === 0 ? 'primary' : ''} data-usage="start:watch" data-testid={i === 0 ? 'start-watch-now' : undefined} onClick={() => void openItems([it.id])}>
              <Icon name="play" size={12} /> {t(i === 0 ? 'start.latest.watchNow' : 'start.latest.watch')}
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}
