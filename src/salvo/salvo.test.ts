import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { hasVolleys, volleysOf, type Volley } from './volleys';
import { luckDraw, luckOfMany, ringRadius, summarise, turnedKey, verdictOf } from './verdict';

type Row = Record<string, string | number> & { time: number; who?: string; x?: number; z?: number };

/** Rows as objects: text columns categories, numbers numbers (NaN where a row has none). Synthetic only. */
function dataset(rows: Row[]): Dataset {
  const names = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((n) => !['time', 'who', 'x', 'z'].includes(n));
  const attrs: AttributeColumn[] = names.map((name) => {
    if (rows.some((r) => typeof r[name] === 'string')) {
      const cats = [''];
      const data = new Uint32Array(
        rows.map((r) => {
          const v = String(r[name] ?? '');
          let i = cats.indexOf(v);
          if (i < 0) i = cats.push(v) - 1;
          return i;
        }),
      );
      return { name, kind: 'category', data, min: 0, max: cats.length - 1, categories: cats };
    }
    return { name, kind: 'number', data: new Float32Array(rows.map((r) => (typeof r[name] === 'number' ? (r[name] as number) : NaN))), min: 0, max: 0 };
  });
  const labels: string[] = [];
  const personId = new Uint32Array(
    rows.map((r) => {
      const w = r.who ?? '';
      let i = labels.indexOf(w);
      if (i < 0) i = labels.push(w) - 1;
      return i;
    }),
  );
  return {
    id: 't',
    name: 't',
    count: rows.length,
    attrs,
    px: new Float32Array(rows.map((r) => r.x ?? 0)),
    py: new Float32Array(rows.length),
    // The World of Warships load flips z (its hints): the world's z is the data's negated.
    pz: new Float32Array(rows.map((r) => -(r.z ?? 0))),
    axes: { up: 'y', flipX: false, flipY: false, flipZ: true, scale: 1 },
    time: new Float32Array(rows.map((r) => r.time)),
    personId,
    personLabels: labels,
    personTeam: null,
    sessionId: null,
    sessionLabels: [],
  } as unknown as Dataset;
}

// A volley of 4 shells from A at B, 400 units north: aimed 3 units short (B 22 units long), 1 hit.
const salvo = (extra: Partial<Row> = {}): Row => ({
  time: 10, event: 'salvo', who: 'A', x: 0, z: 400, volley: 0, dirX: 0, dirZ: 1, shells: 4, aimDistance: 12000,
  dispH: 200, dispV: 140, sigma: 2, fall: 0.3, unitMetres: 30, ellipseSide: 6.67, ellipseAlong: 15.1, aimSideError: 18,
  closeRange: 0, other: 'B', targetHow: 'hit', toX: 0, toZ: 403, targetYaw: 1.57, targetLength: 16, aimSide: 0,
  aimRange: -3, leadX: 0, leadZ: 403, leadSide: 0, leadRange: -3, turnSide: 0, turnRange: 0, targetSideSpeed: 0,
  targetTurned: 0, turnDegrees: 0, speedChange: 0, hits: 1, hitsExpected: 1.1, hitsBest: 2.0, luckP: 0.45,
  spreadP: 0.5, endsSeen: 4, hitsOther: 0, seconds: 7, weapon: 'main_gun', ammoType: 'AP', calibre: 410,
  ...extra,
} as Row);

const rows: Row[] = [
  { time: 0, event: 'position', who: 'A' },
  { time: 0, event: 'position', who: 'B' },
  salvo(),
  ...[-0.5, 0.2, 0.4, -0.1].map((h, i) => ({ time: 10, event: 'shot', who: 'A', volley: 0, aimH: h, aimV: 0.1 * i, shotId: i } as Row)),
  { time: 17, event: 'impact', who: 'A', volley: 0, shotId: 0, reason: '99', other: 'B', x: 0, z: 403 },
  { time: 17, event: 'impact', who: 'A', volley: 0, shotId: 1, reason: '64', x: 1, z: 399 },
];

