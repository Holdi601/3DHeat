/**
 * The page's side of the team debrief: the rows and the level near the people are copied a slice a frame, a worker
 * measures, and the answer is kept for the match it is about.
 */

import { create } from 'zustand';
import { ensureColumns } from '../data/columnStore';
import { inFrames, type SliceJob } from '../data/slices';
import type { ModelLevel } from '../render/level';
import { rowsOf } from '../state/lineage';
import { useStore } from '../state/store';
import type { Dataset } from '../state/types';
import { cropLevel } from './crop';
import { floorFor } from './floorNow';
import { useTeamLines } from './lines';
import { useTeamMoments } from './moments';
import { readRows, rowsBuffers, teamColumns } from './read';
import type { Finding } from './types';
import type { TeamAnswer } from './worker';

export interface TeamDone extends TeamAnswer {
  /** Whose rows (`rowsOf`), and the level it was measured against. */
  of: Dataset;
  level: unknown;
  upm: number;
  /** Per round its session in the data (-1 without sessions). */
  sessions: number[];
  /** Per finding the data row of its first person nearest its moment, -1 none. */
  rows: Int32Array;
}

interface TeamworkState {
  state: 'idle' | 'running' | 'done' | 'failed';
  progress: number;
  done: TeamDone | null;
  /** The finding shown. */
  picked: string | null;
}
export const useTeamwork = create<TeamworkState>(() => ({ state: 'idle', progress: 0, done: null, picked: null }));

/** The stops of the docks' arrows: what is worth a look or went well, and a squad's entries; one stop for all at one moment. */
export function momentsOf(findings: readonly Finding[], versus: boolean): number[] {
  const out: number[] = [];
  findings.forEach((f, i) => {
    if (f.tone === 'fact' && (versus || f.kind !== 'entry')) return;
    const last = findings[out[out.length - 1]];
    if (!last || last.round !== f.round || f.t - last.t >= 1) out.push(i);
  });
  return out;
}

/** The data's rows of the findings' first people at their moments. */
export function* rowsAt(d: Dataset, findings: readonly Finding[], source: readonly number[]): SliceJob<Int32Array> {
  const out = new Int32Array(findings.length).fill(-1);
  const time = d.time;
  const ids = d.personId;
  if (!time || !ids) return out;
  for (let k = 0; k < findings.length; k++) {
    if (k % 8 === 7) yield;
    const f = findings[k];
    const who = source[f.people[0]];
    let lo = 0;
    let hi = d.count;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (time[m] < f.t) lo = m + 1;
      else hi = m;
    }
    let a = lo - 1;
    let b = lo;
    for (const end = Math.max(-1, lo - 20000); a > end && ids[a] !== who; ) a--;
    for (const end = Math.min(d.count, lo + 20000); b < end && ids[b] !== who; ) b++;
    const before = a >= 0 && ids[a] === who ? f.t - time[a] : Infinity;
    const after = b < d.count && ids[b] === who ? time[b] - f.t : Infinity;
    if (Math.min(before, after) < Infinity) out[k] = before < after ? a : b;
  }
  return out;
}

let run = 0;
let worker: Worker | null = null;

function stop(): void {
  run++;
  worker?.terminate();
  worker = null;
}

/** Puts the debrief away: another match, another level, or the user's cancel. */
export function clearTeamwork(): void {
  stop();
  useTeamwork.setState({ state: 'idle', progress: 0, done: null, picked: null });
  useTeamMoments.setState({ moments: null });
  floorFor(null);
  useTeamLines.getState().set(null);
}

/** Measures the match played. */
export async function runTeamwork(): Promise<void> {
  clearTeamwork();
  const id = run;
  const s0 = useStore.getState();
  if (!s0.dataset) return;
  useTeamwork.setState({ state: 'running' });
  const live = () => id === run;
  const step = (progress: number) => live() && useTeamwork.setState({ progress });
  try {
    await ensureColumns(teamColumns());
    if (!live()) return;
    const s = useStore.getState();
    const d = s.dataset;
    if (!d || rowsOf(d) !== rowsOf(s0.dataset)) return clearTeamwork();
    const level = s.level?.kind === 'model' ? (s.level as unknown as ModelLevel) : null;
    const rows = await inFrames(readRows(d, s.team.session));
    if (!live()) return;
    if (!rows?.n) throw new Error('no rows');
    step(0.05);
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker = w;
    const told = new Promise<TeamAnswer>((resolve, reject) => {
      w.onmessage = (ev: MessageEvent<{ progress?: number; answer?: TeamAnswer; error?: string }>) => {
        if (ev.data.progress !== undefined) step(0.1 + 0.88 * ev.data.progress);
        else if (ev.data.answer) resolve(ev.data.answer);
        else reject(new Error(ev.data.error ?? 'failed'));
      };
      w.onerror = (e) => reject(new Error(e.message || 'worker'));
    });
    // It may fail while the level is still on its way; `await told` below says so then.
    told.catch(() => undefined);
    const shape = level ? await inFrames(cropLevel(level, rows, (piece) => live() && w.postMessage({ piece }, [piece.buffer as ArrayBuffer]))) : null;
    if (!live()) return;
    step(0.1);
    const { upm, sessionOf } = rows;
    const leaves = shape?.leaves.map((l) => l.tris.buffer as ArrayBuffer) ?? [];
    w.postMessage({ rows, shape }, [...rowsBuffers(rows), ...(shape ? [...shape.vertices, ...shape.indices, ...shape.glass].map((a) => a.buffer as ArrayBuffer) : []), ...leaves]);
    const answer = await told;
    if (!live()) return;
    worker?.terminate();
    worker = null;
    const at = await inFrames(rowsAt(d, answer.report.findings, answer.source));
    if (!live()) return;
    const done: TeamDone = { ...answer, of: rowsOf(d), level: s.level, upm, sessions: sessionOf, rows: at };
    const stops = momentsOf(answer.report.findings, answer.versus);
    useTeamwork.setState({ state: 'done', progress: 1, done, picked: null });
    floorFor(done);
    useTeamMoments.setState({
      moments: { of: done.of, times: Float64Array.from(stops, (i) => answer.report.findings[i].t), rows: Int32Array.from(stops, (i) => at[i]), sessions: Int32Array.from(stops, (i) => sessionOf[answer.report.findings[i].round] ?? -1) },
    });
  } catch (e) {
    if (!live()) return;
    stop();
    console.warn('team debrief', e);
    useTeamwork.setState({ state: 'failed', progress: 0 });
  }
}
