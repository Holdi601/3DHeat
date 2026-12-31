/**
 * A member and a model pack the host shares in part: the first share is asked about, a later share of the same pack
 * with more models (new data) loads by itself, and while the host has shared fewer models than the data needs, the
 * member tells the host it still lacks some. Nothing is fetched here: loading is stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRaceStore } from '../state/raceStore';
import { noteTaken, takenItems } from './sessionFiles';

const loaded: string[] = [];
/** What the server says the host shares; null: no answer. */
let stillShared: { manifest: string }[] | null = null;
/** Held by a test while a download runs. */
let gate: Promise<void> = Promise.resolve();
vi.mock('./assets', async (orig) => {
  const real = (await orig()) as object;
  return {
    ...real,
    inCache: async () => false,
    isHeld: async () => false,
    sharedNow: async () => stillShared,
    loadShared: async (it: { manifest: string; kind: string; game: string }) => {
      await gate;
      loaded.push(it.manifest);
      noteTaken(it.manifest, it, []);
      return 'pack';
    },
  };
});
vi.mock('../figures/modelpack', async (orig) => ({ ...((await orig()) as object), fetchModelPackIndex: async () => null }));

const { acceptMemberAsk, checkMemberRoom, needId, resetMemberRoom, useMemberRoom, useRoom } = await import('./room');
const { myLacks } = await import('./lacks');

const mp = needId('model-pack', 'wows');
/** A pass over the room, after any pass still running (one runs at a time: a second ask only repeats it). */
const settle = () => new Promise((r) => setTimeout(r, 20));
const check = async () => {
  await settle();
  await checkMemberRoom();
  await settle();
};
const room = (units: number, offer: { manifest: string; units: number } | null, kind: 'model-pack' | 'cars' | 'figure-pack' = 'model-pack') =>
  useRoom.setState({
    doc: {
      level: '',
      needs: [{ id: needId(kind, 'wows'), kind, name: 'wows', game: 'wows', size: 1000, units }],
      offers: offer ? [{ id: offer.manifest.slice(0, 4), need: needId(kind, 'wows'), kind, name: 'wows', game: 'wows', size: 900, files: 3, manifest: offer.manifest, units: offer.units, of: 1182 }] : [],
    },
  });

