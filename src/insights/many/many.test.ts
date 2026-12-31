/** The search over many recordings read one by one: the same findings as over one load of them all. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SOURCE_COLUMN } from '../../data/builder';
import { cell } from '../../data/packed';
import { lineUpSides, startRowsOf, teamMapOf } from '../../data/teamSides';
import type { AttributeColumn, Dataset } from '../../state/types';
import { FULL_SCOPE } from '../../volumes/stats';
import { messy } from '../core/messy.synth';
import { serve, SERVE, written } from '../core/serve.testkit';
import { insightsSync } from '../run';
import { ALL_PLANTS, synthMatches } from '../standout.synth';
import { SEARCH_WORKERS, withThreads } from '../threads.testkit';
import type { InsightReport } from '../types';
import { NothingToSearch, searchMany, type ManyHost, type ManyProgress } from './run';
import { ManyRecordings, type ShelfColumn } from './shelf';

const NOWHERE = 0xffffffff;

/** The rows of `ds` in session `s`, as a file of its own would load: its own numbers for people, teams and labels, a share of its rows on the page. */
function recording(ds: Dataset, s: number, handle: number, every = 7): { whole: Dataset; page: Dataset } {
  const rows = Uint32Array.from({ length: ds.count }, (_, r) => r).filter((r) => ds.sessionId![r] === s);
  // Another order than the shared list's, in every file but the first; only those that are there.
  const relabel = (labels: string[], of: (r: number) => number) => {
    const there = [...new Set(Array.from(rows, of))].sort((a, b) => (s ? b - a : a - b));
    const list = s ? there : labels.map((_, i) => i);
    const to = new Map(list.map((v, i) => [v, i]));
    return { labels: list.map((v) => labels[v]), ids: Uint32Array.from(rows, (r) => to.get(of(r))!) };
  };
  const pick = (a: Float32Array | null) => a && Float32Array.from(rows, (r) => a[r]);
  const people = relabel(ds.personLabels, (r) => ds.personId![r]);
  const teams = relabel(ds.teamLabels, (r) => ds.teamId![r]);
  const attrs = ds.attrs.map((a): AttributeColumn => {
    if (!a.categories) return { ...a, data: Float32Array.from(rows, (r) => cell(a, r)) };
    const c = relabel(a.categories, (r) => cell(a, r));
    return { ...a, max: Math.max(0, c.labels.length - 1), categories: c.labels, data: c.ids };
  });
  const whole: Dataset = {
    ...ds,
    count: rows.length,
    px: pick(ds.px)!,
    py: pick(ds.py)!,
    pz: pick(ds.pz)!,
    time: pick(ds.time),
    lifetime: pick(ds.lifetime),
    yaw: pick(ds.yaw),
    personId: people.ids,
    personLabels: people.labels,
    personShared: ds.personShared && Uint8Array.from(people.labels, (l) => ds.personShared![ds.personLabels.indexOf(l)]),
    teamId: Uint16Array.from(teams.ids),
    teamLabels: teams.labels,
    sessionId: new Uint32Array(rows.length),
    sessionLabels: [ds.sessionLabels[s]],
    sessionStart: ds.sessionStart && ds.sessionStart.slice(s, s + 1),
    sessionEnd: ds.sessionEnd && ds.sessionEnd.slice(s, s + 1),
    attrs,
  };
  const coreRow = Uint32Array.from(new Set([...startRowsOf(whole), ...rows.keys()].filter((r, i, a) => i < a.length - rows.length || r % every === 0))).sort();
  const at = (a: Float32Array | null) => a && Float32Array.from(coreRow, (r) => a[r]);
  const page: Dataset = {
    ...whole,
    count: coreRow.length,
    px: at(whole.px)!,
    py: at(whole.py)!,
    pz: at(whole.pz)!,
    time: at(whole.time),
    lifetime: at(whole.lifetime),
    yaw: at(whole.yaw),
    personId: Uint32Array.from(coreRow, (r) => whole.personId![r]),
    teamId: Uint16Array.from(coreRow, (r) => whole.teamId![r]),
    sessionId: new Uint32Array(coreRow.length),
    attrs: attrs.map((a) => ({ ...a, data: a.categories ? Uint32Array.from(coreRow, (r) => cell(a, r)) : Float32Array.from(coreRow, (r) => cell(a, r)) })),
    native: { handle, rows: rows.length, pageStep: every, coreRow, chunks: [], shared: false, onDemand: [] },
  };
  return { whole, page };
}

