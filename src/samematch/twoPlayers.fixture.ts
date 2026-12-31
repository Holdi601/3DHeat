/**
 * A made-up match and what each of two players' recordings of it holds, for the tests: the same walk, the same kills
 * and shots, seen from two computers whose clocks differ and that each see only who is near.
 */

import { parquetWriteBuffer } from 'hyparquet-writer';

export interface World {
  names: string[];
  teams: string[];
  length: number;
  at: (person: number, t: number) => [number, number];
  kills: { t: number; killer: number; victim: number; weapon: string }[];
  shots: { t: number; person: number; id: number; speed: number }[];
  hits: { t: number; person: number; other: number; value: number; health: number }[];
  doors: { t: number; name: string }[];
}

/** The same numbers every run. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeWorld(seed = 1, people = 8, length = 600): World {
  const r = rng(seed);
  const names = Array.from({ length: people }, (_, i) => `Player ${String.fromCharCode(65 + i)}`);
  const teams = names.map((_, i) => (i % 2 ? 'red' : 'blue'));
  const way = names.map(() => ({ cx: r() * 400 - 200, cy: r() * 400 - 200, a: 40 + r() * 80, b: 40 + r() * 80, w: 0.02 + r() * 0.04, v: 0.015 + r() * 0.04, p: r() * 6.28, q: r() * 6.28 }));
  const at = (i: number, t: number): [number, number] => {
    const k = way[i];
    return [k.cx + k.a * Math.sin(k.w * t + k.p), k.cy + k.b * Math.cos(k.v * t + k.q)];
  };
  const kills: World['kills'] = [];
  for (let t = 25 + r() * 20; t < length - 5; t += 15 + r() * 40) {
    const killer = Math.floor(r() * people);
    const victim = (killer + 1 + 2 * Math.floor(r() * (people / 2))) % people;
    kills.push({ t, killer, victim, weapon: r() > 0.5 ? 'rifle' : 'pistol' });
  }
  const shots: World['shots'] = [];
  const hits: World['hits'] = [];
  names.forEach((_, person) => {
    let id = 0;
    for (let t = 5 + r() * 10; t < length; t += 8 + r() * 25) {
      const burst = 1 + Math.floor(r() * 5);
      for (let b = 0; b < burst && t + b * 0.12 < length; b++) shots.push({ t: t + b * 0.12, person, id: id++, speed: 800 + Math.round(r() * 100) });
    }
    let health = 1000;
    for (let t = 10 + r() * 30; t < length; t += 20 + r() * 40) {
      const value = 10 + Math.round(r() * 30);
      health -= value;
      if (health > 0) hits.push({ t, person, other: (person + 1) % people, value, health });
    }
  });
  const doors: World['doors'] = [];
  for (let t = 12; t < length; t += 45 + r() * 30) doors.push({ t, name: `door ${doors.length}` });
  return { names, teams, length, at, kills, shots, hits, doors };
}

export interface View {
  /** The player who records; -1: a server that sees everybody. */
  me: number;
  /** The world's time this recording begins and ends. */
  from?: number;
  to?: number;
  /** What its clock shows when it begins, and how much faster it runs. */
  zero?: number;
  rate?: number;
  /** How far it sees others. */
  sight?: number;
  hz?: number;
  ownHz?: number;
  /** Names as this recording writes them. */
  name?: (name: string, person: number) => string;
  team?: (team: string) => string;
  /** Seconds this recording is late by at random with each event. */
  jitter?: number;
  /** Numbers of shots are its own count, not the game's. */
  ownIds?: boolean;
  match?: string;
  hints?: Record<string, unknown>;
  seed?: number;
  round?: (t: number) => number;
}

export interface Row {
  time: number;
  event: string;
  player: string;
  team: string;
  other: string;
  weapon: string;
  object: string;
  value: number;
  health: number;
  shot: number;
  x: number;
  y: number;
  z: number;
  match: string;
  round?: number;
}

