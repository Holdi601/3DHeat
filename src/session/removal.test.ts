import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { synthRounds } from '../match/roundsSynth';
import { noteOrigin } from '../state/dataOrigin';
import { useStore } from '../state/store';
import '../dashboards/store';
import '../volumes/signs/store';
import { registerBuiltInDocs } from './docs';
import { forgetDataShare } from './dataShare';
import { registerRoomDoc } from './room';
import { sharedDoc, SharedSync, type OutBatch } from './shared';
import { useSessionStore, type SessionMember } from './store';

const member = (id: number, role: 'host' | 'viewer' = 'viewer'): SessionMember => ({ id, name: `m${id}`, role, muted: false, mutedUntil: 0, connected: true });
const base = synthRounds('cs2', [{ name: 'Some match', rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]);
beforeEach(() => {
  vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
  forgetDataShare(); registerBuiltInDocs(); registerRoomDoc();
  useSessionStore.setState({ state: 'joined', role: 'host', me: 1, info: null, members: [member(1, 'host'), member(2)] });
  const d = { ...base, personLabels: base.personLabels.map((_, i) => `Player ${i}`) };
  useStore.setState({ dataset: d });
  noteOrigin(d, { kind: 'made' });
});
afterEach(() => { useSessionStore.setState({ state: 'off', role: null, me: null, members: [] }); useStore.setState({ dataset: null }); vi.unstubAllGlobals(); });

function start(key: string, state: object) {
  const d = sharedDoc(key)!;
  d.set({ ...d.empty(), ...state });
  const sent: OutBatch[] = [];
  const sync = new SharedSync((b) => sent.push(b));
  sync.snapshot({}, true);
  const flush = () => { sync.tick(); const out = sent.splice(0); for (const b of out) sync.remote(b.doc, b.id, b.ops); return JSON.stringify(out); };
  flush();
  return { d, sync, flush };
}

describe('with the Yes given, what a member takes out stays out at the host', () => {
  it('a page filter of a dashboard', () => {
    const f = (id: string, v: string) => ({ id, field: 'player', op: 'in', values: [v] });
    const { d, sync, flush } = start('dashboards', { dashboards: [{ id: 'd', name: 'D', filters: [], measures: [] }], pages: [{ id: 'p', dashId: 'd', name: 'P', order: 0, filters: [f('f1', 'Player 0'), f('f2', 'Player 1')] }], tiles: [] });
    expect(JSON.stringify(d.get())).toContain('f1');
    sync.remote('dashboards', 'b1', [{ op: 'set', coll: 'pages', id: 'p', fields: { filters: [f('f2', 'Player 1')] } }]);
    expect(JSON.stringify(d.get())).not.toContain('f1');
    expect(flush()).toBe('[]');
    sync.remote('dashboards', 'b2', [{ op: 'set', coll: 'pages', id: 'p', fields: { filters: [] } }]);
    expect(JSON.stringify(d.get())).not.toContain('f2');
    expect(flush()).toBe('[]');
    sync.close(false);
  });
  it('what a tile splits by', () => {
    const { d, sync, flush } = start('dashboards', { dashboards: [{ id: 'd', name: 'D', filters: [], measures: [] }], pages: [{ id: 'p', dashId: 'd', name: 'P', order: 0, filters: [] }], tiles: [{ id: 't', pageId: 'p', kind: 'bar', x: 0, y: 0, w: 4, h: 4, axis: ['player'], legend: 'team', values: [{ agg: 'count' }], filters: [] }] });
    expect(JSON.stringify(d.get())).toContain('legend');
    sync.remote('dashboards', 'b1', [{ op: 'set', coll: 'tiles', id: 't', fields: {}, unset: ['legend'] }]);
    expect(JSON.stringify(d.get())).not.toContain('legend');
    expect(flush()).toBe('[]');
    sync.close(false);
  });
  it('and what the host takes out goes at a member too', () => {
    useSessionStore.setState({ role: 'viewer', me: 2 });
    const d = sharedDoc('dashboards')!;
    d.set(d.empty());
    const sent: OutBatch[] = [];
    const sync = new SharedSync((b) => sent.push(b));
    const f = { id: 'f1', field: 'player', op: 'in', values: ['Player 0'] };
    sync.snapshot({ dashboards: { meta: {}, colls: { dashboards: [{ id: 'd', name: 'D', filters: [], measures: [] }], pages: [{ id: 'p', dashId: 'd', name: 'P', order: 0, filters: [f] }], tiles: [] } } } as never, false);
    expect(JSON.stringify(d.get())).toContain('f1');
    sync.remote('dashboards', 'b1', [{ op: 'set', coll: 'pages', id: 'p', fields: { filters: [] } }]);
    expect(JSON.stringify(d.get())).not.toContain('f1');
    sync.tick();
    expect(sent).toEqual([]);
    sync.close(false);
  });
});

describe('what is held back until the Yes is not lost at the host', () => {
  const f = (id: string, v: string) => ({ id, field: 'player', op: 'in', values: [v] });
  const page = (filters: unknown[], name = 'P') => ({ id: 'p', dashId: 'd', name, order: 0, filters });
  const book = (filters: unknown[]) => ({ dashboards: [{ id: 'd', name: 'D', filters: [], measures: [] }], pages: [page(filters)], tiles: [] });
  /** Shut: the page is out without its filter; the filter only here. */
  function heldBack(filters: unknown[]) {
    useStore.setState({ dataset: { ...useStore.getState().dataset! } });
    const d = sharedDoc('dashboards')!;
    d.set({ ...d.empty(), ...book(filters) });
    const sent: OutBatch[] = [];
    let big = 0;
    const sync = new SharedSync((b) => sent.push(b), (n) => (big += n));
    sync.snapshot({}, true);
    sync.tick();
    const first = sent.splice(0);
    expect(JSON.stringify(first)).toContain('"p"');
    expect(JSON.stringify(first)).not.toContain('Player 0');
    for (const b of first) sync.remote(b.doc, b.id, b.ops);
    expect(JSON.stringify(d.get())).toContain('Player 0');
    return { d, sync, sent, big: () => big };
  }
  const yes = () => noteOrigin(useStore.getState().dataset!, { kind: 'made' });

  it('when the server refuses the batch that has it', () => {
    const { d, sync, sent } = heldBack([f('f1', 'Player 0')]);
    yes();
    sync.tick();
    const [b] = sent.splice(0);
    expect(JSON.stringify(b)).toContain('Player 0');
    sync.refused(b.id);
    expect(JSON.stringify(d.get())).toContain('Player 0');
    // Nor by the next change of somebody else.
    sync.remote('dashboards', 'm1', [{ op: 'set', coll: 'pages', id: 'p', fields: { name: 'Q' } }]);
    expect(JSON.stringify(d.get())).toContain('Player 0');
    expect(JSON.stringify(d.get())).toContain('"Q"');
    // Not sent over and over either.
    sync.tick();
    expect(sent).toEqual([]);
    sync.close(false);
  });

  it('when it is too big for a message', () => {
    const { d, sync, sent, big } = heldBack(Array.from({ length: 200 }, (_, i) => ({ ...f(`f${i}`, 'Player 0'), values: Array.from({ length: 40 }, () => 'Player 0') })));
    yes();
    sync.tick();
    expect(big()).toBe(1);
    expect(sent.splice(0)).toEqual([]);
    sync.remote('dashboards', 'm1', [{ op: 'set', coll: 'pages', id: 'p', fields: { name: 'Q' } }]);
    expect(JSON.stringify(d.get())).toContain('Player 0');
    expect(JSON.stringify(d.get())).toContain('"Q"');
    sync.tick();
    expect(big()).toBe(1);
    sync.close(false);
  });

  it('while a change refused after the Yes falls away', () => {
    const { d, sync, sent } = heldBack([f('f1', 'Player 0')]);
    yes();
    sync.tick();
    for (const b of sent.splice(0)) sync.remote(b.doc, b.id, b.ops);
    d.set({ ...d.get(), pages: [page([f('f1', 'Player 1')], 'R')] } as never);
    sync.tick();
    const [b] = sent.splice(0);
    sync.refused(b.id);
    const pages = JSON.stringify((d.get() as unknown as { pages: unknown }).pages);
    expect(pages).toContain('Player 0');
    expect(pages).not.toContain('Player 1');
    expect(pages).not.toContain('"R"');
    sync.close(false);
  });
});
