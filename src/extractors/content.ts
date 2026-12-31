/**
 * New content (docs/extractors.md, "New content"): what the manager's regular
 * look found in the user's games - new maps, a new vehicle list, new vehicles -
 * as the manager serves it (`GET /__heat3d/extractors/content`), and the words
 * for each notice. The manager does the looking (native/crates/extractors,
 * content_watch.rs); this side only shows it and passes the clicks on:
 * "Extract now" and "Update" start the manager's own extract
 * (`POST /extract/<tool>` with the notice's `action`; while the tool is busy it
 * waits its turn), "Cancel" stops it and the ones waiting (`POST /cancel/<tool>`),
 * "Not now" puts a notice away until something else is new. Some notices only
 * tell: `newer` (made by a newer extractor, left as they are), `unknown` (there
 * already, made by a version nothing tells: left as they are), `again` (updated,
 * and this version still cannot read them), `waiting` (the game runs or updates).
 */

import { create } from 'zustand';
import { t } from '../i18n';
import { ask, findManager, type Route } from './manager';

/** One thing to tell: what is new in a game, and what the button starts. */
export interface Notice {
  key: string;
  tool: string;
  game: string;
  label: string;
  kind: 'maps' | 'content' | 'items' | 'replace' | 'added' | 'newer' | 'unknown' | 'again' | 'waiting';
  count: number;
  ids: string[];
  itemKinds: string[];
  /** The button replaces files: it says "Update", never runs by itself. */
  replaces: boolean;
  action: Record<string, unknown> | null;
  sig: string;
  /** A `waiting` notice: what the game does. */
  waits?: 'running' | 'updating';
}

/** How far an extract is. */
export interface ExtractProgress {
  total: number;
  done: number;
  failed: number;
  last: string | null;
}

export interface ContentTool {
  id: string;
  name: string;
  source: 'plugin' | 'index';
  verb: 'check-new' | 'status' | null;
  checkedAt: number | null;
  skipped: 'running' | 'updating' | 'busy' | 'notFound' | 'nothing' | null;
  error: string | null;
  checking: boolean;
  extracting: boolean;
  /** While it extracts: how far. */
  progress?: ExtractProgress | null;
  /** Extracts that wait for it. */
  queued?: number;
  everyHours: number;
}

export interface ContentState {
  format: '3dheat-content-state';
  autoExtractNew: boolean;
  everyHours: number;
  checking: boolean;
  /** What the regular look waits for (quiet.ts): a match plays, or others are in the session. */
  paused?: 'playing' | 'session' | null;
  lastRound: number | null;
  nextRound: number | null;
  tools: ContentTool[];
  notices: Notice[];
}

export function isContentState(x: unknown): x is ContentState {
  return !!x && typeof x === 'object' && (x as ContentState).format === '3dheat-content-state' && Array.isArray((x as ContentState).notices);
}

/** The item kinds the words know; any other is said as "items". */
const ITEM_KINDS = ['vehicle', 'weapon', 'car', 'gadget', 'ship', 'operator', 'aircraft', 'champion', 'agent', 'hero'];

/** The kind of new items as the words name it: one known kind, else `other`. */
export function itemWord(kinds: string[]): string {
  return kinds.length === 1 && ITEM_KINDS.includes(kinds[0]) ? kinds[0] : 'other';
}

/** What a notice says, in the user's language. */
export function noticeText(n: Notice): string {
  const v = { game: n.label, count: n.count };
  switch (n.kind) {
    case 'maps':
      return t('content.notice.maps', v);
    case 'content':
      return t('content.notice.content', v);
    case 'items':
      return t('content.notice.items', { ...v, kind: itemWord(n.itemKinds) });
    case 'replace':
      return t('content.notice.replace', v);
    case 'newer':
      return t('content.notice.newer', v);
    case 'unknown':
      return t('content.notice.unknown', v);
    case 'again':
      return t('content.notice.again', v);
    case 'waiting':
      return t(n.waits === 'updating' ? 'content.notice.waitingUpdate' : 'content.notice.waitingRunning', v);
    default:
      return t('content.notice.added', v);
  }
}

/** The button of a notice: none for one that only tells. */
export function noticeButton(n: Notice): string | null {
  if (!n.action) return null;
  if (n.kind === 'items') return t('content.button.updateList');
  return n.replaces ? t('content.button.update') : t('content.button.extract');
}

/** A notice's second line, where a click replaces files. */
export function noticeWarning(n: Notice): string | null {
  return n.replaces && n.action ? t('content.notice.replaces') : null;
}

/** Without "150 new maps" of a game whose maps come one by one with the matches (`wholeGame`): its line offers them all. */
export const news = (s: ContentState | null): Notice[] => (s?.notices ?? []).filter((n) => !(n.kind === 'maps' && n.count > 5));

