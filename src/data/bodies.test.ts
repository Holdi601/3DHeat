import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { MotionModel } from '../figures/motion';
import { BODY_S, bodiesOf, bodyAt } from './bodies';
import { endsOf } from './despawn';
import { TrackCursor } from './tracks';

interface Row {
  t: number;
  x: number;
  event?: string;
  round?: number;
  life?: number;
}

function dataset(rows: Row[], rounds = false): Dataset {
  const n = rows.length;
  const words = ['position', 'death', 'order'];
  const attrs = [
    { name: 'event', kind: 'category', data: Uint32Array.from(rows, (r) => words.indexOf(r.event ?? 'position')), min: 0, max: 2, categories: words },
    ...(rounds ? [{ name: 'round', kind: 'number', data: Float32Array.from(rows, (r) => r.round ?? 1), min: 1, max: 2 }] : []),
  ] as unknown as AttributeColumn[];
  const life = Uint32Array.from(rows, (r) => (r.life ?? 1) - 1);
  return {
    id: 'bodies', name: 'bodies', count: n,
    px: Float32Array.from(rows, (r) => r.x), py: new Float32Array(n), pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t),
    personId: new Uint32Array(n), personLabels: ['Pudge'], personShared: null,
    sessionId: life, sessionLabels: ['1', '2'], lifetime: Float32Array.from(rows, (_, i) => (i + 1 < n && life[i] === life[i + 1] ? rows[i + 1].t - rows[i].t : -1)),
    yaw: null, pitch: null, timeSorted: true, timeRange: [rows[0].t, rows[n - 1].t],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 100, maxY: 1, maxZ: 1 },
    attrs,
  } as unknown as Dataset;
}

/** A hero walks 2 m/s, dies at 10 s and stands at the fountain (90 m off) at 40 s. */
function match(speed = 2, rounds = false): Dataset {
  const rows: Row[] = [];
  for (let i = 0; i <= 100; i++) rows.push({ t: i / 10, x: (speed * i) / 10 });
  rows.push({ t: 10, x: 10 * speed, event: 'death' });
  for (let i = 0; i <= 20; i++) rows.push({ t: 40 + i / 10, x: 90, life: 2, round: 2 });
  return dataset(rows, rounds);
}

/** Where the replay has the figure at `t` (null: nowhere). */
function drawn(d: Dataset, t: number): number | null {
  const cursor = new TrackCursor(d);
  cursor.setSession(-1);
  cursor.update(t);
  const live = cursor.buildCubes(t, true, 10, () => true, endsOf(d), bodiesOf(d));
  if (!live.count) return null;
  const m = MotionModel.of(d);
  if (m && m.fadeAt(0, t) <= 0) return null;
  return live.data[0];
}

describe('bodies', () => {
  it('lies where it fell for the fall and a look at it, then is gone until it is back', () => {
    const d = match();
    expect(drawn(d, 9.95)).toBeCloseTo(19.9, 1);
    for (const t of [10.3, 11, 12.5, 14.4]) expect(drawn(d, t)).toBeCloseTo(20, 3);
    expect(drawn(d, 10 + BODY_S + 0.1)).toBeNull();
    expect(drawn(d, 30)).toBeNull();
    expect(drawn(d, 41)).toBeCloseTo(90, 3);
  });

  it('lies until the round is over where the data has rounds', () => {
    const d = match(2, true);
    expect(drawn(d, 38)).toBeCloseTo(20, 3);
    expect(drawn(d, 41)).toBeCloseTo(90, 3);
  });

  it('leaves no aircraft hanging where it was shot down', () => {
    expect(drawn(match(150), 12)).toBeNull();
  });

  it('shows the same going back, and fades at the end', () => {
    const b = bodiesOf(match());
    expect(bodyAt(b, 0, 9)).toBe(0);
    expect(bodyAt(b, 0, 12)).toBe(1);
    expect(bodyAt(b, 0, 14.75)).toBeCloseTo(0.5, 3);
    expect(bodyAt(b, 0, 15)).toBe(0);
  });
});
