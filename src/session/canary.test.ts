/** Everything said while the host has not said yes: none of the words of its recordings; and the host's own keep them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { synthRounds } from '../match/roundsSynth';
import { useStore } from '../state/store';
import { useReplayStore } from '../state/replayStore';
import { useNotes } from '../notes/store';
import { rowAnchor, type Anchor } from '../notes/anchors';
import { useBookmarkStore } from '../ui/replay/bookmarks';
import { useDash } from '../dashboards/store';
import { useSignStore } from '../volumes/signs/store';
import { usePlanStore } from '../state/planStore';
import { useMatchSubset } from '../state/matchSubset';
import { useInsightHighlight } from '../insights/highlight';
import { docIn, docOut } from './outGate';
import { sharedDocs } from './shared';
import { registerBuiltInDocs } from './docs';
import { noteDataFiles, useLoadedRefs } from './dataRefs';
import { forgetDataShare } from './dataShare';
import { dataMayGo, dataNameOut, forgetGoesOut, lapsMayGo } from './goesOut';
import { camJson, myCamFollow } from './followLive';
import { useLacks } from './lacks';
import { publishRoom, registerRoomDoc, useHostAsk } from './room';
import { useSessionStore, type SessionMember } from './store';
import { appSlices } from './viewSlices';

const W = ['ZPLAYER', 'ZMATCH', 'ZFILE', 'ZFOLDER', 'ZLEVEL', 'ZTEAM', 'ZSHOT'];
const member = (id: number, role: 'host' | 'viewer' = 'viewer'): SessionMember => ({ id, name: `m${id}`, role, muted: false, mutedUntil: 0, connected: true });
const base = synthRounds('cs2', [{ name: 'ZMATCH one', rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]);
const ds = { ...base, name: 'ZFOLDER', personLabels: base.personLabels.map((_, i) => `ZPLAYER ${i}`), teamLabels: base.teamLabels.map((_, i) => `ZTEAM ${i}`) };
const P = 'ZPLAYER 0';
const M = 'ZMATCH one';
const ref = { key: 'dabc', name: 'ZFOLDER' };
const view = { dataset: 'ZFOLDER', level: 'ZLEVEL', filters: [{ by: 'person', values: [P] }], match: M };
const jpg = 'data:image/jpeg;base64,ZSHOT0';
const plan = () => ({ ...usePlanStore.getState().plan, level: 'ZLEVEL', debrief: { replay: 'ZFOLDER', session: M, offset: 0, units: { f1: P } } });
const anchors = (): Anchor[] => [
  rowAnchor(ds, 0),
  { kind: 'event', data: ref, row: 0, sig: { person: P, session: M, t: 1, x: 0, y: 0, z: 0 }, event: 'kill' },
  { kind: 'unit', data: ref, key: P, name: P },
  { kind: 'match', data: ref, id: M },
  { kind: 'round', data: ref, session: M },
  { kind: 'time', data: ref, from: 0, to: 1, session: M },
  { kind: 'insight', data: ref, id: 'i1', insightKind: 'k', text: `${P} wins ${M}`, place: null, time: null, filters: [{ by: 'person', values: [P] }] },
  { kind: 'view', id: 'v', name: 'typed', view },
  { kind: 'plan', title: 'p', game: 'cs2', level: 'ZLEVEL', plan: plan() },
];
const filt = [{ id: 'f1', field: 'person', op: 'in', values: [P, M] }] as never;

beforeEach(async () => {
  vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
  forgetDataShare();
  forgetGoesOut();
  registerBuiltInDocs();
  registerRoomDoc();
  useLacks.setState({ by: {}, version: 0 });
  useHostAsk.setState({ ask: null, declined: new Set() });
  useSessionStore.setState({ state: 'joined', role: 'host', me: 1, info: null, members: [member(1, 'host'), member(2)] });
  useStore.setState({ dataset: ds, level: { name: 'ZLEVEL' } as never });
  const v = useLoadedRefs.getState().version;
  const f = new File(['x'], 'ZFILE.parquet');
  noteDataFiles([f], [{ file: f, relativePath: 'ZFOLDER/ZFILE.parquet' }]);
  await vi.waitUntil(() => useLoadedRefs.getState().version > v);
  const mk = (id: string, anchor: Anchor) => ({ id, title: 't', text: 'typed', tags: [], color: '#f5c542', anchor, view, shot: jpg, author: 'me', created: 1, updated: 1 });
  useNotes.setState({
    book: {
      notes: anchors().map((a, i) => mk(`n${i}`, a)) as never,
      docs: [{ id: 'd1', title: 'doc', body: 'typed', author: 'me', created: 1, updated: 1, blocks: {
        a: { id: 'a', type: 'view', name: 'typed', view, thumb: jpg },
        b: { id: 'b', type: 'insight', anchor: anchors()[6], evidence: { who: P }, view },
        c: { id: 'c', type: 'heat', anchor: anchors()[2], view, thumb: jpg },
        d: { id: 'd', type: 'chart', spec: { v: 1, kind: 'bar', measure: { expr: 'count()', name: 'Rows' }, groupBy: { by: 'column', column: 'team', top: 8 } }, data: { labels: [P], series: [{ label: M, values: [1] }], unit: '', rows: 1, at: 1, dataset: 'ZFOLDER' } as never },
        e: { id: 'e', type: 'plan', anchor: anchors()[8], thumb: jpg },
        g: { id: 'g', type: 'dashboard', dashId: 'x', pageId: 'y', name: 'typed', thumb: jpg },
      } }] as never,
    },
  });
  useBookmarkStore.setState({ list: [{ id: 'b1', time: 1, label: 'typed', camera: { p: [0, 0, 0], f: [0, 0, 1] }, follow: { unit: P, mode: 'chase', distance: 5 }, target: P, made: 1 }] });
  useDash.setState({ dashboards: [{ id: 'D', name: 'typed', filters: filt } as never], pages: [{ id: 'PG', dashId: 'D', name: 'typed', order: 0, filters: filt } as never], tiles: [{ id: 'T', pageId: 'PG', kind: 'bar', x: 0, y: 0, w: 1, h: 1, values: [], filters: filt, opts: { compareFilters: filt } } as never] });
  useSignStore.setState({ signs: [{ id: 's1', volumeId: '*', title: 'typed', spec: { kind: 'bar', measure: { agg: 'count' }, teams: ['ZTEAM 0', 'ZTEAM 1'], filter: { column: 'player', values: [P] } }, px: 1, offset: [0, 0], yaw: 0, scale: 1 } as never] });
  usePlanStore.setState({ plan: plan() as never, full: null });
  useReplayStore.setState({ selected: P, eventUnit: P, followUnit: P, follow: 0, target: P } as never);
  useStore.setState({ filters: [{ kind: 'persons', allowed: [0] } as never, { kind: 'teams', allowed: [0] } as never], positiveTeams: [0], negativeTeams: [1], team: { ...useStore.getState().team, session: 0 } });
  useMatchSubset.setState({ choice: { ...useMatchSubset.getState().choice, hand: [M] } });
  useInsightHighlight.setState({ id: `i|${P}`, place: { x: 0, y: 0, z: 0, r: 1 } as never });
  publishRoom();
});
afterEach(() => {
  useSessionStore.setState({ state: 'off', role: null, me: null, members: [] });
  useStore.setState({ dataset: null, level: null, filters: [] });
  vi.unstubAllGlobals();
});

function where(o: unknown, at = ''): string[] {
  if (typeof o === 'string') return W.some((w) => o.includes(w)) ? [`${at} = ${o.slice(0, 40)}`] : [];
  if (!o || typeof o !== 'object') return [];
  return Object.entries(o).flatMap(([k, v]) => [...(W.some((w) => k.includes(w)) ? [`${at}.<key ${k}>`] : []), ...where(v, `${at}.${k}`)]);
}
const out = () => ({
  docs: Object.fromEntries(sharedDocs().map((d) => [d.key, docOut(d, d.get())])),
  slices: Object.fromEntries(appSlices(() => null).filter((s) => !s.open || s.open() || s.rest).map((s) => [s.key, s.capture()])),
  cam: JSON.parse(camJson(myCamFollow(dataMayGo(), lapsMayGo()))) as unknown,
  extra: dataNameOut(),
});

describe('before a yes', () => {
  it('no word of the recording, the file, the folder or the map is said anywhere', () => {
    const l = where(JSON.parse(JSON.stringify(out())));
    expect(l).toEqual([]);
  });
  it('a member types in what it was given: the host keeps every name of its own', () => {
    const lost: string[] = [];
    for (const d of sharedDocs()) {
      if (d.key === 'host-room' || d.key === 'heattiles') continue;
      const before = where(JSON.parse(JSON.stringify([useNotes.getState().book, useBookmarkStore.getState().list, useDash.getState(), useSignStore.getState().signs, usePlanStore.getState().plan])));
      const given = JSON.parse(JSON.stringify(docOut(d, d.get())).replaceAll('typed', 'TYPED BY MEMBER')) as object;
      d.set(docIn(d, given, d.get()));
      const after = where(JSON.parse(JSON.stringify([useNotes.getState().book, useBookmarkStore.getState().list, useDash.getState(), useSignStore.getState().signs, usePlanStore.getState().plan])));
      lost.push(...before.filter((x) => !after.includes(x)).map((x) => `${d.key} ${x}`));
    }
    expect(lost).toEqual([]);
  });
});
