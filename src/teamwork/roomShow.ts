/** A room of the list as something to go to and to draw: the entry's own marks, and the whole room in the picture. Pure. */

import { boxOf } from './floor';
import type { Finding, RoomLog, TeamReport } from './types';

export const roomId = (l: Pick<RoomLog, 'round' | 'side' | 'room'>): string => `room-${l.round}-${l.side}-${l.room}`;

export function roomFinding(rep: TeamReport, l: RoomLog): Finding {
  const p = rep.plan!;
  const nodes: number[] = [];
  for (let n = 0; n < p.n; n++) if (p.room[n] === l.room) nodes.push(n);
  const door = rep.doors[l.door];
  const entry = rep.findings.find((f) => f.kind === 'entry' && f.round === l.round && f.side === l.side && !!door && f.facts.door === door.name && Math.abs(f.t - l.t) < 3);
  return {
    id: roomId(l),
    kind: 'entry',
    tone: 'fact',
    round: l.round,
    t: l.t,
    t0: l.t,
    t1: l.t1,
    side: l.side,
    people: l.people,
    facts: { room: l.room, ...(door ? { door: door.name, source: door.source } : {}) },
    numbers: [],
    // No squares of its own: what nobody looked at is painted as it is at each moment.
    marks: [...(entry?.marks ?? []), { kind: 'floor', nodes: [], box: boxOf(p, nodes), tone: 'fact' }],
    at: door?.at ?? p.rooms[l.room].at,
    weight: 0,
  };
}
