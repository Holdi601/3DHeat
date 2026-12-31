import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dataset, type Row } from '../../damage/testRows';
import { ridersOf, type Riders } from '../../data/riders';
import type { Dataset } from '../../state/types';
import { emptyPose, evaluateTrack } from '../../render/gpuTracks/evaluate';
import { RIDE_OPEN } from '../../render/gpuTracks/moreWords';
import { FLAG_PERSON, gpuTrackStore, TRACK_U32, wholeHere, type GpuTrackStore } from '../../render/gpuTracks/store';
import { drives, match, noVehicles, vehicles } from '../../render/gpuTracks/testRiders';
import { LeanAssembler, planJobs, stripTrackStrings, restoreTrackStrings, type LeanBuilt } from './assemble';
import { leanStore } from './load';
import { leanLooksOut, leanRiders } from './more';
import { scanPass1, scanPass2, type Columns } from './scan';
import { leanSpec } from './spec';

type Table = Record<string, (string | number)[]>;
const slice = (c: Table, a: number, b: number): Columns => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.slice(a, b)]));

/** A table loaded as an overlay, in pieces of `group` rows that come back in the order `turn` puts them. */
function load(c: Table, group = 1e9, turn = (j: number[]) => j): LeanBuilt {
  const columns = Object.keys(c);
  const n = c.time.length;
  const numeric = columns.map((k) => c[k].every((v) => typeof v === 'number'));
  const hints = JSON.stringify({ axes: { up: 'y' }, columns: { x: 'x', y: 'y', z: 'z', time: 'time', timeUnit: 'seconds', personId: 'who', teamId: 'side', sessionId: 'match', lookMode: 'vector', dirX: 'dirX', dirY: 'dirY', dirZ: 'dirZ' } });
  const s = leanSpec({ columns, rows: Array.from({ length: Math.min(50, n) }, (_, i) => columns.map((k) => String(c[k][i]))), numeric, hints, timestamps: [] });
  if (!s.ok) throw new Error(s.reason);
  const groups: number[] = [];
  for (let i = 0; i < n; i += group) groups.push(Math.min(group, n - i));
  const files = [{ name: 'one.parquet', rowGroups: groups }];
  const jobs = planJobs(files, group);
  const asm = new LeanAssembler(files, jobs, s.spec, false);
  const order = turn(jobs.map((_, j) => j));
  for (const j of order) asm.addPass1(j, scanPass1(slice(c, jobs[j].rowStart, jobs[j].rowEnd), jobs[j].rowEnd - jobs[j].rowStart, s.spec, jobs[j].rowStart, asm.levels));
  asm.plan(1e9);
  for (const j of order) {
    const inp = asm.pass2Input(j);
    asm.addPass2(j, scanPass2(slice(c, jobs[j].rowStart, jobs[j].rowEnd), jobs[j].rowEnd - jobs[j].rowStart, s.spec, inp.base, inp.alloc, inp.level));
  }
  const b = asm.finish('test');
  // As it goes to the page.
  stripTrackStrings(b);
  restoreTrackStrings(b);
  return b;
}

/** A dataset's rows as a file's columns, of the match `name`, everything `dx` further on and `dt` later. */
function table(d: Dataset, name: string, dx = 0, dt = 0): Table {
  const at = Array.from({ length: d.count }, (_, i) => i);
  return {
    time: at.map((i) => d.time![i] + dt),
    match: at.map(() => name),
    side: at.map(() => 'A'),
    who: at.map((i) => d.personLabels[d.personId![i]]),
    x: at.map((i) => d.px[i] + dx),
    y: at.map((i) => d.py[i]),
    z: at.map((i) => d.pz[i]),
    dirX: at.map((i) => Math.sin(d.yaw![i])),
    dirY: at.map(() => 0),
    dirZ: at.map((i) => -Math.cos(d.yaw![i])),
    ...Object.fromEntries(d.attrs.map((a) => [a.name, at.map((i) => (a.categories ? a.categories[a.data![i]] : a.data![i]))])),
  };
}
const joined = (...t: Table[]): Table => Object.fromEntries(Object.keys(t[0]).map((k) => [k, t.flatMap((x) => x[k])]));
const track = (b: LeanBuilt, who: string, name: string) => b.trackKey.findIndex((k, i) => k === who && b.trackMatch[i] === name);

