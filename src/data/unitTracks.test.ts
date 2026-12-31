import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { Dictionary } from './growable';
import { fillFlatHeights, splitUnitTracks, unitTrackName, unitWord } from './unitTracks';
import { endsOf } from './despawn';
import { hiddenUnitPersons, unitGroupsPresent, unitsOutAt } from './unitGroups';
import { dropsFalling, dropsOf, unitOwners } from './drops';
import { planesAt } from './squadrons';
import { emptySample, MotionModel } from '../figures/motion';
import { FigureReplay } from '../figures/replay';
import { CATALOG } from '../figures/catalog';
import { planeFigure, torpedoFigure } from '../figures/unitFigures';
import { dropPoint } from '../render/weapons';
import { gpuTrackStore } from '../render/gpuTracks/store';
import { trackVisibility, isShown } from '../render/gpuTracks/visibility';
import { unitsOf } from '../ui/replay/units';
import { eventRows } from '../ui/replay/replayData';
import { eventKindOf } from './canonical';

/**
 * A ship's aircraft squadrons and torpedoes, and what its planes drop, as World of Warships' converter writes them
 * (heat3d-wows 0.11, contract section 6): on the owner ship's rows, told apart by the `unit` column. The user saw
 * none of them in the replay (2026-12-20): they were rows of the ship, not things of their own.
 *
 * Synthetic rows of that shape: a carrier steaming slowly east, its dive bomber squadron flying out (one sample seen
 * only on the minimap, height 0), losing two planes and dropping a bomb; a destroyer and its torpedo.
 */

interface Row {
  t: number;
  owner: string;
  event: string;
  x: number;
  y: number;
  z: number;
  unit?: string;
  unitKind?: string;
  unitType?: string;
  vehicle?: string;
  how?: string;
  value?: number;
  calibre?: number;
  ammoType?: string;
  reason?: string;
  weapon?: string;
  seconds?: number;
  type?: string;
}

function rows(): Row[] {
  const out: Row[] = [];
  for (let t = 0; t <= 60; t += 0.5) {
    out.push({ t, owner: 'Carrier', event: 'position', x: 0.1 * t, y: 0, z: 0, type: 'aircraft carrier', vehicle: 'PASA104-Langley' });
    out.push({ t, owner: 'Destroyer', event: 'position', x: 200, y: 0, z: -0.2 * t, type: 'destroyer', vehicle: 'PASD005-Farragut' });
  }
  const sq = { owner: 'Carrier', unit: 'plane:4296409738', unitKind: 'aircraft', unitType: 'dive_bomber', vehicle: 'PAAD104_Langley_stock', type: 'aircraft carrier' };
  out.push({ ...sq, t: 10, event: 'unit_start', x: 1, y: 0, z: 0, how: 'flight', value: 6 });
  // Uneven steps, as the server's waypoints come (exactly even straight steps would be a client's guesses).
  for (let i = 0, t = 10; t <= 30; t += i++ % 2 ? 0.2 : 0.3) {
    const minimap = Math.abs(t - 25) < 0.01;
    out.push({ ...sq, t, event: 'unit', x: 1 + 5 * (t - 10), y: minimap ? 0 : Math.min(20, 2 * (t - 10)), z: 0, how: minimap ? 'minimap' : 'flight' });
  }
  out.push({ ...sq, t: 20, event: 'plane_lost', x: 51, y: 20, z: 0, value: 2 });
  out.push({ ...sq, t: 30, event: 'unit_end', x: 101, y: 20, z: 0, reason: 'removed' });
  const tp = { owner: 'Destroyer', unit: 'torpedo:1442432:1', unitKind: 'torpedo', calibre: 533, ammoType: 'torpedo', weapon: 'torpedo', type: 'destroyer', vehicle: 'PASD005-Farragut' };
  out.push({ owner: 'Destroyer', t: 12, event: 'torpedo', x: 200, y: -0.14, z: -2.4, calibre: 533, value: 4, weapon: 'torpedo', ammoType: 'torpedo', type: 'destroyer' });
  out.push({ ...tp, t: 12, event: 'unit_start', x: 200, y: -0.14, z: -2.4, how: 'launch', value: 4 });
  out.push({ ...tp, t: 22, event: 'unit_end', x: 240, y: -0.14, z: -2.4, how: 'server', reason: 'hit' });
  out.push({ owner: 'Carrier', t: 20, event: 'drop', x: 60, y: 0, z: 3, ammoType: 'bomb', reason: 'bomb', weapon: 'aircraft', seconds: 1.2, calibre: 40, type: 'aircraft carrier' });
  return out.sort((a, b) => a.t - b.t);
}

