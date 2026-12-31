/**
 * The host's laps, shared and taken (`lapShare.ts`): the member's laps are the host's, one lap more sends one part
 * only, the room offers them only while they are the laps on screen, and what the session said of them before they came
 * (the reference, the hidden ones) holds. The session server is a map in memory.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LapTrace } from '../race/lap';
import { DEMO_CARS, syntheticLap } from '../race/synthetic';
import { useRaceStore } from '../state/raceStore';
import type { DataProgress } from './dataShare';
import { forgetLapShare, lapParts, lapsTag, loadPublishedLaps, PART_BYTES, publishedLaps, publishLaps } from './lapShare';
import { useLacks } from './lacks';
import { acceptMemberAsk, checkMemberRoom, declineHostAsk, hostRoom, LAPS_NEED, needName, publishRoom, resetMemberRoom, updateHostAsk, useHostAsk, useMemberRoom, useRoom, type RoomState } from './room';
import { useSessionStore } from './store';
import { appSlices } from './viewSlices';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const store = new Map<string, Uint8Array>();
let posts = 0;
let gets = 0;
const server = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.pathname === '/api/publish') {
    posts++;
    const b = new Uint8Array(await new Response(init!.body as BodyInit).arrayBuffer());
    store.set(sha(b), b);
    return new Response(JSON.stringify({ hash: sha(b), size: b.length }));
  }
  const b = store.get(url.pathname.slice(3));
  if (!b) return new Response(null, { status: 404 });
  if (init?.method === 'HEAD') return new Response(null);
  gets++;
  return new Response(b.slice());
};

/** Laps of any game: their channels are what they are. */
const lap = (id: string, k = 0, game = 'demo'): LapTrace => ({ ...syntheticLap(DEMO_CARS[k % DEMO_CARS.length], { offset: k / 10 }, id), game, track: 'A course' });
const race = () => useRaceStore.getState();
const settle = () => new Promise((r) => setTimeout(r, 30));

beforeEach(() => {
  store.clear();
  posts = gets = 0;
  vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
  vi.stubGlobal('fetch', vi.fn(server));
  useSessionStore.setState({ state: 'joined', role: 'host', info: null, members: [] });
  useHostAsk.setState({ ask: null, declined: new Set() });
  useLacks.setState({ by: {}, version: 0 });
  race().clearLaps();
  useRaceStore.setState({ referenceId: null, focusId: null, hidden: {}, carPacks: [] });
  forgetLapShare();
  resetMemberRoom();
});
afterEach(() => vi.unstubAllGlobals());

