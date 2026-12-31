import { describe, expect, it } from 'vitest';
import { CANON } from '../data/canonical';
import { matchesOf } from '../match/matches';
import type { Dataset } from '../state/types';
import { FULL_SCOPE } from '../volumes/stats';
import { rng } from './cqb/model';
import { conditionSteps } from './conditions';
import { matchFacts } from './matchFacts';
import { insightsSync } from './run';
import type { Insight, InsightReport } from './types';
import { validateInsights } from './validate';

interface Row {
  t: number;
  p: number;
  m: number;
  x: number;
  y?: number;
  z: number;
  e?: string;
  thing?: string;
  level?: number;
  dist?: number;
}

const TEAMS = ['Oak', 'Elm'];
const KINDS = ['position', 'kill', 'death', 'hit', 'miss', 'ability', 'tower_kill'];
const CANON_OF: Record<string, string> = { ability: 'other', tower_kill: 'other' };

/** A table of made-up rows as a loaded dataset: eight players, the first four for Oak. */
function dataset(rows: Row[], matches: number): Dataset {
  rows.sort((a, b) => a.m - b.m || a.t - b.t);
  const n = rows.length;
  const f = (get: (r: Row) => number) => Float32Array.from(rows, get);
  const cat = (name: string, values: string[], get: (r: Row) => string) => {
    const at = new Map(values.map((v, i) => [v, i]));
    return { name, kind: 'category', data: Uint32Array.from(rows, (r) => at.get(get(r))!), min: 0, max: values.length - 1, categories: values };
  };
  const nums = (name: string, get: (r: Row) => number) => ({ name, kind: 'number', data: f(get), min: 0, max: 100 });
  const things = ['', ...new Set(rows.map((r) => r.thing ?? '').filter(Boolean))];
  return {
    id: 'made-up',
    name: 'made up',
    count: n,
    px: f((r) => r.x),
    py: f((r) => r.y ?? 0),
    pz: f((r) => r.z),
    time: Float32Array.from(rows, (r) => r.m * 5000 + r.t),
    epochMs: null,
    lifetime: null,
    maxLifetimeGap: 2,
    personShared: null,
    yaw: null,
    pitch: null,
    personId: Uint32Array.from(rows, (r) => r.p),
    teamId: Uint16Array.from(rows, (r) => (r.p < 4 ? 0 : 1)),
    personLabels: Array.from({ length: 8 }, (_, p) => `p${p}`),
    teamLabels: TEAMS,
    sessionId: Uint32Array.from(rows, (r) => r.m),
    sessionLabels: Array.from({ length: matches }, (_, m) => `m${m}`),
    sessionRows: null,
    sessionStart: Float32Array.from({ length: matches }, (_, m) => m * 5000),
    sessionEnd: Float32Array.from({ length: matches }, (_, m) => m * 5000 + 1200),
    personTeam: Uint16Array.from({ length: 8 }, (_, p) => (p < 4 ? 0 : 1)),
    personSlot: null,
    teamSizes: null,
    attrs: [
      cat(
        CANON.event,
        KINDS.map((k) => CANON_OF[k] ?? k).filter((k, i, a) => a.indexOf(k) === i),
        (r) => CANON_OF[r.e ?? ''] ?? r.e ?? 'position',
      ),
      cat('event', KINDS, (r) => r.e ?? 'position'),
      cat('hero', ['a', 'b'], (r) => (r.p % 2 ? 'a' : 'b')),
      cat('text', things, (r) => r.thing ?? ''),
      nums('level', (r) => r.level ?? NaN),
      nums('launchDistance', (r) => r.dist ?? NaN),
    ],
    warnings: [],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1000, maxY: 40, maxZ: 1000 },
    timeRange: [0, (matches - 1) * 5000 + 1200],
    timeSorted: true,
  } as unknown as Dataset;
}

interface Effects {
  high?: number;
  slow?: number;
  level?: number;
  mate?: number;
  near?: boolean;
  spell?: boolean;
  towers?: boolean;
}

