/**
 * What several people in one session see, feature by feature, on a bad line (160 ms ± 80 ms each way, 3 % loss):
 * whole viewers with stores of their own (`together.fixture.ts`), the host's app current, one member on an older one.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { together, type Together, type Viewer } from './together.fixture';
import { synthRounds } from '../match/roundsSynth';
import { groupsRecipe, groupsSplit, isEachSplit, pairRecipe, pairSplit, readPairRecipe } from '../versus/pair';
import type { Dataset } from '../state/types';

vi.mock('./identity', () => ({ identity: async () => null, identityHex: () => null, signChallenge: async () => ({ keyPub: new Uint8Array(), keySig: new Uint8Array() }), JOIN_CONTEXT: new Uint8Array() }));
/** What a column left in the files is read as, a moment after it is asked for. */
vi.mock('../data/native/core', async (real) => ({ ...(await real<object>()), coreEndpoint: async () => ({}) }));
vi.mock('../data/native/build', async (real) => ({
  ...(await real<object>()),
  readOnDemand: async (_: unknown, __: number, name: string) => {
    await new Promise((r) => setTimeout(r, 400));
    return { name, kind: 'category', categories: ['south', 'east', 'north'], data: Float32Array.from({ length: match().count }, (_x, i) => i % 3), min: 0, max: 2 };
  },
}));

const match = (): Dataset => synthRounds('cs2', [{ name: 'A', rounds: Array.from({ length: 4 }, (_, i) => ({ won: (i % 2) as 0 | 1, reason: 'x', kills: [[0, 5], [6, 1]] as [number, number][] })) }]);

/** The match with the part of the map each row is in, its values in the order `cats`. */
const zoned = (cats: string[]): Dataset => {
  const d = match();
  const names = ['north', 'south', 'east'];
  const data = Float32Array.from({ length: d.count }, (_, i) => cats.indexOf(names[i % 3]));
  return { ...d, attrs: [...d.attrs, { name: 'Zone', kind: 'category', data, min: 0, max: 2, categories: cats }] };
};
/** The same with that column left in the files (`data/columnStore.ts`). */
const waitingInFiles = (): Dataset => ({ ...match(), native: { handle: 7, onDemand: [{ name: 'Zone', kind: 'category' }] } }) as unknown as Dataset;

/** What an app of 20 December does not know: slices (with no fields) and fields. */
const OLD = { misses: [], areas: [], groups: [], debrief: [], second: [], people: [], racemass: [], bar: [] };

let w: Together;
let host: Viewer;
let anna: Viewer;
let old: Viewer;
const store = (v: Viewer) => v.store.useStore.getState();
const same = (key: string, of?: Viewer[]) => {
  const x = w.views(key, of);
  expect(new Set(x).size, `${key}: ${x.map((y) => y.slice(0, 300)).join('\n')}`).toBe(1);
};
/** The session at rest: nobody finds itself out of step with the host again and again. */
const calm = async (of: Viewer[], ms = 12_000) => {
  const before = of.map((v) => v.client.session.view.resyncs.length);
  await w.run(ms);
  of.forEach((v, i) => expect(v.client.session.view.resyncs.slice(before[i]), v.name).toEqual([]));
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'], now: 1_800_000_000_000 });
  w = together(undefined, Number(process.env.TOGETHER_SEED ?? 7));
  host = await w.add('host', { host: true, data: zoned(['north', 'south', 'east']) });
  anna = await w.add('Anna', { data: waitingInFiles() });
  old = await w.add('Olga (older app)', { data: zoned(['east', 'north', 'south']), without: OLD });
  await w.run(6000);
});
afterAll(() => {
  w.close();
  vi.useRealTimers();
});

