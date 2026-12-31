import { describe, expect, it } from 'vitest';
import { analyseMatch, onlyPlayer } from './analyse';
import { inject } from './inject';
import { makeKit } from './kit';
import { alikeOf, alikeTail, binomTail, evidenceOf, probit, scoreAll } from './score';
import { synthMatch } from './synth';

describe('statistics', () => {
  it('binomial tail and normal sanity', () => {
    expect(binomTail(0, 10, 0.1)).toBe(1);
    expect(binomTail(1, 1, 0.3)).toBeCloseTo(0.3, 6);
    expect(binomTail(2, 2, 0.5)).toBeCloseTo(0.25, 6);
    expect(binomTail(5, 100, 0.01)).toBeLessThan(0.01);
  });
  it('probit is right far into the tail', () => {
    expect(probit(0.05)).toBeCloseTo(1.645, 2);
    expect(probit(0.5)).toBeCloseTo(0, 6);
    expect(probit(1e-20)).toBeCloseTo(9.262, 2);
  });
  it('counts matches that are alike in one player for less', () => {
    expect(alikeTail(6, 9, 0.1, 0)).toBeCloseTo(binomTail(6, 9, 0.1), 12);
    expect(alikeTail(6, 9, 0.1, 0.001)).toBeCloseTo(binomTail(6, 9, 0.1), 3);
    expect(alikeTail(6, 9, 0.1, 0.18)).toBeGreaterThan(30 * binomTail(6, 9, 0.1));
    expect(alikeTail(0, 9, 0.1, 0.18)).toBe(1);
  });
  it('tells how alike the matches of one player are', () => {
    // Everybody's one match in ten, spread evenly: no likeness. The same matches all with a few players: much.
    const even = Array.from({ length: 200 }, (_, i) => ({ k: i % 10 < 7 ? (i % 2) * 2 : 1, m: 10 }));
    expect(alikeOf(even, 0.1)).toBeLessThan(0.02);
    const few = Array.from({ length: 200 }, (_, i) => ({ k: i % 10 ? 0 : 10, m: 10 }));
    expect(alikeOf(few, 0.1)).toBeGreaterThan(0.85);
    // One helped player among many fair ones does not hide behind their own matches.
    expect(alikeOf([...even, { k: 10, m: 10 }], 0.1, 0.03)).toBeLessThan(0.02);
  });
  it('a p-value is worth at most 1 / (-e p ln p)', () => {
    expect(evidenceOf(0.5)).toBe(0);
    expect(Math.pow(10, evidenceOf(0.05))).toBeCloseTo(2.46, 1);
    expect(Math.pow(10, evidenceOf(0.01))).toBeCloseTo(7.99, 1);
    expect(evidenceOf(1e-6)).toBeGreaterThan(evidenceOf(1e-3));
  });
});

describe('information model', () => {
  const m = synthMatch({ seed: 3, seconds: 40 });
  const kit = makeKit(m);
  it('sees an enemy past the wall only in view, knows one it heard', () => {
    // West player 0 and east player 3: the wall hides them while the east one is behind it (|y| < 20).
    const tr = m.tracks[3];
    let hiddenAt = -1;
    let clearAt = -1;
    for (let i = 0; i < tr.t.length; i += 16) {
      const clear = m.sight!.clear(0, i, 3);
      if (!clear && hiddenAt < 0) hiddenAt = tr.t[i];
      if (clear && clearAt < 0) clearAt = tr.t[i];
    }
    expect(hiddenAt).toBeGreaterThanOrEqual(0);
    expect(clearAt).toBeGreaterThanOrEqual(0);
    expect(kit.info.inSight(0, 3, hiddenAt)).toBe(false);
    // Footsteps every 20 samples within 10 m: player 0 at x = -15 is 27 m away and cannot hear them.
    const k = kit.info.knows(0, 3, hiddenAt);
    expect(k === null || k.kind !== 'sound').toBe(true);
  });
  it('a team-mate who sees an enemy tells the others after the call-out delay', () => {
    // A and B (team 0), E (team 1): A never has a line to E, B always does and looks at E.
    const m2 = synthMatch({ seed: 5, seconds: 10, team: 2 });
    const [a, b, e] = [0, 1, 2];
    m2.sight = { clear: (o, _i, t) => !(o === a && t === e) && !(o === e && t === a) };
    const trB = m2.tracks[b];
    for (let i = 0; i < trB.t.length; i++) {
      const dx = m2.tracks[e].pos[i * 3] - trB.pos[i * 3];
      const dy = m2.tracks[e].pos[i * 3 + 1] - trB.pos[i * 3 + 1];
      trB.yaw[i] = (Math.atan2(dy, dx) * 180) / Math.PI;
      trB.pitch[i] = 0;
    }
    const kit2 = makeKit(m2);
    expect(kit2.info.inSight(a, e, 5)).toBe(false);
    expect(kit2.info.seen(b, e, 5)).toBe(true);
    const k = kit2.info.knows(a, e, 5);
    expect(k?.kind).toBe('team-sight');
    expect(k?.by).toBe(b);
  });
});

