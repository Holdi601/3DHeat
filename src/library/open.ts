/**
 * "Open in 3DHeat": library items into the viewer. One match, a selection or
 * a collection: every file goes to the Source panel as one load (the viewer's
 * mass load of many matches), or to the mass analysis, or is opened and the
 * session panel shown to share it. A replay opens as its newest converted
 * match, converted now where it has none (open/openReplay.tsx). In the Library's own window the items open in a viewer window.
 *
 * What was opened is remembered for this tab (ids only), so a session saved
 * afterwards is linked to its library items.
 */

import { t } from '../i18n';
import { openMass, useMass } from '../mass/client';
import { useSessionStore } from '../session/store';
import { useRaceStore } from '../state/raceStore';
import { expectSameMatch } from '../state/sameMatch';
import { useStore } from '../state/store';
import { forgetWaiting } from '../ui/shell/fullPage';
import type { PickedFile } from '../data/filePick';
import { marksFromLibrary } from '../race/marks';
import { loadLapFiles } from '../ui/race/actions';
import { runShortcut } from '../ui/shell/shortcuts';
import { toast } from '../ui/shell/kit';
import { takeFiles } from '../ui/panels/OpenData';
import { fetchFiles, lib, type OpenFile } from './api';
import { size } from './games';
import { useLibrary } from './store';

/** `heat`: the view as it is, on the Heatmap tab. */
export type OpenHow = 'view' | 'heat' | 'mass' | 'session';

const OPENED_KEY = 'heat3d.library.opened';

/** The library items open in this tab's viewer. */
export function openedItems(): number[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(OPENED_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [];
  } catch {
    return [];
  }
}

function remember(ids: number[]): void {
  try {
    sessionStorage.setItem(OPENED_KEY, JSON.stringify(ids.slice(0, 5000)));
  } catch {
    // Too many: not linked.
  }
}

/** A saved session (or analysis) linked to the library items it was made from. */
export function linkOpened(kind: 'session' | 'analysis', label: string): void {
  const ids = openedItems();
  if (ids.length) void lib.link(ids, kind, label).catch(() => {});
}

// A session saved from this tab (session/sessionFile.ts says so): linked by its file name only.
if (typeof window !== 'undefined') window.addEventListener('heat3d:session-saved', (e) => linkOpened('session', String((e as CustomEvent).detail ?? '')));

interface Tauri {
  invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
}

function tauri(): Tauri | null {
  return (globalThis as unknown as { __TAURI_INTERNALS__?: Tauri }).__TAURI_INTERNALS__ ?? null;
}

const HANDOFF_KEY = 'heat3d.library.handoff';

/** The ids for a viewer window's address: written out, or (a whole map's hundreds) left in this browser for it. */
export function idsForAddress(ids: number[]): string {
  const s = ids.join(',');
  if (s.length < 1500) return s;
  try {
    localStorage.setItem(HANDOFF_KEY, s);
    return 'kept';
  } catch {
    return s;
  }
}

