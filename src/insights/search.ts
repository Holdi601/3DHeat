/**
 * "Find what stands out" as an action of the program: started by its button,
 * by the palette or by a command, never by itself. One search at a time.
 * While it runs, a change of the filters begins it again (its answer would be
 * about other rows); cancelled, everything is as it was before.
 */

import { useStore } from '../state/store';
import { currentScope, scopeKey } from '../volumes/scope';
import { clearHighlight } from './highlight';
import { analysisScope, runInsights } from './run';
import { useInsights } from './store';
import type { InsightReport } from './types';

type State = ReturnType<typeof useStore.getState>;

/** What the findings depend on: the data, the filters, the groups shown, the match picked. */
export function searchKey(st: State = useStore.getState()): string {
  return st.dataset ? `${st.dataset.id}|${scopeKey(analysisScope(currentScope(st, 0)))}` : '';
}

/** Filters set by showing a finding are its own doing, not a change of the question. */
export const isStale = (): boolean => {
  const s = useInsights.getState();
  return !!s.report && !s.running && s.before === null && s.key !== searchKey();
};

/** What is on show stays where it is while the search goes on, new findings below it: nobody reads a line that moves. The whole report ranks them. */
export function steady(shown: InsightReport | null, next: InsightReport): InsightReport {
  if (!shown) return next;
  const place = new Map(shown.insights.map((i, n) => [i.id, n]));
  const at = (id: string) => place.get(id) ?? place.size;
  return { ...next, insights: [...next.insights].sort((a, b) => at(a.id) - at(b.id)) };
}

let ctl: AbortController | null = null;
let going: Promise<InsightReport | null> | null = null;
/** The report from before the search, put back when it is cancelled. */
let had: { report: InsightReport | null; key: string | null } | null = null;

/** Other data: the findings are about nothing any more, whether or not their list is open (their numbers lie over the view). */
useStore.subscribe((s, was) => {
  if (s.dataset === was.dataset) return;
  const { key, set } = useInsights.getState();
  if (!key || key.split('|')[0] === (s.dataset?.id ?? '')) return;
  if (had) had = { report: null, key: null };
  clearHighlight();
  set({ report: null, key: null, selected: null, before: null, beforeView: null, partial: false });
});

/** Begins the search on what the view covers now. Resolves with the report, or null when it was cancelled or failed. */
export function startSearch(): Promise<InsightReport | null> {
  if (going) return going;
  if (!useStore.getState().dataset) return Promise.resolve(null);
  going = search().finally(() => {
    going = null;
    ctl = null;
    had = null;
  });
  return going;
}

export function cancelSearch(): void {
  if (!ctl) return;
  const back = had;
  had = null;
  ctl.abort();
  useInsights.getState().set({ running: false, partial: false, progress: null, restarted: false, ...(back ?? {}) });
}

async function search(): Promise<InsightReport | null> {
  const ui = useInsights.getState();
  had = { report: ui.partial ? null : ui.report, key: ui.key };
  // A finding on show set filters of its own: the question is about the user's.
  if (ui.before) useStore.getState().setFilters(ui.before);
  ui.set({ running: true, error: null, restarted: false, before: null, beforeView: null, selected: null });
  for (;;) {
    const st = useStore.getState();
    const ds = st.dataset;
    if (!ds || !had) return null;
    const key = searchKey(st);
    const c = new AbortController();
    ctl = c;
    let changed = false;
    // Two changes in one go (a preset sets several filters) are one new start.
    const unsub = useStore.subscribe((s) => {
      const shown = useInsights.getState();
      if (shown.before !== null || changed || searchKey(s) === key) return;
      changed = true;
      c.abort();
    });
    try {
      useInsights.getState().set({ progress: { part: 'read', fraction: 0, all: 0 } });
      const report = await runInsights(ds, currentScope(st, 0), st.level, {
        signal: c.signal,
        onProgress: (progress) => useInsights.getState().set({ progress }),
        onPartial: (r) => {
          const had = useInsights.getState();
          if (r.insights.length) had.set({ report: steady(had.partial && had.key === key ? had.report : null, r), key, partial: true });
        },
        pick: { filters: st.filters, session: st.team.session },
      });
      useInsights.getState().set({ report, key, running: false, partial: false, progress: null });
      return report;
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        if (!changed || !had) return null;
        await new Promise((r) => setTimeout(r, 150));
        if (!had) return null;
        // Other data: the old list is about nothing any more.
        const same = useStore.getState().dataset?.id === ds.id;
        useInsights.getState().set({ restarted: true, ...(same ? {} : { report: null, key: null, partial: false }) });
        if (!same) {
          useInsights.getState().set({ running: false, progress: null, restarted: false });
          return null;
        }
        continue;
      }
      console.error('insights: the search failed', e);
      useInsights.getState().set({ running: false, partial: false, progress: null, error: String((e as Error).message ?? e), ...(had ?? {}) });
      return null;
    } finally {
      unsub();
    }
  }
}
