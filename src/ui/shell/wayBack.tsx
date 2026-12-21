/**
 * The way back, the same everywhere (docs/ui-guide.md, "The way back"): a
 * window, a panel or a pop-up shows an X at its top right, and `Esc` closes
 * what was opened last, one step at a time. `CloseX` is both: the button, and
 * while it is on the page the panel's place in the row `Esc` works through
 * (ui/shell/keys.ts), wherever the focus is.
 *
 * What has no X of its own - a menu, a page with a labelled button - takes
 * its place in the row with `useWayBack`.
 */

import { useEffect, useRef } from 'react';
import { t } from '../../i18n';
import { Icon } from './Icon';

interface Way {
  id: string;
  close: () => void;
  /** Beside the view rather than over it: a tool in hand is put down before it closes. */
  beside: boolean;
}

const ways: Way[] = [];

/** Puts something at the end of the row; the returned function takes it out again. */
export function addWay(id: string, close: () => void, beside = false): () => void {
  const way: Way = { id, close, beside };
  ways.push(way);
  return () => {
    const i = ways.indexOf(way);
    if (i >= 0) ways.splice(i, 1);
  };
}

/** What `Esc` would close now; null when nothing is open. */
export function lastWay(): { id: string; beside: boolean } | null {
  return ways[ways.length - 1] ?? null;
}

/** Closes what was opened last; its id, or null when nothing is open. */
export function stepBack(): string | null {
  const way = ways[ways.length - 1];
  if (!way) return null;
  way.close();
  return way.id;
}

/** `Esc` closes this while `on`: for a menu, or a page whose way back is a labelled button. */
export function useWayBack(id: string, close: () => void, on = true, beside = false): void {
  const last = useRef(close);
  useEffect(() => {
    last.current = close;
  });
  useEffect(() => (on ? addWay(id, () => last.current(), beside) : undefined), [id, on, beside]);
}

/**
 * The X at the top right of a window, a panel or a pop-up; `Esc` does the same.
 * `onEsc`: a smaller step first (a selection inside), when there is one.
 */
export function CloseX({ way, onClose, onEsc, beside, title, className }: { way: string; onClose: () => void; onEsc?: () => void; beside?: boolean; title?: string; className?: string }) {
  useWayBack(way, onEsc ?? onClose, true, beside);
  const text = title ?? t('shell.close');
  return (
    <button type="button" className={`ghost icon-btn way-x${className ? ` ${className}` : ''}`} data-way={way} aria-label={text} title={`${text} (Esc)`} onClick={onClose}>
      <Icon name="close" />
    </button>
  );
}
