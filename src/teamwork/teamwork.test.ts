import { describe, expect, it } from 'vitest';
import { analyseTeam } from './analyse';
import { levelDoors } from './doors';
import { floorOf } from './floor';
import { feetBelow } from './kit';
import { Sight } from './sight';
import { input, room, track, type Key } from './synth';
import { HOLD, S_CUFFED, S_DOWN, S_SURRENDERED, type Door, type FindingKind, type TeamReport } from './types';

/** Through the doorway at `t`, then to `to`, looking `look` from the threshold on. */
const walkIn = (t: number, to: [number, number], look: number, x0 = 0): Key[] => [
  { t: 0, at: [x0, 4], look: 0 },
  { t: t - 1, at: [0, 2], look: 0 },
  { t, at: [0, 0], look },
  { t: t + 0.5, at: [0, -1], look },
  { t: t + 1.5, at: to, look },
  { t: 20, at: to, look },
];
const stand = (at: [number, number], look: number, state = 0): Key[] => [{ t: 0, at, look, state }, { t: 20, at, look, state }];
const of = (r: TeamReport, k: FindingKind) => r.findings.filter((f) => f.kind === k);

describe('doorways', () => {
  it('reads a leaf as a doorway, two leaves side by side as one', () => {
    const leaf = room({ leaf: 'D1' }).leaves[0];
    const [d] = levelDoors([leaf]);
    expect(d.width).toBeCloseTo(1, 2);
    expect(Math.abs(d.along[0])).toBeCloseTo(1, 2);
    const other = { name: 'D2', tris: leaf.tris.map((v, i) => (i % 3 === 0 ? v + 1.02 : v)) };
    const two = levelDoors([leaf, other]);
    expect(two).toHaveLength(1);
    expect(two[0].leaves).toEqual(['D1', 'D2']);
    expect(two[0].width).toBeCloseTo(2.02, 2);
  });

  it('finds a doorway from the shape of the walls, and only that one', () => {
    const s = new Sight(room());
    const found: Door[] = [];
    floorOf(s, [track(0, walkIn(3, [-3, -3], 0))], found, 0);
    expect(found).toHaveLength(1);
    expect(Math.hypot(found[0].at[0], found[0].at[2])).toBeLessThan(0.35);
    expect(found[0].width).toBeCloseTo(1, 1);
  });

  it('knows how far below a recorded position the floor is', () => {
    const s = new Sight(room());
    expect(feetBelow([track(0, walkIn(3, [-3, -3], 0), 0.9)], s)).toBeCloseTo(0.9, 2);
    expect(feetBelow([track(0, walkIn(3, [-3, -3], 0), 0)], s)).toBe(0);
  });
});

