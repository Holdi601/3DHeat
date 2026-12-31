/**
 * The search's own thread: puts the data together from the page's copies (`parcel.ts`) and runs the search's steps on
 * it (`../run.ts`), a few milliseconds at a time so its own workers are fed in between.
 */

import type { ModelLevel } from '../../render/level';
import type { CompareScope } from '../../volumes/compare';
import { searchSteps, storySteps, type Counted, type SearchPlace, type SearchProgress, type StoryPick } from '../run';
import type { Bag } from '../core/bag';
import type { CountPlan, DuelPlan } from '../core/plan';
import type { InsightReport } from '../types';
import { toldFromFew } from './quick';
import { Missing, Receiver, type ParcelPart, type Which } from './parcel';

export type ToSearch = ParcelPart | { type: 'search'; of: Which; scope: CompareScope; pick?: StoryPick; level: number; counted?: boolean } | { type: 'here'; of: Which; column: string } | { type: 'counting'; fraction: number } | { type: 'counted'; bag: Bag } | { type: 'near' };
export type FromSearch =
  | { type: 'need'; of: Which; column: string }
  | { type: 'count'; plan: CountPlan }
  | { type: 'around'; plan: DuelPlan }
  | { type: 'progress'; progress: SearchProgress }
  | { type: 'partial'; report: InsightReport }
  | { type: 'done'; report: InsightReport }
  | { type: 'failed'; message: string };

const post = (m: FromSearch) => self.postMessage(m);
const box = new Receiver();
const waiting = new Map<string, (() => void)[]>();

/** Milliseconds of work before the messages that came meanwhile are read. */
const SLICE_MS = 6;
const turns = new MessageChannel();
const nextTurn: (() => void)[] = [];
turns.port1.onmessage = () => nextTurn.shift()?.();
const turn = () =>
  new Promise<void>((r) => {
    nextTurn.push(r);
    turns.port2.postMessage(0);
  });

const need = (of: Which, column: string) =>
  new Promise<void>((r) => {
    const key = `${of} ${column}`;
    waiting.set(key, [...(waiting.get(key) ?? []), r]);
    post({ type: 'need', of, column });
  });

const HERE: SearchPlace = {
  async run(make) {
    for (;;) {
      const g = make();
      try {
        for (;;) {
          const end = performance.now() + SLICE_MS;
          for (;;) {
            const r = g.next();
            if (r.done) return r.value;
            if (performance.now() >= end) break;
          }
          await turn();
        }
      } catch (e) {
        // A column nobody thought of: asked for, and the step begun again.
        if (!(e instanceof Missing)) throw e;
        await need(e.of, e.column);
      }
    }
  },
};

/** What the few rows told already, until the search over all of them has told it again. */
let early: InsightReport | null = null;
let all = false;

/** The match story from the few rows it is told from (`quick.ts`): the first findings. */
async function quick(m: Extract<ToSearch, { type: 'search' }>): Promise<void> {
  try {
    const r = await storySteps(box.sets.few!, m.scope, { pick: m.pick }, HERE);
    r.insights = r.insights.filter(toldFromFew);
    if (!r.insights.length || all) return;
    early = r;
    post({ type: 'partial', report: r });
  } catch (e) {
    // The search itself tells it again.
    console.warn('insights: no first findings', e);
  }
}

/** What the page asks the app's core for (`../core/run.ts`). */
const asked: { counting?: (fraction: number) => void; counted?: (b: Bag) => void; near?: () => void } = {};
const CORE: Counted = {
  count: (plan, onProgress) =>
    new Promise((r) => {
      asked.counting = onProgress;
      asked.counted = r;
      post({ type: 'count', plan });
    }),
  near: (plan) =>
    new Promise((r) => {
      asked.near = () => r(box.sets.near!);
      post({ type: 'around', plan });
    }),
};

async function search(m: Extract<ToSearch, { type: 'search' }>): Promise<void> {
  const vertices = m.level >= 0 ? (box.array(m.level) as Float32Array) : null;
  const level = vertices ? ({ kind: 'model', vertices } as unknown as ModelLevel) : null;
  try {
    const report = await searchSteps(
      box.sets.all!,
      m.scope,
      level,
      {
        pick: m.pick,
        onProgress: (progress) => post({ type: 'progress', progress }),
        onPartial: (r) => {
          all = true;
          post({ type: 'partial', report: r });
        },
        early: () => early?.insights ?? [],
        counted: m.counted ? CORE : undefined,
      },
      HERE,
    );
    post({ type: 'done', report });
  } catch (e) {
    post({ type: 'failed', message: String((e as Error)?.message ?? e) });
  }
}

self.onmessage = (e: MessageEvent<ToSearch>) => {
  const m = e.data;
  if (m.type === 'search') void (m.of === 'few' ? quick(m) : search(m));
  else if (m.type === 'here') {
    const key = `${m.of} ${m.column}`;
    const list = waiting.get(key) ?? [];
    waiting.delete(key);
    for (const go of list) go();
  } else if (m.type === 'counting') asked.counting?.(m.fraction);
  else if (m.type === 'counted') asked.counted?.(m.bag);
  else if (m.type === 'near') asked.near?.();
  else box.take(m);
};
