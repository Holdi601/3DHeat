import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import fixture from './fixtures/mapSides.json';
import { applySideTable, axisOf, personFirstRows, lineUpSides, lineUpSidesSliced, mapKeyOf, shownTeamIndex, sideCheckOf, sideSwaps, sideTableOf, sideTableWithCheck, TEAM_RAW, teamMapOf, withTeamSides, type TeamMapSpec } from './teamSides';
import { replayTeamIndex, teamsBySpawns } from './teamSpawns';

/**
 * Matches of one map: in each, the units of team `west` start at x = -500 and the others at x = +500, then
 * move about; a unit per team and match, two rows each.
 */
function matches(west: ('1' | '2')[], map = 'avg_test_AB_Dom_'): Dataset {
  const px: number[] = [], pz: number[] = [], team: number[] = [], person: number[] = [], session: number[] = [], time: number[] = [];
  const labels: string[] = [];
  west.forEach((w, s) => {
    for (const t of [0, 1]) {
      const p = labels.length;
      labels.push(`unit ${s}-${t}`);
      const x = (t === 0) === (w === '1') ? -500 : 500;
      for (const k of [0, 1]) {
        px.push(x + k * (x < 0 ? 900 : -900));
        pz.push(30 * s);
        team.push(t);
        person.push(p);
        session.push(s);
        time.push(k);
      }
    }
  });
  const n = px.length;
  return {
    count: n,
    px: Float32Array.from(px),
    py: new Float32Array(n),
    pz: Float32Array.from(pz),
    time: Float32Array.from(time),
    timeSorted: false,
    teamId: Uint16Array.from(team),
    teamLabels: ['1', '2'],
    personId: Uint32Array.from(person),
    personLabels: labels,
    personTeam: null,
    personSlot: null,
    teamSizes: null,
    sessionId: Uint32Array.from(session),
    sessionLabels: west.map((_, s) => `${map}2026-11-2${s}_12-00-00_server`),
    attrs: [],
  } as unknown as Dataset;
}

/** A team map applied to a row as the core's `TeamMap::shown` applies it (session, round key, the data's team). */
function shownBy(spec: TeamMapSpec, d: Dataset, r: number): number {
  const col = spec.roundColumn ? d.attrs.find((a) => a.name === spec.roundColumn)! : null;
  const v = col ? Number(col.data[r]) : NaN;
  const round = Number.isFinite(v) ? Math.round(v) + 1 : 0;
  const s = d.sessionId ? d.sessionId[r] : 0;
  const part = spec.parts.find((p) => p.session === s && p.round === round);
  const t = d.teamId![r];
  return (part ? part.teams : spec.fallback)[t] ?? t;
}

