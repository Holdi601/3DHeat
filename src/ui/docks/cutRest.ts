/**
 * When the cut bar is not in use it is only its storeys and rail, on no panel, so units and their names at the view's
 * left edge are not covered (cut.css, `.cut-bar.rest`). In use is anything cut, followed, dragged, held or open.
 */
export interface CutUse {
  on: boolean;
  outside: boolean;
  follow: boolean;
  dragging: boolean;
  held: boolean;
  exact: boolean;
  boxing: boolean;
  side: boolean;
  box: boolean;
}

export const cutAtRest = (u: CutUse): boolean => !(u.on || u.outside || u.follow || u.dragging || u.held || u.exact || u.boxing || u.side || u.box);

/**
 * DESIGN.md R3-1: "Side", "Box" and the walls button stand behind one "More" row of the open bar. They show while the row
 * is open, and always while one of them is in use, so nothing that acts on the view is hidden.
 */
export const cutMoreShown = (m: { open: boolean; side: boolean; box: boolean; walls: boolean }): boolean => m.open || m.side || m.box || m.walls;