/** What the app's shelf holds (shelf.rs), as a load's columns. */
class Shelf {
  private readonly cols = new Map<string, { id: boolean; absent: number; v: number[] }>();
  private rows = 0;
  add(ds: Dataset, columns: ShelfColumn[]): void {
    const role: Record<string, ArrayLike<number> | null> = { '@px': ds.px, '@py': ds.py, '@pz': ds.pz, '@time': ds.time, '@lifetime': ds.lifetime, '@yaw': ds.yaw, '@person': ds.personId, '@team': ds.teamId, '@session': ds.sessionId };
    for (const c of columns) {
      let k = this.cols.get(c.name);
      const absent = c.absent ?? (c.id ? 0 : NaN);
      if (!k) this.cols.set(c.name, (k = { id: c.id, absent, v: new Array<number>(this.rows).fill(absent) }));
      expect(k.id).toBe(c.id);
      const a = c.from?.startsWith('@') ? null : ds.attrs.find((x) => x.name === c.from);
      for (let r = 0; r < ds.count; r++) {
        const v = c.from === undefined ? (c.value ?? NaN) : a ? cell(a, r) : role[c.from]![r];
        k.v.push(c.map ? (c.map[v] ?? NOWHERE) : v);
      }
    }
    this.rows += ds.count;
    for (const k of this.cols.values()) while (k.v.length < this.rows) k.v.push(k.absent);
  }
  dataset(): Dataset {
    const f = (n: string) => (this.cols.has(n) ? Float32Array.from(this.cols.get(n)!.v) : null);
    const u = (n: string) => Uint32Array.from(this.cols.get(n)!.v);
    const attrs = [...this.cols].filter(([n]) => !n.startsWith('@')).map(([name, k]) => ({ name, kind: k.id ? 'category' : 'number', min: 0, max: 0, ...(k.id ? { categories: [] } : {}), data: k.id ? Uint32Array.from(k.v) : Float32Array.from(k.v) }));
    return { count: this.rows, px: f('@px'), py: f('@py'), pz: f('@pz'), time: f('@time'), lifetime: f('@lifetime'), yaw: f('@yaw'), personId: u('@person'), teamId: u('@team'), sessionId: u('@session'), attrs } as unknown as Dataset;
  }
}

/** The app, over recordings made here. */
function host(list: ({ whole: Dataset; page: Dataset; name?: string } | null)[]) {
  const shelves = new Map<number, Shelf>();
  const done: (() => void)[] = [];
  const open = new Set<number>();
  const h: ManyHost = {
    async read(i) {
      const r = list[i];
      if (!r) throw new Error('unreadable');
      if (r.page.native) open.add(r.page.native.handle);
      return { ds: r.page, name: r.name ?? `file${i}` };
    },
    drop: (ds) => void (ds.native && open.delete(ds.native.handle)),
    async shelve(ds, on, columns) {
      const handle = on || 1000 + shelves.size;
      if (!on) shelves.set(handle, new Shelf());
      shelves.get(handle)!.add(list.find((r) => r?.page === ds)!.whole, columns);
      return { handle };
    },
    search(handle) {
      const at = written(shelves.get(handle)?.dataset() ?? list.find((r) => r?.page.native?.handle === handle)!.whole);
      done.push(at.done);
      return serve(at);
    },
    close: (handle) => void shelves.delete(handle),
  };
  return { h, shelves, open, end: () => done.forEach((d) => setTimeout(d, 200)) };
}

/** What a report says, without how long it took and of which data. */
const said = (r: InsightReport) => JSON.parse(JSON.stringify({ rows: r.dataset.rows, matches: r.dataset.matches, insights: r.insights, dropped: r.dropped, rejected: r.rejected, detectors: r.detectors.map(({ ms: _, ...d }) => d), lens: r.lens, baseline: r.baseline }));

describe('the shared lists of many recordings', () => {
  const small = (seed: number, more: Partial<Dataset> = {}) => {
    const { page } = recording(synthMatches({ matches: 1, seed, samples: 20 }), 0, seed);
    return { ...page, ...more };
  };
  const by = (cs: ShelfColumn[] | string, n: string) => (cs as ShelfColumn[]).find((c) => c.name === n)!;

  it('numbers people, teams and labels once', () => {
    const m = new ManyRecordings();
    m.add(small(1), 'a');
    const second = small(2, { personLabels: Array.from({ length: 16 }, (_, p) => `p${p + 8}`), sessionLabels: ['other'] });
    const got = m.add(second, 'b');
    expect(by(got, '@person').map).toEqual(Array.from({ length: 16 }, (_, p) => p + 8));
    expect(by(got, '@session').map).toEqual([1]);
    // The same labels in the same order need no list.
    expect(by(got, 'weapon').map).toBeUndefined();
    expect(by(got, SOURCE_COLUMN)).toMatchObject({ id: true, value: 1 });
    const ds = m.dataset(5, 'both');
    expect(ds.personLabels).toHaveLength(24);
    expect(ds.native).toMatchObject({ handle: 5, rows: m.rows, endToEnd: true });
    expect(ds.count).toBe(32);
    expect([...ds.native!.coreRow!]).toEqual([...ds.native!.coreRow!].sort((a, b) => a - b));
    expect(m.recordingOf('other')).toBe(1);
  });

  it('leaves the same match out, and keeps two matches of one name apart', () => {
    const m = new ManyRecordings();
    m.add(small(1), 'a');
    expect(m.add(small(2), 'b')).toBe('same');
    const got = m.add(small(3, { personLabels: Array.from({ length: 16 }, (_, p) => `q${p}`) }), 'a');
    expect(by(got, '@session').map).toEqual([1]);
    expect(m.dataset(1, '').sessionLabels).toEqual(['m0', 'm0 (a (2))']);
    expect(m.add(small(4, { time: null }), 'c')).toBe('bare');
    expect(m.recordings).toBe(2);
  });

  it('says what a recording without a column reads', () => {
    const m = new ManyRecordings();
    const a = small(1);
    const b = small(2, { sessionLabels: ['other'] });
    m.add({ ...a, attrs: a.attrs.filter((x) => x.name !== 'weapon') }, 'a');
    const more: AttributeColumn[] = ['level', 'alive'].map((name) => ({ name, kind: 'number', min: 1, max: 3, data: new Float32Array(b.count) }));
    const got = m.add({ ...b, attrs: [...b.attrs.filter((x) => x.name !== 'vehicle'), ...more] }, 'b');
    expect(by(got, 'weapon')).toMatchObject({ from: 'weapon', absent: 0 });
    expect(by(got, 'level').absent).toBeNull();
    expect(by(got, 'alive').absent).toBe(1);
    const labels = m.dataset(1, '').attrs.find((x) => x.name === 'vehicle')!.categories!;
    expect(labels[by(got, 'vehicle').value!]).toBe('');
  });
});

