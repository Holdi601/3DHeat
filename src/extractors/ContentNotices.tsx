/**
 * New content, shown: the manager's notices ("New maps for <game>: 3. Extract
 * now?") with their buttons, in three places - a card over the 3D view when
 * something new turned up, a line beside the Library's replays (`ContentInbox`),
 * and the Extractors panel (`ContentWatchBar`, with the setting, and a badge
 * per extractor). The words and clicks are content.ts's; the looking is the
 * manager's.
 */

import { useEffect, useRef, useState } from 'react';
import { t, useLang, dateTime } from '../i18n';
import { useLibrary } from '../library/store';
import { useMapGet } from '../plugins/getMap';
import { useRaceStore } from '../state/raceStore';
import {
  actOn,
  asking,
  cancelExtract,
  checkNow,
  dismiss,
  findContent,
  news,
  noticeButton,
  noticesOf,
  noticeText,
  noticeWarning,
  pausedLine,
  pollMs,
  progressLine,
  refreshContent,
  setAutoExtract,
  skippedLines,
  useContent,
  workingLine,
  type Notice,
} from './content';
import './content.css';
import { CloseX } from '../ui/shell/wayBack';

let watchers = 0;
let timer: number | undefined;

function schedule() {
  window.clearTimeout(timer);
  if (watchers <= 0) return;
  timer = window.setTimeout(() => {
    void refreshContent().finally(schedule);
  }, pollMs(useContent.getState().state));
}

/** Keeps the state fresh while a part that shows it is on screen. */
export function useContentWatch() {
  useEffect(() => {
    watchers++;
    void findContent().then(schedule);
    return () => {
      watchers--;
      if (watchers <= 0) window.clearTimeout(timer);
    };
  }, []);
  const state = useContent((s) => s.state);
  const started = useContent((s) => s.started);
  // A button pressed: follow the extract closely.
  useEffect(() => {
    if (started.size) schedule();
  }, [started]);
  return state;
}

function NoticeRow({ n }: { n: Notice }) {
  const state = useContent((s) => s.state);
  const started = useContent((s) => s.started);
  const [pressed, setPressed] = useState(false);
  const tool = state?.tools.find((x) => x.id === n.tool);
  const busy = !!tool && (tool.extracting || tool.checking);
  const button = noticeButton(n);
  const warning = noticeWarning(n);
  // How far the tool's extract is, with a Cancel, on the notices that offer something.
  const progress = n.action ? progressLine(tool) : null;
  return (
    <li className={`cw-notice ${n.kind}${n.replaces ? ' replaces' : ''}`} data-notice={n.key}>
      <div className="cw-text">
        <span>{noticeText(n)}</span>
        {warning && <span className="cw-warn">{warning}</span>}
      </div>
      <div className="cw-buttons">
        {progress ? (
          <>
            <span className="cw-busy" role="status" data-progress={n.tool}>
              {progress}
            </span>
            <button type="button" className="small" onClick={() => void cancelExtract(n.tool)} data-usage="cmd:content.cancel">
              {t('content.button.cancel')}
            </button>
          </>
        ) : n.action && (busy || started.has(n.key)) ? (
          <span className="cw-busy">{tool?.checking && !tool.extracting ? t('content.checking') : t('content.extracting')}</span>
        ) : (
          button && (
            <button
              type="button"
              className={n.replaces ? 'small' : 'primary small'}
              disabled={pressed}
              onClick={() => {
                setPressed(true);
                void actOn(n).finally(() => setPressed(false));
              }}
              data-usage={`cmd:content.${n.kind}`}
            >
              {button}
            </button>
          )
        )}
        <button type="button" className="ghost small" onClick={() => void dismiss(n)} data-usage="cmd:content.notNow">
          {n.action ? t('content.button.notNow') : t('content.button.ok')}
        </button>
      </div>
    </li>
  );
}

/** The notices, the ones that ask first; `max` cuts the list ("and 2 more"). */
export function ContentNoticeList({ list, max }: { list: Notice[]; max?: number }) {
  const sorted = [...asking(list), ...list.filter((n) => !n.action)];
  const shown = max ? sorted.slice(0, max) : sorted;
  return (
    <ul className="cw-list">
      {shown.map((n) => (
        <NoticeRow key={n.key} n={n} />
      ))}
      {sorted.length > shown.length && <li className="cw-more">{t('content.more', { count: sorted.length - shown.length })}</li>}
    </ul>
  );
}

