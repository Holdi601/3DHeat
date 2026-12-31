/**
 * One match through every signal (run in a worker): the raw measures, packed
 * small enough to keep hundreds of matches in memory, plus the moments worth
 * explaining. Nothing here judges; `score.ts` does, against all matches.
 */

import { makeKit } from './kit';
import { signalsFor } from './registry';
import { attentionSamples, BINS, spotHistogram } from './signals/info';
import type { MatchInput, Observation, SusPlayer } from './types';

/** Raised whenever what the analysis writes changes: cached results of older versions are redone. */
export const ANALYSIS_VERSION = 6;
/** Moments kept with their details per player and signal (the most unusual-looking ones). */
const PICKS = 16;

export interface SignalBlock {
  id: string;
  /** Every measure: whose and the value (for the baseline). Rate signals: value 0/1. */
  player: Uint8Array;
  value: Float32Array;
  /** The moments kept whole. */
  picks: Observation[];
}

export interface MatchResult {
  version: number;
  game: string;
  match: string;
  map: string;
  source: string;
  players: SusPlayer[];
  /** Seconds alive per player (for rates per minute). */
  alive: number[];
  blocks: SignalBlock[];
  /** The map spots' look histograms of this match: cell keys and BINS counts each. */
  spots: { cells: Uint32Array; hist: Uint32Array };
  /** Attention samples (see signals/info.ts) for the per-player look-at-hidden-enemies total. */
  attention: { player: Uint8Array; cell: Uint32Array; bin: Uint8Array; hit: Uint8Array };
  /** Whether line of sight was known (a level at conversion). */
  sight: boolean;
  /** Rounds (or lives): number and match time span, to name a moment's round. */
  rounds: { n: number; t0: number; t1: number }[];
  /** See `MatchInput.clock0`. */
  clock0?: number;
  /** Track samples, per player, per second: for the situation view. */
  error?: string;
}

export function analyseMatch(m: MatchInput, progress?: (done: number, of: number) => void): MatchResult {
  const kit = makeKit(m);
  const signals = signalsFor(m.game);
  const blocks: SignalBlock[] = [];
  let k = 0;
  for (const s of signals) {
    progress?.(k++, signals.length + 1);
    let obs: Observation[] = [];
    try {
      obs = s.observe(m, kit);
    } catch (e) {
      console.warn(`suspicion: signal ${s.id} failed on ${m.match}`, e);
    }
    blocks.push(pack(s.id, obs, s.judge.tail, s.judge.kind));
  }
  // Where people usually look only weighs looks at hidden enemies: without line of sight nobody is known to be hidden,
  // and hundreds of aircraft crossing a whole theatre would leave millions of spots behind.
  const h = m.sight ? spotHistogram(m) : { cells: new Map<number, Uint32Array>() };
  const cells = Uint32Array.from(h.cells.keys());
  const hist = new Uint32Array(cells.length * BINS);
  cells.forEach((c, i) => hist.set(h.cells.get(c)!, i * BINS));
  const a = m.sight ? attentionSamples(m, kit) : null;
  progress?.(k, signals.length + 1);
  const alive = m.players.map(() => 0);
  for (const tr of m.tracks) alive[tr.player] = tr.t.length / tr.rate;
  return {
    version: ANALYSIS_VERSION,
    game: m.game,
    match: m.match,
    map: m.map,
    source: m.source,
    players: m.players,
    alive,
    blocks,
    spots: { cells, hist },
    attention: a ? { player: a.player, cell: a.cell, bin: a.bin, hit: a.hit } : { player: new Uint8Array(0), cell: new Uint32Array(0), bin: new Uint8Array(0), hit: new Uint8Array(0) },
    sight: !!m.sight,
    rounds: m.rounds ?? [],
    ...(m.clock0 ? { clock0: m.clock0 } : {}),
  };
}

/** Values for the baseline; the moments kept: every one with a value to look up later (NaN), a `p`, or a hit
 * for a rate, and per player the most extreme ones. */
function pack(id: string, obs: Observation[], tail: 'low' | 'high', kind: string): SignalBlock {
  const player = new Uint8Array(obs.length);
  const value = new Float32Array(obs.length);
  obs.forEach((o, i) => {
    player[i] = o.player;
    value[i] = o.value;
  });
  const keep: Observation[] = [];
  const byPlayer = new Map<number, Observation[]>();
  for (const o of obs) {
    if (!Number.isFinite(o.value) || o.p !== undefined) {
      keep.push(o);
      continue;
    }
    let a = byPlayer.get(o.player);
    if (!a) byPlayer.set(o.player, (a = []));
    a.push(o);
  }
  for (const a of byPlayer.values()) {
    a.sort((x, y) => (tail === 'low' ? x.value - y.value : y.value - x.value));
    // Rates: only the moments that count (value 1).
    const rate = kind === 'rate';
    keep.push(...(rate ? a.filter((o) => o.value === 1).slice(0, PICKS * 4) : a.slice(0, PICKS)));
  }
  return { id, player, value, picks: keep };
}

/** Only one player's measures of a result (the rest emptied): for a helped copy of a match next to the original. */
export function onlyPlayer(r: MatchResult, player: number): MatchResult {
  const blocks = r.blocks.map((b) => {
    const keep: number[] = [];
    b.player.forEach((p, i) => p === player && keep.push(i));
    return { id: b.id, player: Uint8Array.from(keep.map((i) => b.player[i])), value: Float32Array.from(keep.map((i) => b.value[i])), picks: b.picks.filter((o) => o.player === player) };
  });
  const a = r.attention;
  const keep: number[] = [];
  a.player.forEach((p, i) => p === player && keep.push(i));
  return {
    ...r,
    match: `${r.match} (test)`,
    players: r.players.map((p, k) => (k === player ? p : { ...p, key: `${p.key}#ignore` })),
    blocks,
    spots: { cells: new Uint32Array(0), hist: new Uint32Array(0) },
    attention: { player: Uint8Array.from(keep.map((i) => a.player[i])), cell: Uint32Array.from(keep.map((i) => a.cell[i])), bin: Uint8Array.from(keep.map((i) => a.bin[i])), hit: Uint8Array.from(keep.map((i) => a.hit[i])) },
  };
}