/** Fights all over the ground; an effect is the share the side that has it wins. */
function matches(count: number, seed: number, fx: Effects, duels = 24): Dataset {
  const r = rng(seed);
  const rows: Row[] = [];
  for (let m = 0; m < count; m++) {
    for (let d = 0; d < duels; d++) {
      const t = 20 + d * 45 + r() * 5;
      const a = Math.floor(r() * 4);
      const b = 4 + Math.floor(r() * 4);
      const [killer, victim] = r() < 0.5 ? [a, b] : [b, a];
      const x = 100 + r() * 800;
      const z = 100 + r() * 800;
      const has = (share = 0.5) => r() < share;
      const up = has(fx.high) ? 8 : 0;
      const still = has(fx.slow);
      const ahead = has(fx.level) ? 5 : 2;
      const mated = has(fx.mate);
      const walk = (p: number, x0: number, y: number, step: number, level: number) => {
        for (const back of [4, 3, 2, 1]) rows.push({ m, t: t - back, p, x: x0 - back * step, y, z, level });
      };
      walk(killer, x, up, still ? 0 : 4, ahead);
      walk(victim, x + 20, 8 - up, still ? 4 : 0, 7 - ahead);
      // One of the two has a teammate beside them, the other's is far off.
      const side = (p: number) => (p < 4 ? 0 : 4);
      const friend = (p: number) => side(p) + ((p - side(p) + 1) % 4);
      rows.push({ m, t: t - 1.5, p: friend(mated ? killer : victim), x: (mated ? x : x + 20) + 3, z });
      rows.push({ m, t: t - 1.5, p: friend(mated ? victim : killer), x: x > 500 ? 5 : 995, z });
      rows.push({ m, t, p: killer, x, y: up, z, e: 'kill' }, { m, t, p: victim, x: x + 20, y: 8 - up, z, e: 'death' });
      const spell = (thing: string, at: number, p: number) => rows.push({ m, t: at, p, x, z, e: 'ability', thing });
      // Before a fight one of three is used, each as often; the planted one is used by those who win.
      spell(fx.spell && r() < 0.6 ? 'long_word' : ['long_word', 'shield', 'leap'][Math.floor(r() * 3)], t - 3, killer);
      spell(fx.spell ? ['shield', 'leap'][Math.floor(r() * 2)] : ['long_word', 'shield', 'leap'][Math.floor(r() * 3)], t - 3, victim);
      spell(['long_word', 'shield', 'leap'][fx.spell ? 1 + Math.floor(r() * 2) : Math.floor(r() * 3)], t + 20, a);
      if (d % 3 === 0) {
        const taker = fx.towers ? (r() < 0.9 ? killer : victim) : r() < 0.5 ? a : b;
        rows.push({ m, t: fx.towers ? t + 10 : 30 + r() * 1100, p: taker, x, z, e: 'tower_kill' });
      }
      for (let k = 0; k < 3; k++) {
        const dist = 1000 + r() * 9000;
        rows.push({ m, t: t + 5 + k, p: Math.floor(r() * 8), x, z, thing: '', dist, e: r() < (fx.near && dist < 5000 ? 0.6 : 0.25) ? 'hit' : 'miss' });
      }
    }
    for (let p = 0; p < 8; p++) rows.push({ m, t: 0, p, x: 500, z: 500 }, { m, t: 1190, p, x: 500, z: 500 });
  }
  return dataset(rows, count);
}

const search = (ds: Dataset): InsightReport => insightsSync(ds, FULL_SCOPE, null, { filters: [], session: -1 });
const ours = (r: InsightReport) => r.insights.filter((i) => i.detector === 'conditions').map((i) => i.kind.slice('conditions.'.length) + (i.variant ? `.${i.variant}` : ''));

