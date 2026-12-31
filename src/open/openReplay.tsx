/**
 * A replay as its game wrote it, opened from the start screen, a drop, the
 * Race tab or the Library: converted by its game's plugin where that is
 * needed, and then shown. A window in the middle says all the while what
 * happens, and what is missing where it cannot be done - the game's plugin (one
 * click adds it), what the plugin itself wants to fetch (asked with its size),
 * the app (a browser cannot convert), the file's place.
 *
 * In the app a picked file has a token (`data/native/files.ts`); the Library
 * takes the file in where it lies (`POST bring`), converts it, and `openHere`
 * opens the match it became. Closing the window does not stop the work: a
 * line says when the replay is ready.
 */

import { create } from 'zustand';
import { formatBytes } from '../data/memory';
import { inNativeApp } from '../data/native/core';
import { nativeTokens } from '../data/native/files';
import { t, useLang } from '../i18n';
import { lib, type Brought, type Job } from '../library/api';
import { answerDownload, DownloadFacts, downloadOf, together, type Download } from '../library/download';
import { openHere, type OpenHow } from '../library/open';
import { useLibrary } from '../library/store';
import { useGames } from '../plugins/gamesStore';
import { errorSentence, MANIFESTS, pluginError, pluginProgress, updatesQuery } from '../plugins/plugins';
import { Dialog, toast } from '../ui/shell/kit';
import { pluginsOfReplay } from './sortFiles';
import '../plugins/games.css';
import './opening.css';

const APP = 'https://github.com/Holdi601/3DHeat/releases/latest';
/** So many replays are converted without a further question; more is an evening's work and is asked about. */
const ASK_ABOVE = 10;
/** How often the queue is looked at, ms. */
export const LOOK = { ms: 1000 };

export type Step =
  | { is: 'looking' }
  | { is: 'converting'; progress: number | null; done: number; behind: boolean; paused: boolean; jobs: number[] }
  /** `plugins`: any of these reads such a file. */
  | { is: 'needs'; plugins: string[] }
  | { is: 'adding'; plugin: string; progress: number | null }
  | { is: 'download'; what: Download }
  /** `update`: the game's plugin has a newer version, which may read what this one could not. */
  | { is: 'failed'; why: string; hint: string | null; update?: string }
  | { is: 'many' }
  | { is: 'web' }
  | { is: 'noPath' };

interface Opening {
  names: string[];
  ids: number[];
  how: OpenHow;
  step: Step;
  /** The window was closed while the work goes on. */
  hidden: boolean;
}

export const useOpening = create<{ now: Opening | null }>(() => ({ now: null }));

/** The opening at work: a newer one, or a cancelled one, leaves the older loop. */
let run = 0;
const mine = (r: number) => r === run;
const put = (r: number, p: Partial<Opening>): void => {
  if (mine(r)) useOpening.setState((s) => (s.now ? { now: { ...s.now, ...p } } : s));
};
const step = (r: number, s: Step) => put(r, { step: s });
const wait = () => new Promise((go) => setTimeout(go, LOOK.ms));
const fail = (r: number, why: string, hint: string | null = null, update?: string) => {
  step(r, { is: 'failed', why, hint, update });
  // Closed meanwhile: it is said all the same.
  if (mine(r) && useOpening.getState().now?.hidden) toast(t('opening.failed', { count: useOpening.getState().now!.names.length }), 'bad', 8000);
};

function begin(names: string[], ids: number[], how: OpenHow): number {
  useOpening.setState({ now: { names, ids, how, step: { is: 'looking' }, hidden: false } });
  return ++run;
}

/** Closes the window; with work under way it goes on, and a line says when it is done. */
export function closeOpening(): void {
  const now = useOpening.getState().now;
  if (!now) return;
  if (['looking', 'converting', 'adding'].includes(now.step.is)) return useOpening.setState({ now: { ...now, hidden: true } });
  run++;
  useOpening.setState({ now: null });
}

/** Stops the conversions this opening waits for, and closes. */
export async function stopOpening(): Promise<void> {
  const s = useOpening.getState().now?.step;
  run++;
  useOpening.setState({ now: null });
  if (s?.is === 'converting') await Promise.all(s.jobs.map((j) => lib.cancelJob(j).catch(() => undefined)));
}

/** Opens replay files the user picked or dropped. */
export async function openReplays(files: File[], how: OpenHow = 'view'): Promise<void> {
  if (!files.length) return;
  const r = begin(files.map((f) => f.name), [], how);
  if (!inNativeApp()) return step(r, { is: 'web' });
  if (files.length > ASK_ABOVE && !(await agreed(r))) return;
  const tokens = (await nativeTokens(files)).filter((x): x is string => !!x);
  if (!tokens.length) return step(r, { is: 'noPath' });
  await follow(r, () => lib.bring({ tokens }));
}