/** Everybody of `d` is drawn by the overlay's tracks as the full load draws them: where, as what, sitting, or not at all. */
function alike(b: LeanBuilt, s: GpuTrackStore, d: Dataset, name: string, dx = 0): { rode: number; inside: number; turned: number } {
  const g = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
  const [mine, theirs] = [emptyPose(), emptyPose()];
  const seen = { rode: 0, inside: 0, turned: 0 };
  for (let p = 0; p < d.personLabels.length; p++) {
    const i = track(b, d.personLabels[p], name);
    const j = g.trackOf[p];
    for (let k = 0; k <= 48; k++) {
      // Just past each row, and between them.
      const t = k / 4 + (k < 48 ? 0.004 : 0);
      const says = `${d.personLabels[p]} at ${t}`;
      const [a, c] = [evaluateTrack(s, i, t, Infinity, mine), evaluateTrack(g, j, t, Infinity, theirs)];
      expect(a, says).toBe(c);
      if (!a) continue;
      expect(mine.inside, says).toBe(theirs.inside);
      expect(mine.ride > 0, says).toBe(theirs.ride > 0);
      expect(mine.next, says).toBe(theirs.next);
      const [x, y] = [s.trackData[mine.look + 3], g.trackData[theirs.look + 3]];
      expect(s.meshes[x & 0xffff].count, says).toBe(g.meshes[y & 0xffff].count);
      expect(s.trackData[mine.look + 5] & FLAG_PERSON, says).toBe(g.trackData[theirs.look + 5] & FLAG_PERSON);
      if (!mine.inside) {
        expect(Math.hypot(mine.x - dx - theirs.x, mine.y - theirs.y, mine.z - theirs.z), says).toBeLessThan(0.15);
      } else seen.inside++;
      if (mine.ride) {
        seen.rode++;
        expect(s.trackData[mine.ride] & RIDE_OPEN, says).toBe(g.trackData[theirs.ride] & RIDE_OPEN);
      }
      if (mine.look !== i * TRACK_U32) seen.turned++;
    }
  }
  return seen;
}

const names = (d: { personLabels: string[] }, r: Riders | null) =>
  [...(r?.byRider.values() ?? [])].flat().map((x) => [d.personLabels[x.rider], d.personLabels[x.vehicle] ?? '', x.name, x.seat, x.moves, x.t0, x.t1]).sort((a, b) => String(a).localeCompare(String(b)));

