/**
 * Ask: a question in the user's own words, answered by using 3DHeat
 * (docs/assistant.md). The steps come first, one a line - a click goes to what
 * it made, its arrow takes it back - then the answer, then what the user can
 * start. `AskBody` is the page's content, `AskWindow` the same in a window
 * over the view. Off until the user switches the AI on; the first question to
 * a service shows what it sends and waits for a yes.
 */

import { Fragment, useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import {
  agreeAndSend,
  ask,
  dontSend,
  goToStep,
  newTalk,
  openStep,
  runner,
  sentSoFar,
  setAskEngine,
  stepsOf,
  stop,
  take,
  undoExchange,
  undoLast,
  useAssistant,
  type Exchange,
} from '../../assistant/store';
import { ideasSteps, NO_IDEAS, RACE_IDEAS, type Idea } from '../../assistant/ideas';
import { inFrames } from '../../data/slices';
import { linesOf, type Cite } from '../../assistant/numbers';
import { didChange, type Step } from '../../commands/runner';
import { int, t, useLang } from '../../i18n';
import { aiReady, useAi } from '../../insights/ai/settings';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { useEngine } from '../EngineContext';
import { AiSettingsDialog, OpenLine } from '../insights/AiSettings';
import { columnLabel } from '../panels/FilterPanel';
import { Icon } from '../shell/Icon';
import { hit } from '../shell/shortcuts';
import { CloseX } from '../shell/wayBack';
import { isTextEntry } from '../viewKeys';
import { askErrorText, countedText, countText, lineText, measureText, offerText, refusalText, shownKeys, STEP_ICON, stepText } from './stepText';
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
  const ready = useAi(aiReady);
  const [setup, setSetup] = useState(false);
  // Asked before there was anybody to ask: it goes out - or to the user's yes - once connected.
  const [held, setHeld] = useState<string | null>(null);
  const model = useAi((s) => s.model);
  const baseUrl = useAi((s) => s.baseUrl);
  const names = useAi((s) => s.names);
  const rows = useStore((s) => !!s.dataset);
  const data = useRaceStore((s) => s.laps.length > 0) || rows;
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

  const can = on && ready;
  useEffect(() => {
    if (!can || setup || held === null) return;
    ask(held);
    setHeld(null);
  }, [can, setup, held]);

  // In place of the page, whole: switching it on half way through leaves it open.
  if (setup)
    return (
      <div className="ask">
        <AiSettingsDialog
          inline
          question={held ?? undefined}
          onClose={() => {
            setSetup(false);
            if (!aiReady(useAi.getState()) || !useAi.getState().enabled) setHeld(null);
          }}
        />
      </div>
    );
  if (!can)
    return (
      <div className="ask">
        <p>{t('assistant.start')}</p>
        <Ideas
          onPick={(q) => {
            setHeld(q);
            setSetup(true);
          }}
        />
        <button type="button" className="primary ask-setup" onClick={() => setSetup(true)}>
          {t('insights.ai.connect.title')}
        </button>
        <p className="hint">{t('assistant.startSent')}</p>
      </div>
    );
  return (
    <div className="ask" ref={root}>
      {!list.length && !waiting && (
        <>
          <p className="hint">{t(data ? 'assistant.intro' : 'assistant.noData')}</p>
          {data && <Ideas onPick={ask} />}
        </>
      )}
      <div className="ask-list" aria-live="polite">
        {list.map((x) => (
          <One key={x.id} x={x} busy={busy === x.id} />
        ))}
        {waiting && (
          <div className="ask-waiting">
            <p className="ask-q">{waiting.question}</p>
            <p>{t('assistant.firstTo', { host: hostOf(baseUrl) })}</p>
            <OpenLine url={baseUrl} />
            <p>{t('assistant.firstWhat')}</p>
            <p>{t(names ? 'insights.ai.connect.neverNames' : 'insights.ai.connect.never')}</p>
            <details>
              <summary>{t('assistant.firstRaw')}</summary>
              <pre tabIndex={0}>{waiting.text}</pre>
            </details>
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

/** What it can answer, as questions that ask themselves. */
function Ideas({ onPick }: { onPick: (q: string) => void }) {
  const ds = useStore((s) => s.dataset);
  const race = useRaceStore((s) => s.laps.length > 1 && (s.tab === 'race' || !ds));
  const [found, setFound] = useState<{ of: Dataset; list: readonly Idea[] } | null>(null);
  useEffect(() => {
    if (!ds || race) return;
    let gone = false;
    void inFrames(ideasSteps(ds), true).then(
      (list) => gone || setFound({ of: ds, list }),
      // No memory for it: no questions are offered.
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [ds, race]);
  const list = race ? RACE_IDEAS : ds && found?.of === ds ? found.list : NO_IDEAS;
  return (
    <div className="ask-ideas">
      {list.map(({ key, column }) => {
        const q = t(`assistant.idea.${key}`, column ? { column: columnLabel(column) } : undefined);
        return (
          <button key={key} type="button" onClick={() => onPick(q)}>
            {q}
          </button>
        );
      })}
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
          {x.writing || <Waiting since={x.waitingSince} working={x.steps.length > 0} />}
        </p>
      )}
      {!busy && x.text && <p className="ask-text">{x.parts.map((p, i) => (p.cite ? <FromStep key={i} text={p.text} cite={p.cite} /> : p.text))}</p>}
      {!busy &&
        x.whose.map((w, i) => (
          <p key={i} className="ask-err">
            {t('assistant.whose', { number: w.text, label: w.label })}
          </p>
        ))}
      {x.left > 0 && <p className="hint">{t('assistant.leftOut', { n: x.left })}</p>}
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

/** What the model is doing, and how long nothing has come: a server at home may answer others first. */
function Waiting({ since, working }: { since: number | null; working: boolean }) {
  const [, tick] = useState(0);
  const baseUrl = useAi((s) => s.baseUrl);
  useEffect(() => {
    if (since === null) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [since]);
  const s = since === null ? 0 : Math.floor((Date.now() - since) / 1000);
  return <span className="hint">{s >= 5 ? t('assistant.waiting', { host: hostOf(baseUrl), s: int(s) }) : t(working ? 'assistant.working' : 'assistant.thinking')}</span>;
}

/** A number of the answer: says what was counted, and opens the step it was counted in at its line. */
function FromStep({ text, cite }: { text: string; cite: Cite }) {
  const step = cite.from[0].step;
  const go = () => {
    const from = cite.from.filter((s) => s.step === step);
    openStep(step, from.map((s) => s.row), from.map((s) => s.key));
    requestAnimationFrame(() => document.querySelector(`[data-ask-step="${step}"]`)?.scrollIntoView({ block: 'nearest' }));
  };
  return (
    <button type="button" className={`ask-number${cite.whose ? ' other' : ''}`} title={cite.from.map(countedText).join('\n')} onClick={go}>
      {text}
    </button>
  );
}

/** What a step counted, line by line; the lines a number of the answer is from are marked. */
function CountedLines({ s, rows, cited }: { s: Step; rows: number[]; cited: string[] }) {
  const lines = linesOf(s.done.result);
  const all = shownKeys(lines, s.done.values?.column, cited);
  // What a line says in words beside its figures has a row of its own: as a column it leaves them no room.
  const words = all.length > 3 && all.includes('text');
  const keys = words ? all.filter((k) => k !== 'text') : all;
  return (
    <div className="ask-counted">
      <table>
        <thead>
          <tr>
            {keys.map((k) => (
              <th key={k}>{measureText(k)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <Fragment key={i}>
              <tr className={rows.includes(i) ? 'on' : undefined}>
                {keys.map((k) => (
                  <td key={k}>{k === 'label' && typeof l[k] === 'string' ? lineText(l[k], s.done.values?.column) : typeof l[k] === 'number' ? countText(k, l[k]) : String(l[k] ?? '')}</td>
                ))}
              </tr>
              {words && !!l.text && (
                <tr className="ask-counted-words">
                  <td colSpan={keys.length}>{String(l.text)}</td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StepLine({ s }: { s: Step }) {
  const text = stepText(s);
  const opened = useAssistant((x) => (x.opened?.step === s.id ? x.opened : null));
  const counted = linesOf(s.done.result).length > 0;
  // A count changes nothing: there is nothing to take back.
  const reads = !didChange(s);
  return (
    <li className={`ask-step${s.undone ? ' undone' : ''}`} data-ask-step={s.id}>
      <button
        type="button"
        className="ask-step-go"
        disabled={s.undone || (reads && !counted)}
        aria-expanded={counted ? !!opened : undefined}
        title={s.undone ? undefined : counted ? t('assistant.counted') : reads ? undefined : t('assistant.goTo')}
        onClick={() => (counted ? openStep(s.id) : void goToStep(s))}
      >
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
      {opened && counted && <CountedLines s={s} rows={opened.rows} cited={opened.keys} />}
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
