import { describe, expect, it } from 'vitest';
import type { Volley } from './volleys';
import { aimEnds, aimFix, endKind, KEEP_FOR, keptVolleys } from './aimLines';

/**
 * A synthetic volley: fired north (+z) from the origin at a target 400 units out lying across the line of fire
 * (heading east), 16 long and 2 wide; 30 metres a unit. Its aim 6 units short and 5 to the right of the lead.
 */
function volley(p: Partial<Volley> = {}): Volley {
  return {
    row: 0, person: 0, session: 0, time: 10, aim: [5, 0, 394], fwd: [0, 1], right: [1, 0], shells: 4, distance: 12000,
    dispH: 200, dispV: 140, sigma: 2, fall: 0.3, unitMetres: 30, ellipseSide: 6, ellipseAlong: 15, aimSideError: 18,
    close: false, target: 'B', targetPerson: 1, targetHow: 'nearest', alsoNear: '', targetAt: [0, 0, 400],
    targetFwd: [1, 0], targetLength: 16, targetHeight: 1, targetBeam: 2, own: true, aimSide: 5, aimUp: NaN,
    cover: false, coverAt: NaN, missReason: '', upLift: NaN, upOff: NaN, from: null, aimRange: -6, leadSide: 5,
    leadRange: -6, turnSide: 0, turnRange: 0, lead: [0, 0, 400], targetSideSpeed: 0, turned: false, turnDegrees: 0,
    speedChange: 0, hits: 0, hitsExpected: 0.5, hitsBest: 2, luckP: 0.5, luckBelow: NaN, luckAt: NaN, luckRho: NaN,
    luckJudged: true, spreadP: 0.5, endsSeen: 0, hitsOther: 0, seconds: 7, weapon: 'main_gun', ammo: 'AP', calibre: 410,
    shellH: [], shellV: [], shellFrom: [], shellId: [], ends: [], inacc: null,
    ...p,
  };
}

describe('where a shell ended against the target', () => {
  const v = volley();
  it('calls it short, over or beside in the line of fire, by the hull it met', () => {
    // The hull lies across the line of fire: 1 deep along it, 8 to each side.
    expect(endKind(v, [0, 0, 397], false, false)).toBe('short');
    expect(endKind(v, [0, 0, 403], false, false)).toBe('over');
    expect(endKind(v, [12, 0, 400], false, false)).toBe('beside');
    // Off both ways: by the larger excess (4 to the side against 1.5 along).
    expect(endKind(v, [12, 0, 402.5], false, false)).toBe('beside');
    expect(endKind(v, [9, 0, 395], false, false)).toBe('short');
  });
  it('turns with the target: bow on, the hull reaches far along the line of fire', () => {
    const bowOn = volley({ targetFwd: [0, 1] });
    expect(endKind(bowOn, [0, 0, 395], false, false)).toBe('beside');
    expect(endKind(bowOn, [3, 0, 400], false, false)).toBe('beside');
    expect(endKind(bowOn, [0, 0, 390], false, false)).toBe('short');
  });
  it('a hit is a hit, another ship another, and without a target nothing is short or over', () => {
    expect(endKind(v, [0, 0, 400], true, true)).toBe('hit');
    expect(endKind(v, [50, 0, 400], true, false)).toBe('other');
    expect(endKind(volley({ target: '', targetAt: null }), [0, 0, 390], false, false)).toBe('free');
  });
});

describe('each shell end', () => {
  it('takes the replay own end by the shell number, else where its recorded point meets the water', () => {
    const v = volley({
      shellH: [0, 0.5],
      shellV: [0, -1],
      shellId: [7, 8],
      shellFrom: [[0, 1, 0], [0, 1, 0]],
      ends: [{ at: [0, 0, 400], hit: true, onTarget: true, shot: 7 }, { at: [90, 0, 90], hit: true, onTarget: false, shot: 99 }],
    });
    const e = aimEnds(v);
    expect(e).toHaveLength(3);
    expect(e[0]).toMatchObject({ kind: 'hit', recorded: true, at: [0, 0, 400], from: [0, 1, 0] });
    // Shell 8: 0.5 of the half-width right (3), a whole half-length short (15): on the water, short.
    expect(e[1].recorded).toBe(false);
    expect(e[1].at[0]).toBeCloseTo(8);
    expect(e[1].at[2]).toBeCloseTo(379);
    expect(e[1].kind).toBe('short');
    // An end with no shot row of its own still shows.
    expect(e[2]).toMatchObject({ kind: 'other', recorded: true });
  });
  it('a single shell judged upright: its one end', () => {
    const v = volley({ ellipseSide: 0, aimRange: NaN, aimUp: 1, ends: [{ at: [0, 0, 410], hit: false, onTarget: false, shot: NaN }] });
    const e = aimEnds(v);
    expect(e).toEqual([{ at: [0, 0, 410], kind: 'over', recorded: true, from: null }]);
  });
});