describe('how the fights were won', () => {
  it('finds each planted edge, and only that one, with numbers that hold', () => {
    const cases: [Effects, string][] = [
      [{ high: 0.75 }, 'height'],
      [{ high: 0.25 }, 'height.less'],
      [{ slow: 0.75 }, 'speed.less'],
      [{ level: 0.75 }, 'ahead'],
      [{ mate: 0.75 }, 'mates'],
      [{ near: true }, 'range.any'],
      [{ spell: true }, 'use'],
      [{ towers: true }, 'objective'],
    ];
    for (const [fx, kind] of cases) {
      const ds = matches(24, 3, fx);
      const r = search(ds);
      expect(ours(r), JSON.stringify(fx)).toEqual([kind]);
      expect(r.rejected).toEqual([]);
      const i = r.insights.find((x) => x.detector === 'conditions')!;
      expect(i.confidence.q).toBeLessThan(0.05);
      // The same finding with a third less or more is caught by the check against the rows.
      const claim = i.claims![0];
      const wrong = {
        ...i,
        claims: [
          'near' in claim && Array.isArray(claim.near)
            ? { ...claim, near: [Math.round(claim.near[0] * 1.3), claim.near[1]] }
            : { ...claim, value: Math.round(Number((claim as { value: number }).value) * 0.7) },
        ],
      } as Insight;
      const told = validateInsights({ ds, report: r, matches: matchesOf(ds).entries, shown: null }, [i, wrong]);
      expect([told.kept.length, told.rejected.length], kind).toEqual([1, 1]);
      expect(Number(i.sentence.params.herePct)).toBeCloseTo(Number(i.sentence.params.hits) / Number(i.sentence.params.total), 2);
    }
  });
  it('names what was used and what someone was ahead in', () => {
    const [i] = search(matches(24, 5, { spell: true })).insights.filter((x) => x.kind === 'conditions.use');
    expect(i.sentence.params.used).toBe('long_word');
    const [a] = search(matches(24, 5, { level: 0.8 })).insights.filter((x) => x.kind === 'conditions.ahead');
    expect(a.sentence.params.column).toBe('level');
  });
  it('stays silent where nothing is planted', () => {
    let spoke = 0;
    for (let seed = 1; seed <= 20; seed++) spoke += ours(search(matches(24, 100 + seed, {}))).length;
    expect(spoke).toBeLessThanOrEqual(3);
  });
  it('says there are too few fights instead of an edge', () => {
    const r = search(matches(1, 7, { high: 1 }, 8));
    expect(ours(r)).toEqual([]);
    expect(r.detectors.find((d) => d.id === 'conditions')).toMatchObject({ ran: false, skipped: 'insights.skip.fewKills' });
  });
});

const done = <T>(g: Generator<void, T, void>): T => {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};
interface Plain {
  m: number;
  t: number;
  p: number;
  e: string;
  text?: Record<string, string>;
  num?: Record<string, number>;
}