describe('detector on made-up matches', () => {
  const matches = [1, 2, 3, 4, 5, 6].map((seed) => synthMatch({ seed, seconds: 90 }));
  const results = matches.map((m) => analyseMatch(m));
  it('measures reactions in the human range on human-like aim', () => {
    const r = results.flatMap((x) => Array.from(x.blocks.find((b) => b.id === 'reaction')!.value));
    expect(r.length).toBeGreaterThan(5);
    const sorted = r.sort((a, b) => a - b);
    expect(sorted[Math.floor(sorted.length / 2)]).toBeGreaterThan(0.12);
  });
  it('a snapping aim helper stands out; nobody else does', () => {
    const helped = onlyPlayer(analyseMatch(inject(matches[0], 0, 'snap', 9)), 0);
    const s = scoreAll([...results, helped]);
    const h = s.players.find((p) => p.key.endsWith('#help'))!;
    const clean = s.players.filter((p) => !p.key.includes('#'));
    // Its aim stands out above every clean player's aim (the made-up views wander, so their looks at hidden
    // enemies mean nothing here).
    const aim = (p: typeof h) => ['reaction', 'flick', 'trigger', 'smooth', 'lock', 'next'].reduce((x, id) => x + (p.signals[id]?.llr ?? 0), 0);
    expect(aim(h)).toBeGreaterThan(Math.max(...clean.map(aim)));
    expect(h.top.length).toBeGreaterThan(0);
    expect(['reaction', 'flick', 'trigger', 'smooth', 'lock']).toContain(h.top[0].signal);
  });
  it("neither judges the game's own players nor compares people with them", () => {
    const some = results.slice(0, 3).map((r) => ({ ...r, players: r.players.map((p, k) => (k === 1 ? { ...p, bot: true } : p)) }));
    const s = scoreAll(some);
    const bots = new Set(some.map((r) => r.players[1].key));
    expect(s.players.some((p) => bots.has(p.key))).toBe(false);
    expect(s.players.length).toBe(new Set(some.flatMap((r) => r.players.filter((p) => !p.bot).map((p) => p.key))).size);
    const smooth = (r: (typeof some)[number], bot: boolean) => r.blocks.filter((b) => b.id === 'smooth').reduce((n, b) => n + Array.from(b.player).filter((p, i) => Number.isFinite(b.value[i]) && (bot || p !== 1)).length, 0);
    expect(s.signals.smooth.n).toBe(some.reduce((n, r) => n + smooth(r, false), 0));
    expect(s.signals.smooth.n).toBeLessThan(some.reduce((n, r) => n + smooth(r, true), 0));
  });
  it('keeps no map of looks where nobody is known to be hidden', () => {
    const m = synthMatch({ seed: 9, seconds: 10 });
    expect(analyseMatch(m).spots.cells.length).toBeGreaterThan(0);
    expect(analyseMatch({ ...m, sight: null }).spots.cells.length).toBe(0);
  });
  it('a damage table breach is reported on its own', () => {
    const m = synthMatch({ seed: 8, seconds: 20 });
    const r = analyseMatch(m);
    // No CS2 tables here: the CS2-only signals do not run, the generic ones do.
    expect(r.blocks.map((b) => b.id)).toContain('reaction');
    expect(r.blocks.map((b) => b.id)).not.toContain('damage');
  });
});

describe('evidence across matches', () => {
  it('help in every match of a player adds up beyond one match', () => {
    const matches = [11, 12, 13, 14, 15, 16, 17, 18].map((seed) => synthMatch({ seed, seconds: 60 }));
    const clean = matches.map((m) => analyseMatch(m));
    const one = scoreAll([...clean, onlyPlayer(analyseMatch(inject(matches[0], 0, 'snap', 3)), 0)]).players.find((p) => p.key.endsWith('#help'))!;
    // The same person in four matches (the made-up matches name their players per match).
    const same = (r: ReturnType<typeof onlyPlayer>, k: number) => ({ ...r, match: `helped ${k}`, players: r.players.map((p, i) => (i === 0 ? { ...p, key: 'same#help' } : p)) });
    const helped = matches.slice(0, 4).map((m, k) => same(onlyPlayer(analyseMatch(inject(m, 0, 'snap', 3 + k)), 0), k));
    const all = scoreAll([...clean, ...helped]).players.find((p) => p.key.endsWith('#help'))!;
    expect(all.matches.length).toBe(4);
    expect(all.llr).toBeGreaterThanOrEqual(one.llr);
    const s = Object.values(all.signals).find((x) => x.matchesWith === 4);
    expect(s).toBeTruthy();
  });
});
