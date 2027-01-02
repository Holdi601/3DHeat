/**
 * The World map in a session on a bad line (160 ms ± 80 ms each way, 3 % loss), three whole viewers with stores of
 * their own (`together.fixture.ts`): one moment, the same picks, a camera followed smoothly, and nothing refused.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { together, type Together, type Viewer } from './together.fixture';
import { synthRounds } from '../match/roundsSynth';
import type { PlacesMeta } from '../globe/dataHost';
import type { Dataset, GeoReference } from '../state/types';

vi.mock('./identity', () => ({ identity: async () => null, identityHex: () => null, signChallenge: async () => ({ keyPub: new Uint8Array(), keySig: new Uint8Array() }), JOIN_CONTEXT: new Uint8Array() }));

const LENGTH = 600;
/** A flight of ten minutes, placed on the earth. */
const flight = (): Dataset => {
  const d = synthRounds('cs2', [{ name: 'A', rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]) as Dataset;
  return { ...d, geo: { lat0: 42, lon0: 42, projection: 'tangent-plane', east: 'x', north: 'z', up: 'y' } as GeoReference };
};
const rows = (name = 'rows'): PlacesMeta => ({
  kind: 'places', name, count: 100, rows: 100, skipped: 0, weight: -1, order: null, sourceCells: null, unitless: false, credit: null, box: [0, 0, 1, 1], heat: null, time: [0, 100], alt: null,
  columns: [{ name: 'speed', tally: { rows: 100, valued: 100, sum: 1, min: 0, max: 1 } }],
  categories: [{ name: 'Type', labels: ['a', 'b', 'c'] }],
});

let w: Together;
let host: Viewer;
let anna: Viewer;
let ben: Viewer;
const tab = (v: Viewer) => v.race.useRaceStore.getState().tab;
const units = (v: Viewer) => v.units.useGlobeUnits.getState();
const layers = (v: Viewer) => v.layers.useGlobeLayers.getState();

/** The map as `UnitsLayer` keeps it, without a picture: opened from the match's moment unless others are on it, its clock moved on every frame. */
const open = new Set<Viewer>();
const clocks = new Map<Viewer, number[]>();
function frames(ms: number): void {
  for (const v of w.viewers) {
    const c = v.units.unitsClock;
    if (tab(v) === 'globe' && !open.has(v)) {
      open.add(v);
      const d = v.store.useStore.getState().dataset!;
      const recording = { name: d.name, from: 0, to: LENGTH, matches: [], box: [0, 0, 1, 1] as [number, number, number, number] };
      if (c.held()) units(v).set({ recording });
      else {
        const at = 30;
        c.time = c.told = at;
        units(v).set({ recording, at, playing: false });
      }
    } else if (tab(v) !== 'globe') open.delete(v);
    if (!open.has(v)) continue;
    const s = units(v);
    if (s.playing) {
      c.time = Math.min(LENGTH, c.session?.() ?? c.time + (ms / 1000) * s.speed);
      if (Math.abs(c.time - c.told) > 0.2 * s.speed) {
        c.told = c.time;
        s.set({ at: c.time });
      }
    }
    clocks.get(v)?.push(c.time);
  }
}
async function run(ms: number, each?: () => void): Promise<void> {
  for (let t = 0; t < ms; t += 20) {
    each?.();
    await w.run(20);
    frames(20);
  }
}
const same = (key: string) => {
  const x = w.views(key);
  expect(new Set(x).size, `${key}: ${x.join('\n')}`).toBe(1);
};
const spread = () => {
  const t = w.viewers.map((v) => v.units.unitsClock.time);
  return Math.max(...t) - Math.min(...t);
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'], now: 1_800_000_000_000 });
  w = together(undefined, Number(process.env.TOGETHER_SEED ?? 7));
  host = await w.add('host', { host: true, data: flight() });
  anna = await w.add('Anna', { data: flight() });
  ben = await w.add('Ben', { data: flight() });
  await run(6000);
});
afterAll(() => {
  w.close();
  vi.useRealTimers();
});

