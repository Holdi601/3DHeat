import { useEffect } from 'react';
import { drop, finish, report, type PartReport } from './register';

/**
 * A component's work in the load register while `busy`: reported when it starts and as its count moves, finished
 * when it ends, dropped when the component goes (its part is no longer of the picture).
 */
export function useLoadPart(id: string, busy: boolean, part: PartReport): void {
  const { done, total } = part;
  useEffect(() => {
    if (busy) report(id, part);
    else finish(id);
    // The part's words follow `busy` and its count, not every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, busy, done, total]);
  useEffect(() => () => drop(id), [id]);
}
