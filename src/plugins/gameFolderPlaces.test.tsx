/** The folder of a game nobody finds can be shown in both layouts (2026-12-31: the classic one had no way to). */

import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/shell/kit', async (real) => ({ ...(await real<object>()), Dialog: (p: { children: unknown }) => p.children }));

import { useShell } from '../ui/shell/shellStore';
import { Card, GamesPage } from './GamesPage';
import { useGames } from './gamesStore';
import type { Plugin, PluginsState } from './plugins';

const plugin = (over: Partial<Plugin> = {}) =>
  ({ id: 'made-up', name: 'Made Up', what: '', kind: 'game', games: [], available: true, installed: true, partial: false, detected: null, caps: [], main: 'heat3d-made-up', programs: [], updates: [], replayFolders: [], retired: [], setup: null, ...over }) as unknown as Plugin;
const state = (p: Plugin) => ({ format: '3dheat-plugins-state', platform: 'windows-x64', data: '', levels: '', free: null, settings: { autoUpdate: false, skip: {} }, plugins: [p] }) as unknown as PluginsState;

describe('where a game is', () => {
  const [games, shell] = [{ ...useGames.getInitialState() }, { ...useShell.getInitialState() }];
  afterEach(() => {
    Object.assign(useGames.getInitialState(), games);
    Object.assign(useShell.getInitialState(), shell);
  });

  it('can be shown on its card', () => {
    const card = (p: Plugin, inside = false) => renderToStaticMarkup(<Card p={p} state={state(p)} inside={inside} />);
    expect(card(plugin())).toContain('Show where it is…');
    expect(card(plugin({ detected: 'D:/Made Up' }))).toContain('Found in D:\\Made Up');
    expect(card(plugin({ replayFolders: [{ path: 'C:/Games\\Made_Up\\replays' }] as never }))).toContain('C:\\Games\\Made_Up\\replays');
    expect(card(plugin({ detected: '/home/me/made-up' }))).toContain('/home/me/made-up');
    // The docks' unfolded line has it already.
    expect(card(plugin(), true)).not.toContain('games-where-made-up');
    expect(card(plugin({ kind: 'tool' }))).not.toContain('games-where-made-up');
  });

  it('can be shown on the page of the classic layout, for a game not in the list of those found', () => {
    Object.assign(useShell.getInitialState(), { layout: 'classic' });
    Object.assign(useGames.getInitialState(), { page: true, looked: true, route: { base: '' }, state: state(plugin()) });
    expect(renderToStaticMarkup(<GamesPage />)).toContain('data-testid="games-add-folder"');
  });

  it('is asked for by one window of the whole app, wherever the button was', () => {
    expect(readFileSync('src/App.tsx', 'utf8').match(/<FolderDialog \/>/g)).toHaveLength(1);
    expect(readFileSync('src/plugins/GameLines.tsx', 'utf8')).not.toContain('<FolderDialog');
  });
});
