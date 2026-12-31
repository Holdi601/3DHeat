import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { endsOf, endsSoon, holdAfterKeys, holdFor, MAX_HOLD, MIN_HOLD, MUNITION_HOLD, MUNITION_KIND } from './despawn';
import { CUBE_STRIDE, TrackCursor } from './tracks';
import { gpuTrackStore } from '../render/gpuTracks/store';

interface Row {
  p: number;
  t: number;
  event?: string;
}

function dataset(rows: Row[], persons: number): Dataset {
  rows = [...rows].sort((a, b) => a.t - b.t);
  const n = rows.length;
  const labels = [...new Set(rows.map((r) => r.event ?? 'position'))];
  const ev: AttributeColumn = {
    name: 'event',
    kind: 'category',
    data: Uint32Array.from(rows, (r) => labels.indexOf(r.event ?? 'position')),
    min: 0,
    max: labels.length - 1,
    categories: labels,
  } as AttributeColumn;
  return {
    id: 'despawn',
    name: 'despawn',
    count: n,
    px: Float32Array.from(rows, (r) => r.p * 10),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: Array.from({ length: persons }, (_, i) => `P${i}`),
    personShared: null,
    sessionId: null,
    lifetime: null,
    yaw: null,
    pitch: null,
    timeSorted: true,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 100, maxY: 1, maxZ: 1 },
    timeRange: [rows[0].t, rows[n - 1].t],
    attrs: [ev],
  } as unknown as Dataset;
}

const track = (p: number, from: number, to: number, dt: number, last?: string): Row[] => {
  const out: Row[] = [];
  for (let t = from; t <= to + 1e-9; t += dt) out.push({ p, t });
  if (last) out[out.length - 1].event = last;
  return out;
};

