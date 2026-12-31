import { beforeAll, describe, expect, it } from 'vitest';
import { setLanguage } from '../i18n';
import { hitsFromDataset } from '../vehicle/hits';
import { hitDetailRows } from '../vehicle/hitText';
import { partsText } from '../ui/replay/partsNow';
import { gather, viewOf } from '../ui/damage/DamagePanel';
import { moduleGroup, moduleStateAt, moduleTracks } from './model';
import { partLabel, partList } from './partName';
import { damageLogOf } from './read';
import { abilityOf, backTogether, disabledOf, outagesFor, outagesOf, partsNow } from './repairs';
import { dataset, person, type Row } from './testRows';

beforeAll(() => setLanguage('en'));

/** What a War Thunder table of converter 0.13 says of two tanks and an aircraft. Made up: no match, no real player. */
const A = { who: 'A', player: 'Alpha', life: '1#1', Vehicle: 'tank_a' };
const B = { who: 'B', player: 'Bravo', life: '2#1', Vehicle: 'tank_b' };
const C = { who: 'C', player: 'Charlie', life: '3#1', Vehicle: 'plane_c' };
const shot = (time: number, more: Record<string, string | number>): Row => ({
  time, event: 'shot', ...A, other: 'Bravo', otherVehicle: 'tank_b', otherLife: '2#1', ammoName: '75mm_apcbc', ammoType: 'APCBC', hitLocalX: 1, hitLocalY: 1, hitLocalZ: 0.5, ...more,
});
const part = (time: number, partName: string, moduleState: string, partHealth: number, more: Record<string, string | number> = {}): Row => ({ time, event: 'module', ...B, partName, moduleState, partHealth, ...more });

const rows: Row[] = [
  { time: 0, event: 'position', ...A },
  { time: 0, event: 'position', ...B },
  // Every unit gets a `repair` as it spawns (tables before 0.13 keep it): nothing was broken.
  { time: 0.2, event: 'repair', ...B },
  { time: 0.2, event: 'repair', ...C },
  // Alpha's first shell: track and gunner out, the turret drive hurt; its speed recorded.
  shot(10, { hitOutcome: 'penetration', shellSpeed: 707.4, damagedParts: 'track_l_dm,gunner_dm,drive_turret_h_dm', damagedHealth: '0,0,61', crewDamaged: 1, damagedFrom: 'health' }),
  part(10, 'track_l_dm', 'out', 0, { other: 'Alpha' }),
  part(10, 'gunner_dm', 'out', 0, { other: 'Alpha' }),
  part(10, 'drive_turret_h_dm', 'damaged', 0.61, { other: 'Alpha' }),
  part(18, 'gunner_dm', 'repaired', 0.8),
  // The engine goes while the track is still off: one stretch without driving.
  shot(30, { hitOutcome: 'penetration', damagedParts: 'engine_dm', damagedHealth: '0', damagedFrom: 'health' }),
  part(30, 'engine_dm', 'out', 0, { other: 'Alpha' }),
  part(39.6, 'track_l_dm', 'repaired', 1),
  part(50, 'engine_dm', 'repaired', 1),
  // One that did nothing, and one the file says nothing of.
  shot(55, { hitOutcome: 'nonpenetration', damagedFrom: 'health' }),
  shot(56, { hitOutcome: 'penetration' }),
  // The killing one.
  shot(60, { hitOutcome: 'kill', damagedParts: 'driver_dm,ammo_turret_01_dm,ammo_turret_02_dm', damagedHealth: '0,0,0', damagedFrom: 'health' }),
  part(60, 'driver_dm', 'out', 0, { other: 'Alpha' }),
  part(60, 'ammo_turret_01_dm', 'out', 0, { other: 'Alpha' }),
  part(60, 'ammo_turret_02_dm', 'out', 0, { other: 'Alpha' }),
  { time: 60.1, event: 'death', ...B, other: 'Alpha' },
  // The wreck burns on: no part that was out for anybody.
  part(66, 'wheel_l_02_dm', 'out', 0),
  // An aircraft hit, then made whole on its airfield, and once more with nothing broken since.
  { time: 70, event: 'shot', ...A, other: 'Charlie', otherVehicle: 'plane_c', otherLife: '3#1', damagedParts: 'wing_l_dm', damagedFrom: 'destroyed', destroyedParts: 'wing_l_dm', hitLocalX: 0, hitLocalY: 0, hitLocalZ: -2 },
  { time: 120, event: 'repair', ...C },
  { time: 200, event: 'repair', ...C },
];
const d = dataset(rows);
const log = damageLogOf(d);
const b = person(d, 'B');
const c = person(d, 'C');

