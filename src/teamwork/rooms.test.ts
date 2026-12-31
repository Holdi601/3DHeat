import { describe, expect, it } from 'vitest';
import { analyseTeam } from './analyse';
import { levelDoors } from './doors';
import { floorOf, roomAt } from './floor';
import { eyeAt } from './kit';
import { leavesFrom, Sight } from './sight';
import { house, input, room, track, type Key } from './synth';
import { HOLD, S_CROUCH, S_CUFFED, S_SURRENDERED, type Door, type FindingKind, type TeamEvent, type TeamReport } from './types';

const stand = (at: [number, number], look: number, state = 0, end = 20): Key[] => [{ t: 0, at, look, state }, { t: end, at, look, state }];
const of = (r: TeamReport, k: FindingKind) => r.findings.filter((f) => f.kind === k);
/** Out of the hall into the first room at 3 s, there by 4.5 s, looking `look` from then on. */
const walkIn = (to: [number, number], look: number, late = 0, end = 20): Key[] => [
  { t: 0, at: [0, 4], look: 0 },
  { t: 2 + late, at: [0, 2], look: 0 },
  { t: 3 + late, at: [0, 0], look },
  { t: 4.5 + late, at: to, look },
  { t: end, at: to, look },
];

describe('the rooms of a level', () => {
  const plan = (shape = house(), from: [number, number] = [0, 4]) => {
    const s = new Sight(shape);
    const doors: Door[] = levelDoors(shape.leaves);
    const p = floorOf(s, [track(0, stand(from, 0))], doors, 0)!;
    return { s, doors, p };
  };
  it('are parted at every doorway, walked through or not', () => {
    const { doors, p } = plan();
    expect(p.rooms).toHaveLength(3);
    expect(doors.map((d) => d.source)).toEqual(['shape', 'shape']);
    const [hall, first, second] = [roomAt(p, 0, 0, 3), roomAt(p, 0, 0, -3), roomAt(p, 7, 0, -3)];
    expect(new Set([hall, first, second]).size).toBe(3);
    expect(p.rooms[first].area).toBeGreaterThan(44);
    expect(p.rooms[first].area).toBeLessThan(50);
    expect(p.rooms[first].doors).toHaveLength(2);
    expect(p.rooms[second].doors).toHaveLength(1);
    const side = doors[p.rooms[second].doors[0]];
    expect(Math.hypot(side.at[0] - 4.1, side.at[2] + 3)).toBeLessThan(0.3);
  });
  it('know the door the level names, and take no window and no gap between shelves for one', () => {
    const named = plan(house({ side: 'D' }));
    expect(named.doors.map((d) => d.name)).toContain('D');
    expect(named.p.rooms).toHaveLength(3);
    // The doorway to the second room bricked up to the hip: a window.
    const window = plan(house({ extra: [[4, 0, -3.5, 4.2, 0.9, -2.5]] }));
    expect(roomAt(window.p, 7, 0, -3)).toBe(-1);
    // Two shelves across the first room with a gap between them.
    const shelves = plan(house({ extra: [[-4, 0, -3.2, -0.5, 2, -3], [0.5, 0, -3.2, 4, 2, -3]] }));
    expect(roomAt(shelves.p, 0, 0, -1)).toBe(roomAt(shelves.p, 0, 0, -5));
  });
  it('a yard is no room, the house beside it is, with a way in from there', () => {
    const { p, doors } = plan(house({ yard: true }), [0, -3]);
    const first = p.rooms[roomAt(p, 0, 0, -3)];
    expect(first.outside).toBe(false);
    expect(first.doors).toHaveLength(2);
    const out = first.doors.find((d) => Math.abs(doors[d].at[2]) < 0.5)!;
    expect([0, 1].some((s) => p.rooms[p.sides[out * 2 + s]].outside)).toBe(true);
  });
});

