import { describe, expect, it } from 'vitest';
import { align } from './align';
import type { Coach, CoachCorner } from './coach';
import type { LapTrace } from './lap';
import { judgedLap, quickerSentence, quickerThere } from './quicker';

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
    expect(s).toMatch(/^Corner 5: Lap 4 was \d\.\d\d s faster here, with the brakes on .*20.* later, .*18.* more at the slowest point, and full throttle .*30.* earlier\.$/);
  });

  it('says so when it is the other way round, and nothing where nothing differs', () => {
    const q = { lap: lap('a', 20, 560, 310), seconds: 0.2, slowest: -3, exit: 0, braking: -9 };
    expect(quickerSentence(q, 1, 'Lap 2')).toMatch(/brakes on .*9.* earlier and .*11.* less at the slowest point/);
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

  it('finds the lap the simulation spoke of by its time', () => {
    const [a, b] = [lap('a', 20, 560, 310), lap('b', 25, 530, 330)];
    expect(judgedLap(align(a, [a, b]), { seconds: b.seconds } as Coach)?.lap.id).toBe('b');
    expect(judgedLap(align(a, [a, b]), { seconds: 1 } as Coach)).toBeUndefined();
    // Two laps as quick as each other: its place in the recording says which, and a few thousandths are only rounding.
    const [c, d] = [lap('c', 20, 560, 310, { place: 1 }), lap('d', 20, 560, 310, { place: 2 })];
    expect(judgedLap(align(c, [c, d]), { driver: '#2', seconds: c.seconds - 0.013 } as Coach)?.lap.id).toBe('d');
  });
});
