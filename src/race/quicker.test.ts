import { describe, expect, it } from 'vitest';
import { align } from './align';
import type { Coach, CoachCorner } from './coach';
import type { LapTrace } from './lap';
import { judgedLap, lapCalled, lineSentence, mostToGain, otherLaps, quickerSentence, quickerThere } from './quicker';

/** 1000 m straight on, slowing to `slow` m/s at 500 m; full throttle from `on` m, brakes from `off` m. */
function lap(id: string, slow: number, on: number, off: number, over: Partial<LapTrace> = {}, jump = 0): LapTrace {
  const n = 1001;
  const speed = Float32Array.from({ length: n }, (_, i) => Math.min(50, slow + Math.abs(i - 500) / 5));
  const time = new Float32Array(n);
  for (let i = 1; i < n; i++) time[i] = time[i - 1] + 1 / speed[i - 1] - (i === 450 ? jump : 0);
  const of = (f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i));
  return {
    id, label: id, source: '', game: 'g', car: { name: 'Car', pi: 1 }, seconds: time[n - 1], complete: true, count: n,
    channels: { time, speed, distance: of((i) => i), x: of((i) => i), y: of(() => 0), z: of(() => 0), throttle: of((i) => (i >= on ? 1 : 0)), brake: of((i) => (i >= off && i < 500 ? 1 : 0)) },
    ...over,
  };
}
const corner = { corner: 5, start: [300, 0, 0], middle: [500, 0, 0], end: [800, 0, 0] } as unknown as CoachCorner;
const at = (laps: LapTrace[]) => {
  const a = align(laps[0], laps);
  return quickerThere(a, a.laps[0], corner);
};