describe('lines of sight', () => {
  it('level lines meet what any line meets', () => {
    const s = new Sight(house({ extra: [[-2, 0, -4, -1, 1.4, -3.3], [1, 0.9, -5, 2.2, 2, -4.4]] }));
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 400; i++) {
      const o: [number, number, number] = [-3.9 + rnd() * 13, 0.3 + Math.round(rnd() * 40) * 0.05, -5.9 + rnd() * 11.7];
      const a = rnd() * 2 * Math.PI;
      const want = s.reach([o[0], Math.round(o[1] / 0.05) * 0.05 + 0.0137, o[2]], [Math.sin(a), 0, -Math.cos(a)], 20, 0, 0);
      expect(s.level(o, Math.sin(a), -Math.cos(a), 20, 0, 0)).toBeCloseTo(want, 2);
    }
  });
  it('a door ajar lets one look past it on one side only', () => {
    const shape = house({ side: 'D' });
    const s = new Sight(shape);
    const doors = levelDoors(shape.leaves);
    const at = (turn: number) => {
      s.leaf = leavesFrom(doors, new Map([['0|D', [{ t: 1, open: true, turn, hinge: [4.1, -3.5] as [number, number] }]]]));
      // From inside the first room through the opening, near the hinge and near the handle.
      return [-3.3, -2.6].map((z) => s.clear([3, 1.5, z], [6, 1.5, z], 2, 0));
    };
    s.leaf = leavesFrom(doors, new Map());
    expect(s.clear([3, 1.5, -2.6], [6, 1.5, -2.6], 2, 0)).toBe(false);
    expect(at(0)).toEqual([false, false]);
    // 40 degrees into the second room: the handle side is free, the hinge side is not.
    expect(at(-(40 * Math.PI) / 180)).toEqual([false, true]);
    expect(at(-Math.PI / 2)).toEqual([true, true]);
  });
  it('somebody crouched does not look over what one standing does', () => {
    const s = new Sight(room({ extra: [[-4, 0, -3.1, 4, 1.35, -3]] }));
    const up = track(0, stand([0, -1], 0));
    const low = track(1, stand([0, -1], 0, S_CROUCH));
    const clear = (t: typeof up) => s.clear(eyeAt(s, t, 1, 0)!, [0, 1.3, -5], 1, 0);
    expect(eyeAt(s, low, 1, 0)![1]).toBeLessThan(1.3);
    expect([clear(up), clear(low)]).toEqual([true, false]);
  });
});

describe('a room gone into', () => {
  it('is told with who was in it, and how long until all of it had been looked at', () => {
    // All the way round in 4 s, from 8 s on.
    const turn = (k: Key[]): Key[] => [...k.slice(0, 4), ...Array.from({ length: 17 }, (_, i): Key => ({ t: 8 + i / 4, at: k[4].at, look: (i * 22.5) % 360 })), { t: 20, at: k[4].at, look: 0 }];
    const r = analyseTeam(input([{ side: 0, keys: turn(walkIn([0, -3], 0)) }]), room());
    const l = r.rooms.find((q) => q.people.length && r.plan!.rooms[q.room].area > 40 && q.t > 2)!;
    expect(l.t).toBeGreaterThan(2.7);
    expect(l.t).toBeLessThan(3.5);
    expect(l.clear).toBeGreaterThan(4);
    expect(l.clear).toBeLessThan(9);
    // The hall they set out from is no room they went into.
    expect(of(r, 'unseen')).toHaveLength(0);
  });
  it('a corner behind a wall that nobody ever looked at is told, and that somebody stood there', () => {
    const wall = room({ extra: [[1.5, 0, -6, 1.7, 2.8, -1.5]] });
    const r = analyseTeam(input([{ side: 0, keys: walkIn([-2, -2], -30) }]), wall);
    const [u] = of(r, 'unseen');
    expect(u.tone).toBe('look');
    expect(u.at[0]).toBeGreaterThan(0);
    expect(u.facts.inside).toBe(0);
    const hid = analyseTeam(input([{ side: 0, keys: walkIn([-2, -2], -30) }, { side: 1, keys: stand([3, -4], 0) }]), wall);
    expect(of(hid, 'unseen')[0].facts.inside).toBe(1);
    expect(of(hid, 'unseen')[0].people).toEqual([0, 1]);
  });
});