describe('team sides', () => {
  it('reads the map off a session name', () => {
    expect(mapKeyOf('avg_greece_AB_Dom_2026-11-20_22-52-09_72c412c10011726e_server')).toBe('avg_greece_AB_Dom_');
    expect(mapKeyOf('match 3')).toBe('');
  });

  it('numbers each match by where its teams start, team 1 the west side, the data’s own team kept', () => {
    const d = matches(['1', '2', '1', '2']);
    const { swaps, check } = sideSwaps(d, d.teamId!);
    expect(check).toEqual({ sessions: 4, swapped: 2, skipped: 0, rounds: 0 });
    expect(swaps.map((s) => s?.swap)).toEqual([false, true, false, true]);
    const out = withTeamSides(d, true)!.dataset;
    // Every match's west unit is team 1 (index 0) now, from its first row on.
    for (let r = 0; r < out.count; r += 2) expect(out.teamId![r]).toBe(d.px[r] < 0 ? 0 : 1);
    const raw = out.attrs.find((a) => a.name === TEAM_RAW)!;
    expect(Array.from(raw.data)).toEqual(Array.from(d.teamId!));
    expect(Array.from(out.teamSizes!)).toEqual([4, 4]);
    // And back.
    const back = withTeamSides(out, false)!.dataset;
    expect(Array.from(back.teamId!)).toEqual(Array.from(d.teamId!));
    expect(back.attrs.some((a) => a.name === TEAM_RAW)).toBe(false);
    // Lined up again from the kept column, not from the lined-up teams.
    expect(Array.from(withTeamSides(out, true)!.dataset.teamId!)).toEqual(Array.from(out.teamId!));
  });

  it('leaves a match without two teams as it is', () => {
    const d = matches(['2']);
    d.teamLabels[1] = 'none';
    expect(withTeamSides(d, true)).toBeNull();
  });

  it('numbers clans that differ from match to match by their side, as teams 1 and 2', () => {
    const d = matches(['1', '2', '1']);
    // Each match its own two clans, in no order of side.
    d.teamLabels = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'];
    const team = d.teamId!;
    for (let r = 0; r < d.count; r++) team[r] += 2 * d.sessionId![r];
    const out = withTeamSides(d, true)!.dataset;
    expect(out.teamLabels).toEqual(['1', '2']);
    for (let r = 0; r < out.count; r += 2) expect(out.teamId![r]).toBe(d.px[r] < 0 ? 0 : 1);
    // The clans stay in the kept column; a replay's own number still finds its team in its match.
    expect(out.attrs.find((a) => a.name === TEAM_RAW)!.categories).toEqual(d.teamLabels);
    expect(shownTeamIndex(out, 1, 2)).toBe(1);
    expect(shownTeamIndex(out, 1, 3)).toBe(0);
    expect(replayTeamIndex(out, 0, 1, 'delta')).toBe(0);
  });

  it('lines up each round where the teams change ends at half time', () => {
    // One match of four rounds; the clans swap ends after round 2.
    const d = matches(['1', '1', '2', '2']);
    d.sessionLabels = ['match'];
    const round = Float32Array.from(d.sessionId!, (s) => s + 1);
    d.sessionId = new Uint32Array(d.count);
    d.attrs = [{ name: 'round', kind: 'number', data: round, min: 1, max: 4 } as never];
    // The same two persons all match long.
    d.personId = Uint32Array.from(d.teamId!);
    d.personLabels = ['clan a player', 'clan b player'];
    d.teamLabels = ['clan a', 'clan b'];
    const r = withTeamSides(d, true)!;
    expect(r.check).toMatchObject({ sessions: 1, swapped: 1, rounds: 4 });
    for (let i = 0; i < r.dataset.count; i += 2) expect(r.dataset.teamId![i]).toBe(d.px[i] < 0 ? 0 : 1);
  });

  it('leaves teams that name their side as they are', () => {
    const d = matches(['1', '2']);
    d.teamLabels = ['CT', 'T'];
    expect(withTeamSides(d, true)).toBeNull();
    // A life with only one of the two on the map kept its name, the others became numbers: a hero changed colour.
    for (const names of [['Radiant', 'Dire'], ['Amber', 'Sapphire']]) {
      d.teamLabels = names;
      expect(withTeamSides(d, true)).toBeNull();
    }
  });

  it('finds which data team a layout’s spawn team stands for, by where people spawn', () => {
    const d = matches(['2']);
    // Layout team 1 spawns in the east, team 2 in the west; the data's team 1 (index 0) starts east here.
    const pts = [
      { team: 1, x: 520, z: 0 },
      { team: 1, x: 480, z: 10 },
      { team: 2, x: -500, z: 0 },
    ];
    // One unit a team: too few votes to say.
    expect(teamsBySpawns(d, pts, null)).toBeNull();
    const many = matches(['2', '2', '2']);
    const m = teamsBySpawns(many, pts, null)!;
    expect(m.get(1)).toBe(0);
    expect(m.get(2)).toBe(1);
  });

  it('hands the line-up to a tile pyramid as a table, and the table lines rows up as the dataset does', () => {
    const d = matches(['1', '2', '1', '2']);
    const t = sideTableOf(d)!;
    expect(t.round).toBe('');
    // A swapped match: the data's 1 is side 2 there.
    expect(t.sides.filter((e) => e.session === d.sessionLabels[1])).toEqual([
      { session: d.sessionLabels[1], round: '', team: '2', side: '1' },
      { session: d.sessionLabels[1], round: '', team: '1', side: '2' },
    ]);
    const lined = withTeamSides(d, true)!.dataset;
    const copy = { ...d, teamId: d.teamId!.slice(), teamLabels: [...d.teamLabels] };
    applySideTable(copy, t);
    for (let r = 0; r < d.count; r++) expect(copy.teamLabels[copy.teamId[r]]).toBe(lined.teamLabels[lined.teamId![r]]);
  });

  it('says how each part was lined up, so a core packing every row gives each row the team the page shows', () => {
    // Matches, some swapped; and a match of rounds whose clans change ends at half time.
    const a = matches(['1', '2', '2', '1', '2']);
    const b = matches(['1', '1', '2', '2']);
    b.sessionLabels = ['match'];
    b.attrs = [{ name: 'round', kind: 'number', data: Float32Array.from(b.sessionId!, (s) => s + 1), min: 1, max: 4 } as never];
    b.sessionId = new Uint32Array(b.count);
    for (const d of [a, b]) {
      const r = withTeamSides(d, true)!;
      const spec = teamMapOf(r.dataset)!;
      expect(spec.parts.length).toBeGreaterThan(1);
      for (let i = 0; i < d.count; i++) expect(shownBy(spec, d, i)).toBe(r.dataset.teamId![i]);
    }
    expect(teamMapOf(a)).toBeUndefined();
  });
});

