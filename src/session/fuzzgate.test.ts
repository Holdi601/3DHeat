import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { synthRounds } from '../match/roundsSynth';
import { anchorSubject, dataKey, rowAnchor } from '../notes/anchors';
import { useNotes } from '../notes/store';
import '../dashboards/store';
import '../volumes/signs/store';
import { noteOrigin } from '../state/dataOrigin';
import { useStore } from '../state/store';
import { registerBuiltInDocs } from './docs';
import { forgetDataShare } from './dataShare';
import { registerRoomDoc } from './room';
import { sharedDoc, SharedSync, type OutBatch } from './shared';
import { useSessionStore, type SessionMember } from './store';
const member = (id: number, role: 'host' | 'viewer' = 'viewer'): SessionMember => ({ id, name: `m${id}`, role, muted: false, mutedUntil: 0, connected: true });
const secret = (who: string) => {
  const b = synthRounds('cs2', [{ name: `Match of ${who}`, rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]);
  return { ...b, name: `Folder ${who}`, personLabels: b.personLabels.map((_, i) => `${who} ${i}`) };
};
const jpg = 'data:image/jpeg;base64,U0VDUkVU';
beforeEach(() => {
  vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
});
afterEach(() => { useSessionStore.setState({ state: 'off', role: null, me: null, members: [] }); useStore.setState({ dataset: null }); useNotes.setState({ book: { notes: [], docs: [] } }); vi.unstubAllGlobals(); });
const rng = (s: number) => () => ((s = (Math.imul(s ^ (s >>> 15), 1 | s) + 0x6d2b79f5) | 0), ((s ^ (s >>> 14)) >>> 0) / 4294967296);
type O = Record<string, any>;
const SEEDS = Number(process.env.FUZZ ?? 300);
it('whatever is edited, only what is open goes, and it comes to rest', () => {
  const bad: string[] = [];
  for (let seed = 1; seed <= SEEDS && bad.length < 6; seed++) {
    forgetDataShare(); registerBuiltInDocs(); registerRoomDoc();
    useSessionStore.setState({ state: 'joined', role: 'host', me: 1, info: null, members: [member(1, 'host'), member(2)] });
    const r = rng(seed * 7919), pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)];
    const a = secret('ANNA'), b = secret('BERT');
    noteOrigin(b, { kind: 'made' });
    useStore.setState({ dataset: a });
    const A = dataKey(a), B = dataKey(b);
    const view = { on: `${A}||`, filters: [{ by: 'person', column: 'player', values: ['ANNA 0'] }], hiddenTeams: [], session: null };
    const an = rowAnchor(a, 0)!;
    const mk = (i: number, anchor: any = pick([an, { kind: 'unit', data: { key: A, name: 'Folder ANNA' }, key: 'ANNA 1', name: 'ANNA 1', t: 3 }, { kind: 'view', id: 'v', name: 'typed', view }])) => ({ id: `n${i}`, title: pick(['typed', anchorSubject(anchor).slice(0, 80).trim()]), text: 'typed', tags: [], color: '#f5c542', author: 'me', created: i, updated: i, anchor, shot: jpg, on: `${A}||`, ...(r() < 0.6 ? { view } : {}) });
    const blocks: O = {
      i: { id: 'i', type: 'image', src: jpg, caption: 'typed', on: `${A}||` },
      s: { id: 's', type: 'insight', anchor: { kind: 'insight', data: { key: A, name: 'Folder ANNA' }, id: 'ANNA k', insightKind: 'k', text: 'ANNA leads', place: null, time: null, filters: [] }, evidence: { 'ANNA 0': 3 }, view },
      h: { id: 'h', type: 'heat', anchor: an, view, thumb: jpg, on: `${A}||` },
      v: { id: 'v', type: 'view', name: 'typed', view, viewId: 'x', thumb: jpg, on: `${A}||` },
      c: { id: 'c', type: 'chart', spec: { v: 1, kind: 'bar', title: 'typed', scope: 'all', anchor: an, filter: '', measure: { expr: 'count()', name: 'n', unit: '' }, groupBy: null, diff: null }, data: { labels: ['ANNA 0'], series: [], unit: '', rows: 1, at: 1, dataset: 'Folder ANNA' }, on: `${A}||` },
    };
    useNotes.setState({ book: { notes: [mk(1), mk(2)], docs: [{ id: 'd1', title: 'doc', body: '', author: 'me', created: 1, updated: 1, blocks }] } as never });
    const f = (id: string, v: string) => ({ id, field: 'player', op: 'in', values: [v] });
    const dd = sharedDoc('dashboards')!;
    dd.set({ ...dd.empty(), dashboards: [{ id: 'd', name: 'D', filters: [f('q', 'ANNA 2')], measures: [] }], pages: [{ id: 'p', dashId: 'd', name: 'P', order: 0, filters: [f('f1', 'ANNA 0'), f('f2', 'ANNA 1')] }], tiles: [{ id: 't', pageId: 'p', kind: 'bar', x: 0, y: 0, w: 4, h: 4, axis: ['player'], legend: 'team', values: [{ agg: 'count' }], filters: [f('f3', 'ANNA 1')] }] } as never);
    let sent: OutBatch[] = [];
    let sync = new SharedSync((x) => sent.push(x));
    sync.snapshot({}, true);
    const log: string[] = [];
    const check = (what: string) => {
      const s = JSON.stringify(sent);
      if (/ANNA|U0VDUkVU/.test(s)) { bad.push(`seed ${seed} ${what}\n${log.slice(-6).join('\n')}\n=> ${s.slice(Math.max(0, s.search(/ANNA|U0VDUkVU/) - 300), s.search(/ANNA|U0VDUkVU/) + 60)}`); return false; }
      return true;
    };
    const flush = () => { sync.tick(); const ok = check('tick'); const out = sent.splice(0); for (const x of out) { if (r() < 0.05) { sync.refused(x.id); log.push('refused'); } else sync.remote(x.doc, x.id, x.ops); } return ok; };
    let ok = flush() && flush();
    const pool = (): unknown => pick<unknown>(['||', `${B}||`, `${A}||`, null, '', 'x', 0, true, { key: B, name: '' }, { kind: 'row', row: 0, data: { key: B, name: '' }, sig: { person: null, session: null, t: 0, x: 0, y: 0, z: 0 } }, [], { on: '||', filters: [], hiddenTeams: [], session: null }, 'data:image/jpeg;base64,TkVX']);
    for (let step = 0; ok && step < 25; step++) {
      const doc = r() < 0.75 ? 'notes' : 'dashboards';
      const st = (sync as any).byKey.get(doc).confirmed as O;
      const coll = pick(Object.keys(st).filter((k) => Array.isArray(st[k]) && st[k].length));
      const k = r();
      if (k < 0.75 && coll) {
        const e = pick(st[coll] as O[]), c = structuredClone(e);
        for (let m = 0, M = 1 + Math.floor(r() * 3); m < M; m++) {
          // A random place in it.
          let at: any = c, d = 0;
          for (;;) {
            const ks = Object.keys(at).filter((x) => !(at === c && x === 'id'));
            if (!ks.length) break;
            const key = r() < 0.35 && 'on' in at ? 'on' : r() < 0.3 && 'data' in at ? 'data' : pick(ks);
            if (at[key] && typeof at[key] === 'object' && r() < 0.75 && ++d < 9) { at = at[key]; continue; }
            if (r() < 0.2) { if (Array.isArray(at)) at.splice(+key, 1); else delete at[key]; } else if (r() < 0.12) at[pick(['on', 'type', 'kind', 'id', 'anchor', 'view'])] = pool(); else at[key] = pool();
            break;
          }
        }
        c.id = e.id;
        const fields: O = {}, unset: string[] = [];
        for (const x of new Set([...Object.keys(e), ...Object.keys(c)])) if (!(x in c)) unset.push(x); else if (JSON.stringify(c[x]) !== JSON.stringify(e[x])) fields[x] = c[x];
        const op = r() < 0.1 ? { op: 'add', coll, value: { ...c, id: `m${step}` } } : { op: 'set', coll, id: e.id, fields, ...(unset.length ? { unset } : {}) };
        log.push(`${doc} ${JSON.stringify(op).slice(0, 700)}`);
        try { sync.remote(doc, `x${seed}-${step}`, [op as never]); } catch (err) { bad.push(`seed ${seed} THROW ${(err as Error).stack?.slice(0, 500)}\n${log.slice(-2).join('\n')}`); break; }
      } else if (k < 0.87) { const x = pick(['a', 'b', '0']); log.push(`load ${x}`); useStore.setState({ dataset: x === 'a' ? a : x === 'b' ? b : null }); }
      else if (k < 0.92) { log.push('host types'); const n = useNotes.getState().book.notes[0]; if (n) useNotes.getState().updateNote(n.id, { text: `h${step}` }); }
      else if (k < 0.96) { log.push('server anew'); sync.close(false); sent = []; sync = new SharedSync((x) => sent.push(x)); sync.snapshot({}, true); }
      else { log.push('reconnect'); const sts = sync.states(); void sts; }
      try { ok = flush() && flush(); if (ok) { flush(); flush(); sync.tick(); if (sent.length) { bad.push(`seed ${seed} never quiet ${JSON.stringify(sent).slice(0, 500)}\n${log.slice(-3).join('\n')}`); ok = false; } } } catch (err) { bad.push(`seed ${seed} THROW ${(err as Error).stack?.slice(0, 700)}\n${log.slice(-2).join('\n')}`); ok = false; }
    }
    sync.close(false);
    useNotes.setState({ book: { notes: [], docs: [] } });
  }
  expect(bad.join('\n\n')).toBe('');
});
