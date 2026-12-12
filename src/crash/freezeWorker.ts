/**
 * The freeze watchdog's worker (`freezeWatch.ts`): the page's heartbeat in, a record while the page is stuck
 * (`freezeRecords.ts`), and word back once it answers again.
 */

import { idbFreezeStore } from './freezeRecords';
import { BEAT_MS, onBeat, onTick, watchState, type WatchAction } from './freezeWatch';

const store = idbFreezeStore();
let page = '';
const state = watchState(Date.now());

function act(a: WatchAction, now: number): void {
  if (!page) return;
  if (a.do === 'record') void store.put({ page, since: a.since, updated: now });
  else if (a.do === 'recovered') {
    void store.remove(page);
    (self as unknown as Worker).postMessage({ recovered: a.ms });
  }
}

self.onmessage = (e: MessageEvent<{ page?: string; now?: number; beat?: number; visible?: boolean }>) => {
  const d = e.data ?? {};
  const now = Date.now();
  if (typeof d.page === 'string') {
    page = d.page;
    Object.assign(state, watchState(now, d.visible !== false));
    return;
  }
  if (typeof d.beat === 'number') act(onBeat(state, now, d.visible !== false), now);
};

setInterval(() => {
  const now = Date.now();
  act(onTick(state, now), now);
}, BEAT_MS);
