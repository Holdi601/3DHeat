/**
 * The host's app draws members' views for those whose device cannot (`video.ts`): only once the host said yes to that,
 * whatever else it shares (`goesOut.ts`): everything open in its view is in them. The page says so to the app every second; a member who asks before that brings the question.
 */

import { appInvoke } from '../appHost';
import { mayGoOut, nothingOut, shownKey } from './goesOut';
import { useGoesOut } from './goesOutState';

/** Whether the view may be shown now; `asked`: someone wants to see it. */
export function viewMayGo(asked = false): boolean {
  const key = shownKey();
  if (!key) {
    nothingOut('video');
    return true;
  }
  if (asked || useGoesOut.getState().waiting[key]) return mayGoOut({ kind: 'video', key, n: 1 });
  // Something else on screen since: what was asked is over.
  nothingOut('video');
  return useGoesOut.getState().answers[key] === true;
}

/** On the host's page in the app: says it until the returned stop. */
export function startVideoGate(): () => void {
  const invoke = appInvoke();
  if (!invoke) return () => {};
  let over = false;
  const say = async () => {
    const asked = await invoke('video_shown', { on: viewMayGo() }).catch(() => false);
    if (asked === true && !over) viewMayGo(true);
  };
  void say();
  const id = window.setInterval(() => void say(), 1000);
  return () => {
    over = true;
    window.clearInterval(id);
    nothingOut('video');
    void invoke('video_shown', { on: false }).catch(() => undefined);
  };
}
