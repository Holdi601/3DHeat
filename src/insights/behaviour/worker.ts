/** The behaviour analysis in a thread of its own: fed the same chunks as the detectors' worker (`../run.ts`). */

import type { CompareScope } from '../../volumes/compare';
import { BagReader, type Bag } from '../core/bag';
import { restoreBehaviour } from '../core/restore';
import type { LensOptions } from '../lensMetrics';
import type { InsightChunk, InsightMeta } from '../pass';
import { createBehaviourJob, finishBehaviour, stepBehaviour, type BehaviourJob } from './feed';

type Msg = { type: 'start'; meta: InsightMeta; scope: CompareScope; lens: LensOptions } | { type: 'chunk'; chunk: InsightChunk } | { type: 'counted'; bag: Bag } | { type: 'finish' };

let job: BehaviourJob | null = null;

self.onmessage = (e: MessageEvent<Msg>) => {
  const m = e.data;
  if (m.type === 'start') job = createBehaviourJob(m.meta, m.scope, m.lens);
  else if (m.type === 'chunk') {
    if (job) stepBehaviour(job, m.chunk);
    self.postMessage({ type: 'ack' });
  } else if (m.type === 'counted') {
    if (job) restoreBehaviour(job, new BagReader(m.bag));
    self.postMessage({ type: 'ack' });
  } else if (job) {
    const value = finishBehaviour(job);
    job = null;
    self.postMessage({ type: 'done', value });
  }
};