describe('volleys from the rows', () => {
  const d = dataset(rows);
  it('finds the volley with its shells and ends', () => {
    expect(hasVolleys(d)).toBe(true);
    const log = volleysOf(d);
    expect(log.volleys).toHaveLength(1);
    const v = log.volleys[0];
    expect(v.person).toBe(0);
    expect(v.targetPerson).toBe(1);
    expect(v.shellH).toEqual([-0.5, 0.2, 0.4, -0.1].map((x) => Math.fround(x)));
    expect(v.ends.map((e) => [e.hit, e.onTarget])).toEqual([[true, true], [false, false]]);
    expect(log.byPerson.get(0)).toHaveLength(1);
    // Each shell's number and gun, and each end's number, to pair a shell with its end.
    expect(v.shellId).toEqual([0, 1, 2, 3]);
    expect(v.shellFrom).toHaveLength(4);
    expect(v.ends.map((e) => e.shot)).toEqual([0, 1]);
  });
  it('turns the line of fire and its right hand through the axis mapping', () => {
    const v = volleysOf(d).volleys[0];
    // north in the data is -z in the world (z flipped); its right hand (east) stays +x
    expect(v.fwd[0]).toBeCloseTo(0);
    expect(v.fwd[1]).toBeCloseTo(-1);
    expect(v.right[0]).toBeCloseTo(1);
    expect(v.right[1]).toBeCloseTo(0);
    expect(v.targetAt?.[2]).toBeCloseTo(-403);
  });
  it('a dataset without salvo rows has none', () => {
    expect(hasVolleys(dataset(rows.filter((r) => r.event !== 'salvo').map((r) => ({ ...r, ellipseSide: 1 }))))).toBe(false);
  });
});

describe("a CS2 shot's spread and its parts", () => {
  it('reads the shot row the server total and the parts from, and none where the file has no total', () => {
    const shotRow = (extra: Partial<Row>): Row => ({ time: 10, event: 'shot', who: 'A', volley: 0, aimH: 0, aimV: 0, shotId: 0, ...extra } as Row);
    const parted = dataset([...rows.filter((r) => r.event !== 'shot'),
      shotRow({ inaccuracy: 0.02, inaccBase: 0.01, inaccScope: 0, inaccAir: 0, inaccFire: 0.004, inaccRest: 0.006, recoilIndex: 2, recoilMagnitude: 30, recoilAngleVariance: 70 })]);
    const i = volleysOf(parted).volleys[0].inacc!;
    expect(i.total).toBeCloseTo(0.02);
    expect(i.fire).toBeCloseTo(0.004);
    expect(i.recoilIndex).toBe(2);
    const totalOnly = dataset([...rows.filter((r) => r.event !== 'shot'), shotRow({ inaccuracy: 0.02 })]);
    expect(Number.isNaN(volleysOf(totalOnly).volleys[0].inacc!.base)).toBe(true);
    expect(base().inacc).toBeNull();
  });
});

const base = (): Volley => volleysOf(dataset(rows)).volleys[0];

