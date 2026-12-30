/** "Your games" in the top bar of both layouts (GamesButton.tsx): found with its word, lit while open, and a second click leads back. */

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('location', { search: '?layout=docks' }));

import { setLanguage } from '../i18n';
import { useLibrary } from '../library/store';
import { TopBar } from '../ui/docks/TopBar';
import { leaveFullPage, watchFullPages } from '../ui/shell/fullPage';
import { Brand } from '../ui/shell/Shell';
import { useShell } from '../ui/shell/shellStore';
import { toggleGames } from './GamesButton';
import { useGames } from './gamesStore';

const button = (html: string) => html.match(/<button[^>]*data-testid="games-button"[^>]*>.*?<\/button>/)?.[0] ?? '';

describe('Your games in the top bar', () => {
  afterEach(async () => {
    useGames.setState({ page: false });
    useLibrary.setState({ open: false });
    useShell.getState().setLayout('docks');
    await setLanguage('en');
  });

  // A server render draws the stores' first state: the page closed (the lit state is in the screen check).
  it('is in the docks top bar with its word', () => {
    const b = button(renderToStaticMarkup(<TopBar />));
    expect(b).toContain('Your games');
    expect(b).toContain('aria-pressed="false"');
    expect(b).toMatch(/class="dock-together dock-games"/);
  });

  it('is in the classic layout too, under the name, with its word', async () => {
    useShell.getState().setLayout('classic');
    const b = button(renderToStaticMarkup(<Brand />));
    expect(b).toContain('class="games-btn"');
    expect(b).toContain('Your games');
    await setLanguage('de');
    expect(button(renderToStaticMarkup(<Brand />))).toContain('Deine Spiele');
  });

  it('opens the page, a second click leads back, and an open Library makes room', () => {
    const stop = watchFullPages();
    try {
      useLibrary.setState({ open: true });
      toggleGames();
      expect(useGames.getState().page).toBe(true);
      expect(useLibrary.getState().open).toBe(false);
      toggleGames();
      expect(useGames.getState().page).toBe(false);
      expect(leaveFullPage()).toBe(false);
    } finally {
      stop();
    }
  });
});
