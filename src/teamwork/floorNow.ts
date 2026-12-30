/**
 * The debrief's paint on the floor for the engine (`paint.ts`): who looks where at the moment shown, and the squares
 * the picked finding names. Asked for once a frame; the same moment gives the same array.
 */

import { create } from 'zustand';
import { floorMarks, painterOf, type Paint } from './paint';
import type { Finding, Round, TeamReport } from './types';

export interface FloorOf {
  report: TeamReport;
  rounds: Round[];
  /** Per round its session in the data, -1 without. */
  sessions: number[];
  upm: number;
}

interface FloorState {
  /** Whether the views are painted; the user's switch. */
  on: boolean;
  /** Whose views and whose open floor. */
  side: number;
  of: FloorOf | null;
  marks: Paint | null;
}
export const useTeamFloor = create<FloorState>(() => ({ on: true, side: 0, of: null, marks: null }));

/** Another debrief, or none. */
export function floorFor(of: FloorOf | null): void {
  useTeamFloor.setState({ of, marks: null, side: of?.report.watch[0]?.sides[0] ?? 0 });
}

/** The squares a finding names; its side's views from then on. */
export function floorPicked(f: Finding | null): void {
  const { of, side } = useTeamFloor.getState();
  const plan = of?.report.plan;
  const marks = f && plan ? f.marks.flatMap((m) => (m.kind === 'floor' ? [m] : [])) : [];
  useTeamFloor.setState({ marks: marks.length ? floorMarks(plan!, marks, of!.upm) : null, side: f && of?.report.watch.some((w) => w.sides.includes(f.side)) ? f.side : side });
}

/** The round shown: the session played and the time, or -1. */
export function roundAt(of: Pick<FloorOf, 'rounds' | 'sessions'>, t: number, session: number): number {
  const in_ = of.rounds.filter((r) => t >= r.t0 - 0.01 && t <= r.t1 + 0.01 && (session < 0 || of.sessions[r.id] < 0 || of.sessions[r.id] === session));
  // Several at the same time and none chosen: nobody could tell whose floor it is.
  return in_.length === 1 || (in_.length > 1 && in_.every((r) => of.sessions[r.id] === of.sessions[in_[0].id])) ? in_[in_.length - 1].id : -1;
}

let painter: { of: FloorOf; side: number; p: ReturnType<typeof painterOf> } | null = null;
export function painterNow(): ReturnType<typeof painterOf> | null {
  const { of, side } = useTeamFloor.getState();
  if (!of?.report.plan) return (painter = null);
  if (painter?.of !== of || painter.side !== side) painter = { of, side, p: painterOf(of.report, of.upm, side) };
  return painter.p;
}

let joined: { parts: (Paint | null)[]; out: Paint | null } = { parts: [], out: null };
/** What lies on the ground already with the debrief's paint after it (`t` NaN: no one moment is shown); the same arrays give the same one. */
export function withTeamFloor(base: Paint | null, t: number, session: number): Paint | null {
  const { on, of, marks } = useTeamFloor.getState();
  if (!of) return base;
  const round = on || marks ? roundAt(of, t, session) : -1;
  const views = on && round >= 0 ? painterNow()?.at(round, t) ?? null : null;
  const parts = [base, round >= 0 ? marks : null, views];
  const there = parts.filter((p): p is Paint => !!p && p.count > 0);
  if (there.length < 2) return there[0] ?? null;
  if (joined.parts.length === parts.length && joined.parts.every((p, i) => p === parts[i])) return joined.out;
  const data = new Float32Array(there.reduce((n, p) => n + p.count * 7, 0));
  let at = 0;
  for (const p of there) {
    data.set(p.data.subarray(0, p.count * 7), at);
    at += p.count * 7;
  }
  joined = { parts, out: { data, count: at / 7 } };
  return joined.out;
}
