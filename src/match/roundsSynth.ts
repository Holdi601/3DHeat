/** Made-up matches with rounds, for the round tests: CS2's shape (a round is a session) and Siege's (a session per match, a `round` column). */

import type { AttributeColumn, Dataset } from '../state/types';

export interface SynthRound {
  /** Which of the match's two teams wins, null for a draw, undefined where the table does not say. */
  won?: 0 | 1 | null;
  reason?: string;
  site?: string;
  /** Kills as [killer, victim], persons 0-4 of the first team, 5-9 of the second. */
  kills?: [number, number][];
  plant?: boolean;
}

export interface SynthMatch {
  name: string;
  rounds: SynthRound[];
  /** Rounds in a half: the sides swap after it (CS2's rows say so only once the freeze time is over), and after every `ot` rounds of overtime. */
  half?: number;
  ot?: number;
}

/** Seconds of preparation and of action in every round, and between two of a Siege match. */
export const PREP = 15;
export const ACTION = 60;
export const SIEGE_GAP = 5;

interface Row {
  match: string;
  round: number;
  time: number;
  person: number;
  team: number;
  side: number;
  event: string;
  other: string;
  phase: string;
  won: number;
  reason: string;
  site: string;
  place: string;
}

const nameOf = (p: number) => `P${p}`;

export function synthRounds(shape: 'cs2' | 'siege', matches: SynthMatch[]): Dataset {
  const rows: Row[] = [];
  for (const m of matches) {
    let crossed = false;
    m.rounds.forEach((r, k) => {
      const n = k + 1;
      const half = m.half ?? 0;
      const was = crossed;
      if (half && (k === half || (k >= 2 * half && m.ot && (k - 2 * half) % m.ot === 0 && k > 2 * half))) crossed = !crossed;
      const t0 = k * (PREP + ACTION + (shape === 'siege' ? SIEGE_GAP : 0));
      const row = (p: number, dt: number, event: string, other = '', place = ''): void => {
        const team = p < 5 ? 0 : 1;
        rows.push({
          match: m.name, round: n, time: t0 + dt, person: p, team, side: (dt < PREP && shape === 'cs2' ? was : crossed) ? 1 - team : team, event, other, place,
          phase: dt < PREP ? (shape === 'siege' ? 'prep' : 'freeze') : shape === 'siege' ? 'action' : 'live',
          won: r.won === undefined ? NaN : r.won === null ? (shape === 'siege' ? NaN : 0) : Number(r.won === team),
          reason: r.reason ?? '', site: shape === 'siege' ? (r.site ?? '') : '',
        });
      };
      for (let p = 0; p < 10; p++) for (const dt of [0, PREP, PREP + 20, PREP + ACTION]) row(p, dt, 'position');
      (r.kills ?? []).forEach(([a, b], i) => {
        row(a, PREP + 5 + i * 4, 'kill', nameOf(b));
        row(b, PREP + 5 + i * 4, 'death', nameOf(a));
      });
      if (r.plant) row(crossed ? 5 : 0, PREP + 40, 'plant', '', shape === 'cs2' ? `Bombsite${r.site ?? 'A'}` : '');
    });
  }
  // Rows of several files lie one file after another, each with a clock from its own start.
  const n = rows.length;
  const cat = (name: string, of: (r: Row) => string): AttributeColumn => {
    const categories = [...new Set(rows.map(of))];
    const at = new Map(categories.map((c, i) => [c, i]));
    return { name, kind: 'category', data: Uint32Array.from(rows, (r) => at.get(of(r))!), min: 0, max: categories.length - 1, categories };
  };
  const number = (name: string, of: (r: Row) => number): AttributeColumn => {
    const data = Float32Array.from(rows, of);
    const known = [...data].filter((v) => v === v);
    return { name, kind: 'number', data, min: known.length ? Math.min(...known) : 0, max: known.length ? Math.max(...known) : 1 };
  };
  const session = cat('s', shape === 'cs2' ? (r) => `${r.match} #${String(r.round).padStart(2, '0')}` : (r) => r.match);
  const spans = session.categories!.map((_, s) => rows.filter((_r, i) => session.data[i] === s).map((r) => r.time));
  const time = Float32Array.from(rows, (r) => r.time);
  return {
    id: `synth-${shape}`,
    name: 'made-up match',
    count: n,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 9, maxY: 0, maxZ: 1 },
    px: Float32Array.from(rows, (r) => r.person),
    py: new Float32Array(n),
    pz: Float32Array.from(rows, (r) => r.team),
    time,
    timeRange: [Math.min(...time), Math.max(...time)],
    personId: Uint32Array.from(rows, (r) => r.person),
    personLabels: Array.from({ length: 10 }, (_, p) => nameOf(p)),
    // CS2's teams are the sides, Siege's stay with their players.
    teamId: Uint16Array.from(rows, (r) => (shape === 'cs2' ? r.side : r.team)),
    teamLabels: shape === 'cs2' ? ['T', 'CT'] : ['0', '1'],
    sessionId: Uint32Array.from(session.data),
    sessionLabels: session.categories!,
    sessionStart: Float32Array.from(spans, (s) => Math.min(...s)),
    sessionEnd: Float32Array.from(spans, (s) => Math.max(...s)),
    roleColumns: { session: shape === 'cs2' ? 'roundId' : 'match', team: shape === 'cs2' ? 'side' : 'team' },
    attrs: [
      cat('event', (r) => r.event),
      cat('other', (r) => r.other),
      cat('phase', (r) => r.phase),
      cat('match', (r) => r.match),
      cat('roundEndReason', (r) => r.reason),
      cat('place', (r) => r.place),
      cat('site', (r) => r.site),
      ...(shape === 'siege' ? [cat('side', (r) => (r.side ? 'defense' : 'attack'))] : []),
      cat(shape === 'cs2' ? 'team' : 'teamName', (r) => (r.team ? 'Bears' : 'Foxes')),
      number('round', (r) => r.round),
      number('won', (r) => r.won),
    ].filter((a) => a.kind !== 'category' || a.categories!.some(Boolean)),
  } as unknown as Dataset;
}
