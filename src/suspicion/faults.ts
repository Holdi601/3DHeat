/**
 * What a recording gets wrong says nothing about a player. A game update can change what a replay holds (Counter-Strike 2
 * stopped writing the recoil's kick of the view one day, and every bullet of everybody seemed to miss their view), and
 * then a whole match looks strange at once. Help is one player's, or at most a team's: where a signal stands out for more than
 * half of a match, it is taken out of that match before anybody is judged.
 */

import type { MatchResult } from './analyse';
import type { FairSignal } from './fair';
import { signalById } from './registry';

/** Moments a player needs for a say, and players needed for a verdict on the match. */
const MOMENTS = 20;
const PLAYERS = 5;

export interface Fault {
  match: string;
  signal: string;
}

/** Per player of a match: how many moments, and how many of them `odd`. */
function counts(r: MatchResult, value: ArrayLike<number>, player: ArrayLike<number>, odd: (v: number) => boolean): { n: number; k: number }[] {
  const c = r.players.map(() => ({ n: 0, k: 0 }));
  for (let i = 0; i < value.length; i++) {
    if (!Number.isFinite(value[i]) || r.players[player[i]].bot) continue;
    c[player[i]].n++;
    if (odd(value[i])) c[player[i]].k++;
  }
  return c;
}

/** Whether a signal is odd for more than half of the players who have it: far more often than `usual`. */
const isFault = (c: { n: number; k: number }[], usual: number): boolean => {
  const able = c.filter((x) => x.n >= MOMENTS);
  const bar = Math.max(0.3, Math.min(3 * usual, usual + 0.6 * (1 - usual)));
  return able.length >= PLAYERS && able.filter((x) => x.k / x.n >= bar).length * 2 > able.length;
};

export function withoutFaults(results: MatchResult[], fair: { values: (id: string) => number[]; share: (id: string) => FairSignal | undefined }): { results: MatchResult[]; faults: Fault[] } {
  const faults: Fault[] = [];
  let now = results;
  // Taking a strange match out moves what is usual: look again, a few times at most.
  for (let round = 0; round < 3; round++) {
    const values = new Map<string, number[]>();
    const shares = new Map<string, { n: number; k: number }>();
    for (const r of now) {
      for (const b of r.blocks) {
        const kind = signalById(b.id)?.judge.kind;
        if (kind === 'value') {
          let a = values.get(b.id);
          if (!a) values.set(b.id, (a = fair.values(b.id)));
          for (let i = 0; i < b.value.length; i++) if (Number.isFinite(b.value[i])) a.push(b.value[i]);
        } else if (kind === 'rate') {
          let s = shares.get(b.id);
          if (!s) shares.set(b.id, (s = { n: fair.share(b.id)?.n ?? 0, k: fair.share(b.id)?.k ?? 0 }));
          s.n += b.value.length;
          for (let i = 0; i < b.value.length; i++) if (b.value[i] > 0.5) s.k++;
        }
      }
    }
    // The tenth furthest out of everybody's moments, and how many really are there (many moments can be equal).
    const far = new Map<string, { odd: (v: number) => boolean; usual: number }>();
    for (const [id, a] of values) {
      const low = signalById(id)!.judge.tail === 'low';
      const s = Float64Array.from(a).sort();
      const at = s[Math.floor((low ? 0.1 : 0.9) * (s.length - 1))];
      const odd = low ? (v: number) => v <= at : (v: number) => v >= at;
      far.set(id, { odd, usual: s.reduce((n, v) => n + (odd(v) ? 1 : 0), 0) / Math.max(1, s.length) });
    }
    let found = 0;
    now = now.map((r) => {
      const bad = r.blocks.filter((b) => {
        const kind = signalById(b.id)?.judge.kind;
        if (kind === 'self') {
          const who = new Set(b.picks.filter((p) => (p.p ?? 1) < 0.05 && !r.players[p.player].bot).map((p) => p.player));
          return who.size >= PLAYERS && who.size * 2 > r.players.filter((p) => !p.bot).length;
        }
        if (kind === 'rate') {
          const s = shares.get(b.id)!;
          return isFault(counts(r, b.value, b.player, (v) => v > 0.5), s.k / Math.max(1, s.n));
        }
        const f = far.get(b.id);
        return !!f && isFault(counts(r, b.value, b.player, f.odd), f.usual);
      });
      if (!bad.length) return r;
      found += bad.length;
      for (const b of bad) faults.push({ match: r.match, signal: b.id });
      return { ...r, blocks: r.blocks.filter((b) => !bad.includes(b)) };
    });
    if (!found) break;
  }
  return { results: now, faults };
}