/** The converters' fixture (tools/extractor-kit/tests/make_mapside_fixture.py) as a dataset; with or without its side columns. */
function fixtureDataset(withColumns: boolean): Dataset {
  const f = fixture as { s: string[]; p: string[]; t: string[]; x: number[]; z: number[]; time: number[]; r: (number | null)[]; mapSide: number[]; mapSideFrom: string[] };
  const n = f.s.length;
  const index = (values: string[]) => {
    const labels: string[] = [];
    const at = new Map<string, number>();
    const ids = values.map((v) => {
      let i = at.get(v);
      if (i === undefined) at.set(v, (i = labels.push(v) - 1));
      return i;
    });
    return { labels, ids };
  };
  const s = index(f.s), p = index(f.p), t = index(f.t), from = index(f.mapSideFrom);
  const attrs: AttributeColumn[] = [{ name: 'round', kind: 'number', data: Float32Array.from(f.r, (v) => (v === null ? NaN : v)), min: 1, max: 30 }];
  if (withColumns) {
    attrs.push({ name: 'mapSide', kind: 'number', data: Float32Array.from(f.mapSide), min: 0, max: 2 });
    attrs.push({ name: 'mapSideFrom', kind: 'category', data: Uint32Array.from(from.ids), categories: from.labels, min: 0, max: from.labels.length - 1 });
  }
  return {
    count: n, px: Float32Array.from(f.x), py: new Float32Array(n), pz: Float32Array.from(f.z), time: Float32Array.from(f.time), timeSorted: false,
    teamId: Uint16Array.from(t.ids), teamLabels: t.labels, personId: Uint32Array.from(p.ids), personLabels: p.labels,
    personTeam: null, personSlot: null, teamSizes: null, sessionId: Uint32Array.from(s.ids), sessionLabels: s.labels, attrs,
  } as unknown as Dataset;
}

