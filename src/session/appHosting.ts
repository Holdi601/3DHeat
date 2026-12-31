/**
 * The session the desktop app hosts by itself (native/crates/app-tauri/src/hosting.rs):
 * the app starts its session server shortly after the window, and this window (the
 * app's main one) joins it as its host, quietly: working alone looks as before, the
 * session button only says the session is ready. People get in only once the host
 * invites them (the session panel). Nothing here runs in a browser.
 *
 * The window always joins its own session on this PC's loopback, whatever the panel's
 * server field holds (that is for joining someone else's session); when a 3DHeat session
 * server already ran on this PC, the app joined that one for it (`running`), still on loopback.
 * A join that fails is tried again twice, then the panel says why and offers Try again.
 */

import { restoreOnStart, useRestorePref } from './restorePref';
import { create } from 'zustand';
import { appInvoke } from '../appHost';
import { session } from './client';
import { useSessionStore } from './store';

/** `host_status` of the app. */
export interface HostStatus {
  phase: 'off' | 'starting' | 'on' | 'failed';
  url: string | null;
  token: string | null;
  port: number | null;
  note: string | null;
  error: string | null;
  autostart: boolean;
  networkAsked: boolean;
  /** The session is taken up again at the next start (members come back by themselves). */
  resume?: boolean;
  gen: number;
  /** This window is the app's main one (the one that hosts). */
  main: boolean;
  /** The session is the 3DHeat session server that already ran on this PC (3dheat.exe), joined as its host. */
  running?: boolean;
}

interface AppHosting {
  status: HostStatus | null;
  /** The host left the session (Leave, Stop hosting): not joined again by itself. */
  left: boolean;
  /** Why the window could not join its own session (a session error's code), after its last try; null while fine. */
  joinError: string | null;
}

export const useAppHosting = create<AppHosting>(() => ({
  status: null,
  left: false,
  joinError: null,
}));

/** Tries at joining the app's own session in a row before the panel says why. */
const JOIN_TRIES = 3;
let tries = 0;

let started = false;
/** Whether the session we are in is the one this app hosts. */
let ours = false;

function hostName(): string {
  try {
    return localStorage.getItem('heat3d.session.name')?.trim() || 'Host';
  } catch {
    return 'Host';
  }
}

/** This window in the app's session, as its host: always over this PC's loopback (`st.url`). */
function joinOurs(st: HostStatus): void {
  if (!st.url || !st.token) return;
  ours = true;
  tries++;
  useAppHosting.setState({ joinError: null });
  session.join({ url: st.url, name: hostName(), hostToken: st.token });
}

/** Whether the window is in the session this app hosts (as its host). */
export function inAppSession(): boolean {
  const st = useAppHosting.getState().status;
  return ours && !!st?.url && session.serverUrl() === st.url;
}

/** This window goes to someone else's session: its own waits, empty, and is taken up again after (`startAppHosting`). */
export function leaveOursFor(): void {
  ours = false;
  tries = 0;
}

let wasOn = false;
function follow(st: HostStatus): void {
  useAppHosting.setState({ status: st });
  if (!st.main) return;
  const on = st.phase === 'on';
  const fresh = on && !wasOn;
  wasOn = on;
  if (!on || useAppHosting.getState().left) return;
  const ss = useSessionStore.getState();
  const mine = session.serverUrl() === st.url;
  if (fresh) tries = 0;
  // Joined only when in no other session: someone else's session stays the person's choice, also while
  // this window takes its place there up again after a restart (2026-12-20: the friend's app came back
  // without its host's session); should that fail, the window comes home (`startAppHosting`).
  if (ss.state === 'off' || ss.state === 'closed' || (fresh && mine)) joinOurs(st);
}

/**
 * Follows the app's hosting from now on (the app's main window only): joins its session as
 * the host once it runs, and again after the app started it anew. Waits on the app; never polls.
 */