describe('ways in', () => {
  // Both look into the far left corner; the door to the second room is on the right.
  const left = [{ side: 0 as const, keys: walkIn([-1, -2], -30) }, { side: 0 as const, keys: walkIn([1, -1.5], -30, 1) }];
  it('a door nobody watched while they stood in the room is told, a watched one is not', () => {
    const r = analyseTeam(input(left), house({ side: 'D' }));
    const [o] = of(r, 'openDoor');
    expect(o.facts).toMatchObject({ door: 'D', shut: 1, came: 0, foe: 0 });
    expect(o.facts.secs).toBeGreaterThan(14);
    expect(o.tone).toBe('look');
    const good = analyseTeam(input([left[0], { side: 0, keys: walkIn([1, -1.5], 64, 1) }]), house({ side: 'D' }));
    expect(of(good, 'openDoor')).toHaveLength(0);
  });
  it('an opponent who came through it is named, with the moment he did', () => {
    const foe: Key[] = [{ t: 0, at: [8, -3], look: -90 }, { t: 12, at: [8, -3], look: -90 }, { t: 14, at: [4.1, -3], look: -90 }, { t: 15, at: [3, -3], look: -90 }, { t: 20, at: [3, -3], look: -90 }];
    const r = analyseTeam(input([...left, { side: 1, keys: foe }]), house());
    const [o] = of(r, 'openDoor');
    expect(o.facts.came).toBe(1);
    expect(o.people[1]).toBe(2);
    expect(o.t).toBeCloseTo(14, 0);
  });
  it('is told of the stretch an opponent used, not of a longer one in which nothing came of it', () => {
    // Ten seconds unwatched, a look at it, then five more in which he comes through.
    const me: Key[] = [...walkIn([0, -3], -90, 0, 14), { t: 14.05, at: [0, -3], look: 90 }, { t: 15, at: [0, -3], look: -90 }, { t: 21, at: [0, -3], look: -90 }];
    const foe: Key[] = [{ t: 0, at: [9.8, -5.9], look: -90 }, { t: 16, at: [9.8, -5.9], look: -90 }, { t: 19, at: [4.1, -3], look: -90 }, { t: 20, at: [3, -3], look: -90 }, { t: 21, at: [3, -3], look: -90 }];
    for (const judged of [[0], [0, 1]]) {
      const o = of(analyseTeam(input([{ side: 0, keys: me }, { side: 1, keys: foe }], [], { judged }), house()), 'openDoor').find((f) => f.side === 0);
      expect(o?.facts).toMatchObject({ came: 1, foe: 1 });
      expect(o!.people[1]).toBe(1);
      expect(o!.t0).toBeGreaterThan(14.5);
    }
  });
  it('one who holds the door sees him come; one who had just turned away did not', () => {
    const foe: Key[] = [{ t: 0, at: [8, -3], look: -90 }, { t: 12, at: [8, -3], look: -90 }, { t: 14, at: [4.1, -3], look: -90 }, { t: 20, at: [4.1, -3], look: -90 }];
    const holds = (until: number): Key[] => [...walkIn([0, -3], 90, 0, until), { t: until + 0.05, at: [0, -3], look: -90 }, { t: 20, at: [0, -3], look: -90 }];
    const go = (until: number) => analyseTeam(input([{ side: 0, keys: holds(until) }, { side: 1, keys: foe }]), house());
    expect(of(go(18), 'held')[0]).toMatchObject({ tone: 'good', people: [0, 1] });
    expect(of(go(12), 'heldLeft')[0]).toMatchObject({ tone: 'look', people: [0, 1] });
  });
});