describe('team sides and the converters’ map side columns', () => {
  const shown = (d: Dataset) => Array.from(d.teamId!, (t) => d.teamLabels[t]);

  it('gives the same sides as the converters on real-shaped matches (two spawn groups, shells, rounds, a third team)', () => {
    const own = withTeamSides(fixtureDataset(false), true)!;
    const cols = withTeamSides(fixtureDataset(true), true)!;
    const f = fixture as { mapSide: number[]; t: string[] };
    const a = shown(own.dataset);
    const b = shown(cols.dataset);
    expect(a).toEqual(b);
    // Every row the converter gave a side shows it; the others keep their team.
    f.mapSide.forEach((s, r) => expect(b[r]).toBe(s ? String(s) : f.t[r]));
    expect(own.check).toEqual(cols.check);
    // 10 + 6 matches, and the clan match's 30 rounds; the three-team match is left as it is.
    expect(cols.check.sessions).toBe(17);
    expect(cols.check.skipped).toBe(1);
  });

  it('lines up a load a pass at a time ahead of the store, the same as at once', async () => {
    const whole = withTeamSides(fixtureDataset(true), true)!;
    const d = fixtureDataset(true);
    await lineUpSidesSliced(d);
    const sliced = lineUpSides(d);
    expect(sliced).not.toBe(d);
    // Found done: the same dataset again, not lined up a second time.
    expect(lineUpSides(d)).toBe(sliced);
    expect(shown(sliced)).toEqual(shown(whole.dataset));
    expect(sideCheckOf(sliced)).toEqual(whole.check);
  });

  it('holds a spawn line within 22.5 degrees of east-west east, any other north', () => {
    expect(axisOf([{ ca: [0, 0], cb: [-100, 30] }])).toEqual([expect.closeTo(0.958, 3), expect.closeTo(-0.287, 3)]);
    const [ax, az] = axisOf([{ ca: [0, 0], cb: [100, 50] }]);
    expect(az).toBeLessThan(0); // north
    expect(ax).toBeLessThan(0);
  });

  it('lines up teams that are only numbers by a declared side, round by round', () => {
    // Siege-like: team indices 0 and 1 swap attack and defence every round; defence is side 1.
    const rows: { team: number; round: number; side: number; x: number }[] = [];
    for (let round = 1; round <= 4; round++)
      for (const team of [0, 1]) rows.push({ team, round, side: (team + round) % 2 === 0 ? 1 : 2, x: team ? 50 : -50 });
    const n = rows.length;
    const d = {
      count: n, px: Float32Array.from(rows, (r) => r.x), py: new Float32Array(n), pz: new Float32Array(n), time: Float32Array.from(rows, (r) => r.round), timeSorted: false,
      teamId: Uint16Array.from(rows, (r) => r.team), teamLabels: ['0', '1'], personId: Uint32Array.from(rows, (r) => r.team), personLabels: ['p0', 'p1'],
      personTeam: null, personSlot: null, teamSizes: null, sessionId: new Uint32Array(n), sessionLabels: ['match'],
      attrs: [
        { name: 'round', kind: 'number', data: Float32Array.from(rows, (r) => r.round), min: 1, max: 4 },
        { name: 'mapSide', kind: 'number', data: Float32Array.from(rows, (r) => r.side), min: 1, max: 2 },
        { name: 'mapSideFrom', kind: 'category', data: new Uint32Array(n), categories: ['declared'], min: 0, max: 0 },
      ],
    } as unknown as Dataset;
    const out = withTeamSides(d, true)!;
    expect(shown(out.dataset)).toEqual(rows.map((r) => String(r.side)));
    expect(out.check.rounds).toBe(4);
  });
});

describe('personFirstRows on a large overlay', () => {
  it('lists the spawn rows of more person and match pairs than a call takes arguments', () => {
    // FB12-R4: 800 War Thunder matches (32,775 persons x 799 matches, past the flat table's 2^24 pairs) failed at
    // "Indexing units" with "Maximum call stack size exceeded": the pairs were spread into one push.
    const n = 400_000;
    const sessions = 100;
    const ds = {
      count: n,
      px: new Float32Array(n),
      time: null,
      timeSorted: true,
      personId: Uint32Array.from({ length: n }, (_, i) => i),
      personLabels: Array.from({ length: n }, (_, i) => `p${i}`),
      sessionId: Uint32Array.from({ length: n }, (_, i) => i % sessions),
      sessionLabels: Array.from({ length: sessions }, (_, i) => `m${i}`),
    } as unknown as Dataset;
    const rows = personFirstRows(ds);
    expect(rows.length).toBe(n);
    expect(new Set(rows).size).toBe(n);
  });
});

