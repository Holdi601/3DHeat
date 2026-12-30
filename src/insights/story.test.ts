import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { CANON } from '../data/canonical';
import { ghostRows } from '../data/deaths';
import { hull, inPlace, storyOf, tightPlace } from './story';
import { validateInsights } from './validate';
import type { Insight, InsightReport } from './types';

/**
 * A synthetic battle shaped as a War Thunder server replay reads: each life a
 * track ("name #id"), the player column joining them, a destruction written as
 * a `dead` row, the killer's `kill` row and a `death` row at one moment, the
 * wreck's further `dead` rows as it burns or falls, and its position rows
 * going on at alive 0 until it is removed. A `won` column on every row of the
 * winning side. The names are made up.
 */
interface Row {
  t: number;
  track: string;
  event: string;
  other?: string;
  alive?: number;
  x?: number;
  z?: number;
}

const TEAM: Record<string, number> = { Ash: 0, Birch: 0, Cork: 0, Cedar: 1, Dune: 1, Elm: 1 };

function dataset(rows: Row[], winner = 0): Dataset {
  rows = [...rows].sort((a, b) => a.t - b.t);
  const n = rows.length;
  const tracks = [...new Set(rows.map((r) => r.track))];
  const players = [...new Set(tracks.map((t) => t.split(' #')[0]))];
  const raw = [...new Set(rows.map((r) => r.event))];
  const canonOf = (e: string) => (e === 'dead' || e === 'death' ? 'death' : e);
  const canon = [...new Set(raw.map(canonOf))];
  const others = ['', ...new Set(rows.map((r) => r.other ?? '').filter(Boolean))];
  const cat = (name: string, cats: string[], f: (r: Row) => string): AttributeColumn => ({
    name,
    kind: 'category',
    data: Uint32Array.from(rows, (r) => cats.indexOf(f(r))),
    min: 0,
    max: cats.length - 1,
    categories: cats,
  });
  const team = (r: Row) => TEAM[r.track.split(' #')[0]];
  const attrs: AttributeColumn[] = [
    cat('event', raw, (r) => r.event),
    cat(CANON.event, canon, (r) => canonOf(r.event)),
    cat('player', players, (r) => r.track.split(' #')[0]),
    cat('other', others, (r) => r.other ?? ''),
    { name: 'alive', kind: 'number', data: Float32Array.from(rows, (r) => r.alive ?? NaN), min: 0, max: 1 },
    { name: 'won', kind: 'number', data: Float32Array.from(rows, (r) => (team(r) === winner ? 1 : 0)), min: 0, max: 1 },
  ];
  return {
    id: 'story-wt',
    name: 'story-wt',
    count: n,
    px: Float32Array.from(rows, (r) => r.x ?? 1),
    py: new Float32Array(n),
    pz: Float32Array.from(rows, (r) => r.z ?? 1),
    time: Float32Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => tracks.indexOf(r.track)),
    personLabels: tracks,
    personShared: null,
    sessionId: null,
    sessionLabels: ['match'],
    teamId: Uint16Array.from(rows, team),
    teamLabels: ['1', '2'],
    lifetime: null,
    yaw: null,
    pitch: null,
    timeSorted: true,
    bounds: { minX: -2000, minY: 0, minZ: -2000, maxX: 2000, maxY: 10, maxZ: 2000 },
    timeRange: [rows[0].t, rows[n - 1].t],
    attrs,
  } as unknown as Dataset;
}

/** Position rows of a track from `from` to `to`, alive until `dies` and a wreck after. */
function life(track: string, from: number, to: number, dies = Infinity, x = 0, z = 0): Row[] {
  const out: Row[] = [];
  for (let t = from; t <= to; t += 1) out.push({ t, track, event: 'position', alive: t < dies ? 1 : 0, x, z });
  return out;
}

