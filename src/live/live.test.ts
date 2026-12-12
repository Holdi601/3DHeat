/**
 * Live data: the stream's events read, the table kept as the Watcher keeps it, and the dataset a live session
 * shows equal to the one its recording loads as.
 *
 * `fixtures/events.jsonl.gz` (gzipped) and `fixtures/heat.parquet` are synthetic rows and the table the Watcher's own
 * `write_table` made of them (`fixtures/make_fixture.py`).
 */

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { autoMap } from '../data/automap';
import { ingestFiles } from '../data/ingestFiles';
import { previewParquet } from '../data/parquet';
import type { Dataset } from '../state/types';
import { parseEnd, parseHello, parseRows, parseSession, SseReader, type LiveRow } from './protocol';
import { LiveTable, pyJson } from './table';

const dir = new URL('./fixtures/', import.meta.url);
const lines = gunzipSync(readFileSync(new URL('events.jsonl.gz', dir))).toString('utf-8').split('\n').filter(Boolean);
const rows: LiveRow[] = lines.map((l) => JSON.parse(l));
const watcherTable = readFileSync(new URL('heat.parquet', dir));
const SESSION_HINTS = {
  version: 1,
  kind: 'heat3d-watch',
  game: 'Fixture Game',
  axes: { up: 'y', flipX: false, flipY: false, flipZ: true, scale: 1 },
  columns: { x: 'x', y: 'y', z: 'z', time: 'time', timeUnit: 'seconds', personId: 'player', teamId: 'team', sessionId: 'session', extra: ['event'] },
  geo: { lat0: 42, lon0: 41.5, projection: 'tangent-plane', east: 'x', north: 'z', up: 'y' },
};

async function load(bytes: ArrayBuffer | Uint8Array): Promise<Dataset> {
  const file = new File([bytes as BlobPart], 'heat.parquet');
  const p = await previewParquet(file);
  const hints = JSON.parse(p.metadata.key_value_metadata!.find((kv) => kv.key === 'heat3d')!.value!);
  const mapping = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, hints, constant: p.constant });
  const { dataset } = await ingestFiles({ files: [file], mapping, columns: p.columns, name: 'live', expectedRows: p.numRows });
  delete dataset.columnSource;
  return dataset;
}

/** Every column, label and number of two datasets, for `toEqual`. */
function essence(d: Dataset) {
  const arr = (a: ArrayLike<number> | null | undefined) => (a ? Array.from(a) : null);
  return {
    count: d.count,
    px: arr(d.px),
    py: arr(d.py),
    pz: arr(d.pz),
    time: arr(d.time),
    lifetime: arr(d.lifetime),
    personId: arr(d.personId),
    teamId: arr(d.teamId),
    sessionId: arr(d.sessionId),
    personLabels: d.personLabels,
    teamLabels: d.teamLabels,
    sessionLabels: d.sessionLabels,
    timeRange: d.timeRange,
    bounds: d.bounds,
    geo: d.geo ?? null,
    axes: d.axes ?? null,
    attrs: d.attrs.map((a) => ({ name: a.name, kind: a.kind, data: arr(a.data), categories: a.categories ?? null })),
  };
}