describe('room entry', () => {
  it('tells the order, the seconds between and who went which way', () => {
    const r = analyseTeam(input([{ side: 0, keys: walkIn(3, [-3, -2], -40) }, { side: 0, keys: walkIn(3.8, [3, -2], 40, 0.5) }]), room());
    const [e] = of(r, 'entry');
    expect(e.people).toEqual([0, 1]);
    expect(e.facts.ways).toBe('left,right');
    expect(e.t).toBeCloseTo(3, 1);
    expect(e.numbers[0][1]).toBeCloseTo(0.8, 1);
    expect(of(r, 'entryGap')).toHaveLength(0);
  });

  it('two people looking to both sides leave nothing open; both looking left leave the right open', () => {
    const wide = (a: number): Key[] => [...walkIn(3, [-3, -2], a).slice(0, 3), { t: 3.6, at: [-0.5, -1], look: a / 3 }, { t: 5, at: [-3, -1], look: a / 3 }, { t: 20, at: [-3, -1], look: 0 }];
    const good = analyseTeam(input([{ side: 0, keys: wide(-75) }, { side: 0, keys: wide(75).map((k) => ({ ...k, at: [-k.at[0], k.at[1]] as [number, number], t: k.t && k.t < 20 ? k.t + 0.4 : k.t })) }]), room());
    expect(of(good, 'openAngle')).toHaveLength(0);
    expect(of(good, 'allCovered')).toHaveLength(1);
    const bad = analyseTeam(input([{ side: 0, keys: walkIn(3, [-3, -2], -60) }, { side: 0, keys: walkIn(3.8, [-2, -2], -60, 0.5) }, { side: 1, keys: stand([3.5, -1], -90) }]), room());
    const [o] = of(bad, 'openAngle');
    expect(o.facts.where).toBe('right');
    expect(o.facts.inside).toBe(1);
    expect(o.people).toContain(2);
    expect(of(bad, 'sameSide')).toHaveLength(1);
  });

  it('without recorded views nothing is said of what was looked at', () => {
    const blind = input([{ side: 0, keys: walkIn(3, [-3, -2], -60) }]);
    blind.tracks[0][0].yaw.fill(NaN);
    const r = analyseTeam(blind, room());
    expect(of(r, 'entry')).toHaveLength(1);
    expect(of(r, 'openAngle').length + of(r, 'allCovered').length).toBe(0);
  });

  it('an opponent behind a wall in the open angle is not counted as standing in it', () => {
    const r = analyseTeam(input([{ side: 0, keys: walkIn(3, [-3, -2], -60) }, { side: 0, keys: walkIn(3.8, [-2, -2], -60, 0.5) }, { side: 1, keys: stand([3.5, -4], -90) }]), room({ extra: [[2.5, 0, -5, 2.7, 2.8, -0.1]] }));
    expect(of(r, 'openAngle').every((f) => f.facts.inside === 0)).toBe(true);
  });

  it('tells a long wait behind the first, and somebody alone; with a mate in the room already there is no entry', () => {
    const gap = analyseTeam(input([{ side: 0, keys: walkIn(3, [-3, -2], 0) }, { side: 0, keys: walkIn(7, [3, -2], 0, 0.5) }]), room());
    expect(of(gap, 'entryGap')[0].facts.gap).toBeCloseTo(4, 1);
    const solo = analyseTeam(input([{ side: 0, keys: walkIn(3, [-3, -2], 0) }, { side: 0, keys: stand([2, 4], 0) }]), room());
    expect(of(solo, 'alone')).toHaveLength(1);
    const joined = analyseTeam(input([{ side: 0, keys: walkIn(3, [-3, -2], 0) }, { side: 0, keys: stand([0, -3], 0) }]), room());
    expect(of(joined, 'entry')).toHaveLength(0);
  });

  it('a round that ends soon after says nothing of the seconds it did not have', () => {
    const ends = (t1: number) => analyseTeam(input([{ side: 0, keys: walkIn(3, [-3, -2], -60) }, { side: 0, keys: stand([2, 4], 0) }], [], { rounds: [{ id: 0, label: 'm', t0: 0, t1 }] }), room());
    const open = (t1: number) => of(ends(t1), 'openAngle').map((f) => f.facts.open);
    expect(of(ends(9), 'alone')).toHaveLength(0);
    expect(of(ends(12), 'alone')).toHaveLength(1);
    expect(of(ends(4), 'entry')).toHaveLength(1);
    expect([open(4), open(9), open(14)]).toEqual([[], [-2], [-1]]);
    expect(of(ends(9), 'openAngle')[0].t1).toBeLessThanOrEqual(9);
  });

  it('a room the team was in before is no entry, coming out of one is none either', () => {
    const inOut: Key[] = [...walkIn(3, [0, -3], 0).slice(0, 5), { t: 8, at: [0, -3], look: 180 }, { t: 12, at: [0, 3], look: 0 }, { t: 14, at: [0, 3], look: 0 }, { t: 18, at: [0, -3], look: 0 }, { t: 20, at: [0, -3], look: 0 }];
    const r = analyseTeam(input([{ side: 0, keys: inOut }]), room());
    expect(of(r, 'entry').map((f) => Math.round(f.t))).toEqual([3]);
  });

  it('between two teams somebody alone in a doorway is told, not judged', () => {
    const r = analyseTeam(input([{ side: 0, keys: walkIn(3, [-3, -2], 0) }, { side: 0, keys: stand([2, 4], 0) }], [], { judged: [0, 1] }), room());
    expect(of(r, 'alone')[0].tone).toBe('fact');
  });

  it('walking round the end of a wall is not walking through the door in it', () => {
    const r = analyseTeam(input([{ side: 0, keys: [{ t: 0, at: [2.5, 3], look: 0 }, { t: 3, at: [2.5, -3], look: 0 }] }]), { ...room({ leaf: 'D' }), indices: new Uint32Array(0) });
    expect(of(r, 'entry')).toHaveLength(0);
  });
});

