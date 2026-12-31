import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ANALYSIS_VERSION, type MatchResult } from './analyse';
import { FAIR } from './fair';
import { chooseCompared, knownAgain, measuresOnly } from './keep';
import { allGames, GENERIC_SIGNALS } from './registry';
import { FAIR_AT, fairValues, scoreAll } from './score';

/** A made-up match of 10 players where each fires `n` shots around an enemy; `luck` of them in the first ticks. */
function match(k: number, luck: (player: number) => number, n = 30, game = 'made-up', who = (p: number) => `m${k}p${p}`): MatchResult {
  const player: number[] = [];
  const value: number[] = [];
  for (let p = 0; p < 10; p++) {
    const hits = Math.round(luck(p) * n);
    for (let i = 0; i < n; i++) {
      player.push(p);
      value.push(i < hits ? 1 : 0);
    }
  }
  return {
    version: ANALYSIS_VERSION, game, match: `match ${k}`, map: 'm', source: 'secret.parquet',
    players: Array.from({ length: 10 }, (_, p) => ({ key: who(p), name: `Name ${k} ${p}`, team: p < 5 ? 0 : 1 })),
    alive: [], rounds: [], sight: true,
    blocks: [{ id: 'enter', player: Uint8Array.from(player), value: Float32Array.from(value), picks: player.flatMap((p, i) => (value[i] ? [{ signal: 'enter', player: p, t0: i, t1: i + 1, value: 1 }] : [])) }],
    spots: { cells: new Uint32Array(0), hist: new Uint32Array(0) },
    attention: { player: new Uint8Array(0), cell: new Uint32Array(0), bin: new Uint8Array(0), hit: new Uint8Array(0) },
  };
}
const normal = (p: number) => 0.2 + (p % 5) * 0.04;

