import { describe, expect, it } from 'vitest';
import { analyseTeam } from './analyse';
import { roomAt } from './floor';
import { floorFor, floorPicked, roundAt, useTeamFloor, withTeamFloor } from './floorNow';
import { coloursOf, floorMarks, painterOf, roomNumbers, seatAt, type Paint } from './paint';
import { house, input, room, type Key } from './synth';
import { reportBuffers } from './worker';

/** Into the first room at 3 s, looking to the left corner until 10 s, then all the way round to the right. */
const walk = (x: number, late = 0): Key[] => [
  { t: 0, at: [0, 4], look: 0 },
  { t: 2 + late, at: [0, 2], look: 0 },
  { t: 3 + late, at: [0, 0], look: -30 },
  { t: 4.5 + late, at: [x, -2], look: -30 },
  { t: 10, at: [x, -2], look: -30 },
  ...Array.from({ length: 17 }, (_, i): Key => ({ t: 10.5 + i / 4, at: [x, -2], look: (330 + (i + 1) * 20) % 360 })),
  { t: 20, at: [x, -2], look: 300 },
];
const area = (p: Paint, amber: boolean): number => {
  let a = 0;
  for (let i = 0; i < p.count; i += 3) {
    const v = [0, 1, 2].map((k) => (i + k) * 7);
    if ((Math.abs(p.data[v[0] + 3] - 1) < 1e-6 && Math.abs(p.data[v[0] + 4] - 0.62) < 1e-6) !== amber) continue;
    const [x, z] = [0, 2].map((c) => v.map((q) => p.data[q + c]));
    a += Math.abs((x[1] - x[0]) * (z[2] - z[0]) - (x[2] - x[0]) * (z[1] - z[0])) / 2;
  }
  return a;
};

describe('who looks where, on the floor', () => {
  const rep = analyseTeam(input([{ side: 0, keys: walk(-1) }]), room());
  const paint = painterOf(rep, 1, 0);

  it('the fan ends at the walls and lies on the floor', () => {
    const p = paint.at(0, 8)!;
    for (let i = 0; i < p.count; i++) {
      expect(p.data[i * 7]).toBeGreaterThan(-4.05);
      expect(p.data[i * 7 + 2]).toBeGreaterThan(-6.05);
      expect(p.data[i * 7 + 1]).toBeCloseTo(0.06, 1);
    }
    // 60 degrees from (-1, -2) into the corner at (-4, -6).
    expect(area(p, false)).toBeGreaterThan(8);
    expect(area(p, false)).toBeLessThan(16);
  });
  it('the floor of the room nobody looked at yet is amber, and goes once it was looked at', () => {
    // Not gone into yet: nothing to have looked at.
    expect(area(paint.at(0, 1)!, true)).toBe(0);
    const [before, after] = [paint.now(0, 9)!.open, paint.now(0, 19)!.open];
    expect(before).toBeGreaterThan(8);
    expect(area(paint.at(0, 9)!, true)).toBeCloseTo(before, 0);
    expect(after).toBeLessThan(2);
  });
  it('the same moment gives the same array, another one another', () => {
    const a = paint.at(0, 8);
    expect(paint.at(0, 8)).toBe(a);
    expect(paint.at(0, 8.1)).not.toBe(a);
    expect(paint.at(0, 60)).toBeNull();
  });
  it('is in the level\'s own units', () => {
    const p = painterOf(rep, 100, 0).at(0, 8)!;
    expect(Math.min(...Array.from({ length: p.count }, (_, i) => p.data[i * 7]))).toBeLessThan(-300);
  });
  it('between two samples a view turns the short way', () => {
    const w = rep.watch[0];
    const a = seatAt(w, 0, 11)!;
    const b = seatAt(w, 0, 11.125)!;
    expect(b.yaw - a.yaw).toBeGreaterThanOrEqual(0);
    expect(b.yaw - a.yaw).toBeLessThan(0.5);
    expect(b.eye[1]).toBeCloseTo(1.62, 1);
  });
});