/** One destruction as the game writes it: dead + kill + death at once, then the wreck's further dead rows. */
function destroy(t: number, killer: string, victim: string, at: [number, number], from: [number, number], wreckRows = 4): Row[] {
  const out: Row[] = [
    { t, track: victim, event: 'dead', x: at[0], z: at[1] },
    { t, track: killer, event: 'kill', other: victim.split(' #')[0], x: from[0], z: from[1] },
    { t, track: victim, event: 'death', other: killer.split(' #')[0], x: at[0], z: at[1] },
  ];
  for (let k = 1; k <= wreckRows; k++) out.push({ t: t + 0.3 * k, track: victim, event: 'dead', x: at[0], z: at[1] });
  return out;
}

/**
 * Side 1 (Ash, Birch, Cork) shoots from a ridge near (500, 500) into a field
 * near (100, 100); side 2 (Cedar, Dune, Elm) dies there, respawns and dies again.
 */
function battle(): Dataset {
  const rows: Row[] = [];
  rows.push(...life('Ash #1', 0, 300, Infinity, 500, 500), ...life('Birch #1', 0, 300, Infinity, 510, 490), ...life('Cork #1', 0, 300, Infinity, 490, 505));
  const victims = ['Cedar', 'Dune', 'Elm'];
  const shooters = ['Ash #1', 'Ash #1', 'Birch #1', 'Ash #1', 'Cork #1', 'Ash #1'].flatMap((s) => [s, s]);
  let t = 20;
  for (let k = 0; k < 12; k++) {
    const v = `${victims[k % 3]} #${Math.floor(k / 3) + 1}`;
    const x = 100 + k * 5;
    rows.push(...life(v, t - 15, t + 20, t, x, 100));
    rows.push(...destroy(t, shooters[k], v, [x, 100], [500 + k, 500]));
    t += 20;
  }
  // Six losses for side 1, far away: elsewhere it does not win every duel.
  rows.push(...life('Elm #9', 250, 300, Infinity, -880, -880));
  for (let k = 0; k < 6; k++) rows.push(...life(`Birch #${k + 2}`, 252 + k * 8, 258 + k * 8, 256 + k * 8, -900, -900), ...destroy(256 + k * 8, 'Elm #9', `Birch #${k + 2}`, [-900, -900], [-880, -880]));
  return dataset(rows);
}

const report = (): InsightReport => ({ grid: { x0: -2000, z0: -2000, fine: 10, mid: 40, coarse: 160, nx: 400, nz: 400 } }) as unknown as InsightReport;

describe('one destruction is one death', () => {
  it('leaves only the first death row of a destruction and drops the wreck', () => {
    const d = dataset([...life('Cedar #1', 0, 30, 10), ...life('Ash #1', 0, 30), ...destroy(10, 'Ash #1', 'Cedar #1', [0, 0], [50, 0], 9)]);
    const ghost = ghostRows(d)!;
    const ev = d.attrs.find((a) => a.name === CANON.event)!;
    let deaths = 0;
    let wreck = 0;
    for (let r = 0; r < d.count; r++) {
      const label = ev.categories![(ev.data as Uint32Array)[r]];
      if (label === 'death' && !ghost[r]) deaths++;
      if (label === 'position' && d.personLabels[d.personId![r]] === 'Cedar #1' && d.time![r] > 10.5 && !ghost[r]) wreck++;
    }
    expect(deaths).toBe(1);
    expect(wreck).toBe(0);
    // The killer's kill row stays.
    const killRow = [...Array(d.count).keys()].find((r) => ev.categories![(ev.data as Uint32Array)[r]] === 'kill')!;
    expect(ghost[killRow]).toBe(0);
  });
});

