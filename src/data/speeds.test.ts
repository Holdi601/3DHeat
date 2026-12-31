/**
 * Nothing goes faster than it can: the speed the viewer shows (`flightSeries`' ground speed) of every unit of a match
 * against what such a thing can reach, by what the file says it is doing at that moment - a person in a vehicle goes as
 * fast as the vehicle, a hero on a zip line, dashing or under haste faster than one who walks.
 *
 * With `HEAT3D_SPEED_FILES` (files separated by `;`) the same is measured on real matches of this PC and written to
 * `HEAT3D_SPEED_OUT`: one line a file and kind, with the share of the time over the limit. Those files are never in the
 * repository.
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dataset, type Row } from '../damage/testRows';
import type { Dataset } from '../state/types';
import { domainAt, domainOf } from '../ui/replay/kindFields';
import { autoMap } from './automap';
import { flightSeries, personRows } from './flight';
import { ingestFiles } from './ingestFiles';
import { tablesOf } from './loader';
import { rowReader } from './packed';
import { ZIPLINE_COLUMNS } from './postureColumns';
import { rideAt, ridersOf } from './riders';
import { previewSource } from './sourcePreview';

/** Kilometres an hour. */
const LIMIT = { person: 40, hero: 60, dash: 140, zip: 300, ground: 115, sea: 110, helicopter: 420, air: 3000, car: 480 } as const;
type Kind = keyof typeof LIMIT;

/** Seconds after a dash, a jump or a cast in which a hero still flies on from it. */
const AFTER = 1.5;
const DASH = /dash|jump|mantle|boost|charge|leap|blink|haste|force|speed|melee|slide|flip|pull|tether|rope/i;

/** What the person is doing at `t`, for the limit: by the file, not by the speed. */
function kindsOf(d: Dataset): (person: number) => (t: number, row: number) => Kind {
  const riders = ridersOf(d);
  const hero = d.attrs.some((a) => /^hero$/i.test(a.name));
  const zip = d.attrs.find((a) => a.kind === 'number' && (ZIPLINE_COLUMNS as readonly string[]).includes(a.name.toLowerCase()));
  const zipAt = zip ? rowReader(zip) : null;
  const flag = d.attrs.find((a) => a.kind === 'number' && /^airborne$/i.test(a.name));
  const airborne = flag ? rowReader(flag) : null;
  const ev = d.attrs.find((a) => a.kind === 'category' && /^event$/i.test(a.name));
  const text = d.attrs.find((a) => a.kind === 'category' && /^(text|ability)$/i.test(a.name));
  const type = d.attrs.find((a) => a.kind === 'category' && /^type$/i.test(a.name));
  const idx = personRows(d)!;
  return (p) => {
    // Who has ridden anywhere is somebody, whatever their first row was about.
    const domain = riders?.byRider.has(p) ? 'person' : domainOf(d, p);
    const first = idx.rows[idx.start[p]];
    const heli = /heli/i.test(type?.categories?.[rowReader(type)(first)] ?? '');
    const own: Kind = domain === 'person' ? (hero ? 'hero' : 'person') : domain === 'air' && heli ? 'helicopter' : domain;
    if (own !== 'hero') {
      return (t) => {
        const ride = own === 'person' ? rideAt(riders, p, t) : null;
        if (!ride) return own;
        const of = ride.vehicle >= 0 ? domainOf(d, ride.vehicle) : domainAt(d, p, t);
        return of === 'air' ? 'air' : of === 'sea' ? 'sea' : 'ground';
      };
    }
    // The moments that carry a hero on: a cast by its name, a modifier of speed until it ends.
    const at: number[] = [];
    const spans: [number, number][] = [];
    const open = new Map<string, number>();
    if (ev && text) {
      const e = rowReader(ev);
      const w = rowReader(text);
      for (let i = idx.start[p]; i < idx.start[p + 1]; i++) {
        const r = idx.rows[i];
        const what = ev.categories![e(r)];
        const word = text.categories![w(r)] ?? '';
        const t = d.time![r];
        if (what === 'ability') at.push(t);
        else if (what === 'modifier' && DASH.test(word)) open.set(word, t);
        else if (what === 'modifier_end' && open.has(word)) {
          spans.push([open.get(word)!, t + AFTER]);
          open.delete(word);
        }
      }
      for (const t of open.values()) spans.push([t, Infinity]);
    }
    // Which rows say zip line or in the air, with their times.
    const zips: number[] = [];
    const airs: number[] = [];
    for (let i = idx.start[p]; i < idx.start[p + 1]; i++) {
      const r = idx.rows[i];
      if (zipAt && zipAt(r) > 0) zips.push(d.time![r]);
      if (airborne && airborne(r) > 0) airs.push(d.time![r]);
    }
    const near = (l: number[], t: number, before: number) => {
      let lo = 0;
      let hi = l.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (l[mid] <= t + 0.6) lo = mid + 1;
        else hi = mid;
      }
      return lo > 0 && t - l[lo - 1] <= before;
    };
    return (t) => (near(zips, t, AFTER) ? 'zip' : near(at, t, AFTER) || near(airs, t, AFTER) || spans.some(([a, b]) => a - 0.6 <= t && t <= b) ? 'dash' : 'hero');
  };
}

interface Over {
  kind: Kind;
  /** Seconds measured, seconds over the limit, and the fastest, km/h. */
  seconds: number;
  over: number;
  most: number;
  who: Set<number>;
}