describe.skipIf(!SERVE)('the search over recordings one by one', () => {
  let undo = () => {};
  beforeAll(async () => {
    undo = await withThreads(SEARCH_WORKERS);
  });
  afterAll(() => undo());

  const split = (ds: Dataset) => ds.sessionLabels.map((_, s) => ({ ...recording(ds, s, s + 1), name: `file${s}` }));

  it('finds what one load of them all finds', async () => {
    const ds = synthMatches({ matches: 8, seed: 5, plant: ALL_PLANTS });
    // As a load of several files names each row's.
    const files = { ...ds, attrs: [...ds.attrs, { name: SOURCE_COLUMN, kind: 'category', min: 0, max: 7, categories: ds.sessionLabels.map((_, s) => `file${s}`), data: ds.sessionId!.slice() } as AttributeColumn] };
    const list = split(ds);
    const { h, shelves, open, end } = host([...list.slice(0, 3), null, ...list.slice(3), list[2]]);
    const steps: ManyProgress[] = [];
    const r = await searchMany(10, h, { name: 'all', onProgress: (p) => steps.push(p) });
    end();
    expect(r).toMatchObject({ searched: 8, failed: 1, same: 1, bare: 0, over: 0 });
    expect(r.report.insights.length).toBeGreaterThan(3);
    expect(said(r.report)).toEqual(said(insightsSync(files, FULL_SCOPE, null, { filters: [], session: -1 })));
    expect(steps.every((p, i) => !i || p.all >= steps[i - 1].all)).toBe(true);
    expect(steps[steps.length - 1].search).toBeTruthy();
    // Behind the one that could not be read.
    expect(r.recordingOf('file4')).toBe(5);
    expect([shelves.size, open.size]).toEqual([0, 0]);
  });

  it.each([{ seed: 1 }, { seed: 2, said: 'alive', by: 'match' }, { seed: 5, air: true, samples: 400 }] as const)('counts messy ones as one load, with the sides lined up: %o', async (c) => {
    const made = messy({ matches: 5, ...c });
    // Teams that are only numbers, on the other end in every second match.
    const ds: Dataset = { ...made, teamLabels: ['1', '2', 'none'], teamId: made.teamId!.map((t, r) => (t < 2 && made.sessionId![r] % 2 ? 1 - t : t)) };
    const by = ds.sessionId ? ds : { ...ds, sessionId: ds.attrs.find((a) => a.name === 'match')!.data as Uint32Array, sessionLabels: ds.attrs.find((a) => a.name === 'match')!.categories! };
    const { h, end } = host(split(by));
    const r = await searchMany(by.sessionLabels.length, h, { name: 'all' });
    end();
    const files = { ...by, attrs: [...by.attrs, { name: SOURCE_COLUMN, kind: 'category', min: 0, max: 7, categories: by.sessionLabels.map((_, s) => `file${s}`), data: by.sessionId!.slice() } as AttributeColumn] };
    const lined = lineUpSides(files);
    expect(teamMapOf(lined)).toBeTruthy();
    const [a, b] = [said(r.report), said(insightsSync(lined, FULL_SCOPE, null, { filters: [], session: -1 }))];
    expect(a).toEqual(b);
  });

  it('stops at once, and lets go of what it had', async () => {
    const { h, shelves, open, end } = host(split(synthMatches({ matches: 3, seed: 2 })));
    const stop = new AbortController();
    const going = searchMany(3, h, { name: 'all', signal: stop.signal, onProgress: (p) => p.done === 2 && stop.abort() });
    await expect(going).rejects.toMatchObject({ name: 'AbortError' });
    await expect.poll(() => [shelves.size, open.size]).toEqual([0, 0]);
    end();
    await expect(searchMany(1, host([null]).h, { name: '' })).rejects.toBeInstanceOf(NothingToSearch);
  });
});