/** Over the 3D view: a small card when something new turned up (not while the Library is open: it shows them itself). */
export function ContentWatchHost() {
  useLang();
  const state = useContentWatch();
  const libraryOpen = useLibrary((s) => s.open);
  const [closed, setClosed] = useState<string>('');
  const list = news(state);
  const keyOfSet = list.map((n) => n.sig).join(',');
  // The map of the match on the screen has a line of its own over it.
  const told = useMapGet((s) => s.now?.step === 'getting');
  const onMatch = useRaceStore((s) => s.tab === 'heat' || s.tab === 'match');
  const working = told && onMatch ? null : workingLine(state);
  const hidden = !list.length || closed === keyOfSet;
  if (libraryOpen || (hidden && !working)) return null;
  // Nothing to ask, but something works in the background: one line says what.
  if (hidden)
    return (
      <div className="cw-host cw-working" role="status" data-content-working="">
        {working}
      </div>
    );
  return (
    <aside className="cw-host" aria-label={t('content.title')} data-usage-area="content">
      <header className="cw-head">
        <strong>{t('content.title')}</strong>
        <button type="button" className="ghost small cw-close" onClick={() => setClosed(keyOfSet)} aria-label={t('content.button.close')} title={t('content.button.close')}>
          ×
        </button>
      </header>
      <ContentNoticeList list={list} max={3} />
      {working && (
        <div className="hint" role="status" data-content-working="">
          {working}
        </div>
      )}
    </aside>
  );
}

/** The Library's status line: beside the replays not converted yet, what is new for the games. */
export function ContentInbox() {
  useLang();
  const state = useContentWatch();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const list = news(state);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  useEffect(() => {
    if (!list.length) setOpen(false);
  }, [list.length]);
  if (!list.length) return null;
  return (
    <span className="cw-inbox" ref={box}>
      <button type="button" className="lib-link" aria-expanded={open} onClick={() => setOpen(!open)} data-usage="cmd:content.inbox">
        {t('content.inbox', { count: list.length })}
      </button>
      {open && (
        <div className="cw-pop" role="dialog" aria-label={t('content.title')}>
          <CloseX way="content" onClose={() => setOpen(false)} />
          <ContentNoticeList list={list} />
        </div>
      )}
    </span>
  );
}

/** The Extractors panel: the setting, "look now", when it looked last, and the notices. */
export function ContentWatchBar() {
  useLang();
  const state = useContentWatch();
  const error = useContent((s) => s.error);
  const [want, setWant] = useState<boolean | null>(null);
  // Nothing installed that could look: nothing to say yet.
  if (!state?.tools.length) return null;
  const skipped = skippedLines(state);
  const now = workingLine(state) ?? pausedLine(state);
  const when = state.lastRound ? dateTime(state.lastRound * 1000) : null;
  return (
    <section className="cw-bar" aria-label={t('content.title')}>
      <div className="cw-bar-row">
        <label className="ext-auto" title={t('content.autoTitle', { hours: state.everyHours })}>
          <input
            type="checkbox"
            checked={want ?? state.autoExtractNew}
            onChange={(e) => {
              setWant(e.target.checked);
              void setAutoExtract(e.target.checked).finally(() => setWant(null));
            }}
          />
          {t('content.auto')}
        </label>
        <button type="button" className="small" disabled={state.checking} onClick={() => void checkNow()} data-usage="cmd:content.checkNow">
          {state.checking ? t('content.checking') : t('content.checkNow')}
        </button>
      </div>
      <div className="hint">{when ? t('content.last', { when, hours: state.everyHours }) : t('content.never', { hours: state.everyHours })}</div>
      {now && (
        <div className="hint" role="status">
          {now}
        </div>
      )}
      {skipped.map((s) => (
        <div key={s} className="hint">
          {s}
        </div>
      ))}
      {error && <div className="cw-warn">{error}</div>}
      {state.notices.length > 0 && <ContentNoticeList list={state.notices} />}
    </section>
  );
}

/** On an extractor's card: how many new things it found that wait for the user. */
export function NewContentBadge({ id }: { id: string }) {
  const state = useContent((s) => s.state);
  const n = asking(noticesOf(state, id)).length;
  if (!n) return null;
  return (
    <span className="ext-chip accent cw-badge" data-new-content={id}>
      {t('content.badge', { count: n })}
    </span>
  );
}
