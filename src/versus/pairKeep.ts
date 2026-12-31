/**
 * Works out the two groups a difference split names (`pair.ts`) whenever the
 * data on screen has them not yet: picked in the Compare window, come with a
 * saved view or a session, or other data loaded under the same picture. Off
 * the frames, in a worker; the heat draws once they are there.
 */

import { create } from 'zustand';
import { useColumnStore } from '../data/columnStore';
import { useStore } from '../state/store';
import type { Dataset, SplitRule } from '../state/types';
import type { ExprError } from './expr';
import { isPairColumn, keepPair, pairOf } from './pair';

export interface PairState {
  /** 0..1 while the groups are worked out. */
  progress: number | null;
  /** Why they cannot be: a mistake in a group, data of which the page holds only a part, or the worker's own. */
  error: { kind: 'expr'; at: ExprError } | { kind: 'thinned' } | { kind: 'failed' } | null;
}

export const usePair = create<PairState>(() => ({ progress: null, error: null }));

let running: { ds: Dataset; column: string; ctl: AbortController } | null = null;

// Two groups against each other in the difference, or each group in its colour in the "By group" heat (R3-7).
const wanted = (s: { mode: string; split: SplitRule }) =>
  s.split.kind === 'categories' && s.split.pair && isPairColumn(s.split.column) && (s.split.pair.each ? s.mode === 'heat-teams' : s.mode === 'heat-difference') ? s.split : null;

function look(): void {
  const s = useStore.getState();
  const split = wanted(s);
  const ds = s.dataset;
  if (running && (!split || running.ds !== ds || running.column !== split.column)) {
    running.ctl.abort();
    running = null;
    usePair.setState({ progress: null });
  }
  if (!split || !ds || running) return;
  if (pairOf(ds, split.column)) {
    if (usePair.getState().error) usePair.setState({ error: null });
    return;
  }
  if ((ds.native?.pageStep ?? 1) > 1) return usePair.setState({ progress: null, error: { kind: 'thinned' } });
  const job = (running = { ds, column: split.column, ctl: new AbortController() });
  usePair.setState({ progress: 0, error: null });
  void (async () => {
    try {
      const [{ preparePair, runPair }, { stillWaiting }] = await Promise.all([import('./pairRun'), import('./run')]);
      if (job.ctl.signal.aborted) return;
      const each = !!split.pair!.each;
      const p = preparePair(ds, split.pair!.groups, split.pair!.areas, each);
      if (p.error) {
        running = null;
        // A column that waits in the files is on its way now: looked at again when it is here.
        if (stillWaiting(p.p.groupErrors).length) return;
        return usePair.setState({ progress: null, error: { kind: 'expr', at: p.error } });
      }
      const tally = { multi: 0 };
      const codes = await runPair(ds, p, { signal: job.ctl.signal, tally, onProgress: (progress) => running === job && usePair.setState({ progress }) });
      if (running !== job) return;
      running = null;
      keepPair(ds, job.column, codes, each ? { groups: split.pair!.groups.length, multi: tally.multi } : undefined);
      usePair.setState({ progress: null, error: null });
      // Set anew, so whatever draws from the rule looks at it again.
      const now = wanted(useStore.getState());
      if (now?.column === job.column) useStore.getState().setSplit({ ...now });
    } catch (e) {
      if (running !== job) return;
      running = null;
      if ((e as Error).name !== 'AbortError') {
        console.error(e);
        usePair.setState({ progress: null, error: { kind: 'failed' } });
      }
    }
  })();
}

useStore.subscribe((s, prev) => {
  if (s.split !== prev.split || s.mode !== prev.mode || s.dataset !== prev.dataset) look();
});
useColumnStore.subscribe((s, prev) => {
  if (s.version !== prev.version) look();
});
look();