it('a way in is marked while nobody looks at it, and no more once they went through', () => {
  const keys = walk(1);
  const r = analyseTeam(input([{ side: 0, keys: [...keys.slice(0, 5), { t: 12, at: [1, -2], look: 75 }, { t: 14, at: [1, -2], look: 75 }, { t: 16, at: [6, -3], look: 90 }, { t: 20, at: [6, -3], look: 90 }] }]), house());
  const paint = painterOf(r, 1, 0);
  const side = r.doors.findIndex((d) => d.at[0] > 3);
  const at = (t: number) => paint.now(0, t)!.doors.find((d) => d.door === side)?.watched;
  expect(at(8)).toBe(false);
  expect(at(13)).toBe(true);
  expect(at(19)).toBeUndefined();
});

it('people keep their colour, rooms their number', () => {
  const r = analyseTeam(input([{ side: 0, keys: walk(-1) }, { side: 0, keys: walk(1, 1) }]), room());
  const c = coloursOf(r);
  expect(c.get(0)).not.toEqual(c.get(1));
  const n = roomNumbers(r);
  // The first they went into, not the hall they set out from.
  expect(n.get(roomAt(r.plan!, 0, 0, -3))).toBe(1);
  expect(n.get(roomAt(r.plan!, 0, 0, 3))).toBe(2);
});

it('the report goes to the page without a copy, all of its arrays', () => {
  const r = analyseTeam(input([{ side: 0, keys: walk(-1) }, { side: 1, keys: walk(1, 1) }], [], { judged: [0, 1] }), room());
  const want = [r.plan!.col, r.plan!.room, r.plan!.sides, r.watch[0].eye, r.watch[0].free, ...r.watch[0].seen].map((a) => a.buffer);
  const got = reportBuffers(r);
  for (const b of want) expect(got).toContain(b);
  const [nodes, rooms] = [r.plan!.n, r.rooms.length];
  const there = structuredClone(r, { transfer: got });
  expect(r.plan!.col.length).toBe(0);
  expect([there.plan!.col.length, there.rooms.length]).toEqual([nodes, rooms]);
  expect(painterOf(there, 1, 0).at(0, 8)!.count).toBeGreaterThan(100);
});

it('squares a finding names are painted as they are', () => {
  const r = analyseTeam(input([{ side: 0, keys: walk(-1) }]), room());
  const p = r.plan!;
  const nodes = Array.from({ length: p.n }, (_, i) => i).filter((i) => p.room[i] === roomAt(p, 0, 0, -3));
  const m = floorMarks(p, [{ nodes, tone: 'look' }], 1)!;
  expect(area(m, true)).toBeCloseTo(nodes.length / 16, 1);
  // Rows of quads, not a quad a square.
  expect(m.count / 6).toBeLessThan(40);
});

describe('what the engine lays on the ground', () => {
  const rep = analyseTeam(input([{ side: 0, keys: walk(-1) }]), room());
  const base = { data: new Float32Array(21), count: 3 };
  it('the views follow the time, a switch takes them off, and what lay there stays', () => {
    expect(withTeamFloor(base, 8, -1)).toBe(base);
    floorFor({ report: rep, rounds: [{ id: 0, label: '1', t0: 0, t1: 20 }], sessions: [-1], upm: 1 });
    const a = withTeamFloor(base, 8, -1)!;
    expect(a.count).toBeGreaterThan(100);
    expect(withTeamFloor(base, 8, -1)).toBe(a);
    expect(withTeamFloor(null, 30, -1)).toBeNull();
    useTeamFloor.setState({ on: false });
    expect(withTeamFloor(base, 8, -1)).toBe(base);
    floorPicked(rep.findings.find((f) => f.marks.some((m) => m.kind === 'floor')) ?? null);
    useTeamFloor.setState({ on: true });
    floorFor(null);
    expect(withTeamFloor(base, 8, -1)).toBe(base);
  });
  it('rounds that lie over each other are told apart by the session played', () => {
    const of = { rounds: [{ id: 0, label: '1', t0: 0, t1: 20 }, { id: 1, label: '2', t0: 0, t1: 15 }], sessions: [4, 7] };
    expect(roundAt(of, 5, 7)).toBe(1);
    expect(roundAt(of, 5, -1)).toBe(-1);
    expect(roundAt(of, 18, -1)).toBe(0);
  });
});

it('a room says who came in after whom', () => {
  const r = analyseTeam(input([{ side: 0, keys: walk(1, 1) }, { side: 0, keys: walk(-1) }]), room());
  const l = r.rooms.find((q) => q.t > 1)!;
  expect(l.people).toEqual([1, 0]);
  expect(l.came[1] - l.came[0]).toBeCloseTo(1, 1);
});