export function viewRows(w: World, v: View): Row[] {
  const { me, from = 0, to = w.length, zero = 0, rate = 1, sight = 180, hz = 2, ownHz = 5, jitter = 0.02 } = v;
  const r = rng(v.seed ?? 77 + me);
  const clock = (t: number) => zero + (t - from) * rate;
  const name = (i: number) => (v.name ? v.name(w.names[i], i) : w.names[i]);
  const team = (i: number) => (v.team ? v.team(w.teams[i]) : w.teams[i]);
  const seen = (i: number, t: number) => {
    if (me < 0 || i === me) return true;
    const a = w.at(me, t);
    const b = w.at(i, t);
    return Math.hypot(a[0] - b[0], a[1] - b[1]) < sight;
  };
  const rows: Row[] = [];
  const row = (t: number, event: string, person: number, more: Partial<Row> = {}): void => {
    const p = person >= 0 ? w.at(person, t) : [0, 0];
    rows.push({ time: clock(t), event, player: person >= 0 ? name(person) : '', team: person >= 0 ? team(person) : '', other: '', weapon: '', object: '', value: NaN, health: NaN, shot: NaN, x: p[0], y: p[1], z: 0, match: v.match ?? 'made-up', ...(v.round ? { round: v.round(t) } : {}), ...more });
  };
  w.names.forEach((_, i) => {
    const step = 1 / (i === me ? ownHz : hz);
    for (let t = from + r() * step; t < to; t += step) if (seen(i, t)) row(t, 'position', i);
  });
  const late = (t: number) => t + r() * jitter;
  const during = (t: number) => t >= from && t < to - jitter;
  // The kill feed tells everybody everything.
  for (const k of w.kills) if (during(k.t)) {
    const t = late(k.t);
    row(t, 'kill', k.killer, { other: name(k.victim), weapon: k.weapon });
    row(t, 'death', k.victim, { other: name(k.killer), weapon: k.weapon });
  }
  let n = 0;
  for (const s of w.shots) if (during(s.t) && seen(s.person, s.t)) row(late(s.t), 'shot', s.person, { value: s.speed, shot: v.ownIds ? 1000 * (me + 2) + n++ : s.id });
  for (const h of w.hits) if (during(h.t) && seen(h.person, h.t)) row(late(h.t), 'hurt', h.person, { other: name(h.other), value: h.value, health: h.health });
  for (const d of w.doors) if (during(d.t)) row(late(d.t), 'doorOpen', -1, { object: d.name });
  rows.sort((a, b) => a.time - b.time);
  return rows;
}

const HINTS = {
  version: 1,
  kind: 'made-up-replay',
  game: 'Made Up',
  map: 'yard',
  axes: { up: 'z', flipX: false, flipY: false, flipZ: false, scale: 1 },
  columns: { x: 'x', y: 'y', z: 'z', time: 'time', timeUnit: 'seconds', personId: 'player', teamId: 'team', sessionId: 'match', extra: ['event', 'other', 'weapon', 'object', 'value', 'health', 'shot'] },
};

export function tableOf(rows: Row[], hints: Record<string, unknown> = {}, name = 'a.parquet'): File {
  const text = ['event', 'player', 'team', 'other', 'weapon', 'object', 'match'] as const;
  const nums = ['time', 'value', 'health', 'shot', 'x', 'y', 'z'] as const;
  const buf = parquetWriteBuffer({
    columnData: [
      ...text.map((c) => ({ name: c, data: rows.map((r) => r[c]), type: 'STRING' as const })),
      ...nums.map((c) => ({ name: c, data: Float64Array.from(rows, (r) => r[c]), type: 'DOUBLE' as const })),
      ...(rows[0]?.round !== undefined ? [{ name: 'round', data: Float64Array.from(rows, (r) => r.round!), type: 'DOUBLE' as const }] : []),
    ],
    kvMetadata: [{ key: 'heat3d', value: JSON.stringify({ ...HINTS, ...hints }) }],
  });
  return new File([buf], name);
}

export function docOf(v: { recorder?: string | null; sessionId?: string; started?: string; map?: string; kills?: unknown[]; players?: unknown[] }, name = 'a.match.json'): File {
  return new File([JSON.stringify({ format: 'made-up-match', game: 'Made Up', map: 'yard', ...v })], name);
}
