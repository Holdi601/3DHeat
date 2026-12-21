/**
 * The cut's keys: the key left of 1 (` on a US keyboard, ^ on a German one; bound by its place). Tapped it is
 * everything and back; held, the wheel anywhere is the cut's: a storey a notch, with Shift thicker and thinner. The
 * plain wheel stays the camera's. Only in the docks: the classic layout has its Slice panel.
 *
 * The key is let go of whenever the window is: a release outside it is never seen.
 */

import { useRaceStore } from '../../state/raceStore';
import { cleanedInput, deadKeySpent, noteDeadKey } from '../deadKey';
import { bindActions, hit } from '../shell/shortcuts';
import { useShell } from '../shell/shellStore';
import { typing } from '../viewKeys';
import { cutToSpot, pushSide, stepCut, thickerCut, toggleCut, toggleFollowFloor, toggleSide, useCut } from './cut';
import { useStore } from '../../state/store';
import { toast } from '../shell/kit';
import { t } from '../../i18n';

/** A press shorter than this with no wheel in it is a tap. */
export const TAP_MS = 450;
/** The wheel's travel for one notch: a mouse's is 100 to 120; a touch pad's many small ones are added up. */
export const NOTCH = 60;

const TABS = new Set(['heat', 'match', 'plan']);
const here = () => useShell.getState().layout === 'docks' && TABS.has(useRaceStore.getState().tab) && !!useCut.getState().place;

let downAt = 0;
let used = false;
let travel = 0;

const letGo = () => {
  downAt = 0;
  used = false;
  travel = 0;
  if (useCut.getState().held) useCut.setState({ held: false });
};

/** The side cut by half a metre a press, on a big map by more; held down the key repeats. */
const pushed = (dir: 1 | -1) => {
  const { place } = useCut.getState();
  if (place) pushSide(dir * Math.max(0.5 * place.unitsPerMetre, (place.maxY - place.minY) / 60));
};

/** To what is selected, or says that nothing is. */
export const cutToSelected = () => {
  if (!cutToSpot()) toast(t('docks.cut.nothingSelected'), 'info', 2600, 'cut');
};

/** A key down; true when it was the cut's (the event is then stopped). */
export function cutKeyDown(ev: KeyboardEvent): boolean {
  const text = typing(ev);
  deadKeySpent(ev, text);
  if (text || !here()) return false;
  const code = ev.code === 'Backquote';
  // Held down it repeats: one press.
  if (code && ev.repeat) return noteDeadKey(ev), true;
  if (hit('cutSelect', ev)) return noteDeadKey(ev), cutToSelected(), true;
  if (hit('cutFollow', ev)) return noteDeadKey(ev), toggleFollowFloor(), true;
  if (hit('cutUp', ev)) return stepCut(1), true;
  if (hit('cutDown', ev)) return stepCut(-1), true;
  if (hit('cutSide', ev)) return ev.repeat || toggleSide(), true;
  if (useStore.getState().slice.side && (hit('cutPush', ev) || hit('cutPull', ev))) return pushed(hit('cutPush', ev) ? 1 : -1), true;
  if (!hit('cutTap', ev)) return false;
  noteDeadKey(ev);
  downAt = ev.timeStamp;
  used = false;
  travel = 0;
  useCut.setState({ held: true });
  return true;
}

export function cutKeyUp(ev: KeyboardEvent): boolean {
  if (ev.code !== 'Backquote' || !useCut.getState().held) return false;
  const tap = !used && ev.timeStamp - downAt < TAP_MS;
  letGo();
  if (tap && here()) toggleCut();
  return true;
}

/** One notch or more from the wheel's travel, up positive. */
export function cutWheel(ev: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'shiftKey'>): void {
  // With Shift some systems turn the wheel sideways. Lines and pages of travel are a notch each.
  const by = (ev.deltaY || ev.deltaX) * (ev.deltaMode ? NOTCH : 1);
  if (Math.sign(by) !== Math.sign(travel)) travel = 0;
  travel += by;
  if (Math.abs(travel) < NOTCH) return;
  const dir = travel < 0 ? 1 : -1;
  travel = 0;
  if (ev.shiftKey) thickerCut(dir);
  else stepCut(dir);
}

/** The wheel while the key is held: the cut's, wherever the pointer is; true when it was taken. */
export function cutHeldWheel(ev: WheelEvent): boolean {
  if (!useCut.getState().held) return false;
  used = true;
  cutWheel(ev);
  return true;
}

export function installCutKeys(): () => void {
  const stop = (f: (ev: never) => boolean) => (ev: Event) => {
    if (!f(ev as never)) return;
    ev.preventDefault();
    ev.stopPropagation();
  };
  const down = stop(cutKeyDown);
  const up = stop(cutKeyUp);
  const wheel = stop(cutHeldWheel);
  const away = () => document.visibilityState === 'hidden' && letGo();
  const input = (ev: Event) => {
    const text = cleanedInput(ev as InputEvent);
    if (text === null) return;
    ev.preventDefault();
    // Kept in the box's own undo history.
    if (text) document.execCommand('insertText', false, text);
  };
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  window.addEventListener('wheel', wheel, { capture: true, passive: false });
  window.addEventListener('blur', letGo);
  document.addEventListener('visibilitychange', away);
  document.addEventListener('beforeinput', input, true);
  const unbind = bindActions({ cutTap: toggleCut, cutSelect: cutToSelected, cutFollow: toggleFollowFloor, cutUp: () => stepCut(1), cutDown: () => stepCut(-1), cutSide: toggleSide, cutPush: () => pushed(1), cutPull: () => pushed(-1) });
  return () => {
    letGo();
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    window.removeEventListener('wheel', wheel, { capture: true });
    window.removeEventListener('blur', letGo);
    document.removeEventListener('visibilitychange', away);
    document.removeEventListener('beforeinput', input, true);
    unbind();
  };
}
