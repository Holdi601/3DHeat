import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expandContainers, openContainer } from '../data/container';
import type { PickedFile } from '../data/filePick';
import { fingerprint, handPicked, loadedData, noteDataFiles, useDataHandoff } from '../session/dataRefs';
import { dataKey, readDataManifest } from '../session/dataShare';
import { dataNeedId } from '../session/room';
import { expectSameMatch, keepApart, lookForSameMatches, originalsOf, reportOf, shownLinks, showAsOne, useSameMatch, withSameMatches } from '../state/sameMatch';
import { findSame, joinLinks, unitsOf } from './find';
import { writeContainer } from './writeContainer';
import { docOf, makeWorld, tableOf, viewRows, type View, type World } from './twoPlayers.fixture';

const ID = '0123456789abcdef';
type Doc = Parameters<typeof docOf>[0];

const loose = (w: World, v: View, name: string, doc: Doc = {}): File[] => [tableOf(viewRows(w, v), v.hints, `${name}.parquet`), docOf(doc, `${name}.match.json`)];

async function packed(w: World, v: View, name: string, doc: Doc = {}, match = name): Promise<File> {
  const [table, d] = loose(w, v, name, doc);
  return writeContainer(`${name}.3dheat`, { game: 'made up', match, map: 'yard', started: doc.started ?? null }, [
    { name: `${name}.parquet`, role: 'table', data: table, rows: 1 },
    { name: `${name}.match.json`, role: 'match', data: d },
  ]);
}

const picks = (files: File[]): PickedFile[] => files.map((file) => ({ file, relativePath: `evening/${file.name}` }));
const w = makeWorld(31, 8, 300);
const by = (i: number): Doc => ({ recorder: w.names[i], sessionId: ID });

describe('recordings of one match in a pick', () => {
  it('loose tables with what lies beside them, containers, and everything else', async () => {
    const files = [...loose(w, { me: 0 }, 'a', by(0)), new File(['x'], 'a.flight.parquet'), await packed(w, { me: 1 }, 'b', by(1)), new File(['x'], 'notes.txt')];
    const units = await unitsOf(files);
    expect(units.map((u) => [u.title, u.files])).toEqual([
      ['a', [0, 1, 2]],
      ['b', [3]],
    ]);
  });

  it('two players: the same match, whoever is asked first', async () => {
    const f = await findSame([await packed(w, { me: 0 }, 'a', by(0)), ...loose(w, { me: 1, from: 20 }, 'b', by(1))]);
    expect(f.groups).toHaveLength(1);
    expect(f.groups[0]).toMatchObject({ verdict: 'same', hindrance: null });
    expect(f.units.map((u) => u.title)).toEqual([w.names[0], w.names[1]]);
  });

  it('without the number it asks; another evening of the same friends it does not even ask about', async () => {
    const other = makeWorld(32, 8, 300);
    const f = await findSame([
      ...loose(w, { me: 0 }, 'a', { recorder: w.names[0] }),
      ...loose(w, { me: 1, from: 20 }, 'b', { recorder: w.names[1] }),
      ...loose(other, { me: 1 }, 'c', { recorder: w.names[1] }),
    ]);
    expect(f.groups).toHaveLength(1);
    expect(f.groups[0].verdict).toBe('likely');
    expect(f.groups[0].keys.map((k) => f.units.find((u) => u.key === k)!.title)).toEqual([w.names[0], w.names[1]]);
  });

  it('one recording converted twice is no second recording', async () => {
    const f = await findSame([...loose(w, { me: 0 }, 'a', by(0)), ...loose(w, { me: 0, hz: 3 }, 'a-again', by(0))]);
    expect(f.groups).toEqual([]);
    expect(f.open).toBe(false);
  });

  it('a pick of hundreds: only those with one number are looked at, their tables not read', async () => {
    const small = (i: number) => makeWorld(100 + i, 2, 20);
    const files: File[] = [];
    for (let i = 0; i < 200; i++) files.push(await packed(small(i), { me: 0 }, `m${i}`, { recorder: 'Player A', sessionId: (i + 1).toString(16).padStart(16, '0') }, `x_${(i + 1).toString(16).padStart(16, '0')}`));
    files.push(await packed(small(7), { me: 1 }, 'friend', { recorder: 'Player B', sessionId: (8).toString(16).padStart(16, '0') }, `x_${(8).toString(16).padStart(16, '0')}`));
    let read = 0;
    const count = files.map((f) => new Proxy(f, {
      get: (t, k) => {
        if (k === 'slice') return (a: number, b: number) => ((read += Math.min(t.size, b) - a), t.slice(a, b));
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? (v as () => unknown).bind(t) : v;
      },
    }));
    const f = await findSame(count);
    expect(f.groups).toHaveLength(1);
    expect(f.groups[0]).toMatchObject({ verdict: 'same', sure: null });
    // The lists, and two match documents: a few KB a file.
    expect(read / files.length).toBeLessThan(12_000);
  });

  it('a link whose recordings lie in different frames, or share nothing, says why', async () => {
    const a = loose(w, { me: 0 }, 'a', by(0));
    const b = loose(w, { me: 1, hints: { frame: 'right-handed' } }, 'b', by(1));
    const c = loose(makeWorld(34, 3, 40), { me: 0, name: (n) => `X${n}`, sight: 0 }, 'c', {});
    const keys = async (f: File[]) => (await unitsOf(f)).map((u) => u.key);
    expect((await joinLinks([...a, ...b], [{ keys: await keys([...a, ...b]) }])).failed.map((x) => x.why)).toEqual(['frame']);
    const far = await joinLinks([...a, ...c], [{ keys: await keys([...a, ...c]) }]);
    expect(far.failed.map((x) => x.why)).toEqual(['time']);
    const [ka, kc] = await keys([...a, ...c]);
    const set = await joinLinks([...a, ...c], [{ keys: [ka, kc], hand: { [ka]: 0, [kc]: 12 } }]);
    expect(set.joined[0].report.recordings[1]).toMatchObject({ offset: 12, by: 'hand' });
  });
});

