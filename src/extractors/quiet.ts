/**
 * The look for new maps and vehicles (`content.ts`) keeps still while a match or a lap plays, or while others are
 * in the session: it reads a game's files with a program of its own, which a person feels then. The page says so
 * to the manager, again every half minute (a page that is gone holds nothing up: the manager forgets it after 90 s).
 */

import { useStore } from '../state/store';
import { useRaceStore } from '../state/raceStore';
import { useSessionStore } from '../session/store';
import { ask } from './manager';
import { findContent, useContent } from './content';

export type Quiet = 'playing' | 'session';

/** Said again this often while it holds. */
const AGAIN_MS = 30_000;

/** What the look has to wait for, or null. The desktop app's own session with nobody else in it is no reason. */
export function quietReason(s: { playing: boolean; joined: boolean; others: number }): Quiet | null {
  if (s.joined && s.others > 0) return 'session';
  return s.playing ? 'playing' : null;
}

function reasonNow(): Quiet | null {
  const s = useSessionStore.getState();
  return quietReason({
    playing: useStore.getState().timeline.playing || useRaceStore.getState().replay.playing,
    joined: s.state === 'joined',
    others: s.members.reduce((n, m) => n + (m.id !== s.me ? 1 : 0), 0),
  });
}

/** Tells the manager, at each change and while it holds; `say` and `now` are the tests'. */
export function watchQuiet(say: (why: Quiet | null) => void, reason: () => Quiet | null = reasonNow): { look: () => void; stop: () => void } {
  let said: Quiet | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  const look = () => {
    const why = reason();
    if (why === said) return;
    said = why;
    clearInterval(timer);
    say(why);
    if (why) timer = setInterval(() => say(why), AGAIN_MS);
  };
  return { look, stop: () => clearInterval(timer) };
}

/** Once, at startup. Where no manager answers (a plain web page, a session's member) it says nothing. */
export function installQuiet(): () => void {
  const w = watchQuiet((why) => {
    void findContent().then(() => {
      const route = useContent.getState().route;
      if (route) void ask(route, 'POST', `/content/quiet${why ? `?why=${why}` : ''}`).catch(() => {});
    });
  });
  const offs = [useStore.subscribe(w.look), useRaceStore.subscribe(w.look), useSessionStore.subscribe(w.look)];
  return () => {
    for (const off of offs) off();
    w.stop();
  };
}
