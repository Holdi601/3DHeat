/** The insight pass (`pass.ts`) and detectors (`engine.ts`), fed chunk by chunk by `run.ts`; the behaviour analysis has a worker of its own (`behaviour/worker.ts`). */

import type { CompareScope } from '../volumes/compare';
import type { FightTable } from './fights';
import type { InsightNames } from './detectors';
import { finishInsights, type ReportInfo } from './engine';
import { createInsightJob, stepInsight, stepLevel, type InsightChunk, type InsightJob, type InsightMeta } from './pass';
import { BagReader, type Bag } from './core/bag';
import { restoreInsight, restoreLens } from './core/restore';
import { createLensJob, safeFinishLens, stepLens, stepLensLevel, type LensJob, type LensOptions } from './lensMetrics';

type Msg =
  | { type: 'start'; meta: InsightMeta; scope: CompareScope; lens: LensOptions }
  | { type: 'level'; v: Float32Array; stride: number }
  | { type: 'chunk'; chunk: InsightChunk }
  | { type: 'counted'; bag: Bag }
  | { type: 'finish'; names: InsightNames; info: ReportInfo; fights: FightTable | null };

let job: InsightJob | null = null;
let lens: LensJob | null = null;

self.onmessage = (e: MessageEvent<Msg>) => {
  const m = e.data;
  if (m.type === 'start') {
    job = createInsightJob(m.meta, m.scope);
    lens = createLensJob(m.meta, m.scope, m.lens);
  }
  else if (m.type === 'level' || m.type === 'chunk') {
    if (job) {
      if (m.type === 'level') {
        stepLevel(job, m.v, m.stride);
        if (lens) stepLensLevel(lens, m.v, m.stride);
      } else {
        stepInsight(job, m.chunk);
        if (lens) stepLens(lens, m.chunk);
      }
    }
    self.postMessage({ type: 'ack' });
  } else if (m.type === 'counted') {
    // Counted already, over rows that are not here (`core/run.ts`).
    const b = new BagReader(m.bag);
    if (job) restoreInsight(job, b);
    if (lens) restoreLens(lens, b);
    self.postMessage({ type: 'ack' });
  } else if (job) {
    const report = finishInsights(job, m.names, m.info, undefined, m.fights);
    if (lens) report.lens = safeFinishLens(lens, job, m.names.teams);
    job = null;
    lens = null;
    self.postMessage({ type: 'done', value: report });
  }
};
