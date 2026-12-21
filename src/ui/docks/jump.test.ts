import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Engine } from '../../render/engine';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import type { AttributeColumn, Dataset } from '../../state/types';
import { useBookmarkStore } from '../replay/bookmarks';
import { stepEvent } from '../replay/eventStep';
import { useShell } from '../shell/shellStore';
import { bookmarkList, jumpSteps, kindInForce, kindsOfEvent, kindsThere, stopFrom, useJump, type JumpLists } from './jump';
import { bookmarkAt, toggleBookmark } from './TimeParts';

let made = 0;
/** One row an event: `[time, name, person, other, session]`. */
function data(rows: [number, string, number, string?, number?][]): Dataset {
  const cat = (name: string, of: string[]): AttributeColumn => {
    const categories = [...new Set(['', ...of])];
    return { name, kind: 'category', data: Uint32Array.from(of.map((x) => categories.indexOf(x))), categories, min: 0, max: categories.length } as unknown as AttributeColumn;
  };
  const n = rows.length;
  return {
    id: `made up ${++made}`,
    name: 'made up',
    count: n,
    px: Float32Array.from(rows, (_, i) => i),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r[0]),
    sessionId: Uint32Array.from(rows, (r) => r[4] ?? 0),
    personId: Uint32Array.from(rows, (r) => r[2]),
    personLabels: ['Juno', 'Mara', 'Nyx'],
    sessionLabels: ['a', 'b'],
    attrs: [cat('event', rows.map((r) => r[1])), cat('other', rows.map((r) => r[3] ?? ''))],
    timeRange: [0, 100],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: n, maxY: 0, maxZ: 0 },
  } as unknown as Dataset;
}
const listsOf = (d: Dataset, session = 0, mine: string | null = null): JumpLists => {
  const g = jumpSteps(d, session, mine, null);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};
const times = (l: JumpLists, k: keyof JumpLists) => [...l[k].times];

const MATCH: Parameters<typeof data>[0] = [
  [5, 'shot', 0, 'Nyx'],
  [5.5, 'shot', 0, 'Nyx'],
  [10, 'kill', 0, 'Nyx'],
  [10, 'death', 2, 'Juno'],
  [20, 'plant', 1],
  [30, 'flashbang', 1],
  [40, 'kill', 2, 'Mara'],
  [40, 'death', 1, 'Nyx'],
  [60, 'death', 0, 'Nyx'],
  [70, 'kill', 1, 'Nyx', 1],
];

beforeAll(() => void vi.stubGlobal('window', globalThis));
beforeEach(() => {
  useShell.setState({ layout: 'docks' });
  useJump.setState({ heat: { kind: 'kills', lead: 3, camera: true }, match: { kind: 'kills', lead: 3, camera: true } });
  useBookmarkStore.setState({ key: null, list: [] });
  useReplayStore.setState({ follow: null, followUnit: null, selected: null, eventKinds: null });
});
afterEach(() => {
  useShell.setState({ layout: 'classic' });
  useStore.setState({ dataset: null, mode: 'heat-simple' });
});

describe('the kinds of event the arrows go through', () => {
  it('sorts the games\' own words', () => {
    for (const n of ['shot', 'gun_shot', 'launch', 'shots fired']) expect(kindsOfEvent(n)).toEqual(['shots']);
    for (const n of ['plant', 'bomb_defused', 'defuse', 'objective_captured', 'c4_explode', 'flag']) expect(kindsOfEvent(n)).toEqual(['objectives']);
    for (const n of ['flashbang', 'smoke', 'hegrenade', 'gadget_deploy', 'molotov']) expect(kindsOfEvent(n)).toEqual(['gadgets']);
    for (const n of ['kill', 'death', 'smoke_puff', 'spawn', 'shotgun_pickup']) expect(kindsOfEvent(n)).toEqual([]);
  });

  it('counts each knock-out once though the file tells it twice, and only the match played', () => {
    const l = listsOf(data(MATCH));
    expect(times(l, 'kills')).toEqual([10, 40, 60]);
    expect(times(l, 'objectives')).toEqual([20]);
    expect(times(l, 'gadgets')).toEqual([30]);
    expect(times(listsOf(data(MATCH), -1), 'kills')).toHaveLength(4 - 1);
    // Without deaths the kills are the knock-outs.
    expect(times(listsOf(data(MATCH.filter((r) => r[1] !== 'death')), 1), 'kills')).toEqual([70]);
  });

  it('takes a burst as one stop', () => {
    expect(times(listsOf(data(MATCH)), 'shots')).toEqual([5]);
  });

  it('knows one\'s own: what one did and what was done to one', () => {
    const d = data(MATCH);
    // By the name on the other side as well: the kill of Mara at 40 is Mara's too.
    const l = listsOf(d, 0, '#1');
    expect(times(l, 'mine')).toEqual([20, 30, 40]);
    expect(times(listsOf(d), 'mine')).toEqual([]);
  });

  it('lists only the kinds there are, the gadgets only in games with rounds, and falls back when the one picked is missing', () => {
    const l = listsOf(data(MATCH));
    expect(kindsThere(l, [], true)).toEqual(['kills', 'shots', 'objectives', 'gadgets', 'all']);
    expect(kindsThere(l, [{ time: 1 }], false)).toEqual(['kills', 'shots', 'objectives', 'bookmarks', 'all']);
    expect(kindInForce('mine', ['kills', 'all'])).toBe('kills');
    expect(kindInForce('all', ['kills', 'all'])).toBe('all');
    expect([...bookmarkList(l, [{ time: 9 }, { time: 2 }]).times]).toEqual([2, 9]);
  });
});

