import { describe, expect, it } from 'vitest';
import { toWorld } from '../../match/objectives';
import { analyseMatch, type MatchResult } from '../analyse';
import { explainMoment, tablePoint } from '../explain';
import { situationLines } from '../lines';
import { scoreAll } from '../score';
import type { Columns, TextColumn } from './common/columns';
import { volleyMatchOf } from './volleys';

function columns(rows: Record<string, number | string>[]): Columns {
  const num = new Map<string, Float64Array>();
  const text = new Map<string, TextColumn>();
  for (const k of new Set(rows.flatMap((r) => Object.keys(r)))) {
    if (rows.some((r) => typeof r[k] === 'number')) num.set(k, Float64Array.from(rows, (r) => (r[k] as number) ?? NaN));
    else {
      const labels = ['', ...new Set(rows.map((r) => (r[k] as string) ?? ''))].filter((v, i, a) => a.indexOf(v) === i);
      text.set(k, { labels, codes: Int32Array.from(rows, (r) => labels.indexOf((r[k] as string) ?? '')) });
    }
  }
  return { n: rows.length, num, text };
}

/** A made-up random in 0..1, the same every run. */
function dice(seed: number) {
  let a = seed;
  return () => {
    a = (a * 1664525 + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

const UNIT = 30;
const LENGTH = 12;

/** Twelve ships, two sides, twenty volleys each at a crossing target; `exact`: this one's aim is always on the lead. */
function battle(seed: number, exact = -1): Columns {
  const rnd = dice(seed);
  const rows: Record<string, number | string>[] = [];
  for (let s = 0; s < 12; s++) for (let t = 0; t < 600; t += 2) rows.push({ event: 'position', time: t, player: `Ship ${s}`, team: s % 2 ? 'enemy' : 'ally', x: s * 20 + t * 0.1, y: 0.5, z: s % 2 ? 300 : 0, map: 'spaces/made_up' });
  for (let s = 0; s < 12; s++) {
    for (let v = 0; v < 20; v++) {
      const turned = v % 4 === 3;
      // Hands: about a third of the volleys within a tenth of a length, the rest around it.
      const lead = s === exact ? (rnd() - 0.5) * 0.08 : (rnd() - 0.5) * 0.6;
      const turn = turned ? 0.6 : 0.02;
      rows.push({
        event: 'salvo', time: 20 + v * 28, player: `Ship ${s}`, team: s % 2 ? 'enemy' : 'ally', other: `Ship ${(s + 1) % 12}`, weapon: 'main_gun', targetHow: 'nearest', shells: 9, unitMetres: UNIT, targetLength: LENGTH,
        leadSide: lead * LENGTH, turnSide: turn * LENGTH, aimSide: (lead - turn) * LENGTH, targetSideSpeed: 1.6, seconds: 9, aimDistance: 12_000, toX: 100, toZ: s % 2 ? 0 : 300, x: s * 20, y: 0.5, z: s % 2 ? 300 : 0,
      });
    }
  }
  return columns(rows);
}

const checked = (exact: number): MatchResult[] => [1, 2, 3].map((k) => analyseMatch(volleyMatchOf(battle(k, exact), `made up ${k}`, 'wows')));

describe('volleys of ships and tanks', () => {
  it('reads players, volleys at crossing targets and those that turned', () => {
    const r = checked(-1)[0];
    expect(r.players).toHaveLength(12);
    expect(r.map).toBe('made_up');
    const block = (id: string) => r.blocks.find((b) => b.id === id)!;
    expect(block('volley.lead').value.length).toBe(12 * 15);
    expect(block('volley.turn').value.length).toBe(12 * 5);
  });

  it('a gunner always on the exact lead is worth a look, the others are not', () => {
    const s = scoreAll(checked(4));
    expect(s.players[0].name).toBe('Ship 4');
    expect(s.players[0].signals['volley.lead'].llr).toBeGreaterThan(0.5);
    expect(s.players[0].likelihood).toBeGreaterThan(5 * s.players[1].likelihood);
    for (const p of scoreAll(checked(-1)).players) expect(p.likelihood).toBeLessThan(0.1);
  });

  it('leaves the bots of co-op battles out', () => {
    const c = columns([
      { event: 'position', time: 0, player: ':Admiral:', team: 'enemy', x: 0, y: 0, z: 0 },
      { event: 'position', time: 1, player: 'Someone', team: 'ally', x: 0, y: 0, z: 0 },
    ]);
    expect(volleyMatchOf(c, 'm', 'wows').players.map((p) => p.name)).toEqual(['Someone']);
  });

  it('draws a moment where the table has it: height in y, the game’s own units', () => {
    const m = volleyMatchOf(battle(1), 'm', 'wows');
    const e = explainMoment(m, { player: 0, target: 1, t0: 20, t1: 30 });
    expect(e.samples.length).toBeGreaterThan(5);
    const at = tablePoint(e, e.samples[0].eye);
    expect(at[0]).toBeCloseTo(2, 0.5);
    expect(at[1]).toBeCloseTo(0.5, 3);
    expect(at[2]).toBeCloseTo(0, 3);
    const axes = { up: 'y', flipX: false, flipY: false, flipZ: true, scale: 1 } as Parameters<typeof toWorld>[1];
    const lines = situationLines(e, axes)!;
    // Every end stands at the ships' height, none up in the air at their depth in the map.
    for (let i = 0; i < lines.count; i++) expect(Math.abs(lines.data[i * 7 + 1])).toBeLessThan(2);
  });
});