describe("the host's laps in a session", () => {
  it('are named by what they are, not by names a language or a car file changes', () => {
    const a = [lap('lap1'), lap('lap2', 1)];
    const tag = lapsTag(a);
    expect(tag).toMatch(/^[\w-]{1,40}$/);
    expect(lapsTag([lap('lap1'), lap('lap2', 1)])).toBe(tag);
    a[0].car.name = 'Named by a car file';
    expect(lapsTag(a)).toBe(tag);
    expect(lapsTag(a.slice(0, 1))).not.toBe(tag);
    expect(lapsTag([lap('lap1'), lap('lap3', 1)])).not.toBe(tag);
    expect(lapsTag([lap('lap1'), lap('lap2', 2)])).not.toBe(tag);
    expect(lapsTag([])).toBe('');
  });

  for (const game of ['forza', 'iracing', 'acc'])
    it(`${game}: a member gets them as the host has them, in as many files as they need`, async () => {
      const laps = [lap('lap1', 0, game), lap('lap2', 1, game), lap('lap7', 2, game)];
      race().addLaps(laps);
      expect(await publishLaps('A course')).toBe(true);
      const list = publishedLaps()!;
      expect(list.tag).toBe(lapsTag(laps));
      const channels = laps.map((l) => l.channels);
      race().clearLaps();
      race().addLaps([lap('lap1', 5), lap('mine', 6)]);
      const seen: DataProgress[] = [];
      await loadPublishedLaps(list.manifest, (p) => seen.push(p));
      expect(race().laps.map((l) => [l.id, l.game, l.track])).toEqual([['lap1', game, 'A course'], ['lap2', game, 'A course'], ['lap7', game, 'A course']]);
      expect(lapsTag(race().laps)).toBe(list.tag);
      race().laps.forEach((l, i) => expect(l.channels).toEqual(channels[i]));
      expect(race().analysis).not.toBeNull();
      expect(seen[seen.length - 1]).toMatchObject({ done: list.files, all: list.files, bytes: list.size });
    });

  it('go in parts, and one lap more sends the last part and the list only', async () => {
    const laps = Array.from({ length: 7 }, (_, i) => lap(`lap${i}`, i));
    const one = Object.keys(laps[0].channels).length * laps[0].count * 4;
    expect(lapParts(laps, one * 2).map((p) => p.length)).toEqual([2, 2, 2, 1]);
    expect(lapParts(laps, 1).length).toBe(7);
    expect(lapParts([])).toEqual([]);
    // Laps that fill more than a part each (as long recordings do).
    const big = (id: string, k: number): LapTrace => {
      const count = Math.ceil(PART_BYTES / 16);
      const ramp = (f: number) => new Float32Array(count).fill(f + k);
      const dist = new Float32Array(count).map((_, i) => i / 100);
      return { ...lap(id), count, seconds: 60, channels: { time: dist.slice(), distance: dist, x: dist.slice(), z: ramp(1) } };
    };
    useRaceStore.setState({ laps: [big('a', 1), big('b', 2)] });
    await publishLaps('x');
    expect(posts).toBe(3);
    const first = publishedLaps()!.manifest;
    useRaceStore.setState({ laps: [...race().laps, big('c', 3)] });
    await publishLaps('x');
    expect(posts).toBe(5);
    expect(publishedLaps()).toMatchObject({ files: 3 });
    expect(publishedLaps()!.manifest).not.toBe(first);
  });

  it('a file that is not what its list says changes nothing here', async () => {
    race().addLaps([lap('lap1')]);
    await publishLaps('x');
    const list = publishedLaps()!.manifest;
    const [hash, b] = [...store].find(([h]) => h !== list)!;
    const bad = b.slice();
    bad[40] ^= 1;
    store.set(hash, bad);
    race().clearLaps();
    race().addLaps([lap('mine', 3)]);
    await expect(loadPublishedLaps(list)).rejects.toThrow();
    expect(race().laps.map((l) => l.id)).toEqual(['mine']);
    // A list of something else (the host's match data) is no list of laps.
    const other = new TextEncoder().encode(JSON.stringify({ format: '3dheat-share', version: 1, kind: 'data', name: '', files: [{ path: 'a', hash, size: 1 }] }));
    store.set(sha(other), other);
    await expect(loadPublishedLaps(sha(other))).rejects.toThrow('manifest');
  });

  it('are a need of the room, offered only while the shared laps are those on screen, and never with a path', async () => {
    expect(hostRoom().needs).toEqual([]);
    race().addLaps([lap('lap1', 0, 'forza')]);
    const need = hostRoom().needs.find((n) => n.kind === 'laps')!;
    // Its name only once they are shared; the host's own screen has it.
    expect(need).toMatchObject({ id: LAPS_NEED, name: '', game: 'forza', units: 1, tag: lapsTag(race().laps) });
    expect(needName(need)).toBe('A course');
    expect(need.size).toBeGreaterThan(0);
    expect(hostRoom().offers).toEqual([]);
    await publishLaps(needName(need));
    expect(hostRoom().needs.find((n) => n.kind === 'laps')!.name).toBe('A course');
    expect(hostRoom().offers).toMatchObject([{ id: 'laps', kind: 'laps', need: LAPS_NEED, manifest: publishedLaps()!.manifest, size: publishedLaps()!.size, units: 1 }]);
    race().addLaps([lap('lap2', 1, 'forza')]);
    expect(hostRoom().offers).toEqual([]);
    race().removeLap('lap2');
    expect(hostRoom().offers).toHaveLength(1);
    // The session ends: nothing of it is shared in the next.
    forgetLapShare();
    expect(hostRoom().offers).toEqual([]);
  });

  it('the host is asked, a No holds for these laps, and other laps are a question again', () => {
    useSessionStore.setState({ members: [{ id: 2, name: 'Alice', role: 'viewer', muted: false, mutedUntil: 0, connected: true }] });
    useLacks.setState({ by: { 2: [LAPS_NEED] }, version: 1 });
    race().addLaps([lap('lap1')]);
    publishRoom();
    updateHostAsk();
    expect(useHostAsk.getState().ask).toMatchObject({ members: ['Alice'], needs: [{ kind: 'laps', units: 1 }] });
    declineHostAsk();
    updateHostAsk();
    expect(useHostAsk.getState().ask).toBeNull();
    race().addLaps([lap('lap2', 1)]);
    publishRoom();
    updateHostAsk();
    expect(useHostAsk.getState().ask?.needs[0]).toMatchObject({ kind: 'laps', units: 2 });
  });

  it('a member is asked once; the next laps of the host come by themselves, its own stay until then', async () => {
    // The host's side first: two shares.
    const room = async (laps: LapTrace[]): Promise<RoomState> => {
      useRaceStore.setState({ laps });
      await publishLaps('A course');
      return hostRoom();
    };
    const one = await room([lap('lap1')]);
    const two = await room([lap('lap1'), lap('lap2', 1)]);
    // The member, with a lap of its own that has the host's id.
    race().clearLaps();
    race().addLaps([lap('lap1', 8)]);
    useRoom.setState({ doc: one });
    await checkMemberRoom();
    await settle();
    expect(useMemberRoom.getState().status[LAPS_NEED]).toBe('offered');
    expect(useMemberRoom.getState().ask.map((o) => o.kind)).toEqual(['laps']);
    expect(gets).toBe(0);
    await acceptMemberAsk();
    await settle();
    expect(useMemberRoom.getState().status[LAPS_NEED]).toBe('have');
    expect(lapsTag(race().laps)).toBe(one.needs[0].tag);
    // Another lap loaded over them stays, under an id of its own.
    race().addLaps([lap('lap1', 9)]);
    expect(race().laps.map((l) => l.id)).toEqual(['lap1', 'lap1-2']);
    await checkMemberRoom();
    await settle();
    expect(race().laps).toHaveLength(2);
    // The host's next laps, and its first ones again: no question.
    for (const doc of [two, one]) {
      useRoom.setState({ doc });
      await checkMemberRoom();
      await settle();
      expect(useMemberRoom.getState().ask).toEqual([]);
      expect(lapsTag(race().laps)).toBe(doc.needs[0].tag);
    }
  });

  it('what the session said of the laps before they came holds, and a new reference is worked out', async () => {
    const slice = appSlices(() => null).find((s) => s.key === 'race')!;
    const laps = [lap('lap1'), lap('lap2', 1), lap('lap3', 2)];
    race().addLaps(laps);
    race().setReference('lap2');
    race().setFocus('lap3');
    race().toggleLap('lap1');
    race().patchReplay({ mode: 'anchor', anchorS: 200 });
    // The laps' ids go out once the laps are shared, the rest of the view before that too.
    expect(slice.capture()).toMatchObject({ mode: 'anchor', anchorS: 200 });
    for (const k of ['hidden', 'referenceId', 'focusId', 'selected']) expect(slice.capture()).not.toHaveProperty(k);
    const offsets = [...race().offsets];
    await publishLaps('A course');
    const v = slice.capture();
    // A member: the host's view first, the laps after.
    race().clearLaps();
    useRaceStore.setState({ replay: { ...race().replay, mode: 'start', anchorS: 0 } });
    slice.apply(v);
    await loadPublishedLaps(publishedLaps()!.manifest);
    expect(race()).toMatchObject({ referenceId: 'lap2', focusId: 'lap3', hidden: { lap1: true, lap2: false, lap3: false } });
    expect(race().analysis!.alignment.reference.id).toBe('lap2');
    expect([...race().offsets]).toEqual(offsets);
    // The host takes another reference: the member's analysis and clock offsets follow, in one change.
    slice.apply({ ...(v as object), referenceId: 'lap1' });
    expect(race().analysis!.alignment.reference.id).toBe('lap1');
    expect([...race().offsets]).not.toEqual(offsets);
  });
});
