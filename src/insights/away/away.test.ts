/** The search in its own threads: the same findings as on one thread, the first of them early, and stopped at once. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CANON } from '../../data/canonical';
import { keptColumn, rowReader } from '../../data/packed';
import type { AttributeColumn, Dataset } from '../../state/types';
import { FULL_SCOPE } from '../../volumes/stats';
import { insightsSync, runInsights } from '../run';
import { ALL_PLANTS, synthMatches } from '../standout.synth';
import { SEARCH_WORKERS, withThreads } from '../threads.testkit';
import type { InsightReport } from '../types';
import { Missing, Receiver, Sender, type ParcelPart } from './parcel';
import { rowsAlone, tellingRows, toldFromFew } from './quick';

const PICK = { filters: [], session: -1 };
const drain = <T>(g: Generator<unknown, T, void>): T => {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};
/** What a report says, without how long it took. */
const said = (r: InsightReport) => JSON.parse(JSON.stringify({ insights: r.insights, dropped: r.dropped, rejected: r.rejected, detectors: r.detectors.map(({ ms: _, ...d }) => d), lens: r.lens, baseline: r.baseline }));

describe('the search in its own threads', () => {
  let undo = () => {};
  beforeAll(async () => {
    undo = await withThreads(SEARCH_WORKERS);
  });
  afterAll(() => undo());

  it('finds what one thread finds, the story first', async () => {
    const ds = synthMatches({ matches: 8, seed: 5, plant: ALL_PLANTS });
    const lists: InsightReport[] = [];
    const r = await runInsights(ds, FULL_SCOPE, null, { onPartial: (q) => lists.push(q) });
    const one = insightsSync(ds, FULL_SCOPE, null, PICK);
    expect(one.insights.length).toBeGreaterThan(3);
    expect(said(r)).toEqual(said(one));
    expect(lists.length).toBeGreaterThan(1);
    // Nothing shown early is taken back or said otherwise in the end.
    for (const i of lists[0].insights) expect(r.insights.find((x) => x.id === i.id)?.sentence).toEqual(i.sentence);
  });

  it('ends at once when it is stopped, and leaves nothing running', async () => {
    const ds = synthMatches({ matches: 8, seed: 6, plant: ALL_PLANTS });
    const ctl = new AbortController();
    const parts: unknown[] = [];
    const p = runInsights(ds, FULL_SCOPE, null, { signal: ctl.signal, onPartial: (q) => parts.push(q) });
    await new Promise((r) => setTimeout(r, 50));
    const t0 = performance.now();
    ctl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(performance.now() - t0).toBeLessThan(100);
    const had = parts.length;
    await new Promise((r) => setTimeout(r, 300));
    expect(parts.length).toBe(had);
  });

  it('asks for a column nobody thought of', async () => {
    // Named like none on the list, and read by the conditions: from how far a shot hit.
    const ds = synthMatches({ matches: 6, seed: 7 });
    const event = ds.attrs.find((a) => a.name === CANON.event)!;
    event.categories!.push('hit', 'miss');
    event.data = Uint32Array.from({ length: ds.count }, (_, r) => (r % 9 === 4 ? 3 + ((r * 7) % 2) : event.data[r]));
    ds.attrs.push({ name: 'shot dist', kind: 'number', data: Float32Array.from({ length: ds.count }, (_, r) => 1 + (r % 100)), min: 0, max: 100 });
    const r = await runInsights(ds, FULL_SCOPE, null);
    expect(said(r)).toEqual(said(insightsSync(ds, FULL_SCOPE, null, PICK)));
  });
});

describe('without a thread of its own', () => {
  it('searches between the frames and finds the same', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const undo = await withThreads(SEARCH_WORKERS.filter((f) => !f.includes('away')));
    const ds = synthMatches({ matches: 4, seed: 8, plant: ALL_PLANTS });
    const r = await runInsights(ds, FULL_SCOPE, null);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('between the frames'))).toBe(true);
    warn.mockRestore();
    undo();
    expect(said(r)).toEqual(said(insightsSync(ds, FULL_SCOPE, null, PICK)));
  });
});

