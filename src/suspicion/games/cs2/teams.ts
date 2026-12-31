/**
 * Who plays with whom in a Counter-Strike 2 match, from the side everybody was on in each round. The sides swap at
 * half-time and in overtime, so one side per match (first or last) would turn enemies into team-mates for half of the
 * rounds; and a team label can be missing or odd (a substitute without a clan name). What holds all match long is
 * who stood on the same side as whom in the same rounds.
 */

/** One player's side at the start of one round. */
export interface SideRow {
  player: number;
  round: number;
  side: string;
}

export interface TeamSplit {
  /** Per player: 0 or 1; -1 for one who was never on a side. */
  team: number[];
  /** Rounds in which a player stood with the other team (changed sides on their own): not judged there. */
  swapped: Set<string>;
}

export const roundKey = (player: number, round: number) => `${player}|${round}`;

export function splitTeams(players: number, rows: readonly SideRow[]): TeamSplit {
  const rounds = new Map<number, Map<number, string>>();
  for (const r of rows) {
    if (!r.side) continue;
    let m = rounds.get(r.round);
    if (!m) rounds.set(r.round, (m = new Map()));
    if (!m.has(r.player)) m.set(r.player, r.side);
  }
  // Rounds together less rounds apart, for every two players.
  const w = Array.from({ length: players }, () => new Float64Array(players));
  const played = new Float64Array(players);
  for (const m of rounds.values()) {
    const list = [...m];
    for (const [a, sa] of list) {
      played[a]++;
      for (const [b, sb] of list) if (a !== b) w[a][b] += sa === sb ? 1 : -1;
    }
  }
  // The surest player first, each next one where the rounds with those already placed say.
  const team = new Array<number>(players).fill(-1);
  const left = new Set(played.map((_, k) => k).filter((k) => played[k] > 0));
  while (left.size) {
    let best = -1;
    let sum = 0;
    for (const k of left) {
      let s = 0;
      for (let j = 0; j < players; j++) if (team[j] >= 0) s += team[j] === 0 ? w[k][j] : -w[k][j];
      if (best < 0 || Math.abs(s) > Math.abs(sum) || (Math.abs(s) === Math.abs(sum) && played[k] > played[best])) [best, sum] = [k, s];
    }
    team[best] = sum >= 0 ? 0 : 1;
    left.delete(best);
  }
  const swapped = new Set<string>();
  for (const [round, m] of rounds) {
    // Which side team 0 was on this round: most of the players say.
    const votes = new Map<string, number>();
    for (const [p, s] of m) votes.set(s, (votes.get(s) ?? 0) + (team[p] === 0 ? 1 : -1));
    const home = [...votes].sort((a, b) => b[1] - a[1])[0][0];
    for (const [p, s] of m) if ((s === home) !== (team[p] === 0)) swapped.add(roundKey(p, round));
  }
  return { team, swapped };
}
