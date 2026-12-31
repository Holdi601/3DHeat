import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { synthRounds } from '../match/roundsSynth';
import { anchorSubject, dataKey, rowAnchor } from '../notes/anchors';
import { useNotes } from '../notes/store';
import { noteOrigin } from '../state/dataOrigin';
import { useStore } from '../state/store';
import { registerBuiltInDocs } from './docs';
import { forgetDataShare } from './dataShare';
import { registerRoomDoc } from './room';
import { SharedSync, type OutBatch } from './shared';
import { useSessionStore, type SessionMember } from './store';

const member = (id: number, role: 'host' | 'viewer' = 'viewer'): SessionMember => ({ id, name: `m${id}`, role, muted: false, mutedUntil: 0, connected: true });
const secret = (who: string) => {
  const b = synthRounds('cs2', [{ name: `Match of ${who}`, rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]);
  return { ...b, name: `Folder ${who}`, personLabels: b.personLabels.map((_, i) => `${who} ${i}`) };
};
const jpg = 'data:image/jpeg;base64,U0VDUkVU';
beforeEach(() => {
  vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
  forgetDataShare(); registerBuiltInDocs(); registerRoomDoc();
  useSessionStore.setState({ state: 'joined', role: 'host', me: 1, info: null, members: [member(1, 'host'), member(2)] });
});
afterEach(() => { useSessionStore.setState({ state: 'off', role: null, me: null, members: [] }); useStore.setState({ dataset: null }); useNotes.setState({ book: { notes: [], docs: [] } }); vi.unstubAllGlobals(); });

function start() {
  const a = secret('ANNA');
  useStore.setState({ dataset: a });
  const view = { on: `${dataKey(a)}||`, filters: [{ by: 'person', column: 'player', values: ['ANNA 0'] }], hiddenTeams: [], session: null };
  useNotes.getState().addNote({ title: 'typed', text: 'typed', tags: [], color: '#f5c542', anchor: rowAnchor(a, 0), shot: jpg, view } as never);
  const id = useNotes.getState().book.notes[0].id;
  useNotes.setState((s) => ({ book: { ...s.book, docs: [{ id: 'd1', title: 'doc', body: '', author: 'me', created: 1, updated: 1, blocks: { i: { id: 'i', type: 'image', src: jpg, caption: 'typed', on: `${dataKey(a)}||` } } }] as never } }));
  const sent: OutBatch[] = [];
  const sync = new SharedSync((b) => sent.push(b));
  sync.snapshot({}, true);
  const all: string[] = [];
  const flush = () => { for (let k = 0; k < 4; k++) { sync.tick(); const out = sent.splice(0); for (const b of out) sync.remote(b.doc, b.id, b.ops); all.push(JSON.stringify(out)); } return all.join(); };
  expect(flush()).not.toMatch(/ANNA|U0VDUkVU/);
  return { id, sync, flush };
}

describe('a member cannot open what the host holds back', () => {
  it('by saying the picture was made of nothing', () => {
    const { id, sync, flush } = start();
    sync.remote('notes', 'x1', [{ op: 'set', coll: 'notes', id, fields: { on: '||' } }]);
    expect(flush()).not.toMatch(/ANNA|U0VDUkVU/);
    // Somebody types on: the host's own is still whole.
    sync.remote('notes', 'x2', [{ op: 'set', coll: 'notes', id: useNotes.getState().book.notes[0].id, fields: { text: 'more' } }]);
    expect(flush()).not.toMatch(/ANNA|U0VDUkVU/);
    const own = JSON.stringify(useNotes.getState().book);
    expect(own.match(/U0VDUkVU/g)?.length, 'the host kept its two pictures').toBe(2);
    expect(own).toContain('ANNA');
    sync.close(false);
    // The host's server started anew (or a session with others later): everything goes up from nothing.
    const sent: OutBatch[] = [];
    const next = new SharedSync((b) => sent.push(b));
    next.snapshot({}, true);
    next.tick();
    expect(JSON.stringify(sent), 'sent to the next server').not.toMatch(/ANNA|U0VDUkVU/);
    next.close(false);
  });
  it('by saying the view was saved on nothing', () => {
    const { id, sync, flush } = start();
    sync.remote('notes', 'x1', [{ op: 'set', coll: 'notes', id, fields: { view: { on: '||', filters: [], hiddenTeams: [], session: null } } }]);
    expect(flush()).not.toMatch(/ANNA|U0VDUkVU/);
    // Somebody types on: the host's own is still whole.
    sync.remote('notes', 'x2', [{ op: 'set', coll: 'notes', id: useNotes.getState().book.notes[0].id, fields: { text: 'more' } }]);
    expect(flush()).not.toMatch(/ANNA|U0VDUkVU/);
    const own = JSON.stringify(useNotes.getState().book);
    expect(own.match(/U0VDUkVU/g)?.length, 'the host kept its two pictures').toBe(2);
    expect(own).toContain('ANNA');
    sync.close(false);
    // The host's server started anew (or a session with others later): everything goes up from nothing.
    const sent: OutBatch[] = [];
    const next = new SharedSync((b) => sent.push(b));
    next.snapshot({}, true);
    next.tick();
    expect(JSON.stringify(sent), 'sent to the next server').not.toMatch(/ANNA|U0VDUkVU/);
    next.close(false);
  });
  it('by saying so of a picture in an analysis', () => {
    const { sync, flush } = start();
    const blank = JSON.stringify(sync.confirmedHashes()) && (useNotes.getState().book.docs[0].blocks.i as { src: string }).src;
    expect(blank).toBe(jpg);
    const held = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    sync.remote('notes', 'x1', [{ op: 'set', coll: 'docs', id: 'd1', fields: { blocks: { i: { id: 'i', type: 'image', src: held, caption: 'typed', on: '||' } } } }]);
    expect(flush()).not.toMatch(/ANNA|U0VDUkVU/);
    // Somebody types on: the host's own is still whole.
    sync.remote('notes', 'x2', [{ op: 'set', coll: 'notes', id: useNotes.getState().book.notes[0].id, fields: { text: 'more' } }]);
    expect(flush()).not.toMatch(/ANNA|U0VDUkVU/);
    const own = JSON.stringify(useNotes.getState().book);
    expect(own.match(/U0VDUkVU/g)?.length, 'the host kept its two pictures').toBe(2);
    expect(own).toContain('ANNA');
    sync.close(false);
    // The host's server started anew (or a session with others later): everything goes up from nothing.
    const sent: OutBatch[] = [];
    const next = new SharedSync((b) => sent.push(b));
    next.snapshot({}, true);
    next.tick();
    expect(JSON.stringify(sent), 'sent to the next server').not.toMatch(/ANNA|U0VDUkVU/);
    next.close(false);
  });
  it('by moving a note onto the data that is open', () => {
    const { id, sync, flush } = start();
    const b = secret('BERT');
    noteOrigin(b, { kind: 'made' });
    useStore.setState({ dataset: b });
    flush();
    const mine = useNotes.getState().book.notes[0].anchor as never as { data: { key: string }; sig: object; row: number };
    sync.remote('notes', 'x1', [{ op: 'set', coll: 'notes', id, fields: { anchor: { kind: 'row', row: mine.row, data: { key: dataKey(b), name: '' }, sig: { ...mine.sig, person: null, session: null } }, on: `${dataKey(b)}||` } }]);
    expect(flush()).not.toMatch(/ANNA|U0VDUkVU/);
    // Somebody types on: the host's own is still whole.
    sync.remote('notes', 'x2', [{ op: 'set', coll: 'notes', id: useNotes.getState().book.notes[0].id, fields: { text: 'more' } }]);
    expect(flush()).not.toMatch(/ANNA|U0VDUkVU/);
    const own = JSON.stringify(useNotes.getState().book);
    expect(own.match(/U0VDUkVU/g)?.length, 'the host kept its two pictures').toBe(2);
    expect(own).toContain('ANNA');
    sync.close(false);
    // The host's server started anew (or a session with others later): everything goes up from nothing.
    const sent: OutBatch[] = [];
    const next = new SharedSync((b) => sent.push(b));
    next.snapshot({}, true);
    next.tick();
    expect(JSON.stringify(sent), 'sent to the next server').not.toMatch(/ANNA|U0VDUkVU/);
    next.close(false);
  });
});

describe('what a part is of stays with what it was made with', () => {
  const note = () => useNotes.getState().book.notes[0];
  /** A note without a title typed: named after what it is on. */
  function named() {
    const s = start();
    const a = useStore.getState().dataset!;
    useNotes.getState().updateNote(s.id, { title: anchorSubject(rowAnchor(a, 0)!).slice(0, 80).trim() });
    expect(note().title).toMatch(/ANNA/);
    expect(s.flush()).not.toMatch(/ANNA/);
    return s;
  }
  it('a title out of the data does not become a typed one as the anchor is changed', () => {
    for (const change of [{ row: 1 }, { sig: { person: null, session: null, t: 99, x: 0, y: 0, z: 0 } }]) {
      const { id, sync, flush } = named();
      sync.remote('notes', 'x1', [{ op: 'set', coll: 'notes', id, fields: { anchor: { ...rowAnchor(useStore.getState().dataset!, 0)!, data: { key: dataKey(useStore.getState().dataset!), name: '' }, sig: { person: null, session: null, t: 0, x: 0, y: 0, z: 0 }, ...change } } }]);
      expect(flush()).not.toMatch(/ANNA/);
      sync.close(false);
      const sent: OutBatch[] = [];
      const next = new SharedSync((b) => sent.push(b));
      next.snapshot({}, true);
      next.tick();
      expect(JSON.stringify(sent)).not.toMatch(/ANNA|U0VDUkVU/);
      next.close(false);
      useNotes.setState({ book: { notes: [], docs: [] } });
    }
  });
  it('a finding\'s numbers do not go with the anchor taken off or moved', () => {
    const a = secret('ANNA');
    useStore.setState({ dataset: a });
    const block = { id: 'i', type: 'insight', anchor: { kind: 'insight', data: { key: dataKey(a), name: 'x' }, id: 'k', insightKind: 'k', text: 'ANNA leads', place: null, time: null, filters: [] }, evidence: { 'ANNA 0': 3 } };
    const b = secret('BERT');
    noteOrigin(b, { kind: 'made' });
    for (const anchor of [undefined, { ...block.anchor, data: { key: dataKey(b), name: '' }, id: '', text: '' }]) {
      useNotes.setState({ book: { notes: [], docs: [{ id: 'd1', title: 'doc', body: '', author: 'me', created: 1, updated: 1, blocks: { i: block } }] as never } });
      const sent: OutBatch[] = [];
      const sync = new SharedSync((x) => sent.push(x));
      sync.snapshot({}, true);
      const flush = () => { sync.tick(); const out = sent.splice(0); for (const x of out) sync.remote(x.doc, x.id, x.ops); return JSON.stringify(out); };
      expect(flush()).not.toMatch(/ANNA/);
      useStore.setState({ dataset: b });
      const { evidence: _, ...rest } = block;
      sync.remote('notes', 'x1', [{ op: 'set', coll: 'docs', id: 'd1', fields: { blocks: { i: { ...rest, anchor } } } }]);
      expect(flush() + flush()).not.toMatch(/ANNA/);
      sync.close(false);
      useStore.setState({ dataset: a });
    }
  });
  it('a new picture brings what it is of, and nothing of the old one stays', () => {
    const { id, sync, flush } = start();
    const other = 'data:image/jpeg;base64,TkVX';
    sync.remote('notes', 'x1', [{ op: 'set', coll: 'notes', id, fields: { shot: other, on: '||' } }]);
    expect(note()).toMatchObject({ shot: other, on: '||' });
    expect(flush()).not.toMatch(/ANNA|U0VDUkVU/);
    sync.close(false);
  });
  it('and the others are told what it is of again, once', () => {
    const { id, sync, flush } = start();
    const on = note().on;
    sync.remote('notes', 'x1', [{ op: 'set', coll: 'notes', id, fields: { on: '||' } }]);
    expect(note().on).toBe(on);
    const all = flush();
    expect(all).toContain(`"fields":{"on":"${on}"}`);
    expect(flush()).toBe(`${all},[],[],[],[]`);
    sync.close(false);
  });
});

describe('the host\'s pictures and names after the Yes', () => {
  for (const [how, shot] of [['a batch the server refuses', jpg], ['one too big to send', `data:image/jpeg;base64,U0VDUkVU${'A'.repeat(60_000)}`]] as const)
    it(`stay through ${how}`, () => {
      const a = secret('ANNA');
      useStore.setState({ dataset: a });
      useNotes.getState().addNote({ title: 'typed', text: 'typed', tags: [], color: '#f5c542', anchor: rowAnchor(a, 0), shot } as never);
      const sent: OutBatch[] = [];
      let big = 0;
      const sync = new SharedSync((b) => sent.push(b), (n) => (big += n));
      sync.snapshot({}, true);
      sync.tick();
      const first = sent.splice(0);
      expect(JSON.stringify(first)).not.toMatch(/ANNA|U0VDUkVU/);
      for (const b of first) sync.remote(b.doc, b.id, b.ops);
      noteOrigin(a, { kind: 'made' });
      sync.tick();
      const next = sent.splice(0);
      expect(big).toBe(shot === jpg ? 0 : 1);
      for (const b of next) sync.refused(b.id);
      const { id } = useNotes.getState().book.notes[0];
      sync.remote('notes', 'x1', [{ op: 'set', coll: 'notes', id, fields: { text: 'more' } }]);
      expect(useNotes.getState().book.notes[0]).toMatchObject({ text: 'more', shot });
      expect(JSON.stringify(useNotes.getState().book.notes[0].anchor)).toContain('ANNA');
      sync.close(false);
    });
});
