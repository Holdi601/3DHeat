/**
 * The detector's worker: reads matches and runs every signal on them
 * (`analyse.ts`), each result kept by file so a match is read once
 * (`keep.ts`) and handed to the worker that judges (`scoreWorker.ts`); and on
 * request explains one moment (`explain.ts`).
 */

import { analyseMatch, ANALYSIS_VERSION, type MatchResult } from './analyse';
import { explainMoment, type ExplainRequest } from './explain';
import { fileKey, keepResult, keptResult } from './keep';
import { gameOf } from './registry';
import type { MatchInput } from './types';

type Request =
  | { kind: 'judge'; port: MessagePort }
  | { id: number; kind: 'analyse'; ref: number; game: string; files: File[] }
  | ({ id: number; kind: 'explain'; game: string; files: File[] } & ExplainRequest);

/** Straight to the worker that judges: results never pass through the page. */
let judge: MessagePort | null = null;

/** What the page needs of a match: whose it is and when its rounds were. */
export type MatchInfo = Pick<MatchResult, 'game' | 'match' | 'map' | 'players' | 'rounds' | 'sight' | 'clock0'>;
const infoOf = (r: MatchResult): MatchInfo => ({ game: r.game, match: r.match, map: r.map, players: r.players, rounds: r.rounds, sight: r.sight, clock0: r.clock0 });

/** The last match read, for explaining its moments without reading it again. */
let last: { key: string; input: MatchInput } | null = null;

async function load(game: string, files: File[]): Promise<MatchInput> {
  const key = fileKey(files);
  if (last?.key === key) return last.input;
  const g = gameOf(game);
  if (!g) throw new Error(`no detector for ${game}`);
  const input = await g.load(files);
  last = { key, input };
  return input;
}

self.onmessage = async (ev: MessageEvent<Request>) => {
  const msg = ev.data;
  if (msg.kind === 'judge') {
    judge = msg.port;
    return;
  }
  const done = (result: MatchResult) => {
    judge?.postMessage({ ref: msg.kind === 'analyse' ? msg.ref : -1, result });
    (self as unknown as Worker).postMessage({ id: msg.id, ok: true, result: infoOf(result) });
  };
  try {
    if (msg.kind === 'analyse') {
      const key = fileKey(msg.files);
      const hit = await keptResult(key);
      if (hit && hit.version === ANALYSIS_VERSION) {
        done(hit);
        return;
      }
      const input = await load(msg.game, msg.files);
      const result = analyseMatch(input, (done, of) => (self as unknown as Worker).postMessage({ id: msg.id, progress: done / of }));
      await keepResult(key, result);
      done(result);
    } else {
      const input = await load(msg.game, msg.files);
      (self as unknown as Worker).postMessage({ id: msg.id, ok: true, result: explainMoment(input, msg) });
    }
  } catch (e) {
    (self as unknown as Worker).postMessage({ id: msg.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