/** A table straight from rows with columns of its own; two sides of `team` labels. */
function table(rows: Plain[], teams: string[], teamOf: (r: Plain) => number, canon: Record<string, string> = {}): Dataset {
  const n = rows.length;
  const matches = Math.max(...rows.map((r) => r.m)) + 1;
  const people = Math.max(...rows.map((r) => r.p)) + 1;
  const cat = (name: string, get: (r: Plain) => string) => {
    const categories = ['', ...new Set(rows.map(get).filter(Boolean))];
    return { name, kind: 'category', data: Uint32Array.from(rows, (r) => categories.indexOf(get(r))), min: 0, max: categories.length - 1, categories };
  };
  const of = (k: 'text' | 'num') => [...new Set(rows.flatMap((r) => Object.keys(r[k] ?? {})))];
  return {
    id: 'plain',
    name: 'plain',
    count: n,
    px: Float32Array.from(rows, (r) => 10 + r.p),
    py: new Float32Array(n),
    pz: Float32Array.from(rows, (r) => 10 + r.t / 100),
    time: Float32Array.from(rows, (r) => r.m * 5000 + r.t),
    epochMs: null,
    lifetime: null,
    yaw: null,
    pitch: null,
    personId: Uint32Array.from(rows, (r) => r.p),
    teamId: Uint16Array.from(rows, teamOf),
    personLabels: Array.from({ length: people }, (_, p) => `p${p}`),
    teamLabels: teams,
    sessionId: Uint32Array.from(rows, (r) => r.m),
    sessionLabels: Array.from({ length: matches }, (_, m) => `m${m}`),
    sessionRows: null,
    sessionStart: Float32Array.from({ length: matches }, (_, m) => m * 5000),
    sessionEnd: Float32Array.from({ length: matches }, (_, m) => m * 5000 + 1200),
    attrs: [
      cat(CANON.event, (r) => canon[r.e] ?? r.e),
      cat('event', (r) => r.e),
      ...of('text').map((c) => cat(c, (r) => r.text?.[c] ?? '')),
      ...of('num').map((c) => ({ name: c, kind: 'number', data: Float32Array.from(rows, (r) => r.num?.[c] ?? NaN), min: 0, max: 1 })),
    ],
    warnings: [],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 100, maxY: 1, maxZ: 100 },
    timeRange: [0, matches * 5000],
    timeSorted: true,
  } as unknown as Dataset;
}
const ask = (ds: Dataset, matches: number) =>
  done(
    conditionSteps({ ds, upm: 1, duels: [], matchOf: (r) => ds.sessionId![r], spans: Array.from({ length: matches }, (_, m) => [m * 5000, m * 5000 + 1200]), shown: null, deaths: null, fdr: 0.05 }),
  );

/** The whole search says it too, and the check against the rows lets it through. */
const holds = (ds: Dataset, kind: string) => {
  const r = search(ds);
  expect(r.rejected).toEqual([]);
  expect(r.insights.map((i) => i.kind)).toContain(kind);
};

