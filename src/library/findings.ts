/**
 * "Find what stands out" over the matches chosen in the Library: searched one by one in the app's core, none of them
 * opened (`insights/many`). One search at a time; it goes on while the Library is closed.
 */

import { create } from 'zustand';
import { inNativeApp } from '../data/native/core';
import type { ManyProgress, ManyResult } from '../insights/many/run';
import type { Insight } from '../insights/types';
import { t } from '../i18n';
import { toast } from '../ui/shell/kit';
import { fetchFiles, lib, type OpenFile } from './api';

export interface Findings {
  open: boolean;
  progress: ManyProgress | null;
  /** What was found, and the library's items of the recordings searched, in their order. */
  result: ManyResult | null;
  ids: number[];
  /** Chosen, but not converted yet or not there now. */
  notReady: number;
  error: string | null;
}

export const useFindings = create<Findings>(() => ({ open: false, progress: null, result: null, ids: [], notReady: 0, error: null }));

/** The browser alone has no room for hundreds of recordings, and no disk to put them aside on. */
export const canFind = inNativeApp;

let ctl: AbortController | null = null;

export function cancelFindings(): void {
  ctl?.abort();
  ctl = null;
  useFindings.setState((s) => ({ progress: null, open: !!s.result }));
}

const isMatch = (f: OpenFile) => f.kind !== 'level' && f.kind !== 'models' && f.format !== 'ibt' && f.format !== 'lap';

/** Searches these library items. */
export async function findIn(items: number[]): Promise<void> {
  if (!items.length || !canFind()) return;
  ctl?.abort();
  const mine = (ctl = new AbortController());
  const set = (p: Partial<Findings>) => mine.signal.aborted || useFindings.setState(p);
  set({ open: true, result: null, error: null, notReady: 0, ids: [], progress: { done: 0, of: items.length, all: 0, search: null, waiting: false } });
  try {
    // Each file's own recording: two of one match are told apart by the search itself.
    const r = await lib.open(items, false);
    const of = new Map<number, OpenFile[]>();
    for (const f of r.files.filter(isMatch)) of.set(f.id, [...(of.get(f.id) ?? []), f]);
    const ids = [...of.keys()];
    set({ ids, notReady: r.skipped.length });
    const [{ searchMany }, { nativeHost }] = await Promise.all([import('../insights/many/run'), import('../insights/many/native')]);
    const host = await nativeHost((i) => fetchFiles(of.get(ids[i])!, undefined, mine.signal));
    const result = await searchMany(ids.length, host, { name: t('library.findings.title'), signal: mine.signal, onProgress: (progress) => set({ progress }) });
    set({ result, progress: null });
    if (!useFindings.getState().open) toast(t('library.findings.ready', { count: result.report.insights.length }), 'good', 6000);
  } catch (e) {
    if (mine.signal.aborted) return;
    console.error('library: the search over the matches failed', e);
    const said = String((e as Error).message ?? e);
    const { NothingToSearch } = await import('../insights/many/run');
    const why = e instanceof NothingToSearch ? 'nothing' : /no room on the disk/.test(said) ? 'disk' : /too many people|rows are not few/.test(said) ? 'many' : null;
    set({ progress: null, error: why ? t(`library.findings.${why}`) : t('library.findings.failed', { error: said }) });
  } finally {
    if (ctl === mine) ctl = null;
  }
}

/** The library items of the matches a finding rests on, each once. */
export function itemsOf(ins: Insight, { result, ids }: Pick<Findings, 'result' | 'ids'> = useFindings.getState()): number[] {
  const at = (ins.moments ?? []).map((m) => result?.recordingOf(ins.matchIds?.[m.match] ?? ''));
  return [...new Set(at)].flatMap((i) => (i === undefined ? [] : [ids[i]]));
}
