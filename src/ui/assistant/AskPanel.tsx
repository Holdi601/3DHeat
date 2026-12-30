/**
 * Ask: a question in the user's own words, answered by using 3DHeat
 * (docs/assistant.md). The steps come first, one a line - a click goes to what
 * it made, its arrow takes it back - then the answer, then what the user can
 * start. `AskBody` is the page's content, `AskWindow` the same in a window
 * over the view. Off until the user switches the AI on; the first question to
 * a service shows what it sends and waits for a yes.
 */

import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { agreeAndSend, ask, dontSend, goToStep, newTalk, runner, sentSoFar, setAskEngine, stepsOf, stop, take, undoExchange, undoLast, useAssistant, type Exchange } from '../../assistant/store';
import type { Step } from '../../commands/runner';
import { int, t, useLang } from '../../i18n';
import { PRESETS } from '../../insights/ai/provider';
import { useAi } from '../../insights/ai/settings';
import { useStore } from '../../state/store';
import { useEngine } from '../EngineContext';
import { AiSettingsDialog } from '../insights/AiSettings';
import { Icon } from '../shell/Icon';
import { hit } from '../shell/shortcuts';
import { CloseX } from '../shell/wayBack';
import { isTextEntry } from '../viewKeys';
import { askErrorText, offerText, refusalText, STEP_ICON, stepText } from './stepText';
import './assistant.css';
import { showAsk } from '../docks/askPlace';
import { useShell } from '../shell/shellStore';

export const useAskWindow = create<{ open: boolean }>(() => ({ open: false }));
/** Ask: in the docks the rail's entry, in the page's place (`docks/askPlace.ts`); in the classic layout its window. */
export const openAsk = (): void => (useShell.getState().layout === 'docks' ? showAsk(true) : useAskWindow.setState({ open: true }));

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export function AskWindow() {
  useLang();
  const open = useAskWindow((s) => s.open);
  const docks = useShell((s) => s.layout === 'docks');
  if (!open || docks) return null;
  const close = () => useAskWindow.setState({ open: false });
  return (
    <section className="ask-window" role="dialog" aria-label={t('assistant.title')}>
      <header>
        <b>{t('assistant.title')}</b>
        <CloseX way="ask" beside onClose={close} />
      </header>
      <AskBody />
    </section>
  );
}

