/**
 * The shell's shared pieces drawn from the design tokens: a toast (a short
 * message that goes by itself), a dialog, and a confirm that asks in the
 * viewer's own dialog rather than the browser's. Each host is mounted once,
 * in App.
 */

import { useEffect, useRef, type ReactNode } from 'react';
import { create } from 'zustand';
import { t } from '../../i18n';
import { noteError } from '../../usage/hooks';
import { CloseX } from './wayBack';

// ---------------------------------------------------------------- toast

interface Toast {
  id: number;
  text: string;
  /** `bad`: something failed (it goes into the problem reports). `warn`: it did not happen, and the words say what to do or why not. */
  kind: 'info' | 'good' | 'bad' | 'warn';
  /** A value said again and again (a key held): the newer replaces the older in place. */
  tag?: string;
  /** A button on it: what may be done with what it says. */
  action?: { label: string; run: () => void };
}

export const useToasts = create<{ list: Toast[] }>(() => ({ list: [] }));
let nextId = 1;
const tagTimers = new Map<string, number>();

/** Told of every failure said to the user (the crash reports, `crash/capture.ts`). */
let badWatcher: ((text: string) => void) | null = null;
/** "Tell us more" on a failure without a button of its own (`reports/store.ts`): the report's form, with its words. */
let tellMore: ((text: string) => void) | null = null;
export function watchBadToasts(fn: ((text: string) => void) | null, tell: ((text: string) => void) | null = null): void {
  badWatcher = fn;
  tellMore = tell;
}

/**
 * Windows open now (`Dialog`). While one is, news ("info", "good") waits and is said once the last one closes, so
 * no toast lies behind or over a window (DESIGN.md RA-29); what failed or did not happen is said at once.
 */
let windowsOpen = 0;
const held: Array<() => void> = [];

/** A window opened or closed: the news that waited for it is said once none is left. */
export function windowOpened(open: boolean): void {
  windowsOpen = Math.max(0, windowsOpen + (open ? 1 : -1));
  if (windowsOpen === 0) for (const say of held.splice(0)) say();
}

/** Says `text` for a moment at the bottom of the view; with a `tag`, in place of the last one with it. */
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 2200, tag?: string, action?: Toast['action']): void {
  if (windowsOpen > 0 && (kind === 'info' || kind === 'good')) {
    if (held.length < 8) held.push(() => toast(text, kind, ms, tag, action));
    return;
  }
  // A failure said to the user: the usage statistics blame what was used just before (never the words).
  if (kind === 'bad') {
    noteError('error', 'err:toast');
    badWatcher?.(text);
    if (!action && tellMore) {
      const tell = tellMore;
      action = { label: t('reports.tellMore'), run: () => tell(text) };
      // Time to read it and reach the button.
      ms = Math.max(ms, 6000);
    }
  }
  if (tag) {
    const at = useToasts.getState().list.find((x) => x.tag === tag);
    const id = at?.id ?? nextId++;
    useToasts.setState((s) => (at ? { list: s.list.map((x) => (x.id === id ? { ...x, text, kind, action } : x)) } : { list: [...s.list.slice(-2), { id, text, kind, tag, action }] }));
    clearTimeout(tagTimers.get(tag));
    tagTimers.set(tag, window.setTimeout(() => (tagTimers.delete(tag), useToasts.setState((s) => ({ list: s.list.filter((x) => x.id !== id) }))), ms));
    return;
  }
  const id = nextId++;
  useToasts.setState((s) => ({ list: [...s.list.slice(-2), { id, text, kind, action }] }));
  window.setTimeout(() => useToasts.setState((s) => ({ list: s.list.filter((x) => x.id !== id) })), ms);
}

/** What the toasts say now (tests). */
export function toastTexts(): string[] {
  return useToasts.getState().list.map((x) => x.text);
}

