import { describe, expect, it } from 'vitest';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { readCs2 } from './read';
import { roundKey, splitTeams, type SideRow } from './teams';

/** Made-up: players 0-4 start on one side, 5-9 on the other; the sides swap after round `half` and in overtime. */
const sideOf = (player: number, round: number, half = 12) => {
  const swapped = round > half && round <= half * 2 + 3;
  return player < 5 !== swapped ? 'T' : 'CT';
};
const match = (rounds: number, players = 10): SideRow[] =>
  Array.from({ length: rounds }, (_, r) => Array.from({ length: players }, (_, p) => ({ player: p, round: r + 1, side: sideOf(p, r + 1) }))).flat();
const together = (team: number[], a: number, b: number) => team[a] === team[b];

describe('who plays with whom', () => {
  it('holds through half-time and overtime', () => {
    const { team, swapped } = splitTeams(10, match(30));
    for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) expect(together(team, a, b)).toBe(a < 5 === b < 5);
    expect(swapped.size).toBe(0);
  });

  it('places a substitute who came after half-time, and keeps out one who was never on a side', () => {
    const rows = match(24).filter((r) => (r.player === 4 ? r.round <= 12 : true));
    for (let round = 13; round <= 24; round++) rows.push({ player: 10, round, side: sideOf(0, round) });
    const { team } = splitTeams(12, rows);
    expect(together(team, 10, 0)).toBe(true);
    expect(together(team, 10, 4)).toBe(true);
    expect(together(team, 10, 7)).toBe(false);
    expect(team[11]).toBe(-1);
  });

  it('names the rounds in which one player changed sides on their own', () => {
    const rows = match(24).map((r) => (r.player === 2 && r.round === 20 ? { ...r, side: sideOf(7, 20) } : r));
    const { team, swapped } = splitTeams(10, rows);
    expect(together(team, 2, 0)).toBe(true);
    expect([...swapped]).toEqual([roundKey(2, 20)]);
  });
});

type Row = Record<string, string | number>;
const file = (name: string, rows: Row[], text: string[], meta?: unknown) =>
  new File(
    [
      parquetWriteBuffer({
        columnData: Object.keys(rows[0]).map((c) => (text.includes(c) ? { name: c, data: rows.map((r) => String(r[c])), type: 'STRING' as const } : { name: c, data: Float64Array.from(rows, (r) => Number(r[c])), type: 'DOUBLE' as const })),
        kvMetadata: meta ? [{ key: 'heat3d', value: JSON.stringify(meta) }] : undefined,
      }),
    ],
    name,
  );

/** Four rounds of 60 s, the sides swapped after two; `team` as each caller's table names it. */
function files(teamName: (player: number, round: number) => string) {
  const at = (p: number, round: number) => ({ x: p * 100, y: round * 100, z: 0 });
  const table: Row[] = [];
  const view: Row[] = [];
  for (let round = 1; round <= 4; round++) {
    for (let s = 0; s < 60; s++) {
      for (let p = 0; p < 4; p++) {
        // The last seconds of the half's last round are already played on the new sides.
        const side = (r: number) => (p < 2 !== r > 2 ? 'T' : 'CT');
        const time = round * 60 + s;
        table.push({ time, event: 'position', steamid: `id${p}`, player: `p${p}`, team: teamName(p, round), side: side(round === 2 && s > 25 ? 3 : round), round, spottedBy: p === 0 && s > 10 && s < 14 ? 'p2' : '', ...at(p, round) });
        view.push({ time, slot: p, round, tick: time * 64, part: 0, yaw: 0, pitch: 0, sees: p < 2 ? 0b1100 : 0b0011, smoked: 0, ...at(p, round) });
      }
    }
  }
  const players = [0, 1, 2, 3].map((slot) => ({ slot, steamid: `id${slot}`, name: `p${slot}` }));
  return {
    table: file('made-up.parquet', table, ['event', 'steamid', 'player', 'team', 'side', 'spottedBy']),
    view: file('made-up.view.parquet', view, [], { kind: 'cs2-view', match: 'made-up', map: 'm', players, sight: { level: true } }),
  };
}

describe('a match table with a half-time swap', () => {
  const cases: [string, (p: number, round: number) => string][] = [
    ['names the clans', (p) => (p < 2 ? 'Red' : 'Blue')],
    ['has one player without a clan', (p) => (p < 2 ? 'Red' : p === 3 ? 'Started T' : 'Blue')],
    ['names only the last side of each player', (p) => (p < 2 ? 'CT' : 'T')],
    ['names the side of the round', (p, round) => (p < 2 !== round > 2 ? 'T' : 'CT')],
  ];
  it.each(cases)('keeps enemies enemies in every round when it %s', async (_, name) => {
    const { input } = await readCs2(files(name));
    const [a, b, c, d] = input.players.map((p) => p.team);
    expect(a).toBe(b);
    expect(c).toBe(d);
    expect([a, c].sort()).toEqual([0, 1]);
    // Everybody is judged in all four rounds, and a spotted player shows to the enemy, on both sides of the swap.
    expect(input.tracks.map((t) => t.t.length)).toEqual([240, 240, 240, 240]);
    expect(input.reveals.map((r) => [r.target, r.team])).toEqual(Array.from({ length: 4 }, () => [0, c]));
  });
});
