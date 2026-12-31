/**
 * The search's own thread: puts the data together from the page's copies (`parcel.ts`) and runs the search's steps on
 * it (`../run.ts`), a few milliseconds at a time so its own workers are fed in between.
 */

import type { ModelLevel } from '../../render/level';
import type { Dataset } from '../../state/types';
import type { CompareScope } from '../../volumes/compare';
import { searchSteps, storySteps, type Counted, type SearchPlace, type SearchProgress, type StoryPick } from '../run';
import type { Bag } from '../core/bag';
import type { CoreSearch } from '../core/few';
import { sidesOf, type CountPlan, type DuelPlan } from '../core/plan';
import { FewOfMany, type ManyRows } from '../many/few';
import type { InsightReport } from '../types';
import { toldFromFew } from './quick';
import { Missing, Receiver, type ParcelPart, type Which } from './parcel';

export type ToSearch = ParcelPart | { type: 'search'; of: Which; scope: CompareScope; pick?: StoryPick; level: number; counted?: boolean } | { type: 'here'; of: Which; column: string } | { type: 'counting'; fraction: number } | { type: 'counted'; bag: Bag } | { type: 'near' } | { type: 'many'; scope: CompareScope; pick?: StoryPick; about: ManyRows } | { type: 'answer'; id: number; bag?: Bag; why?: string };
/** A step asked of the app's core by the thread itself. */
export type CoreAsk = { step: 'keep'; plan: Parameters<CoreSearch['keep']>[0] } | { step: 'gather'; names: string[]; added: boolean } | { step: 'count'; plan: CountPlan } | { step: 'duels'; plan: DuelPlan };
export type FromSearch =
  | { type: 'ask'; id: number; ask: CoreAsk }
  | { type: 'learnt'; column: string }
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

/** The few rows of many recordings, which this thread asks for itself. */
let many: FewOfMany | null = null;

const need = async (of: Which, column: string): Promise<void> => {
  if (many) {
    post({ type: 'learnt', column });
    return many.fill(of as 'all' | 'near', [column]);
  }
  return new Promise<void>((r) => {
    const key = `${of} ${column}`;
    waiting.set(key, [...(waiting.get(key) ?? []), r]);
    post({ type: 'need', of, column });
  });
};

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

/** The core, asked from here. */
const answers = new Map<number, { ok: (b: Bag) => void; no: (e: Error) => void; onProgress?: (fraction: number) => void }>();
let asks = 0;
const askCore = (ask: CoreAsk, onProgress?: (fraction: number) => void) =>
  new Promise<Bag>((ok, no) => {
    answers.set(++asks, { ok, no, onProgress });
    post({ type: 'ask', id: asks, ask });
  });
const AWAY: CoreSearch = {
  keep: (plan, onProgress) => askCore({ step: 'keep', plan }, onProgress),
  gather: (names, added) => askCore({ step: 'gather', names, added }),
  count: (plan, onProgress) => askCore({ step: 'count', plan }, onProgress),
  duels: (plan) => askCore({ step: 'duels', plan }),
  close: () => {},
};

/** Many recordings laid end to end in the core: their few rows are put together here. */
async function searchMany(m: Extract<ToSearch, { type: 'many' }>): Promise<void> {
  try {
    many = new FewOfMany(box.sets.few!, AWAY, m.about);
    const rows = await many.pick((v) => post({ type: 'progress', progress: { part: 'read', fraction: v, all: 0.2 * v } }));
    await search(m, rows, null, {
      count(plan, onProgress) {
        if (m.about.teams) plan.columns.sides = sidesOf(m.about.teams);
        return AWAY.count(plan, onProgress);
      },
      near: (plan) => many!.around(plan),
    });
  } catch (e) {
    post({ type: 'failed', message: String((e as Error)?.message ?? e) });
  }
}

async function search(m: { scope: CompareScope; pick?: StoryPick }, rows: Dataset, vertices: Float32Array | null, counted?: Counted): Promise<void> {
  const level = vertices ? ({ kind: 'model', vertices } as unknown as ModelLevel) : null;
  try {
    const report = await searchSteps(
      rows,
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
        counted,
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
  if (m.type === 'search') void (m.of === 'few' ? quick(m) : search(m, box.sets.all!, m.level >= 0 ? (box.array(m.level) as Float32Array) : null, m.counted ? CORE : undefined));
  else if (m.type === 'many') void searchMany(m);
  else if (m.type === 'here') {
    const key = `${m.of} ${m.column}`;
    const list = waiting.get(key) ?? [];
    waiting.delete(key);
    for (const go of list) go();
  } else if (m.type === 'answer') {
    const a = answers.get(m.id)!;
    answers.delete(m.id);
    if (m.bag) a.ok(m.bag);
    else a.no(new Error(m.why));
  } else if (m.type === 'counting') {
    // One step of many recordings at a time, or the count of a load.
    for (const a of answers.values()) a.onProgress?.(m.fraction);
    asked.counting?.(m.fraction);
  }
  else if (m.type === 'counted') asked.counted?.(m.bag);
  else if (m.type === 'near') asked.near?.();
  else box.take(m);
};
