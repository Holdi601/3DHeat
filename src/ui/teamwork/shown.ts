/** What is drawn of a finding of the team debrief, and from where it is looked at. */

import type { TeamDone } from '../../teamwork/client';
import { floorPicked } from '../../teamwork/floorNow';
import { teamLines, useTeamLines } from '../../teamwork/lines';
import { coloursOf } from '../../teamwork/paint';
import { roomFinding, roomId } from '../../teamwork/roomShow';
import type { Finding, V3 } from '../../teamwork/types';
import { labelsOf } from './say';

/** Where to look at a finding from above: the middle of what is drawn, how far off, and the height the level is cut at, m. */
export function framing(f: Finding): { at: V3; dist: number; cut: number; heading: [number, number] } {
  const pts: V3[] = f.marks.flatMap((m): V3[] => (m.kind === 'line' || m.kind === 'door' ? [m.a, m.b] : m.kind === 'path' ? m.points : m.kind === 'angle' ? [m.from, ...m.rim] : m.kind === 'number' ? [m.at] : m.kind === 'floor' ? m.box : []));
  if (!pts.length) pts.push(f.at);
  const lo = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k])));
  const hi = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])));
  const at: V3 = [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
  const span = Math.hypot(hi[0] - lo[0], hi[2] - lo[2]);
  // Along the way they went or the line drawn, so the first in is the nearest.
  const x = at[0] - f.at[0];
  const z = at[2] - f.at[2];
  const d = Math.hypot(x, z);
  return { at, dist: Math.min(60, Math.max(8, span * 1.15)), cut: Math.max(f.at[1] + 2.2, hi[1] + 0.3), heading: d > 0.3 ? [x / d, z / d] : [0, -1] };
}

/** Its lines, its names and its squares of floor. */
export function showMarks(done: TeamDone, f: Finding): void {
  useTeamLines.getState().set(teamLines(f, done.upm, coloursOf(done.report), labelsOf(done, f)));
  floorPicked(f);
}

/** The finding, or the room of the list, that is called so. */
export function findingOf(done: TeamDone, id: string): Finding | null {
  const { report } = done;
  const room = report.rooms.find((l) => roomId(l) === id);
  return report.findings.find((f) => f.id === id) ?? (room && report.plan ? roomFinding(report, room) : null);
}
