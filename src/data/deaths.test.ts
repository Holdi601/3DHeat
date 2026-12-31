import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workMs } from '../../tools/work-ms.mjs';
import type { AttributeColumn, Dataset } from '../state/types';
import { deadAt, deadInSpan, deathsOf, deathsSoon, deathsSteps, ghostRows, ghostRowsSteps, lastDeadSpan, packDeadSpan } from './deaths';
import { sliceBudget, sliceFrame } from './slices';

interface Row {
  p: number;
  t: number;
  event?: string;
  alive?: number;
  health?: number;
  round?: string;
  match?: string;
}

function dataset(rows: Row[], persons: number): Dataset {
  rows = [...rows].sort((a, b) => a.t - b.t);
  const n = rows.length;
  const labels = [...new Set(rows.map((r) => r.event ?? 'position'))];
  const attrs: AttributeColumn[] = [
    { name: 'event', kind: 'category', data: Uint32Array.from(rows, (r) => labels.indexOf(r.event ?? 'position')), min: 0, max: labels.length - 1, categories: labels },
  ];
  if (rows.some((r) => r.alive !== undefined)) attrs.push({ name: 'alive', kind: 'number', data: Float32Array.from(rows, (r) => r.alive ?? NaN), min: 0, max: 1 });
  if (rows.some((r) => r.health !== undefined)) attrs.push({ name: 'health', kind: 'number', data: Float32Array.from(rows, (r) => r.health ?? NaN), min: 0, max: 100 });
  if (rows.some((r) => r.round !== undefined)) {
    const rounds = [...new Set(rows.map((r) => r.round ?? ''))];
    attrs.push({ name: 'round', kind: 'category', data: Uint32Array.from(rows, (r) => rounds.indexOf(r.round ?? '')), min: 0, max: rounds.length - 1, categories: rounds });
  }
  if (rows.some((r) => r.match !== undefined)) {
    const of = [...new Set(rows.map((r) => r.match ?? ''))];
    attrs.push({ name: 'match', kind: 'category', data: Uint32Array.from(rows, (r) => of.indexOf(r.match ?? '')), min: 0, max: of.length - 1, categories: of });
  }
  return {
    id: 'deaths',
    name: 'deaths',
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
    attrs,
  } as unknown as Dataset;
}

