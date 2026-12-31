import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useNotes } from '../notes/store';
import { registerBuiltInDocs } from './docs';
import { forgetDataShare } from './dataShare';
import { registerRoomDoc } from './room';
import { SharedSync, type OutBatch } from './shared';
import { useSessionStore } from './store';

beforeEach(() => {
  vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
  forgetDataShare(); registerBuiltInDocs(); registerRoomDoc();
  useSessionStore.setState({ state: 'joined', role: 'host', me: 1, info: null, members: [] });
});
afterEach(() => { useSessionStore.setState({ state: 'off', role: null, me: null, members: [] }); useNotes.setState({ book: { notes: [], docs: [] } }); vi.unstubAllGlobals(); });

it('a chart in an analysis that groups by nothing does not stop the host\'s sharing', () => {
  const spec = { v: 1, kind: 'bar', title: 'typed', scope: 'all', anchor: { kind: 'data', data: { key: 'k', name: '' } }, filter: '', measure: { expr: 'count()', name: 'n', unit: '' }, groupBy: null, diff: null };
  useNotes.setState({ book: { notes: [], docs: [{ id: 'd1', title: 'doc', body: '', author: 'me', created: 1, updated: 1, blocks: { c: { id: 'c', type: 'chart', spec, data: null, on: '||' } } }] as never } });
  const sent: OutBatch[] = [];
  const sync = new SharedSync((b) => sent.push(b));
  sync.snapshot({}, true);
  expect(() => sync.tick()).not.toThrow();
  expect(JSON.stringify(sent)).toContain('"groupBy":null');
  sync.close(false);
});