function dataset(): Dataset {
  const r = rows();
  const n = r.length;
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = ['', ...new Set(values.filter((v) => v !== ''))];
    return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels };
  };
  const num = (name: string, values: number[]): AttributeColumn => ({ name, kind: 'number', data: Float32Array.from(values), min: 0, max: 1 });
  const str = (k: keyof Row) => r.map((x) => String(x[k] ?? ''));
  // The load: persons by the player column, each unit split onto a track of its own, minimap heights filled.
  const persons = new Dictionary();
  const personIds = Uint32Array.from(r, (x) => persons.intern(x.owner));
  const unit = cat('unit', str('unit'));
  const ids = (a: AttributeColumn) => ({ ids: a.data as Uint32Array, labels: a.categories! });
  const unitKind = cat('unitKind', str('unitKind'));
  const unitType = cat('unitType', str('unitType'));
  const how = cat('how', str('how'));
  splitUnitTracks(personIds, persons, ids(unit), ids(unitKind), ids(unitType));
  const py = Float32Array.from(r, (x) => x.y);
  fillFlatHeights(personIds, ids(unit), ids(how), py);
  const labels = persons.labels;
  return {
    id: 'units',
    name: 'units',
    count: n,
    px: Float32Array.from(r, (x) => x.x),
    py,
    pz: Float32Array.from(r, (x) => x.z),
    time: Float64Array.from(r, (x) => x.t),
    personId: personIds,
    personLabels: labels,
    personShared: null,
    personTeam: Uint16Array.from(labels, (l) => (l.startsWith('Carrier') ? 0 : 1)),
    personSlot: null,
    teamSizes: null,
    teamLabels: ['ally', 'enemy'],
    sessionId: null,
    lifetime: null,
    yaw: new Float32Array(n),
    pitch: new Float32Array(n),
    metresPerUnit: 15,
    bounds: { minX: -1e3, minY: -1, minZ: -1e3, maxX: 1e3, maxY: 100, maxZ: 1e3 },
    timeRange: [0, 60],
    attrs: [
      cat('event', str('event')),
      cat('player', str('owner')),
      cat('type', str('type')),
      cat('vehicle', str('vehicle')),
      unit,
      unitKind,
      unitType,
      how,
      cat('ammoType', str('ammoType')),
      cat('reason', str('reason')),
      cat('weapon', str('weapon')),
      num('value', r.map((x) => x.value ?? NaN)),
      num('calibre', r.map((x) => x.calibre ?? NaN)),
      num('seconds', r.map((x) => x.seconds ?? NaN)),
    ],
  } as unknown as Dataset;
}

const person = (d: Dataset, name: string) => d.personLabels.indexOf(name);
const firstRow = (d: Dataset, p: number) => d.personId!.indexOf(p);