/** Opens items of the Library that are not converted yet, and the ones picked with them (`all`). */
export async function openUnconverted(items: ReadonlyArray<{ id: number; name: string }>, how: OpenHow, all = items.map((i) => i.id)): Promise<void> {
  const r = begin(items.map((i) => i.name), [...all], how);
  if (items.length > ASK_ABOVE && !(await agreed(r))) return;
  await follow(r, () => lib.bring({ ids: [...all] }));
}

let answer: ((yes: boolean) => void) | null = null;
function agreed(r: number): Promise<boolean> {
  step(r, { is: 'many' });
  return new Promise((go) => {
    answer = (yes) => {
      answer = null;
      if (yes) step(r, { is: 'looking' });
      go(yes && mine(r));
    };
  });
}

let fetchIt: ((yes: boolean) => void) | null = null;
/** The user's answer to the question of a download. */
export const answerFetch = (yes: boolean): void => fetchIt?.(yes);
/** Whether what the plugin needs may be downloaded; a window closed meanwhile comes back by the line's button. */
function mayDownload(r: number, what: Download): Promise<boolean> {
  step(r, { is: 'download', what });
  const now = useOpening.getState().now;
  if (now?.hidden) {
    const back = () => useOpening.setState((s) => (mine(r) && s.now ? { now: { ...s.now, hidden: false } } : s));
    toast(t('opening.downloadAsks', { size: formatBytes(what.bytes) }), 'warn', 60_000, undefined, { label: t('opening.look'), run: back });
  }
  return new Promise((go) => {
    fetchIt = (yes) => {
      fetchIt = null;
      if (yes || what.optional) step(r, { is: 'looking' });
      go(yes);
    };
  });
}

/** Asks for the files to be made ready, and waits for it. */
async function follow(r: number, ask: () => Promise<{ items: Brought[] }>): Promise<void> {
  let items: Brought[];
  try {
    items = (await ask()).items;
  } catch (e) {
    return fail(r, (e as Error).message);
  }
  if (!mine(r)) return;
  const ids = items.map((i) => i.id);
  put(r, { ids });
  const missing = items.filter((i) => i.state === 'needs');
  const ready = items.some((i) => i.state === 'ready');
  // What is a match already is shown whatever becomes of the replays picked with it; `openHere` counts those left out.
  if (missing.length && !ready) return step(r, { is: 'needs', plugins: pluginsFor(missing[0]) });
  if (!ready && !items.some((i) => i.state === 'converting')) return fail(r, t('opening.noConverter'));
  if (items.some((i) => i.state === 'converting') && !(await converted(r, ids, ready))) return;
  if (!mine(r)) return;
  await show(r, ids, items[0]?.extractor);
}

/** How long the look for a newer add-on may take, before the failure is said without it. */
const LOOK_MS = 15_000;

/** The plugin of this converter, where a newer version of it is out: a game's patch often changes its replays. */
async function newerFor(extractor: string | null | undefined): Promise<string | undefined> {
  if (!extractor) return undefined;
  const { reload, act } = useGames.getState();
  const known = async () => (await reload().catch(() => null))?.plugins.find((p) => p.updates.some((u) => u.id === extractor))?.id;
  // The app looks for newer add-ons only when Your games asks it to: a replay that fails is the moment to.
  return (await known()) ?? (await Promise.race([act('POST', '/plugins/refresh').then(known, () => undefined), new Promise<undefined>((go) => setTimeout(go, LOOK_MS))]));
}

/** The plugins that open this replay: its converter's own, or all that read such a file where the game is not known. */
function pluginsFor(i: Brought): string[] {
  const own = MANIFESTS.filter((m) => m.programs.some((p) => p.id === i.extractor)).map((m) => m.id);
  return i.game || !pluginsOfReplay(i.name).length ? own : [...pluginsOfReplay(i.name)];
}