describe('rounds, weapons and what one match says', () => {
  /** Ten rounds a match, two sites, one hero a side; `at` says how often attack wins there. */
  const rounds = (at: (site: string, hero: string) => number, seed = 5) => {
    const r = rng(seed);
    const rows: Plain[] = [];
    for (let m = 0; m < 16; m++)
      for (let k = 0; k < 10; k++) {
        const site = k % 2 ? 'A' : 'B';
        const hero = r() < 0.5 ? 'Fox' : 'Owl';
        const won = r() < at(site, hero) ? 1 : 0;
        for (let p = 0; p < 4; p++)
          for (const t of [0, 40]) rows.push({ m, t: k * 100 + t, p, e: 'position', text: { site, hero: p < 2 ? (p ? hero : 'Elk') : 'Bat' }, num: { round: k, won: p < 2 ? won : 1 - won } });
      }
    return table(rows, ['attack', 'defence'], (x) => (x.p < 2 ? 0 : 1));
  };
  it('finds the site that suits a side, and the hero whose side wins', () => {
    const site = ask(
      rounds((s) => (s === 'A' ? 0.8 : 0.35)),
      16,
    ).insights;
    expect(site.map((i) => i.kind)).toContain('conditions.site');
    const i = site.find((x) => x.kind === 'conditions.site')!;
    expect(i.sentence.params).toMatchObject({ total: 80, unit: 'round' });
    expect(Number(i.sentence.params.herePct)).toBeGreaterThan(Number(i.sentence.params.elsePct));
    holds(
      rounds((s) => (s === 'A' ? 0.8 : 0.35)),
      'conditions.site',
    );
    const pick = ask(
      rounds((_, h) => (h === 'Fox' ? 0.8 : 0.3)),
      16,
    ).insights.filter((x) => x.kind === 'conditions.pick');
    expect(pick.map((x) => x.sentence.params.hero)).toEqual(['Fox']);
    expect(
      ask(
        rounds(() => 0.5),
        16,
      ).insights,
    ).toEqual([]);
  });
  it('says which weapon hits more often, and takes the column that names it on the misses too', () => {
    const r = rng(9);
    const rows: Plain[] = [];
    for (let m = 0; m < 12; m++)
      for (let k = 0; k < 40; k++) {
        const gun = ['lance', 'dart', 'stone'][k % 3];
        const hit = r() < (gun === 'lance' ? 0.6 : 0.25);
        rows.push({ m, t: k * 20, p: k % 6, e: hit ? 'hit' : 'miss', text: { Weapon: gun, ...(hit ? { WeaponType: 'missile' } : {}) }, num: hit ? { launchDistance: 900 } : {} });
      }
    const got = ask(
      table(rows, ['x', 'y'], (x) => x.p % 2),
      12,
    );
    expect(got.insights.map((i) => [i.kind, i.sentence.params.weapon])).toContainEqual(['conditions.weapon', 'lance']);
    // The distance is written of hits only: nothing is asked of it.
    expect(got.asked.some((a) => a.kind === 'range')).toBe(false);
    holds(
      table(rows, ['x', 'y'], (x) => x.p % 2),
      'conditions.weapon',
    );
  });
  it('compares no weapon of which only the hits are written', () => {
    const r = rng(9);
    const rows: Plain[] = [];
    for (let m = 0; m < 12; m++)
      for (let k = 0; k < 40; k++) {
        // As in a flight recording: a missile's end is written either way, a shell's only where it hit.
        const arm = ['shell', 'dart', 'stone'][k % 3];
        rows.push({ m, t: k * 20, p: k % 6, e: arm === 'shell' || r() < 0.3 ? 'hit' : 'miss', text: { Weapon: arm }, num: {} });
      }
    const ds = table(rows, ['x', 'y'], (x) => x.p % 2);
    const got = ask(ds, 12);
    expect(got.asked.filter((a) => a.kind === 'weapon').map((a) => a.key).sort()).toEqual(['dart', 'stone']);
    expect(got.insights).toEqual([]);
    expect(search(ds).rejected).toEqual([]);
  });
  it('tells who took the objectives, who stayed ahead, and who was taken alive', () => {
    const rows: Plain[] = [];
    for (let t = 0; t <= 600; t += 5) for (let p = 0; p < 6; p++) rows.push({ m: 0, t, p, e: 'position', num: { souls: p < 3 ? t * 2 : t < 100 ? t * 3 : t } });
    [
      [60, 3],
      [120, 0],
      [200, 1],
      [300, 0],
      [410, 2],
    ].forEach(([t, p]) => rows.push({ m: 0, t, p, e: 'tower_kill' }));
    rows.push({ m: 0, t: 100, p: 3, e: 'surrender' }, { m: 0, t: 120, p: 3, e: 'death' }, { m: 0, t: 130, p: 4, e: 'arrested' }, { m: 0, t: 140, p: 3, e: 'arrested' });
    rows.sort((a, b) => a.t - b.t);
    const ds = table(rows, ['North', 'South'], (x) => (x.p < 3 ? 0 : 1), { tower_kill: 'other', surrender: 'other', arrested: 'other' });
    const facts = done(matchFacts(ds, [0, 600], [0, 1], () => true));
    expect(facts.map((f) => f.kind)).toEqual(['objectives', 'lead', 'alive']);
    expect(facts[0]).toMatchObject({ team: 0, params: { hits: 4, total: 5, otherHits: 1, firstClock: 60, firstBy: 'other' } });
    expect(facts[1]).toMatchObject({ team: 0, params: { column: 'souls', mine: 3600, theirs: 1800, fromClock: 105 } });
    expect(facts[2]).toMatchObject({ team: 1, params: { hits: 1, total: 3, deaths: 1, gaveUp: 1 } });
    // Told by the whole search too, and of a mission in which nobody was knocked out at all.
    holds(ds, 'story.alive');
    const quiet = rows.filter((r) => r.e !== 'death');
    holds({ ...table(quiet, ['North', 'South'], (x) => (x.p < 3 ? 0 : 1), { tower_kill: 'other', surrender: 'other', arrested: 'other' }), id: 'quiet' }, 'story.objectives');
  });
});
