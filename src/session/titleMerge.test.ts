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
