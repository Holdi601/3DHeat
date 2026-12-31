/** The codes of two groups (`pairRun.ts`), a chunk at a time. */

import type { Chunk } from './engine';
import { pairCodes, pairState, type PairJob, type PairState } from './pairRun';

type Msg = { type: 'start'; job: PairJob } | { type: 'chunk'; at: number; chunk: Chunk };

const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as { postMessage: (m: unknown, t: Transferable[]) => void }).postMessage(m, transfer);
let st: PairState | null = null;

self.onmessage = (e: MessageEvent<Msg>) => {
  const m = e.data;
  try {
    if (m.type === 'start') st = pairState(m.job);
    else if (st) {
      const codes = pairCodes(st, m.chunk);
      post({ at: m.at, codes, multi: st.multi }, [codes.buffer]);
    }
  } catch (err) {
    post({ error: String((err as Error)?.message ?? err) });
  }
};