describe('live stream events', () => {
  it('reads Server-Sent Events split anywhere, comments and CRLF included', () => {
    const got: [string, string][] = [];
    const r = new SseReader((e, d) => got.push([e, d]));
    const text = 'event: hello\r\ndata: {"v":1,"watcher":"1.5.0"}\r\n\r\n: ping\n\nevent: rows\ndata: {"id":"a","from":0,"rows":[]}\n\n';
    for (let i = 0; i < text.length; i += 7) r.feed(text.slice(i, i + 7));
    expect(got).toEqual([
      ['hello', '{"v":1,"watcher":"1.5.0"}'],
      ['rows', '{"id":"a","from":0,"rows":[]}'],
    ]);
  });

  it('checks every event and refuses malformed ones', () => {
    expect(parseHello('{"v":1,"watcher":"1.5.0"}')).toEqual({ v: 1, watcher: '1.5.0' });
    expect(parseHello('nonsense')).toBeNull();
    const s = parseSession('{"id":"G/1","game":"War Thunder","adapter":"warthunder-webmap","started":5,"hints":{"kind":"heat3d-watch"},"meta":{"map":"m"},"geo":null,"mapImage":true}');
    expect(s).toMatchObject({ id: 'G/1', game: 'War Thunder', geo: null, mapImage: true, meta: { map: 'm' } });
    expect(parseSession('{"game":"x"}')).toBeNull();
    expect(parseRows('{"id":"a","from":3,"rows":[{"time":1}]}')).toEqual({ id: 'a', from: 3, rows: [{ time: 1 }] });
    expect(parseRows('{"id":"a","from":-1,"rows":[]}')).toBeNull();
    expect(parseRows('{"id":"a","from":1.5,"rows":[]}')).toBeNull();
    expect(parseRows('{"id":"a","from":0,"rows":[1]}')).toBeNull();
    expect(parseEnd('{"id":"a"}')).toBe('a');
  });
});

describe('live table', () => {
  it('writes values the way Python json.dumps does', () => {
    expect(pyJson(true)).toBe('true');
    expect(pyJson([1, 'a', { b: 2 }])).toBe('[1, "a", {"b": 2}]');
    expect(pyJson(1.5e-7)).toBe('1.5e-07');
    expect(pyJson(2)).toBe('2');
  });

  it('skips rows it already has and refuses a gap', () => {
    const t = new LiveTable();
    t.add(0, rows.slice(0, 10));
    expect(t.add(5, rows.slice(5, 15))).toBe(5);
    expect(t.received).toBe(15);
    expect(() => t.add(20, rows.slice(20, 25))).toThrow(/missing/);
  });

  it('keeps rows without a position for the feed, not the table', () => {
    const t = new LiveTable();
    t.add(0, rows);
    const placed = rows.filter((r) => 'x' in r).length;
    expect(t.rows).toBe(placed);
    expect(t.feedRows).toBe(rows.length - placed);
    expect(t.feed.every((r) => r.event === 'kill_feed')).toBe(true);
  });

  it('a live session is the dataset its recording loads as, however the rows came in', async () => {
    const fromWatcher = essence(await load(watcherTable));
    // In one go, and in batches of odd sizes with repeats (a reconnect sends rows again).
    for (const batches of [[rows.length], [1, 7, 50, 333, 2000], [64, 64, 64, 4000]]) {
      const t = new LiveTable();
      let at = 0;
      for (const n of batches) {
        const from = Math.max(0, at - 3);
        t.add(from, rows.slice(from, at + n));
        at = Math.min(rows.length, at + n);
      }
      expect(t.received).toBe(rows.length);
      const live = essence(await load(t.parquet(SESSION_HINTS)));
      expect(live).toEqual(fromWatcher);
    }
  });

  it('every snapshot while the session runs is the recording of its rows so far', async () => {
    const t = new LiveTable();
    for (const upto of [300, 700, rows.length]) {
      t.add(t.received, rows.slice(t.received, upto));
      const snap = await load(t.parquet(SESSION_HINTS));
      expect(snap.count).toBe(rows.slice(0, upto).filter((r) => 'x' in r).length);
      // Time stays on the session's clock: the first row's time is the same zero in every snapshot.
      expect(snap.timeRange[0]).toBe(0);
    }
  });
});

describe('live build', () => {
  it('the fast read of the table is the Parquet read, value for value', async () => {
    const { buildDataset } = await import('./build');
    const t = new LiveTable();
    t.add(0, rows);
    const bytes = t.parquet(SESSION_HINTS);
    const file = new File([bytes], 'heat.parquet');
    const p = await previewParquet(file);
    const hints = JSON.parse(p.metadata.key_value_metadata!.find((kv) => kv.key === 'heat3d')!.value!);
    const mapping = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, hints, constant: p.constant });
    const { dataset, fast } = await buildDataset(t, SESSION_HINTS, mapping, p.columns, 'live');
    expect(fast).toBe(true);
    expect(essence(dataset)).toEqual(essence(await load(watcherTable)));
  });
});
