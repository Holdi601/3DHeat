import { useMarks } from '../session/marks';
import { hit } from '../ui/shell/shortcuts';

/**
 * Which presses a drawing tool takes: the plain left button only. With Shift,
 * Ctrl, Alt or Meta held, and every other button, the press stays the
 * camera's (and Shift+click, Ctrl+click and Alt+click keep their meanings in
 * the match replay). The marking tools and the tactics board's Draw ask here.
 */
export function plainLeft(e: Pick<MouseEvent, 'button' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>): boolean {
  return e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
}

/**
 * Whether a drawing tool takes this press from the camera: the marking tools
 * (`marking`: one is in hand) and the tactics board's Draw take the plain left
 * button; the board's Select takes Shift+left for its selection box. Every
 * other press is the camera's (`Engine` sets this as `FlyCamera.pressFilter`).
 */
export function toolTakesPress(
  e: Pick<MouseEvent, 'button' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>,
  marking: boolean,
  tab: string,
  boardTool: string,
): boolean {
  if (e.button !== 0) return false;
  if (plainLeft(e) && marking) return true;
  if (tab !== 'plan') return false;
  return (e.shiftKey && boardTool === 'select') || (boardTool === 'draw' && plainLeft(e));
}

/**
 * Whether `Ctrl+Z` / `Ctrl+Y` are the marks' now: with the marking bar open or a tool in hand, and no
 * volume being drawn or selected (the volumes' own undo goes first then, `shortcuts.ts` `volUndo` over
 * `markUndo`).
 */
export function marksTakeUndo(e: Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>, volumeBusy: boolean): boolean {
  if (volumeBusy || !(hit('markUndo', e) || hit('markRedo', e))) return false;
  const m = useMarks.getState();
  return m.bar || m.tool !== 'off';
}
