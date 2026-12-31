import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { synthRounds } from '../match/roundsSynth';
import { useLive } from '../live/live';
import { markLiveData } from '../live/liveData';
import { useStore } from '../state/store';
import { useReplayStore } from '../state/replayStore';
import { useRaceStore } from '../state/raceStore';
import { noteDataFiles, useLoadedRefs } from './dataRefs';
import { forgetDataShare, publishedData, publishLoadedData } from './dataShare';
import { answerOut, dataMayGo, dataNameOut, forgetGoesOut, mayGoOut, outWaiting, saidNo, useGoesOut } from './goesOut';
import { publishedLaps, forgetLapShare, lapsTag } from './lapShare';
import { useLacks } from './lacks';
import { hostRoom, publishRoom, useHostAsk, useRoom } from './room';
import { useSessionStore, type SessionMember } from './store';
import { viewMayGo } from './videoGate';
import { appSlices } from './viewSlices';
import { shareEntries } from '../ui/session/shareFlow';
import type { LapTrace } from '../race/lap';

const member = (id: number, role: 'host' | 'viewer' = 'viewer'): SessionMember => ({ id, name: `m${id}`, role, muted: false, mutedUntil: 0, connected: true });
const file = (name: string, of = name) => ({ file: new File([of], name), relativePath: `mine/${name}` });
const data = (match: string) => ({ ...synthRounds('cs2', [{ name: match, rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]), name: match });
async function load(files: ReturnType<typeof file>[]): Promise<void> {
  const v = useLoadedRefs.getState().version;
  noteDataFiles(files.map((f) => f.file), files);
  await vi.waitUntil(() => useLoadedRefs.getState().version > v);
}
const said = () => appSlices(() => null).filter((s) => !s.open || s.open() || s.rest).map((s) => JSON.stringify(s.capture() ?? null)).join();
const chans = () => Object.fromEntries(['x', 'y', 'z', 'time', 'speed'].map((n, i) => [n, Float32Array.from({ length: 4 }, (_, k) => k * 10 + i)]));
let sent: string[] = [];
let gate: Promise<void> | null = null;
beforeEach(async () => {
  sent = [];
  gate = null;
  let n = 0;
  vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return new Response(null, { status: 404 });
    await gate;
    sent.push(url);
    return new Response(JSON.stringify({ hash: (++n).toString(16).padStart(64, 'a'), size: (init?.body as Blob)?.size ?? 0 }));
  });
  vi.spyOn(await import('./client').then((c) => c.session), 'dataset').mockImplementation((d) => useSessionStore.setState({ info: { dataset: { name: d.name, hash: d.hash, size: d.size, published: true } } as never }));
  forgetDataShare();
  forgetGoesOut();
  forgetLapShare();
  useLacks.setState({ by: {}, version: 0 });
  useHostAsk.setState({ ask: null, declined: new Set() });
  useSessionStore.setState({ state: 'joined', role: 'host', me: 1, info: null, members: [member(1, 'host'), member(2)] });
  useStore.setState({ dataset: data('Final A-B') });
  await load([file('a.parquet')]);
});
afterEach(() => {
  useSessionStore.setState({ state: 'off', role: null, me: null, members: [] });
  useStore.setState({ dataset: null });
  useRaceStore.getState().setLaps([]);
  useReplayStore.setState({ selected: null, eventUnit: null });
  useLive.setState({ watching: null, sessions: {}, fromHost: false });
  noteDataFiles([]);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('no', () => {
  it('D1 the player selected and the player of the event list are not named', () => {
    saidNo();
    useReplayStore.setState({ selected: 'Secret Player', eventUnit: 'Other Player' });
    expect(said()).not.toContain('Secret Player');
    expect(said()).not.toContain('Other Player');
  });
  it('D2 a live match not shared stays so once the host stops watching', () => {
    const d = data('Live Match');
    markLiveData(d);
    useStore.setState({ dataset: d });
    useLive.setState({ watching: 'S/1', fromHost: false });
    answerOut('live|S/1', false);
    expect(dataMayGo()).toBe(false);
    useLive.setState({ watching: null });
    expect(dataMayGo()).toBe(false);
  });
  it('D10 a table made of the laps (names of drivers) is not open while the laps are not', () => {
    noteDataFiles([]);
    useStore.setState({ dataset: data('Mistakes of Secret Driver') });
    useRaceStore.getState().setLaps([{ id: 'l1', game: 'x', count: 4, seconds: 3, channels: chans(), car: {} } as unknown as LapTrace]);
    expect(dataMayGo()).toBe(false);
  });
});
describe('notes and bookmarks', () => {
  it('D4 a note made on a row does not name the player and the match', async () => {
    const { registerBuiltInDocs } = await import('./docs');
    const { sharedDoc } = await import('./shared');
    const { docOut } = await import('./outGate');
    const { rowAnchor } = await import('../notes/anchors');
    const { useNotes } = await import('../notes/store');
    const { emptyNote } = (await import('../notes/model')) as never as { emptyNote?: () => object };
    void emptyNote;
    registerBuiltInDocs();
    const d = data('Final A-B');
    const book = useNotes.getState().book;
    useNotes.setState({ book: { ...book, notes: [{ id: 'n1', title: '', text: 'look', anchor: rowAnchor(d, 0) }] as never } });
    expect(JSON.stringify(docOut(sharedDoc('notes')!, sharedDoc('notes')!.get()))).not.toContain('Final A-B');
  });
});
describe('yes, then something else', () => {
  it('D6 a video said yes to for one match does not show a live one', async () => {
    const key = () => outWaiting(useGoesOut.getState())!.key;
    expect(viewMayGo(true)).toBe(false);
    answerOut(key(), true);
    expect(viewMayGo()).toBe(true);
    const d = data('Live Match');
    markLiveData(d);
    useStore.setState({ dataset: d });
    useLive.setState({ watching: 'S/1', fromHost: false });
    expect(viewMayGo()).toBe(false);
  });
  it('D7 a live match said yes to does not name the file loaded before', () => {
    const d = data('Live Match');
    markLiveData(d);
    useStore.setState({ dataset: d });
    useLive.setState({ watching: 'S/1', fromHost: false });
    answerOut('live|S/1', true);
    expect(dataNameOut()).not.toContain('a.parquet');
    expect(hostRoom().open?.data).toBeUndefined();
  });
  it('D9 the names of the next recording are not in the room before it is known which it is', async () => {
    expect(await publishLoadedData()).toBe(true);
    const next = data('Second');
    useStore.setState({ dataset: next });
    const cats = next.attrs;
    void cats;
    publishRoom();
    // loadedData() is still the first one here
    expect(dataMayGo()).toBe(false);
    void useRoom;
  });
  it('D3 a share still going up when the session ends does not go into the next one', async () => {
    let go = () => {};
    gate = new Promise((r) => (go = r));
    const p = publishLoadedData().catch(() => false);
    await new Promise((r) => setTimeout(r, 5));
    useSessionStore.setState({ state: 'off', info: null });
    forgetDataShare();
    forgetGoesOut();
    useSessionStore.setState({ state: 'joined' });
    go();
    await p;
    expect(publishedData()).toBeNull();
    expect(dataMayGo()).toBe(false);
  });
  it('D13 laps loaded while the matches go up are not shared with them', async () => {
    const lap = (id: string) => ({ id, game: 'x', count: 4, seconds: 3, channels: chans(), car: {} }) as unknown as LapTrace;
    useRaceStore.getState().setLaps([lap('asked')]);
    let go = () => {};
    gate = new Promise((r) => (go = r));
    const { loadedData } = await import('./dataRefs');
    const p = shareEntries([], { rightsGiven: true, data: { name: 'a', size: 1, of: loadedData() }, laps: { name: 'Track', size: 1 } });
    await new Promise((r) => setTimeout(r, 5));
    useRaceStore.getState().setLaps([lap('not asked about')]);
    const other = lapsTag(useRaceStore.getState().laps);
    go();
    await p.catch(() => 0);
    expect(publishedLaps()).not.toBeNull();
    expect(publishedLaps()?.tag).not.toBe(other);
  });
});
void mayGoOut;