export function AskBody() {
  useLang();
  const engine = useEngine();
  const on = useAi((s) => s.enabled);
  const ready = useAi((s) => !!s.baseUrl.trim() && !!s.model.trim() && (!!s.key || s.kept || !PRESETS.find((p) => p.id === s.preset)?.key));
  const [setup, setSetup] = useState(false);
  const model = useAi((s) => s.model);
  const baseUrl = useAi((s) => s.baseUrl);
  const names = useAi((s) => s.names);
  const data = useStore((s) => !!s.dataset);
  const { list, busy, waiting } = useAssistant();
  useAssistant((s) => s.rev);
  const root = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const last = list[list.length - 1];

  useEffect(() => setAskEngine(engine), [engine]);
  // Ctrl+Z takes the last step back while the focus is in here; with words in the box it is the box's own.
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const at = document.activeElement;
      if (!hit('askUndo', ev) || !root.current?.contains(at) || (isTextEntry(ev.target) && (at as HTMLTextAreaElement).value) || !undoLast()) return;
      ev.preventDefault();
      ev.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  // The newest line stays in sight as steps and words arrive.
  useEffect(() => void end.current?.scrollIntoView({ block: 'nearest' }), [list.length, last?.steps.length, last?.writing, last?.text, waiting]);

  // In place of the page, whole: switching it on half way through leaves it open.
  if (setup)
    return (
      <div className="ask">
        <AiSettingsDialog inline onClose={() => setSetup(false)} />
      </div>
    );
  if (!on || !ready)
    return (
      <div className="ask">
        <p>{t(on ? 'assistant.notSet' : 'assistant.off')}</p>
        <p className="hint">{t('assistant.offWhat')}</p>
        <button type="button" className="primary ask-setup" onClick={() => setSetup(true)}>
          {t('assistant.setUp')}
        </button>
      </div>
    );
  return (
    <div className="ask" ref={root}>
      {!list.length && !waiting && (
        <>
          <p className="hint">{t(data ? 'assistant.intro' : 'assistant.noData')}</p>
          {data && (
            <div className="ask-ideas">
              {['where', 'sides', 'standouts'].map((k) => (
                <button key={k} type="button" onClick={() => ask(t(`assistant.idea.${k}`))}>
                  {t(`assistant.idea.${k}`)}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      <div className="ask-list" aria-live="polite">
        {list.map((x) => (
          <One key={x.id} x={x} busy={busy === x.id} />
        ))}
        {waiting && (
          <div className="ask-waiting">
            <p className="ask-q">{waiting.question}</p>
            <p>{t('assistant.first', { host: hostOf(baseUrl), model })}</p>
            <pre tabIndex={0}>{waiting.text}</pre>
            <p className="hint">{t(names ? 'assistant.firstNames' : 'assistant.firstNoNames')}</p>
            <div className="ask-row">
              <button type="button" className="primary" onClick={agreeAndSend}>
                {t('assistant.send')}
              </button>
              <button type="button" onClick={dontSend}>
                {t('assistant.dontSend')}
              </button>
            </div>
          </div>
        )}
        <div ref={end} />
      </div>
      {!waiting && <Field busy={busy !== null} data={data} />}
      <div className="ask-foot">
        <span className="hint">{t('assistant.service', { model, host: hostOf(baseUrl) })}</span>
        <button type="button" onClick={() => setSetup(true)}>
          {t('insights.ai.settings')}
        </button>
        {list.length > 0 && busy === null && (
          <button type="button" onClick={newTalk} title={t('assistant.newTitle')}>
            {t('assistant.new')}
          </button>
        )}
      </div>
      {list.length > 0 && <Sent key={`${list.length}|${last?.steps.length}|${busy}`} />}
    </div>
  );
}

function Field({ busy, data }: { busy: boolean; data: boolean }) {
  const [q, setQ] = useState('');
  const go = () => {
    if (ask(q)) setQ('');
  };
  return (
    <form
      className="ask-field"
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      <textarea
        rows={2}
        value={q}
        maxLength={2000}
        disabled={!data}
        placeholder={t('assistant.placeholder')}
        aria-label={t('assistant.placeholder')}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          go();
        }}
      />
      {busy ? (
        <button type="button" onClick={stop}>
          {t('assistant.stop')}
        </button>
      ) : (
        <button type="submit" className="primary" disabled={!q.trim() || !data}>
          {t('assistant.ask')}
        </button>
      )}
    </form>
  );
}

function One({ x, busy }: { x: Exchange; busy: boolean }) {
  const back = stepsOf(x);
  return (
    <article className="ask-one">
      <p className="ask-q">{x.question}</p>
      {x.steps.length > 0 && (
        <ol className="ask-steps">
          {x.steps.map((s) => (
            <StepLine key={s.id} s={s} />
          ))}
        </ol>
      )}
      {busy && (
        <p className="ask-text" aria-busy="true">
          {x.writing || <span className="hint">{t(x.steps.length ? 'assistant.working' : 'assistant.thinking')}</span>}
        </p>
      )}
      {!busy && x.text && <p className="ask-text">{x.text}</p>}
      {x.left > 0 && <p className="hint">{t('assistant.left', { n: int(x.left) })}</p>}
      {x.cut && <p className="hint">{t('assistant.cut')}</p>}
      {x.stopped && <p className="hint">{t('assistant.stopped')}</p>}
      {x.error !== null && (
        <p className="ask-err" role="alert">
          {askErrorText(x.error)}
        </p>
      )}
      {x.offers.length > 0 && (
        <div className="ask-offers">
          <span className="hint">{t('assistant.canAlso')}</span>
          {x.offers.map((o) =>
            o.done ? (
              <StepLine key={o.id} s={o.done} />
            ) : (
              <span key={o.id}>
                <button type="button" disabled={o.busy} onClick={() => void take(x.id, o.id)}>
                  {offerText(o)}
                </button>
                {o.error && <span className="ask-err"> {refusalText(o.error)}</span>}
              </span>
            ),
          )}
        </div>
      )}
      {!busy && back.length > 1 && (
        <button type="button" className="ask-undo-all" onClick={() => void undoExchange(x)}>
          <Icon name="undo" size={14} /> {t('assistant.undoAll', { n: int(back.length) })}
        </button>
      )}
    </article>
  );
}

function StepLine({ s }: { s: Step }) {
  const text = stepText(s);
  // A count changes nothing: there is nothing to take back.
  const reads = !Object.keys(s.before).length && !s.made.length;
  return (
    <li className={`ask-step${s.undone ? ' undone' : ''}`}>
      <button type="button" className="ask-step-go" disabled={s.undone || reads} title={reads || s.undone ? undefined : t('assistant.goTo')} onClick={() => void goToStep(s)}>
        <Icon name={STEP_ICON[s.name] ?? 'enter'} size={14} />
        <span>{text}</span>
      </button>
      {s.undone ? (
        <span className="hint">{t(s.kept ? 'assistant.kept' : 'assistant.undone')}</span>
      ) : (
        !reads && (
          <button type="button" className="ghost icon-btn" title={t('assistant.undo')} aria-label={`${t('assistant.undo')}: ${text}`} onClick={() => void runner.undo(s.id)}>
            <Icon name="undo" size={14} />
          </button>
        )
      )}
    </li>
  );
}

/** What went out, word for word; read only when it is opened. */
function Sent() {
  const [open, setOpen] = useState(false);
  return (
    <details className="ask-sent" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t('assistant.sent')}</summary>
      {open && <pre tabIndex={0}>{sentSoFar() || t('assistant.sentNone')}</pre>}
    </details>
  );
}
