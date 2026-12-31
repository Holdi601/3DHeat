import { describe, expect, it } from 'vitest';
import { applyDocOps } from '../tactics/ops';
import { DASH_DOC } from '../dashboards/store';
import { SIGNS_DOC } from '../volumes/signs/store';
import { registerBuiltInDocs } from './docs';
import { DocRegistry, SharedSync, sharedDoc, toDocState, type OutBatch, type SharedDoc } from './shared';

/**
 * Titles and names typed by two people at once keep both edits, as a note's
 * text does: the documents that hold them say which fields merge.
 */
describe('typed titles merge in a session', () => {
  it('the dashboards, chart signs and tactics board name their typed fields', () => {
    registerBuiltInDocs();
    expect(sharedDoc(DASH_DOC)?.text).toEqual({ dashboards: ['name'], pages: ['name'], tiles: ['title', 'text'] });
    expect(sharedDoc(SIGNS_DOC)?.text).toEqual({ signs: ['title'] });
    const board = sharedDoc('tactics')?.text ?? {};
    for (const [coll, field] of [
      ['notes', 'text'],
      ['layers', 'name'],
      ['figures', 'label'],
      ['areas', 'label'],
    ])
      expect(board[coll]).toContain(field);
  });

  it("two typing in one tile's title at once end with both words", () => {
    const tiles = (sharedDoc(DASH_DOC) as SharedDoc).text!;
    const start = { dashboards: [], pages: [], tiles: [{ id: 't', pageId: 'p', title: 'Kills by map' }] };
    let server: object = start;
    const viewer = (send: (b: OutBatch) => void) => {
      let state: object = start;
      const reg = new DocRegistry();
      reg.register({ key: 'd', colls: ['dashboards', 'pages', 'tiles'], text: tiles, get: () => state, set: (s) => (state = s), empty: () => start });
      const sync = new SharedSync(send, () => {}, reg);
      return {
        sync,
        title: () => (state as typeof start).tiles[0].title,
        type: (f: (t: string) => string) => (state = { ...state, tiles: (state as typeof start).tiles.map((x) => ({ ...x, title: f(x.title) })) }),
      };
    };
    const inbox: OutBatch[] = [];
    const host = viewer((b) => inbox.push(b));
    const a = viewer((b) => inbox.push(b));
    const b = viewer((b) => inbox.push(b));
    const snap = { d: toDocState(server, ['dashboards', 'pages', 'tiles']) };
    host.sync.snapshot(snap, true);
    a.sync.snapshot(snap, false);
    b.sync.snapshot(snap, false);
    a.type((t) => t.replace('Kills', 'All kills'));
    b.type((t) => `${t} and mode`);
    a.sync.tick();
    b.sync.tick();
    for (let round = 0; round < 5 && inbox.length; round++) {
      for (const x of inbox.splice(0)) {
        server = applyDocOps(server, x.ops, ['dashboards', 'pages', 'tiles']);
        for (const v of [host, a, b]) v.sync.remote('d', x.id, x.ops);
      }
      for (const v of [host, a, b]) v.sync.tick();
    }
    for (const v of [host, a, b]) expect(v.title()).toBe('All kills by map and mode');
  });
});

/** A room of viewers and a server that numbers every batch; `reads`: what a viewer's store makes of an entity. */
function room(young?: SharedDoc['young']) {
  type State = { signs: Record<string, unknown>[] };
  let server: State = { signs: [{ id: 's', title: 'Kills', px: 1, bar: true, from: 'bar:byClass' }] };
  const inbox: OutBatch[] = [];
  const viewers: { sync: SharedSync }[] = [];
  const join = (host = false, reads: (e: Record<string, unknown>) => Record<string, unknown> | null = (e) => e) => {
    let state: State = { signs: [] };
    const reg = new DocRegistry();
    // As the signs' own: a new object each time it is read, and each entity read anew when it is set.
    const get = () => ({ signs: state.signs });
    const set = (s: object) => (state = { signs: (s as State).signs.map(reads).filter((x): x is Record<string, unknown> => !!x) });
    reg.register({ key: 'signs', colls: ['signs'], text: { signs: ['title'] }, young, get, set, empty: () => ({ signs: [] }) });
    const sync = new SharedSync((b) => inbox.push(b), () => {}, reg);
    sync.snapshot({ signs: toDocState(server, ['signs']) }, host);
    const v = { sync, get, set: (s: State) => (state = s) };
    viewers.push(v);
    return v;
  };
  const settle = () => {
    let sent = 0;
    for (const v of viewers) v.sync.tick();
    for (let round = 0; round < 20 && inbox.length; round++) {
      for (const x of inbox.splice(0)) {
        sent++;
        server = applyDocOps(server, x.ops, ['signs']) as State;
        for (const v of viewers) v.sync.remote('signs', x.id, x.ops);
      }
      for (const v of viewers) v.sync.tick();
    }
    return sent;
  };
  return { join, settle, inbox, server: () => server };
}

describe('members on different versions of 3DHeat', () => {
  const without = (keys: string[]) => (e: Record<string, unknown>) => Object.fromEntries(Object.entries(e).filter(([k]) => !keys.includes(k)));

  it('what this version does not know of a newer one stays in the session', () => {
    const w = room();
    const host = w.join(true);
    const older = w.join(false, without(['bar', 'from']));
    // It cannot read this one at all.
    const none = w.join(false, () => null);
    expect(w.settle()).toBe(0);
    host.set({ signs: [{ ...host.get().signs[0], px: 2 }] });
    expect(w.settle()).toBe(1);
    // Its own edits go out, only them.
    older.set({ signs: [{ ...older.get().signs[0], px: 3 }] });
    expect(w.settle()).toBe(1);
    expect(host.get().signs).toEqual([{ id: 's', title: 'Kills', px: 3, bar: true, from: 'bar:byClass' }]);
    expect(none.get().signs).toEqual([]);
  });

  it('an older one that says a new field is gone takes it from nobody, nor from who joins later', () => {
    const w = room({ signs: ['bar', 'from'] });
    const host = w.join(true);
    const a = w.join();
    // What 3DHeat 0.2 sends as soon as it sees the chart.
    w.inbox.push({ doc: 'signs', id: 'old1', ops: [{ op: 'set', coll: 'signs', id: 's', fields: { px: 5 }, unset: ['bar', 'from'] }] });
    // Its own batch, and the host's correction of the server's copy; no more.
    expect(w.settle()).toBe(2);
    const whole = { id: 's', title: 'Kills', px: 5, bar: true, from: 'bar:byClass' };
    for (const v of [host, a, w.join()]) expect(v.get().signs[0]).toMatchObject(whole);
    // Out of the bar by someone on this version: out for everyone.
    a.set({ signs: [without(['bar'])(a.get().signs[0])] });
    w.settle();
    for (const v of [host, a, w.join()]) expect(!!v.get().signs[0].bar).toBe(false);
    expect(w.settle()).toBe(0);
  });

  it('the chart signs say which fields are new', () => {
    expect(sharedDoc(SIGNS_DOC)?.young).toEqual({ signs: ['at', 'bar', 'from'] });
  });
});
