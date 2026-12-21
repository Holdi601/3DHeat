/**
 * The shell's keys (ui/shell/shortcuts.ts, scope `shell`): the keyboard
 * overview, the command palette, help, the side panel, the settings, the
 * Library and the workspaces. Listened to in the capture phase, ahead of every
 * other key handler, so an open overlay takes `Esc` and the keys under it do
 * not also act.
 */

import { useRaceStore } from '../../state/raceStore';
import { useHelpStore } from '../../state/helpStore';
import { useLibrary } from '../../library/store';
import { panelHidden, setPanelHidden, useShell } from './shellStore';
import { isTextEntry } from '../viewKeys';
import type { Engine } from '../../render/engine';
import { t } from '../../i18n';
import { toast } from './kit';
import { bindActions, digitOf, hit, hitIndex } from './shortcuts';
import { lastWay, stepBack } from './wayBack';
import { toolInHand } from './escTool';
import { useWheel } from './radial';
import { leaveFullPage } from './fullPage';

/** The workspaces in the bar's order: Ctrl+Shift+1 to 6. */
export const WORKSPACES = ['heat', 'race', 'match', 'plan', 'vehicle', 'globe'] as const;
export type Workspace = (typeof WORKSPACES)[number];

/** The engine, for what opens files (laps are framed once they are there); App sets it. */
let engine: Engine | null = null;
export const setShellEngine = (e: Engine | null) => void (engine = e);

const toggleSheet = () => useShell.getState().setSheet(!useShell.getState().sheet);
const toggleLibrary = () => useLibrary.getState().setOpen(!useLibrary.getState().open);

/** The shell's actions, for a click in the overview as for the keys. */
export const SHELL_ACTIONS: Record<string, () => void> = {
  sheet: toggleSheet,
  palette: () => useShell.getState().setPalette(!useShell.getState().palette),
  help: () => {
    useShell.getState().setSheet(false);
    useHelpStore.getState().toggle();
  },
  sidebar: () => setPanelHidden(!panelHidden()),
  clean: () => {
    const on = !useShell.getState().clean;
    useShell.getState().setClean(on);
    if (on) toast(t('shell.value.clean'));
  },
  settings: () => useShell.getState().setSettings(!useShell.getState().settings),
  library: () => {
    useShell.getState().setSheet(false);
    toggleLibrary();
  },
  openFiles: () => void import('./openCommands').then((m) => m.runOpen(engine, 'files')),
};

/** Handles a shell key; true when it was one (the event is then stopped). */
export function shellKeyDown(ev: KeyboardEvent): boolean {
  const shell = useShell.getState();
  if (hit('palette', ev)) return SHELL_ACTIONS.palette(), true;
  // The way back, one step at a time: what was opened last closes first (ui/shell/wayBack.tsx). In a text box
  // Esc is the box's own, and a tool in hand is put down before a window beside the view closes.
  const way = lastWay();
  if (way && hit('close', ev) && !isTextEntry(ev.target) && !useWheel.getState().open && !(way.beside && toolInHand())) {
    stepBack();
    ev.stopImmediatePropagation();
    return true;
  }
  if (hit('close', ev) && (shell.palette || shell.sheet || shell.settings)) {
    if (shell.palette) shell.setPalette(false);
    else if (shell.sheet) shell.setSheet(false);
    else shell.setSettings(false);
    return true;
  }
  // Only the view on the page: Esc brings the bars back before it does anything in the view.
  if (hit('close', ev) && shell.clean && !isTextEntry(ev.target)) return shell.setClean(false), true;
  // F1 and Shift+F1 work with the focus anywhere, a slider or a list too: they never type.
  // `?` by the character (which key makes it depends on the keyboard's language), not while typing in a box.
  const sheet = hitIndex('sheet', ev);
  if (sheet === 0 || (sheet === 1 && !isTextEntry(ev.target))) return toggleSheet(), true;
  if (hit('help', ev)) return SHELL_ACTIONS.help(), true;
  if (hit('sidebar', ev)) return SHELL_ACTIONS.sidebar(), true;
  if (hit('clean', ev) && !useLibrary.getState().open) return SHELL_ACTIONS.clean(), true;
  if (hit('settings', ev)) return SHELL_ACTIONS.settings(), true;
  if (hit('library', ev) && !useLibrary.getState().standalone) return SHELL_ACTIONS.library(), true;
  if (hit('openFiles', ev) && !useLibrary.getState().open) return SHELL_ACTIONS.openFiles(), true;
  if (hit('workspace', ev)) {
    leaveFullPage();
    useRaceStore.getState().setTab(WORKSPACES[digitOf(ev) - 1]);
    return true;
  }
  return false;
}

/** Installs the shell's keys; returns their removal. */
export function installShellKeys(): () => void {
  const onKey = (ev: KeyboardEvent) => {
    if (ev.isComposing || ev.repeat) return;
    if (shellKeyDown(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };
  // Esc in a text box nobody took it from: the box lets go, and the next Esc closes the window around it.
  const leaveBox = (ev: KeyboardEvent) => {
    if (ev.isComposing || ev.defaultPrevented || !lastWay() || !hit('close', ev) || !isTextEntry(ev.target)) return;
    const box = ev.target as HTMLElement;
    setTimeout(() => box.isConnected && document.activeElement === box && box.blur(), 0);
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keydown', leaveBox);
  const unbind = bindActions(SHELL_ACTIONS);
  return () => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keydown', leaveBox);
    unbind();
  };
}