describe('a member and a model pack shared in part', () => {
  beforeEach(() => {
    loaded.length = 0;
    resetMemberRoom();
  });

  it('asks once, then takes more models by itself, and says what it still lacks', async () => {
    // Not shared yet: lacked, nothing asked.
    room(2, null);
    await check();
    expect(useMemberRoom.getState().status[mp]).toBe('missing');
    expect(myLacks()).toBe(mp);
    // Shared, one of the two models: the member is asked.
    room(2, { manifest: 'a'.repeat(64), units: 1 });
    await check();
    expect(useMemberRoom.getState().ask.map((o) => o.manifest)).toEqual(['a'.repeat(64)]);
    await acceptMemberAsk();
    expect(loaded).toEqual(['a'.repeat(64)]);
    await check();
    // Here, but one model short: drawn with what came, and still lacked so the host is asked to share the rest.
    expect(useMemberRoom.getState().status[mp]).toBe('have');
    expect(myLacks()).toBe(mp);
    // The host shares both: loaded without a question (only the new files are fetched), nothing lacked.
    room(2, { manifest: 'b'.repeat(64), units: 2 });
    await check();
    expect(loaded).toEqual(['a'.repeat(64), 'b'.repeat(64)]);
    expect(useMemberRoom.getState().ask).toEqual([]);
    expect(myLacks()).toBe('');
  });

  for (const kind of ['cars', 'figure-pack'] as const) {
    it(`${kind}: asked once, more of them come by themselves, lacked until all are here`, async () => {
      const id = needId(kind, 'wows');
      room(2, { manifest: 'e'.repeat(64), units: 1 }, kind);
      await check();
      expect(useMemberRoom.getState().ask.map((o) => o.kind)).toEqual([kind]);
      await acceptMemberAsk();
      await check();
      expect(useMemberRoom.getState().status[id]).toBe('have');
      expect(myLacks()).toBe(id);
      room(2, { manifest: 'f'.repeat(64), units: 2 }, kind);
      await check();
      expect(loaded).toEqual(['e'.repeat(64), 'f'.repeat(64)]);
      expect(useMemberRoom.getState().ask).toEqual([]);
      expect(myLacks()).toBe('');
    });
  }

  it("cars: a member with the game's own car file is asked for nothing", async () => {
    useRaceStore.setState({ carPacks: [{ game: 'wows', source: '', cars: [], data: new ArrayBuffer(0) }] });
    room(1, { manifest: 'e'.repeat(64), units: 1 }, 'cars');
    await check();
    expect(useMemberRoom.getState().ask).toEqual([]);
    expect(myLacks()).toBe('');
    useRaceStore.setState({ carPacks: [] });
  });

  it('what the host stopped sharing goes at once and is said; no answer from the server takes nothing', async () => {
    const [a, b] = ['a'.repeat(64), 'b'.repeat(64)];
    room(1, { manifest: a, units: 1 });
    await check();
    await acceptMemberAsk();
    await check();
    // Another map on the host's screen: not on offer now, but still shared.
    room(1, null);
    stillShared = [{ manifest: a }];
    await check();
    expect([takenItems().length, useMemberRoom.getState().stopped]).toEqual([1, false]);
    stillShared = null;
    await check();
    expect(takenItems()).toHaveLength(1);
    // Shared anew with more of its models: the old one goes when the new one is here, and nothing is said.
    room(2, { manifest: b, units: 2 });
    stillShared = [{ manifest: b }];
    await check();
    expect(takenItems().map((i) => i.manifest)).toEqual([b]);
    expect(useMemberRoom.getState().stopped).toBe(false);
    // Stopped.
    room(2, null);
    stillShared = [];
    await check();
    expect(takenItems()).toEqual([]);
    expect(useMemberRoom.getState()).toMatchObject({ stopped: true, status: { [mp]: 'missing' } });
    expect(myLacks()).toBe(mp);
    // Shared again: asked again? No: taken before, so it comes by itself, and the line goes.
    room(2, { manifest: b, units: 2 });
    stillShared = [{ manifest: b }];
    await check();
    expect(takenItems()).toHaveLength(1);
    expect(useMemberRoom.getState().stopped).toBe(false);
    // The session ends: nothing of the host's is left.
    resetMemberRoom();
    await settle();
    expect(takenItems()).toEqual([]);
  });

  it('a member who said No is not loaded for', async () => {
    room(1, { manifest: 'c'.repeat(64), units: 1 });
    await check();
    useMemberRoom.setState({ ask: [], declined: new Set(['c'.repeat(64)]) });
    room(2, { manifest: 'd'.repeat(64), units: 2 });
    await check();
    expect(loaded).toEqual([]);
    expect(useMemberRoom.getState().ask.map((o) => o.manifest)).toEqual(['d'.repeat(64)]);
  });

  it('what the host shares after the Yes is a question of its own (its items come one after the other)', async () => {
    const cat = needId('catalog', 'wows');
    const pack = { id: 'p', need: mp, kind: 'model-pack' as const, name: 'wows', game: 'wows', size: 900, files: 3, manifest: 'f'.repeat(64) };
    const list = { id: 'c', need: cat, kind: 'catalog' as const, name: 'wows', game: 'wows', size: 10, files: 1, manifest: 'e'.repeat(64) };
    const needs = [
      { id: cat, kind: 'catalog' as const, name: 'wows', game: 'wows', size: 10 },
      { id: mp, kind: 'model-pack' as const, name: 'wows', game: 'wows', size: 900 },
    ];
    useRoom.setState({ doc: { level: '', needs, offers: [list] } });
    await check();
    expect(useMemberRoom.getState().ask.map((o) => o.kind)).toEqual(['catalog']);
    await acceptMemberAsk();
    useRoom.setState({ doc: { level: '', needs, offers: [list, pack] } });
    await check();
    expect(useMemberRoom.getState().ask.map((o) => o.kind)).toEqual(['model-pack']);
    expect(loaded).toEqual(['e'.repeat(64)]);
  });

  it('a check while the accepted items download asks for none of them again', async () => {
    const cat = needId('catalog', 'wows');
    const needs = [
      { id: cat, kind: 'catalog' as const, name: 'wows', game: 'wows', size: 10 },
      { id: mp, kind: 'model-pack' as const, name: 'wows', game: 'wows', size: 900 },
    ];
    const offers = [
      { id: 'c', need: cat, kind: 'catalog' as const, name: 'wows', game: 'wows', size: 10, files: 1, manifest: '1'.repeat(64) },
      { id: 'p', need: mp, kind: 'model-pack' as const, name: 'wows', game: 'wows', size: 900, files: 3, manifest: '2'.repeat(64) },
    ];
    useRoom.setState({ doc: { level: '', needs, offers } });
    await check();
    expect(useMemberRoom.getState().ask).toHaveLength(2);
    let open = () => {};
    gate = new Promise((r) => (open = r));
    const done = acceptMemberAsk();
    // A map that loads, or a change of the room, checks again meanwhile.
    await check();
    expect(useMemberRoom.getState().ask).toEqual([]);
    expect(useMemberRoom.getState().status).toMatchObject({ [cat]: 'loading', [mp]: 'loading' });
    open();
    await done;
    await check();
    expect(loaded).toEqual(['1'.repeat(64), '2'.repeat(64)]);
    expect(useMemberRoom.getState().status).toMatchObject({ [cat]: 'have', [mp]: 'have' });
  });
});

describe('a member and the host’s data', () => {
  it('has it, whether the host names the matches’ files or, a version before 2026-12-31, the whole pick', async () => {
    const { noteDataFiles } = await import('./dataRefs');
    const { dataNeedId } = await import('./room');
    const f = (name: string) => ({ file: new File([name], name), relativePath: `m/${name}` });
    const table = f('a.parquet');
    const whole = [table, f('a.match.json'), f('a.messages.parquet')];
    noteDataFiles([table.file], whole);
    for (const p of [whole, whole.slice(0, 2)]) {
      const id = dataNeedId(p);
      useRoom.setState({ doc: { level: '', needs: [{ id, kind: 'data', name: 'm', game: '', size: 1, files: p.length }], offers: [] } });
      await check();
      expect(useMemberRoom.getState().status[id]).toBe('have');
    }
    noteDataFiles([]);
  });
});
