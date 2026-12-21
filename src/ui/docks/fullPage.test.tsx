/** The full pages (FullPage.tsx, SettingsPage.tsx, ui/shell/fullPage.ts): where the way back leads, and what waits. */

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A server render draws a store's first state: the docks from the start.
vi.hoisted(() => vi.stubGlobal('location', { search: '?layout=docks' }));

import { setLanguage } from '../../i18n';
import { useLibrary } from '../../library/store';
import { useGames } from '../../plugins/gamesStore';
import { useSessionStore } from '../../session/store';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { forgetWaiting, leaveFullPage, useFullPage, watchFullPages } from '../shell/fullPage';
import { shellKeyDown } from '../shell/keys';
import { ALL_SETTINGS } from '../shell/settings';
import { workspaceLabel } from '../shell/Shell';
import { useShell } from '../shell/shellStore';
import { waitingText, type Waiting } from './FullPage';
import { SETTINGS_GROUPS, SettingsPage } from './SettingsPage';

const words = (w: Waiting) => waitingText(w, workspaceLabel);
const set = {
  library: (on: boolean) => useLibrary.setState({ open: on }),
  settings: (on: boolean) => useShell.getState().setSettings(on),
  games: (on: boolean) => useGames.setState({ page: on }),
};
const open = () => [useLibrary.getState().open, useShell.getState().settings, useGames.getState().page];

describe('the way back says where it leads and what waits', () => {
  afterEach(() => setLanguage('en'));

  it('in English', async () => {
    await setLanguage('en');
    expect(words({ tab: 'match', name: 'Ridge assault', time: 312.4, going: 'paused' })).toEqual(['Back to Ridge assault', '05:12 · paused']);
    expect(words({ tab: 'match', name: 'Ridge assault', time: 312, going: 'playsOn' })[1]).toBe('05:12 · plays on');
    expect(words({ tab: 'match', name: 'Ilex – Varn', round: 8, time: 47, going: 'paused' })).toEqual(['Back to Ilex – Varn', 'Round 8 · 00:47 · paused']);
    expect(words({ tab: 'match', name: 'Ilex – Varn', time: 47, going: 'live' })[1]).toBe('00:47 · live');
    expect(words({ tab: 'heat', name: 'Demo valley', filters: 2 })).toEqual(['Back to Demo valley', 'Heatmap · 2 filters on']);
    expect(words({ tab: 'heat', name: 'Demo valley', filters: 0 })[1]).toBe('Heatmap · as you left it');
    expect(words({ tab: 'plan', name: '' })).toEqual(['Back to Tactics', 'as you left it']);
    for (const tab of ['heat', 'race', 'match'] as const) expect(words({ tab, name: '' })).toEqual(['Back to the start', 'Nothing is open yet']);
  });

  it('in German', async () => {
    await setLanguage('de');
    expect(words({ tab: 'match', name: 'Ridge assault', time: 312, going: 'playsOn' })).toEqual(['Zurück zu Ridge assault', '05:12 · läuft weiter']);
    expect(words({ tab: 'match', name: 'Ilex – Varn', round: 8, time: 47, going: 'paused' })[1]).toBe('Runde 8 · 00:47 · angehalten');
    expect(words({ tab: 'heat', name: 'Demo valley', filters: 2 })[1]).toBe('Heatmap · 2 Filter an');
    expect(words({ tab: 'heat', name: '' })).toEqual(['Zurück zum Start', 'Noch nichts geöffnet']);
  });
});