describe('the World map in a session on a bad line', () => {
  it('opened by one it opens for all, at the same moment', async () => {
    host.race.useRaceStore.getState().setTab('globe');
    await run(3000);
    expect(w.viewers.map(tab)).toEqual(['globe', 'globe', 'globe']);
    expect(w.viewers.map((v) => v.units.unitsClock.time)).toEqual([30, 30, 30]);
  });

  it('played by one it plays for all on one clock, never back, no hops', async () => {
    anna.units.playUnits(true);
    await run(4000);
    expect(w.viewers.map((v) => units(v).playing)).toEqual([true, true, true]);
    for (const v of w.viewers) clocks.set(v, []);
    let worst = 0;
    await run(8000, () => (worst = Math.max(worst, spread())));
    expect(worst).toBeLessThan(0.12);
    for (const [, c] of clocks) for (let i = 1; i < c.length; i++) {
      expect(c[i] - c[i - 1]).toBeGreaterThan(0);
      expect(c[i] - c[i - 1]).toBeLessThan(0.06);
    }
    clocks.clear();
  });

  it('a jump, another speed and a stop are everyone’s', async () => {
    units(ben).set({ at: 200 });
    units(ben).set({ speed: 5 });
    await run(3000);
    expect(units(host).speed).toBe(5);
    expect(host.units.unitsClock.time).toBeGreaterThan(205);
    expect(spread()).toBeLessThan(0.6);
    host.units.playUnits(false);
    await run(3000);
    expect(w.viewers.map((v) => units(v).playing)).toEqual([false, false, false]);
    expect(spread()).toBeLessThan(1e-6);
  });

  it('countries picked, a band, the look and the trails go to all; two changing different things keep both', async () => {
    layers(anna).set({ picked: ['AUT', 'GEO'], lat: [10, 40] });
    layers(ben).patchLook({ height: 30 });
    units(host).set({ trail: 300 });
    layers(host).patchLook({ ramp: 'ice' });
    host.globe.useGlobeStore.getState().setLook('buildings');
    await run(4000);
    same('globe');
    expect(layers(host).picked).toEqual(['AUT', 'GEO']);
    expect([layers(anna).look.height, layers(anna).look.ramp, units(anna).trail, anna.globe.useGlobeStore.getState().look]).toEqual([30, 'ice', 300, 'buildings']);
  });

  it('a bar picked in a chart filters everyone with the same rows; who gets them later, then', async () => {
    const own = (v: Viewer) => ({ data: rows(), from: v.store.useStore.getState().dataset });
    layers(host).set(own(host));
    layers(anna).set(own(anna));
    layers(ben).set(own(ben));
    await run(3000);
    layers(host).patchCharts({ filters: [{ id: 'c0', of: [1] }] });
    layers(host).set({ height: { kind: 'avg', column: 0 } });
    await run(3000);
    expect(layers(anna).charts.filters).toEqual([{ id: 'c0', of: [1] }]);
    expect(layers(anna).height).toEqual({ kind: 'avg', column: 0 });
    expect(layers(ben).charts.filters).toEqual([{ id: 'c0', of: [1] }]);
    expect(layers(ben).missing).toBe(false);
    same('globedata');
    layers(host).patchCharts({ filters: [] });
    await run(2000);
  });

  it('a file of the host’s own: the others read that they do not have it, and get neither its names nor its picks', async () => {
    const file = { data: { ...rows('my own file'), rows: 99 }, from: null };
    layers(host).set(file);
    await run(3000);
    layers(host).patchCharts({ filters: [{ id: 'c0', of: [2] }] });
    await run(3000);
    // Nothing counted wrongly on other rows.
    for (const v of [anna, ben]) {
      expect(layers(v).missing).toBe(true);
      expect(layers(v).charts.filters).toEqual([]);
    }
    // Who opens the same file looks at the same rows, with picks of their own.
    layers(ben).set(file);
    await run(1000);
    expect(layers(ben).missing).toBe(false);
    expect(layers(ben).charts.filters).toEqual([]);
    for (const v of [host, anna, ben]) {
      layers(v).set({ data: rows(), from: v.store.useStore.getState().dataset });
      layers(v).patchCharts({ filters: [] });
    }
    await run(3000);
    same('globedata');
  });

  it('nonsense from a member changes nothing', () => {
    const before = [w.views('globe', [anna])[0], w.views('globedata', [anna])[0]];
    const slices = (anna.client.session.view as unknown as { env: { slices(): { key: string; apply(v: unknown): void }[] } }).env.slices();
    const put = (key: string, v: unknown) => slices.find((s) => s.key === key)!.apply(v);
    for (const v of [null, 7, 'x', [], { look: 'moon', show: 3, colHeight: 1e9, colOpacity: NaN, picked: [1], lat: [40, 10], ring: [1], copiesAt: { __proto__: [1, 1], a: [1] }, unitTrail: 7, match: {} }]) put('globe', v);
    for (const v of [null, { filters: [{ id: 'c0', lo: 1 }] }, { filters: [{ id: '__proto__', of: [1] }] }, { height: { kind: 'sum' } }, { charts: ['window'] }, { filters: Array(50).fill({ id: 'c0', of: [1] }) }, { values: { source: 'net' } }, { gap: -1 }]) put('globedata', v);
    for (const k of ['globeplay', 'globepaths']) for (const v of [null, {}, { playing: 1, speed: 1 }, { playing: true, speed: NaN }]) put(k, v);
    expect([w.views('globe', [anna])[0], w.views('globedata', [anna])[0]]).toEqual(before);
    expect(units(anna).playing).toBe(false);
  });

  it('a camera followed goes along smoothly, never back and never in jumps', async () => {
    const cam = { lat: 42, lon: 179.985, height: 0, range: 5000, heading: 6.2, tilt: 1 };
    let t = 0;
    const shown: number[][] = [];
    let last = 0;
    anna.globeLive.mirrorGlobe(1, performance.now());
    const hostId = host.session.useSessionStore.getState().me!;
    await run(6000, () => {
      t += 0.02;
      // East over the date line at 500 m/s, turning through north, out.
      host.globeView.globeView.cam = { ...cam, lon: ((cam.lon + (t * 500) / 82_500 + 180) % 360) - 180, heading: (cam.heading + t * 0.05) % (2 * Math.PI), range: cam.range * (1 + t / 10) };
      host.globeView.globeView.at = performance.now();
      if (!anna.globeLive.mirrorGlobe(hostId, performance.now())) return;
      const c = anna.globeView.globeView.lead!(performance.now())?.cam;
      if (c && ++last > 100) shown.push([c.lon < 0 ? c.lon + 360 : c.lon, Math.log(c.range), c.heading]);
    });
    expect(shown.length).toBeGreaterThan(150);
    const step = shown.slice(1).map((c, i) => ((c[0] - shown[i][0]) * 82_500) / 10);
    // 10 m a frame, all the way.
    expect(Math.min(...step)).toBeGreaterThan(0.05);
    expect(Math.max(...step)).toBeLessThan(2);
    // Crossed, and less than a second behind.
    const real = host.globeView.globeView.cam!.lon + 360;
    expect(real).toBeLessThan(181);
    expect((real - shown[shown.length - 1][0]) * 82_500).toBeLessThan(500);
    // It stops: the follower stops there too, not past it.
    const end = host.globeView.globeView.cam!;
    await run(4000, () => {
      host.globeView.globeView.at = performance.now();
      anna.globeView.globeView.lead!(performance.now());
    });
    const c = anna.globeView.globeView.lead!(performance.now())!.cam;
    expect(Math.abs(c.lon - end.lon) * 82_500).toBeLessThan(0.1);
    expect(c.range).toBeCloseTo(end.range, 0);
  });

  it('a camera on a unit: the follower goes along with the same unit on its own map, and is free again at once', async () => {
    const names = host.store.useStore.getState().dataset!.personLabels;
    const hostId = host.session.useSessionStore.getState().me!;
    units(host).set({ picked: 1, follow: true, target: 2 });
    host.globeView.globeView.state = { mode: 'target', numbers: [220, 1, 1.2, 0, 0, 0, 0, 0] };
    await run(2000, () => anna.globeLive.mirrorGlobe(hostId, performance.now()));
    expect([units(anna).picked, units(anna).follow, units(anna).target, anna.replay.useReplayStore.getState().followMode]).toEqual([1, true, 2, 'target']);
    expect(anna.globeView.globeView.lead!(performance.now())!.look![0]).toBeCloseTo(220, 1);
    expect(anna.globeLive.globeOwnChange()).toBe(false);
    // Ben follows nobody: his map is left alone.
    expect(units(ben).follow).toBe(false);
    units(anna).set({ picked: 3 });
    expect(anna.globeLive.globeOwnChange()).toBe(true);
    anna.globeLive.releaseGlobe();
    expect([units(anna).picked, anna.globeView.globeView.lead]).toEqual([3, null]);
    units(host).set({ picked: null, follow: false, target: null });
    host.globeView.globeView.state = null;
    expect(names.length).toBeGreaterThan(3);
  });

  it('a pointer is seen by the others, and goes when it leaves', async () => {
    const who = (id: number) => ({ name: `m${id}`, colour: '#fff' });
    host.globeView.globeView.pointer = [42, 43, 100];
    await run(1500);
    const seen = ben.globeLive.globePointers(performance.now(), who);
    expect(seen).toHaveLength(1);
    expect(seen[0].lat).toBeCloseTo(42, 6);
    host.globeView.globeView.pointer = null;
    await run(1500);
    expect(ben.globeLive.globePointers(performance.now(), who)).toEqual([]);
  });

  it('with a file of its own on the map, where one looks and points is seen once it says so, and only for that file', async () => {
    const who = (id: number) => ({ name: `m${id}`, colour: '#fff' });
    const me = host.session.useSessionStore.getState().me!;
    const was = { data: layers(host).data, from: layers(host).from };
    const seen = () => [ben.globeLive.globePointers(performance.now(), who).length, ben.globeLive.onGlobe().includes(me)];
    host.globeView.globeView.pointer = [42, 43, 100];
    await run(1500);
    expect(seen()).toEqual([1, true]);
    layers(host).set({ data: rows('mine'), from: null });
    await run(2000);
    expect(seen()).toEqual([0, false]);
    host.globeOwn.useGlobeYes.setState({ yes: host.globeOwn.ownOnMap() });
    await run(2000);
    expect(seen()).toEqual([1, true]);
    layers(host).set({ data: rows('mine'), from: null });
    await run(2000);
    expect(seen()).toEqual([0, false]);
    host.globeView.globeView.pointer = null;
    layers(host).set(was);
    await run(3000);
    expect(seen()).toEqual([0, true]);
  });

  it('one who goes back takes everyone back, and one who keeps the tab to itself nobody', async () => {
    ben.client.session.setSync({ own: ['tab'] });
    ben.race.useRaceStore.getState().setTab('match');
    await run(2000);
    expect(w.viewers.map(tab)).toEqual(['globe', 'globe', 'match']);
    host.race.useRaceStore.getState().setTab('match');
    await run(3000);
    expect(tab(anna)).toBe('match');
  });

  it('nothing was refused by the server, and the session is at rest', async () => {
    expect(w.relay.refused).toEqual([]);
    const before = w.viewers.map((v) => v.client.session.view.resyncs.length);
    await run(12_000);
    w.viewers.forEach((v, i) => expect(v.client.session.view.resyncs.slice(before[i]), v.name).toEqual([]));
  });
});