describe('the jump', () => {
  it('goes on from a stop, and past the last to the first', () => {
    const t = [10, 40, 60];
    expect(stopFrom(t, 0, true)).toBe(0);
    expect(stopFrom(t, 10, true)).toBe(1);
    expect(stopFrom(t, 60, true)).toBe(0);
    expect(stopFrom(t, 40, false)).toBe(0);
    expect(stopFrom(t, 10, false)).toBe(2);
    expect(stopFrom([], 0, true)).toBe(-1);
  });

  const at = () => useStore.getState().timeline.playhead;
  const put = (d: Dataset, mode: 'heat-simple' | 'team', timeline = {}) => useStore.setState((s) => ({ dataset: d, mode, team: { ...s.team, session: 0 }, timeline: { ...s.timeline, mode: 'play', window: 'cumulative', playhead: 0, ...timeline } }));

  it('lands before the event, and the next press goes on from the event though the time is before it', async () => {
    put(data(MATCH), 'team');
    expect(await stepEvent(null, true)).toBe(true);
    expect(at()).toBe(7);
    await stepEvent(null, true);
    expect(at()).toBe(37);
    await stepEvent(null, false);
    expect(at()).toBe(7);
    // Played on past the event: back is to this one again.
    useStore.getState().seek(12);
    await stepEvent(null, false);
    expect(at()).toBe(7);
  });

  it('keeps the kind and the lead for each tab', async () => {
    useJump.getState().patch('match', { kind: 'objectives', lead: 0 });
    put(data(MATCH), 'team');
    await stepEvent(null, true);
    expect(at()).toBe(20);
    put(data(MATCH), 'heat-simple');
    await stepEvent(null, true);
    expect(at()).toBe(7);
  });

  it('turns a heat of whole matches into one up to now', async () => {
    put(data(MATCH), 'heat-simple', { mode: 'all', window: 'lifetime' });
    await stepEvent(null, true);
    expect(useStore.getState().timeline).toMatchObject({ mode: 'play', window: 'cumulative' });
  });

  it('leaves the camera with the one followed', async () => {
    put(data(MATCH), 'team');
    useReplayStore.setState({ follow: 0, followUnit: 'Juno' });
    // Any use of the camera would throw: the clock alone is read.
    const engine = { live: { playhead: 0 } } as unknown as Engine;
    expect(await stepEvent(engine, true)).toBe(true);
    expect(at()).toBe(7);
    useReplayStore.setState({ follow: null, followUnit: null });
    useJump.getState().patch('match', { camera: false });
    expect(await stepEvent(engine, true)).toBe(true);
  });

  it('holds no recording: a closed one could never go', () => {
    const src = readFileSync(join(__dirname, 'jump.ts'), 'utf8');
    expect(src).toMatch(/let landed: \{ of: string;/);
    expect(src).toMatch(/const kept = new WeakMap/);
  });
});

describe('the bookmark button', () => {
  it('sets one where the time stands, and takes it away at the same place', () => {
    const d = data(MATCH);
    const engine = {
      live: { playhead: 50 },
      cameraPose: () => ({ position: { x: 1, y: 2, z: 3 }, forward: { x: 0, y: 0, z: -1 } }),
    } as unknown as Engine & { live: { playhead: number } };
    toggleBookmark(engine, d, 100);
    expect(useBookmarkStore.getState().list.map((b) => b.time)).toEqual([50]);
    engine.live.playhead = 52;
    toggleBookmark(engine, d, 100);
    expect(useBookmarkStore.getState().list).toHaveLength(2);
    engine.live.playhead = 50.7;
    toggleBookmark(engine, d, 100);
    expect(useBookmarkStore.getState().list.map((b) => b.time)).toEqual([52]);
    expect(bookmarkAt([{ time: 1 }, { time: 1.5 }], 1.4, 100)).toEqual({ time: 1.5 });
  });
});
