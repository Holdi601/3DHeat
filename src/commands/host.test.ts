import { expect, it, vi } from 'vitest';
import { synthMatches } from '../insights/standout.synth';
import type { Dataset } from '../state/types';
import { useStore } from '../state/store';
import { viewerHost } from './host';
import { Runner } from './runner';

vi.mock('../versus/run', async (orig) => {
  const m = await orig<typeof import('../versus/run')>();
  return { ...m, runVersus: async (d: never, p: never) => m.versusSync(d, p) };
});

const rows = async (r: Runner) => ((await r.run('count', {})) as unknown as { step: { done: { result: { label: string; rows: number }[] } } }).step.done.result.find((x) => x.label === 'total')!.rows;

it('says when a picked match is not alone in what is counted, and counts it alone by its span', async () => {
  const ds = synthMatches({ matches: 4, seed: 3, samples: 30 });
  useStore.getState().setDataset(ds);
  const r = new Runner(viewerHost(() => null));
  expect(await r.run('go_to_time', { seconds: 0, until: 300 })).toMatchObject({ ok: false });
  const o = await r.run('pick_match', { match: '1' });
  expect(JSON.stringify(o)).toContain('still cover all matches');
  expect(await rows(r)).toBe(ds.count);
  await r.run('go_to_time', { seconds: 0, until: 300 });
  const want = [...ds.time!].filter((t, i) => ds.sessionId![i] === 0 && t <= ds.sessionStart![0] + 300).length;
  expect(await rows(r)).toBe(want);
});

it('takes a span of time over all matches that begin together', async () => {
  const s = synthMatches({ matches: 4, seed: 3, samples: 30 });
  const ds = {
    ...s,
    time: s.time!.map((t, i) => (s.sessionId!.indexOf(s.sessionId![i]) === i ? 0 : t - s.sessionStart![s.sessionId![i]])),
    sessionStart: new Float32Array(4),
    timeRange: [0, 2000],
  } as Dataset;
  useStore.getState().setDataset(ds);
  const r = new Runner(viewerHost(() => null));
  expect(await r.run('go_to_time', { seconds: 0, until: 300 })).toEqual(expect.objectContaining({ ok: true }));
  expect(await rows(r)).toBe([...ds.time!].filter((t) => t <= 300).length);
});
