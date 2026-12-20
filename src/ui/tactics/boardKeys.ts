/**
 * The tactics board's keys, while its tab is open: undo and redo, finishing
 * and taking back what is being drawn, removing the selection (after asking),
 * the gizmo's modes, turning (`,` and `.`), moving, playback, and a key for every tool (a
 * digit, and a letter the camera does not fly with), and the tasks' keys:
 * `I` opens the task picker (`Shift+I` the legend), `Shift` and a digit
 * gives the selection one of nine tasks at once (`TaskDef.quick`). Listed in
 * docs/keyboard-reference.md#tactics-board.
 */

import { BOARD_TOOLS, usePlanStore } from '../../state/planStore';
import { useMoveMap } from '../../tactics/movemap/store';
import { t } from '../../i18n';
import { TASKS, taskDef } from '../../tactics/tasks';
import { confirmDialog } from '../shell/kit';
import { digitOf, hit, hitIndex, keyText, type ShortcutAction } from '../shell/shortcuts';

/** Asks (in the viewer's dialog) before removing the selection; true when it was removed. */
export async function confirmRemoveSelection(): Promise<boolean> {
  const n = usePlanStore.getState().selection.length;
  if (!n) return false;
  if (!(await confirmDialog(t('tactics.removeConfirm', { n }), t('tactics.remove')))) return false;
  usePlanStore.getState().removeSelection();
  return true;
}

/** A tool's key hint for a tooltip: "L", the note's "N / Shift+B". */
export function toolKeys(id: string): string {
  const k = BOARD_TOOLS.find((x) => x.id === id);
  if (!k) return '';
  return id === 'note' ? `${k.letter} / ${keyText('markPin')}` : k.letter;
}

/** The digit a tool had before (for the tooltip), or ''. */
export function toolWas(id: string): string {
  return BOARD_TOOLS.find((x) => x.id === id)?.was ?? '';
}

/** The board's Draw shapes, in the order `B` steps through them. */
const BOARD_SHAPES = ['stroke', 'highlight', 'circle'] as const;

const GIZMO_MODES = ['move', 'rotate', 'scale'] as const;

/** The gizmo mode after `mode`: move, turn, size, and round again. */
export function nextGizmo(mode: (typeof GIZMO_MODES)[number]): (typeof GIZMO_MODES)[number] {
  return GIZMO_MODES[(GIZMO_MODES.indexOf(mode) + 1) % GIZMO_MODES.length];
}