describe('what was knocked out, and when it worked again', () => {
  it('leaves out what breaks on a wreck, with lives in the file or without', () => {
    const row = (time: number, life: string) => ({ person: 0, life, id: 'engine', group: moduleGroup('engine'), time, state: 'out' as const, health: 0, by: '' }) as never;
    expect(outagesOf([row(10, ''), row(21, ''), row(90, '')], [{ time: 20, life: '' }]).map((o) => o.t0)).toEqual([10]);
    expect(outagesOf([row(21, ''), row(90, '')], [{ time: 20, life: '' }]).map((o) => o.t0)).toEqual([90]);
    expect(outagesOf([row(21, '1#1'), row(90, '1#1')], [{ time: 20, life: '1#1' }])).toEqual([]);
  });

  it('each part from the moment it was out until it worked again, or the death', () => {
    const o = outagesFor(log, b);
    expect(o.map((x) => [x.id, x.t0, x.t1 === null ? null : Math.round(x.t1 * 10) / 10, x.ended])).toEqual([
      ['track_l_dm', 10, 39.6, 'repaired'],
      ['gunner_dm', 10, 18, 'repaired'],
      ['engine_dm', 30, 50, 'repaired'],
      ['driver_dm', 60, null, 'death'],
      ['ammo_turret_01_dm', 60, null, 'death'],
      ['ammo_turret_02_dm', 60, null, 'death'],
    ]);
    expect(o[0].by).toBe('Alpha');
    expect(o[1].health).toBeCloseTo(0.8);
  });

  it('when it could not drive and could not shoot: outages that overlap are one stretch, the killing hit is none', () => {
    expect(disabledOf(outagesFor(log, b)).map((x) => [x.what, x.t0, x.t1, x.ended, x.parts.join()])).toEqual([
      ['drive', 10, 50, 'repaired', 'track_l_dm,engine_dm'],
      ['shoot', 10, 18, 'repaired', 'gunner_dm'],
    ]);
  });

  it('only what stops a tank counts as such: not its second gun, not an aircraft\'s engine or gunner', () => {
    expect(['track_r_dm', 'engine_dm', 'transmission_dm', 'driver_dm'].map(abilityOf)).toEqual(['drive', 'drive', 'drive', 'drive']);
    expect(['cannon_breech_dm', 'gun_barrel_01_dm', 'gunner_dm'].map(abilityOf)).toEqual(['shoot', 'shoot', 'shoot']);
    expect(['gun_barrel_02_dm', 'engine1_dm', 'gunner1_dm', 'driver_controls_dm', 'loader_dm', 'drive_turret_h_dm', 'engine'].map(abilityOf)).toEqual([null, null, null, null, null, null, null]);
  });

  it('the unit card: what is out now, and for a few seconds what has come back', () => {
    expect(partsText(log, b, 5)).toBe('');
    expect(partsText(log, b, 12)).toBe('Cannot drive · Cannot shoot\nOut now: Track (left), Gunner');
    expect(partsText(log, b, 20)).toBe('Cannot drive\nOut now: Track (left)\nWorks again: Gunner');
    expect(partsText(log, b, 53)).toBe('Works again: Engine');
    expect(partsText(log, b, 58)).toBe('');
    expect(partsText(log, person(d, 'A'), 12)).toBe('');
    expect(partsNow(outagesFor(log, b), 61).out).toHaveLength(0);
  });

  it("a module's state at the playhead goes out and comes back", () => {
    const track = moduleTracks(log, log.byVictim.get(b) ?? [], [], log.moduleRows).find((m) => m.id === 'track_l_dm')!;
    expect([5, 12, 41].map((t) => moduleStateAt(track, t))).toEqual(['ok', 'out', 'repaired']);
  });

  it('the panel shows them on the damage taken, not on the damage dealt', () => {
    const unit = { persons: [b], spans: [[0, 60]] as [number, number][] };
    const view = viewOf(log, unit, 'taken', 'unit');
    expect(view.outages).toHaveLength(6);
    expect(gather(view.outages).map((g) => partList(g.ids))).toEqual(['Track (left)', 'Gunner', 'Engine', 'Driver, Ammunition ×2']);
    expect(viewOf(log, unit, 'dealt', 'unit').outages).toHaveLength(0);
  });
});

describe('the whole unit repaired', () => {
  it('the row every unit has at its spawn is no repair; an aircraft hit before is repaired once', () => {
    const notes = (p: number) => (log.notesBy.get(p) ?? []).map((i) => log.notes[i]).filter((n) => n.what === 'repair').map((n) => n.time);
    expect(notes(b)).toEqual([]);
    expect(notes(c)).toEqual([120]);
  });
});

