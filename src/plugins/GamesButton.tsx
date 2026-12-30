/**
 * "Your games" in the top bar, in every workspace and both layouts: the page
 * with the games on this computer and their programs (Ready or Not's own
 * window, the maps to get). It was only a small link on the start screen and
 * could not be found (user 2026-12-30). A second click, while the page is
 * open, leads back to what waits, as the page's own way back does.
 */

import { t, useLang } from '../i18n';
import { Icon } from '../ui/shell/Icon';
import { useGames } from './gamesStore';

/** Opens the page, or leads back from it. One full page at a time: an open Library or settings page goes by itself (ui/shell/fullPage.ts). */
export function toggleGames(): void {
  const g = useGames.getState();
  g.setPage(!g.page);
}

export function GamesButton({ className }: { className: string }) {
  useLang();
  const open = useGames((s) => s.page);
  const title = open ? t('games.back') : t('games.openTitle');
  return (
    <button type="button" className={`${className}${open ? ' on' : ''}`} aria-pressed={open} title={title} data-usage="panel:games" data-testid="games-button" onClick={toggleGames}>
      <Icon name="games" size={16} />
      <span className="games-btn-word">{t('games.open')}</span>
    </button>
  );
}
