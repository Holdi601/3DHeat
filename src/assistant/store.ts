/**
 * The assistant on the page (docs/assistant.md): the questions asked and what
 * came of them, kept outside the panel so an answer goes on while the user
 * looks elsewhere.
 *
 * Nothing goes out before the user has seen what a question sends and said
 * yes to that service (`waiting`); the yes is kept for the service, and asked
 * again when names are allowed later or another service is set.
 */

import { create } from 'zustand';
import { viewerHost } from '../commands/host';
import { command } from '../commands/registry';
import { didChange, Runner, type Step } from '../commands/runner';
import type { CommandError } from '../commands/types';
import { lang } from '../i18n';
import { inTheOpen } from '../insights/ai/provider';
import { aiConfig, keepKey, useAi, type AiSettings } from '../insights/ai/settings';
import type { Engine } from '../render/engine';
import { useVersus } from '../ui/versus/VersusPanel';
import { Talk, type Answer, type Offer } from './ask';

export interface OfferShown extends Offer {
  id: number;
  /** Clicked: its step, or why it could not be done. */
  done?: Step;
  error?: CommandError;
  busy?: boolean;
}

export interface Exchange {
  id: number;
  question: string;
  steps: Step[];
  offers: OfferShown[];
  /** What the model writes now, not checked yet. */
  writing: string;
  text: string;
  /** The text in pieces, its numbers with the step they were counted in. */
  parts: Answer['parts'];
  whose: Answer['whose'];
  /** Since when (ms) nothing of the model's turn has come; null while it speaks or nothing is asked. */
  waitingSince: number | null;
  left: number;
  cut: boolean;
  stopped: boolean;
  error: unknown;
}

interface AskState {
  list: Exchange[];
  /** The exchange being answered. */
  busy: number | null;
  /** A question held until the user has seen what it sends. */
  waiting: { question: string; text: string } | null;
  /** Counts up when a step was undone: the steps are the runner's own objects. */
  rev: number;
  /** The step whose counts are open, and the lines and columns of them that a number was clicked for. */
  opened: { step: number; rows: number[]; keys: string[] } | null;
}

export const useAssistant = create<AskState>(() => ({ list: [], busy: null, waiting: null, rev: 0, opened: null }));

/** Opens what a step counted, at the lines given; the same again closes it. */
export function openStep(step: number, rows: number[] = [], keys: string[] = []): void {
  const o = useAssistant.getState().opened;
  const same = o?.step === step && String(o.rows) === String(rows) && String(o.keys) === String(keys);
  useAssistant.setState({ opened: same ? null : { step, rows, keys } });
}

let engine: Engine | null = null;
/** The view the commands work on. */
export const setAskEngine = (e: Engine | null): void => void (engine = e);

const host = viewerHost(() => engine);
/** Every step on this page, the palette's and the assistant's: later ones know of earlier ones. */
export const runner = new Runner(host, () => useAssistant.setState((s) => ({ rev: s.rev + 1 })));

const AGREED = 'heat3d.ai.agreed';
/** What a yes is given for: a service, with or without names. */
export const serviceOf = (s: Pick<AiSettings, 'kind' | 'baseUrl' | 'names'>) => `${s.kind} ${s.baseUrl.trim()}${s.names ? ' names' : ''}${inTheOpen(s.baseUrl) ? ' open' : ''}`;