describe('apart', () => {
  it('somebody in another room far from everybody is told, not the one next door', () => {
    const go = (x: number) => analyseTeam(input([{ side: 0, keys: stand([x, -5], 0) }, { side: 0, keys: stand([-3, 5], 0) }]), house());
    expect(of(go(9), 'apart').map((f) => f.people[0])).toEqual([0, 1]);
    expect(of(go(-3), 'apart').length).toBe(2 * Number(Math.hypot(0, 10) > 10));
  });
});

describe('those who gave up', () => {
  const him = (cuffs: number): Key[] => [{ t: 0, at: [0, -4], look: 180 }, { t: 5, at: [0, -4], look: 180, state: S_SURRENDERED }, ...(cuffs < 20 ? [{ t: cuffs, at: [0, -4] as [number, number], look: 180, state: S_SURRENDERED | S_CUFFED }] : []), { t: 20, at: [0, -4], look: 180, state: S_SURRENDERED | (cuffs < 20 ? S_CUFFED : 0) }];
  const go = (look: number, cuffs: number, ev: Partial<TeamEvent>[] = [], civ: 1 | 2 = 1) =>
    analyseTeam(input([{ side: 0, keys: [{ t: 0, at: [0, -1], look: 0 }, { t: 6, at: [0, -1], look }, { t: 20, at: [0, -1], look }] }, { side: civ, keys: him(cuffs) }, { side: 1, keys: stand([3, -5], 180, S_CUFFED) }], ev), room());
  it('how long until the handcuffs, and by whom', () => {
    const r = go(0, 12, [{ t: 11, kind: 'cuff', by: 0, to: 1 }]);
    expect(of(r, 'cuffed')[0].facts.secs).toBeCloseTo(7, 1);
    expect(of(r, 'cuffed')[0].facts.sure).toBe(1);
    expect(of(r, 'unguarded')).toHaveLength(0);
    expect(of(r, 'notCuffed')).toHaveLength(0);
  });
  it('nobody looking at them meanwhile, and never in handcuffs', () => {
    const [u] = of(go(180, 12), 'unguarded');
    expect(u.facts.gone).toBeCloseTo(6, 0);
    expect(u.tone).toBe('look');
    expect(of(go(180, 12, [], 2), 'unguarded')[0].tone).toBe('fact');
    expect(of(go(0, 99), 'notCuffed')).toHaveLength(1);
    // Gave up at 5, over at 12: no time to do it.
    const short = input([{ side: 0, keys: stand([0, -1], 0) }, { side: 1, keys: him(99) }, { side: 1, keys: stand([3, -5], 180, S_CUFFED) }]);
    short.rounds[0].t1 = 12;
    expect(of(analyseTeam(short, room()), 'notCuffed')).toHaveLength(0);
  });
  it('hit with the weapon down: told once, as a fact, and not when he had just fired', () => {
    const down = stand([0, -4], 180).map((k) => ({ ...k, hold: HOLD.down }));
    const shot = (ev: Partial<TeamEvent>[]) => analyseTeam(input([{ side: 0, keys: stand([0, -1], 0) }, { side: 1, keys: down }], [{ t: 6, kind: 'shot', by: 0 }, { t: 6, kind: 'hit', by: 0, to: 1 }, { t: 6.5, kind: 'hit', by: 0, to: 1 }, ...ev]), room());
    expect(of(shot([]), 'roeLowered').map((f) => f.tone)).toEqual(['fact']);
    expect(of(shot([{ t: 4, kind: 'shot', by: 1 }]), 'roeLowered')).toHaveLength(0);
  });
});

it('between two teams only what an opponent made of it is told', () => {
  const r = analyseTeam(input([{ side: 0, keys: walkIn([-1, -2], -30) }], [], { judged: [0, 1] }), house());
  expect(of(r, 'openDoor').length + of(r, 'unseen').length + of(r, 'apart').length).toBe(0);
});