describe('a quicker lap in the same corner', () => {
  it('says how much faster it was and what was different, from the laps alone', () => {
    const q = at([lap('mine', 20, 560, 310), lap('slower', 18, 560, 310), lap('quick', 25, 530, 330)])!;
    expect(q.lap.id).toBe('quick');
    expect(q.seconds).toBeGreaterThan(0.5);
    expect(q.slowest).toBeCloseTo(5, 0);
    expect(q.throttle).toBeCloseTo(30, -1);
    expect(q.braking).toBeCloseTo(20, -1);
    const s = quickerSentence(q, 5, 'Lap 4');
    expect(s).toMatch(/^Corner 5: Lap 4 was \d\.\d\d s faster here, with the brakes on 20 m later, 18 km\/h more at the slowest point, and full throttle 30 m earlier\.$/);
  });

  it('says so when it is the other way round, and nothing where nothing differs', () => {
    const q = { lap: lap('a', 20, 560, 310), seconds: 0.2, slowest: -3, exit: 0, braking: -9 };
    expect(quickerSentence(q, 1, 'Lap 2')).toMatch(/brakes on 9 m earlier and 11 km\/h less at the slowest point/);
    expect(quickerSentence({ ...q, slowest: 0, braking: 1 }, 1, 'Lap 2')).toBe('Corner 1: Lap 2 was 0.20 s faster here.');
  });

  it('does not compare one braking with another', () => {
    const early = lap('b', 25, 530, 330);
    for (let i = 230; i < 260; i++) early.channels.brake[i] = 1;
    expect(at([lap('mine', 20, 560, 310), early])!.braking).toBeCloseTo(20, -1);
    expect(at([lap('mine', 20, 560, 310), lap('c', 25, 530, 400)])!.braking).toBeUndefined();
  });

  it('takes no other car, no simulated lap and no lap with a jump in it', () => {
    const mine = lap('mine', 20, 560, 310);
    expect(at([mine, lap('b', 25, 530, 330, { car: { name: 'Other', pi: 1 } })])).toBeUndefined();
    expect(at([mine, lap('b', 25, 530, 330, { coach: {} as Coach })])).toBeUndefined();
    expect(at([mine, lap('b', 20, 560, 310, {}, 3)])).toBeUndefined();
  });

  it('lays its line beside the judged one: which side, and where it turned in', () => {
    // 200 m on, a quarter circle of 60 m radius to the left or right, 200 m on; the other lap turns in later and tighter, onto the same exit.
    const bend = (id: string, turn: number, side: number, out: number, slow: number): LapTrace => {
      const pts: [number, number][] = [];
      for (let s = 0; s < 200 + turn; s++) pts.push([s, 0]);
      for (let w = 0; w < Math.PI / 2; w += 1 / (60 + out)) pts.push([200 + turn + (60 + out) * Math.sin(w), side * (60 + out) * (1 - Math.cos(w))]);
      const [ex, ez] = pts[pts.length - 1];
      for (let s = 1; s < 200; s++) pts.push([ex, ez + side * s]);
      const base = lap(id, 20, 330, 100);
      const n = pts.length;
      const speed = Float32Array.from({ length: n }, (_, i) => Math.min(40, slow + Math.abs(i - 250) / 6));
      const time = new Float32Array(n);
      for (let i = 1; i < n; i++) time[i] = time[i - 1] + 1 / speed[i - 1];
      const of = (f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i));
      return { ...base, count: n, seconds: time[n - 1], channels: { time, speed, distance: of((i) => i), x: of((i) => pts[i][0]), y: of(() => 0), z: of((i) => pts[i][1]), throttle: of((i) => (i > 270 ? 1 : 0)), brake: of((i) => (i > 150 && i < 240 ? 1 : 0)) } };
    };
    for (const side of [1, -1]) {
      const [mine, late] = [bend('mine', 0, side, 0, 18), bend('late', 12, side, -12, 21)];
      const a = align(mine, [mine, late]);
      const q = quickerThere(a, a.laps[0], { corner: 2, start: [140, 0, 0], middle: [240, 0, side * 14], end: [260, 0, side * 200] } as unknown as CoachCorner)!;
      expect(q.line!.later).toBeGreaterThan(8);
      expect(q.line!.later).toBeLessThan(16);
      expect(q.line!.middle).toBeGreaterThan(2);
      expect(Math.abs(q.line!.exit)).toBeLessThan(1.5);
      expect(lineSentence(q)).toMatch(/^Its line: turned in \d+ m later and \d\.\d m further out at the slowest point/);
    }
  });

  it('says nothing of a line that was much the same, or cannot be laid beside', () => {
    const q = { lap: lap('a', 20, 560, 310), seconds: 0.2, slowest: 0, exit: 0 };
    expect(lineSentence(q)).toBeUndefined();
    expect(lineSentence({ ...q, line: { turnIn: 0.2, middle: -0.3, exit: 0.1, later: 3 } })).toBeUndefined();
    expect(lineSentence({ ...q, line: { turnIn: 0, middle: -1.5, exit: 0, later: 0 } })).toMatch(/^Its line: 1\.5 m further in at the slowest point\.$/);
    // No bend in the road: no inside and no outside.
    expect(at([lap('mine', 20, 560, 310), lap('quick', 25, 530, 330)])!.line).toBeUndefined();
  });

  it('calls a lap as the lap list does', () => {
    expect(lapCalled(lap('a', 20, 560, 310, { place: 3, label: 'Car · lap 3' }))).toBe('lap 3');
    expect(lapCalled(lap('a', 20, 560, 310, { place: 3 }), 'lap 3')).toBe('lap 3');
    expect(lapCalled(lap('a', 20, 560, 310, { place: 1 }), 'Ann · Car #1')).toBe('Ann · Car #1');
    expect(lapCalled(lap('a', 20, 560, 310), 'car #3')).toBe('car #3');
  });

  it('puts the corners a driven lap was faster in first, then the furthest from the best lap', () => {
    const c = (n: number, gap: number) => ({ corner: n, seconds: 5 + gap, best: 5 }) as CoachCorner;
    const coach = { order: [1, 2, 3], corners: [c(1, 0.9), c(2, 0.1), c(3, 0.4), c(4, 2)] } as Coach;
    const by = (m: Record<number, number>) => mostToGain(coach, (k) => (m[k.corner] ? { seconds: m[k.corner] } : undefined)).map((k) => k.corner);
    expect(by({ 2: 0.2, 3: 0.3 })).toEqual([3, 2, 1, 4]);
    expect(by({})).toEqual([1, 3, 2, 4]);
  });

  it('counts only driven laps of the same car as laps to go by', () => {
    const laps = [lap('mine', 20, 560, 310), lap('b', 25, 530, 330, { car: { name: 'Other', pi: 1 } }), lap('best', 25, 530, 330, { coach: {} as Coach })];
    const a = align(laps[0], laps);
    expect(otherLaps(a, a.laps[0])).toBe(0);
    const more = align(laps[0], [...laps, lap('c', 21, 560, 310)]);
    expect(otherLaps(more, more.laps[0])).toBe(1);
  });

  it('finds the lap the simulation spoke of by its time', () => {
    const [a, b] = [lap('a', 20, 560, 310), lap('b', 25, 530, 330)];
    expect(judgedLap(align(a, [a, b]), { seconds: b.seconds } as Coach)?.lap.id).toBe('b');
    expect(judgedLap(align(a, [a, b]), { seconds: 1 } as Coach)).toBeUndefined();
    // Two laps as quick as each other: its place in the recording says which, and a few thousandths are only rounding.
    const [c, d] = [lap('c', 20, 560, 310, { place: 1 }), lap('d', 20, 560, 310, { place: 2 })];
    expect(judgedLap(align(c, [c, d]), { driver: '#2', seconds: c.seconds - 0.013 } as Coach)?.lap.id).toBe('d');
  });
});