export function startAppHosting(): void {
  const invoke = appInvoke();
  if (!invoke || started) return;
  started = true;
  // A host who leaves is not taken back by itself; one whose connection the server dropped is.
  useSessionStore.subscribe((s, prev) => {
    if (prev.state !== 'off' && s.state === 'off' && ours) {
      ours = false;
      useAppHosting.setState({ left: true });
    }
    const st = useAppHosting.getState().status;
    // The app's own session (joined by this window, or a reloaded one taking its old place up again).
    const mine = !!st?.url && session.serverUrl() === st.url;
    if (s.state === 'joined' && mine) {
      tries = 0;
      if (useAppHosting.getState().joinError) useAppHosting.setState({ joinError: null });
    }
    // Someone else's session that could not be joined again (or that ended): this window hosts its own again.
    // The same when this person left it.
    if ((s.state === 'closed' || s.state === 'off') && prev.state !== 'closed' && prev.state !== 'off' && !mine && !ours && st?.phase === 'on' && st.main && !useAppHosting.getState().left) {
      window.setTimeout(() => ['closed', 'off'].includes(useSessionStore.getState().state) && joinOurs(st), 1000);
    }
    if (s.state === 'closed' && prev.state !== 'closed' && mine && st?.phase === 'on' && st.main && !useAppHosting.getState().left) {
      // Never in a loop: after the last try the panel says why, and Try again starts over.
      if (tries >= JOIN_TRIES) useAppHosting.setState({ joinError: s.error ?? 'unreachable' });
      else window.setTimeout(() => useSessionStore.getState().state === 'closed' && joinOurs(st), 1000);
    }
  });
  // The restore setting decides whether the app keeps its session for the next start too.
  void syncResume(restoreOnStart());
  useRestorePref.subscribe((p) => void syncResume(p.on));
  void (async () => {
    let st = (await invoke('host_status').catch(() => null)) as HostStatus | null;
    if (!st?.main) {
      if (st) useAppHosting.setState({ status: st });
      return;
    }
    for (;;) {
      if (st) follow(st);
      const gen = st?.gen ?? -1;
      const next = (await invoke('host_wait', { gen }).catch(() => null)) as HostStatus | null;
      if (!next) {
        await new Promise((r) => window.setTimeout(r, 5000));
        st = (await invoke('host_status').catch(() => null)) as HostStatus | null;
      } else st = next;
    }
  })();
}

/** Start hosting (or join the running session again): this window joins as its host. */
export async function startHosting(): Promise<HostStatus> {
  const invoke = appInvoke();
  if (!invoke) throw new Error('not in the app');
  useAppHosting.setState({ left: false, joinError: null });
  tries = 0;
  await invoke('host_session');
  const st = (await invoke('host_status')) as HostStatus;
  useAppHosting.setState({ status: st });
  joinOurs(st);
  return st;
}

/** Stop hosting: this window leaves, the server ends, nobody reaches the session any more. */
export async function stopHosting(): Promise<void> {
  const invoke = appInvoke();
  if (!invoke) return;
  useAppHosting.setState({ left: true });
  if (inAppSession()) session.leave();
  ours = false;
  await invoke('host_stop').catch(() => undefined);
}

export async function setAutostart(on: boolean): Promise<void> {
  const invoke = appInvoke();
  if (!invoke) return;
  // Shown at once; the app's answer follows.
  const now = useAppHosting.getState().status;
  if (now) useAppHosting.setState({ status: { ...now, autostart: on } });
  const st = (await invoke('host_settings', { autostart: on }).catch(() => null)) as HostStatus | null;
  if (st) useAppHosting.setState({ status: st });
}

/** Whether the app takes its session up again at the next start: the page's restore setting (`restorePref.ts`). */
export async function syncResume(on: boolean): Promise<void> {
  const invoke = appInvoke();
  if (!invoke || useAppHosting.getState().status?.resume === on) return;
  const st = (await invoke('host_settings', { resume: on }).catch(() => null)) as HostStatus | null;
  if (st) useAppHosting.setState({ status: st });
}

/** The network was opened once: Windows asked then, if it asks at all. */
export async function noteNetworkAsked(): Promise<void> {
  const invoke = appInvoke();
  if (!invoke || useAppHosting.getState().status?.networkAsked) return;
  const st = (await invoke('host_settings', { networkAsked: true }).catch(() => null)) as HostStatus | null;
  if (st) useAppHosting.setState({ status: st });
}
