// Marks drawn on a unit stay on the unit (user 2026-12-20, a must): drawn on made-up units that move, turn,
// pitch and roll (a ship, an aircraft), the mark keeps its place in the unit's own frame at every replay time -
// played forwards, backwards, scrubbed and jumped - and when the figure is drawn bigger than true size from far
// away. A line between two units follows both; a ring about a unit keeps its true radius; a ground mark stays.
// A unit that is gone holds its last pose (the engine evaluates its track with no end, `Engine.unitFrame`), and
// before it exists the mark shows where it was drawn. In a session, the mark and the line being drawn reach the
// others with their anchors, and each viewer places them by its own units on the one synced clock: no jump
// when the message arrives late.

import { beforeEach, describe, expect, it } from 'vitest';
import { clearLiveLines, drawingLine, liveLines, markLiveTick, receiveMarkLive } from '../session/markLive';
import { emptyMarks, markShown, useMarks, type MarkStroke } from '../session/marks';
import { cancelDraft, currentDraft, hoverMove, pressDown, pressMove, pressUp, type MarkEnv } from './draft';
import { toLocal, toWorld, type UnitFrame, type V3 } from './frame';
import { pinPoint, strokeLines, strokePoints, type FrameOf } from './geometry';

/** A unit's pose at `t`: moving, turning, pitching and rolling. `born`/`dies` bound its track; after it dies it holds. */
function unitPose(id: number, t: number, scale = 1): UnitFrame | null {
  const born = id === 2 ? 5 : 0;
  const dies = id === 1 ? 40 : Infinity;
  if (t < born) return null;
  const s = Math.min(t, dies);
  const yaw = 0.1 * s + id;
  const pitch = 0.2 * Math.sin(s);
  const roll = 0.3 * Math.cos(0.5 * s);
  const f: [number, number, number] = [Math.cos(pitch) * Math.cos(yaw), Math.sin(pitch), Math.cos(pitch) * Math.sin(yaw)];
  // Up: world up rolled about forward, made square to it.
  const r0 = norm(cross(f, [0, 1, 0]));
  const u0 = cross(r0, f);
  const u: [number, number, number] = [
    u0[0] * Math.cos(roll) + r0[0] * Math.sin(roll),
    u0[1] * Math.cos(roll) + r0[1] * Math.sin(roll),
    u0[2] * Math.cos(roll) + r0[2] * Math.sin(roll),
  ];
  return { x: 100 * id + s * 12, y: 5 + Math.sin(s) * 3 + id * 50, z: Math.cos(s) * 30, f, u, scale };
}
function cross(a: number[], b: number[]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function norm(a: number[]): [number, number, number] {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** A made-up view: units 1 and 2 under the pointer where x < 100 (unit 1) or 100 <= x < 200 (unit 2); the ground elsewhere. */
function env(clock: { t: number; scale: number }): MarkEnv {
  const frame: FrameOf = (p) => unitPose(p, clock.t, clock.scale);
  const unitAt = (x: number) => (x < 100 ? 1 : x < 200 ? 2 : null);
  return {
    // The ground: a plane, x/y of the canvas straight onto it.
    ground: (x, y) => ({ x: x * 10, y: 0, z: y * 10 }),
    // On a unit: a point near its middle, off by the pointer, in the unit's frame - as a ray hitting its hull.
    surface: (x, y) => {
      const u = unitAt(x);
      const fr = u !== null ? frame(u) : null;
      if (!fr) return { x: x * 10, y: 0, z: y * 10 };
      return toWorld(fr, ((x % 100) - 50) / 10, 1, (y - 50) / 10);
    },
    unitAt: (x) => unitAt(x),
    frame,
    time: () => clock.t,
    match: () => 'data#3',
    author: () => 'me',
    markAt: () => null,
    askPin: () => undefined,
  };
}

/** The stroke made, by the id `pressUp` gave. */
const byId = (id: string | null) => useMarks.getState().doc.strokes.find((x) => x.id === id)!;

const near = (a: V3, b: V3, eps = 1e-6) => expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeLessThan(eps);

beforeEach(() => {
  useMarks.setState({ doc: emptyMarks(), tool: 'draw', shape: 'pen', past: [], future: [] });
  cancelDraft();
  clearLiveLines();
});

const TIMES = [10, 11, 25, 39.9, 12, 0, 3, 60, 38, 10.5, 20, 5.2];

describe('a mark drawn on a unit', () => {
  it('keeps its place in the unit frame at every time - forwards, backwards, scrubbed, jumped', () => {
    const clock = { t: 10, scale: 1 };
    const e = env(clock);
    pressDown(e, 40, 40);
    // Drawn over a second while the unit moves on: each point in its frame at its own moment.
    for (let i = 1; i <= 10; i++) {
      clock.t = 10 + i * 0.1;
      pressMove(e, 40 + i * 3, 40 + i);
    }
    const id = pressUp(e, 70, 50)!;
    const s = useMarks.getState().doc.strokes.find((x) => x.id === id)!;
    expect(s.on?.[0]?.on).toBe(1);
    const rel = s.on![0]!.rel;
    for (const t of TIMES) {
      const fr = unitPose(1, t)!;
      const pts = strokePoints(s, (p) => unitPose(p, t));
      pts.forEach((p, i) => {
        const l = toLocal(fr, p);
        expect(l[0]).toBeCloseTo(rel[i * 3], 2);
        expect(l[1]).toBeCloseTo(rel[i * 3 + 1], 2);
        expect(l[2]).toBeCloseTo(rel[i * 3 + 2], 2);
      });
      // And it moved with the unit: the line's first point is where the unit's frame puts it, not where drawn.
      near(pts[0], toWorld(fr, rel[0], rel[1], rel[2]), 1e-3);
    }
  });

  it('moves smoothly while playing, backwards too: no step bigger than the unit makes', () => {
    const clock = { t: 20, scale: 1 };
    const e = env(clock);
    pressDown(e, 50, 50);
    pressMove(e, 60, 55);
    const s = byId(pressUp(e, 60, 55));
    for (const dir of [1, -1]) {
      let prev: V3 | null = null;
      let prevUnit: UnitFrame | null = null;
      for (let k = 0; k <= 600; k++) {
        const t = 20 + dir * k * (1 / 60);
        const p = strokePoints(s, (q) => unitPose(q, t))[0];
        const u = unitPose(1, t)!;
        if (prev && prevUnit) {
          const step = Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z);
          const unitStep = Math.hypot(u.x - prevUnit.x, u.y - prevUnit.y, u.z - prevUnit.z);
          expect(step).toBeLessThan(unitStep + 0.5);
        }
        prev = p;
        prevUnit = u;
      }
    }
  });

  it('stays on the figure when the figure is drawn bigger from far away', () => {
    const clock = { t: 10, scale: 6 };
    const e = env(clock);
    pressDown(e, 30, 30);
    pressMove(e, 35, 35);
    const s = byId(pressUp(e, 35, 35));
    // Up close (true size) the mark shrinks with the figure: its place on the hull, in hull lengths, is the same.
    for (const scale of [1, 3, 6, 12]) {
      const fr = unitPose(1, 15, scale)!;
      const p = strokePoints(s, (q) => unitPose(q, 15, scale))[0];
      const l = toLocal(fr, p);
      expect(l[0]).toBeCloseTo(s.on![0]!.rel[0], 2);
    }
  });

  it('holds at the unit’s last pose once it is gone, and shows where it was drawn before the unit exists', () => {
    const clock = { t: 30, scale: 1 };
    const e = env(clock);
    pressDown(e, 50, 50);
    pressMove(e, 55, 52);
    const s = byId(pressUp(e, 55, 52));
    // Unit 1 dies at 40: at 45 and 90 the mark is where it was at 40.
    const at40 = strokePoints(s, (q) => unitPose(q, 40))[0];
    near(strokePoints(s, (q) => unitPose(q, 45))[0], at40);
    near(strokePoints(s, (q) => unitPose(q, 90))[0], at40);
    // A frame not to be had (data without the unit): where it was drawn.
    near(strokePoints(s, () => null)[0], s.points[0]);
  });

  it('a pin on a unit rides along; a pen line on the ground stays put', () => {
    const clock = { t: 12, scale: 1 };
    const e = env(clock);
    let asked: { at: V3; on: unknown } | null = null;
    e.askPin = (_x, _y, at, on) => (asked = { at, on });
    useMarks.getState().setTool('pin');
    pressDown(e, 20, 20);
    pressUp(e, 20, 20);
    expect(asked).not.toBeNull();
    const id = useMarks.getState().addPin(asked!.at, 'here', 'me', 'k', { on: asked!.on as never, match: 'data#3', t: 12 });
    const pin = useMarks.getState().doc.pins.find((p) => p.id === id)!;
    const a = pinPoint(pin, (q) => unitPose(q, 12));
    const b = pinPoint(pin, (q) => unitPose(q, 30));
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(100);
    useMarks.getState().setTool('draw');
    pressDown(e, 300, 40);
    pressMove(e, 320, 40);
    const g = byId(pressUp(e, 320, 40));
    expect(g.on).toBeUndefined();
    near(strokePoints(g, (q) => unitPose(q, 50))[0], { x: 3000, y: 0, z: 400 });
  });
});

describe('shapes on units', () => {
  it('a line between two units follows both ends', () => {
    const clock = { t: 10, scale: 1 };
    const e = env(clock);
    useMarks.getState().setShape('line');
    pressDown(e, 50, 50);
    pressMove(e, 150, 50);
    const s = byId(pressUp(e, 150, 50));
    expect(s.on?.map((a) => a?.on)).toEqual([1, 2]);
    for (const t of [10, 20, 35, 7]) {
      const [p0, p1] = strokePoints(s, (q) => unitPose(q, t));
      const l0 = toLocal(unitPose(1, t)!, p0);
      const l1 = toLocal(unitPose(2, t)!, p1);
      expect(l0[0]).toBeCloseTo(s.on![0]!.rel[0], 3);
      expect(l1[2]).toBeCloseTo(s.on![1]!.rel[2], 3);
    }
  });

  it('two clicks make a line too, the end following the pointer in between', () => {
    const clock = { t: 10, scale: 1 };
    const e = env(clock);
    useMarks.getState().setShape('arrow');
    pressDown(e, 300, 10);
    pressUp(e, 301, 10);
    expect(currentDraft()?.waiting).toBe(true);
    hoverMove(e, 350, 30);
    expect(currentDraft()?.points[1]).toEqual({ x: 3500, y: 0, z: 300 });
    pressDown(e, 400, 40);
    const id = pressUp(e, 400, 40);
    const s = useMarks.getState().doc.strokes.find((x) => x.id === id)!;
    expect(s.shape).toBe('arrow');
    // The shaft and the two sides of the head.
    expect(strokeLines(s, () => null)).toHaveLength(2);
  });

  it('a ring about a unit goes with it at its true radius, however big the figure is drawn', () => {
    const clock = { t: 10, scale: 4 };
    const e = env(clock);
    useMarks.getState().setShape('circle');
    pressDown(e, 50, 50);
    pressMove(e, 260, 50);
    const s = byId(pressUp(e, 260, 50));
    expect(s.on?.[1]?.abs).toBe(true);
    const radius = (t: number, scale: number) => {
      const ring = strokeLines(s, (q) => unitPose(q, t, scale))[0];
      const c = strokePoints(s, (q) => unitPose(q, t, scale))[0];
      return ring.map((p) => Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z));
    };
    const r0 = radius(10, 4)[0];
    for (const [t, sc] of [
      [20, 1],
      [30, 8],
      [12, 4],
    ])
      for (const r of radius(t, sc)) expect(r).toBeCloseTo(r0, 3);
  });
});

