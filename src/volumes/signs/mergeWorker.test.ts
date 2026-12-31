import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accOf, aggregate, ALL_SCOPE, createAgg, foldRows, tableOf, type AggMeta } from '../../charts/aggregate';
import type { ChartSpec } from '../../charts/types';
import { jobKey, type FromMerger, type SignJob, type ToMerge, type ToMerger } from './protocol';

const meta: AggMeta = { teams: ['Red', 'Blue'], persons: ['Ann', 'Ben', 'Cid'], sessions: [], sessionStart: null, timeRange: [0, 1], matchSpan: 1, columns: [], won: null, event: null, kill: [], death: [] };
const table = tableOf({ team: Uint16Array.from([0, 0, 0, 1, 1, 0]), person: Uint32Array.from([0, 0, 1, 2, 2, 1]), n: 6 });
const spec = (group: ChartSpec['group']): ChartSpec => ({ kind: 'bar', group, measure: { kind: 'count' }, sort: 'natural' }) as ChartSpec;
const byTeam: SignJob = { id: 's', volumeId: 'v', spec: spec('team'), upToNow: false };
const byPerson: SignJob = { ...byTeam, spec: spec('person') };

/** What row worker `k` of two says of its half of the rows for a job. */
function share(job: SignJob, k: number, seq = 1): ToMerge {
  const a = createAgg(meta, job.spec);
  const rows = Uint32Array.from([0, 1, 2, 3, 4, 5].filter((i) => i % 2 === k));
  foldRows(a, { table, side: -1, skip: null }, rows, 0, rows.length, 1);
  return { type: 'partial', build: 1, seq, id: job.id, key: jobKey(job), acc: accOf(a) };
}

describe('the merging worker', () => {
  let out: FromMerger[];
  let page: (m: ToMerger) => void;
  let from: ((m: ToMerge) => void)[];
  beforeEach(async () => {
    vi.resetModules();
    out = [];
    const self = { postMessage: (m: FromMerger) => out.push(structuredClone(m)), onmessage: null as ((e: { data: ToMerger }) => void) | null };
    vi.stubGlobal('self', self);
    await import('./mergeWorker');
    page = (data) => self.onmessage!({ data });
    const ports = [0, 1].map(() => ({ onmessage: null as ((e: { data: ToMerge }) => void) | null }));
    ports.forEach((port, shard) => page({ type: 'port', port: port as unknown as MessagePort, shard }));
    from = ports.map((p) => (m) => p.onmessage!({ data: m }));
    page({ type: 'meta', meta });
    page({ type: 'build', build: 1, shards: 2 });
    page({ type: 'signs', signs: [byTeam] });
    page({ type: 'scope', seq: 1, scope: ALL_SCOPE, upTo: ALL_SCOPE });
  });
  const last = () => out.filter((m) => m.type === 'result').at(-1)?.data;
  const right = (job: SignJob) => aggregate(meta, job.spec, [{ table, side: -1, skip: null }], ALL_SCOPE);

  it('adds up the shares', () => {
    from[0](share(byTeam, 0));
    expect(out).toEqual([]);
    from[1](share(byTeam, 1));
    expect(last()).toEqual(right(byTeam));
  });

  it('a share counted for the chart as it was before it was changed is no part of the new one', () => {
    page({ type: 'signs', signs: [byPerson] });
    // One worker was still at the old chart, the other is done with it and has the new one.
    from[1](share(byTeam, 1));
    from[0](share(byTeam, 0));
    from[1](share(byPerson, 1));
    from[0](share(byPerson, 0));
    expect(last()).toEqual(right(byPerson));
    expect(out.length).toBe(1);
  });

  it('a share that comes before its chart is known here counts once it is, also said again as unchanged', () => {
    from[0](share(byPerson, 0));
    from[1](share(byPerson, 1));
    page({ type: 'scope', seq: 2, scope: ALL_SCOPE, upTo: ALL_SCOPE });
    from[0]({ type: 'partial', build: 1, seq: 2, id: 's', key: jobKey(byPerson), acc: null });
    from[1]({ type: 'partial', build: 1, seq: 2, id: 's', key: jobKey(byPerson), acc: null });
    expect(out).toEqual([]);
    page({ type: 'signs', signs: [byPerson] });
    expect(last()).toEqual(right(byPerson));
  });
});
