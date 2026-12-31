/**
 * The workspace kept, so work is never lost (FB12-R2): a page that was reloaded (its renderer crashed, it froze and
 * the app loaded it again, a right-click Refresh) or an app started again comes back as it was - the data, the level,
 * the view and its settings, the mode, the workspace tab, the board and the notes.
 *
 * Kept: the session file's state (`captureSession`: the shared layers, the saved views, the view on screen, the data
 * and level by reference) and the workspace tab, in this browser's storage, a moment after each change and when the
 * page goes. The data itself is never kept twice: in the app its files' paths are kept by the app
 * (`native/crates/app-tauri/src/workspace.rs`) and handed back as file handles, read from the disk where they are; in a
 * browser with File System Access the picked files' handles are kept (`data/fileHandles.ts`) and read again - by
 * themselves where the browser still allows it, else with one click ("Open my files again"); elsewhere the data is
 * found again the way an opened session file's is (`sessionOpen.ts`: the kept folder, or picked).
 *
 * Put back when the page starts, once the engine runs and the app's own session (the host's) has settled. A page
 * that died while it was loading its data back (`RESTORE_MARK` still set) gets its view and board but not its data
 * by itself, so a load that crashes the page is not repeated in a loop: the data panel offers it instead. A page the
 * app loaded again and again because it stood still (`stoppedTooOften`) starts empty, and offers all of it.
 */

import type { Engine } from '../render/engine';
import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';
import { captureSession, readSessionJson, type SessionFile } from './sessionFile';
import { handPicked } from './dataRefs';
import { useSessionStore } from './store';
import type { PickedFile } from '../data/filePick';
import { nativeTokens, rememberToken } from '../data/native/files';
import { handlesSupported, keepHandlesOf, keptHandles, reopenKept, rootsPermission, useReopen } from '../data/fileHandles';
import { create } from 'zustand';
import { restoreOnStart } from './restorePref';

const KEY = 'heat3d.workspace';
/** Set while kept data is being loaded back; cleared once the page lived `MARK_CLEAR_MS` after, or closed normally. */
const RESTORE_MARK = 'heat3d.workspace.restoring';
const MARK_CLEAR_MS = 90_000;
const MARK_AFTER_DATA_MS = 5_000;
const KEEP_EVERY_MS = 10_000;
const MAX_CHARS = 4_000_000;
const TABS = ['heat', 'race', 'match', 'plan', 'vehicle'] as const;
type Tab = (typeof TABS)[number];