describe('several viewers in one session on a bad line', () => {
  it('everyone is in', () => {
    expect(w.viewers.map((v) => v.session.useSessionStore.getState().state)).toEqual(['joined', 'joined', 'joined']);
  });

  it('a mode, a filter and the match watched reach everyone, whoever sets them', async () => {
    store(anna).setMode('team');
    await w.run(3000);
    store(old).setFilters([{ kind: 'persons', allowed: [1, 2] }]);
    await w.run(3000);
    for (const k of ['mode', 'filters', 'figures']) same(k);
    store(host).setFilters([]);
    await w.run(3000);
    expect(store(anna).filters).toEqual([]);
  });

  it('playback runs on one clock through the rounds, a round picked by one is everyone’s', async () => {
    host.roundStore.useRoundStore.getState().patch({ end: 'next', skip: true });
    await w.run(2000);
    store(host).setPlaying(true);
    await w.run(4000);
    for (const v of w.viewers) v.seen.length = 0;
    for (let i = 0; i < 40; i++) {
      await w.run(1000);
      const at = w.viewers.map((v) => v.engine.live.playhead);
      expect(Math.max(...at) - Math.min(...at), at.join(' ')).toBeLessThan(0.12);
    }
    const plan = anna.rounds.roundsNow()!;
    anna.rounds.goToRound(plan.plan, plan.plan.rounds[3]);
    await w.run(2500);
    expect(w.viewers.map((v) => v.rounds.roundsNow()?.round?.number)).toEqual([4, 4, 4]);
    store(host).setPlaying(false);
    await w.run(2000);
    const at = w.viewers.map((v) => v.engine.live.playhead);
    expect(Math.max(...at) - Math.min(...at), at.join(' ')).toBeLessThan(0.01);
  });

  it('near misses: the same shots counted, at the same place', async () => {
    host.nearMiss.useNearMiss.getState().set({ on: true, place: 'impact' as never, closer: 2.5, matchMarks: true });
    await w.run(2500);
    const n = anna.nearMiss.useNearMiss.getState();
    expect([n.on, n.place, n.closer, n.matchMarks]).toEqual([true, 'impact', 2.5, true]);
    host.nearMiss.useNearMiss.getState().set({ on: false });
    await w.run(2500);
    expect(anna.nearMiss.useNearMiss.getState().on).toBe(false);
  });

  it('labels: the values picked for them, and back to the usual ones', async () => {
    const r = (v: Viewer) => v.replay.useReplayStore.getState();
    const rules = r(host).labelRules;
    host.replay.useReplayStore.setState({ labelFields: ['name', 'health'], labelRules: { ...rules, ai: { ...rules.ai, fields: ['name'] } } });
    await w.run(2500);
    for (const v of [anna, old]) expect([r(v).labelFields, r(v).labelRules.ai.fields]).toEqual([['name', 'health'], ['name']]);
    host.replay.useReplayStore.setState({ labelFields: null, labelRules: rules });
    await w.run(2500);
    for (const v of [anna, old]) expect([r(v).labelFields, r(v).labelRules.ai.fields]).toEqual([null, null]);
  });

  it('aim lines: for whom, and how many volleys', async () => {
    const r = host.replay.useReplayStore.getState();
    host.replay.useReplayStore.setState({ aids: { ...r.aids, salvos: 'all', salvoKeep: 7, aim: 'off' } });
    await w.run(2500);
    for (const v of [anna, old]) expect(v.replay.useReplayStore.getState().aids).toMatchObject({ salvos: 'all', salvoKeep: 7, aim: 'off' });
  });

  it('areas: drawn, moved, and only what is inside them shown', async () => {
    const a = host.volumes.useVolumeStore.getState().add({ kind: 'cylinder', x: 1, z: 2, radius: 3, floor: 0, ceil: 4 }, 'Hill');
    await w.run(2000);
    for (const v of [anna, old]) expect(v.volumes.useVolumeStore.getState().volumes.map((x) => x.name)).toEqual(['Hill']);
    const seen = () => (anna.volumes.useVolumeStore.getState().volumes[0].shape as { x: number }).x;
    anna.volumes.useVolumeStore.getState().update(a.id, { shape: { kind: 'cylinder', x: 5, z: 2, radius: 3, floor: 0, ceil: 4 } });
    await w.run(2000);
    expect(seen()).toBe(5);
    expect((host.volumes.useVolumeStore.getState().volumes[0].shape as { x: number }).x).toBe(5);
    host.volumes.useVolumeStore.getState().setFilter('inside');
    await w.run(2000);
    expect(anna.volumes.useVolumeStore.getState().filter).toBe('inside');
    host.volumes.useVolumeStore.getState().setFilter('off');
    await w.run(2000);
    expect(anna.volumes.useVolumeStore.getState().filter).toBe('off');
  });

  it('an area someone drags glides on everyone else’s screen, and stands where it was put', async () => {
    const vs = (v: Viewer) => v.volumes;
    const at = (v: Viewer) => (vs(v).shownVolumes()[0].shape as { x: number }).x;
    const { id, shape } = vs(host).useVolumeStore.getState().volumes[0];
    const xs: number[] = [];
    for (let i = 1; i <= 150; i++) {
      // Two seconds of dragging, a metre a frame; then let go.
      if (i <= 100) vs(host).useVolumeStore.getState().update(id, { shape: { ...shape, x: 5 + i } as never }, false);
      await w.run(20);
      xs.push(at(anna));
    }
    const steps = xs.slice(1).map((x, i) => x - xs[i]);
    // On a line that loses a message now and then what waited comes at once: caught up over the glide, never in one hop.
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(-0.001);
    expect(Math.max(...steps), steps.map((x) => x.toFixed(1)).join(' ')).toBeLessThan(12);
    await w.run(1500);
    expect([at(anna), at(host), at(old)]).toEqual([105, 105, 105]);
    expect(vs(anna).volumeGlides.moving()).toBe(false);
  });

  it('two groups of the Compare window on the map', async () => {
    const areas = host.volumes.useVolumeStore.getState().volumes;
    const recipe = pairRecipe({ label: 'Hill', filter: '', areas: [areas[0].id] }, { label: 'Bears', filter: 'team == "Bears"' }, areas);
    store(host).setSplit(pairSplit(recipe));
    store(host).setMode('heat-difference');
    await w.run(3000);
    for (const v of [anna, old]) {
      const s = store(v).split;
      expect(s.kind === 'categories' && readPairRecipe(s.pair)?.groups.map((g) => g.label)).toEqual(['Hill', 'Bears']);
      expect(store(v).mode).toBe('heat-difference');
    }
    store(host).setMode('team');
    store(host).setSplit({ kind: 'teams' });
    await w.run(3000);
    same('filters');
  });

  it('every group in its own colour, one of them hidden by a member', async () => {
    const recipe = groupsRecipe(['Bears', 'Wolves', 'Foxes'].map((label) => ({ label, filter: `team == "${label}"` })), []);
    store(host).setSplit(groupsSplit(recipe));
    store(host).setMode('heat-teams');
    await w.run(3000);
    store(anna).setSplit(groupsSplit(recipe, [1]));
    await w.run(3000);
    for (const v of [host, anna]) {
      const s = store(v).split;
      expect([store(v).mode, isEachSplit(s), s.kind === 'categories' && s.positive]).toEqual(['heat-teams', true, [1, 3]]);
    }
    store(host).setMode('team');
    store(host).setSplit({ kind: 'teams' });
    await w.run(3000);
    same('filters');
  });

  it('a starting chart changed in the Charts bar replaces it for everyone', async () => {
    const bar = (v: Viewer) => v.bar.barSigns(store(v).dataset, v.signs.useSignStore.getState().signs, [], v.bar.useBar.getState().off).map((s) => s.spec.kind + s.volumeId);
    const before = bar(host);
    expect(before.length).toBeGreaterThan(0);
    host.place.own(host.bar.starters(store(host).dataset!)[0]);
    await w.run(2500);
    expect(bar(host).length).toBe(before.length);
    expect(bar(anna)).toEqual(bar(host));
  });

  it('the finding picked is outlined for everyone', async () => {
    const place = { x: 1, z: 2, radius: 3, floor: 0, ceil: 1, rows: new Int32Array(0), count: 1500, fitted: true, points: Array.from({ length: 1500 }, (_, i) => [100_000 + i, 1000, -200_000 - i] as [number, number, number]) };
    host.highlight.showHighlight('find-1', place, null, () => {});
    await w.run(3500);
    for (const v of [anna, old]) expect(v.highlight.useInsightHighlight.getState().id).toBe('find-1');
    expect(anna.highlight.useInsightHighlight.getState().place?.points.length).toBe(1500);
  });

  it('a starting chart changed and then deleted stays away for everyone', async () => {
    const first = host.bar.starters(store(host).dataset!)[1];
    const id = host.place.own(first);
    await w.run(2000);
    host.signs.useSignStore.getState().remove(id);
    await w.run(3000);
    for (const v of [host, anna]) {
      const shown = v.bar.barSigns(store(v).dataset, v.signs.useSignStore.getState().signs, [], v.bar.useBar.getState().off);
      expect(shown.some((s) => s.id === first.id || s.from === first.id), v.name).toBe(false);
    }
  });

  it('a filter on a column a member has not read yet goes in once it is, and is nobody’s to lose meanwhile', async () => {
    const zones = (v: Viewer) =>
      store(v).filters.flatMap((f) => (f.kind === 'categories' ? f.allowed.map((i) => store(v).dataset!.attrs.find((a) => a.name === 'Zone')!.categories![i]) : []));
    const sent = anna.client.session.view.events.length;
    store(host).setFilters([{ kind: 'categories', column: 'Zone', allowed: [2, 0] }]);
    // Anna's column is still on its way as she filters by a team.
    while (anna.columns.useColumnStore.getState().entries.Zone.state === 'deferred') await w.run(20);
    await w.run(280);
    expect(store(anna).filters).toEqual([]);
    store(anna).setFilters([{ kind: 'teams', allowed: [0] }]);
    await vi.waitFor(async () => {
      await w.run(100);
      expect(anna.columns.useColumnStore.getState().entries.Zone.state).toBe('resident');
    });
    await w.run(4000);
    for (const v of w.viewers) {
      expect(zones(v).sort(), v.name).toEqual(['east', 'north']);
      expect(store(v).filters.some((f) => f.kind === 'teams'), v.name).toBe(true);
    }
    // Reading it is no change of hers.
    expect(anna.client.session.view.events.slice(sent).filter((e) => /send .*filters/.test(e))).toHaveLength(1);
    // Cleared by one, it is gone for all.
    store(anna).setFilters([]);
    await w.run(3000);
    expect(w.viewers.map((v) => store(v).filters.length)).toEqual([0, 0, 0]);
  });

  it('single numbers picked of a column (rounds 3 and 7) are the same numbers for everyone', async () => {
    const column = store(host).dataset!.attrs.find((a) => !a.categories && new Set(a.data).size > 2)!;
    const [a, , b] = [...new Set(column.data)].filter(Number.isFinite).sort((x, y) => x - y);
    store(host).setFilters([{ kind: 'categories', column: column.name, allowed: [a, b] }]);
    await w.run(4000);
    for (const v of w.viewers) expect(store(v).filters, v.name).toEqual([{ kind: 'categories', column: column.name, allowed: [a, b] }]);
    store(anna).setFilters([]);
    await w.run(3000);
    same('filters');
  });

  it('a split by a column’s values means the same values where the column lists them otherwise', async () => {
    store(host).setSplit({ kind: 'categories', column: 'Zone', positive: [0], negative: [2, 1] });
    await w.run(3000);
    const sides = (v: Viewer) => {
      const r = store(v).split;
      if (r.kind !== 'categories') return null;
      const names = r.labels ?? store(v).dataset!.attrs.find((a) => a.name === 'Zone')!.categories!;
      return [r.positive.map((i) => names[i]), r.negative.map((i) => names[i]).sort()];
    };
    for (const v of w.viewers) expect(sides(v), v.name).toEqual([['north'], ['east', 'south']]);
    // Its own places where it has the column: the panel ticks them.
    expect(store(anna).split).not.toHaveProperty('labels');
    store(host).setSplit({ kind: 'teams' });
    await w.run(3000);
    same('filters');
  });

  it('the groups compared: made by one, there for whoever opens the window', async () => {
    const vs = (v: Viewer) => v.versus.useVersus.getState();
    const areas = host.volumes.useVolumeStore.getState().volumes;
    vs(host).set({ groups: [{ id: 'g1', label: 'Hill', filter: 'event == "kill"', areas: [areas[0].id] }, { id: 'g2', label: 'Rest', filter: '', areas: [areas[0].id], outside: true }, { id: 'g3', label: 'All', filter: '' }], ref: 1 });
    await w.run(2500);
    expect(vs(anna).groups.map((g) => [g.label, g.filter, g.areas?.length ?? 0, !!g.outside])).toEqual([['Hill', 'event == "kill"', 1, false], ['Rest', '', 1, true], ['All', '', 0, false]]);
    expect([vs(anna).ref, vs(anna).open]).toEqual([1, false]);
    vs(anna).set({ groups: vs(anna).groups.slice(0, 2) });
    await w.run(2500);
    expect(vs(host).groups.map((g) => g.label)).toEqual(['Hill', 'Rest']);
    // Two numbered alike in one window would be one group to it.
    expect(new Set(vs(anna).groups.map((g) => g.id)).size).toBe(2);
  });

  it('a second round laid over, and how people are drawn', async () => {
    const plan = host.rounds.roundsNow()!;
    host.rounds.goToRound(plan.plan, plan.plan.rounds[1]);
    await w.run(2500);
    host.ghost.clickRound(store(host).dataset!, 2, 1, true);
    host.replay.useReplayStore.setState({ roofs: 'closed' });
    host.people.usePeopleMove.getState().set(false);
    await w.run(2500);
    expect(anna.ghost.ghostOf(anna.ghost.useGhost.getState(), store(anna).dataset)).toBe(2);
    expect([anna.replay.useReplayStore.getState().roofs, anna.people.usePeopleMove.getState().on]).toEqual(['closed', false]);
    host.ghost.dropGhost();
    host.people.usePeopleMove.getState().set(true);
    await w.run(2500);
    expect(anna.ghost.useGhost.getState().round).toBeNull();
    expect(anna.people.usePeopleMove.getState().on).toBe(true);
  });

  it('the debrief opened by one is open for all, and closed again', async () => {
    host.debrief.useDebrief.getState().open();
    await w.run(2500);
    expect(anna.debrief.useDebrief.getState().on).toBe(true);
    anna.debrief.useDebrief.getState().close();
    await w.run(2500);
    expect(host.debrief.useDebrief.getState().on).toBe(false);
  });

  it('a view bigger than a message goes in several, and a slice bigger than one in pieces', async () => {
    const names = Array.from({ length: 2600 }, (_, i) => `матч ${i} на перевале`);
    const choice = host.subset.useMatchSubset.getState().choice;
    for (const v of w.viewers) v.subset.useMatchSubset.setState({ loaded: { ids: names, key: v.subset.dataKey(store(v).dataset!) } as never });
    host.subset.useMatchSubset.setState({ mode: 'whole', choice: { ...choice, order: 'hand', hand: names } });
    await w.run(6000);
    expect(anna.subset.useMatchSubset.getState().choice.hand).toEqual(names);
    expect(w.relay.refused).toEqual([]);
    await calm([anna]);
  });

  it('a member cut off finds what changed meanwhile, and the playback where everyone has it', async () => {
    store(host).setPlaying(true);
    await w.run(3000);
    w.relay.cut(5000, anna.session.useSessionStore.getState().me!);
    host.nearMiss.useNearMiss.getState().set({ on: true, closer: 4 });
    store(host).setFilters([{ kind: 'persons', allowed: [0, 3] }]);
    const v = host.volumes.useVolumeStore.getState().volumes[0];
    host.volumes.useVolumeStore.getState().update(v.id, { name: 'Ridge' });
    await w.run(12_000);
    expect(anna.session.useSessionStore.getState().state).toBe('joined');
    expect([anna.nearMiss.useNearMiss.getState().closer, store(anna).filters.length, anna.volumes.useVolumeStore.getState().volumes[0].name]).toEqual([4, 1, 'Ridge']);
    const at = w.viewers.map((x) => x.engine.live.playhead);
    expect(Math.max(...at) - Math.min(...at), at.join(' ')).toBeLessThan(0.12);
  });

  it('what a member sets just as its line is cut still reaches everyone', async () => {
    const near = (v: Viewer) => v.nearMiss.useNearMiss.getState();
    const { events } = anna.client.session.view;
    const last = events[events.length - 1];
    anna.nearMiss.useNearMiss.getState().set({ closer: 6 });
    // Sent, and lost on the way.
    const sent = () => events.slice(events.lastIndexOf(last) + 1).some((e) => / send .*misses@/.test(e));
    for (let i = 0; i < 100 && !sent(); i++) await w.run(10);
    expect(sent()).toBe(true);
    w.relay.cut(1500, anna.session.useSessionStore.getState().me!);
    // Another setting of the same tab by the host meanwhile stays the host's.
    host.nearMiss.useNearMiss.getState().set({ bystanders: !near(host).bystanders });
    const by = near(host).bystanders;
    await w.run(15_000);
    for (const v of [host, anna]) expect([near(v).closer, near(v).bystanders], v.name).toEqual([6, by]);
    await calm([anna, old]);
  });

  it('two settings of one tab, each set by another while the line of one is cut: both have both', async () => {
    const near = (v: Viewer) => v.nearMiss.useNearMiss.getState();
    const by = !near(anna).bystanders;
    w.relay.cut(1500, anna.session.useSessionStore.getState().me!);
    await w.run(300);
    host.nearMiss.useNearMiss.getState().set({ closer: 8 });
    // Anna's goes out once she is back, before she hears of anything.
    await w.run(600);
    anna.nearMiss.useNearMiss.getState().set({ bystanders: by });
    await w.run(15_000);
    for (const v of [host, anna]) expect([near(v).closer, near(v).bystanders], v.name).toEqual([8, by]);
    await calm([anna, old]);
  });

  it('a pause pressed just as the line is cut leaves nobody standing still alone', async () => {
    const from = host.engine.live.playhead;
    store(host).setPlaying(true);
    await w.run(6000);
    const { events } = anna.client.session.view;
    const last = events[events.length - 1];
    store(anna).setPlaying(false);
    const sent = () => events.slice(events.lastIndexOf(last) + 1).some((e) => / send .*play@/.test(e));
    for (let i = 0; i < 100 && !sent(); i++) await w.run(10);
    expect(sent()).toBe(true);
    w.relay.cut(1500, anna.session.useSessionStore.getState().me!);
    await w.run(20_000);
    expect(store(anna).timeline.playing).toBe(store(host).timeline.playing);
    expect(Math.abs(anna.engine.live.playhead - host.engine.live.playhead)).toBeLessThan(0.12);
    store(host).seek(from);
    await w.run(3000);
    await calm([anna, old]);
  });

  it('who joins late sees all of it at once', async () => {
    const ben = await w.add('Ben', { data: zoned(['north', 'south', 'east']) });
    ben.subset.useMatchSubset.setState({ loaded: host.subset.useMatchSubset.getState().loaded });
    await w.run(10_000);
    for (const k of ['mode', 'filters', 'figures', 'misses', 'areas', 'groups', 'people', 'second', 'debrief', 'matches', 'insight', 'replay']) same(k, [host, ben]);
    expect(ben.volumes.useVolumeStore.getState().volumes.map((x) => x.name)).toEqual(['Ridge']);
    const at = w.viewers.map((x) => x.engine.live.playhead);
    expect(Math.max(...at) - Math.min(...at), at.join(' ')).toBeLessThan(0.12);
    await calm([ben]);
  });

  it('watching, the host sends a trickle: nothing whole goes out again and again', async () => {
    const up = () => Object.values(w.relay.up.get(1)!).reduce((n, x) => n + x.bytes, 0);
    const before = up();
    // A minute with the end of a round in it, which each passes by its own reading of the clock.
    const round = host.rounds.roundsNow()?.round?.number;
    await calm([anna, old, w.viewers[3]], 60_000);
    expect(host.rounds.roundsNow()?.round?.number).not.toBe(round);
    expect((up() - before) / 60).toBeLessThan(1500);
    store(host).setPlaying(false);
    await w.run(2000);
  });

  it('a minute of dragging the timeline, while others change things: nothing refused, and all end where it was let go', async () => {
    const [lo, hi] = host.rounds.playedRange(store(host).dataset, store(host).mode, store(host).team.session);
    for (let i = 0; i < 600; i++) {
      store(host).seek(lo + ((hi - lo) * (1 + Math.sin(i / 20))) / 2);
      if (i % 5 === 0) store(host).patchHeat({ radius: 3 + (i % 50) / 10 });
      if (i % 7 === 0) store(anna).patchHeat({ falloff: 1 + (i % 30) / 10 });
      await w.run(100);
    }
    store(host).seek(lo + (hi - lo) / 3);
    await w.run(3000);
    expect(w.relay.refused).toEqual([]);
    for (const v of w.viewers) expect(v.engine.live.playhead, v.name).toBeCloseTo(lo + (hi - lo) / 3, 2);
    same('heat');
  });

  it('nothing was refused by the server, and the session is at rest', async () => {
    expect(w.relay.refused).toEqual([]);
    await calm([anna, old]);
  });
});
