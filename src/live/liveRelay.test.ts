/**
 * A live session passed on to a session's members: the table's snapshot goes on exactly where the host's table
 * was, and the packed rows (`pack.ts`) stay within a view message and come out as they went in.
 */

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { pack, squeeze, unpack, unsqueeze, type RowsText } from './pack';
import { parseRows, type LiveRow } from './protocol';
import { LiveTable } from './table';

const lines = gunzipSync(readFileSync(new URL('./fixtures/events.jsonl.gz', import.meta.url))).toString('utf-8').split('\n').filter(Boolean);
const rows: LiveRow[] = lines.map((l) => JSON.parse(l));
const HINTS = { version: 1, kind: 'heat3d-watch', game: 'Fixture Game', columns: { x: 'x', y: 'y', z: 'z', time: 'time' } };

/** The rows as the Watcher sends them: events of `size` rows. */
function events(size: number, sid = 'S/1'): RowsText[] {
  const out: RowsText[] = [];
  for (let from = 0; from < rows.length; from += size) {
    const part = rows.slice(from, from + size);
    out.push({ text: JSON.stringify({ id: sid, from, rows: part }), from, to: from + part.length });
  }
  return out;
}

describe('live snapshot', () => {
  it('a table restored from its snapshot goes on as the original, to the byte', async () => {
    const whole = new LiveTable();
    whole.add(0, rows);
    for (const cut of [0, 1, 37, 600, rows.length]) {
      const t = new LiveTable();
      t.add(0, rows.slice(0, cut));
      const back = LiveTable.restore(await unsqueeze(await squeeze(t.snapshot())));
      expect(back).not.toBeNull();
      expect(back!.received).toBe(cut);
      // The rest, with some rows again (a resend overlaps).
      const from = Math.max(0, cut - 5);
      back!.add(from, rows.slice(from));
      expect(back!.rows).toBe(whole.rows);
      expect(back!.shape).toBe(whole.shape);
      expect(back!.feedRows).toBe(whole.feedRows);
      expect(back!.lastTime).toBe(whole.lastTime);
      expect(new Uint8Array(back!.parquet(HINTS))).toEqual(new Uint8Array(whole.parquet(HINTS)));
    }
  });

  it('refuses bytes that are not a snapshot', () => {
    expect(LiveTable.restore(new ArrayBuffer(0))).toBeNull();
    expect(LiveTable.restore(new TextEncoder().encode('not a snapshot at all').buffer)).toBeNull();
    const t = new LiveTable();
    t.add(0, rows.slice(0, 100));
    expect(LiveTable.restore(t.snapshot().slice(0, 200))).toBeNull();
  });
});

describe('live packets', () => {
  it('packets stay under the limit and carry every row, in order', async () => {
    for (const [size, max] of [
      [50, 40_000],
      [7, 3000],
      [4000, 6000], // one event far too big for a packet: cut by its rows
    ]) {
      const packets = await pack(events(size), max);
      expect(packets.length).toBeGreaterThan(0);
      const t = new LiveTable();
      let next = 0;
      for (const p of packets) {
        expect(p.z.length).toBeLessThanOrEqual(max);
        expect(p.from).toBeLessThanOrEqual(next);
        for (const text of await unpack(p.z)) {
          const r = parseRows(text)!;
          t.add(r.from, r.rows);
        }
        next = p.to;
        expect(t.received).toBe(p.to);
      }
      expect(t.received).toBe(rows.length);
      const whole = new LiveTable();
      whole.add(0, rows);
      expect(new Uint8Array(t.parquet(HINTS))).toEqual(new Uint8Array(whole.parquet(HINTS)));
    }
  });

  it('positions shrink several times over', async () => {
    const ev = events(100);
    const raw = ev.reduce((n, e) => n + e.text.length, 0);
    const packed = (await pack(ev, 40_000)).reduce((n, p) => n + p.z.length, 0);
    expect(packed * 3).toBeLessThan(raw);
  });
});

describe('rows ahead of a gap', async () => {
  const { AheadRows } = await import('./ahead');
  it('are kept until the gap is filled, then join on in order', () => {
    const t = new LiveTable();
    const a = new AheadRows();
    t.add(0, rows.slice(0, 100));
    // 100..200 lost; 200..300 and 300..400 came (out of order).
    a.keep(300, rows.slice(300, 400));
    a.keep(200, rows.slice(200, 300));
    expect(a.first).toBe(200);
    expect(a.drain(t)).toBe(0);
    // The resend of the hole, overlapping what is kept.
    t.add(100, rows.slice(100, 250));
    a.drain(t);
    expect(t.received).toBe(400);
    expect(a.rows).toBe(0);
    const whole = new LiveTable();
    whole.add(0, rows.slice(0, 400));
    expect(new Uint8Array(t.parquet(HINTS))).toEqual(new Uint8Array(whole.parquet(HINTS)));
  });

  it('keep at most their limit, dropping the furthest ahead', () => {
    const a = new AheadRows(150);
    a.keep(100, rows.slice(100, 200));
    a.keep(300, rows.slice(300, 400));
    expect(a.rows).toBe(100);
    expect(a.first).toBe(100);
  });
});