describe('the pick with recordings shown as one', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } });
  });
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'localStorage');
    noteDataFiles([]);
  });

  it('offered, shown as one, remembered for the same files, and undone; the recordings stay as they are', async () => {
    const a = await packed(w, { me: 0 }, 'a', by(0));
    const b = loose(w, { me: 1, from: 20 }, 'b', by(1));
    const before = await Promise.all([a, ...b].map((f) => fingerprint(f)));
    const pick = picks([a, ...b, new File(['x'], 'a.txt')]);
    expect(await withSameMatches(pick, null)).toBe(pick);
    await lookForSameMatches();
    const offer = useSameMatch.getState().offers[0];
    showAsOne(offer.keys);

    const one = (await withSameMatches(pick, null))!;
    expect(one.map((p) => p.relativePath)).toEqual(['evening/a.3dheat', 'evening/a.txt']);
    const { files } = await expandContainers(one);
    expect(reportOf(files[0].file)!.recordings.map((r) => r.title)).toEqual([w.names[0], w.names[1]]);
    // What is loaded is known by the recordings, not by the match made of them.
    expect(originalsOf(files[0].file).map((f) => f.name)).toEqual(['a.parquet', 'b.parquet']);
    await lookForSameMatches();
    expect(useSameMatch.getState()).toMatchObject({ offers: [], source: pick });
    // Handed on as the merged file (another view of the same files): still its recordings.
    const again = (await withSameMatches(one, null))!;
    expect(again).toHaveLength(2);
    expect(useSameMatch.getState().source.map((p) => p.file.name).sort()).toEqual(['a.3dheat', 'a.txt', 'b.match.json', 'b.parquet']);

    keepApart(offer.keys);
    expect(await withSameMatches(pick, null)).toBe(pick);
    await lookForSameMatches();
    expect(useSameMatch.getState().offers).toEqual([]);
    expect(useSameMatch.getState().apart).toHaveLength(1);
    expect(await Promise.all([a, ...b].map((f) => fingerprint(f)))).toEqual(before);
  });

  it('opened as one (a Library entry of two recordings): shown as one without a question', async () => {
    const pick = picks([...loose(w, { me: 0 }, 'a', by(0)), ...loose(w, { me: 1, from: 20 }, 'b', by(1))]);
    expectSameMatch();
    expect(await withSameMatches(pick, null)).toHaveLength(1);
    // Kept apart by the user since: that holds.
    keepApart(useSameMatch.getState().shown[0].link.keys);
    expectSameMatch();
    expect(await withSameMatches(pick, null)).toBe(pick);
  });

  it('a session: the files once and what is one match in the list; a member makes the same match of them', async () => {
    const a = await packed(w, { me: 0 }, 'a', by(0));
    const b = await packed(w, { me: 1, from: 20 }, 'b', by(1));
    const pick = picks([a, b]);
    await withSameMatches(pick, null);
    await lookForSameMatches();
    showAsOne(useSameMatch.getState().offers[0].keys);
    const host = (await withSameMatches(pick, null))!;
    const links = shownLinks();
    noteDataFiles([], pick, links);
    expect(loadedData().links).toEqual(links);
    expect(dataNeedId(pick, links)).not.toBe(dataNeedId(pick));
    expect(dataKey(pick, links)).toBe(dataKey([...pick].reverse(), links));

    const list = JSON.stringify({ format: '3dheat-share', version: 1, kind: 'data', name: 'n', files: pick.map((p) => ({ path: p.relativePath, hash: 'a'.repeat(64), size: p.file.size })), merges: links });
    const read = readDataManifest(new TextEncoder().encode(list).buffer as ArrayBuffer)!;
    expect(read.merges).toEqual(links);
    // The member: files of the same names and bytes, nothing remembered here, the host's word taken as it is.
    localStorage.setItem('heat3d.sameMatch', '[]');
    const got = await Promise.all(pick.map(async (p) => ({ file: new File([await p.file.arrayBuffer()], p.file.name), relativePath: p.relativePath })));
    handPicked(got, true, read.merges);
    expect(useDataHandoff.getState().links).toEqual(links);
    const member = (await withSameMatches(got, useDataHandoff.getState().links))!;
    expect(member).toHaveLength(1);
    expect(await fingerprint((await openContainer(member[0].file)).table!)).toBe(await fingerprint((await openContainer(host[0].file)).table!));
    await lookForSameMatches();
    expect(useSameMatch.getState()).toMatchObject({ fromHost: true, offers: [] });
    // A host that shows them apart is followed too, whatever this computer remembers.
    showAsOne(links[0].keys);
    expect(await withSameMatches(got, [])).toHaveLength(2);
  });

  it('a list of somebody else is read with care', () => {
    const of = (merges: unknown) => readDataManifest(new TextEncoder().encode(JSON.stringify({ format: '3dheat-share', version: 1, kind: 'data', name: 'n', files: [{ path: 'a', hash: 'a'.repeat(64), size: 1 }], merges })).buffer as ArrayBuffer)!.merges;
    expect(of('x')).toBeUndefined();
    expect(of([{ keys: ['a'] }, null, { keys: 5 }, { keys: Array(40).fill('k') }])).toBeUndefined();
    expect(of([{ keys: ['a', 'b'], hand: { a: 0, b: 3, c: 4, d: 'x' } }])).toEqual([{ keys: ['a', 'b'], hand: { a: 0, b: 3 } }]);
  });
});
