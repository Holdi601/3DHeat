import { useLayoutEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { Windowed } from './windowed';

/**
 * A list of any length in a box of its own that scrolls: only the rows in
 * sight and a few beside them are on the page (`windowed.ts`). Hundreds of
 * rows out of sight cost the frame that made them, and every collection of
 * the page's memory for as long as they stood there.
 */
export function WindowedList<T>({ items, row, className, block = 20, guess = 20 }: { items: ArrayLike<T>; row: (item: T, index: number) => ReactNode; className?: string; block?: number; guess?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const top = useRef(0);
  const view = useRef(300);
  const [, again] = useReducer((n: number) => n + 1, 0);
  const win = useMemo(() => new Windowed(items.length, block, guess), [items.length, block, guess]);
  const shown = win.at(top.current, view.current);
  const last = useRef(shown);
  last.current = shown;
  const now = useRef(win);
  now.current = win;

  // Sizes from the observer, which has them already: reading them would lay the page out again.
  const sizes = useRef<ResizeObserver | null>(null);
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver((entries) => {
      let news = false;
      for (const e of entries) {
        const h = e.borderBoxSize?.[0]?.blockSize ?? e.contentRect.height;
        const i = (e.target as HTMLElement).dataset.block;
        if (i === undefined) {
          if (h > 0 && Math.abs(h - view.current) >= 1) (view.current = h), (news = true);
        } else if (e.target.isConnected && now.current.took(Number(i), h)) news = true;
      }
      if (news) again();
    });
    sizes.current = o;
    return () => o.disconnect();
  }, []);
  useLayoutEffect(() => {
    const o = sizes.current;
    const el = box.current;
    if (!o || !el) return;
    o.disconnect();
    o.observe(el);
    for (const b of el.children) if ((b as HTMLElement).dataset.block !== undefined) o.observe(b);
  }, [win, shown.from, shown.to]);

  const blocks: ReactNode[] = [];
  for (let b = shown.from; b < shown.to; b++) {
    const rows: ReactNode[] = [];
    for (let i = b * block; i < Math.min(items.length, (b + 1) * block); i++) rows.push(row(items[i], i));
    blocks.push(
      <div key={b} data-block={b}>
        {rows}
      </div>,
    );
  }
  return (
    <div
      ref={box}
      className={className}
      onScroll={(e) => {
        if (e.target !== e.currentTarget) return;
        top.current = e.currentTarget.scrollTop;
        const a = now.current.at(top.current, view.current);
        if (a.from !== last.current.from || a.to !== last.current.to) again();
      }}
    >
      {shown.before > 0 && <div style={{ height: shown.before }} />}
      {blocks}
      {shown.after > 0 && <div style={{ height: shown.after }} />}
    </div>
  );
}
