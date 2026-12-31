import { parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { describe, expect, it } from 'vitest';
import { asyncBufferFromFile } from '../data/parquet';
import { openContainer } from '../data/container';
import { readRecording, type RecordingFiles } from './facts';
import { compare, type Comparison } from './recognise';
import { layOrder, layTogether } from './lay';
import { DIFFERS, mergeRecordings, RECORDED_BY, type Merged } from './merge';
import { docOf, makeWorld, tableOf, viewRows, type Row, type View, type World } from './twoPlayers.fixture';

interface Extra {
  recorder?: string | null;
  sessionId?: string;
  started?: string;
  kills?: unknown[];
}

const record = (w: World, v: View, name: string, doc: Extra = {}): RecordingFiles => ({ file: tableOf(viewRows(w, v), v.hints, `${name}.parquet`), doc: docOf(doc, `${name}.match.json`) });

type Result = Merged & { rows: (Row & Record<string, unknown>)[] };

async function together(files: RecordingFiles[]): Promise<Result> {
  const recs = await Promise.all(files.map((f) => readRecording(f)));
  const order = layOrder(recs);
  const laid = layTogether(order.map((i) => recs[i]));
  const m = await mergeRecordings(laid.map((l, k) => ({ ...l!, files: files[order[k]] })));
  const buf = asyncBufferFromFile((await openContainer(m.file)).table!);
  const rows = (await parquetReadObjects({ file: buf, metadata: await parquetMetadataAsync(buf) })) as Result['rows'];
  return { ...m, rows };
}

async function pair(a: RecordingFiles, b: RecordingFiles): Promise<{ c: Comparison; merge: () => Promise<Result> }> {
  const recs = [await readRecording(a), await readRecording(b)];
  const [i, j] = layOrder(recs);
  return { c: compare(recs[i], recs[j]), merge: () => together([a, b]) };
}

const count = (rows: { event: string }[], e: string) => rows.filter((r) => r.event === e).length;

/** The most rows one person has in any five seconds, by person and window. */
function density(rows: Row[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) if (r.event === 'position') {
    const k = `${r.player}|${Math.floor(r.time / 5)}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

const ID = { sessionId: '0123456789abcdef' };

describe('two recordings of one match', () => {
  it('begun at different moments: lined up, everybody once, nothing counted twice', async () => {
    const w = makeWorld(3);
    const a = record(w, { me: 0, from: 0 }, 'a', { recorder: w.names[0], ...ID });
    const b = record(w, { me: 1, from: 37.4, zero: 5 }, 'b', { recorder: w.names[1], ...ID });
    const { c, merge } = await pair(a, b);
    expect(c.verdict).toBe('same');
    expect(c.align!.offset).toBeCloseTo(32.4, 1);
    expect(c.align!.sure).toBeLessThan(0.1);
    expect(Math.abs(c.align!.offset + (c.align!.rate - 1) * 300 - 32.4)).toBeLessThan(0.05);
    const { rows, report } = await merge();
    expect(count(rows, 'kill')).toBe(w.kills.length);
    expect(count(rows, 'death')).toBe(w.kills.length);
    expect(count(rows, 'doorOpen')).toBe(w.doors.length);
    // Every shot and hit somebody saw, once.
    const sees = (t: number, p: number) => [0, 1].some((me) => (me === 0 || t >= 37.4) && (p === me || Math.hypot(w.at(me, t)[0] - w.at(p, t)[0], w.at(me, t)[1] - w.at(p, t)[1]) < 180));
    expect(count(rows, 'shot')).toBe(w.shots.filter((s) => s.t < 599.98 && sees(s.t, s.person)).length);
    expect(count(rows, 'hurt')).toBe(w.hits.filter((s) => s.t < 599.98 && sees(s.t, s.person)).length);
    // The numbers said are the rows written.
    expect(report.rows).toBe(rows.length);
    expect(report.recordings.reduce((n, r) => n + r.rows, 0)).toBe(rows.length);
    expect(report.people).toBe(new Set(rows.map((r) => r.player).filter(Boolean)).size);
  });

  it('nobody is drawn twice: no moment has more places of a person than the better recording', async () => {
    const w = makeWorld(4);
    const views: View[] = [{ me: 0 }, { me: 1, from: 20, zero: 0 }];
    const { merge } = await pair(record(w, views[0], 'a', { recorder: w.names[0], ...ID }), record(w, views[1], 'b', { recorder: w.names[1], ...ID }));
    const { rows } = await merge();
    const most = density(rows);
    const own = (p: string) => p === w.names[0] || p === w.names[1];
    for (const [k, n] of most) expect(n, k).toBeLessThanOrEqual(own(k.split('|')[0]) ? 26 : 12);
    // A recorder's places are their own recording's, five a second, where it ran.
    const mine = rows.filter((r) => r.event === 'position' && r.player === w.names[1] && r.time > 25);
    expect(new Set(mine.map((r) => r[RECORDED_BY]))).toEqual(new Set([w.names[1]]));
    // Everybody is where they were.
    for (const r of rows) if (r.event === 'position') {
      const [x, y] = w.at(w.names.indexOf(r.player), r.time);
      expect(Math.hypot(r.x - x, r.y - y)).toBeLessThan(1);
    }
  });

  it('a clock that runs faster is measured', async () => {
    const w = makeWorld(5, 8, 1500);
    const a = record(w, { me: 0 }, 'a', { recorder: w.names[0], ...ID });
    const b = record(w, { me: 1, from: 10, zero: 0, rate: 1.0015 }, 'b', { recorder: w.names[1], ...ID });
    const { c, merge } = await pair(a, b);
    // A second of `b` is 1/1.0015 of the match's.
    expect(c.align!.rate).toBeCloseTo(1 / 1.0015, 4);
    for (const t of [20, 700, 1480]) expect(Math.abs(((t - 10) * 1.0015) * c.align!.rate + c.align!.offset - t)).toBeLessThan(0.08);
    const { rows } = await merge();
    expect(count(rows, 'kill')).toBe(w.kills.length);
  });

  it('one player leaves early: the other recording goes on', async () => {
    const w = makeWorld(6);
    const a = record(w, { me: 0, to: 200 }, 'a', { recorder: w.names[0], ...ID });
    const b = record(w, { me: 1 }, 'b', { recorder: w.names[1], ...ID });
    const { c, merge } = await pair(a, b);
    expect(c.verdict).toBe('same');
    const { rows, report } = await merge();
    // The longer one is the match's clock.
    expect(report.recordings[0].recorder).toBe(w.names[1]);
    expect(count(rows, 'kill')).toBe(w.kills.length);
    expect(rows.filter((r) => r.player === w.names[0] && r.time > 201).every((r) => r[RECORDED_BY] === w.names[1])).toBe(true);
    expect(rows.filter((r) => r.event === 'position' && r.player === w.names[0] && r.time < 199 && r.time > 1).every((r) => r[RECORDED_BY] === w.names[0])).toBe(true);
  });

  it('the same person under different names is one person', async () => {
    const w = makeWorld(7);
    // `b` calls its own player "me", tags one name, numbers another by its own count.
    const name = (n: string, i: number) => (i === 1 ? 'me' : i === 2 ? `[TAG] ${n}` : i === 3 ? 'Suspect 9' : n);
    const a = record(w, { me: 0 }, 'a', { recorder: w.names[0], ...ID });
    const b = record(w, { me: 1, from: 15, name }, 'b', { recorder: w.names[1], ...ID });
    const { c, merge } = await pair(a, b);
    expect(c.people!.same.get('me')).toBe(w.names[1]);
    expect(c.people!.same.get(`[TAG] ${w.names[2]}`)).toBe(w.names[2]);
    expect(c.people!.same.get('Suspect 9')).toBe(w.names[3]);
    const { rows, report } = await merge();
    expect(report.people).toBe(w.names.length);
    expect(new Set(rows.flatMap((r) => [r.player, r.other]).filter(Boolean))).toEqual(new Set(w.names));
    expect(count(rows, 'kill')).toBe(w.kills.length);
  });

  it('numbered bots counted differently on each computer: matched by place, not by number', async () => {
    const w = makeWorld(8);
    const nameA = (n: string, i: number) => (i >= 4 ? `Suspect ${i - 3}` : n);
    const nameB = (n: string, i: number) => (i >= 4 ? `Suspect ${8 - i}` : n);
    const a = record(w, { me: 0, name: nameA, sight: 1000 }, 'a', { recorder: w.names[0], ...ID });
    const b = record(w, { me: 1, name: nameB, sight: 1000 }, 'b', { recorder: w.names[1], ...ID });
    const { c, merge } = await pair(a, b);
    for (let i = 4; i < 8; i++) expect(c.people!.same.get(nameB('', i))).toBe(nameA('', i));
    const { report } = await merge();
    expect(report.people).toBe(8);
  });

  it('two players who both are "me" stay two', async () => {
    const w = makeWorld(9);
    const only = (me: number, v: Partial<View> = {}): RecordingFiles => {
      const rows = viewRows(w, { me, sight: 0, name: (n, i) => (i === me ? 'me' : n), team: () => 'own', ...v });
      return { file: tableOf(rows, {}, `clip-${me}.parquet`), doc: docOf(ID, `clip-${me}.match.json`) };
    };
    const { c, merge } = await pair(only(0), only(1, { from: 30 }));
    expect(c.verdict).toBe('same');
    const { rows } = await merge();
    const people = new Set(rows.filter((r) => r.event === 'position').map((r) => r.player));
    expect(people).toEqual(new Set(['clip-0', 'clip-1']));
  });

  it('sides each recorder names from their own view become one pair of sides', async () => {
    const w = makeWorld(10);
    const a = record(w, { me: 0, team: (t) => (t === 'blue' ? 'ally' : 'enemy') }, 'a', { recorder: w.names[0], ...ID });
    const b = record(w, { me: 1, team: (t) => (t === 'red' ? 'ally' : 'enemy') }, 'b', { recorder: w.names[1], ...ID });
    const { merge } = await pair(a, b);
    const { rows } = await merge();
    const sides = new Map<string, Set<string>>();
    for (const r of rows) if (r.player) (sides.get(r.player) ?? sides.set(r.player, new Set()).get(r.player)!).add(r.team);
    for (const s of sides.values()) expect(s.size).toBe(1);
    expect(sides.get(w.names[0])).not.toEqual(sides.get(w.names[1]));
  });

  it('two matches of the same people on the same map are not one', async () => {
    const a = record(makeWorld(11), { me: 0, sight: 1000 }, 'a', { recorder: 'Player A' });
    const b = record(makeWorld(12), { me: 1, sight: 1000 }, 'b', { recorder: 'Player B' });
    expect((await pair(a, b)).c.verdict).toBe('no');
  });

  it('another number of the match, another map: never one', async () => {
    const w = makeWorld(13);
    const a = record(w, { me: 0 }, 'a', { recorder: w.names[0], ...ID });
    const other = record(w, { me: 1 }, 'b', { recorder: w.names[1], sessionId: 'fedcba9876543210' });
    expect((await pair(a, other)).c.verdict).toBe('no');
  });

  it('without a number of the match it is a question, never a certainty', async () => {
    const w = makeWorld(14);
    const { c } = await pair(record(w, { me: 0 }, 'a', { recorder: w.names[0] }), record(w, { me: 1, from: 12 }, 'b', { recorder: w.names[1] }));
    expect(c.verdict).toBe('likely');
  });

  it('one recording converted twice is a copy, not a second recording', async () => {
    const w = makeWorld(15);
    const { c } = await pair(record(w, { me: 0 }, 'a', { recorder: w.names[0], ...ID }), record(w, { me: 0, hz: 3 }, 'a2', { recorder: w.names[0], ...ID }));
    expect(c.verdict).toBe('copy');
  });

  it('a frame of its own cannot be laid on the other', async () => {
    const w = makeWorld(16);
    const { c } = await pair(record(w, { me: 0 }, 'a', { recorder: w.names[0], ...ID }), record(w, { me: 1, hints: { frame: 'right-handed' } }, 'b', { recorder: w.names[1], ...ID }));
    expect(c.verdict).toBe('same');
    expect(c.hindrance).toBe('frame');
  });

  it('events that overlap: once each, whoever counted the shots; what differs keeps its source', async () => {
    const w = makeWorld(17);
    const a = record(w, { me: 0, sight: 1000, ownIds: true }, 'a', { recorder: w.names[0], ...ID });
    // `b` names another weapon for the first kill.
    const rows = viewRows(w, { me: 1, sight: 1000, ownIds: true, jitter: 0.05 });
    const k = rows.find((r) => r.event === 'kill')!;
    k.weapon = 'knife';
    const b: RecordingFiles = { file: tableOf(rows, {}, 'b.parquet'), doc: docOf({ recorder: w.names[1], ...ID }, 'b.match.json') };
    const { merge } = await pair(a, b);
    const m = await merge();
    expect(count(m.rows, 'shot')).toBe(w.shots.filter((s) => s.t < 599.95).length);
    expect(count(m.rows, 'kill')).toBe(w.kills.length);
    expect(m.report.differ).toBe(1);
    const said = m.rows.filter((r) => r[DIFFERS]);
    expect(said).toHaveLength(1);
    expect(said[0].event).toBe('kill');
    expect(String(said[0][DIFFERS])).toMatch(/knife|rifle|pistol/);
    expect(m.rows.filter((r) => r.event === 'kill').every((r) => r[RECORDED_BY] === `${m.report.recordings[0].title} + ${m.report.recordings[1].title}`)).toBe(true);
  });

  it('three recordings, one numbering its shots by itself or not at all: each shot once', async () => {
    const w = makeWorld(25);
    for (const third of ['own', 'none']) {
      const rows = viewRows(w, { me: 2, sight: 1000, ownIds: true });
      if (third === 'none') for (const r of rows) r.shot = NaN;
      const m = await together([
        record(w, { me: 0, sight: 1000 }, 'a', { recorder: w.names[0], ...ID }),
        record(w, { me: 1, sight: 1000 }, 'b', { recorder: w.names[1], ...ID }),
        { file: tableOf(rows, {}, 'c.parquet'), doc: docOf({ recorder: w.names[2], ...ID }) },
      ]);
      expect(count(m.rows, 'shot'), third).toBe(w.shots.filter((s) => s.t < 599.98).length);
    }
  });

  it('damage learned late, as one sum, is not counted on top of the hits', async () => {
    const w = makeWorld(18);
    const rowsA = viewRows(w, { me: 0, sight: 1000 });
    const rowsB = viewRows(w, { me: 1, sight: 1000 });
    // `b` had lost sight of person 4: three of its hits come as one, when it is seen again.
    const four = rowsB.filter((r) => r.event === 'hurt' && r.player === w.names[4]).slice(1, 4);
    const sum: Row = { ...four[2], time: four[2].time + 20, value: four.reduce((s, r) => s + r.value, 0) };
    const b = rowsB.filter((r) => !four.includes(r)).concat(sum).sort((p, q) => p.time - q.time);
    const { merge } = await pair({ file: tableOf(rowsA, {}, 'a.parquet'), doc: docOf({ recorder: w.names[0], ...ID }) }, { file: tableOf(b, {}, 'b.parquet'), doc: docOf({ recorder: w.names[1], ...ID }) });
    const { rows } = await merge();
    const total = (l: Row[]) => l.filter((r) => r.event === 'hurt' && r.player === w.names[4]).reduce((s, r) => s + r.value, 0);
    expect(total(rows)).toBe(total(rowsA));
  });

  it('the same two files make the same bytes, in whatever order they are given', async () => {
    const w = makeWorld(19, 6, 200);
    const a = () => record(w, { me: 0 }, 'a', { recorder: w.names[0], ...ID });
    const b = () => record(w, { me: 1, from: 9 }, 'b', { recorder: w.names[1], ...ID });
    const m1 = await (await pair(a(), b())).merge();
    const m2 = await (await pair(b(), a())).merge();
    expect(new Uint8Array(await m1.file.arrayBuffer())).toEqual(new Uint8Array(await m2.file.arrayBuffer()));
  });

  it('kills only one match document lists are in the merged one', async () => {
    const w = makeWorld(20);
    const kills = (from: number, to: number, shift: number) => w.kills.slice(from, to).map((k) => ({ time: k.t - shift, killer: w.names[k.killer], victim: w.names[k.victim] }));
    const a = record(w, { me: 0 }, 'a', { recorder: w.names[0], ...ID, kills: kills(0, 5, 0) });
    const b = record(w, { me: 1, from: 8 }, 'b', { recorder: w.names[1], ...ID, kills: kills(2, 9, 8) });
    const { file } = await (await pair(a, b)).merge();
    const doc = (await (await openContainer(file)).json('match')) as { kills: { time: number }[]; recordings: unknown[] };
    expect(doc.kills).toHaveLength(9);
    doc.kills.forEach((k, i) => expect(k.time).toBeCloseTo(w.kills[i].t, 0));
    expect(doc.recordings).toHaveLength(2);
  });

  it('rounds with their own breaks are lined up one by one', async () => {
    const w = makeWorld(21, 6, 600);
    // Three rounds of 200 s; `b` came in the second, and its converter puts 9 s between rounds where `a` has 5.
    const roundOf = (t: number) => Math.min(3, Math.floor(t / 200) + 1);
    const lay = (rows: Row[], gap: number, first: number) => rows.map((r) => ({ ...r, time: r.time + (r.round! - first) * gap }));
    const a: RecordingFiles = { file: tableOf(lay(viewRows(w, { me: 0, round: roundOf }), 5, 1), {}, 'a.parquet'), doc: docOf({ recorder: w.names[0], ...ID }) };
    const b: RecordingFiles = { file: tableOf(lay(viewRows(w, { me: 1, from: 200, zero: 0, round: roundOf }), 9, 2), {}, 'b.parquet'), doc: docOf({ recorder: w.names[1], ...ID }) };
    const { merge } = await pair(a, b);
    const { rows } = await merge();
    expect(count(rows, 'kill')).toBe(w.kills.length);
    for (const r of rows) if (r.event === 'position') {
      const [x, y] = w.at(w.names.indexOf(r.player), r.time - (r.round! - 1) * 5);
      expect(Math.hypot(r.x - x, r.y - y)).toBeLessThan(2);
    }
  });

  it('three recordings, the last two of them never overlapping the first together', async () => {
    const w = makeWorld(22, 8, 900);
    const files = [
      record(w, { me: 0, to: 500 }, 'a', { recorder: w.names[0], ...ID }),
      record(w, { me: 1, from: 300, zero: 0, to: 760 }, 'b', { recorder: w.names[1], ...ID }),
      record(w, { me: 2, from: 520, zero: 0 }, 'c', { recorder: w.names[2], ...ID }),
    ];
    const { rows, report } = await together(files);
    expect(report.people).toBe(8);
    expect(report.recordings.map((r) => Math.round(r.offset))).toEqual([0, 300, 520]);
    expect(count(rows, 'kill')).toBe(w.kills.length);
    for (const r of rows) if (r.event === 'position') {
      const [x, y] = w.at(w.names.indexOf(r.player), r.time);
      expect(Math.hypot(r.x - x, r.y - y)).toBeLessThan(1);
    }
  });

  it('a video read from its own minimap has no place on the level', async () => {
    const w = makeWorld(23);
    const hints = { kind: 'heat3d-hud' };
    const { c } = await pair(record(w, { me: 0, hints }, 'a', { recorder: w.names[0], ...ID }), record(w, { me: 1, hints }, 'b', { recorder: w.names[1], ...ID }));
    expect(c).toMatchObject({ verdict: 'same', hindrance: 'frame' });
  });

  it('seconds set by hand are taken as they are', async () => {
    const w = makeWorld(24);
    const recs = await Promise.all([record(w, { me: 0 }, 'a', ID), record(w, { me: 1, from: 30, zero: 0 }, 'b', ID)].map((f) => readRecording(f)));
    const [, b] = layTogether(recs, new Map([[recs[1].key, 30]]));
    expect(b!.align).toMatchObject({ by: 'hand', offset: 30 });
    expect(b!.pairs[0].same.size).toBeGreaterThan(5);
  });
});