describe('which units a file follows', () => {
  it('says it of the tank with part health, not of the others', () => {
    expect([...log.followed]).toEqual([b]);
    expect(log.partStates).toBe(true);
  });
  it('a table of an older converter follows none, and has no such column', () => {
    const old = damageLogOf(dataset(rows.filter((r) => r.event !== 'module').map(({ moduleState: _m, partHealth: _h, damagedFrom: _f, damagedHealth: _l, partName: _p, ...r }) => r as Row)));
    expect(old.followed.size).toBe(0);
    expect(old.partStates).toBe(false);
  });
  it('World of Warships: every ship; a part shot off comes back only with health, a hull section never counts', () => {
    const ship = { battleTime: 1, who: 'S', player: 'Foe', vehicle: 'ship_foe', event: 'module' };
    const wows = dataset([
      { battleTime: 1, time: 0, event: 'position', who: 'S', player: 'Foe', vehicle: 'ship_foe' },
      { ...ship, time: 21, damagePart: 'main_turret', gunId: 1, moduleState: 'out', value: 0.9 },
      { ...ship, time: 28.4, damagePart: 'main_turret', gunId: 1, moduleState: 'repaired', value: 0.9 },
      { ...ship, time: 30, damagePart: 'hull_section', gunId: 3, moduleState: 'destroyed', value: 0 },
      { ...ship, time: 31, damagePart: 'hull_section', gunId: 3, moduleState: 'repaired', value: 0 },
      { ...ship, time: 40, damagePart: 'aa_mount', gunId: 0, moduleState: 'destroyed', value: 0 },
      { ...ship, time: 41, damagePart: 'aa_mount', gunId: 0, moduleState: 'repaired', value: 0 },
    ]);
    const l = damageLogOf(wows);
    const o = outagesFor(l, person(wows, 'S'));
    expect(o.map((x) => [x.id, x.ended])).toEqual([['main_turret 2', 'repaired'], ['aa_mount 1', 'open']]);
    expect(partLabel(o[0].id)).toBe('Main turret 2');
    expect(backTogether(l.moduleRows).map((x) => x.parts.length)).toEqual([1]);
    expect(disabledOf(o)).toEqual([]);
  });
});

describe("a hit's card: the speed, the crew and the parts, or that the file does not say", () => {
  const hits = hitsFromDataset(d).hits.filter((h) => h.kind === 'hit' && h.victim === 'Bravo').sort((x, y) => x.time - y.time);
  const say = (i: number) => Object.fromEntries(hitDetailRows(hits[i]));
  it('what a penetration did', () => {
    expect(say(0)).toEqual({
      'Speed at the hit': '707 m/s (recorded)',
      'Crew knocked out': 'Gunner',
      'Parts knocked out': 'Track (left)',
      'Parts damaged': 'Turret turning (61 % left)',
    });
  });
  it('a speed the game did not send is not made up', () => {
    expect(say(1)).toEqual({ 'Speed at the hit': 'not recorded for this hit', 'Parts knocked out': 'Engine' });
  });
  it('nothing damaged is said only where the parts are followed', () => {
    expect(say(2)['Parts and crew']).toBe('nothing damaged');
    expect(say(3)['Parts and crew']).toBe('not in this file');
  });
  it('the killing shot', () => {
    expect(say(4)['Crew knocked out']).toBe('Driver');
    expect(say(4)['Parts knocked out']).toBe('Ammunition ×2');
  });
  it("an aircraft's destroyed parts are named as knocked out, no more is claimed", () => {
    const h = hitsFromDataset(d).hits.find((x) => x.victim === 'Charlie')!;
    expect(h.partsBasis).toBe('out');
    expect(Object.fromEntries(hitDetailRows(h))['Parts knocked out']).toBe('Wing (left)');
  });
});

describe('part names', () => {
  it('in words, the same ones counted, a long list cut and said so', () => {
    expect(['cannon_breech_dm', 'commander_panoramic_sight_dm', 'fuel_tank_exterior_l_1_dm', 'some_new_thing_dm', 'main gun breech'].map(partLabel)).toEqual(['Gun breech', 'Sights', 'Fuel tank', 'Some new thing', 'Gun breech']);
    expect(partList(['driver_dm', 'loader_dm', 'ammo_body_01_dm', 'ammo_turret_02_dm'], 2)).toBe('Driver, Loader +1 more');
  });
  it("War Thunder's names go by how they begin: ammunition in the hull is no body, a sight no crew", () => {
    expect(['ammo_body_01_dm', 'optic_body_01_dm', 'radio_station_dm', 'drive_turret_h_dm', 'fuel_tank_01_dm', 'gunner_dm'].map(moduleGroup)).toEqual(['ammo', 'other', 'other', 'weapon', 'fuel', 'crew']);
    expect(moduleGroup('body')).toBe('crew');
  });
  it("armour is nobody's arm: a plate is no crew, and one shot off keeps nothing from working", () => {
    expect(['ex_armor_turret_l_01_dm', 'composite_armor_hull_01_dm', 'body_front_dm', 'turret_commander_dm', 'ex_decor_body_l_01_dm'].map(moduleGroup)).toEqual(['structure', 'structure', 'structure', 'structure', 'structure']);
    expect(['ex_armor_turret_l_01_dm', 'ex_aps_launcher_l_01_dm', 'ex_decor_01_dm', 'turret_commander_dm'].map(partLabel)).toEqual(['Extra armour (left)', 'Active protection (left)', 'Outer fittings', "Commander's cupola"]);
    const off = { person: 0, life: '1#1', id: 'ex_armor_07_dm', group: 'structure', time: 5, state: 'out', health: 0, by: '' } as never;
    expect(outagesOf([off], [])).toEqual([]);
  });
});