/** Handles a key on the board; true when it was the board's (the caller stops there). Every key from ui/shell/shortcuts.ts. */
export function boardKeyDown(ev: KeyboardEvent): boolean {
  const board = usePlanStore.getState();
  if (hit('undo', ev)) {
    ev.preventDefault();
    board.undo();
    return true;
  }
  if (hit('redo', ev)) {
    ev.preventDefault();
    board.redo();
    return true;
  }
  if (hit('selectAll', ev)) {
    ev.preventDefault();
    board.selectAll();
    return true;
  }
  const drawing = !!board.draft || !!board.taskDraft || (board.tool === 'measure' && !!board.measure && !board.measure.done);
  if (hit('finish', ev)) {
    if (!drawing) return false;
    // Not also a click on the tool button that still has the focus.
    ev.preventDefault();
    board.finish();
    return true;
  }
  if (hit('cancel', ev)) {
    const move = useMoveMap.getState();
    // "Fastest way" asking for a spot (its "Click on the map" or "A spot…") stops asking first.
    if (move.picking) move.setPicking(false);
    else if (board.aiming) board.startAim(null);
    else if (board.taskPicker) board.setTaskPicker(false);
    else if (board.taskDraft) {
      // Esc keeps what a task has of its points, if that is enough for it; else it stays as it was.
      const task = board.plan.tasks.find((x) => x.id === board.taskDraft!.task);
      if (task && board.taskDraft.points.length >= Math.max(1, taskDef(task.kind).min)) board.finish();
      else board.cancel();
    } else if (board.dragBase) board.cancelDrag();
    else if (drawing) {
      // Esc ends a route that has a way to go, and drops one that has only its start.
      const pts = board.draft?.points.length ?? board.measure?.points.length ?? 0;
      if (pts >= 2) board.finish();
      else board.cancel();
    } else if (board.moving) board.cancel();
    else if (board.measure) board.cancel();
    else board.select(null);
    return true;
  }
  if (hit('undoPoint', ev) && drawing) {
    ev.preventDefault();
    board.undoPoint();
    return true;
  }
  if (hit('remove', ev) && board.selection.length) {
    ev.preventDefault();
    void confirmRemoveSelection();
    return true;
  }
  // The gizmo's key while something is selected: R steps it through move, turn and size. Its old W / E / R
  // and G / R / S took the keys that move the view (FB12-I1).
  if (board.selection.length && hit('gizmo', ev)) {
    board.setGizmo(nextGizmo(board.gizmo));
    return true;
  }
  // A turn of 15 degrees a press; was R, which the gizmo's Scale took whenever something was selected.
  if (hit('rotateLeft', ev) || hit('rotateRight', ev)) {
    // The board's yaw turns the other way from a figure's heading (`figureHeading`): a smaller yaw is a turn to the left seen from above.
    board.rotateSelected(hit('rotateRight', ev) ? Math.PI / 12 : -Math.PI / 12);
    return true;
  }
  if (hit('move', ev) && board.selected) {
    board.startMove();
    return true;
  }
  // Tasks: the picker, the legend, and nine at a keystroke.
  if (hit('taskPicker', ev)) {
    board.setTaskPicker(!board.taskPicker);
    return true;
  }
  if (hit('taskLegend', ev)) {
    board.setTaskLegend(!board.taskLegend);
    return true;
  }
  const quick = hit('quickTask', ev) ? TASKS.find((x) => x.quick === digitOf(ev)) : undefined;
  if (quick) {
    ev.preventDefault();
    board.addTask(quick.id);
    return true;
  }
  if (hit('boardPlay', ev)) {
    ev.preventDefault();
    board.play(!board.playing);
    return true;
  }
  const letter = hitIndex('tools', ev);
  if (letter >= 0) {
    board.setTool(BOARD_TOOLS[letter].id);
    return true;
  }
  // The marking keys, the same as on every other tab: Draw (again: its next shape), the note, Erase, Measure.
  const mark = hit('markDraw', ev) ? 'markDraw' : hit('markPin', ev) ? 'markPin' : hit('markErase', ev) ? 'markErase' : hit('markMeasure', ev) ? 'markMeasure' : null;
  if (mark) {
    boardMark(mark);
    return true;
  }
  return false;
}

/** A marking key on the board: its own tool for it; Draw pressed while in hand steps to its next shape. */
export function boardMark(id: 'markDraw' | 'markPin' | 'markErase' | 'markMeasure'): void {
  const board = usePlanStore.getState();
  if (id === 'markDraw') {
    if (board.tool === 'draw') {
      const i = BOARD_SHAPES.indexOf(board.drawStyle.kind as (typeof BOARD_SHAPES)[number]);
      board.setDrawStyle({ kind: BOARD_SHAPES[(i + 1) % BOARD_SHAPES.length] });
    } else board.setTool('draw');
    return;
  }
  board.setTool(id === 'markPin' ? 'note' : id === 'markErase' ? 'erase' : 'measure');
}

/**
 * The board's actions by shortcut id, for a click in the keyboard overview
 * and the quick wheel: the same as their keys. `tools` takes which tool
 * (0 = Select, in the toolbar's order).
 */
export function boardActions(): Record<string, ShortcutAction> {
  const board = usePlanStore.getState;
  return {
    undo: () => board().undo(),
    redo: () => board().redo(),
    selectAll: () => board().selectAll(),
    boardPlay: () => board().play(!board().playing),
    taskPicker: () => board().setTaskPicker(!board().taskPicker),
    taskLegend: () => board().setTaskLegend(!board().taskLegend),
    rotateLeft: () => board().rotateSelected(-Math.PI / 12),
    rotateRight: () => board().rotateSelected(Math.PI / 12),
    gizmo: () => board().setGizmo(nextGizmo(board().gizmo)),
    remove: () => void confirmRemoveSelection(),
    markDraw: () => boardMark('markDraw'),
    markPin: () => boardMark('markPin'),
    markErase: () => boardMark('markErase'),
    markMeasure: () => boardMark('markMeasure'),
    tools: (arg) => {
      const tool = BOARD_TOOLS[Math.max(0, Math.min(BOARD_TOOLS.length - 1, arg ?? 0))];
      board().setTool(tool.id);
    },
  };
}
