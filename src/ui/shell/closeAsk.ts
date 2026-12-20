/**
 * The app window's X (and Alt+F4): the app asks the page first (native/crates/app-tauri/src/close_guard.rs).
 * With the Library over the viewer, the X closes the Library and nothing else: nothing done in the Library
 * quits the app. With other people in the session this window hosts, or data loaded, the page asks
 * "Quit 3DHeat?" and says what ends; otherwise the app quits at once.
 */

import { t } from '../../i18n';
import { useLibrary } from '../../library/store';
import { restoreOnStart } from '../../session/restorePref';
import { useSessionStore } from '../../session/store';
import { useStore } from '../../state/store';
import { confirmDialog, toast } from './kit';

/** What the X does now. */
export type CloseStep = { kind: 'library' } | { kind: 'quit' } | { kind: 'ask'; members: number; member: boolean; data: boolean };

export interface CloseFacts {
  /** The Library is over the viewer (not the Library's own window). */
  libraryOver: boolean;
  /** This window hosts the session. */
  host: boolean;
  /** This window is a member of someone else's session. */
  member: boolean;
  /** The others connected to the session. */
  others: number;
  /** Data or a level loaded. */
  data: boolean;
}

export function closeStep(f: CloseFacts): CloseStep {
  if (f.libraryOver) return { kind: 'library' };
  const members = f.host ? f.others : 0;
  if (members > 0 || f.member || f.data) return { kind: 'ask', members, member: f.member, data: f.data };
  return { kind: 'quit' };
}

/** The question, in words. */
export function quitText(s: Extract<CloseStep, { kind: 'ask' }>, kept: boolean): string {
  const lines = [t('shell.quit.title')];
  if (s.members > 0) lines.push(t('shell.quit.members', { count: s.members }));
  else if (s.member) lines.push(t('shell.quit.member'));
  if (s.data) lines.push(kept ? t('shell.quit.dataKept') : t('shell.quit.data'));
  return lines.join(' ');
}

/** The facts of this window now. */
export function closeFacts(): CloseFacts {
  const lib = useLibrary.getState();
  const s = useSessionStore.getState();
  const inside = s.state === 'joined' || s.state === 'reconnecting' || s.state === 'waiting';
  const st = useStore.getState();
  return {
    libraryOver: lib.open && !lib.standalone,
    host: inside && s.role === 'host',
    member: inside && s.role !== 'host',
    others: s.members.filter((m) => m.connected && m.id !== s.me).length,
    data: !!st.dataset || !!st.level,
  };
}

interface Tauri {
  invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
}
const tauri = () => (globalThis as unknown as { __TAURI_INTERNALS__?: Tauri }).__TAURI_INTERNALS__ ?? null;

let asking = false;

/** The app asked: the X was pressed. */
export async function onCloseAsked(tw: Tauri | null = tauri(), ask: typeof confirmDialog = confirmDialog): Promise<CloseStep> {
  void tw?.invoke('close_seen').catch(() => undefined);
  const step = closeStep(closeFacts());
  if (step.kind === 'library') {
    useLibrary.getState().setOpen(false);
    toast(t('library.closedByX'), 'info', 5000);
    return step;
  }
  if (step.kind === 'quit') {
    void tw?.invoke('close_quit').catch(() => undefined);
    return step;
  }
  // A second X while the question is open is the same question.
  if (asking) return step;
  asking = true;
  try {
    if (await ask(quitText(step, restoreOnStart()), t('shell.quit.ok'))) void tw?.invoke('close_quit').catch(() => undefined);
  } finally {
    asking = false;
  }
  return step;
}

/** Listens for the app's ask (the app window only); returns the stop. */
export function installCloseAsk(): () => void {
  if (!tauri()) return () => {};
  const on = () => void onCloseAsked();
  window.addEventListener('heat3d:close-asked', on);
  return () => window.removeEventListener('heat3d:close-asked', on);
}