describe('the parcel', () => {
  const over = (ds: Dataset, wanted: (n: string) => boolean) => {
    const box = new Receiver();
    let bytes = 0;
    const sender = new Sender((m: ParcelPart, transfer) => {
      for (const b of transfer) bytes += b.byteLength;
      box.take(structuredClone(m, { transfer }));
    });
    drain(sender.dataset('all', ds, wanted));
    return { box, sender, ds: box.sets.all!, bytes: () => bytes };
  };

  it('puts the same data together again, however a column is kept', () => {
    const n = 100_000;
    const ds = synthMatches({ matches: 2, seed: 1 });
    const long = Float32Array.from({ length: n }, (_, i) => i / 7);
    const order = Uint32Array.from({ length: n }, (_, i) => n - 1 - i);
    const plain: AttributeColumn = { name: 'plain', kind: 'number', data: long, min: 0, max: n };
    const bits = new Uint32Array((n >>> 5) + 1);
    const before = new Uint32Array((n >>> 5) + 1);
    bits[2] = 5;
    before.fill(2, 3);
    ds.count = n;
    ds.personLabels = Array.from({ length: 9000 }, (_, i) => `someone ${i}`);
    ds.attrs = [
      plain,
      { name: 'twin', kind: 'number', data: long, min: 0, max: n },
      keptColumn({ name: 'same', kind: 'number', min: 3, max: 3 }, n, { kind: 'same', value: 3 }),
      keptColumn({ name: 'few', kind: 'number', min: 0, max: 9 }, n, { kind: 'sparse', rest: NaN, at: { bits, before }, values: Float32Array.of(8, 9) }),
      keptColumn({ name: 'turned', kind: 'number', min: 0, max: n }, n, { kind: 'gather', order, of: plain }),
      { name: 'later', kind: 'category', data: new Uint8Array(n).fill(1), min: 0, max: 1, categories: ['', 'b'] },
    ];
    const { ds: got, sender, bytes } = over(ds, (name) => name !== 'later');
    expect(got.personLabels).toEqual(ds.personLabels);
    expect(got.px).toEqual(ds.px);
    for (const name of ['plain', 'twin', 'same', 'few', 'turned']) {
      const [a, b] = [ds, got].map((d) => rowReader(d.attrs.find((x) => x.name === name)!));
      for (const r of [0, 1, 63, 64, 65, 66, 67, 99, n - 1]) expect(b(r), `${name} ${r}`).toBe(a(r));
    }
    // The twin shares the plain one's rows.
    expect(got.attrs[1].data.buffer).toBe(got.attrs[0].data.buffer);
    // The one left out says so, and is there once it is asked for.
    const later = got.attrs[5];
    expect(later.categories).toEqual(['', 'b']);
    expect(() => rowReader(later)).toThrow(Missing);
    const sent = bytes();
    drain(sender.column('all', 'later'));
    expect(rowReader(later)(5)).toBe(1);
    expect(bytes() - sent).toBe(n);
  });
});

describe('the rows a story is told from', () => {
  it('tell the same story as all of them', () => {
    let told = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const ds = synthMatches({ matches: seed <= 3 ? 1 : 4, seed, plant: ALL_PLANTS });
      const rows = drain(tellingRows(ds))!;
      expect(rows.length).toBeLessThan(ds.count / 2);
      expect(rows.every((r, i) => !i || r > rows[i - 1])).toBe(true);
      const few = drain(rowsAlone(ds, rows));
      const story = (d: Dataset) => insightsSync(d, FULL_SCOPE, null, PICK).insights.filter((i) => i.detector === 'story' && toldFromFew(i)).map((i) => ({ ...i }));
      const [a, b] = [story(few), story(ds)];
      expect(a).toEqual(b);
      told += a.length;
    }
    expect(told).toBeGreaterThan(6);
  });

  it('hold every row that is not plain walking, and who comes back from the dead', () => {
    const ds = synthMatches({ matches: 1, seed: 9 });
    const ev = ds.attrs.find((a) => a.name === CANON.event)!;
    const walk = ev.categories!.indexOf('position');
    const rows = new Set(drain(tellingRows(ds))!);
    const read = rowReader(ev);
    for (let r = 0; r < ds.count; r++) if (read(r) !== walk) expect(rows.has(r)).toBe(true);
    // First and last of everybody.
    const seen = new Map<number, [number, number]>();
    for (let r = 0; r < ds.count; r++) seen.set(ds.personId![r], [seen.get(ds.personId![r])?.[0] ?? r, r]);
    for (const [a, b] of seen.values()) expect(rows.has(a) && rows.has(b)).toBe(true);
  });

  it('hold a death early in the second match of somebody who died late in the first', () => {
    // One person, a row a second, no kill rows: dead from 300 s to the end of the first match, 100-120 s in the second.
    const each = 400, n = 2 * each;
    const dead = (r: number) => (r < each ? r >= 300 : r - each >= 100 && r - each < 120);
    const base = synthMatches({ matches: 1, seed: 9 });
    const ds = {
      ...base,
      count: n,
      personLabels: ['a'],
      personId: new Uint32Array(n),
      teamId: new Uint16Array(n),
      sessionLabels: ['1', '2'],
      sessionId: Uint32Array.from({ length: n }, (_, r) => (r < each ? 0 : 1)),
      time: Float32Array.from({ length: n }, (_, r) => r % each),
      attrs: [
        { name: CANON.event, kind: 'category', min: 0, max: 0, categories: ['position'], data: new Uint32Array(n) },
        { name: 'alive', kind: 'number', min: 0, max: 1, data: Float32Array.from({ length: n }, (_, r) => (dead(r) ? 0 : 1)) },
      ],
    } as Dataset;
    const rows = [...drain(tellingRows(ds))!];
    for (const at of [300, each + 100]) expect(rows).toContain(at);
  });
});