describe('the match story', () => {
  it('counts each side by its real losses, and every claim holds against the rows', () => {
    const d = battle();
    const s = storyOf({ ds: d, filters: [], session: -1, upm: 1 });
    const result = s.insights.find((i) => i.kind === 'story.result')!;
    expect(result.sentence.params).toMatchObject({ team: '1', losses: 6, otherLosses: 12 });
    const { kept, rejected } = validateInsights({ ds: d, report: report(), matches: s.matches, shown: null }, s.insights);
    expect(rejected).toEqual([]);
    expect(kept.length).toBe(s.insights.length);
  });

  it('names the standout player by their kills, not by one life, and the spot they shot from', () => {
    const d = battle();
    const s = storyOf({ ds: d, filters: [], session: -1, upm: 1 });
    const ash = s.insights.find((i) => i.kind === 'story.player' && i.sentence.params.player === 'Ash')!;
    expect(ash.sentence.params).toMatchObject({ team: '1', kills: 8, deaths: 0, spotKills: 8 });
    expect(ash.moments).toHaveLength(8);
    // Each moment is a kill to watch: when, by whom, of whom.
    expect(ash.moments![0]).toMatchObject({ killer: 'Ash', clock: 20 });
  });

  it('finds the ridge that paid off and the field that was a trap, each a tight outline', () => {
    const d = battle();
    const s = storyOf({ ds: d, filters: [], session: -1, upm: 1 });
    const spot = s.insights.find((i) => i.kind === 'story.spot')!;
    expect(spot.sentence.params).toMatchObject({ team: '1', kills: 12, losses: 0 });
    expect(spot.place!.radius).toBeLessThan(60);
    const trap = s.insights.find((i) => i.kind === 'story.trap' && i.sentence.params.team === '2')!;
    expect(trap.sentence.params).toMatchObject({ team: '2', losses: 12, kills: 0 });
    expect(inPlace(trap.place!, 110, 100)).toBe(true);
    expect(inPlace(trap.place!, 500, 500)).toBe(false);
  });
});

describe('the check', () => {
  it('drops a finding whose number does not hold', () => {
    const d = battle();
    const s = storyOf({ ds: d, filters: [], session: -1, upm: 1 });
    const wrong = structuredClone(s.insights.find((i) => i.kind === 'story.result')!);
    wrong.id = 'wrong';
    (wrong.claims![1] as { value: number }).value = 30;
    const { kept, rejected } = validateInsights({ ds: d, report: report(), matches: s.matches, shown: null }, [wrong]);
    expect(kept).toEqual([]);
    expect(rejected[0].why).toMatch(/deaths: said 30, rows say 12/);
  });

  it("drops a player said to die ten times who died once (the wreck's rows)", () => {
    const d = dataset([...life('Cedar #1', 0, 30, 10), ...life('Ash #1', 0, 30), ...destroy(10, 'Ash #1', 'Cedar #1', [0, 0], [50, 0], 9)]);
    const fragile = {
      id: 'players:x', detector: 'players', kind: 'players.fragile', evidence: { kills: 0, deaths: 10 },
      subject: { personIndex: d.personLabels.indexOf('Cedar #1') }, filters: [], sentence: { key: '', params: {} },
    } as unknown as Insight;
    const right = { ...fragile, id: 'players:y', evidence: { kills: 0, deaths: 1 } } as Insight;
    const { kept, rejected } = validateInsights({ ds: d, report: report(), matches: [], shown: null }, [fragile, right]);
    expect(rejected.map((r) => r.id)).toEqual(['players:x']);
    expect(kept.map((r) => r.id)).toEqual(['players:y']);
  });

  it('leaves out a finding with nothing to count again', () => {
    const d = battle();
    const cover = { id: 'cover:x', detector: 'cover', kind: 'cover.dense', evidence: { ratio: 3 }, subject: {}, filters: [], sentence: { key: '', params: {} } } as unknown as Insight;
    const { kept } = validateInsights({ ds: d, report: report(), matches: [], shown: null }, [cover]);
    expect(kept).toEqual([]);
  });
});

describe('places fitted to their events', () => {
  it('outlines the cluster, not the stray event far away', () => {
    const pts: [number, number, number][] = [];
    for (let i = 0; i < 20; i++) pts.push([100 + (i % 5) * 4, 0, 200 + Math.floor(i / 5) * 4]);
    pts.push([1500, 0, 1500]);
    const pl = tightPlace(pts, 1, 0.9)!;
    expect(pl.radius).toBeLessThan(40);
    expect(inPlace(pl, 108, 206)).toBe(true);
    expect(inPlace(pl, 1500, 1500)).toBe(false);
  });

  it('takes the convex hull', () => {
    const h = hull([[0, 0], [10, 0], [10, 10], [0, 10], [5, 5]]);
    expect(h).toHaveLength(4);
  });
});