describe('the verdict', () => {
  it('a fair aim, short: the aim is to blame', () => {
    const w = verdictOf({ ...base(), aimRange: -8, leadRange: -8, hitsExpected: 0.5, hitsBest: 2 });
    expect(w.grade).toBe('off');
    expect(w.cause).toBe('aim');
    expect(w.range).toBe('short');
    expect(w.side).toBeNull();
    expect(w.say).toBe('offRange');
    expect(w.offMetres).toBeCloseTo(240);
    expect(w.offLengths).toBeCloseTo(0.5);
  });
  it('right for its course, but it turned: the target', () => {
    const w = verdictOf({ ...base(), aimSide: 9, aimRange: 0, leadSide: 1, leadRange: 0, turnSide: -8, turned: true, turnDegrees: 35, hitsExpected: 0.1, hitsBest: 2 });
    expect(w.cause).toBe('turn');
    expect(w.say).toBe('turned');
  });
  it('led too little on a crossing target', () => {
    // moving right at 2 units/s over 7 s; the aim fell 8 units to its left (behind it)
    const w = verdictOf({ ...base(), aimSide: -8, aimRange: 0, leadSide: -8, leadRange: 0, targetSideSpeed: 2, hitsExpected: 0.2, hitsBest: 2 });
    expect(w.lead).toBe('little');
    expect(w.say).toBe('ledLittle');
    expect(verdictOf({ ...base(), aimSide: 8, aimRange: 0, leadSide: 8, leadRange: 0, targetSideSpeed: 2, hitsExpected: 0.2, hitsBest: 2 }).say).toBe('ledMuch');
  });
  it('a good aim with few hits: bad luck; with many: luck', () => {
    expect(verdictOf({ ...base(), hitsExpected: 1.8, hitsBest: 2, hits: 0, luckP: 0.04 }).say).toBe('goodUnlucky');
    expect(verdictOf({ ...base(), hitsExpected: 1.8, hitsBest: 2, hits: 4, luckP: 0.96 }).say).toBe('goodLucky');
    // Luck named only past 1.64 sd: a mid-p of 0.1 is within chance (the luck model is approximate).
    expect(verdictOf({ ...base(), hitsExpected: 1.8, hitsBest: 2, hits: 0, luckP: 0.1 }).say).toBe('goodNormal');
    expect(verdictOf({ ...base(), hitsExpected: 1.8, hitsBest: 2, hits: 2, luckP: 0.5 }).say).toBe('goodNormal');
    expect(verdictOf({ ...base(), hitsExpected: 1.8, hitsBest: 2, hits: NaN, luckP: NaN }).say).toBe('goodNoOutcome');
  });
  it('no target: said so', () => {
    expect(verdictOf({ ...base(), target: '', targetLength: NaN }).say).toBe('noTarget');
  });
});

describe('the summary over volleys', () => {
  it('adds up hits, expected hits, grades and the spread map', () => {
    const v = base();
    const s = summarise([v, { ...v, hits: NaN, luckP: NaN }, { ...v, distance: 3000, hits: 0, hitsExpected: 0.3, luckP: 0.2 }]);
    expect(s.volleys).toBe(3);
    expect(s.judged).toBe(2);
    expect(s.hits).toBe(1);
    expect(s.expected).toBeCloseTo(1.4);
    expect(s.bands.map((b) => b.from)).toEqual([0, 12]);
    expect(s.heat.reduce((a, b) => a + b, 0)).toBe(12);
    expect(s.luck.reduce((a, b) => a + b, 0)).toBe(2);
  });
  it('a volley stopped by an island adds nothing to what was to be expected, and is counted as cover', () => {
    const v = base();
    const island = { ...v, hits: 0, hitsExpected: 5.9, hitsBest: 6, missReason: 'cover', luckJudged: false };
    expect(verdictOf(island).say).toBe('stopped');
    const s = summarise([v, island]);
    expect(s.judged).toBe(2);
    expect(s.expected).toBeCloseTo(v.hitsExpected);
    expect(s.best).toBeCloseTo(v.hitsBest);
    expect(s.causes.cover).toBe(1);
    expect(s.bands.reduce((a, b) => a + b.volleys, 0)).toBe(2);
  });
  it('a volley whose target sank before it came down is no miss of the aim and adds nothing expected', () => {
    const v = base();
    const gone = { ...v, hits: 0, hitsExpected: 0, hitsBest: 3.9, missReason: 'sunk', luckJudged: false, aimSide: 9, aimRange: -15 };
    const w = verdictOf(gone);
    expect(w.say).toBe('targetSunk');
    expect(w.cause).toBe('none');
    const s = summarise([v, gone]);
    expect(s.best).toBeCloseTo(v.hitsBest);
  });
});

describe('rings in the ellipse', () => {
  it('half the shells within the median ring, as the game spreads them', () => {
    // sigma 2: the radius cut at 1 of a half-normal of 0.5; 75,000 real shells put the median at 0.32
    expect(ringRadius(2, 0.5)).toBeCloseTo(0.32, 2);
    expect(ringRadius(2, 1)).toBeCloseTo(1, 3);
    expect(ringRadius(1.5, 0.5)).toBeGreaterThan(ringRadius(2, 0.5));
  });
});

