/**
 * The start page's first row (DESIGN.md RA-2, the mock's start page): the latest matches the Library found in the game
 * folders, as cards. "Watch now" on the first, "Watch" on the others; each opens on its own map. Nothing shows where
 * the Library is not there or has no matches, and the open buttons under it stay the way in.
 */

import { useEffect, useState } from 'react';
import { int, t, useLang } from '../../i18n';
import { lib, type Item } from '../../library/api';
import { gameName } from '../../library/games';
import { openItems } from '../../library/open';
import { refreshStatus, useLibrary } from '../../library/store';
import { Thumb } from '../../library/LibraryGrid';
import { Icon } from '../shell/Icon';

/** How many cards: one row at 1366 and up. */
export const LATEST = 4;

/** Started, how long, and the outcome, as one quiet line: "31.12.2026 21:40 · 14 min · Won". */
export function latestLine(it: Pick<Item, 'started' | 'duration' | 'outcome'>, lang?: string): string {
  const parts: string[] = [];
  if (it.started) parts.push(new Date(it.started * 1000).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' }));
  if (it.duration && it.duration > 0) parts.push(t('start.latest.minutes', { n: int(Math.max(1, Math.round(it.duration / 60))) }));
  if (it.outcome) parts.push(it.outcome);
  return parts.join(' · ');
}

export function useLatestMatches(): { items: Item[]; total: number } | null {
  const [got, setGot] = useState<{ items: Item[]; total: number } | null>(null);
  useEffect(() => {
    let stop = false;
    lib.items({ kind: ['match', 'recording'], missing: false }, 'started', true, 0, LATEST).then(
      (r) => {
        if (stop) return;
        setGot({ items: r.items, total: r.total });
        // The pictures' token comes with the Library's status.
        if (r.items.some((it) => it.thumb) && !useLibrary.getState().status) void refreshStatus().catch(() => undefined);
      },
      () => undefined,
    );
    return () => {
      stop = true;
    };
  }, []);
  return got;
}

export function LatestMatches({ got }: { got: { items: Item[]; total: number } | null }) {
  const lang = useLang();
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
            <b title={it.title ?? it.name}>{it.title ?? it.name}</b>
            <span>{[it.map, it.mode].filter(Boolean).join(' › ')}</span>
            <span>{latestLine(it, lang)}</span>
            <button type="button" className={i === 0 ? 'primary' : ''} data-usage="start:watch" data-testid={i === 0 ? 'start-watch-now' : undefined} onClick={() => void openItems([it.id])}>
              <Icon name="play" size={12} /> {t(i === 0 ? 'start.latest.watchNow' : 'start.latest.watch')}
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}