/** The notices of one tool (an extractor card's badge). */
export const noticesOf = (s: ContentState | null, tool: string) => (s?.notices ?? []).filter((n) => n.tool === tool);

/** Notices that ask for something (not those that only tell), the count a badge shows. */
export const asking = (list: Notice[]) => list.filter((n) => !!n.action);

/** How far the tool's extract is, in words ("Extracting 3 of 12…"), and how many more wait. */
export function progressLine(x: ContentTool | undefined): string | null {
  if (!x?.extracting) return null;
  const p = x.progress;
  const now = p && p.total > 0 ? t('content.progress', { done: Math.min(p.done, p.total), total: p.total }) : t('content.extracting');
  return x.queued ? `${now} ${t('content.queued', { count: x.queued })}` : now;
}

/** Tools that were not looked at last time because their game ran or updated. */
export function skippedLines(s: ContentState | null): string[] {
  return (s?.tools ?? [])
    .filter((x) => x.skipped === 'running' || x.skipped === 'updating')
    .map((x) => t(x.skipped === 'running' ? 'content.skipped.running' : 'content.skipped.updating', { name: x.name }));
}

/** What works in the background right now, in words: the tools being looked with, else those adding something. */
export function workingLine(s: ContentState | null): string | null {
  const names = (list: ContentTool[]) => list.map((x) => x.name).join(', ');
  const extracting = (s?.tools ?? []).filter((x) => x.extracting);
  if (extracting.length === 1 && extracting[0].progress?.total)
    return t('content.working.extractingCount', { name: extracting[0].name, done: Math.min(extracting[0].progress.done, extracting[0].progress.total), total: extracting[0].progress.total });
  if (extracting.length) return t('content.working.extracting', { name: names(extracting) });
  const checking = (s?.tools ?? []).filter((x) => x.checking);
  return checking.length ? t('content.working.checking', { name: names(checking) }) : null;
}

/** Why the regular look keeps still, in words. */
export function pausedLine(s: ContentState | null): string | null {
  if (!s?.paused) return null;
  return t(s.paused === 'session' ? 'content.paused.session' : 'content.paused.playing');
}

// ---------------------------------------------------------------- the shared state

interface Store {
  route: Route | null;
  state: ContentState | null;
  looked: boolean;
  /** Notices whose button was pressed, until the manager's next state (the button shows it started). */
  started: Set<string>;
  error: string | null;
}

export const useContent = create<Store>(() => ({ route: null, state: null, looked: false, started: new Set(), error: null }));

let finding: Promise<void> | null = null;

/** Finds the manager once (a plain web build or a session's member has none: nothing is shown). */
export function findContent(): Promise<void> {
  finding ??= findManager().then(
    async (m) => {
      useContent.setState({ route: m?.route ?? null, looked: true });
      if (m) await refreshContent();
    },
    () => {
      useContent.setState({ looked: true });
    },
  );
  return finding;
}

/** Reads the state again. */
export async function refreshContent(): Promise<void> {
  const route = useContent.getState().route;
  if (!route) return;
  const s = await ask(route, 'GET', '/content').catch(() => null);
  if (isContentState(s)) useContent.setState({ state: s, started: new Set() });
}

async function post(path: string, json?: unknown): Promise<boolean> {
  const route = useContent.getState().route;
  if (!route) return false;
  try {
    const s = await ask(route, 'POST', path, json);
    if (isContentState(s)) useContent.setState({ state: s });
    useContent.setState({ error: null });
    return true;
  } catch (e) {
    useContent.setState({ error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

/** "Extract now" / "Update": the manager's extract with the notice's request. */
export async function actOn(n: Notice): Promise<boolean> {
  if (!n.action) return false;
  const ok = await post(`/extract/${encodeURIComponent(n.tool)}`, n.action);
  if (ok) useContent.setState((s) => ({ started: new Set([...s.started, n.key]) }));
  void refreshContent();
  return ok;
}

/** "Cancel": stops the tool's extract and the ones waiting for it. */
export async function cancelExtract(tool: string): Promise<boolean> {
  const ok = await post(`/cancel/${encodeURIComponent(tool)}`);
  void refreshContent();
  return ok;
}

/** "Not now": put away until something else is new. */
export const dismiss = (n: Notice) => post(`/content/dismiss?key=${encodeURIComponent(n.key)}&sig=${encodeURIComponent(n.sig)}`);

/** "Look for new content now". */
export const checkNow = () => post('/content/check');

/** "Extract new content automatically". */
export const setAutoExtract = (on: boolean) => post(`/content/settings?autoExtractNew=${on ? 1 : 0}`);

/** How often the state is read: often while something runs, else every 20 seconds (a local read of a few small files). */
export function pollMs(s: ContentState | null): number {
  if (!s) return 20_000;
  return s.checking || s.tools.some((x) => x.checking || x.extracting) ? 2_000 : 20_000;
}