/** Waits for the conversions of `ids`; false where there is nothing to show (they failed and no other is `ready`, or were stopped). */
async function converted(r: number, ids: number[], ready: boolean): Promise<boolean> {
  for (;;) {
    let q: Awaited<ReturnType<typeof lib.jobs>>;
    try {
      q = await lib.jobs();
    } catch (e) {
      fail(r, (e as Error).message);
      return false;
    }
    if (!mine(r)) return false;
    // Each replay's newest job.
    const of = new Map<number, Job>();
    for (const j of q.jobs) if (j.kind === 'convert' && j.item !== null && ids.includes(j.item) && (of.get(j.item)?.id ?? 0) < j.id) of.set(j.item, j);
    const jobs = [...of.values()];
    const open = jobs.filter((j) => j.state === 'queued' || j.state === 'running');
    const asks = jobs.filter((j) => j.state === 'failed' && downloadOf(j.hint));
    if (!open.length && asks.length) {
      const yes = await mayDownload(r, together(asks.map((j) => downloadOf(j.hint)!)));
      if (!mine(r)) return false;
      try {
        await answerDownload(asks, yes);
      } catch (e) {
        fail(r, (e as Error).message);
        return false;
      }
      continue;
    }
    if (!open.length) {
      const bad = jobs.find((j) => j.state === 'failed');
      if (ready || jobs.some((j) => j.state === 'done') || !bad) {
        if (bad) toast(t('opening.someFailed', { count: jobs.filter((j) => j.state === 'failed').length }), 'warn', 8000);
        // Stopped in the queue: nothing left to wait for.
        if (jobs.length && jobs.every((j) => j.state === 'cancelled')) return run++, useOpening.setState({ now: null }), false;
        return true;
      }
      const newer = await newerFor(bad.extractor);
      // The library's words for a converter that ended well and had nothing to write (`jobs.rs`).
      const why = /^the converter wrote nothing/.test(bad.message ?? '') ? t('opening.nothingCame') : (bad.message ?? '');
      if (mine(r)) fail(r, why, bad.hint, newer);
      return false;
    }
    const known = jobs.map((j) => (j.state === 'done' ? 1 : j.progress)).filter((p): p is number => p !== null);
    step(r, {
      is: 'converting',
      progress: known.length === jobs.length && known.length ? known.reduce((a, b) => a + b, 0) / known.length : null,
      done: jobs.length - open.length,
      behind: open.every((j) => j.state === 'queued') && q.running > 0,
      paused: q.paused && open.every((j) => j.state === 'queued'),
      jobs: open.map((j) => j.id),
    });
    await wait();
    if (!mine(r)) return false;
  }
}

/** The matches the replays became, on the screen; or a line with a button where the window was closed meanwhile. */
async function show(r: number, ids: number[], extractor?: string | null): Promise<void> {
  const there = await lib.open(ids).catch(() => null);
  if (!mine(r)) return;
  if (!there?.files.length) {
    const newer = await newerFor(extractor);
    if (mine(r)) fail(r, t('opening.nothingCame'), null, newer);
    return;
  }
  const now = useOpening.getState().now;
  if (!now) return;
  run++;
  useOpening.setState({ now: null });
  const go = () => void openHere(ids, now.how, true);
  if (now.hidden) toast(t('opening.ready', { count: now.names.length, name: now.names[0] }), 'good', 20_000, undefined, { label: t('opening.open'), run: go });
  else go();
}

/** Adds the plugin a replay needs, or its newer version (its maps come later, by themselves or on a click), then goes on opening. */
export async function addAndOpen(plugin: string): Promise<void> {
  const now = useOpening.getState().now;
  if (!now) return;
  const r = run;
  const games = useGames.getState();
  step(r, { is: 'adding', plugin, progress: null });
  try {
    const before = (await games.reload())?.plugins.find((x) => x.id === plugin);
    const updates = before?.installed ? before.updates : [];
    const asked = updates.map((u) => u.id);
    if (updates.length) await games.act('POST', `/plugins/install/${encodeURIComponent(plugin)}?only=${updatesQuery(updates)}`);
    else await games.act('POST', '/plugins/setup', { plugins: [plugin], extract: false });
    for (let k = 0; ; k++) {
      await wait();
      const p = (await games.reload())?.plugins.find((x) => x.id === plugin);
      if (!mine(r)) return;
      if (p?.installed && !p.updates.some((u) => asked.includes(u.id))) break;
      const err = p && pluginError(p);
      // The first answers may still hold the state from before the click.
      if (err && k > 1) return fail(r, errorSentence(err), 'add');
      step(r, { is: 'adding', plugin, progress: p ? pluginProgress(p) : null });
    }
    await lib.reloadExtractors();
  } catch (e) {
    return fail(r, errorSentence((e as Error).message), 'add');
  }
  step(r, { is: 'looking' });
  await follow(r, () => lib.bring({ ids: now.ids }));
}

/** From the top, after a failure. */
function again(): void {
  const now = useOpening.getState().now;
  if (now?.ids.length) void openUnconverted(now.names.map((name, i) => ({ id: now.ids[i], name })), now.how, now.ids);
}

const nameOf = (id: string) => MANIFESTS.find((m) => m.id === id)?.name ?? id;

function Bar({ value }: { value: number | null }) {
  const pct = value === null ? null : Math.round(value * 100);
  return (
    <div className="opening-bar" role="progressbar" aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100}>
      <div className={pct === null ? 'going' : ''} style={pct === null ? undefined : { width: `${pct}%` }} />
    </div>
  );
}

