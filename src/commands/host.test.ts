import { expect, it, vi } from 'vitest';
import { synthMatches } from '../insights/standout.synth';
import type { Dataset } from '../state/types';
import { CANON } from '../data/canonical';
import { DEMO_CARS, syntheticLap } from '../race/synthetic';
import { useRaceStore } from '../state/raceStore';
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

it('says of rows with no weapon that they have none, and never first', async () => {
  const s = synthMatches({ matches: 4, seed: 3, samples: 30 });
  const weapon = s.attrs.find((a) => a.name === 'weapon')!;
  // Most rows are of plain walking: the blank value has the most of them.
  expect(weapon.categories).toBeDefined();
  useStore.getState().setDataset(s);
  const o = (await new Runner(viewerHost(() => null)).run('count', { by: 'weapon' })) as unknown as { step: { done: { result: { label: string }[] } } };
  const labels = o.step.done.result.map((x) => x.label);
  expect(labels).not.toContain('');
  expect(labels.indexOf('without weapon')).not.toBe(1);
  for (const l of labels) expect(l === 'total' || l === 'other' || l === 'without weapon' || weapon.categories!.includes(l), l).toBe(true);
});

it('counts hits out of shots where the misses are written, and a K/D anybody can work out', async () => {
  const s = synthMatches({ matches: 2, seed: 4, samples: 30 });
  const kinds = s.attrs.find((a) => a.name === CANON.event)!;
  const count = async () => ((await new Runner(viewerHost(() => null)).run('count', {})) as unknown as { step: { done: { result: Record<string, number | null>[] } } }).step.done.result[0];
  useStore.getState().setDataset(s);
  // The span the tests above left.
  useStore.getState().patchTimeline({ mode: 'all' });
  expect(await count()).not.toHaveProperty('hits');
  // Of the plain rows two hit and six miss; everybody knocked out is taken out, so nobody died.
  let n = 0;
  const data = Uint32Array.from(kinds.data, (k) => (k === 0 && n < 8 ? (n++ < 2 ? 3 : 4) : k === 2 ? 0 : k));
  useStore.getState().setDataset({ ...s, id: 'shots', attrs: s.attrs.map((a) => (a === kinds ? { ...a, data, categories: ['position', 'kill', 'death', 'hit', 'miss'] } : a)) });
  expect(await count()).toMatchObject({ hits: 2, shots: 8, hit_share: 0.25, deaths: 0, kd: null });
});

it('reads the laps of the race page, corner by corner, and shows one', async () => {
  const [car] = DEMO_CARS;
  useRaceStore.getState().addLaps([syntheticLap(car, {}, 'one'), syntheticLap(car, { offset: 1.5 }, 'two')]);
  const host = viewerHost(() => null);
  const l = host.laps!()!;
  expect(l.laps).toHaveLength(2);
  expect(l.shown).not.toBe(l.reference);
  const at = l.laps.findIndex((x) => x.name === l.shown);
  const corners = host.corners!(at);
  expect(corners).toHaveLength(useRaceStore.getState().analysis!.segments.length);
  const [mine, best] = [l.laps[at], l.laps[1 - at]];
  // What the corners cost together is what the laps are apart.
  expect(corners.reduce((s, c) => s + c.lost, 0)).toBeCloseTo(mine.seconds - best.seconds, 1);
  const r = new Runner(host);
  const was = JSON.stringify(host.snapshot(['corner']));
  const o = (await r.run('show_corner', { corner: 2 })) as unknown as { ok: boolean; step: { id: number } };
  expect(o.ok).toBe(true);
  expect(useRaceStore.getState().replay.playing).toBe(true);
  await r.undo(o.step.id);
  expect(JSON.stringify(host.snapshot(['corner']))).toBe(was);
  useRaceStore.getState().clearLaps();
  expect(host.laps!()).toBeNull();
});
