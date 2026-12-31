/**
 * What a member has of their own - the areas kept for a map, the board, notes, dashboards, bookmarks - stays theirs
 * through a session, whichever way it ends, and never goes into it by loading the match.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { together, type Together, type Viewer } from './together.fixture';
import { synthRounds } from '../match/roundsSynth';
import type { Dataset } from '../state/types';

vi.mock('./identity', () => ({ identity: async () => null, identityHex: () => null, signChallenge: async () => ({ keyPub: new Uint8Array(), keySig: new Uint8Array() }), JOIN_CONTEXT: new Uint8Array() }));
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const match = (): Dataset => synthRounds('cs2', [{ name: 'A', rounds: [{ won: 1, reason: 'x', kills: [[0, 5]] as [number, number][] }] }]);
const RIDGE = 'some game|ridge';
const KEPT = `3dheat.areas.map.${RIDGE}`;
const area = (id: string, name: string) => ({ id, name, color: '#ffffff', op: 'include', visible: true, shape: { kind: 'cylinder', x: 1, z: 2, radius: 3, floor: 0, ceil: 4 } });
const BOARD = 'heat3d.tactics.autosave';
const NOTES = 'heat3d.notes.book';
const names = (v: Viewer) => v.volumes.useVolumeStore.getState().volumes.map((x) => x.name);
const kept = () => ((JSON.parse(localStorage.getItem(KEPT) ?? '{}') as { volumes?: { name: string }[] }).volumes ?? []).map((x) => x.name);

const board = () => (JSON.parse(localStorage.getItem(BOARD) ?? '{}') as { plan?: { title?: string } }).plan?.title;
const notes = () => ((JSON.parse(localStorage.getItem(NOTES) ?? '{}') as { book?: { docs?: { title: string }[] } }).book?.docs ?? []).map((x) => x.title);

let at: Map<string, string>;
let w: Together;
let host: Viewer;
let anna: Viewer;

beforeAll(async () => {
  at = new Map<string, string>([[KEPT, JSON.stringify({ volumes: [area('mine', 'Mine')] })]]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => at.get(k) ?? null, setItem: (k: string, v: string) => void at.set(k, v), removeItem: (k: string) => void at.delete(k) });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'], now: 1_800_000_000_000 });
  w = together({ delay: 40, jitter: 10, loss: 0 });
  host = await w.add('host', { host: true, data: match() });
  host.volumes.useVolumeStore.getState().add({ kind: 'cylinder', x: 1, z: 2, radius: 3, floor: 0, ceil: 4 }, 'Hill');
  await w.run(1500);
});
afterAll(() => {
  w.close();
  vi.useRealTimers();
});

describe('areas in a session', () => {
  it('a member who loads the match and its map takes nothing out of the session and puts nothing in', async () => {
    // This browser is Anna's from here on: what the host's page kept in it is gone.
    for (const k of ['3dheat.volumes.', BOARD, NOTES]) for (const x of [...at.keys()]) if (x.startsWith(k)) at.delete(x);
    anna = await w.add('Anna', { before: async (v) => {
      await v.notes.startNotes();
      v.notes.useNotes.getState().addDoc('Own note');
      v.plan.usePlanStore.getState().setTitle('Own plan');
      await vi.advanceTimersByTimeAsync(2000);
      expect([board(), notes()]).toEqual(['Own plan', ['Own note']]);
    } });
    await w.run(2000);
    expect(names(anna)).toEqual(['Hill']);
    anna.store.useStore.getState().setDataset(match());
    await w.run(1000);
    anna.volumes.useVolumeStore.getState().forMap(RIDGE);
    await w.run(2000);
    expect([names(host), names(anna)]).toEqual([['Hill'], ['Hill']]);
  });

  it('what the member keeps in this browser is as it was while they are in the session: closed in the middle of it, nothing is lost', async () => {
    host.plan.usePlanStore.getState().setTitle('The host’s plan');
    host.notes.useNotes.getState().addDoc('The host’s note');
    await w.run(3000);
    expect(anna.plan.usePlanStore.getState().plan.title).toBe('The host’s plan');
    // Written into the session, and for herself.
    anna.notes.useNotes.getState().addDoc('For all');
    anna.notes.useNotes.getState().updateDoc(anna.notes.useNotes.getState().addDoc('Only mine').id, { private: true });
    await w.run(3000);
    expect(host.notes.useNotes.getState().book.docs.map((x) => x.title).sort()).toEqual(['For all', 'The host’s note']);
    expect([kept(), board(), notes()]).toEqual([['Mine'], 'Own plan', ['Own note', 'Only mine']]);
  });

  it('and after it everything of theirs is back, with what they made for themselves in it', async () => {
    anna.client.session.leave();
    await w.run(3000);
    expect([kept(), board(), notes()]).toEqual([['Mine'], 'Own plan', ['Own note', 'Only mine']]);
    expect([names(anna), anna.plan.usePlanStore.getState().plan.title, anna.notes.useNotes.getState().book.docs.map((x) => x.title)]).toEqual([['Mine'], 'Own plan', ['Own note', 'Only mine']]);
    expect(names(host)).toEqual(['Hill']);
  });
});