describe('personFirstRows in time order', () => {
  /** Every pair's first row by brute force: the earliest time, the lowest row among equals. */
  function brute(ds: Dataset): number[] {
    const persons = ds.personLabels.length;
    const first = new Map<number, number>();
    for (let r = 0; r < ds.count; r++) {
      const key = (ds.sessionId ? ds.sessionId[r] : 0) * persons + ds.personId![r];
      const was = first.get(key);
      if (was === undefined || (ds.time && !ds.timeSorted && ds.time[r] < ds.time[was])) first.set(key, r);
    }
    return [...first.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r);
  }

  it('stops once every pair has its row, and finds the same rows as a look at all of them', () => {
    // Sorted rows end the pass when all pairs are met (40 ms of a 10M-row arrival); pairs never met, or rows out of
    // time order, still go through every row.
    let seed = 7;
    const rnd = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
    for (const [persons, sessions, sorted, missing] of [[50, 1, true, false], [50, 3, true, false], [50, 3, true, true], [40, 2, false, false]] as const) {
      const n = 20_000;
      const personId = Uint32Array.from({ length: n }, () => Math.floor(rnd() * persons) % (missing ? persons - 1 : persons));
      const sessionId = Uint32Array.from({ length: n }, () => Math.floor(rnd() * sessions));
      const time = Float32Array.from({ length: n }, (_, i) => (sorted ? i : Math.floor(rnd() * 1000)));
      const ds = {
        count: n, px: new Float32Array(n), time, timeSorted: sorted, personId, sessionId: sessions > 1 ? sessionId : null,
        personLabels: Array.from({ length: persons }, (_, i) => `p${i}`), sessionLabels: Array.from({ length: sessions }, (_, i) => `m${i}`),
      } as unknown as Dataset;
      expect([...personFirstRows(ds)], `${persons} ${sessions} ${sorted} ${missing}`).toEqual(brute(ds));
    }
  });
});

/**
 * Made-up matches as a big load has them: the same ten players in every match, four rounds each, the teams changing ends
 * by match and round. Everybody runs across the middle to the other end within a round, so any row but the first ones
 * may lie on the other side.
 */
function runningMatches(count: number, steps = 40): Dataset {
  const px: number[] = [], pz: number[] = [], team: number[] = [], person: number[] = [], session: number[] = [], round: number[] = [], time: number[] = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let s = 0; s < count; s++) {
    for (let r = 0; r < 4; r++) {
      const west = rnd() < 0.5 ? 0 : 1;
      const pace = Array.from({ length: 10 }, () => 0.6 + rnd());
      for (let k = 0; k < steps; k++) {
        for (let p = 0; p < 10; p++) {
          const from = p % 2 === west ? -1000 : 1000;
          px.push(from - Math.sign(from) * Math.min(1, (pace[p] * k) / 20) * 2000);
          pz.push(20 * p);
          team.push(p % 2);
          person.push(p);
          session.push(s);
          round.push(r + 1);
          time.push(s * 1000 + r * 100 + k);
        }
      }
    }
  }
  const n = px.length;
  return {
    count: n,
    px: Float32Array.from(px),
    py: new Float32Array(n),
    pz: Float32Array.from(pz),
    time: Float32Array.from(time),
    timeSorted: true,
    teamId: Uint16Array.from(team),
    teamLabels: ['alpha', 'beta'],
    personId: Uint32Array.from(person),
    personLabels: Array.from({ length: 10 }, (_, p) => `player ${p}`),
    personTeam: null,
    personSlot: null,
    teamSizes: null,
    sessionId: Uint32Array.from(session),
    sessionLabels: Array.from({ length: count }, (_, s) => `test_level_2026-01-01_match${s}`),
    attrs: [{ name: 'round', kind: 'number', data: Float32Array.from(round), min: 1, max: 4 }],
  } as unknown as Dataset;
}

/** Some rows of `d`. */
function rowsOf(d: Dataset, rows: number[]): Dataset {
  const of = <T extends { [i: number]: number }>(a: T): T => (a as unknown as Float32Array).constructor === Float32Array ? (Float32Array.from(rows, (r) => a[r]) as unknown as T) : a instanceof Uint16Array ? (Uint16Array.from(rows, (r) => a[r]) as unknown as T) : (Uint32Array.from(rows, (r) => a[r]) as unknown as T);
  return {
    ...d,
    count: rows.length,
    px: of(d.px),
    py: of(d.py),
    pz: of(d.pz),
    time: of(d.time!),
    teamId: of(d.teamId!),
    personId: of(d.personId!),
    sessionId: of(d.sessionId!),
    attrs: d.attrs.map((a) => ({ ...a, data: of(a.data as Uint32Array) }) as AttributeColumn),
  };
}