export function ToastHost() {
  const list = useToasts((s) => s.list);
  if (!list.length) return null;
  return (
    <div className="toast-host" role="status" aria-live="polite">
      {list.map((x) => (
        <div key={x.id} className={`toast ${x.kind}`}>
          {x.text}
          {x.action && (
            <button type="button" className="link" data-usage="toast:action" onClick={() => (x.action!.run(), useToasts.setState((s) => ({ list: s.list.filter((y) => y.id !== x.id) })))}>
              {x.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- dialog

/**
 * A modal dialog: the page behind dimmed, the focus moved in and kept there,
 * `Esc` and the close button and a click outside all close it.
 */
export function Dialog({
  title,
  onClose,
  unsaved,
  children,
  className,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  wide?: boolean;
  /** Whether something typed in it would be lost: closing then asks first. */
  unsaved?: () => boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Where the focus was before the dialog: taken at the first render, as a
  // field's `autoFocus` moves it in before any effect runs.
  const before = useRef(typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null);
  useEffect(() => {
    // A field that took the focus itself (`autoFocus`) keeps it. Else the
    // first field to type in, then the first control - never the close button
    // in the head: the note editor put the focus there, and the note typed
    // next went to the view's shortcuts instead.
    const el = box.current;
    if (el && !el.contains(document.activeElement)) {
      const first =
        el.querySelector<HTMLElement>('[autofocus], [data-autofocus]') ??
        el.querySelector<HTMLElement>('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]), textarea') ??
        el.querySelector<HTMLElement>('.dialog-head ~ * :is(input, select, button, [tabindex="0"])') ??
        el.querySelector<HTMLElement>('input, button, [tabindex="0"]');
      first?.focus();
    }
    const back = before.current;
    windowOpened(true);
    return () => (windowOpened(false), back?.focus?.({ preventScroll: true }));
  }, []);
  // What was typed goes only after a yes.
  const close = () => {
    if (!unsaved?.()) return onClose();
    void confirmDialog(t('shell.unsaved'), t('shell.unsaved.close')).then((yes) => yes && onClose());
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab' && box.current) {
      // The focus stays inside.
      const all = [...box.current.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex="0"]')].filter(
        (el) => !el.hasAttribute('disabled'),
      );
      if (!all.length) return;
      const i = all.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? all.length - 1 : i - 1) : i === all.length - 1 ? 0 : i + 1;
      e.preventDefault();
      all[next].focus();
    }
  };
  return (
    <div className="dialog-scrim" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={box}
        className={`dialog${wide ? ' wide' : ''}${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={onKey}
      >
        <div className="dialog-head">
          <h2>{title}</h2>
          <CloseX way="dialog" onClose={close} />
        </div>
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- confirm

interface Ask {
  text: string;
  ok: string;
  /** The question itself as the window's title ("Delete this report?"); "Please confirm" without (DESIGN.md RA-29). */
  title?: string;
  resolve: (v: boolean) => void;
}

const useAsk = create<{ ask: Ask | null }>(() => ({ ask: null }));

/** Asks a yes/no question in the viewer's dialog; resolves true for yes. */
export function confirmDialog(text: string, ok?: string, title?: string): Promise<boolean> {
  return new Promise((resolve) => {
    useAsk.getState().ask?.resolve(false);
    useAsk.setState({ ask: { text, ok: ok ?? t('shell.confirm.ok'), title, resolve } });
  });
}

/** Answers the question being asked, if any (a test, or a key that stands for a button); true when there was one. */
export function answerConfirm(yes: boolean): boolean {
  const ask = useAsk.getState().ask;
  if (!ask) return false;
  useAsk.setState({ ask: null });
  ask.resolve(yes);
  return true;
}

export function ConfirmHost() {
  const ask = useAsk((s) => s.ask);
  if (!ask) return null;
  const done = (v: boolean) => {
    useAsk.setState({ ask: null });
    ask.resolve(v);
  };
  return (
    <Dialog title={ask.title ?? t('shell.confirm.title')} onClose={() => done(false)} className="confirm">
      <p className="confirm-text">{ask.text}</p>
      <div className="dialog-actions">
        <button type="button" onClick={() => done(false)}>
          {t('shell.confirm.cancel')}
        </button>
        <button type="button" className="primary" autoFocus onClick={() => done(true)}>
          {ask.ok}
        </button>
      </div>
    </Dialog>
  );
}
