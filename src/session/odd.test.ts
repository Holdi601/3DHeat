import { expect, it, vi } from 'vitest';
import { synthRounds } from '../match/roundsSynth';
import { useStore } from '../state/store';
import '../dashboards/store';
import '../volumes/signs/store';
import { registerBuiltInDocs } from './docs';
import { sharedDocs, SharedSync, sharedDoc } from './shared';
import { docOut } from './outGate';
import { useSessionStore } from './store';
vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
it('a value no rule can read goes to nobody, and the rest goes on', () => {
  registerBuiltInDocs();
  useSessionStore.setState({ state: 'joined', role: 'host', me: 1, info: null, members: [{ id: 1, name: 'a', role: 'host', connected: true } as never, { id: 2, name: 'b', role: 'viewer', connected: true } as never] });
  useStore.setState({ dataset: synthRounds('cs2', [{ name: 'M', rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]) });
  const odd = [null, 0, '', 'x', [], {}, [null], [[]], { a: null }, true, [{}], [0], ['x'], { by: null }, { kind: 'row' }, { kind: 'view', view: null }, { kind: 'plan', plan: 3 }, { kind: '__proto__' }, { type: 'chart' }, { x: { type: 'chart', id: 'x', spec: { groupBy: 3, anchor: 5, diff: [] } } }, { x: { type: 'insight', id: 'x', anchor: null } }, { x: null }];
  const bad: string[] = [];
  const colls: Record<string, [string, string[]][]> = {
    notes: [['notes', ['title', 'anchor', 'view', 'shot', 'on', 'tags']], ['docs', ['blocks', 'title']]],
    dashboards: [['dashboards', ['filters', 'measures', 'columns', 'bins', 'hierarchies', 'source']], ['pages', ['filters', 'drillThrough']], ['tiles', ['values', 'size', 'filters', 'opts', 'axis', 'legend']]],
    signs: [['signs', ['spec', 'title']]], bookmarks: [['bookmarks', ['follow', 'target', 'label', 'camera']]], volumes: [['volumes', ['shape', 'name']]], marks: [['pins', ['on', 'text']], ['strokes', ['on']]],
    tactics: [['figures', ['label', 'keys']], ['tasks', ['label', 'points']]],
  };
  for (const d of sharedDocs()) for (const [coll, fields] of colls[d.key] ?? []) for (const f of fields) for (const v of odd) {
    try { docOut(d, { ...d.empty(), [coll]: [{ id: 'e', [f]: v }] }); } catch (e) { bad.push(`${d.key}.${coll}.${f}=${JSON.stringify(v)} raw: ${(e as Error).message}`); }
    const sync = new SharedSync(() => {});
    sync.snapshot({}, true); sync.tick();
    try { sync.remote(d.key, 'q', [{ op: 'add', coll, value: { id: 'e', [f]: v }, at: 0 } as never]); sync.tick(); } catch (e) { bad.push(`${d.key}.${coll}.${f}=${JSON.stringify(v)} sync: ${(e as Error).message.slice(0, 80)}`); }
    sync.close(false); sharedDoc(d.key)!.set(d.empty());
  }
  expect(bad).toEqual([]);
});
