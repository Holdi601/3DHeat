/**
 * A member and a model pack the host shares in part: the first share is asked about, a later share of the same pack
 * with more models (new data) loads by itself, and while the host has shared fewer models than the data needs, the
 * member tells the host it still lacks some. Nothing is fetched here: loading is stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loaded: string[] = [];
vi.mock('./assets', async (orig) => {
  const real = (await orig()) as object;
  return {
    ...real,
    inCache: async () => false,
    loadShared: async (it: { manifest: string }) => {
      loaded.push(it.manifest);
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
const room = (units: number, offer: { manifest: string; units: number } | null) =>
  useRoom.setState({
    doc: {
      level: '',
      needs: [{ id: mp, kind: 'model-pack', name: 'wows', game: 'wows', size: 1000, units }],
      offers: offer ? [{ id: offer.manifest.slice(0, 4), need: mp, kind: 'model-pack', name: 'wows', game: 'wows', size: 900, files: 3, manifest: offer.manifest, units: offer.units, of: 1182 }] : [],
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

  it('a member who said No is not loaded for', async () => {
    room(1, { manifest: 'c'.repeat(64), units: 1 });
    await check();
    useMemberRoom.setState({ ask: [], declined: new Set(['c'.repeat(64)]) });
    room(2, { manifest: 'd'.repeat(64), units: 2 });
    await check();
    expect(loaded).toEqual([]);
    expect(useMemberRoom.getState().ask.map((o) => o.manifest)).toEqual(['d'.repeat(64)]);
  });
});