/** The ids in a viewer window's address, once. */
export function idsFromAddress(v: string | null): number[] {
  let s = v ?? '';
  if (s === 'kept') {
    s = localStorage.getItem(HANDOFF_KEY) ?? '';
    localStorage.removeItem(HANDOFF_KEY);
  }
  return s
    .split(',')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** Opens items in the viewer. */
export async function openItems(ids: number[], how: OpenHow = 'view'): Promise<void> {
  if (!ids.length) return;
  const st = useLibrary.getState();
  if (st.standalone) {
    // The Library's own window: a viewer window of its own takes them.
    const query = `?libraryOpen=${idsForAddress(ids)}${how === 'view' ? '' : `&how=${how}`}`;
    const tw = tauri();
    if (tw) await tw.invoke('open_viewer', { query }).catch(() => window.open(`/${query}`, '_blank'));
    else window.open(`/${query}`, '_blank');
    return;
  }
  await openHere(ids, how);
}

/** Opens items in this page's viewer; replays not converted yet are converted first (`prepared`: that was done). */
export async function openHere(ids: number[], how: OpenHow, prepared = false): Promise<void> {
  let r;
  try {
    // The mass analysis counts files: only the entry's own. The view shows a match's recordings as one.
    r = await lib.open(ids, how !== 'mass');
  } catch (e) {
    toast((e as Error).message, 'bad', 4000);
    return;
  }
  const notConverted = r.skipped.filter((s) => s.kind === 'replay');
  if (notConverted.length && !prepared) {
    const { openUnconverted } = await import('../open/openReplay');
    const names = new Map(r.skipped.map((s) => [s.id, s.name]));
    return openUnconverted(ids.map((id) => ({ id, name: names.get(id) ?? '' })), how);
  }
  if (notConverted.length) toast(t('library.open.notConverted', { count: notConverted.length }), 'info', 5000);
  const missing = r.skipped.filter((s) => s.missing);
  if (missing.length) toast(t('library.open.missing', { count: missing.length }), 'bad', 5000);
  if (!r.files.length) return;
  // (Not before a replay is converted: that can be given up, and the next files opened would be taken for one match.)
  if (r.same) expectSameMatch();
  const laps = r.files.filter(isLap);
  if (laps.length) r = { ...r, files: r.files.filter((f) => !isLap(f)) };
  if (r.files.length && !(await openOthers(r.files, how))) return;
  if (laps.length) await openLaps(laps);
}

/** A lap's telemetry: the race tab reads it, not the Source panel. */
const isLap = (f: OpenFile) => f.format === 'ibt' || f.format === 'lap';

/** Laps on the race tab, each with the lap file beside it, and the bookmarks kept with them. */
async function openLaps(laps: OpenFile[]): Promise<void> {
  const set = useLibrary.getState().set;
  set({ busy: t('library.open.fetching', { done: 0, count: laps.length, size: size(laps.reduce((a, f) => a + f.size, 0)) }) });
  const picked: PickedFile[] = [];
  try {
    // One lap at a time under its own number: every car's folder has a first lap.
    for (const f of laps) {
      const both = await fetchFiles(f.lapFile ? [f, { ...f, name: f.name.replace(/\.tele\.gz$/i, ''), beside: true }] : [f]);
      picked.push(...both.map((file) => ({ file, relativePath: `${f.id}/${file.name}` })));
    }
  } catch (e) {
    toast((e as Error).message, 'bad', 5000);
    return;
  } finally {
    set({ busy: null });
  }
  const ids = laps.map((f) => f.id);
  remember(ids);
  forgetWaiting();
  useLibrary.getState().setOpen(false);
  useRaceStore.getState().setTab('race');
  await loadLapFiles(picked, () => {
    runShortcut('frame');
    void marksFromLibrary(ids);
  });
}

/** Opens what the Source panel or the mass analysis reads; false when it could not. */
async function openOthers(list: OpenFile[], how: OpenHow): Promise<boolean> {
  const set = useLibrary.getState().set;
  const total = list.reduce((a, f) => a + f.size, 0);
  set({ busy: t('library.open.fetching', { done: 0, count: list.length, size: size(total) }) });
  let files: File[];
  try {
    files = await fetchFiles(list, (done, count) => set({ busy: t('library.open.fetching', { done, count, size: size(total) }) }));
  } catch (e) {
    set({ busy: null });
    toast((e as Error).message, 'bad', 5000);
    return false;
  } finally {
    set({ busy: null });
  }
  remember(list.map((f) => f.id));
  if (how !== 'mass') forgetWaiting();
  useLibrary.getState().setOpen(false);
  if (how === 'mass') {
    const ok = await openMass(files.map((file) => ({ file, path: file.name })));
    if (ok) useMass.getState().set({ open: true });
    return ok;
  }
  if (how === 'heat') {
    useRaceStore.getState().setTab('heat');
    if (useStore.getState().mode === 'team') useStore.getState().setMode('heat-simple');
  }
  await takeFiles(files.map((file) => ({ file, relativePath: file.name })));
  if (how === 'session') useSessionStore.getState().setPanel(true);
  return true;
}

/** A viewer window opened by the Library's window: the items in its address, once the page is up. */
export function openFromAddress(): void {
  const q = new URLSearchParams(location.search);
  const ids = idsFromAddress(q.get('libraryOpen'));
  if (!ids.length) return;
  const how = (q.get('how') as OpenHow | null) ?? 'view';
  // The address stays clean: a reload does not load them again.
  history.replaceState(null, '', location.pathname);
  window.setTimeout(() => void openHere(ids, how === 'mass' || how === 'session' || how === 'heat' ? how : 'view'), 300);
}
