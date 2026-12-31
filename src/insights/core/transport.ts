/**
 * A search's counts in the app's core (native/crates/core/src/search.rs): each step one request, answered when it is
 * done, with a look now and then at how far it is.
 */

import { call, coreEndpoint, type CoreEndpoint, type Reply } from '../../data/native/core';
import type { Dataset } from '../../state/types';
import type { Bag, BagEntry } from './bag';
import type { CoreSearch } from './few';

/** Milliseconds between two looks at how far a step is. */
const LOOK_MS = 250;

/** An answer's tables in a buffer of their own: it goes on to the search's thread. */
export function bagOf(r: Reply<'searchAnswer'>): Bag {
  const at = r.payloadAt + Number(r.body.data?.offset ?? 0);
  return { head: JSON.parse(r.body.head) as BagEntry[], bytes: r.frame.slice(at, at + Number(r.body.data?.length ?? 0)) };
}

/** A search over the rows of `ds.native`; `onWaiting` hears when it stands still for a game that runs, and when it goes on. */
export async function openCore(ds: Dataset, onWaiting: (waiting: boolean) => void): Promise<CoreSearch> {
  return coreSearch(await coreEndpoint(), ds.native!.handle, onWaiting);
}

export function coreSearch(core: CoreEndpoint, handle: number, onWaiting: (waiting: boolean) => void): CoreSearch {
  const token = `search-${crypto.randomUUID()}`;
  let over = false;
  let waited = false;
  const look = (stop: boolean) => call(core, { case: 'searchControl', value: { token, stop } }, 'searchStatus');
  const step = async (name: string, json: unknown, onProgress?: (fraction: number) => void): Promise<Bag> => {
    if (over) throw new DOMException('aborted', 'AbortError');
    let busy = false;
    const timer = onProgress && setInterval(() => {
      if (busy) return;
      busy = true;
      look(false).then(({ body }) => {
        if (over) return;
        if (body.waiting !== waited) onWaiting((waited = body.waiting));
        onProgress(body.fraction);
      }).catch(() => undefined).finally(() => (busy = false));
    }, LOOK_MS);
    try {
      const r = await call(core, { case: 'search', value: { token, handle: BigInt(handle), step: name, json: JSON.stringify(json) } }, 'searchAnswer');
      if (over) throw new DOMException('aborted', 'AbortError');
      return bagOf(r);
    } finally {
      clearInterval(timer);
      if (waited && !over) onWaiting((waited = false));
    }
  };
  return {
    keep: (plan, onProgress) => step('keep', plan, onProgress ?? (() => {})),
    gather: (names, added) => step('gather', { names, added }),
    duels: (plan) => step('duels', plan),
    count: (plan, onProgress) => step('count', plan, onProgress ?? (() => {})),
    close() {
      if (over) return;
      over = true;
      look(true).catch(() => undefined);
    },
  };
}
