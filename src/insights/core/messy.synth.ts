/**
 * Made-up matches with a bit of everything the search's counts read, and of what goes wrong in real files: rounds,
 * sides that change over, deaths said twice, wrecks that go on being logged, rows without a place or a time's order
 * between tracks, columns half empty. For comparing two ways of counting, not for finding anything.
 */

import { ACTORS, CANON, EVENT_KINDS, VEHICLE_CLASSES } from '../../data/canonical';
import type { Dataset } from '../../state/types';
import { rng } from '../maneuver/synth';

export interface Messy {
  seed: number;
  /** Rounds with plants and grenades, or aircraft that take off, launch and land. */
  air?: boolean;
  matches?: number;
  persons?: number;
  /** Rows a track a match. */
  samples?: number;
  /** How the rows are told apart: the sessions, a match column, or by rounds alone. */
  by?: 'session' | 'match' | 'round';
  /** How it is said who is dead. */
  said?: 'alive' | 'health' | 'event';
}

const kind = (k: (typeof EVENT_KINDS)[number]) => EVENT_KINDS.indexOf(k);

export function messy({ seed, air = false, matches = 3, persons = 10, samples = 260, by = 'session', said = 'event' }: Messy): Dataset {
  const r = rng(seed);
  const pick = (n: number) => Math.floor(r() * n);
  const cls = Array.from({ length: persons }, () => (air ? pick(6) : 12));
  const P = persons + (air ? 6 : 0);
  const rows: { t: number; m: number; p: number; x: number; y: number; z: number; e: number; raw: number; other: number; weapon: number; round: number; alive: number; hp: number; won: number; flash: number; place: number }[] = [];
  const RAW = ['', 'player_death', 'smoke', 'flashbang', 'hegrenade_detonate', 'planted', 'defused', 'revive', 'ability', 'shot'];
  const size = air ? 60_000 : 90;
  const ROUNDS = 5;
  const LONG = air ? 900 : 60;
  for (let m = 0; m < matches; m++) {
    const from = m * (ROUNDS * LONG + 40);
    const alive = new Array<boolean>(persons).fill(true);
    const at = Array.from({ length: persons }, () => [(r() - 0.5) * size, air ? 1000 + r() * 6000 : pick(3) * 3, (r() - 0.5) * size, r() * 7]);
    const dt = (ROUNDS * LONG) / samples;
    for (let s = 0; s < samples; s++) {
      const t = s * dt;
      const round = Math.floor(t / LONG);
      if (s && Math.floor((t - dt) / LONG) !== round) alive.fill(true);
      const said2 = round % 2;
      for (let p = 0; p < persons; p++) {
        // A few looks are missing; the dead go on being logged where they lie.
        if (r() < 0.06) continue;
        const a = at[p];
        const v = alive[p] ? (air ? 90 + 25 * (p % 5) : [0, 1.5, 5][pick(3)]) : 0;
        if (r() < 0.2) a[3] += r() - 0.5;
        a[0] += Math.cos(a[3]) * v * dt;
        a[2] += Math.sin(a[3]) * v * dt;
        if (air) a[1] = Math.max(0, a[1] + (r() - 0.5) * 60);
        // Some who are dead are back before the round is over.
        let raw = 0;
        let e = 0;
        if (!alive[p] && r() < 0.01) {
          alive[p] = true;
          raw = 7;
          e = r() < 0.5 ? kind('spawn') : 0;
        }
        const base = { m, p, round, weapon: 1 + pick(4), won: said2 === (p < persons / 2 ? 0 : 1) ? 1 : 0, flash: r() < 0.05 ? 1.5 : 0, place: pick(5), other: 0 };
        const now = () => ({ alive: alive[p] ? 1 : 0, hp: alive[p] ? 40 + pick(60) : 0 });
        const row = (more: object, late = 0) => rows.push({ t: from + t + p * 0.01 + late, x: a[0], y: a[1], z: a[2], e, raw, ...base, ...now(), ...more });
        row(r() < 0.01 ? { x: NaN } : {});
        if (!alive[p]) continue;
        const foe = p < persons / 2 ? persons / 2 + pick(persons / 2) : pick(persons / 2);
        const u = r();
        if (air) {
          if (u < 0.01) row({ e: kind('takeoff') }, 0.1);
          else if (u < 0.02) row({ e: kind('landing') }, 0.1);
          else if (u < 0.05) {
            row({ e: kind('launch'), other: foe + 1 }, 0.2);
            const w = persons + pick(6);
            for (let k = 0; k < 3; k++) row({ p: w, t: from + t + 0.3 + k, x: a[0] + k * 700, e: k ? 0 : kind('launch'), other: p + 1, weapon: 1 + (w % 4) });
          }
        } else if (u < 0.02) row({ raw: 2 + pick(3), e: kind('other') }, 0.1);
        else if (u < 0.026) row({ raw: 5, e: kind('capture') }, 0.1);
        else if (u < 0.028) row({ raw: 6, e: kind('other') }, 0.1);
        else if (u < 0.05) row({ raw: 8, e: kind('other') }, 0.1);
        if (u > 0.9) row({ e: kind(r() < 0.5 ? 'fire' : 'hit'), raw: 9, other: foe + 1 }, 0.15);
        if (u > 0.985 && alive[foe]) {
          const b = at[foe];
          rows.push({ t: from + t + 0.4, x: a[0], y: a[1], z: a[2], e: kind('kill'), raw: 0, ...base, other: foe + 1, alive: 1, hp: 50 });
          alive[foe] = false;
          const dead = { t: from + t + 0.4, x: b[0], y: b[1], z: b[2], e: kind('death'), raw: 1, ...base, p: foe, won: base.won ? 0 : 1, other: p + 1, alive: 0, hp: 0 };
          rows.push(dead);
          // Said again a moment later.
          if (r() < 0.4) rows.push({ ...dead, t: dead.t + 0.6 });
        }
      }
    }
  }
  rows.sort((a, b) => a.t - b.t);
  const n = rows.length;
  const f32 = (of: (q: (typeof rows)[number]) => number) => Float32Array.from(rows, of);
  const u32 = (of: (q: (typeof rows)[number]) => number) => Uint32Array.from(rows, of);
  const side = (q: { p: number; round: number }) => (q.p >= persons ? 2 : (q.p < persons / 2 ? 0 : 1) ^ (q.round > 2 && !air ? 1 : 0));
  const next = new Float64Array(P).fill(NaN);
  const life = new Float32Array(n).fill(-1);
  for (let i = n - 1; i >= 0; i--) {
    if (next[rows[i].p] >= 0) life[i] = Math.min(400, next[rows[i].p] - rows[i].t);
    next[rows[i].p] = rows[i].t;
  }
  const people = Array.from({ length: P }, (_, p) => (p < persons ? `someone ${p}` : `missile #${p}`));
  const cat = (name: string, data: Uint32Array, categories: string[]) => ({ name, kind: 'category' as const, data, min: 0, max: categories.length - 1, categories });
  const num = (name: string, of: (q: (typeof rows)[number]) => number) => {
    const data = f32(of);
    const seen = data.filter((v) => v === v);
    return { name, kind: 'number' as const, data, min: seen.reduce((a, b) => Math.min(a, b), Infinity), max: seen.reduce((a, b) => Math.max(a, b), -Infinity) };
  };
  const extent = (of: (q: (typeof rows)[number]) => number) => rows.reduce(([a, b], q) => (of(q) === of(q) ? [Math.min(a, of(q)), Math.max(b, of(q))] : [a, b]), [Infinity, -Infinity]);
  const [minX, maxX] = extent((q) => q.x);
  const [minY, maxY] = extent((q) => q.y);
  const [minZ, maxZ] = extent((q) => q.z);
  const time = f32((q) => q.t);
  const labels = Array.from({ length: matches }, (_, m) => `m${m}`);
  const spans = labels.map((_, m) => rows.filter((q) => q.m === m).map((q) => Math.fround(q.t)));
  return {
    id: `messy-${seed}`,
    name: 'made-up matches',
    count: n,
    px: f32((q) => q.x),
    py: f32((q) => q.y),
    pz: f32((q) => q.z),
    time,
    epochMs: null,
    lifetime: life,
    maxLifetimeGap: 400,
    personShared: Uint8Array.from({ length: P }, (_, p) => (p === 3 ? 1 : 0)),
    yaw: f32(() => (r() < 0.02 ? NaN : r() * 6.28)),
    pitch: null,
    personId: u32((q) => q.p),
    personLabels: people,
    teamId: Uint16Array.from(rows, side),
    teamLabels: air ? ['red', 'blue', 'nobody'] : ['CT', 'T'],
    sessionId: by === 'session' ? u32((q) => q.m) : new Uint32Array(n),
    sessionLabels: by === 'session' ? labels : ['all'],
    sessionRows: null,
    sessionStart: Float32Array.from(by === 'session' ? spans.map((s) => s[0]) : [time[0]]),
    sessionEnd: Float32Array.from(by === 'session' ? spans.map((s) => s[s.length - 1]) : [time[n - 1]]),
    personTeam: Uint16Array.from({ length: P }, (_, p) => side({ p, round: 0 })),
    personSlot: null,
    teamSizes: null,
    attrs: [
      cat(CANON.event, u32((q) => q.e), [...EVENT_KINDS]),
      cat(CANON.actor, u32((q) => (q.p % 5 === 4 ? 1 : 0)), [...ACTORS]),
      cat(CANON.vehicleClass, u32((q) => (q.p < persons ? cls[q.p] : 13)), [...VEHICLE_CLASSES]),
      cat(CANON.targetClass, u32((q) => (q.other && q.other <= persons ? cls[q.other - 1] : 16)), [...VEHICLE_CLASSES]),
      cat('event', u32((q) => q.raw), RAW),
      cat('other', u32((q) => q.other), ['', ...people]),
      cat('Shooter', u32((q) => (q.p >= persons ? q.other : 0)), ['', ...people]),
      cat('weapon', u32((q) => q.weapon), ['', 'axe', 'bow', 'crossbow', 'dagger']),
      cat('vehicle', u32((q) => (q.p + (q.round >> 2)) % 5), ['badger', 'falcon', 'heron', 'otter', 'lynx']),
      cat('place', u32((q) => q.place), ['', 'yard', 'hall', 'roof', 'cellar']),
      cat('team_name', u32((q) => (q.p < persons / 2 ? 0 : 1)), ['Badgers', 'Otters']),
      cat('buy', u32((q) => (q.p + q.round) % 4), ['', 'eco', 'force', 'full']),
      ...(by === 'match' ? [cat('match', u32((q) => q.m), labels)] : []),
      num('round', (q) => q.round + (by === 'round' ? q.m * ROUNDS : 0) + 1),
      num('round_time', (q) => (q.t % LONG) - 8),
      num('equip_value', (q) => 800 + ((q.p * 700 + q.round * 900) % 5000)),
      num('won', (q) => q.won),
      num('flashed', (q) => q.flash),
      num('level', (q) => (q.raw || q.e ? 1 + ((q.p + q.round) % 7) : NaN)),
      num('cost_fired_usd', (q) => (q.e === kind('fire') ? 12 + q.weapon : 0)),
      num('earn_usd', (q) => (q.e === kind('kill') ? 300 : 0)),
      ...(said === 'alive' ? [cat('alive', u32((q) => 1 + q.alive), ['', 'no', 'yes'])] : []),
      ...(said === 'health' ? [num('health', (q) => (q.e ? NaN : q.hp))] : []),
    ],
    warnings: [],
    bounds: { minX, minY, minZ, maxX, maxY, maxZ },
    timeRange: [time[0], time[n - 1]],
    timeSorted: true,
  } as unknown as Dataset;
}