describe('a full page', () => {
  let stop = () => {};
  const named = (id: string) =>
    ({ id, name: id, count: 0, attrs: [], sessionLabels: [], timeRange: [0, 10], bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 } }) as unknown as Dataset;
  const data = named('a');
  beforeEach(() => {
    vi.stubGlobal('window', globalThis);
    useShell.setState({ layout: 'docks', settings: false, sheet: false, palette: false, clean: false });
    useLibrary.setState({ open: false, standalone: false });
    useGames.setState({ page: false });
    useSessionStore.setState({ state: 'off', panel: false });
    useRaceStore.setState({ tab: 'match' });
    useStore.setState({ dataset: data });
    useStore.setState((s) => ({ timeline: { ...s.timeline, playing: true } }));
    stop = watchFullPages();
  });
  afterEach(() => {
    stop();
    useStore.setState((s) => ({ dataset: null, timeline: { ...s.timeline, playing: false } }));
  });
  const playing = () => useStore.getState().timeline.playing;

  it.each(['library', 'settings', 'games'] as const)('%s: what plays waits and plays on at return', (page) => {
    set[page](true);
    expect([playing(), useFullPage.getState()]).toEqual([false, { page, playsOn: true }]);
    expect(leaveFullPage()).toBe(true);
    expect([playing(), useFullPage.getState().page, ...open()]).toEqual([true, null, false, false, false]);
    expect(leaveFullPage()).toBe(false);
  });

  it('leaves what was paused paused', () => {
    useStore.getState().setPlaying(false);
    set.settings(true);
    expect(useFullPage.getState().playsOn).toBe(false);
    leaveFullPage();
    expect(playing()).toBe(false);
  });

  it('is one at a time, and back leads to the view, never to the page before', () => {
    set.library(true);
    set.settings(true);
    expect([open(), useFullPage.getState()]).toEqual([[false, true, false], { page: 'settings', playsOn: true }]);
    set.games(true);
    expect(open()).toEqual([false, false, true]);
    leaveFullPage();
    expect([open(), playing()]).toEqual([[false, false, false], true]);
  });

  it("leaves everyone's clock running in a shared session", () => {
    useSessionStore.setState({ state: 'joined' as never });
    set.library(true);
    expect(playing()).toBe(true);
  });

  it('starts nothing that was opened in place of what waited', () => {
    set.library(true);
    forgetWaiting();
    set.library(false);
    expect(playing()).toBe(false);
    // Nor another match by any other way.
    useStore.getState().setPlaying(true);
    set.library(true);
    useStore.setState({ dataset: named('b') });
    set.library(false);
    expect(playing()).toBe(false);
  });

  it('goes with a click on a tab or its key: the lit one leads to what waits', () => {
    const digit = (n: number) => ({ code: `Digit${n}`, key: String(n), ctrlKey: true, shiftKey: true, altKey: false, metaKey: false, target: null, preventDefault() {}, stopPropagation() {} }) as unknown as KeyboardEvent;
    set.settings(true);
    expect(shellKeyDown(digit(3))).toBe(true);
    expect([useRaceStore.getState().tab, playing(), ...open()]).toEqual(['match', true, false, false, false]);
  });

  it('is the Library alone in the classic layout, and none in its own window', () => {
    useShell.setState({ layout: 'classic' });
    set.settings(true);
    set.games(true);
    expect(useFullPage.getState().page).toBeNull();
    set.library(true);
    expect(useFullPage.getState().page).toBe('library');
    useLibrary.setState({ standalone: true });
    expect(useFullPage.getState().page).toBeNull();
  });
});

describe('the settings page', () => {
  it('has every setting once, under the six groups', () => {
    expect(SETTINGS_GROUPS.flatMap((g) => g.settings).sort()).toEqual([...ALL_SETTINGS].sort());
    expect(SETTINGS_GROUPS.map((g) => g.id)).toEqual(['general', 'look', 'keys', 'speed', 'updates', 'aboutApp']);
  });

  it('shows the way back before anything else, and no X', () => {
    useShell.getInitialState().settings = true;
    const html = renderToStaticMarkup(<SettingsPage />);
    useShell.getInitialState().settings = false;
    expect(html.match(/<button[^>]*>/)![0]).toContain('full-back');
    expect(html).toContain('<kbd>Esc</kbd>');
    expect(html).not.toContain('way-x');
  });
});
