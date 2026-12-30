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

export const cutAtRest = (u: CutUse): boolean =>
  !(
    u.on ||
    u.outside ||
    u.follow ||
    u.dragging ||
    u.held ||
    u.exact ||
    u.boxing ||
    u.side ||
    u.box
  );
