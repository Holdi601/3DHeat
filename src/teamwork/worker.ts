/** The team debrief's worker: rows and level near the people in, findings out. */

import { analyseTeam } from './analyse';
import { joinShape, type ShapePieces } from './crop';
import { inputOf } from './input';
import type { Rows } from './read';
import type { Shape } from './sight';
import type { Person, Round, TeamReport } from './types';

export interface TeamAnswer {
  report: TeamReport;
  people: Person[];
  /** Per person its index in the data's own people. */
  source: number[];
  rounds: Round[];
  sides: string[];
  /** Both sides are judged: a match between teams. */
  versus: boolean;
}

export function answerOf(rows: Rows, shape: Shape | null, progress?: (f: number) => void): TeamAnswer {
  const { input, source } = inputOf(rows);
  return { report: analyseTeam(input, shape, progress), people: input.people, source, rounds: input.rounds, sides: input.sides, versus: input.judged.length > 1 };
}

/** The arrays of a report, handed over and not copied: the page would copy them in one frame. */
export function reportBuffers(r: TeamReport): ArrayBuffer[] {
  const all = [r.plan ?? {}, ...r.watch].flatMap((o) => Object.values(o).flatMap((v) => (ArrayBuffer.isView(v) ? [v] : Array.isArray(v) ? v.filter((x) => ArrayBuffer.isView(x)) : [])));
  return [...new Set(all.map((a) => (a as Uint8Array).buffer as ArrayBuffer))];
}

if (typeof self !== 'undefined' && typeof window === 'undefined' && 'postMessage' in self) {
  const port = self as unknown as Worker;
  /** The level's pieces so far, sent ahead of the rest. */
  const vertices: Float32Array[] = [];
  const indices: Uint32Array[] = [];
  self.onmessage = (ev: MessageEvent<{ piece: Float32Array | Uint32Array } | { rows: Rows; shape: ShapePieces | null }>) => {
    if ('piece' in ev.data) {
      if (ev.data.piece instanceof Float32Array) vertices.push(ev.data.piece);
      else indices.push(ev.data.piece);
      return;
    }
    const { rows, shape } = ev.data;
    try {
      const whole = shape && joinShape({ ...shape, vertices: [...vertices, ...shape.vertices], indices: [...indices, ...shape.indices] });
      const answer = answerOf(rows, whole, (progress) => port.postMessage({ progress }));
      port.postMessage({ answer }, reportBuffers(answer.report));
    } catch (e) {
      port.postMessage({ error: e instanceof Error ? e.message : String(e) });
    }
  };
}
