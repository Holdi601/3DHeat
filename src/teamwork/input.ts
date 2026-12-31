/** The rows read (`read.ts`) as people, tracks and events by round (`types.ts`). Runs in the worker. Pure. */

import { SETTLE } from '../data/deaths';
import { KINDS, type Rows } from './read';
import { S_DOWN, type EventKind, type Person, type TeamEvent, type TeamInput, type Track } from './types';

/** Samples closer than this say nothing more, s. */
const FINE = 1 / 35;

export interface TeamRows {
  input: TeamInput;
  /** Per person of the input its index in the data's own people. */
  source: number[];
}

export function inputOf(r: Rows): TeamRows {
  const K = Object.fromEntries(KINDS.map((k, i) => [k, i])) as Record<(typeof KINDS)[number], number>;
  // A person is one per side: sides change at half-time, and a side is what makes a team here.
  const ids = new Map<number, number>();
  const people: Person[] = [];
  const source: number[] = [];
  const word = (s: number) => r.sides[s]?.word ?? null;
  const who = (person: number, side: number): number => {
    const key = person * 65536 + side;
    let i = ids.get(key);
    if (i === undefined) {
      i = people.length;
      ids.set(key, i);
      people.push({ name: r.names[person], side, role: word(side) === 'civilian' ? 'civilian' : 'team', ...((steered.get(person) ?? 0) > 0 ? { ai: true } : {}) });
      source.push(person);
    }
    return i;
  };

  const steered = new Map<number, number>();
  for (let i = 0; i < r.n; i++) if (r.kind[i] === K.position) steered.set(r.person[i], (steered.get(r.person[i]) ?? 0) + (r.ai[i] ? 1 : -1));

  // Which side each was on in each round: from the positions, most of them.
  const count = new Map<string, Map<number, number>>();
  for (let i = 0; i < r.n; i++) {
    if (r.kind[i] !== K.position) continue;
    const k = `${r.round[i]}|${r.person[i]}`;
    const m = count.get(k) ?? new Map<number, number>();
    m.set(r.side[i], (m.get(r.side[i]) ?? 0) + 1);
    count.set(k, m);
  }
  const sideOf = new Map<string, number>();
  for (const [k, m] of count) sideOf.set(k, [...m].sort((a, b) => b[1] - a[1])[0][0]);
  const at = (round: number, person: number): number => {
    const s = person < 0 ? undefined : sideOf.get(`${round}|${person}`);
    return s === undefined ? -1 : who(person, s);
  };

  // `hit` rows are written by who shot or by who was hit: the kills beside them tell which, or who fired just before.
  let byVictim = 0;
  let byShooter = 0;
  const kills: number[] = [];
  const shots: number[] = [];
  for (let i = 0; i < r.n; i++) if (r.kind[i] === K.shot) shots.push(i);
  const fired = (person: number, i: number) => shots.some((k) => r.person[k] === person && r.round[k] === r.round[i] && r.t[i] - r.t[k] < 0.3 && r.t[k] - r.t[i] < 0.05);
  for (let i = 0; i < r.n; i++) if (r.kind[i] === K.kill && r.other[i] >= 0) kills.push(i);
  for (let i = 0; i < r.n; i++) {
    if (r.kind[i] !== K.hit || r.other[i] < 0) continue;
    for (const k of kills) {
      if (Math.abs(r.t[k] - r.t[i]) > 0.25 || r.round[k] !== r.round[i]) continue;
      if (r.person[k] === r.other[i] && r.other[k] === r.person[i]) byVictim++;
      if (r.person[k] === r.person[i] && r.other[k] === r.other[i]) byShooter++;
    }
  }
  if (byVictim === byShooter)
    for (let i = 0, n = 0; i < r.n && n < 200; i++) {
      if (r.kind[i] !== K.hit || r.other[i] < 0) continue;
      n++;
      if (fired(r.other[i], i)) byVictim++;
      if (fired(r.person[i], i)) byShooter++;
    }
  const victims = byVictim > byShooter;

  const events: TeamEvent[] = [];
  const add = (i: number, kind: EventKind, by: number, to: number, door?: string) =>
    events.push({ t: r.t[i], round: r.round[i], kind, by: at(r.round[i], by), to: at(r.round[i], to), ...(door ? { door } : {}), ...(Number.isNaN(r.turn[i]) ? {} : { turn: r.turn[i], hinge: [r.p[i * 3], r.p[i * 3 + 2]] }) });
  for (let i = 0; i < r.n; i++) {
    const k = r.kind[i];
    if (k === K.position) continue;
    const [p, o] = [r.person[i], r.other[i]];
    if (k === K.shot) add(i, 'shot', p, -1);
    else if (k === K.hit) victims ? add(i, 'hit', o, p) : add(i, 'hit', p, o);
    else if (k === K.hurt) add(i, 'hit', o, p);
    else if (k === K.kill || k === K.down || k === K.cuff) add(i, KINDS[k] as EventKind, p, o);
    else if (k === K.death) add(i, 'kill', o, p);
    else if (k === K.doorOpen || k === K.doorClose) add(i, KINDS[k] as EventKind, p, -1, r.doorNames[r.door[i]]);
  }
  events.sort((a, b) => a.t - b.t);
  // One death told by both, and one laid at the dead person's own door beside its real cause: once each.
  const kept: TeamEvent[] = [];
  for (const e of events) {
    if (e.kind !== 'kill') {
      kept.push(e);
      continue;
    }
    if (e.to < 0) continue;
    const had = kept.find((x) => x.kind === 'kill' && x.round === e.round && x.to === e.to && e.t - x.t < 1);
    if (!had) kept.push({ ...e });
    else if ((had.by < 0 || had.by === had.to) && e.by >= 0) had.by = e.by;
  }

  const back = new Map<string, number[]>();
  const returned = (round: number, person: number, t: number) => {
    const k = `${round}|${person}`;
    const l = back.get(k);
    if (l) l.push(t);
    else back.set(k, [t]);
  };
  // To the clock of the rows (32 bits): the row that says so is the first one alive.
  for (const [round, person, t] of r.back) returned(round, person, Math.fround(t));
  for (let i = 0; i < r.n; i++) if (r.kind[i] === K.back) returned(r.round[i], r.person[i], r.t[i]);

  const tracks: Track[][] = r.rounds.map(() => []);
  const lists = new Map<string, number[]>();
  for (let i = 0; i < r.n; i++) {
    if (r.kind[i] !== K.position || !Number.isFinite(r.p[i * 3])) continue;
    const k = `${r.round[i]}|${r.person[i]}`;
    let l = lists.get(k);
    if (!l) lists.set(k, (l = []));
    const j = l.length ? l[l.length - 1] : -1;
    if (j >= 0 && r.t[i] - r.t[j] < FINE && r.state[i] === r.state[j] && r.hold[i] === r.hold[j]) continue;
    if (j >= 0 && r.t[i] <= r.t[j]) continue;
    l.push(i);
  }
  for (const [k, l] of lists) {
    const [round, person] = k.split('|').map(Number);
    const n = l.length;
    if (n < 2) continue;
    const me = at(round, person);
    // Down from a death until the data says they are back; where it never does, to the end of the round.
    const returns = back.get(k)?.sort((a, b) => a - b) ?? [];
    const gone = kept.flatMap((e) => (e.kind === 'kill' && e.round === round && e.to === me ? [[e.t, returns.find((t) => t > e.t + SETTLE) ?? Infinity]] : []));
    const tr: Track = { person: me, t: new Float32Array(n), p: new Float32Array(n * 3), yaw: new Float32Array(n), pitch: new Float32Array(n), state: new Uint8Array(n), hold: new Uint8Array(n) };
    l.forEach((i, q) => {
      tr.t[q] = r.t[i];
      tr.p.set(r.p.subarray(i * 3, i * 3 + 3), q * 3);
      tr.yaw[q] = r.yaw[i];
      tr.pitch[q] = r.pitch[i];
      tr.state[q] = r.state[i] | (gone.some(([from, to]) => r.t[i] >= from && r.t[i] < to) ? S_DOWN : 0);
      tr.hold[q] = r.hold[i];
    });
    tracks[round].push(tr);
  }
  // Police and their like are the ones judged where the recording names suspects; else every team.
  const team = r.sides.flatMap((s, i) => (s.word === 'team' ? [i] : []));
  const others = r.sides.some((s) => s.word === 'suspect' || s.word === 'civilian');
  const judged = team.length && others ? team : [...new Set(people.filter((p) => p.role === 'team').map((p) => p.side))];
  return { input: { people, rounds: r.rounds, tracks, events: kept, sides: r.sides.map((s) => s.name), judged, hasStates: r.hasStates, hasHold: r.hasHold }, source };
}