describe('sight and shots', () => {
  const shoot = [{ t: 6, kind: 'shot' as const, by: 0 }, { t: 6, kind: 'hit' as const, by: 0, to: 1 }];
  it('counts from the first free line in view to the first shot', () => {
    // The target steps from behind the wall at x > 0.5 into the doorway's line at about 5.4 s.
    const target: Key[] = [{ t: 0, at: [3, -3], look: 180 }, { t: 5, at: [3, -3], look: 180 }, { t: 6, at: [0, -3], look: 180 }, { t: 20, at: [0, -3], look: 180 }];
    const r = analyseTeam(input([{ side: 0, keys: stand([0, 4], 0) }, { side: 1, keys: target }], shoot), room());
    const [f] = of(r, 'firstShot');
    // Line from (0,4) past the jamb at (0.5,-0.1): at z = -3 it is free for x < 0.85, reached at 5.72 s.
    expect(f.facts.took).toBeGreaterThan(0.2);
    expect(f.facts.took).toBeLessThan(0.35);
    expect(f.tone).toBe('good');
  });

  it('a shut door blocks the line until it is opened', () => {
    const still = stand([0, -3], 180);
    const r = analyseTeam(input([{ side: 0, keys: stand([0, 4], 0) }, { side: 1, keys: still }], [{ t: 5.5, kind: 'doorOpen', by: 0, door: 'D' }, ...shoot]), room({ leaf: 'D' }));
    expect(of(r, 'firstShot')[0].facts.took).toBeCloseTo(0.5, 1);
  });

  it('a door walked through that nobody is said to have opened leaves the time unknown', () => {
    const later = stand([0, 4], 0).slice(0, 1).concat([{ t: 10, at: [0, 4], look: 0 }, { t: 14, at: [0, -2], look: 0 }, { t: 20, at: [0, -2], look: 0 }]);
    const r = analyseTeam(input([{ side: 0, keys: later }, { side: 1, keys: stand([1.2, -4], 180) }], [{ t: 9.5, kind: 'shot', by: 0 }, { t: 9.5, kind: 'hit', by: 0, to: 1 }, { t: 12, kind: 'shot', by: 0 }]), room({ leaf: 'D' }));
    expect(of(r, 'firstShot').every((f) => f.tone !== 'good')).toBe(true);
    expect(r.basis.doorsUnrecorded).toBe(1);
  });

  it('somebody hit first is not praised for the first shot', () => {
    const r = analyseTeam(input([{ side: 0, keys: stand([0, 4], 0) }, { side: 1, keys: stand([0, -3], 180) }], [{ t: 5.8, kind: 'hit', by: 1, to: 0 }, ...shoot]), room());
    expect(of(r, 'firstShot').find((f) => f.people[0] === 0)!.facts.before).toBe(1);
  });

  it('gives no time where the wall stood between, or the target was behind the back', () => {
    const wall = analyseTeam(input([{ side: 0, keys: stand([3, 4], 0) }, { side: 1, keys: stand([3, -3], 180) }], shoot), room());
    expect(of(wall, 'firstShot')).toHaveLength(0);
    const back = analyseTeam(input([{ side: 0, keys: stand([0, 1], 180) }, { side: 1, keys: stand([0, -3], 180) }], shoot), room());
    expect(of(back, 'firstShot')).toHaveLength(0);
  });

  it('two lines onto one opponent from apart are a crossfire, from one place not', () => {
    const at = (x: number) => analyseTeam(input([{ side: 0, keys: stand([-3, -1], 45) }, { side: 1, keys: stand([0, -4], 180) }, { side: 0, keys: stand([x, -1], x > 0 ? -45 : 45) }], shoot), room());
    expect(of(at(3), 'crossfire')).toHaveLength(1);
    expect(of(at(-2.5), 'crossfire')).toHaveLength(0);
  });

  it('a team mate in the line: told with the weapon up, not with it down, not through a wall, and a shot past him', () => {
    const pair = (hold: number, z: number, ev: { t: number; kind: 'shot'; by: number }[] = []) =>
      analyseTeam(input([{ side: 0, keys: stand([3, 4], 0).map((k) => ({ ...k, hold })) }, { side: 0, keys: stand([3, z], 0) }], ev), room());
    expect(of(pair(HOLD.up, 2), 'muzzle')[0].people).toEqual([0, 1]);
    const steered = input([{ side: 0, keys: stand([3, 4], 0) }, { side: 0, keys: stand([3, 2], 0) }]);
    steered.people[0].ai = true;
    expect(of(analyseTeam(steered, room()), 'muzzle')).toHaveLength(0);
    expect(of(pair(HOLD.down, 2), 'muzzle')).toHaveLength(0);
    expect(of(pair(HOLD.up, -2), 'muzzle')).toHaveLength(0);
    expect(of(pair(HOLD.down, 2, [{ t: 5, kind: 'shot', by: 0 }]), 'shotAcross')).toHaveLength(1);
  });
});

