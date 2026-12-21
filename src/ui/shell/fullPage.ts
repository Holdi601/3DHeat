/**
 * The full pages: the Library, and in the docks also the settings and Your
 * games. They fill the window under the top bar and hide the view; the way
 * back is one button at one place (ui/docks/FullPage.tsx), `Esc`, or the lit
 * tab (docs/ui-guide.md, "The way back").
 *
 * Whatever waits behind a page is left alone, so on return it is as it was.
 * What was playing waits too, and plays on: except in a shared session, whose
 * clock is everyone's. From one page to another the first goes: back leads to
 * the view, never to a page before.
 */

import { create } from 'zustand';
import { useLibrary } from '../../library/store';
import { useGames } from '../../plugins/gamesStore';
import { useSessionStore } from '../../session/store';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { useShell } from './shellStore';

export type FullPageId = 'library' | 'settings' | 'games';

/** The pages open now, in the order asked about. */
function open(): FullPageId[] {
  const docks = useShell.getState().layout === 'docks';
  const lib = useLibrary.getState();
  const out: FullPageId[] = [];
  // The Library's own window is no page over a view.
  if (lib.open && !lib.standalone) out.push('library');
  if (docks && useShell.getState().settings) out.push('settings');
  if (docks && useGames.getState().page) out.push('games');
  return out;
}

const CLOSE: Record<FullPageId, () => void> = {
  library: () => useLibrary.getState().setOpen(false),
  settings: () => useShell.getState().setSettings(false),
  games: () => useGames.getState().setPage(false),
};

/** `playsOn`: what waits was playing and plays on at return. */
export const useFullPage = create<{ page: FullPageId | null; playsOn: boolean }>(() => ({ page: null, playsOn: false }));

/** Back to the view from any full page; false when none was open. */
export function leaveFullPage(): boolean {
  const pages = open();
  for (const p of pages) CLOSE[p]();
  return pages.length > 0;
}

/** What was playing when the page came up. */
let held: { race: boolean; data: unknown } | null = null;

/** Something else is opened in place of what waits: nothing plays on by itself. */
export function forgetWaiting(): void {
  held = null;
  useFullPage.setState({ playsOn: false });
}

function hold(): void {
  held = null;
  if (useSessionStore.getState().state !== 'off') return;
  const race = useRaceStore.getState();
  if (race.tab === 'race') {
    if (race.replay.playing) held = { race: true, data: race.laps };
    race.patchReplay({ playing: false });
  } else if (useStore.getState().timeline.playing) {
    held = { race: false, data: useStore.getState().dataset };
    useStore.getState().setPlaying(false);
  }
}

function letGo(): void {
  const h = held;
  held = null;
  if (!h) return;
  if (h.race) {
    if (useRaceStore.getState().laps === h.data) useRaceStore.getState().patchReplay({ playing: true });
  } else if (useStore.getState().dataset === h.data) useStore.getState().setPlaying(true);
}

let was: FullPageId[] = [];

function look(): void {
  const now = open();
  if (now.length > 1) {
    // The one that just came up stays; closing the others comes back here.
    const fresh = now.find((p) => !was.includes(p)) ?? now[now.length - 1];
    was = now;
    for (const p of now) if (p !== fresh) CLOSE[p]();
    return;
  }
  was = now;
  const page = now[0] ?? null;
  const before = useFullPage.getState().page;
  if (page === before) return;
  if (page && !before) hold();
  useFullPage.setState({ page, playsOn: !!page && !!held });
  if (!page) letGo();
}

/** Watches the pages; App starts it and stops it with itself. */
export function watchFullPages(): () => void {
  const offs = [
    useLibrary.subscribe((s, p) => (s.open !== p.open || s.standalone !== p.standalone) && look()),
    useShell.subscribe((s, p) => (s.settings !== p.settings || s.layout !== p.layout) && look()),
    useGames.subscribe((s, p) => s.page !== p.page && look()),
    // The session's panel is beside the view: asked for on a page, the page goes.
    useSessionStore.subscribe((s, p) => s.panel && !p.panel && useShell.getState().layout === 'docks' && leaveFullPage()),
  ];
  look();
  return () => {
    offs.forEach((f) => f());
    was = [];
    held = null;
    useFullPage.setState({ page: null, playsOn: false });
  };
}