describe('marks in a session', () => {
  it('the line being drawn reaches the others with its unit, and they place it by their own unit - late or not', () => {
    const clock = { t: 10, scale: 1 };
    const e = env(clock);
    e.live = (d, id) => drawingLine(d ? d.points : null, [1, 0, 0], id, d ? { shape: d.shape, width: 4, on: d.on.some((a) => a) ? d.on : undefined } : {});
    pressDown(e, 40, 40);
    for (let i = 1; i <= 5; i++) pressMove(e, 40 + i * 4, 40 + i);
    const sent: string[] = [];
    markLiveTick(1000, (j) => sent.push(j));
    expect(sent).toHaveLength(1);
    // Arrives 150 ms late, at another moment of the replay: placed on the unit as it is then, by the anchor.
    expect(receiveMarkLive(9, sent[0], 1150)).toBe(true);
    const l = liveLines(() => false, 1150)[0];
    expect(l.on?.[0]?.on).toBe(1);
    const asStroke: MarkStroke = { id: 'x', points: l.points, color: l.color, width: l.width ?? 3, author: '', key: '', created: 0, shape: l.shape, on: l.on };
    const mine = currentDraft()!;
    for (const t of [10.15, 10.3, 9.8]) {
      const theirs = strokePoints(asStroke, (q) => unitPose(q, t));
      const ours = strokePoints({ ...asStroke, on: mine.on }, (q) => unitPose(q, t));
      theirs.forEach((p, i) => near(p, ours[i], 0.02));
    }
  });

  it('a finished mark goes through the shared document as plain data and comes out the same', () => {
    const clock = { t: 10, scale: 1 };
    const e = env(clock);
    useMarks.getState().setShape('line');
    pressDown(e, 50, 50);
    pressMove(e, 150, 60);
    const s = useMarks.getState().doc.strokes[0];
    pressUp(e, 150, 60);
    const back = JSON.parse(JSON.stringify(useMarks.getState().doc.strokes[0])) as MarkStroke;
    expect(s).toBeUndefined();
    for (const t of [11, 30]) {
      const a = strokeLines(useMarks.getState().doc.strokes[0], (q) => unitPose(q, t));
      const b = strokeLines(back, (q) => unitPose(q, t));
      expect(b).toEqual(a);
    }
  });
});

