/**
 * The notes' keys on the heat and match views: `N` a note on what is in
 * sight, `Shift+N` the notes panel (ui/shell/shortcuts.ts lists them). Not
 * while typing, not with Ctrl or Alt held (Ctrl is the camera's down key).
 *
 * The editors stop the view's keys at their edge (`stopViewKeys`): typing a
 * "k" in a note must not start the playback, a "w" not fly the camera. F1
 * still reaches the keyboard overview and Shift+F1 the help, and the shell's keys (Ctrl+K) are heard before.
 */

import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Engine } from '../../render/engine';
import { useRaceStore } from '../../state/raceStore';
import { noteHere, showNotesPanel } from './actions';
import { typing, viewHasKeys } from '../viewKeys';
import { hit, hitIndex } from '../shell/shortcuts';

/** Handles a notes key; true when it was one. Not while typing, and only with the view focused (ui/viewKeys.ts). */
export function notesKeyDown(ev: Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'repeat' | 'target'>, engine: Engine | null): boolean {
  const panel = hit('notesPanel', ev);
  if ((!panel && !hit('noteHere', ev)) || ev.repeat || typing(ev) || !viewHasKeys()) return false;
  const tab = useRaceStore.getState().tab;
  if (tab !== 'heat' && tab !== 'match') return false;
  if (document.querySelector('.dialog-scrim')) return false;
  if (panel) showNotesPanel();
  else void noteHere(engine);
  return true;
}

export function installNotesKeys(engine: () => Engine | null): () => void {
  const onKey = (ev: KeyboardEvent) => {
    if (ev.isComposing) return;
    if (notesKeyDown(ev, engine())) ev.preventDefault();
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}

/** On an editor's container: its keys stay in it, F1 (the keyboard overview) and Shift+F1 (help) excepted. */
export function stopViewKeys(e: ReactKeyboardEvent): void {
  if (hitIndex('sheet', e) === 0 || hit('help', e)) return;
  e.stopPropagation();
}