/** The page's thinned copy as the core makes it (`per_person_rows`): each person's every `step`-th row, and with `starts` the first of each match and round. */
function thinned(d: Dataset, step: number, starts: boolean): Dataset {
  const met = new Set<string>();
  const seen = new Map<number, number>();
  const rows: number[] = [];
  for (let r = 0; r < d.count; r++) {
    const p = d.personId![r];
    const key = `${p} ${d.sessionId![r]} ${(d.attrs[0].data as Float32Array)[r]}`;
    if (starts && !met.has(key)) {
      met.add(key);
      rows.push(r);
      continue;
    }
    const n = seen.get(p) ?? 0;
    if (n % step === 0) rows.push(r);
    seen.set(p, n + 1);
  }
  return rowsOf(d, rows);
}

describe('team sides where the page holds a share of the rows', () => {
  const d = runningMatches(30);
  const all = sideSwaps(d, d.teamId!);
  const differ = (share: Dataset) => sideSwaps(share, share.teamId!).swaps.filter((s, i) => s?.a !== all.swaps[i]!.a).length;

  it('come out the wrong way round from other rows than the first, which is why the core keeps those', () => {
    expect(all.swaps.every(Boolean)).toBe(true);
    expect(all.check.rounds).toBe(120);
    // Every 27th row of each player: a third of the rounds and more would be numbered by the wrong end.
    expect(differ(thinned(d, 27, false))).toBeGreaterThan(30);
    for (const step of [2, 7, 27, 91]) expect(differ(thinned(d, step, true))).toBe(0);
  });

  it('are not told from rows that may lack the first ones: the data’s teams stay, and the matches are counted', () => {
    const cut = { ...thinned(d, 27, false), startsCut: true };
    const r = withTeamSides(cut, true)!;
    expect(r.dataset).toBe(cut);
    expect(r.check).toMatchObject({ sessions: 0, swapped: 0, unknown: 30 });
    expect(sideTableWithCheck(cut)).toEqual({ table: null, unknown: 30 });
    // What the panel reads, the dataset unchanged.
    expect(lineUpSides(cut)).toBe(cut);
    expect(sideCheckOf(cut)?.unknown).toBe(30);
    // Whole rows have nothing unknown to say.
    expect(all.check.unknown).toBeUndefined();
    // Teams that name their side need no line-up, so nothing is missing.
    expect(withTeamSides({ ...cut, teamLabels: ['CT', 'T'] }, true)).toBeNull();
  });

  it('come from the converter’s columns in such rows, match by match', () => {
    const share = thinned(d, 27, false);
    const side = new Float32Array(share.count);
    const from = new Uint32Array(share.count);
    const sides = new Map(all.swaps.map((s, i) => [`${all.parts.session[i]} ${all.parts.round![i]}`, s!.a] as const));
    // The first twenty matches have the converter's sides, the last ten are of an older one.
    for (let r = 0; r < share.count; r++) {
      if (share.sessionId![r] >= 20) continue;
      const a = sides.get(`${share.sessionId![r]} ${(share.attrs[0].data as Float32Array)[r]}`);
      side[r] = share.teamId![r] === a ? 1 : 2;
      from[r] = 1;
    }
    const cut: Dataset = {
      ...share,
      startsCut: true,
      attrs: [
        ...share.attrs,
        { name: 'mapSide', kind: 'number', data: side, min: 0, max: 2 } as unknown as AttributeColumn,
        { name: 'mapSideFrom', kind: 'category', data: from, categories: ['unknown', 'spawn'], min: 0, max: 1 } as unknown as AttributeColumn,
      ],
    };
    const got = sideSwaps(cut, cut.teamId!);
    expect(got.check).toMatchObject({ sessions: 20, unknown: 10 });
    got.swaps.forEach((s, i) => expect(s?.a).toBe(got.parts.session[i] < 20 ? all.swaps[i]!.a : undefined));
  });

  it('nor a level’s spawn markers', () => {
    const points = [{ team: 1, x: -1000, z: 100 }, { team: 2, x: 1000, z: 100 }];
    expect(teamsBySpawns(d, points, 0)).not.toBeNull();
    expect(teamsBySpawns({ ...d, startsCut: true }, points, 0)).toBeNull();
  });
});