describe('what the target changed in flight', () => {
  // The flag once said "course by 19° or speed by 0 %": only what changed is named.
  it('names the course, the speed or both', () => {
    expect(turnedKey({ turnDegrees: 19, speedChange: 0 })).toBe('salvo.turnedCourse');
    expect(turnedKey({ turnDegrees: 2, speedChange: -0.3 })).toBe('salvo.turnedSpeed');
    expect(turnedKey({ turnDegrees: 25, speedChange: 0.2 })).toBe('salvo.turnedBoth');
    expect(turnedKey({ turnDegrees: NaN, speedChange: NaN })).toBe('salvo.turnedCourse');
  });
});

describe('luck drawn evenly for the histogram', () => {
  // The mid-p piled up in the middle bars where few hits were expected (a miss of 0.3 expected: 0.37 every time).
  it('is level over volleys drawn from the model itself', () => {
    let seed = 7;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const bars = new Array(10).fill(0);
    for (let row = 0; row < 20000; row++) {
      const shells = 6 + (row % 7);
      const p = [0.02, 0.05, 0.15, 0.4][row % 4];
      let hits = 0;
      for (let i = 0; i < shells; i++) if (rand() < p) hits++;
      const u = luckDraw({ row, time: row * 1.7, shells, hits, hitsExpected: shells * p });
      bars[Math.min(9, Math.floor((u as number) * 10))]++;
    }
    for (const b of bars) expect(Math.abs(b - 2000)).toBeLessThan(200);
  });

  it('says nothing where the hits are unknown', () => {
    expect(luckDraw({ row: 1, time: 1, shells: 6, hits: NaN, hitsExpected: 1 })).toBeNull();
  });
});

describe("the converter's own luck", () => {
  it('draws within its share of the outcome', () => {
    for (let row = 0; row < 50; row++) {
      const u = luckDraw({ row, time: row, shells: 6, hits: 1, hitsExpected: 2, luckBelow: 0.3, luckAt: 0.2 }) as number;
      expect(u).toBeGreaterThanOrEqual(0.3);
      expect(u).toBeLessThan(0.5);
    }
  });
});

describe('luck over many volleys', () => {
  // "Unlucky more often than not" was said for 85 hits against 100.5 expected over 31 volleys: within chance.
  it('names luck only beyond what chance gives', () => {
    const per = 6 * 0.5 * 0.5 * (1 + 5 * 0.4);
    expect(luckOfMany({ luckHits: 85, luckExpected: 100.5, variance: 31 * per })).toBe('even');
    expect(luckOfMany({ luckHits: 60, luckExpected: 100.5, variance: 31 * per })).toBe('below');
    expect(luckOfMany({ luckHits: 140, luckExpected: 100.5, variance: 31 * per })).toBe('above');
    expect(luckOfMany({ luckHits: 0, luckExpected: 0, variance: 0 })).toBe('none');
  });
});

describe('no luck said under 8 km', () => {
  // Under 8 km the hits vary too much to tell luck apart (30 replays, split by match): "bad luck" must not fire there.
  it('keeps the aim verdict and drops the luck', () => {
    const unlucky = { ...base(), aimSide: 0, aimRange: 0, leadSide: 0, leadRange: 0, hits: 0, hitsExpected: 3, hitsBest: 3, luckP: 0.01 };
    expect(verdictOf(unlucky).cause).toBe('luck');
    const w = verdictOf({ ...unlucky, luckJudged: false });
    expect(w.luck).toBeNull();
    expect(w.cause).not.toBe('luck');
    expect(w.say).toBe('goodNear');
  });
});