describe('vehicles over several matches', () => {
  /** Eight matches: a duel every 20 s, Ash's side the winner of all but the last. `drives` says what a track is in a match, `sent` what a ship sent out. */
  function matches(drives: (track: string, m: number) => string, sent: string[] = []): Dataset {
    const rows: (Row & { m: number })[] = [];
    for (let m = 0; m < 8; m++) {
      const t0 = m * 1000;
      const add = (list: Row[]) => rows.push(...list.map((r) => ({ ...r, m })));
      const [us, them] = [['Ash #1', 'Birch #1', 'Cork #1'], ['Cedar', 'Dune', 'Elm']];
      for (const u of us) add(life(u, t0, t0 + 200, Infinity, 500, 500));
      for (const u of sent) add(life(u, t0, t0 + 200, Infinity, 600, 600));
      for (let k = 0; k < 9; k++) {
        const v = `${them[k % 3]} #${m}${Math.floor(k / 3)}`;
        const t = t0 + 20 * k + 10;
        add([...life(v, t - 9, t + 3, t, 100, 100), ...destroy(t, us[k % 3], v, [100, 100], [500, 500], 0)]);
      }
      add([...life(`Elm #${m}9`, t0 + 185, t0 + 200, Infinity, 100, 100), ...destroy(t0 + 198, `Elm #${m}9`, 'Cork #1', [500, 500], [100, 100], 0)]);
    }
    rows.sort((a, b) => a.t - b.t);
    const d = dataset(rows);
    const col = (name: string, f: (r: Row & { m: number }) => string): AttributeColumn => {
      const of = rows.map(f);
      const categories = [...new Set(of)];
      return { name, kind: 'category', data: Uint32Array.from(of, (x) => categories.indexOf(x)), min: 0, max: categories.length - 1, categories };
    };
    return {
      ...d,
      sessionId: Uint32Array.from(rows, (r) => r.m),
      sessionLabels: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      attrs: [...d.attrs, col('Vehicle', (r) => drives(r.track, r.m)), col('kind', (r) => (/plane/.test(drives(r.track, r.m)) ? 'aircraft' : 'tank')), col('unitKind', (r) => (sent.includes(r.track) ? 'aircraft' : ''))],
    } as Dataset;
  }
  const found = (d: Dataset) => {
    const { insights, matches: list } = storyOf({ ds: d, filters: [], session: -1, upm: 1 });
    const v = insights.filter((i) => i.kind.startsWith('story.vehicle'));
    expect(validateInsights({ ds: d, report: {} as InsightReport, matches: list, shown: null }, v).rejected).toEqual([]);
    return v.map((i) => [i.kind, i.sentence.params.vehicle, i.evidence.kills, i.evidence.lives]);
  };

  it('counts what a track drives in each match, not in its first', () => {
    // Ash, Birch and Cork change over to the badger after four matches: their tracks keep their names.
    const d = matches((t, m) => (/^(Ash|Birch|Cork)/.test(t) ? (m < 4 ? 'otter' : 'badger') : 'mole'));
    expect(found(d)).toContainEqual(['story.vehicleStrong', 'badger', 36, 12]);
    expect(found(d)).toContainEqual(['story.vehicleStrong', 'otter', 36, 12]);
  });

  it('does not count what a ship sent out as lives of the ship', () => {
    const d = matches((t) => (/^(Ash|Birch|Cork)/.test(t) ? 'otter' : 'mole'), ['Ash #sent1', 'Ash #sent2', 'Birch #sent1']);
    expect(found(d).find((x) => x[1] === 'otter')?.[3]).toBe(24);
  });

  it('measures a vehicle against its like, not aircraft against tanks', () => {
    const d = matches((t) => (/^(Ash|Birch|Cork)/.test(t) ? 'plane' : 'mole'));
    expect(found(d)).toEqual([]);
  });
});