function Actions({ s }: { s: Step }) {
  const library = () => (closeOpening(), useLibrary.getState().setOpen(true));
  switch (s.is) {
    case 'looking':
    case 'adding':
      return <button type="button" onClick={closeOpening}>{t('opening.background')}</button>;
    case 'converting':
      return (
        <>
          <button type="button" onClick={() => void stopOpening()}>{t('opening.stop')}</button>
          {s.paused && <button type="button" className="primary" onClick={() => void lib.pause(false)}>{t('opening.goOn')}</button>}
          <button type="button" data-autofocus onClick={closeOpening}>{t('opening.background')}</button>
        </>
      );
    case 'needs':
      return (
        <>
          <button type="button" onClick={closeOpening}>{t('opening.later')}</button>
          {s.plugins.map((p) => (
            <button key={p} type="button" className="primary" data-testid={`opening-add-${p}`} onClick={() => void addAndOpen(p)}>
              {t('opening.add', { game: nameOf(p) })}
            </button>
          ))}
        </>
      );
    case 'download':
      return (
        <>
          <button type="button" onClick={closeOpening}>{t('opening.later')}</button>
          {s.what.optional && <button type="button" onClick={() => answerFetch(false)}>{t('library.download.without')}</button>}
          <button type="button" className="primary" data-testid="opening-download" onClick={() => answerFetch(true)}>{t('library.download.go', { size: formatBytes(s.what.bytes) })}</button>
        </>
      );
    case 'many':
      return (
        <>
          <button type="button" onClick={library}>{t('opening.library')}</button>
          <button type="button" className="primary" onClick={() => answer?.(true)}>{t('opening.all')}</button>
        </>
      );
    case 'failed':
      return (
        <>
          <button type="button" onClick={closeOpening}>{t('opening.close')}</button>
          {!!useOpening.getState().now?.ids.length && <button type="button" className={s.update ? undefined : 'primary'} onClick={again}>{t('opening.again')}</button>}
          {s.update && (
            <button type="button" className="primary" data-testid="opening-update" onClick={() => void addAndOpen(s.update!)}>
              {t('opening.update')}
            </button>
          )}
        </>
      );
    case 'web':
      return (
        <>
          <button type="button" onClick={closeOpening}>{t('opening.close')}</button>
          <a className="games-get" href={APP} target="_blank" rel="noreferrer">{t('games.getApp')}</a>
        </>
      );
    case 'noPath':
      return (
        <>
          <button type="button" onClick={closeOpening}>{t('opening.close')}</button>
          <button type="button" className="primary" onClick={library}>{t('opening.library')}</button>
        </>
      );
  }
}

/** What the window says at a step. */
export function stepWords(s: Step, count: number): string {
  switch (s.is) {
    case 'looking':
      return t('opening.looking');
    case 'converting':
      if (s.paused) return t('opening.paused');
      if (s.behind) return t('opening.behind');
      return count > 1 ? t('opening.convertingN', { done: s.done, total: count }) : t('opening.converting');
    case 'needs':
      return s.plugins.length > 1 ? t('opening.whichGame') : t('opening.needs', { game: nameOf(s.plugins[0]) });
    case 'adding':
      return t('opening.adding', { game: nameOf(s.plugin) });
    case 'failed':
      return t('opening.failed', { count });
    case 'download':
      return t(s.what.optional ? 'opening.downloadMore' : 'opening.download', { count });
    case 'many':
      return t('opening.many', { count });
    case 'web':
      return t('opening.web');
    case 'noPath':
      return t('opening.noPath');
  }
}

/** The window over the page; nothing while nothing is being opened. */
export function OpeningHost() {
  useLang();
  const now = useOpening((s) => s.now);
  if (!now || now.hidden) return null;
  const s = now.step;
  return (
    <Dialog title={t('opening.title', { count: now.names.length })} onClose={closeOpening} className="opening">
      <div data-testid="opening" data-step={s.is}>
        <p className="opening-name" title={now.names.join('\n')}>{now.names.length > 1 ? t('opening.files', { count: now.names.length }) : now.names[0]}</p>
        <p>{stepWords(s, now.names.length)}</p>
        {(s.is === 'looking' || (s.is === 'converting' && !s.paused)) && <Bar value={s.is === 'converting' ? s.progress : null} />}
        {s.is === 'download' && <DownloadFacts d={s.what} />}
        {s.is === 'adding' && <Bar value={s.progress} />}
        {s.is === 'converting' && !s.paused && <p className="hint">{t('opening.howLong')}</p>}
        {s.is === 'failed' && (s.hint === 'oodle' || s.hint === 'game') && <p>{t(`library.hint.${s.hint}`)}</p>}
        {s.is === 'failed' && s.update && <p>{t('opening.newer', { game: nameOf(s.update) })}</p>}
        {s.is === 'failed' && s.why && <p className="hint opening-why">{s.hint === 'add' ? s.why : t('opening.why', { error: s.why })}</p>}
        <div className="dialog-actions">
          <Actions s={s} />
        </div>
      </div>
    </Dialog>
  );
}