function agreed(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(AGREED) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
let session: string[] = [];
const hasAgreed = (x: string) => session.includes(x) || agreed().includes(x);
function agree(x: string): void {
  session = [...session, x];
  try {
    localStorage.setItem(AGREED, JSON.stringify([...new Set([...agreed(), x])]));
  } catch {
    /* storage off: asked again next time */
  }
}

let talk: { talk: Talk; about: string } | null = null;
let stopper: AbortController | null = null;
let next = 1;

/** The talk that fits the settings and the data now; another service or other data starts a new one. */
function talkNow(): Talk {
  const s = useAi.getState();
  const about = JSON.stringify([serviceOf(s), s.model, lang(), !!host.data(), !!host.laps?.()]);
  if (talk?.about !== about || !talk.talk.goesOn()) {
    const language = new Intl.DisplayNames(['en'], { type: 'language' }).of(lang()) ?? 'English';
    talk = { talk: new Talk(aiConfig(), host, runner, { language, names: s.names }), about };
  }
  return talk.talk;
}

const patch = (id: number, p: (x: Exchange) => Partial<Exchange>) => useAssistant.setState((s) => ({ list: s.list.map((x) => (x.id === id ? { ...x, ...p(x) } : x)) }));

/** Asks; the first time for a service it only shows what would go out. False: nothing was started. */
export function ask(question: string): boolean {
  const q = question.trim();
  const s = useAi.getState();
  if (!q || !s.enabled || useAssistant.getState().busy !== null) return false;
  if (!hasAgreed(serviceOf(s))) {
    useAssistant.setState({ waiting: { question: q, text: talkNow().message(q) } });
    return true;
  }
  void send(q);
  return true;
}

/** The user's yes to what `waiting` shows. */
export function agreeAndSend(): void {
  const w = useAssistant.getState().waiting;
  if (!w || !useAi.getState().enabled) return;
  // Shown for these settings and this data: when they changed meanwhile, what goes out now is shown again.
  const text = talkNow().message(w.question);
  if (text !== w.text) return useAssistant.setState({ waiting: { question: w.question, text } });
  agree(serviceOf(useAi.getState()));
  useAssistant.setState({ waiting: null });
  void send(w.question);
}

export const dontSend = (): void => useAssistant.setState({ waiting: null });

async function send(question: string): Promise<void> {
  const id = next++;
  const c = new AbortController();
  stopper = c;
  const x: Exchange = { id, question, steps: [], offers: [], writing: '', text: '', parts: [], whose: [], waitingSince: null, left: 0, cut: false, stopped: false, error: null };
  useAssistant.setState((s) => ({ list: [...s.list, x], busy: id }));
  let frame: ReturnType<typeof setTimeout> | null = null;
  let writing = '';
  const flush = () => {
    frame = null;
    patch(id, () => ({ writing }));
  };
  try {
    // A key typed and not yet handed to the key store goes there first; the talk's settings hold none.
    await keepKey();
    const a = await talkNow().ask(
      question,
      {
        step: (step) => {
          writing = '';
          patch(id, (e) => ({ steps: [...e.steps, step], writing: '' }));
        },
        offer: (o) => patch(id, (e) => ({ offers: [...e.offers, { ...o, id: next++ }] })),
        waiting: (yes) => patch(id, () => ({ waitingSince: yes ? Date.now() : null })),
        // Pieces come faster than frames: shown ten times a second.
        writing: (text) => {
          writing = text;
          frame ??= setTimeout(flush, 100);
        },
      },
      c.signal,
    );
    patch(id, () => ({ text: a.text, parts: a.parts, whose: a.whose, left: a.left, cut: a.cut }));
  } catch (e) {
    // The talk ended in the middle of a turn: the next question starts a new one.
    talk = null;
    patch(id, () => (c.signal.aborted ? { stopped: true } : { error: e }));
  } finally {
    if (frame) clearTimeout(frame);
    patch(id, () => ({ writing: '', waitingSince: null }));
    if (useAssistant.getState().busy === id) useAssistant.setState({ busy: null });
  }
}

export function stop(): void {
  stopper?.abort();
}

/** What has gone out in this talk, as it went: instructions, question, counts. */
export function sentSoFar(): string {
  return talk ? JSON.stringify(talk.talk.chat.body(), null, 2) : '';
}

/** Does what was offered: the user's click is the decision. */
export async function take(exchange: number, offer: number): Promise<void> {
  const o = useAssistant
    .getState()
    .list.find((x) => x.id === exchange)
    ?.offers.find((x) => x.id === offer);
  if (!o || o.busy || (o.done && !o.done.undone)) return;
  const set = (p: Partial<OfferShown>) => patch(exchange, (e) => ({ offers: e.offers.map((x) => (x.id === offer ? { ...x, ...p } : x)) }));
  set({ busy: true, error: undefined });
  const r = await runner.run(o.name, o.args);
  set(r.ok ? { busy: false, done: r.step } : { busy: false, error: r.error });
}

/** The steps of one exchange that changed something and can still be taken back, in order. */
export const stepsOf = (x: Exchange): Step[] => [...x.steps, ...x.offers.flatMap((o) => (o.done ? [o.done] : []))].filter((s) => !s.undone && didChange(s));

/** A click on a step: to what it made or where it went. Changes nothing but where the user looks. */
export async function goToStep(s: Step): Promise<void> {
  const area = (name: unknown) => host.areas().find((a) => a.name === name);
  switch (s.name) {
    case 'go_to_time':
    case 'move_camera':
    case 'show_finding':
      try {
        await command(s.name)!.run(s.args, host);
      } catch {
        /* not there any more: nothing to go to */
      }
      return;
    case 'draw_area':
    case 'add_chart': {
      const a = area(s.name === 'draw_area' ? String(s.args.name).trim() : s.done.values?.area);
      if (a) host.cameraTo(a.x, a.z, a.radius * 1.6);
      return;
    }
    case 'compare':
      useVersus.getState().set({ open: true });
      return;
    case 'set_filter':
    case 'clear_filter':
      return void (await (await import('../ui/shell/commands')).reveal({ path: ['heat.filterPanel.title'] }));
    case 'find_standouts':
      return void (await (await import('../ui/shell/commands')).reveal({ path: ['insights.title'] }));
  }
}

export async function undoExchange(x: Exchange): Promise<void> {
  for (const s of stepsOf(x).sort((a, b) => b.id - a.id)) await runner.undo(s.id);
}

/** Takes the last step back that changed something, whoever did it. False: there is none. */
export function undoLast(): boolean {
  const s = [...runner.steps].reverse().find((x) => !x.undone && didChange(x));
  if (s) void runner.undo(s.id);
  return !!s;
}

export function newTalk(): void {
  stop();
  talk = null;
  useAssistant.setState({ list: [], waiting: null, opened: null });
}