describe('who sits in what in an overlay of many matches', () => {
  beforeAll(vehicles);
  afterAll(noVehicles);

  it('people sit on the truck of their own match, or are left out inside it, as in a match loaded in full', () => {
    const [open, van] = [match('madeup-open-truck'), match('madeup-van')];
    for (const group of [1e9, 40, 9]) {
      const b = load(joined(table(open, 'one'), table(van, 'two', 500, 100)), group);
      const s = leanStore(b, 'team');
      const first = alike(b, s, open, 'one');
      expect(first.rode).toBe(5 * 24);
      expect(first.inside).toBeLessThan(first.rode);
      const second = alike(b, s, van, 'two', 500);
      expect(second.inside).toBe(second.rode);
      expect(b.changes).toBe(false);
      // Coloured by their match: the same seats.
      const again = leanStore(b, 'group');
      expect(again.rides!.count).toBe(s.rides!.count);
      expect(alike(b, again, open, 'one')).toEqual(first);
    }
  });

  it('a player is what they are then: on foot, their helicopter, on foot, their truck with people on it', () => {
    const d = drives();
    for (const [group, turn] of [[1e9, undefined], [17, undefined], [17, (j: number[]) => [...j].reverse()], [6, (j: number[]) => [...j.filter((x) => x % 2), ...j.filter((x) => !(x % 2))]]] as const) {
      const b = load(joined(table(d, 'one'), table(d, 'two', 300, 50)), group, turn);
      expect(b.changes).toBe(true);
      const s = leanStore(b, 'team');
      for (const [name, dx] of [['one', 0], ['two', 300]] as const) {
        const seen = alike(b, s, d, name, dx);
        expect(seen.turned).toBeGreaterThan(10);
        expect(seen.rode).toBeGreaterThan(10);
      }
      // The overlay's own rows say it too, and where it was.
      const kinds = b.dataset.attrs.find((a) => a.name === 'Figure')!;
      const ann = track(b, 'Ann', 'one');
      const rows = Array.from({ length: b.dataset.count }, (_, r) => r).filter((r) => b.dataset.personId![r] === ann);
      expect(rows.map((r) => [Math.round(b.dataset.time![r] * 100) / 100, kinds.categories![kinds.data![r]], Math.round(b.dataset.px[r])])).toEqual([[0, 'soldier', 0], [3, 'madeup-heli', 12], [6, 'soldier', 24], [8, 'madeup-open-truck', 32], [11, 'soldier', 44], [12, 'soldier', 48]]);
    }
  });

  it('leaves the table of an overlay nobody rides or changes in as it was', () => {
    const t = table(match('madeup-van'), 'one');
    const on = t.Figure.map((_, i) => i).filter((i) => t.RidingUnit[i] === '' && Number(t.time[i]) < 2);
    const b = load(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, on.map((i) => v[i])])));
    expect(b.rides).toBeNull();
    const s = leanStore(b, 'team');
    expect(s.trackData).toBe(b.trackData);
    expect(s.rides ?? null).toBeNull();
  });

  // Made-up rows in the shape of the converters' tables (`data/riders.test.ts`).
  const events = (hatch: boolean): Row[] => {
    const rows: Row[] = [];
    const veh = { who: 'BTR 3', type: 'Vehicle', vehicle: 'BTR', entity: 3, vehicleId: 3, seat: '', seatName: '', states: '' };
    const foot = (who: string, entity: number) => ({ event: 'position', who, type: 'Soldier', vehicle: '', entity, vehicleId: -1, seat: '', seatName: '', states: 'stand' });
    const seated = (who: string, entity: number, seat: string, seatName: string, states = '') => ({ event: 'seated', who, type: 'Soldier', vehicle: 'BTR', entity, vehicleId: 3, seat, seatName, states });
    for (let t = 0; t <= 20; t++) {
      rows.push({ time: t, event: 'vehicle', ...veh });
      rows.push({ time: t, ...(t < 2 ? foot('Ann', 0) : seated('Ann', 0, 'PILOT', 'Driver')) });
      rows.push({ time: t, ...seated('Gus', 1, 'TURRET', 'Gunner', hatch && t >= 5 ? 'seated turnedOut' : 'seated') });
      rows.push({ time: t, ...(t < 6 || t > 15 ? seated('Pat', 2, 'CARGO', '') : foot('Pat', 2)) });
      if (t === 9) rows.push({ time: t, event: 'damaged', ...veh, type: 'Event' });
    }
    return rows;
  };
  const table2 = (rows: Row[], name: string, dt = 0): Table => ({
    ...Object.fromEntries(['who', 'event', 'type', 'vehicle', 'entity', 'vehicleId', 'seat', 'seatName', 'states'].map((k) => [k, rows.map((r) => r[k] as string | number)])),
    time: rows.map((r) => r.time + dt),
    match: rows.map(() => name),
    side: rows.map(() => 'A'),
    x: rows.map((r) => r.time),
    y: rows.map(() => 0),
    z: rows.map((r) => Number(r.entity)),
    dirX: rows.map(() => 1),
    dirY: rows.map(() => 0),
    dirZ: rows.map(() => 0),
  });

  it('reads the seats of files that log ids and events, each match with its own ids', () => {
    const rows = events(true);
    const d = Object.assign(dataset(rows), { timeSorted: true });
    const want = names(d, ridersOf(d));
    expect(want).toHaveLength(4);
    for (const group of [1e9, 30, 7]) {
      const b = load(joined(table2(rows, 'one'), table2(rows, 'two', 1000)), group);
      const r = wholeHere(leanRiders(b))!;
      const all = names({ personLabels: b.dataset.personLabels }, r);
      for (const m of ['one', 'two']) expect(all.filter((x) => String(x[0]).endsWith(m)).map((x) => [String(x[0]).split(' · ')[0], String(x[1]).split(' · ')[0], ...x.slice(2)])).toEqual(want);
      expect(all.filter((x) => String(x[0]).split(' · ')[1] !== String(x[1]).split(' · ')[1])).toEqual([]);
      expect(b.rides!.count).toBeLessThan(2 * 20);
      const out = leanLooksOut(b)!;
      const gus = track(b, 'Gus', 'two');
      expect([out(gus, 4), out(gus, 6), out(track(b, 'Ann', 'two'), 6)]).toEqual([false, true, false]);
    }
    expect(leanLooksOut(load(table2(events(false), 'one')))).toBeNull();
  });
});