// A War Thunder tank shot: one shell judged in the upright plane at its target (synthetic).
const tankShot = (extra: Partial<Row> = {}): Row => ({
  time: 20, event: 'salvo', who: 'T', x: 0, z: 300, volley: 1, dirX: 0, dirZ: 1, shells: 1, aimDistance: 300,
  unitMetres: 1, ellipseSide: 0, ellipseAlong: 0, other: 'E', targetHow: 'nearest', toX: 0, toY: 1.2, toZ: 300,
  targetYaw: 1.57, targetLength: 6.5, targetBeam: 3.3, targetHeight: 2.4, aimSide: 0.3, aimUp: 0.5, leadX: 0, leadZ: 300,
  leadSide: 0.3, leadUp: 0.5, turnSide: 0, targetTurned: 0, hits: 0, hitsExpected: 0.7, hitsBest: 0.78, luckJudged: 0,
  endsSeen: 1, seconds: 0.4, dispH: 1.6, dispV: 4.2, cover: 0, reason: 'near', fromX: 0, fromY: 1.9, fromZ: 0,
  ...extra,
} as Row);

describe('single shells in the upright plane (War Thunder)', () => {
  const shot = (extra: Partial<Row> = {}, end: Partial<Row> = {}) =>
    volleysOf(dataset([{ time: 0, event: 'position', who: 'T' }, tankShot(extra), { time: 20.4, event: 'impact', who: 'T', volley: 1, reason: '', x: 0, z: 300, ...end } as Row])).volleys[0];
  it('reads the upright columns', () => {
    const v = shot();
    expect(v.aimUp).toBeCloseTo(0.5);
    expect(v.from).not.toBeNull();
    expect(v.missReason).toBe('near');
    expect(v.ends[0].hit).toBe(false);
  });
  it('a miss with the aim on is said plainly', () => {
    expect(verdictOf(shot()).say).toBe('goodMissShell');
    expect(verdictOf(shot({ hits: 1, reason: '' }, { reason: 'hit', other: 'E' })).say).toBe('goodHitShell');
  });
  it('a path into the ground is the ground, and is not a hit', () => {
    const v = shot({ cover: 1, coverAt: 120, reason: 'ground', hitsExpected: 0.6 }, { reason: 'ground' });
    expect(v.ends[0].hit).toBe(false);
    const w = verdictOf(v);
    expect(w.cause).toBe('cover');
    expect(w.say).toBe('ground');
  });
  it('high or low only past metres, side to side by the target', () => {
    const low = verdictOf(shot({ aimUp: -9, hitsExpected: 0.05, reason: 'aim' }));
    expect(low.range).toBe('low');
    expect(low.say).toBe('offRange');
    const right = verdictOf(shot({ aimSide: 9, hitsExpected: 0.05, reason: 'aim' }));
    expect(right.range).toBeNull();
    expect(right.side).toBe('right');
    expect(verdictOf(shot({ aimUp: 3 })).range).toBeNull();
  });
  it('sums causes with the ground', () => {
    const s = summarise([shot({ cover: 1, reason: 'ground' }), shot()], 0.5);
    expect(s.causes.cover).toBe(1);
    expect(s.causes.none).toBe(1);
  });
});

describe('the aim columns load with any converter', () => {
  it('only where the file writes volleys', async () => {
    const { salvoColumns } = await import('../data/automap');
    expect(salvoColumns(['x', 'hitsExpected', 'ellipseSide', 'aimUp', 'cover', 'foo'])).toEqual(['hitsExpected', 'ellipseSide', 'aimUp', 'cover']);
    expect(salvoColumns(['x', 'aimUp', 'hits'])).toEqual([]);
  });
});

describe('a shot with no target', () => {
  it('is still a single shell where it has no ellipse (War Thunder), a volley where it has one', async () => {
    const { isUpright } = await import('./verdict');
    expect(isUpright({ aimUp: NaN, aimRange: NaN, ellipseSide: 0 })).toBe(true);
    expect(isUpright({ aimUp: NaN, aimRange: NaN, ellipseSide: 5 })).toBe(false);
    expect(isUpright({ aimUp: 1, aimRange: NaN, ellipseSide: 0 })).toBe(true);
    expect(isUpright({ aimUp: NaN, aimRange: -3, ellipseSide: 5 })).toBe(false);
  });
});
