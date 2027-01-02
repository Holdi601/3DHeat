import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { synthRounds } from '../match/roundsSynth';
import { anchorSubject, rowAnchor } from '../notes/anchors';
import { useNotes } from '../notes/store';
import { noteOrigin } from '../state/dataOrigin';
import { useReplayStore } from '../state/replayStore';
import { useStore } from '../state/store';
import { useGlobeLayers } from '../globe/layerStore';
import { useGlobeUnits } from '../globe/unitsStore';
import { globeView } from '../globe/viewShare';
import '../dashboards/store';
import '../volumes/signs/store';
import { registerBuiltInDocs } from './docs';
import { forgetDataShare } from './dataShare';
import { channelKnown, docOut, gated } from './outGate';
import { backIn, NO, outBy, undecided, type Ctx } from './outRules';
import { CHANNELS, DOCS, SLICES } from './outTables';
import { globeLiveTick } from './globeLive';
import { ownOnMap, useGlobeYes } from './globeOwn';
import { registerRoomDoc } from './room';
import { localStates, sharedDoc, sharedDocs, SharedSync, statesOut, type OutBatch } from './shared';
import { useSessionStore, type SessionMember } from './store';
import { appSlices } from './viewSlices';
import type { ViewSlice } from './viewSync';

const member = (id: number, role: 'host' | 'viewer' = 'viewer'): SessionMember => ({ id, name: `m${id}`, role, muted: false, mutedUntil: 0, connected: true });
const base = synthRounds('cs2', [{ name: 'Some match', rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]);
const data = () => ({ ...base, name: 'Some folder', personLabels: base.personLabels.map((_, i) => `Player ${i}`) });

beforeEach(() => {
  vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
  forgetDataShare();
  registerBuiltInDocs();
  registerRoomDoc();
  undecided.clear();
  useSessionStore.setState({ state: 'joined', role: 'host', me: 1, info: null, members: [member(1, 'host'), member(2)] });
  useStore.setState({ dataset: data() });
});
afterEach(() => {
  useSessionStore.setState({ state: 'off', role: null, me: null, members: [] });
  useStore.setState({ dataset: null });
  useReplayStore.setState({ selected: null });
  useNotes.setState({ book: { notes: [], docs: [] } });
  vi.unstubAllGlobals();
});

/** The dataset on screen: made up here (open), or of nobody knows what (shut). */
const open = () => noteOrigin(useStore.getState().dataset!, { kind: 'made' });

describe('everything is decided', () => {
  it('each slice of the view, with all its fields', () => {
    for (const s of appSlices(() => null)) {
      expect(Object.hasOwn(SLICES, s.key), `slice "${s.key}" has no line in outTables.ts`).toBe(true);
      s.capture();
    }
    expect([...undecided], 'fields without a line in outTables.ts').toEqual([]);
  });

  it('each shared document', () => {
    for (const d of sharedDocs()) {
      expect(Object.hasOwn(DOCS, d.key), `document "${d.key}" has no line in outTables.ts`).toBe(true);
      docOut(d, d.get());
      docOut(d, d.empty());
    }
    expect([...undecided]).toEqual([]);
  });

  it('each message beside the clock', () => {
    const dir = join(__dirname, '.');
    const said = readdirSync(dir)
      .filter((f) => /\.ts$/.test(f) && !/test|fixture/.test(f))
      .flatMap((f) => [...readFileSync(join(dir, f), 'utf8').matchAll(/stringify\(\{\s*k: '(\w+)'|\{"k":"(\w+)"/g)].map((m) => m[1] ?? m[2]));
    expect(said.length).toBeGreaterThan(5);
    for (const k of said) expect(Object.hasOwn(CHANNELS, k), `message "${k}" has no line in outTables.ts`).toBe(true);
  });
});

describe('what nobody decided on goes to nobody', () => {
  it('a new slice, a new field, a new document, a new message', () => {
    open();
    const [slice] = gated([{ key: 'brandnew', deps: () => [], capture: () => 'x', apply: () => {} } as ViewSlice]);
    expect(slice.open!()).toBe(false);
    const [heat] = gated([{ key: 'heat', deps: () => [], capture: () => ({ radius: 2, brandnew: 'x' }), apply: () => {} } as ViewSlice]);
    expect(heat.capture()).toEqual({ radius: 2 });
    const doc = { key: 'brandnew', colls: [], get: () => ({ a: 1 }), set: () => {}, empty: () => ({}) };
    expect(docOut(doc, { a: 1 })).toEqual({});
    const marks = sharedDoc('marks')!;
    expect(docOut(marks, { pins: [{ id: 'p', text: 'typed', brandnew: 'x' }], strokes: [] })).toEqual({ pins: [{ id: 'p', text: 'typed' }], strokes: [] });
    expect(channelKnown('clock', '{"k":"brandnew","x":1}')).toBe(false);
    expect(channelKnown('clock', '{"k":"cam","e":1}')).toBe(true);
    expect(channelKnown('clock', '{"dg":1}')).toBe(true);
    expect([...undecided].sort()).toEqual(['brandnew', 'heat.brandnew', 'marks.pins[].brandnew', 'message brandnew']);
  });
});

describe('the World map', () => {
  const said = (key: string) => JSON.stringify(appSlices(() => null).find((s) => s.key === key)!.capture());
  const map = (from: unknown) => ({
    data: { kind: 'places', name: 'my file.csv', count: 1, rows: 1, skipped: 0, credit: null, columns: [{ name: 'Secret column' }], categories: [{ name: 'Secret kind', labels: ['Secret value'] }] } as never,
    from: from as never,
    charts: { ...useGlobeLayers.getState().charts, filters: [{ id: 'c0', of: [0] }, { id: 'n0', lo: 123.25, hi: 456.5 }] as never },
  });
  const before = useGlobeLayers.getState();
  afterEach(() => {
    useGlobeLayers.setState(before);
    Object.assign(globeView, { cam: null, state: null });
    useGlobeUnits.setState({ picked: null, follow: false, target: null });
  });

  it('a file of one\'s own: neither its name nor its columns nor what is picked in it, yes or no', () => {
    useGlobeLayers.setState({ ...map(null), countries: { ...before.countries, set: 'file' }, picked: ['Secret place'] });
    for (const yes of [false, true]) {
      if (yes) open();
      expect(said('globedata') + said('globe')).not.toMatch(/my file|Secret|123\.25|"of"/);
      expect(JSON.parse(said('globedata')).source).toBe('file');
    }
    expect([...undecided]).toEqual([]);
  });

  it('the recording\'s rows: with the yes to it, and never by their names', () => {
    useGlobeLayers.setState(map(useStore.getState().dataset));
    expect(JSON.parse(said('globedata'))).toEqual({ source: 'recording' });
    open();
    expect(said('globedata')).toContain('123.25');
    expect(said('globedata')).not.toMatch(/my file|Secret/);
  });

  it('the camera goes; the unit it goes along with is named with the yes to the data only', () => {
    Object.assign(globeView, { cam: { lat: 1, lon: 2, height: 3, range: 4, heading: 5, tilt: 0.5 }, state: { mode: 'chase', numbers: [100, 0, 0, 0, 0, 0, 0, 0] }, at: 0 });
    useGlobeUnits.setState({ picked: 0, follow: true });
    const name = useStore.getState().dataset!.personLabels[0];
    const out: string[] = [];
    const put = (j: string) => void out.push(j);
    globeLiveTick(1e6, 0, true, false, true, put);
    globeLiveTick(2e6, 0, true, true, true, put);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('"c":[1,2');
    expect(out[0]).not.toContain(name);
    expect(out[1]).toContain(name);
    // Something of one's own on the map, not shared: as if the map was closed.
    globeLiveTick(3e6, 0, true, true, false, put);
    globeLiveTick(4e6, 0, true, true, false, put);
    expect(out[2]).toBe('{"k":"globe","e":1}');
    expect(out.slice(2).join()).not.toContain('"c":');
    expect(out.every((j) => channelKnown('clock', j))).toBe(true);
  });

  it('the limits of a place tell where it is: with the yes to the recording on the map, or to showing where one looks', () => {
    useGlobeLayers.setState({ ...map(useStore.getState().dataset), lat: [47.25, 48.5], lon: [8.5, 9.75], ring: [8, 47, 9, 47, 9, 48] });
    expect(said('globe')).not.toMatch(/47|8\.5/);
    useGlobeYes.setState({ yes: ownOnMap() });
    expect(said('globe')).toContain('47.25');
    // Said of this recording: with another file on the map it is a new question.
    useGlobeLayers.setState(map(null));
    expect(said('globe')).not.toContain('47.25');
    useGlobeYes.setState({ yes: '' });
    useGlobeLayers.setState({ data: null, from: null, lat: null, lon: null, ring: null });
    expect(ownOnMap()).toBe('');
  });
});

describe('a document while its names are held back', () => {
  const book = () => useNotes.getState().book;
  function start() {
    const anchor = rowAnchor(useStore.getState().dataset!, 0);
    const note = { id: 'n1', title: anchorSubject(anchor), text: 'look here', tags: [], color: '#f5c542', author: 'me', created: 1, updated: 1, anchor };
    useNotes.setState({ book: { notes: [note] as never, docs: [] } });
    const sent: OutBatch[] = [];
    const sync = new SharedSync((b) => sent.push(b));
    sync.snapshot({}, true);
    const flush = () => {
      sync.tick();
      const out = sent.splice(0);
      for (const b of out) sync.remote(b.doc, b.id, b.ops);
      return JSON.stringify(out);
    };
    return { sync, flush };
  }

  it('a member types in the note: the words are new, the names are still the host\'s', () => {
    const { sync, flush } = start();
    expect(flush()).not.toMatch(/Player 0|Some match|Some folder/);
    const was = book().notes[0].anchor;
    sync.remote('notes', 'b1', [{ op: 'set', coll: 'notes', id: 'n1', fields: { text: 'look there' } }]);
    expect(book().notes[0].text).toBe('look there');
    expect(book().notes[0].anchor).toEqual(was);
    // Nothing of it is said again, and the session file has it whole.
    expect(flush()).toBe('[]');
    expect(JSON.stringify(sync.states().notes)).toContain('Some match');
    sync.close(false);
    expect(book().notes[0].anchor).toEqual(was);
  });

  it('the yes brings the names, and nothing said once is taken away again', () => {
    const { sync, flush } = start();
    flush();
    open();
    expect(flush()).toMatch(/Some match/);
    useStore.setState({ dataset: { ...data(), id: 'other' } as never });
    expect(flush()).toBe('[]');
    // What is new now waits for its own yes.
    useNotes.setState({ book: { ...book(), notes: [...book().notes, { ...book().notes[0], id: 'n2', text: 'typed' }] } });
    const out = flush();
    expect(out).toContain('typed');
    expect(out).not.toContain('Some match');
    sync.close(false);
  });

  it('a session file opened goes up without them, and the host keeps them', () => {
    const { sync, flush } = start();
    flush();
    const file = localStates();
    const up = statesOut(file);
    expect(JSON.stringify(up)).not.toMatch(/Player 0|Some match|Some folder/);
    expect(up['host-room']).toBeUndefined();
    useNotes.setState({ book: { notes: [], docs: [] } });
    flush();
    sync.expect(file);
    sync.snapshot(up, true);
    expect(JSON.stringify(book())).toContain('Some match');
    expect(flush()).not.toContain('Some match');
    sync.close(false);
  });
});

describe('the rules', () => {
  const c: Ctx = { data: false, laps: false, level: false, map: 'Town', place: false, key: 'k', lapsKey: '', has: (s) => s === 'Known' };
  it('names of data nobody can say which go only where the data on screen has them', () => {
    expect(outBy('names', ['Known'], c)).toBe(NO);
    expect(outBy('names', ['Known'], { ...c, data: true })).toEqual(['Known']);
    expect(outBy('names', ['Known', 'Another'], { ...c, data: true })).toBe(NO);
    expect(outBy('level', 'Other town', { ...c, level: true })).toBe(NO);
  });
  it('put back in: changed is changed, taken out is taken out, held back stays', () => {
    const own = [{ id: 'a', n: 'x', secret: 's' }, { id: 'b', secret: 't' }, { id: 'c', n: 'y' }];
    const held = [{ id: 'a', n: 'x' }, { id: 'c', n: 'y' }];
    expect(backIn([{ id: 'a', n: 'z' }], held, own)).toEqual([{ id: 'a', n: 'z', secret: 's' }, { id: 'b', secret: 't' }]);
  });
});
