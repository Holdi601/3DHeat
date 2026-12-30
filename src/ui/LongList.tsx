import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** Rows drawn past each end of what is in sight, so a turn of the wheel finds them there. */
const SPARE = 12;
/** Lists up to this long are drawn whole, as they always were. */
export const DRAWN_WHOLE = 300;

/**
 * The rows of a list of `count` rows of `height` pixels each that are in sight, from a scroll of `top` pixels in a
 * box of `box`: from, to (not included).
 */
export function rowsInSight(count: number, height: number, top: number, box: number): [number, number] {
  const from = Math.max(0, Math.min(count, Math.floor(top / height)) - SPARE);
  return [from, Math.min(count, Math.ceil((top + box) / height) + SPARE)];
}

/**
 * A scrolling list of rows of one height, of any length: only those in sight are in the page. A filter's column may
 * have hundreds of thousands of values (`data/values.ts`), and a row of each in the page held it for seconds.
 */
export function LongList({ count, maxHeight, testid, row }: { count: number; maxHeight?: number; testid?: string; row: (k: number) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  // A row's height with the list's gap; measured from the first two drawn.
  const [height, setHeight] = useState(26);
  const [seen, setSeen] = useState(maxHeight ?? 260);
  const long = count > DRAWN_WHOLE;
  useLayoutEffect(() => {
    const el = box.current;
    if (!long || !el) return;
    const rows = el.querySelectorAll<HTMLElement>(':scope > :not([data-gap])');
    if (rows.length > 1) {
      const h = rows[1].offsetTop - rows[0].offsetTop;
      if (h > 0 && Math.abs(h - height) > 0.5) setHeight(h);
    }
    if (el.clientHeight > 0 && el.clientHeight !== seen) setSeen(el.clientHeight);
    // Fewer rows than were scrolled past (a search): the browser has moved the list already.
    if (el.scrollTop !== top) setTop(el.scrollTop);
  }, [long, count, height, seen, top]);
  const [from, to] = long ? rowsInSight(count, height, top, seen) : [0, count];
  const rows: ReactNode[] = [];
  for (let k = from; k < to; k++) rows.push(row(k));
  return (
    <div className="team-list" data-testid={testid} ref={box} style={maxHeight === undefined ? undefined : { maxHeight }} onScroll={long ? (e) => setTop(e.currentTarget.scrollTop) : undefined}>
      {from > 0 && <div data-gap style={{ flex: `0 0 ${from * height}px` }} />}
      {rows}
      {to < count && <div data-gap style={{ flex: `0 0 ${(count - to) * height}px` }} />}
    </div>
  );
}