/** Every person's shown speed against its limit, once a second. */
function speedsOver(d: Dataset, most = 400): Over[] {
  const out = new Map<Kind, Over>();
  const kind = kindsOf(d);
  const idx = personRows(d)!;
  const persons = d.personLabels.map((_, p) => p).filter((p) => idx.start[p + 1] - idx.start[p] > 10);
  // A big battle: people spread evenly over it.
  const step = Math.max(1, persons.length / most);
  for (let k = 0; k < persons.length; k += step) {
    const p = persons[Math.floor(k)];
    const s = flightSeries(d, p);
    const v = s?.values.gs;
    if (!s || !v) continue;
    const at = kind(p);
    let last = -Infinity;
    for (let i = 0; i < s.time.length; i++) {
      if (s.time[i] - last < 1 || !Number.isFinite(v[i])) continue;
      last = s.time[i];
      const w = at(s.time[i], s.rows[i]);
      let o = out.get(w);
      if (!o) out.set(w, (o = { kind: w, seconds: 0, over: 0, most: 0, who: new Set() }));
      const kmh = v[i] * 3.6;
      o.seconds++;
      if (kmh > o.most) o.most = kmh;
      if (kmh > LIMIT[w]) {
        o.over++;
        o.who.add(p);
      }
    }
  }
  return [...out.values()];
}

/** A track along x at `kmh`, a row every half second. */
function along(who: string, from: number, to: number, kmh: number, x: number, more: Row | Record<string, string | number>): (Row & { at: number })[] {
  const out: (Row & { at: number })[] = [];
  for (let t = from; t < to; t += 0.5) out.push({ ...more, time: t, who, at: x + ((t - from) * kmh) / 3.6 });
  return out;
}
function placed(rows: (Row & { at: number })[]): Dataset {
  rows.sort((a, b) => a.time - b.time);
  const d = dataset(rows.map(({ at: _, ...r }) => r as Row));
  rows.forEach((r, i) => (d.px[i] = r.at));
  return Object.assign(d, { timeSorted: true, metresPerUnit: 1 });
}

describe('how fast things go, by what they do', () => {
  it('somebody in a truck goes as fast as the truck, and is measured as one on foot again after', () => {
    const d = placed([
      ...along('Ann', 0, 20, 5, 0, { event: 'position', type: 'Soldier', entity: 1, vehicleId: -1, vehicle: '' }),
      ...along('Ann', 20, 60, 70, 28, { event: 'seated', type: 'Soldier', entity: 1, vehicleId: 9, vehicle: 'M923A1', seat: 'CARGO' }),
      ...along('M923A1 9', 0, 20, 0, 28, { event: 'vehicle', type: 'Vehicle', entity: 9, vehicleId: 9, vehicle: 'M923A1' }),
      ...along('M923A1 9', 20, 60, 70, 28, { event: 'vehicle', type: 'Vehicle', entity: 9, vehicleId: 9, vehicle: 'M923A1' }),
    ]);
    const o = speedsOver(d);
    expect(o.map((x) => [x.kind, x.over]).sort()).toEqual([['ground', 0], ['person', 0]]);
    expect(o.find((x) => x.kind === 'ground')!.most).toBeCloseTo(70, 0);
    expect(o.find((x) => x.kind === 'person')!.seconds).toBeGreaterThan(15);
  });

  it('a hero on a zip line, one dashing, and one who walks each have their own limit', () => {
    const hero = { hero: 'hero_a', zipline: 0, airborne: 0, text: '' };
    const d = placed([
      ...along('A', 0, 20, 30, 0, { ...hero, event: 'position' }),
      ...along('A', 20, 40, 200, 160, { ...hero, event: 'position', zipline: 1 }),
      ...along('B', 0, 20, 30, 0, { ...hero, event: 'position' }),
      { ...hero, time: 20, who: 'B', event: 'ability', text: 'ability_dash', at: 167 },
      ...along('B', 20, 21, 110, 167, { ...hero, event: 'position' }),
      ...along('B', 21, 40, 30, 197, { ...hero, event: 'position' }),
      ...along('C', 0, 40, 100, 0, { ...hero, event: 'position' }),
    ]);
    const o = speedsOver(d);
    expect(o.find((x) => x.kind === 'zip')).toMatchObject({ over: 0 });
    expect(o.find((x) => x.kind === 'dash')).toMatchObject({ over: 0 });
    // The one the file gives no reason for is the only one over.
    expect(o.find((x) => x.kind === 'hero')!.who).toEqual(new Set([d.personLabels.indexOf('C')]));
  });
});

const files = (process.env.HEAT3D_SPEED_FILES ?? '').split(';').filter(Boolean);
describe.runIf(files.length)('real matches of this PC', () => {
  it.each(files)('%s', async (f) => {
    const file = new File([readFileSync(f)], basename(f));
    const tables = await tablesOf([file]).catch(() => [file]);
    const p = await previewSource(tables[0]);
    const mapping = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, logicalTypes: p.logicalTypes, hints: p.hints, constant: p.constant, fileCount: 1 });
    const { dataset: d } = await ingestFiles({ files: [tables[0]], mapping, columns: p.columns, name: 'x' });
    const line = speedsOver(d).map((o) => `${o.kind} ${((100 * o.over) / Math.max(1, o.seconds)).toFixed(2)} % of ${o.seconds} s over ${LIMIT[o.kind]} (${o.who.size} units), fastest ${o.most.toFixed(0)} km/h`);
    if (process.env.HEAT3D_SPEED_OUT) appendFileSync(process.env.HEAT3D_SPEED_OUT, `${basename(f)}\n  ${line.join('\n  ') || 'no speeds'}\n`);
  }, 600_000);
});