describe('the correction', () => {
  // The target 1 unit tall at a fall of 0.3: aimed up to 1 / tan(0.3) = 3.23 beyond its middle still meets its side.
  const deep = 1 / Math.tan(0.3);
  it('runs from the aim to the lead, in metres: left of a right aim, further for a short one, half up its side', () => {
    const f = aimFix(volley());
    expect(f).not.toBeNull();
    expect(f!.side).toBeCloseTo(-150);
    expect(f!.range).toBeCloseTo((6 + deep / 2) * 30);
    expect(f!.up).toBe(0);
    expect(f!.lead).toBe(true);
    expect(f!.to[0]).toBeCloseTo(0);
    expect(f!.to[2]).toBeCloseTo(400 + deep / 2);
  });
  it('an aim beyond the middle but up the side is on; past it, back to half up the side', () => {
    expect(aimFix(volley({ leadRange: deep + 3.9 }))!.range).toBe(0);
    const f = aimFix(volley({ leadRange: deep + 10 }));
    expect(f!.range).toBeCloseTo((deep / 2 - deep - 10) * 30);
  });
  it('leaves out what is within a quarter of the target, and gives nothing when the aim was on', () => {
    expect(aimFix(volley({ leadSide: 2, leadRange: -6 }))!.side).toBe(0);
    expect(aimFix(volley({ leadSide: 2, leadRange: 1 }))).toBeNull();
    expect(aimFix(volley({ target: '' }))).toBeNull();
  });
  it('falls back to the target where the rows give no lead', () => {
    const f = aimFix(volley({ leadSide: NaN, leadRange: NaN, aimSide: -10, aimRange: 0 }));
    expect(f!.side).toBeCloseTo(300);
    expect(f!.range).toBe(0);
    expect(f!.lead).toBe(false);
  });
  it('a single shell: side, and up or down past the mark', () => {
    const f = aimFix(volley({ ellipseSide: 0, aimRange: NaN, aimUp: 0.5, upLift: 0, upOff: 0.1, leadSide: 0 }));
    expect(f!.side).toBe(0);
    expect(f!.range).toBe(0);
    expect(f!.up).toBeCloseTo(-15);
    expect(f!.to[1]).toBeCloseTo(-0.5);
  });
  it('scales the place by the load', () => {
    const f = aimFix(volley(), 2);
    expect(f!.to[0]).toBeCloseTo(-5);
    expect(f!.to[2]).toBeCloseTo(394 + (6 + deep / 2) * 2);
  });
});

describe('the volleys kept in the view', () => {
  const vs = [0, 20, 40, 60].flatMap((t) => [volley({ time: t, row: t, person: 0 }), volley({ time: t + 1, row: t + 1, person: 1 })]);
  it('keeps the last N of each shooter, the newest marked', () => {
    const one = keptVolleys(vs, 50, 1);
    expect(one.map((k) => k.v.row)).toEqual([40, 41]);
    expect(one.every((k) => k.newest)).toBe(true);
    const three = keptVolleys(vs, 50, 3);
    expect(three.map((k) => k.v.row)).toEqual([0, 1, 20, 21, 40, 41]);
    expect(three.filter((k) => k.newest).map((k) => k.v.row)).toEqual([40, 41]);
  });
  it('drops a volley KEEP_FOR seconds after it landed, fading at the end, and clamps N to 1..10', () => {
    const late = keptVolleys(vs, 60 + 7 + KEEP_FOR - 1, 1);
    expect(late.map((k) => k.v.row)).toEqual([60, 61]);
    expect(late[0].fade).toBeCloseTo(0.5);
    expect(keptVolleys(vs, 61 + 7 + KEEP_FOR + 1, 1)).toEqual([]);
    expect(keptVolleys(vs, 65, 0).length).toBe(2);
    expect(keptVolleys(vs, 65, 99).length).toBe(8);
  });
});
