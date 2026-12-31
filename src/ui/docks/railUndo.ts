/**
 * The rail's undo and redo arrows act on what was changed last: the marks (draw, pin, measure) or the areas. The area
 * page has no Undo / Redo buttons of its own in the new layout (DESIGN.md RA-7), so the arrows must reach them.
 */

import { create } from 'zustand';
import { useMarks } from '../../session/marks';
import { useVolumeStore } from '../../volumes/store';

export type Undoable = 'marks' | 'areas';

export const useLastEdited = create<{ last: Undoable }>(() => ({ last: 'marks' }));

let watching = false;

/** Notes which history grew last; once, for the page's life. */
export function watchLastEdited(): void {
  if (watching) return;
  watching = true;
  useMarks.subscribe((s, p) => s.past.length > p.past.length && useLastEdited.setState({ last: 'marks' }));
  useVolumeStore.subscribe((s, p) => s.past.length > p.past.length && useLastEdited.setState({ last: 'areas' }));
}

/** Which history an arrow acts on: the one changed last, else the other one if only it has a step. */
export function undoTarget(last: Undoable, marks: number, areas: number): Undoable | null {
  const first = last === 'areas' ? areas : marks;
  if (first > 0) return last;
  const other: Undoable = last === 'areas' ? 'marks' : 'areas';
  return (other === 'areas' ? areas : marks) > 0 ? other : null;
}