describe('which marks show', () => {
  it('a mark shows in its own match (all matches shown counts), and near its time when asked', () => {
    expect(markShown({ match: 'D#3', t: 10 }, 'D#3', 500, false)).toBe(true);
    expect(markShown({ match: 'D#3', t: 10 }, 'D#4', 10, false)).toBe(false);
    expect(markShown({ match: 'D#3', t: 10 }, 'D', 10, false)).toBe(true);
    expect(markShown({ match: 'D', t: 10 }, 'D#2', 10, false)).toBe(true);
    expect(markShown({ match: 'E#3', t: 10 }, 'D#3', 10, false)).toBe(false);
    expect(markShown({ match: 'D#3', t: 10 }, 'D#3', 25, true)).toBe(true);
    expect(markShown({ match: 'D#3', t: 10 }, 'D#3', 45, true)).toBe(false);
    expect(markShown({}, 'D#3', 45, true)).toBe(true);
  });

  it('undo and redo take one’s own marks back and put them back', () => {
    const clock = { t: 10, scale: 1 };
    const e = env(clock);
    pressDown(e, 300, 10);
    pressMove(e, 320, 10);
    pressUp(e, 320, 10);
    expect(useMarks.getState().doc.strokes).toHaveLength(1);
    expect(useMarks.getState().undo()).toBe(true);
    expect(useMarks.getState().doc.strokes).toHaveLength(0);
    expect(useMarks.getState().redo()).toBe(true);
    expect(useMarks.getState().doc.strokes).toHaveLength(1);
    useMarks.getState().remove(useMarks.getState().doc.strokes[0].id);
    expect(useMarks.getState().undo()).toBe(true);
    expect(useMarks.getState().doc.strokes).toHaveLength(1);
  });
});
