import { afterEach, describe, expect, it } from 'vitest';
import { datasetOf, type Row } from '../nearmiss/fixture';
import { buildActiveFilters } from '../render/filterTables';
import { useStore } from '../state/store';
import { matchesOf } from '../match/matches';
import type { Dataset } from '../state/types';
import { influenceRecorded, influenceSideSpans, influenceStatus, registerInfluenceFiles, setSideReader } from './sideFile';
import { measuredSpread, spreadWith } from './spread';
import { influencesOf, shotInfluences } from './store';
import type { SideRead } from './sideFileRead';

// Synthetic only: two battles of two ships each, loaded together; the first has its side file, the second not.
const rows: Row[] = [
  { time: 0, who: 'A', event: 'position', x: 1, y: 0, z: 1, match: 'b1' },
  { time: 1, who: 'B', event: 'position', x: 2, y: 0, z: 2, match: 'b1' },
  { time: 2, who: 'A', event: 'shot', x: 1, y: 0, z: 1, match: 'b1' },
  { time: 10, who: 'A', event: 'position', x: 5, y: 0, z: 5, match: 'b2' },
  { time: 11, who: 'C', event: 'position', x: 6, y: 0, z: 6, match: 'b2' },
];
const side: Record<string, unknown>[] = [
  { time: 0, name: 'A', inflId: 'PCM013', inflName: 'Main Battery Mod 3', inflKind: 'upgrade', inflEffect: 1, inflWhat: 'reload', inflFactor: 0.88, inflFrom: 0, inflOn: 'own', inflSource: 'recorded', inflSizeSource: 'game-files' },
  { time: 0, name: 'A', inflId: 'PCM013', inflName: 'Main Battery Mod 3', inflKind: 'upgrade', inflEffect: -1, inflWhat: 'traverse', inflFactor: 0.87, inflFrom: 0, inflOn: 'own', inflSource: 'recorded', inflSizeSource: 'game-files' },
  { time: 0, name: 'B', inflId: 'PCM027', inflName: 'Concealment System Mod 1', inflKind: 'upgrade', inflEffect: 1, inflWhat: 'spread', inflFactor: 1.05, inflFrom: 0, inflOn: 'incoming', inflSource: 'recorded', inflSizeSource: 'game-files' },
];

function load(): Dataset {
  const d = datasetOf(rows);
  d.roleColumns = { person: 'name' };
  d.sessionId = new Uint32Array([0, 0, 0, 1, 1]);
  d.sessionLabels = ['b1', 'b2'];
  d.sessionStart = new Float32Array([0, 10]);
  return d;
}

const file = (name: string) => new File([new Uint8Array(1)], name);

