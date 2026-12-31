/** What a view, the room or a live channel takes out of the host's recordings goes to the others once the host said Yes, or while they have the same. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { synthRounds } from '../match/roundsSynth';
import { liveTuning, useLive } from '../live/live';
import * as tileHeat from '../render/heatTiles/tileHeat';
import { useStore } from '../state/store';
import { noteDataFiles, useLoadedRefs } from './dataRefs';
import { forgetDataShare, publishLoadedData } from './dataShare';
import { answerOut, dataMayGo, dataNameOut, dataProof, forgetGoesOut, mayGoOut, nothingOut, outHeld, outWaiting, useGoesOut, useHostOpen } from './goesOut';
import { registerBuiltInDocs } from './docs';
import { useLacks } from './lacks';
import { clearLiveFeed, liveFeedTick, RELAY_MS } from './liveFeed';
import { sharedDoc } from './shared';
import { hostRoom, updateHostAsk, declineHostAsk, publishRoom, useHostAsk } from './room';
import { useSessionStore, type SessionMember } from './store';
import { appSlices } from './viewSlices';

const member = (id: number, role: 'host' | 'viewer' = 'viewer'): SessionMember => ({ id, name: `m${id}`, role, muted: false, mutedUntil: 0, connected: true });
const file = (name: string, of = name) => ({ file: new File([of], name), relativePath: `mine/${name}` });
/** Loads `files`, and waits until their contents were looked at. */
async function load(files: ReturnType<typeof file>[]): Promise<void> {
  const v = useLoadedRefs.getState().version;
  noteDataFiles(files.map((f) => f.file), files);
  await vi.waitUntil(() => useLoadedRefs.getState().version > v);
}
const hits = { kind: 'hits', key: 'hits|1', n: 3 } as const;

beforeEach(async () => {
  vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
  forgetDataShare();
  forgetGoesOut();
  useLacks.setState({ by: {}, version: 0 });
  useHostAsk.setState({ ask: null, declined: new Set() });
  useSessionStore.setState({ state: 'joined', role: 'host', me: 1, info: null, members: [member(1, 'host'), member(2)] });
  useStore.setState({ dataset: { ...synthRounds('cs2', [{ name: 'Final A-B', rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]), name: 'mine' } });
  await load([file('a.parquet')]);
});
afterEach(() => {
  useSessionStore.setState({ state: 'off', role: null, me: null, members: [] });
  useStore.setState({ dataset: null });
  noteDataFiles([]);
  vi.unstubAllGlobals();
});

describe('what goes out of a recording', () => {
  it('is nothing before the host said yes: no name in the room, no names in the view', async () => {
    expect(dataMayGo()).toBe(false);
    expect(dataNameOut()).toBe('');
    const room = JSON.stringify(hostRoom());
    for (const s of ['mine', 'a.parquet', 'Final']) expect(room).not.toContain(s);
    const slices = appSlices(() => null);
    const said = slices.filter((s) => !s.open || s.open() || s.rest).map((s) => JSON.stringify(s.capture() ?? null)).join();
    for (const s of ['mine', 'a.parquet', 'Final']) expect(said).not.toContain(s);
    // Outside of a session nothing is held back.
    useSessionStore.setState({ state: 'off' });
    expect(dataMayGo()).toBe(true);
  });

  it('is what the host said yes to, and nothing of what it loads later', async () => {
    vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => new Response(JSON.stringify({ hash: 'a'.repeat(64), size: (init?.body as Blob).size })));
    vi.spyOn(await import('./client').then((c) => c.session), 'dataset').mockImplementation((d) => useSessionStore.setState({ info: { dataset: { name: d.name, hash: d.hash, size: d.size, published: true } } as never }));
    expect(await publishLoadedData()).toBe(true);
    expect(dataMayGo()).toBe(true);
    expect(dataNameOut()).toBe('a.parquet');
    await load([file('a.parquet'), file('b.parquet')]);
    expect(dataMayGo()).toBe(false);
    expect(dataNameOut()).toBe('');
    vi.restoreAllMocks();
  });

  it('also goes while everyone has the same recordings, and stops when someone comes who has not', () => {
    useLacks.setState({ by: { 2: [dataProof(2)] }, version: 1 });
    expect(dataMayGo()).toBe(true);
    // Another member's own words are not this one's.
    useSessionStore.setState({ members: [member(1, 'host'), member(2), member(3)] });
    expect(dataMayGo()).toBe(false);
    useLacks.setState({ by: { 2: [dataProof(2)], 3: [dataProof(2)] }, version: 2 });
    expect(dataMayGo()).toBe(false);
    useLacks.setState({ by: { 2: [dataProof(2)], 3: [dataProof(3)] }, version: 3 });
    expect(dataMayGo()).toBe(true);
  });

  it('a file of the same name and size with something else in it is not the same', async () => {
    const mine = dataProof(2);
    await load([file('a.parquet', 'b.parquet')]);
    expect(dataProof(2)).not.toBe(mine);
  });

  it('a member says of its own data only what the host opened', () => {
    useSessionStore.setState({ role: 'viewer', me: 2 });
    expect(dataMayGo()).toBe(false);
    const need = hostRoom().needs.find((n) => n.kind === 'data')!.id;
    useHostOpen.setState({ data: need });
    expect(dataMayGo()).toBe(true);
  });
});

