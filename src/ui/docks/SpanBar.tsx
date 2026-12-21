/**
 * A span of time on the time bar: a stretch with a handle at each end. Marked
 * by "Span" beside the other ways of showing the time, or at once by dragging
 * over the bar with Shift held. While a handle moves only the bar is drawn
 * anew; the heat is asked for a few times a second and once at the end.
 */

import { useEffect, useRef, type PointerEvent as Press } from 'react';
import { t } from '../../i18n';
import { useStore } from '../../state/store';
import { spanBetween, spanOf, type TimeSpan } from '../../state/timeSpan';

/** Half the slider's thumb: its track's ends lie that far inside it (as ReplayMarks draws). */
const THUMB = 7;
/** A new heat at most this often while a handle moves, ms. */
const EVERY = 90;

export const setSpan = (span: TimeSpan) => useStore.getState().patchTimeline({ mode: 'play', window: 'fixed', span });
/** Back to the time up to now. */
export const endSpan = () => useStore.getState().patchTimeline({ mode: 'play', window: 'cumulative', span: null });

/** "03:30": the minutes and seconds of a time of the bar; an hour and more has its hours too. */
export function minutes(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const pad = (v: number) => String(v).padStart(2, '0');
  const m = Math.floor(s / 60);
  return m < 60 ? `${pad(m)}:${pad(s % 60)}` : `${Math.floor(m / 60)}:${pad(m % 60)}:${pad(s % 60)}`;
}

export const spanText = (s: TimeSpan, range: readonly number[]) => t('docks.time.spanText', { from: minutes(s[0] - range[0]), to: minutes(s[1] - range[0]) });

export function SpanBar({ range }: { range: readonly number[] }) {
  const span = useStore((s) => spanOf(s.timeline));
  const box = useRef<HTMLDivElement>(null);
  const drawn = useRef<TimeSpan | null>(null);
  const drag = useRef<{ stop: () => void } | null>(null);
  const len = Math.max(1e-9, range[1] - range[0]);

  const draw = (s: TimeSpan | null) => {
    drawn.current = s;
    const el = box.current;
    if (!el) return;
    el.hidden = !s;
    if (!s) return;
    el.style.setProperty('--from', String((s[0] - range[0]) / len));
    el.style.setProperty('--to', String((s[1] - range[0]) / len));
  };
  // Only while no handle is held: a drag draws ahead of the store.
  useEffect(() => {
    if (!drag.current) draw(span);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [span, range[0], range[1]]);
  useEffect(() => () => drag.current?.stop(), []);

  /** From `fixed`, the end that stays, to wherever the pointer goes; over the other end the two change places. */
  const follow = (bar: HTMLElement, fixed: number, id: number) => {
    drag.current?.stop();
    const at = (x: number) => {
      const r = bar.getBoundingClientRect();
      return range[0] + Math.max(0, Math.min(1, (x - r.left - THUMB) / Math.max(1, r.width - 2 * THUMB))) * len;
    };
    let sent = 0;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      const s = spanBetween(fixed, at(e.clientX), range);
      draw(s);
      if (e.timeStamp - sent < EVERY) return;
      sent = e.timeStamp;
      setSpan(s);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('blur', stop);
      drag.current = null;
      if (drawn.current) setSpan(drawn.current);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId === id) stop();
    };
    drag.current = { stop };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    // Let go of outside the window it is never told.
    window.addEventListener('blur', stop);
  };

  // Shift and a drag anywhere on the bar: a new one from there.
  useEffect(() => {
    const bar = box.current?.parentElement;
    if (!bar) return;
    const down = (e: PointerEvent) => {
      if (!e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const r = bar.getBoundingClientRect();
      const from = range[0] + Math.max(0, Math.min(1, (e.clientX - r.left - THUMB) / Math.max(1, r.width - 2 * THUMB))) * len;
      draw(spanBetween(from, from, range));
      follow(bar, from, e.pointerId);
    };
    // The slider would take the press for a jump of the playhead: `mousedown` is what moves it.
    const still = (e: MouseEvent) => e.shiftKey && e.button === 0 && e.preventDefault();
    // The stretch itself lets the presses through to the slider under it.
    const twice = (e: MouseEvent) => {
      const s = drawn.current;
      const el = box.current;
      if (!s || !el || el.hidden) return;
      const r = el.getBoundingClientRect();
      if (e.clientX >= r.left - 8 && e.clientX <= r.right + 8) endSpan();
    };
    bar.addEventListener('dblclick', twice);
    bar.addEventListener('pointerdown', down, true);
    bar.addEventListener('mousedown', still, true);
    return () => {
      bar.removeEventListener('dblclick', twice);
      bar.removeEventListener('pointerdown', down, true);
      bar.removeEventListener('mousedown', still, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range[0], range[1]]);

  const grab = (end: 0 | 1) => (e: Press<HTMLButtonElement>) => {
    const s = drawn.current;
    const bar = box.current?.parentElement;
    if (!s || !bar || e.button !== 0 || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    follow(bar, s[end ? 0 : 1], e.pointerId);
  };
  const nudge = (end: 0 | 1) => (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const s = drawn.current;
    if (!step || !s) return;
    e.preventDefault();
    e.stopPropagation();
    setSpan(spanBetween(s[end ? 0 : 1], s[end] + (step * len) / 200, range));
  };
  return (
    <div className="dock-span" ref={box} hidden={!span} data-testid="span">
      <button type="button" className="from" aria-label={t('docks.time.spanFrom')} title={`${t('docks.time.spanFrom')}. ${t('docks.time.spanBar')}`} data-testid="span-from" onPointerDown={grab(0)} onKeyDown={nudge(0)} />
      <button type="button" className="to" aria-label={t('docks.time.spanTo')} title={`${t('docks.time.spanTo')}. ${t('docks.time.spanBar')}`} data-testid="span-to" onPointerDown={grab(1)} onKeyDown={nudge(1)} />
    </div>
  );
}
