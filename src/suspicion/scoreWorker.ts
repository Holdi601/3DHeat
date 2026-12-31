/**
 * Judging, off the main thread: holds the results of the matches being checked (they come straight from the
 * workers that read them, through a port, so the page never handles them), adds the matches checked before, and
 * answers with the players' numbers and the few moments the panel shows.
 */

import type { MatchResult } from './analyse';
import { comparedWith, dropOld, forgetAll } from './keep';
import { DEFAULT_PRIOR, scoreAll } from './score';

export type ScoreRequest =
  | { kind: 'begin'; id: number }
  | { kind: 'port'; port: MessagePort }
  | { kind: 'score'; id: number; prior?: number; matches: number }
  | { kind: 'forget'; id: number };

let results = new Map<number, MatchResult>();
let before: MatchResult[] | null = null;
let arrived: (() => void) | null = null;

const reply = (m: unknown) => (self as unknown as Worker).postMessage(m);

self.onmessage = async (ev: MessageEvent<ScoreRequest>) => {
  const m = ev.data;
  if (m.kind === 'port') {
    m.port.onmessage = (e: MessageEvent<{ ref: number; result: MatchResult }>) => {
      results.set(e.data.ref, e.data.result);
      arrived?.();
    };
    return;
  }
  try {
    if (m.kind === 'begin') {
      results = new Map();
      before = null;
      void dropOld();
      reply({ id: m.id, ok: true });
    } else if (m.kind === 'forget') {
      before = [];
      await forgetAll();
      reply({ id: m.id, ok: true });
    } else {
      // The page counts a match as read a moment before its result is here.
      while (results.size < m.matches) await new Promise<void>((r) => (arrived = r));
      const list = [...results.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r);
      before ??= await comparedWith(list);
      reply({ id: m.id, ok: true, result: list.length ? scoreAll(list, { prior: m.prior ?? DEFAULT_PRIOR, baseline: before }) : null });
    }
  } catch (e) {
    reply({ id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
