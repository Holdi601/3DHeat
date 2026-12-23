import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { hasVolleys, volleysOf, type Volley } from './volleys';
import { ringRadius, summarise, turnedKey, verdictOf } from './verdict';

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
    expect(verdictOf({ ...base(), hitsExpected: 1.8, hitsBest: 2, hits: 0, luckP: 0.05 }).say).toBe('goodUnlucky');
    expect(verdictOf({ ...base(), hitsExpected: 1.8, hitsBest: 2, hits: 4, luckP: 0.95 }).say).toBe('goodLucky');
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
    expect(s.luck[4] + s.luck[2]).toBe(2);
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