describe('rules of engagement', () => {
  const run = (side: 1 | 2, state: number, kind: 'hit' | 'shot' | 'kill' = 'hit', by = 0) =>
    analyseTeam(input([{ side: 0, keys: stand([0, -1], 0) }, { side, keys: stand([0, -4], 180, state) }, { side: 1, keys: stand([3, -4], 180) }], [{ t: 6, kind, by, to: kind === 'shot' ? -1 : 1 }]), room());
  it('tells hits and shots on people who gave up, are cuffed, or are civilians', () => {
    expect(of(run(1, S_SURRENDERED), 'roeSurrendered')).toHaveLength(1);
    expect(of(run(1, S_CUFFED, 'kill'), 'roeCuffed')[0].facts.what).toBe('killed');
    expect(of(run(1, S_SURRENDERED, 'shot'), 'roeSurrendered')[0].facts.what).toBe('shot');
    expect(of(run(2, 0), 'roeCivilian')).toHaveLength(1);
  });
  it('somebody who dies of earlier wounds after giving up was not shot after giving up', () => {
    const ev = (shot: number) => [{ t: shot, kind: 'shot' as const, by: 0 }, { t: 12, kind: 'kill' as const, by: 0, to: 1 }];
    const man: Key[] = [{ t: 0, at: [0, -4], look: 180 }, { t: 7, at: [0, -4], look: 180, state: S_SURRENDERED }, { t: 20, at: [0, -4], look: 180, state: S_SURRENDERED }];
    const go = (shot: number) => analyseTeam(input([{ side: 0, keys: stand([0, -1], 0) }, { side: 1, keys: man }], ev(shot)), room());
    expect(of(go(4), 'roeSurrendered')).toHaveLength(0);
    expect(of(go(11.9), 'roeSurrendered')).toHaveLength(1);
  });

  it('says nothing of an armed suspect, nor of what suspects do', () => {
    expect(run(1, 0).findings.filter((f) => f.kind.startsWith('roe'))).toHaveLength(0);
    expect(run(2, 0, 'hit', 2).findings.filter((f) => f.kind.startsWith('roe'))).toHaveLength(0);
  });
  it('somebody who gives up only as the bullet lands had not given up before', () => {
    const late: Key[] = [{ t: 0, at: [0, -4], look: 180 }, { t: 5.95, at: [0, -4], look: 180, state: S_SURRENDERED }, { t: 20, at: [0, -4], look: 180, state: S_SURRENDERED }];
    const r = analyseTeam(input([{ side: 0, keys: stand([0, -1], 0) }, { side: 1, keys: late }], [{ t: 6, kind: 'hit', by: 0, to: 1 }]), room());
    expect(of(r, 'roeSurrendered')).toHaveLength(0);
  });
});

describe('trades', () => {
  const dies = (t: number, at: [number, number]): Key[] => [{ t: 0, at, look: 0 }, { t, at, look: 0, state: S_DOWN }, { t: 20, at, look: 0, state: S_DOWN }];
  const people = [{ side: 0 as const, keys: dies(5, [0, -1]) }, { side: 0 as const, keys: stand([1, 1], 0) }, { side: 1 as const, keys: stand([0, -4], 180) }];
  it('a death answered within five seconds is a trade, later or never not', () => {
    const one = { t: 5, kind: 'kill' as const, by: 2, to: 0 };
    const good = analyseTeam(input(people, [one, { t: 7, kind: 'kill', by: 1, to: 2 }]), room());
    expect(of(good, 'trade')[0].facts.secs).toBeCloseTo(2);
    const bad = analyseTeam(input(people, [one, { t: 11, kind: 'kill', by: 1, to: 2 }]), room());
    expect(of(bad, 'trade')).toHaveLength(0);
    expect(of(bad, 'untraded')[0].facts.near).toBeCloseTo(Math.hypot(1, 2), 1);
  });
  it('a round that ends before the five seconds are over had no time for an answer', () => {
    const ends = (t1: number) => of(analyseTeam(input(people, [{ t: 5, kind: 'kill', by: 2, to: 0 }], { rounds: [{ id: 0, label: 'm', t0: 0, t1 }] }), room()), 'untraded');
    expect(ends(6)).toHaveLength(0);
    expect(ends(10)).toHaveLength(1);
  });
});

it('without a level still tells the order through a known door, and says nothing that needs walls', () => {
  const r = analyseTeam(input([{ side: 0, keys: walkIn(3, [-3, -2], 0) }, { side: 0, keys: walkIn(4, [3, -2], 0, 0.5) }]), { vertices: new Float32Array(0), indices: new Uint32Array(0), leaves: room({ leaf: 'D' }).leaves });
  expect(r.basis.level).toBe(false);
  expect(of(r, 'entry')).toHaveLength(1);
  expect(of(r, 'openAngle').length + of(r, 'allCovered').length).toBe(0);
});