describe('judging', () => {
  const before = Array.from({ length: 12 }, (_, k) => match(k + 10, normal));

  it('a match in which most players stand out is a strange recording, not ten helped players', () => {
    const odd = scoreAll([match(1, (p) => (p < 8 ? 0.95 : normal(p)))], { baseline: before });
    expect(odd.faults).toEqual([{ match: 'match 1', signal: 'enter' }]);
    expect(odd.players.every((p) => p.likelihood < 0.02)).toBe(true);
    // One team at it together is not excused.
    const team = scoreAll([match(1, (p) => (p < 5 ? 0.95 : normal(p)))], { baseline: before });
    expect(team.faults).toEqual([]);
    expect(team.players[0].likelihood).toBeGreaterThan(0.1);
  });
  it('the same for measures: a game update that moves everybody', () => {
    const aim = (k: number, of: (p: number, i: number) => number): MatchResult => {
      const m = match(k, normal);
      const player = Uint8Array.from({ length: 300 }, (_, i) => i % 10);
      return { ...m, blocks: [{ id: 'silent', player, value: Float32Array.from(player, (p, i) => of(p, i)), picks: [] }] };
    };
    const usual = (_: number, i: number) => 0.1 + ((i * 7919) % 300) / 600;
    const base = Array.from({ length: 12 }, (_, k) => aim(k + 10, usual));
    const moved = scoreAll([aim(1, (_, i) => 4 + (i % 5))], { baseline: base });
    expect(moved.faults).toEqual([{ match: 'match 1', signal: 'silent' }]);
    expect(moved.players.every((p) => p.likelihood < 0.02)).toBe(true);
    const one = scoreAll([aim(1, (p, i) => (p === 3 ? 7 : usual(p, i)))], { baseline: base });
    expect(one.faults).toEqual([]);
    expect(one.players[0].key).toBe('m1p3');
  });
  it('one match alone says nothing; against matches checked before, the odd one out stands out', () => {
    const now = match(1, (p) => (p === 3 ? 0.9 : normal(p)));
    const with12 = scoreAll([now], { baseline: before });
    expect(with12.players.length).toBe(10);
    expect(with12.compared).toEqual({ players: 120, matches: 12 });
    const odd = with12.players[0];
    expect(odd.key).toBe('m1p3');
    expect(odd.likelihood).toBeGreaterThan(5 * with12.players[1].likelihood);
    expect(odd.signals.enter.share).toBeCloseTo(0.9, 5);
    expect(odd.signals.enter.others).toBeCloseTo(0.28, 1);
  });

  it('a day of looking at walls more than usual says less than the same in match after match', () => {
    // Everybody looks at a hidden enemy in a tenth of 400 moments; player 3 twice as often in the first `days` matches.
    const looks = (k: number, share: number): MatchResult => {
      const m = match(k, normal, 30, 'made-up', (p) => (p === 3 ? 'regular' : `m${k}p${p}`));
      const n = 4000;
      const player = Uint8Array.from({ length: n }, (_, i) => i % 10);
      const hit = Uint8Array.from(player, (p, i) => (((i / 10) | 0) % 100 < 100 * (p === 3 ? share : 0.1) ? 1 : 0));
      return { ...m, blocks: [], attention: { player, cell: new Uint32Array(n), bin: new Uint8Array(n), hit } };
    };
    const z = (days: number) => scoreAll(Array.from({ length: 12 }, (_, k) => looks(k, k < days ? 0.16 : 0.1)).slice(0, Math.max(days, 1)), { baseline: Array.from({ length: 12 }, (_, k) => ({ ...looks(k + 50, 0.1), players: looks(k + 50, 0.1).players.map((p, i) => (i === 3 ? { ...p, key: `b${k}` } : p)) })) }).players.find((p) => p.key === 'regular')!.signals.attention!;
    // Chance alone and lasting habits would make one such day 1 in 2,600; days differ more than that.
    expect(z(1).p).toBeGreaterThan(8e-4);
    expect(z(8).p).toBeLessThan(z(1).p);
    expect(z(1).llr).toBeLessThan(z(8).llr);
  });

  it('the range holds the number and is wider for few moments', () => {
    const wide = scoreAll([match(1, (p) => (p === 3 ? 0.8 : normal(p)), 10)], { baseline: before }).players.find((p) => p.key === 'm1p3')!;
    const tight = scoreAll([match(1, (p) => (p === 3 ? 0.9 : normal(p)), 200)], { baseline: before }).players[0];
    for (const v of [wide, tight]) {
      expect(v.range![0]).toBeLessThanOrEqual(v.likelihood);
      expect(v.range![1]).toBeGreaterThanOrEqual(v.likelihood);
    }
    expect(tight.range![1] - tight.range![0]).toBeLessThan(0.02);
    // Drawn again, the same answer: nothing jumps between two looks.
    expect(scoreAll([match(1, (p) => (p === 3 ? 0.8 : normal(p)), 10)], { baseline: before }).players.find((p) => p.key === 'm1p3')!.range).toEqual(wide.range);
  });

  it('a share that stands out has moments to look at, an ordinary one has none', () => {
    const all = scoreAll([match(1, (p) => (p === 3 ? 1 : normal(p)))], { baseline: before }).players;
    expect(all[0].top.length).toBeGreaterThan(3);
    expect(all[0].top.length).toBeLessThan(20);
    for (const p of all.slice(1)) expect(p.top).toEqual([]);
    // Every single one a hit: the number is still not certain.
    const few = scoreAll([match(1, (p) => (p === 3 ? 1 : normal(p)), 10)], { baseline: before }).players[0];
    expect(few.range![1] - few.range![0]).toBeGreaterThan(0.02);
  });

  it("a player's own earlier matches are not held against them, nor called others'", () => {
    const same = (p: number) => `regular${p}`;
    const old = Array.from({ length: 5 }, (_, k) => match(k + 50, () => 0.9, 30, 'made-up', same));
    const now = match(1, normal, 30, 'made-up', same);
    const plain = scoreAll([now], { baseline: before });
    const s = scoreAll([now], { baseline: [...before, ...old] });
    expect(s.players.map((p) => p.matches)).toEqual(plain.players.map(() => ['match 1']));
    expect(s.players[0].signals.enter.others).toBeCloseTo(plain.players[0].signals.enter.others!, 6);
  });

  it('games are judged apart', () => {
    const a = match(1, normal);
    const other = match(2, () => 0.95, 30, 'another');
    const s = scoreAll([a, other]);
    expect(s.players.length).toBe(20);
    expect(s.players.every((p) => p.llr === 0)).toBe(true);
  });

  it('what is kept to compare with holds no names, files or moments', () => {
    const text = JSON.stringify(measuresOnly(match(1, normal)));
    expect(text).not.toMatch(/Name|secret/);
    expect(measuresOnly(match(1, normal)).blocks[0].picks).toEqual([]);
    // Many games' keys are names: neither they nor the file's name are kept, yet the same player is known again.
    const r = match(1, normal, 30, 'made-up', (p) => (p === 3 ? 'wows:Somebody' : `x${p}`));
    const kept = measuresOnly({ ...r, match: 'Somebody vs all' });
    expect(JSON.stringify(kept)).not.toContain('Somebody');
    const now = match(2, normal, 30, 'made-up', (p) => (p === 0 ? 'wows:Somebody' : `y${p}`));
    expect(knownAgain([kept], [now])[0].players.map((p) => p.key).filter((k) => !k.startsWith('#'))).toEqual(['wows:Somebody']);
    const key = (g: string, m: string, f: string, v = ANALYSIS_VERSION) => `${v}\n${g}\n${m}\n${f}`;
    const keys = [key('cs2', 'b', '1'), key('cs2', 'a', '2'), key('dcs', 'a', '3'), key('cs2', 'a', '4', ANALYSIS_VERSION - 1)];
    expect(chooseCompared(keys, new Set(['cs2']), new Set(['a']))).toEqual([keys[1], keys[0]]);
    expect(chooseCompared(keys, new Set(['cs2']), new Set(['a']), 1)).toEqual([keys[1]]);
  });

  it('the measured spread of fair play is in order and goes with the signals there are', () => {
    const known = new Map([...GENERIC_SIGNALS, ...allGames().flatMap((g) => g.signals)].map((s) => [s.id, s]));
    for (const table of Object.values(FAIR)) {
      for (const [id, f] of Object.entries(table)) {
        const s = known.get(id);
        expect(s, id).toBeTruthy();
        expect(f.n).toBeGreaterThan(0);
        if (s!.judge.kind === 'rate') expect(f.k! / f.n).toBeLessThan(1);
        else {
          expect(f.q!.length, id).toBe(FAIR_AT.length);
          expect([...f.q!].sort((a, b) => a - b), id).toEqual(f.q);
          expect(fairValues(f).every(Number.isFinite), id).toBe(true);
        }
      }
    }
  });
});

describe('the words', () => {
  const read = (lang: string) => {
    const dir = join(__dirname, '..', 'i18n', 'locales', lang);
    return Object.assign({}, ...readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))) as Record<string, string>;
  };
  it('never call a player a cheater, in any sentence with their name', () => {
    for (const lang of ['en', 'de']) {
      for (const [k, v] of Object.entries(read(lang))) {
        if (/^(suspicion|insights\.(say|kind)\.suspicion)\b/.test(k) && /\{(player|name|target)\}/.test(v)) expect(v, k).not.toMatch(/cheat|schummel|betr[uü]g/i);
      }
    }
  });
  it('every signal has a name and a reason', () => {
    const en = read('en');
    for (const s of [...GENERIC_SIGNALS, ...allGames().flatMap((g) => g.signals)]) {
      expect(en[`suspicion.signal.${s.id}`], s.id).toBeTruthy();
      expect(en[`suspicion.why.${s.id}`], s.id).toBeTruthy();
      expect(en[`suspicion.other.${s.family}`], s.family).toBeTruthy();
    }
  });
});
