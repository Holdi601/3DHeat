/**
 * The figure overlay's worker (`overlayBuild.ts`): takes the blocks the page reads, then sorts and
 * finishes the dataset here, off the page, and hands it back by transfer.
 */

import { sealDataset } from '../data/datasetBuffers';
import { OverlaySink, type OverlayWorkerRequest, type OverlayWorkerResponse } from './overlayWorkerCore';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const sink = new OverlaySink();
const post = (r: OverlayWorkerResponse, transfer?: Transferable[]) => (transfer ? ctx.postMessage(r, transfer) : ctx.postMessage(r));

ctx.onmessage = (ev: MessageEvent<OverlayWorkerRequest>) => {
  const m = ev.data;
  try {
    if (m.kind === 'block') {
      sink.append(m);
      return post({ kind: 'took' });
    }
    const d = sink.finish(m.name, (key, done, total) => post({ kind: 'phase', key, done, total }));
    if (!d) return post({ kind: 'error', message: 'no rows' });
    const { dataset, transfer } = sealDataset(d);
    post({ kind: 'done', dataset }, transfer);
  } catch (e) {
    post({ kind: 'error', message: String((e as Error)?.stack ?? (e as Error)?.message ?? e).slice(0, 1000) });
  }
};