describe('hits, heat maps from files and a live match', () => {
  it('wait for the host: yes shows them, no keeps them, and it can be changed', () => {
    expect(mayGoOut(hits)).toBe(false);
    expect(outWaiting(useGoesOut.getState())).toEqual(hits);
    answerOut(hits.key, false);
    expect(mayGoOut(hits)).toBe(false);
    expect(outWaiting(useGoesOut.getState())).toBeNull();
    expect(outHeld(useGoesOut.getState())).toEqual([hits]);
    answerOut(hits.key, true);
    expect(mayGoOut(hits)).toBe(true);
    // Of other matches: asked anew.
    const more = { ...hits, key: 'hits|2', n: 4 };
    expect(mayGoOut(more)).toBe(false);
    expect(outWaiting(useGoesOut.getState())).toEqual(more);
    nothingOut('hits');
    expect(outWaiting(useGoesOut.getState())).toBeNull();
  });

  it('nobody here: nobody is asked, and nothing goes', () => {
    useSessionStore.setState({ members: [member(1, 'host')] });
    expect(mayGoOut(hits)).toBe(false);
    expect(outWaiting(useGoesOut.getState())).toBeNull();
  });

  it('"Don\'t share" for the matches holds for what is made of those too', async () => {
    const a = file('a.parquet');
    await load([a]);
    publishRoom();
    useLacks.setState({ by: { 2: [hostRoom().needs.find((n) => n.kind === 'data')!.id] }, version: 1 });
    updateHostAsk();
    expect(useHostAsk.getState().ask?.needs.map((n) => n.kind)).toEqual(['data']);
    declineHostAsk();
    expect(mayGoOut(hits, [a.file])).toBe(false);
    expect(outWaiting(useGoesOut.getState())).toBeNull();
    expect(outHeld(useGoesOut.getState())).toEqual([hits]);
    // Of others as well: a question.
    expect(mayGoOut({ ...hits, key: 'hits|3' }, [a.file, file('b.parquet').file])).toBe(false);
    expect(outWaiting(useGoesOut.getState())?.key).toBe('hits|3');
  });
});

describe('a live match the host watches', () => {
  const send = vi.fn();
  const tick = (now: number) => liveFeedTick(now, 'host', 1, 1, send, vi.fn());
  afterEach(() => {
    clearLiveFeed();
    useLive.setState({ watching: null, sessions: {}, fromHost: false });
  });
  it('is passed on once the host said yes', () => {
    const info = { id: 'S/1', game: 'Probe Game', adapter: 'probe', source: '', multiplayer: true, started: 1, hints: {}, meta: {}, geo: null, mapImage: false };
    useLive.setState({ watching: 'S/1', fromHost: false, sessions: { 'S/1': { info, received: 5, ended: false } } as never });
    for (let t = 0; t < 5000; t += 100) tick(t);
    expect(send).not.toHaveBeenCalled();
    expect(liveTuning.relayMs).toBe(0);
    expect(outWaiting(useGoesOut.getState())?.kind).toBe('live');
    answerOut('live|S/1', true);
    tick(5000);
    expect(liveTuning.relayMs).toBe(RELAY_MS);
    // And stopped again.
    answerOut('live|S/1', false);
    tick(5100);
    expect(liveTuning.relayMs).toBe(0);
  });
});

describe('a heat map straight from files', () => {
  it('names its tiles to the others once the host said yes', () => {
    registerBuiltInDocs();
    const doc = sharedDoc('heattiles')!;
    const f = new File(['x'], 'big.parquet');
    const spy = vi.spyOn(tileHeat, 'tilePickFiles').mockReturnValue([f]);
    tileHeat.useTileHeatShare.setState({ doc: { key: 'k'.repeat(16) } as never });
    expect(doc.get()).toEqual({});
    expect(outWaiting(useGoesOut.getState())).toMatchObject({ kind: 'tiles', n: 1 });
    answerOut(outWaiting(useGoesOut.getState())!.key, true);
    expect(doc.get()).toMatchObject({ key: 'k'.repeat(16) });
    spy.mockRestore();
    tileHeat.useTileHeatShare.setState({ doc: {} });
  });
});