describe('a ship\'s squadrons and torpedoes as units of their own', () => {
  it('names each unit after its owner, what it is and which of the owner\'s', () => {
    expect(unitWord('aircraft', 'dive_bomber')).toBe('dive bomber');
    expect(unitWord('torpedo', '')).toBe('torpedo');
    expect(unitWord('', '')).toBe('unit');
    expect(unitTrackName('Smith', 'torpedo', 3)).toBe('Smith · torpedo 3');
    expect(unitTrackName('', 'torpedo', 3)).toBe('torpedo 3');
    const d = dataset();
    expect(d.personLabels).toEqual(['Carrier', 'Destroyer', 'Carrier · dive bomber 1', 'Destroyer · torpedo 1']);
    // The owners keep every row without a unit: positions, the torpedo's launch row, the drop.
    const ev = d.attrs[0];
    for (let r = 0; r < d.count; r++) {
      const unit = d.attrs[4].categories![(d.attrs[4].data as Uint32Array)[r]];
      const owner = d.personLabels[d.personId![r]];
      if (unit) expect(owner).toContain(' · ');
      else expect(owner === 'Carrier' || owner === 'Destroyer', `${ev.categories![(ev.data as Uint32Array)[r]]}`).toBe(true);
    }
    expect([...unitOwners(d)]).toEqual([-1, -1, 0, 1]);
  });

  it('names them as the app\'s core does (native/crates/core/src/build.rs unit_tracks_as_the_page_splits_them)', () => {
    const persons = new Dictionary();
    const ids = Uint32Array.from(['Carrier', 'Destroyer', 'Carrier', 'Carrier', 'Destroyer', 'Carrier'], (p) => persons.intern(p));
    const col = (v: string[]) => {
      const labels = [...new Set(v)];
      return { ids: Uint32Array.from(v, (x) => labels.indexOf(x)), labels };
    };
    const n = splitUnitTracks(
      ids,
      persons,
      col(['', '', 'plane:7', 'plane:7', 'torpedo:2:1', 'plane:9']),
      col(['', '', 'aircraft', 'aircraft', 'torpedo', 'aircraft']),
      col(['', '', 'dive_bomber', 'dive_bomber', '', 'dive_bomber']),
    );
    expect(n).toBe(3);
    expect(persons.labels).toEqual(['Carrier', 'Destroyer', 'Carrier · dive bomber 1', 'Destroyer · torpedo 1', 'Carrier · dive bomber 2']);
    expect([...ids]).toEqual([0, 1, 2, 2, 3, 4]);
    expect(unitWord('aircraft', 'skip-bomber')).toBe('skip bomber');
  });

  it('never moves the ship to its planes: the carrier is where its own positions put it', () => {
    const d = dataset();
    const m = new MotionModel(d);
    const s = emptySample();
    for (const t of [10, 15, 20, 25, 29]) {
      expect(m.at(person(d, 'Carrier'), t, -1, s)).toBe(true);
      expect(s.x).toBeCloseTo(0.1 * t, 3);
      expect(s.y).toBeCloseTo(0, 5);
    }
    // The squadron flies its own track, at its height also where only the minimap saw it.
    const sq = person(d, 'Carrier · dive bomber 1');
    expect(m.at(sq, 20, -1, s)).toBe(true);
    expect(s.x).toBeCloseTo(51, 0);
    expect(s.y).toBeCloseTo(20, 0);
    expect(m.at(sq, 25, -1, s)).toBe(true);
    expect(s.y).toBeCloseTo(20, 3);
    // The torpedo runs from its launch to where it ends.
    const tp = person(d, 'Destroyer · torpedo 1');
    expect(m.at(tp, 17, -1, s)).toBe(true);
    expect(s.x).toBeCloseTo(220, 1);
  });

  it('fills a minimap sample\'s missing height from the unit\'s own, never another\'s', () => {
    const persons = Uint32Array.from([5, 5, 5, 7, 7]);
    const unit = { ids: Uint32Array.from([1, 1, 1, 2, 2]), labels: ['', 'plane:1', 'plane:2'] };
    const how = { ids: Uint32Array.from([1, 2, 1, 2, 2]), labels: ['', 'flight', 'minimap'] };
    const y = Float32Array.from([30, 0, 40, 0, 0]);
    expect(fillFlatHeights(persons, unit, how, y)).toBe(3);
    // Before it its own last height; a unit with none of its own: the middle of every unit's.
    expect([...y]).toEqual([30, 30, 40, 30, 30]);
  });

  it('gives each its own figure at true size, not its owner\'s', () => {
    const d = dataset();
    const fr = new FigureReplay();
    const len = (k: string) => {
      const t = fr.templateOf(k)!;
      return t.max[0] - t.min[0];
    };
    const plane = fr.kindOf(d, firstRow(d, person(d, 'Carrier · dive bomber 1')))!;
    expect(plane).toBe('sb2c-helldiver');
    expect(CATALOG[plane].domain).toBe('air');
    expect(len(plane)).toBeGreaterThan(8);
    expect(len(plane)).toBeLessThan(13);
    const torp = fr.kindOf(d, firstRow(d, person(d, 'Destroyer · torpedo 1')))!;
    expect(torp).toBe('torpedo-533');
    expect(CATALOG[torp].domain).toBe('missile');
    expect(len(torp)).toBeGreaterThan(7);
    expect(len(torp)).toBeLessThan(7.6);
    // The carrier is still a ship.
    expect(CATALOG[fr.kindOf(d, firstRow(d, 0)) ?? '']?.domain ?? 'sea').not.toBe('air');
    // Every plane figure named is one the catalogue has, for every navy and role.
    for (const nation of 'AJGBURIFHWZVS') for (const role of 'FDBLS') expect(CATALOG[planeFigure('', `P${nation}A${role}101_X`) ?? '']).toBeTruthy();
    // Airship Escort's airship is one, not a plane (none fits it otherwise).
    expect(planeFigure('airship', '')).toBe('zeppelin');
    expect(len('zeppelin')).toBeGreaterThan(60);
    for (const c of [450, 457, 533, 550, 569, 600, 610, NaN]) expect(CATALOG[torpedoFigure(c)]).toBeTruthy();
  });

  it('ends each unit at its end row, never held after it', () => {
    const d = dataset();
    const e = endsOf(d);
    const tp = person(d, 'Destroyer · torpedo 1');
    expect(e.end[tp]).toBe(22);
    expect(e.hold[tp]).toBe(0);
    expect(e.end[person(d, 'Carrier · dive bomber 1')]).toBe(30);
    // The ships are held as before: the end rows of their units do not make the data say when ships end.
    expect(e.explicit).toBe(false);
    expect(Number.isFinite(e.end[0])).toBe(false);
  });

  it('counts a squadron\'s planes as they are shot down', () => {
    const d = dataset();
    const sq = person(d, 'Carrier · dive bomber 1');
    expect(planesAt(d, sq, 15)).toBe(6);
    expect(planesAt(d, sq, 21)).toBe(4);
    expect(planesAt(d, 0, 21)).toBeNull();
  });

  it('draws a squadron as its planes, as many as are up, each in its place about the leader', () => {
    const d = dataset();
    const row = firstRow(d, person(d, 'Carrier · dive bomber 1'));
    const fr = new FigureReplay();
    const drawn = (time: number) => {
      fr.build(d, Float32Array.from([60, 20, 0, 1, 1, 1, 0, 0, 1, 1, 1, 1]), 1, Int32Array.of(row), { scale: 1 / 15, unknown: 'box', time });
      const at: string[] = [];
      for (const b of fr.batches.list) for (let i = 0; i < b.count; i++) at.push(`${b.data[i * 16].toFixed(3)} ${b.data[i * 16 + 2].toFixed(3)}`);
      return at;
    };
    expect(new Set(drawn(15)).size).toBe(6);
    expect(drawn(15).length).toBe(6);
    expect(drawn(21).length).toBe(4);
  });

  it('lists each kind for the legend, counts those out, and its switch hides only that kind (CPU and GPU)', () => {
    const d = dataset();
    expect(unitGroupsPresent(d, ['bomb'])).toEqual(['dive_bomber', 'torpedo', 'bomb']);
    expect(unitsOutAt(d, 15)).toEqual({ dive_bomber: 1, torpedo: 1 });
    expect(unitsOutAt(d, 25)).toEqual({ dive_bomber: 1 });
    const off = hiddenUnitPersons(d, ['torpedo'])!;
    expect([...off]).toEqual([0, 0, 0, 1]);
    expect(hiddenUnitPersons(d, [])).toBeNull();
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const bits = trackVisibility(s, d, {}, [], ['dive_bomber']);
    for (let i = 0; i < s.tracks; i++) expect(isShown(bits, i), `track of ${d.personLabels[s.personOf[i]]}`).toBe(s.personOf[i] !== person(d, 'Carrier · dive bomber 1'));
    // A bomb by its own switch, not its dropper's.
    const bombs = trackVisibility(s, d, {}, [], ['bomb']);
    expect(Array.from({ length: s.tracks }, (_, i) => i).filter((i) => !isShown(bombs, i))).toEqual([s.tracks - 1]);
  });

  it('drops a bomb from its squadron to where it comes down, and it is gone after', () => {
    const d = dataset();
    const drops = dropsOf(d)!;
    expect(drops.length).toBe(1);
    const k = drops[0];
    expect(k).toMatchObject({ t: 20, fall: expect.closeTo(1.2, 5), group: 'bomb', air: true, owner: 0, x: 60, y: 0, z: 3 });
    const from: [number, number, number] = [51, 20, 0];
    const to: [number, number, number] = [k.x, k.y, k.z];
    expect(dropPoint(k, from, to, 0)).toEqual(from);
    expect(dropPoint(k, from, to, 1)).toEqual(to);
    // It falls ever faster: half way along over the ground, a quarter of the way down.
    const half = dropPoint(k, from, to, 0.5);
    expect(half[0]).toBeCloseTo(55.5, 5);
    expect(half[1]).toBeCloseTo(15, 5);
    expect(dropsFalling(drops, 20.6)).toEqual({ bomb: 1 });
    expect(dropsFalling(drops, 21.3)).toEqual({});
  });

  it('lists a squadron and a torpedo as units of their own, not as lives of their ship', () => {
    const d = dataset();
    const u = unitsOf(d);
    const carrier = u.units[u.personUnit[0]];
    const sq = u.units[u.personUnit[person(d, 'Carrier · dive bomber 1')]];
    const tp = u.units[u.personUnit[person(d, 'Destroyer · torpedo 1')]];
    expect(carrier.persons).toEqual([0]);
    expect(sq).not.toBe(carrier);
    expect(sq.name).toBe('Carrier · dive bomber 1');
    expect(tp.kind).toBe('weapon');
  });

  it('takes a unit\'s samples for samples: no event mark for each, its start and end events', () => {
    const ev = eventRows(dataset())!;
    expect(ev.labels.all()).not.toContain('unit');
    expect(ev.labels.all()).toContain('unit_start');
    expect(ev.labels.all()).toContain('drop');
    expect(eventKindOf('unit')).toBe('position');
    expect(eventKindOf('unit_start')).toBe('spawn');
    expect(eventKindOf('unit_end')).toBe('despawn');
  });
});