export interface KeptWorkspace {
  v: 1;
  savedAt: number;
  tab: Tab;
  file: SessionFile;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The workspace as it is now. */
export function captureWorkspace(engine: Engine | null): KeptWorkspace {
  return { v: 1, savedAt: Date.now(), tab: useRaceStore.getState().tab as Tab, file: captureSession(engine) };
}

/** Whether a kept workspace holds anything worth putting back (data, a level, a view, the board). */
export function worthRestoring(w: KeptWorkspace): boolean {
  const f = w.file;
  return f.data.length > 0 || !!f.level || !!f.current || Object.keys(f.docs ?? {}).length > 0 || w.tab !== 'heat';
}

/** The kept workspace, or null (none, or not readable). */
export function readWorkspace(s: Storage | null = storage()): KeptWorkspace | null {
  try {
    const v = JSON.parse(s?.getItem(KEY) ?? 'null') as Partial<KeptWorkspace> | null;
    if (!v || v.v !== 1 || !v.file) return null;
    const file = readSessionJson(v.file);
    if (!file) return null;
    return { v: 1, savedAt: Number(v.savedAt) || 0, tab: (TABS as readonly string[]).includes(String(v.tab)) ? (v.tab as Tab) : 'heat', file };
  } catch {
    return null;
  }
}

/** Writes it when it changed; false when it could not be kept (too big, storage full or refused). */
export function writeWorkspace(w: KeptWorkspace, s: Storage | null = storage(), last = { text: '' }): boolean {
  if (!s) return false;
  // `savedAt` aside, what changed decides.
  const text = JSON.stringify({ ...w, savedAt: 0 });
  if (text === last.text) return true;
  if (text.length > MAX_CHARS) return false;
  try {
    s.setItem(KEY, JSON.stringify(w));
    last.text = text;
    return true;
  } catch {
    return false;
  }
}

/** Whether kept data may be loaded back by itself: not when the last page died while loading it back. */
export function mayLoadData(s: Storage | null = storage()): boolean {
  try {
    return !s?.getItem(RESTORE_MARK);
  } catch {
    return true;
  }
}

/** When the app's page was loaded again with work to put back: the times, newest last. */
const RELOADS = 'heat3d.workspace.reloads';
const RELOADS_WITHIN_MS = 5 * 60_000;

/**
 * Notes a page loaded again, and whether that is the second time within five minutes. The app loads a page that stood
 * still for 45 s again by itself (crash.rs), and the work that held it up came back with it, every minute, for good
 * (2026-12-31, a big map drawn without a graphics card).
 */
export function stoppedTooOften(now = Date.now(), s: Storage | null = storage()): boolean {
  try {
    const before = JSON.parse(s?.getItem(RELOADS) ?? '[]') as unknown;
    const times = (Array.isArray(before) ? before : []).filter((t): t is number => typeof t === 'number' && t <= now && now - t < RELOADS_WITHIN_MS);
    const often = times.length >= 1;
    s?.setItem(RELOADS, JSON.stringify(often ? [] : [...times, now]));
    return often;
  } catch {
    return false;
  }
}

/** Whether this page is one loaded again, not a start. */
function loadedAgain(): boolean {
  const nav = typeof performance === 'undefined' ? undefined : (performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined);
  return nav?.type === 'reload';
}

function setMark(on: boolean): void {
  try {
    if (on) storage()?.setItem(RESTORE_MARK, String(Date.now()));
    else storage()?.removeItem(RESTORE_MARK);
  } catch {
    // No storage: no loop guard either (a browser without storage keeps nothing to restore).
  }
}

// ------------------------------------------------------------------ the app's files

interface Tauri {
  invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
}
const tauri = () => (globalThis as unknown as { __TAURI_INTERNALS__?: Tauri }).__TAURI_INTERNALS__ ?? null;

/** The data panel loaded this pick: the app keeps its files' paths for the next page (the app only). */
export async function keepAppFiles(picked: PickedFile[]): Promise<void> {
  const t = tauri();
  if (!t || isLibraryPage()) return;
  const tokens = await nativeTokens(picked.map((p) => p.file));
  await t.invoke('workspace_files_keep', { tokens, names: picked.map((p) => p.relativePath || p.file.name) }).catch(() => {});
}

/** The data panel loaded this pick: a browser keeps the handles it came from (`data/fileHandles.ts`). */
export async function keepBrowserFiles(picked: PickedFile[]): Promise<void> {
  if (tauri() || isLibraryPage()) return;
  await keepHandlesOf(picked).catch(() => {});
}

/**
 * The browser's kept files after a reload: read at once where the browser still allows it (and `auto`: the last page
 * did not die loading them); else the data panel offers them with one click (`reopenNow`), or says this browser cannot.
 */
export async function restoreBrowserFiles(auto: boolean): Promise<PickedFile[]> {
  if (!handlesSupported()) {
    useReopen.setState({ offer: 'unsupported', count: 0, refused: 0 });
    return [];
  }
  const kept = await keptHandles();
  if (!kept?.roots.length || !kept.paths.length) return [];
  if (auto && (await rootsPermission(kept.roots)) === 'granted') {
    const { files } = await reopenKept(kept, false);
    if (files.length) return files;
  }
  useReopen.setState({ offer: 'ask', count: kept.paths.length, refused: 0 });
  return [];
}

/** "Open my files again" (a click: the browser may ask once): the kept files read and loaded. */
export async function reopenNow(): Promise<void> {
  const st = useReopen.getState();
  if (st.offer !== 'ask') return;
  useReopen.setState({ offer: 'busy' });
  try {
    const kept = await keptHandles();
    const { files, refused } = kept ? await reopenKept(kept, true) : { files: [], refused: 0 };
    if (!files.length) {
      useReopen.setState({ offer: 'ask', refused: Math.max(1, refused) });
      return;
    }
    useReopen.setState({ offer: 'none', refused });
    loadKept(files);
  } catch {
    useReopen.setState({ offer: 'ask', refused: 1 });
  }
}

/** Kept files loaded back by themselves, with the loop guard set until the page lived through the load. */
function loadKept(files: PickedFile[]): void {
  setMark(true);
  handPicked(files, true);
  // The page lived through the load once its data shows (a moment after, the first frames drawn too); a page
  // that never gets there clears it only after MARK_CLEAR_MS, or not at all when it dies first.
  const clear = () => setMark(false);
  const stop = onceTrue(() => !!useStore.getState().dataset, (fn) => useStore.subscribe(fn), () => window.setTimeout(clear, MARK_AFTER_DATA_MS));
  window.setTimeout(() => {
    stop();
    clear();
  }, MARK_CLEAR_MS);
}

interface RestoreBridge {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', fn: (e: MessageEvent & { additionalObjects?: unknown[] }) => void): void;
  removeEventListener(type: 'message', fn: (e: MessageEvent & { additionalObjects?: unknown[] }) => void): void;
}

/** The files the app kept for this window, as `File`s read from the disk (the app on Windows; elsewhere none). */
export async function restoreAppFiles(timeoutMs = 8000): Promise<PickedFile[]> {
  const wv = (globalThis as unknown as { chrome?: { webview?: RestoreBridge } }).chrome?.webview;
  if (!wv || !tauri()) return [];
  const id = Math.floor(Math.random() * 1e9);
  const answer = await new Promise<{ names: string[]; tokens: Array<string | null>; handles: unknown[] } | null>((resolve) => {
    const on = (e: MessageEvent & { additionalObjects?: unknown[] }) => {
      const d = e.data as { heat3d?: string; id?: number; names?: string[]; tokens?: Array<string | null> } | null;
      if (d?.heat3d !== 'restore' || d.id !== id) return;
      wv.removeEventListener('message', on);
      clearTimeout(timer);
      resolve({ names: d.names ?? [], tokens: d.tokens ?? [], handles: [...(e.additionalObjects ?? [])] });
    };
    const timer = setTimeout(() => {
      wv.removeEventListener('message', on);
      resolve(null);
    }, timeoutMs);
    wv.addEventListener('message', on);
    // Shaped as a Tauri message with no key of Tauri's (as `data/native/files.ts`'s).
    wv.postMessage(JSON.stringify({ cmd: 'heat3d_restore_files', callback: 0, error: 0, payload: { id }, __TAURI_INVOKE_KEY__: 'heat3d' }));
  });
  if (!answer) return [];
  const out: PickedFile[] = [];
  for (let i = 0; i < answer.handles.length; i++) {
    const h = answer.handles[i] as { getFile?: () => Promise<File> } | null;
    try {
      const file = h?.getFile ? await h.getFile() : null;
      if (!file) continue;
      // The core reads it in place again, and the next keep names it by this token.
      rememberToken(file, answer.tokens[i] ?? null);
      out.push({ file, relativePath: answer.names[i] || file.name });
    } catch {
      // Gone or refused since: the rest still comes back.
    }
  }
  return out;
}

// ------------------------------------------------------------------ keeping and putting back

function isLibraryPage(): boolean {
  if (typeof location === 'undefined') return false;
  const q = new URLSearchParams(location.search);
  return q.has('library') || q.has('libraryOpen');
}

/** A member's view is the host's: nothing of it is kept, nor put back. */
function isMember(): boolean {
  const s = useSessionStore.getState();
  return (s.state === 'joined' || s.state === 'reconnecting' || s.state === 'waiting') && s.role !== 'host';
}

let restoring = true;
/** Stops the wait of an offer (`restoreWorkspace`): what it puts back is not something else on the screen. */
let offerOver = () => {};
/** The engine of the running page (`startWorkspaceKeep`), for a keep at once (`keepNow`). */
let keptEngine: Engine | null = null;

/**
 * The last work was put back at this start: the view says so once, with Start empty (`ui/panels/RestoredBar.tsx`).
 * `what` is what came back ('view': the level, view and board; 'data': with the data), or 'offered': nothing yet
 * (`stoppedTooOften`), a click puts it back (`restoreNow`).
 */
export const useRestored = create<{ what: 'view' | 'data' | 'offered' | null }>(() => ({ what: null }));

/**
 * Kept now, whatever was put back or is still on its way (Unload, New: `session/unload.ts`): the next start brings
 * back what is on screen now, not what was there before.
 */
export function keepNow(): void {
  restoring = false;
  if (!keptEngine || isLibraryPage() || isMember()) return;
  writeWorkspace(captureWorkspace(keptEngine), storage());
}

/** Nothing kept any more: the next start is an empty one (Start empty, New). Keeping goes on from now. */
export function forgetWorkspace(s: Storage | null = storage()): void {
  restoring = false;
  try {
    s?.removeItem(KEY);
    s?.removeItem(RESTORE_MARK);
  } catch {
    /* nothing kept to remove */
  }
}

/** Keeps the workspace from now on (a moment after each change, and as the page goes); returns its stop. */
export function startWorkspaceKeep(engine: Engine): () => void {
  if (isLibraryPage()) return () => {};
  keptEngine = engine;
  const last = { text: '' };
  const keep = () => {
    // Not while the kept one is being put back (it would be overwritten by the empty page), nor for a member.
    if (restoring || isMember()) return;
    writeWorkspace(captureWorkspace(engine), storage(), last);
  };
  const timer = window.setInterval(keep, KEEP_EVERY_MS);
  const onHide = () => {
    keep();
    // Closed normally: a load in progress did not crash the page.
    if (document.visibilityState === 'hidden') setMark(false);
  };
  const onPageHide = () => {
    keep();
    setMark(false);
  };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', onPageHide);
  return () => {
    if (keptEngine === engine) keptEngine = null;
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('pagehide', onPageHide);
  };
}

/** Calls `done` once `has()` holds (now, or at a change `subscribe` reports), then listens no more; returns the stop. */
export function onceTrue(has: () => boolean, subscribe: (fn: () => void) => () => void, done: () => void): () => void {
  if (has()) {
    done();
    return () => {};
  }
  let off: (() => void) | null = null;
  off = subscribe(() => {
    if (!off || !has()) return;
    off();
    off = null;
    done();
  });
  return () => {
    off?.();
    off = null;
  };
}

/** Waits until the session has settled (the app's main window joins its own session as host a moment after start). */
async function sessionSettled(maxMs = 10_000): Promise<void> {
  const t0 = Date.now();
  let lastState = useSessionStore.getState().state;
  let stableSince = Date.now();
  while (Date.now() - t0 < maxMs) {
    await new Promise((r) => setTimeout(r, 250));
    const st = useSessionStore.getState().state;
    if (st !== lastState) {
      lastState = st;
      stableSince = Date.now();
    }
    if ((st === 'joined' || st === 'off' || st === 'closed') && Date.now() - stableSince >= 1500) return;
  }
}

/**
 * Puts the kept workspace back, once (App, after the engine started). Data comes back by itself where it can (the
 * app's kept files), unless the last page died doing so. `asked`: by a click (`restoreNow`).
 */
export async function restoreWorkspace(engine: Engine, asked = false): Promise<'none' | 'view' | 'data'> {
  try {
    if (isLibraryPage()) return 'none';
    const kept = readWorkspace();
    // "When 3DHeat starts: put my last work back" switched off (`restorePref.ts`): every start is an empty one.
    if (!kept || !worthRestoring(kept) || !restoreOnStart()) {
      resumeKeeping(null);
      return 'none';
    }
    if (!asked && tauri() && loadedAgain() && stoppedTooOften()) {
      // What was kept stays kept until something else is on the screen.
      offerOver = onceTrue(() => !!useStore.getState().dataset || !!useStore.getState().level, (fn) => useStore.subscribe(fn), () => {
        restoring = false;
        if (useRestored.getState().what === 'offered') useRestored.setState({ what: null });
      });
      useRestored.setState({ what: 'offered' });
      return 'none';
    }
    await sessionSettled();
    // A member's view is the host's; something loaded meanwhile (a file opened from the address, a session's data) wins.
    if (isMember() || useStore.getState().dataset) {
      resumeKeeping(null);
      return 'none';
    }
    resumeKeeping(kept);
    if (kept.tab !== useRaceStore.getState().tab) useRaceStore.getState().setTab(kept.tab);
    const auto = asked || mayLoadData();
    const want = kept.file.data.length > 0;
    const files = !want ? [] : tauri() ? (auto ? await restoreAppFiles() : []) : await restoreBrowserFiles(auto);
    if (files.length) setMark(true);
    const { restoreSession } = await import('./sessionOpen');
    // The view, the board and the level now; the view waits for its data (`sessionOpen.ts`).
    await restoreSession(engine, kept.file, []);
    // The files as they were picked (their paths under a picked folder), loaded by themselves.
    if (files.length && !useStore.getState().dataset) loadKept(files);
    else if (files.length) setMark(false);
    // Offered in the data panel: shown, and gone once data is loaded some other way.
    if (useReopen.getState().offer !== 'none') {
      void import('../ui/panels/OpenData').then((m) => m.showLoadGroup()).catch(() => {});
      onceTrue(() => !!useStore.getState().dataset, (fn) => useStore.subscribe(fn), () => useReopen.setState({ offer: 'none' }));
    }
    const what = files.length ? 'data' : 'view';
    useRestored.setState({ what });
    return what;
  } catch (e) {
    console.warn('3DHeat: the kept workspace could not be put back', e);
    restoring = false;
    return 'none';
  }
}

/** "Put it back" (`RestoredBar`): the work that was offered, now. */
export async function restoreNow(): Promise<void> {
  useRestored.setState({ what: null });
  offerOver();
  if (keptEngine) await restoreWorkspace(keptEngine, true);
}

/**
 * Kept again from here on (what was put back, and what the user does next): once data is loaded, or at once where
 * the kept workspace named none. Until then the kept one stays as it was, so a page that dies before its data is
 * back loses nothing either.
 */
function resumeKeeping(kept: KeptWorkspace | null): void {
  if (!kept || !kept.file.data.length || useStore.getState().dataset) {
    restoring = false;
    return;
  }
  const off = useStore.subscribe((s) => {
    if (!s.dataset) return;
    off();
    restoring = false;
  });
}

/** For tests: keeping on or off as at a fresh page. */
export function setRestoring(on: boolean): void {
  restoring = on;
}