describe('deaths', () => {
  it('ends a death with the round where the data never says who is back (Siege: black wrecks to the end of the match)', () => {
    const rows: Row[] = [];
    for (let t = 0; t <= 30; t++) rows.push({ p: 0, t, round: t < 10 ? '1' : t < 20 ? '2' : '3' });
    rows.push({ p: 0, t: 5, event: 'death', round: '1' });
    rows.push({ p: 0, t: 15, event: 'death', round: '2' });
    const e = deathsOf(dataset(rows, 1));
    expect([4, 7, 12, 17, 25].map((t) => deadAt(e, 0, t))).toEqual([false, true, false, true, false]);
    // Both deaths count, and none as a repeat of the first.
    const d = dataset(rows, 1);
    const ghost = ghostRows(d)!;
    const event = d.attrs[0];
    expect([...event.data].map((v, r) => [event.categories![v], ghost[r]]).filter(([c]) => c === 'death')).toEqual([['death', 0], ['death', 0]]);
  });

  it('a row that does not say whether the unit lives (alive -1) is no death: a hit engine wrecked a driving vehicle for a blink', () => {
    const rows: Row[] = [];
    for (let t = 0; t <= 20; t++) rows.push({ p: 0, t, alive: t < 15 ? 1 : 0, health: t < 5 ? 90 : t < 15 ? 60 : 0 });
    rows.push({ p: 0, t: 5.5, event: 'damaged', alive: -1 }, { p: 0, t: 7.5, event: 'module', alive: -1 });
    const e = deathsOf(dataset(rows, 1));
    expect([5.6, 7.6, 14, 16].map((t) => deadAt(e, 0, t))).toEqual([false, false, false, true]);
  });

  it('counts every death of a player who is in several matches at once: they run on one clock', () => {
    const rows: Row[] = [];
    for (let t = 0; t <= 30; t++) for (const m of ['a', 'b']) rows.push({ p: 0, t, match: m, alive: m === 'a' && t >= 5 && t < 20 ? 0 : m === 'b' && t >= 6 && t < 25 ? 0 : 1 });
    rows.push({ p: 0, t: 5, event: 'death', match: 'a' }, { p: 0, t: 6, event: 'death', match: 'b' }, { p: 0, t: 8, event: 'dead', match: 'b' });
    const d = dataset(rows, 1);
    const ghost = ghostRows(d)!;
    const [event, match] = [d.attrs[0], d.attrs.find((a) => a.name === 'match')!];
    const of = (name: string) => [...event.data].flatMap((v, r) => (event.categories![v] === name ? [ghost[r]] : []));
    expect(of('death')).toEqual([0, 0]);
    expect(of('dead')).toEqual([1]);
    // The wreck of the one match hides nobody of the other.
    const at22 = [...d.time!].flatMap((t, r) => (t === 22 ? [[match.categories![match.data[r]], ghost[r]]] : []));
    expect(at22).toEqual([['a', 0], ['b', 1]]);
  });

  it('counts every death of a table that says nothing of who is back (a list of deaths, or kills and deaths)', () => {
    const only = dataset([12, 60, 61, 140].map((t) => ({ p: 0, t, event: 'death' })).concat([{ p: 1, t: 70, event: 'death' }]), 2);
    // The one at 61 is the one at 60 said again.
    expect([...ghostRows(only)!]).toEqual([0, 0, 1, 0, 0]);
    // With places: dead until they are seen again, which only the next death shows.
    const walked = dataset([...[0, 5, 10, 15, 20, 25].map((t) => ({ p: 0, t })), { p: 0, t: 7, event: 'death' }, { p: 0, t: 22, event: 'death' }], 1);
    const e = deathsOf(walked);
    expect([[...e.from], [...e.to]]).toEqual([[7, 22], [10, Infinity]]);
    expect([...ghostRows(walked)!]).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
  });

  it('reads a wreck from the alive column until its rows end', () => {
    const rows: Row[] = [];
    for (let t = 0; t <= 20; t++) rows.push({ p: 0, t, alive: t < 8 ? 1 : 0 });
    // A death row at the same moment as an alive sample does not end the death.
    rows.push({ p: 0, t: 8, event: 'death' });
    for (let t = 0; t <= 20; t++) rows.push({ p: 1, t, alive: 1 });
    const e = deathsOf(dataset(rows, 2));
    expect(deadAt(e, 0, 7.5)).toBe(false);
    expect(deadAt(e, 0, 8)).toBe(true);
    expect(deadAt(e, 0, 30)).toBe(true);
    expect(deadAt(e, 1, 15)).toBe(false);
    expect(lastDeadSpan(e, 0)).toEqual([8, Infinity]);
    expect(lastDeadSpan(e, 1)).toBeNull();
  });

  it('takes death events, ended by a respawn or a healthy sample', () => {
    const rows: Row[] = [
      { p: 0, t: 0, health: 100 },
      { p: 0, t: 5, event: 'death' },
      { p: 0, t: 5.05, health: 100 },
      { p: 0, t: 6, health: 0 },
      { p: 0, t: 12, health: 100 },
      { p: 1, t: 0 },
      { p: 1, t: 3, event: 'Destroyed' },
      { p: 1, t: 9, event: 'respawn' },
      { p: 1, t: 10 },
    ];
    const e = deathsOf(dataset(rows, 2));
    expect(deadAt(e, 0, 5.04)).toBe(true);
    expect(deadAt(e, 0, 11)).toBe(true);
    expect(deadAt(e, 0, 12)).toBe(false);
    expect(deadAt(e, 1, 4)).toBe(true);
    expect(deadAt(e, 1, 9.5)).toBe(false);
  });

  it('packs a span as fractions of the keys the shaders compare', () => {
    const p = packDeadSpan(30, Infinity, 10, 50);
    expect(deadInSpan(p, 0.49)).toBe(false);
    expect(deadInSpan(p, 0.5)).toBe(true);
    expect(deadInSpan(p, 1.5)).toBe(true);
    const q = packDeadSpan(20, 40, 10, 50);
    expect(deadInSpan(q, 0.3)).toBe(true);
    expect(deadInSpan(q, 0.8)).toBe(false);
    // A death after the last key: from the last key on (while it is held).
    expect(deadInSpan(packDeadSpan(70, Infinity, 10, 50), 0.99)).toBe(false);
    expect(deadInSpan(packDeadSpan(70, Infinity, 10, 50), 1)).toBe(true);
    expect(packDeadSpan(Infinity, Infinity, 0, 1)).toBe(0);
  });

  it('for the frame: worked out a slice a frame, never whole in one (deathsSoon)', () => {
    // The figures' first frame after a battle loaded made its deaths whole: 80-95 ms.
    const rows: Row[] = [];
    for (let p = 0; p < 300; p++) for (let t = 0; t < 400; t++) rows.push({ p, t, alive: t < 200 + p / 2 ? 1 : 0 });
    const d = dataset(rows, 300);
    const whole = deathsOf(dataset(rows, 300));
    sliceBudget.ms = 2;
    try {
      sliceFrame();
      const t0 = workMs();
      expect(deathsSoon(d)).toBeNull();
      expect(workMs() - t0).toBeLessThan(40);
      let got = null;
      for (let frame = 0; frame < 2000 && !got; frame++) {
        sliceFrame();
        got = deathsSoon(d);
      }
      expect(got).not.toBeNull();
      expect(Array.from(got!.from)).toEqual(Array.from(whole.from));
      expect(deathsSoon(d)).toBe(got);
    } finally {
      sliceBudget.ms = Infinity;
    }
  });

  it('a step is rows, not a person: one person of a million rows yields inside it', () => {
    // FB12-D1: a player's name across 165 CS2 matches is one person of many rows, and a step of a whole
    // person held a frame 39 ms (deaths) and 19 ms (ghost rows).
    const rows: Row[] = [];
    const n = 1 << 20;
    for (let t = 0; t < n; t++) rows.push({ p: 0, t, event: t % 1000 === 500 ? 'death' : t % 1000 === 900 ? 'respawn' : undefined });
    const d = dataset(rows, 1);
    const count = (g: Generator<void, unknown, void>) => {
      let yields = 0;
      for (let r = g.next(); !r.done; r = g.next()) yields++;
      return yields;
    };
    // Past the person index's own steps, at least one step a 2^15 rows of the one person.
    expect(count(deathsSteps(d))).toBeGreaterThanOrEqual(n >> 15);
    const d2 = dataset(rows, 1);
    expect(count(ghostRowsSteps(d2))).toBeGreaterThanOrEqual(2 * (n >> 15));
    expect(ghostRows(d2)).toBe(ghostRows(d2));
  });

  it('the frame path asks deathsSoon, not deathsOf', () => {
    for (const f of ['../figures/replay.ts', '../render/engine.ts']) expect(readFileSync(join(__dirname, f), 'utf8')).not.toMatch(/\bdeathsOf\(/);
  });
});