describe('things leave when their data does', () => {
  it('holds a few of its own sample intervals, within bounds', () => {
    expect(holdFor(0.1)).toBeCloseTo(0.3);
    expect(holdFor(0.01)).toBe(MIN_HOLD);
    expect(holdFor(5)).toBe(MAX_HOLD);
    expect(holdFor(NaN)).toBe(MAX_HOLD);
  });

  it('works the hold out per thing, and ends a removed one at once', () => {
    const d = dataset([...track(0, 0, 10, 0.1), ...track(1, 0, 10, 1), ...track(2, 0, 5, 0.1, 'removed')], 3);
    const e = endsOf(d);
    expect(e.explicit).toBe(true);
    expect(e.hold[0]).toBe(Infinity);
    expect(e.hold[2]).toBe(0);
    expect(e.end[2]).toBeCloseTo(5);
    const plain = endsOf(dataset([...track(0, 0, 10, 0.1), ...track(1, 0, 10, 1)], 2));
    expect(plain.explicit).toBe(false);
    expect(plain.hold[0]).toBeCloseTo(0.3, 2);
    expect(plain.hold[1]).toBe(MAX_HOLD);
  });

  const shownAt = (d: Dataset) => {
    const cursor = new TrackCursor(d);
    return (t: number) => {
      cursor.update(t);
      const c = cursor.buildCubes(t, true, 10, () => true, endsOf(d));
      const xs: number[] = [];
      for (let i = 0; i < c.count; i++) xs.push(Math.round(c.data[i * CUBE_STRIDE] / 10));
      return xs.sort();
    };
  };

  it('looks no further at one that is gone: a long recording holds a hundred thousand of them', () => {
    const d = dataset([...track(0, 0, 10, 0.1), ...track(1, 0, 5, 0.1, 'removed')], 2);
    const cursor = new TrackCursor(d);
    const asked: number[] = [];
    cursor.update(7);
    expect(cursor.buildCubes(7, true, 10, (p) => asked.push(p) > 0, endsOf(d)).count).toBe(1);
    expect(asked).toEqual([0]);
  });

  it('ends a unit at its end row, and keeps one without until the next row however long', () => {
    const shown = shownAt(dataset([...track(0, 0, 10, 0.1), ...track(1, 0, 20, 0.1), ...track(2, 0, 5, 0.1, 'removed')], 3));
    expect(shown(5.0)).toEqual([0, 1, 2]);
    expect(shown(5.1)).toEqual([0, 1]);
    expect(shown(10.5)).toEqual([0, 1]);
    expect(shown(19)).toEqual([0, 1]);
  });

  // Real Tacview recordings, 2026-12-31: every aircraft shot down hung in the air where it was hit until the end of the
  // recording: at its last instant the file has "Removed" and then "death", and only the last row was asked.
  it('ends who was removed and killed at the same instant, in whatever order the rows are', () => {
    const last = (p: number, ...events: string[]): Row[] => [...track(p, 0, 5, 0.1), ...events.map((event) => ({ p, t: 5, event }))];
    const d = dataset([...track(0, 0, 20, 0.1), ...last(1, 'Removed', 'death'), ...last(2, 'damage', 'Removed', 'damage', 'death'), ...last(3, 'damage', 'death')], 4);
    expect(Array.from(endsOf(d).end).map((t) => (t === Infinity ? t : Math.round(t)))).toEqual([Infinity, 5, 5, Infinity]);
    const shown = shownAt(d);
    expect(shown(4)).toEqual([0, 1, 2, 3]);
    // Killed without being removed: its data does not say it is gone.
    expect(shown(5.1)).toEqual([0, 3]);
  });

  // User test 2026-12-20 (War Thunder, Match replay playing): a released bomb stood frozen in the sky over the town
  // for the rest of the match - the data ends its units with despawn rows, and a bomb's fall ended without one.
  it('ends a munition shortly after its last row even where the data ends things with end rows', () => {
    // An aircraft that despawns, a tank with no end row (kept), a bomb released at 5 s falling to 12 s with no end row.
    const rows = [...track(0, 0, 30, 0.1, 'despawn'), ...track(1, 0, 20, 0.5), ...track(2, 5, 12, 0.1)];
    const d = dataset(rows, 3);
    const kinds = ['aircraft', 'tank', 'bomb'];
    const sorted = [...rows].sort((a, b) => a.t - b.t);
    d.attrs.push({
      name: 'kind',
      kind: 'category',
      data: Uint32Array.from(sorted, (r) => r.p),
      min: 0,
      max: 2,
      categories: kinds,
    } as AttributeColumn);
    const e = endsOf(d);
    expect(e.explicit).toBe(true);
    expect(e.hold[1]).toBe(Infinity);
    expect(e.hold[2]).toBeLessThanOrEqual(MUNITION_HOLD);
    // The GPU tracks' hold past the last key: as short.
    expect(holdAfterKeys(e, 2, 12)).toBeLessThanOrEqual(MUNITION_HOLD);
    const shown = shownAt(d);
    // Not before its release, in flight up to its last row, gone just after; the tank stays as before.
    expect(shown(4.9)).toEqual([0, 1]);
    expect(shown(8)).toEqual([0, 1, 2]);
    expect(shown(12)).toEqual([0, 1, 2]);
    expect(shown(12 + MUNITION_HOLD + 0.05)).toEqual([0, 1]);
    expect(shown(25)).toEqual([0, 1]);
  });

  it('knows munitions by their kind or type', () => {
    for (const k of ['bomb', 'rocket', 'missile', 'torpedo', 'payload', 'jettisoned', 'Weapon+Missile', 'Projectile+Shell', 'Weapon+Bomb', 'guided-bomb'])
      expect(MUNITION_KIND.test(k)).toBe(true);
    for (const k of ['aircraft', 'tank', 'ship', 'Air+FixedWing', 'Ground+Heavy+Armor+Vehicle+Tank', 'structure', 'bomber'])
      expect(MUNITION_KIND.test(k)).toBe(false);
  });

  it('drops a unit shortly after its last sample where the data does not say when things end', () => {
    const shown = shownAt(dataset([...track(0, 0, 10, 0.1), ...track(1, 0, 20, 0.1)], 2));
    expect(shown(10.2)).toEqual([0, 1]);
    expect(shown(10.5)).toEqual([1]);
  });

  it('ends a unit in the match it is gone from, not in another one loaded with it', () => {
    // One clock: P0 is removed at 5 in the first match and goes on in the second; P1 the other way round.
    const m = [
      [...track(0, 0, 5, 0.1, 'removed'), ...track(1, 0, 20, 0.1)],
      [...track(0, 0.05, 12, 0.1), ...track(1, 0.05, 8, 0.1, 'removed')],
    ];
    const rows = m.flatMap((l, k) => l.map((r) => ({ ...r, in: k }))).sort((a, b) => a.t - b.t);
    const d = Object.assign(dataset(rows, 2), { sessionId: Uint32Array.from(rows, (r) => r.in), sessionLabels: ['one', 'two'] });
    const at = (session: number, t: number) => {
      const c = new TrackCursor(d);
      c.setSession(session);
      c.update(t);
      const { count } = c.buildCubes(t, true, 10, () => true, endsOf(d));
      return Array.from(c.cubeRows.subarray(0, count), (r) => d.personId![r]);
    };
    expect([at(0, 4), at(0, 6), at(0, 15)]).toEqual([[0, 1], [1], [1]]);
    expect([at(1, 6), at(1, 9), at(1, 15)]).toEqual([[0, 1], [0], [0]]);
  });

  it('the frame asks for the ends between frames, never the rows index whole', () => {
    // Without a frame loop (tests) `endsSoon` is `endsOf`, the same object.
    const d = dataset([...track(0, 0, 10, 0.1), ...track(1, 0, 10, 1)], 2);
    expect(endsSoon(d)).toBe(endsOf(d));
    // The engine's frame: the soon form only (the whole index held the Match tab's first frame 35 ms).
    const engine = readFileSync(join(__dirname, '../render/engine.ts'), 'utf8');
    expect(engine).not.toMatch(/\bendsOf\(/);
    expect(engine).toMatch(/endsSoon\(this\.dataset\)/);
  });

  it("draws no unit for a name whose rows are only events elsewhere (War Thunder's effect entities, 2026-12)", () => {
    // P0 moves; P1 is only explosions and reloads at places far apart, named like a unit: no figure warping between them.
    const effects: Row[] = [0, 2, 4, 6].map((t, i) => ({ p: 1, t, event: i % 2 ? 'reload' : 'explosion' }));
    const d = dataset([...track(0, 0, 10, 0.1), ...effects], 2);
    expect(Array.from(endsOf(d).unit)).toEqual([1, 0]);
    const shown = shownAt(d);
    expect(shown(3)).toEqual([0]);
    expect(shown(5)).toEqual([0]);
    // The GPU's tracks leave it out too: no track, no figure, no box.
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    expect(s.trackOf[0]).toBeGreaterThanOrEqual(0);
    expect(s.trackOf[1]).toBe(-1);
  });
});