/** Reads the side file of `b1`; `b2.3dheat` has none. Counts what was read. */
function reader(log: string[]) {
  return async (f: File): Promise<SideRead> => {
    log.push(f.name);
    return f.name.startsWith('b1') ? { status: 'ok', version: '4', rows: side } : { status: 'missing', version: '', rows: [] };
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** What the heat is drawn from: every position, the filters the heat gets, and a binned sum of the rows. */
function heatInputs(d: Dataset) {
  const grid = new Float64Array(16);
  for (let i = 0; i < d.count; i++) grid[(Math.floor(d.px[i]) & 3) * 4 + (Math.floor(d.pz[i]) & 3)] += 1;
  return {
    count: d.count,
    px: [...d.px],
    py: [...d.py],
    pz: [...d.pz],
    time: [...d.time!],
    events: d.attrs.find((a) => a.name === 'event')!.categories,
    filters: buildActiveFilters(d, useStore.getState().filters).length,
    grid: [...grid],
    sum: grid.reduce((a, b) => a + b, 0),
    matchRows: matchesOf(d).entries.map((e) => e.rows),
  };
}

afterEach(() => {
  setSideReader(null);
  registerInfluenceFiles([]);
});

describe('influence side file', () => {
  it('reads each match its own side file when asked, joined per unit, on the match session', async () => {
    const log: string[] = [];
    setSideReader(reader(log));
    const d = load();
    registerInfluenceFiles([file('b1.3dheat'), file('b2.3dheat')]);
    // Nothing is read at load: only when asked.
    expect(log).toEqual([]);
    expect(influenceSideSpans(d)).toBeUndefined();
    await tick();
    const spans = influenceSideSpans(d)!;
    expect(log.sort()).toEqual(['b1.3dheat', 'b2.3dheat']);
    expect(spans.map((s) => [s.id, s.unit, s.session, s.effect])).toEqual([['PCM013', 'A', 0, 0], ['PCM027', 'B', 0, 1]]);
    const set = influencesOf(d);
    const A = d.personLabels.indexOf('A');
    const B = d.personLabels.indexOf('B');
    expect(shotInfluences(set, 0, A, B, 2).own.map((s) => s.id)).toEqual(['PCM013']);
    expect(shotInfluences(set, 0, A, B, 2).incoming.map((s) => s.id)).toEqual(['PCM027']);
    // The second battle's A had nothing fitted that this file knows of: its match was not recorded.
    expect(shotInfluences(set, 1, A, -1, 12).own).toEqual([]);
    expect(influenceRecorded(d, 0)).toBe(true);
    expect(influenceRecorded(d, 1)).toBe(false);
  });

  it('says nothing about a load without side files, and keeps a loose one beside its container', async () => {
    const log: string[] = [];
    setSideReader(reader(log));
    const d = load();
    registerInfluenceFiles([]);
    expect(influenceSideSpans(d)).toBeNull();
    expect(influenceRecorded(d, 0)).toBeNull();
    registerInfluenceFiles([file('b1.3dheat'), file('b1.influences.parquet')]);
    influenceSideSpans(d);
    await tick();
    expect(log).toEqual(['b1.influences.parquet']);
    // The other match has no file at all: not recorded, not "nothing affected it".
    influenceSideSpans(d);
    expect([influenceStatus(d, 0), influenceStatus(d, 1)]).toEqual(['ok', 'missing']);
  });

  it('leaves the heat, its presum path and every count as they were', async () => {
    useStore.setState({ filters: [] });
    const without = load();
    const before = heatInputs(without);
    setSideReader(reader([]));
    const withSide = load();
    registerInfluenceFiles([file('b1.3dheat'), file('b2.3dheat')]);
    influencesOf(withSide);
    await tick();
    expect(influencesOf(withSide).spans.length).toBe(2);
    const after = heatInputs(withSide);
    expect(after).toEqual(before);
    // No filter: the presum fast path stays on.
    expect(after.filters).toBe(0);
    expect(after.events).not.toContain('influence');
  });

  it('puts a closed span of a match of rounds on its own round, an open one on its round and the later ones', async () => {
    const rs: Row[] = [];
    for (let r = 0; r < 3; r++) for (const who of ['A', 'B']) for (let k = 0; k < 5; k++) rs.push({ time: r * 100 + k * 10, who, event: 'position', x: k, y: 0, z: 1, match: 'm1' });
    rs.sort((a, b) => a.time - b.time);
    const d = datasetOf(rs);
    d.roleColumns = { person: 'name' };
    d.sessionId = Uint32Array.from(rs, (r) => Math.floor(r.time / 100));
    d.sessionLabels = ['1', '2', '3'];
    d.sessionStart = new Float32Array([0, 100, 200]);
    setSideReader(async () => ({ status: 'ok', version: '4', rows: [
      { time: 212, name: 'A', inflId: 'flash', inflName: 'Flashed', inflKind: 'status', inflEffect: -1, inflWhat: 'sight', inflFrom: 212, inflTo: 215, inflOn: 'own', inflSource: 'recorded' },
      { time: 105, name: 'B', inflId: 'buff', inflKind: 'skill', inflEffect: 1, inflFrom: 105, inflOn: 'own', inflSource: 'recorded' },
    ] }));
    registerInfluenceFiles([file('m1.3dheat')]);
    influenceSideSpans(d);
    await tick();
    const set = influencesOf(d);
    const A = d.personLabels.indexOf('A');
    const B = d.personLabels.indexOf('B');
    expect(shotInfluences(set, 2, A, -1, 213).own.map((s) => s.id)).toEqual(['flash']);
    expect(shotInfluences(set, 0, A, -1, 13).own).toEqual([]);
    expect(shotInfluences(set, 1, B, -1, 120).own.map((s) => s.id)).toEqual(['buff']);
    expect(shotInfluences(set, 2, B, -1, 220).own.map((s) => s.id)).toEqual(['buff']);
    expect(shotInfluences(set, 0, B, -1, 106).own).toEqual([]);
  });

  it('tells a missing side file from one too new or unreadable', async () => {
    const d = load();
    setSideReader(async (f) => (f.name.startsWith('b1') ? { status: 'newer', version: '5', rows: [] } : { status: 'unreadable', version: '', rows: [] }));
    registerInfluenceFiles([file('b1.3dheat'), file('b2.3dheat')]);
    influenceSideSpans(d);
    await tick();
    influenceSideSpans(d);
    expect(influenceStatus(d, 0)).toBe('newer');
    expect(influenceStatus(d, 1)).toBe('unreadable');
    // Not "not recorded": the match may well have them.
    expect(influenceRecorded(d, 0)).toBeNull();
  });

  it('an empty side file is read as checked with nothing on, not as missing', async () => {
    const d = load();
    setSideReader(async () => ({ status: 'ok', version: '4', rows: [] }));
    registerInfluenceFiles([file('b1.3dheat'), file('b2.3dheat')]);
    influenceSideSpans(d);
    await tick();
    expect(influenceSideSpans(d)).toBeNull();
    expect(influenceStatus(d, 0)).toBe('ok');
    expect(influenceRecorded(d, 0)).toBe(true);
  });

  it('works the spread out with the game factors of both sides, and measures the shells apart', async () => {
    const d = load();
    setSideReader(reader([]));
    registerInfluenceFiles([file('b1.3dheat'), file('b2.3dheat')]);
    influenceSideSpans(d);
    await tick();
    const set = influencesOf(d);
    const A = d.personLabels.indexOf('A');
    const B = d.personLabels.indexOf('B');
    // A's upgrade changes the reload and the traverse, not the spread; B's makes shells fired at it 5 % wider.
    const w = spreadWith(set, 0, A, B, 2);
    expect(w.factor).toBeCloseTo(1.05, 6);
    expect(w.by.map((s) => s.id)).toEqual(['PCM027']);
    expect(spreadWith(set, 0, B, A, 2).factor).toBe(1);
    const m = measuredSpread({ aim: [0, 0, 0], right: [1, 0], dispH: 200, ellipseSide: 10, ends: [{ at: [3, 0, 1] }, { at: [-6, 0, 2] }] });
    expect(m).toEqual({ side: 120, ends: 2 });
    expect(measuredSpread({ aim: [0, 0, 0], right: [1, 0], dispH: 200, ellipseSide: 10, ends: [{ at: [3, 0, 1] }] }).side).toBeNaN();
  });
});
