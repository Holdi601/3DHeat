import { beforeAll, describe, expect, it } from 'vitest';
import { setLanguage } from '../i18n';
import type { Dataset } from '../state/types';
import { killedText, whoText } from '../ui/replay/killedText';
import { partsText } from '../ui/replay/partsNow';
import { vehicleWords } from '../ui/replay/units';
import { killedBy } from './killedBy';
import { partLabel, partsInWords } from './partName';
import { damageLogOf } from './read';
import { burnsOf, disabledOf, outagesFor } from './repairs';
import { dataset, person, type Row } from './testRows';

beforeAll(() => setLanguage('en'));

/** Rows with places: `at` is x in metres. Made up: no match, no real player. */
function placed(rows: (Row & { at?: number })[], more: Partial<Dataset> = {}): Dataset {
  const d = dataset(rows.map(({ at: _, ...r }) => r as Row));
  rows.forEach((r, i) => (d.px[i] = r.at ?? 0));
  return Object.assign(d, { timeSorted: true }, more);
}
const say = (d: Dataset, who: string, now: number, own = true) => killedText(killedBy(damageLogOf(d), d, person(d, who), now), own, (p, raw, v) => whoText(raw || d.personLabels[p] || '', v));

describe('what killed a unit, in one sentence', () => {
  const A = { who: 'A', player: 'Alpha', life: '1#1', Vehicle: 'tank_a' };
  const B = { who: 'B', player: 'Bravo', life: '2#1', Vehicle: 'tank_b' };
  const shot = (time: number, more: Record<string, string | number>) => ({ time, at: 1200, event: 'shot', ...A, other: 'Bravo', otherVehicle: 'tank_b', otherLife: '2#1', ammoName: '3BM60', damagedFrom: 'health', ...more });
  const base = [
    { time: 55, at: 1200, event: 'position', ...A },
    { time: 55, at: 0, event: 'position', ...B },
    shot(56, { hitOutcome: 'penetration', damagedParts: 'track_l_dm', damagedHealth: '0' }),
    { time: 59.9, at: 1200, event: 'position', ...A },
    { time: 59.9, at: 0, event: 'position', ...B },
  ];

  it('the part, who, with what, from how far, how long after the first hit', async () => {
    const d = placed([...base, shot(60, { hitOutcome: 'kill', damagedParts: 'turret_01_front_dm,ammo_turret_01_dm', damagedHealth: '0,0' }), { time: 60.1, event: 'death', ...B, other: 'Alpha' }]);
    expect(say(d, 'B', 59)).toBe('What killed you: this recording does not say.');
    expect(killedBy(damageLogOf(d), d, person(d, 'B'), 59)).toBeNull();
    expect(say(d, 'B', 61)).toBe('What killed you: Ammunition, Turret hit by Alpha (tank a), with 3BM60, from 1200 m, 4 s after the first hit');
    expect(say(d, 'B', 61, false)).toMatch(/^What killed it: Ammunition/);
    await setLanguage('de');
    expect(say(d, 'B', 61)).toBe('Das hat dich erwischt: Munition, Turm getroffen von Alpha (tank a), durch 3BM60, aus 1200 m, 4 s nach dem ersten Treffer');
    await setLanguage('en');
  });

  it('a hit that merely came before the death is not the killing one, and no name is made up', () => {
    // Two seconds before, and the file names no killer.
    const none = placed([...base, shot(60, { hitOutcome: 'penetration', damagedParts: 'engine_dm', damagedHealth: '0' }), { time: 62, event: 'death', ...B, other: '' }]);
    expect(killedBy(damageLogOf(none), none, person(none, 'B'), 63)).toBeNull();
    // The killer is named, his last hit was a while ago: his name, and none of that hit's parts.
    const named = placed([...base, { time: 62, event: 'death', ...B, other: 'Alpha' }]);
    expect(killedBy(damageLogOf(named), named, person(named, 'B'), 63)).toMatchObject({ by: 'Alpha', parts: [], ammo: '' });
  });

  it('no distance where the file has no place of one of the two at that moment', () => {
    const d = placed([...base.slice(0, 3), shot(90, { hitOutcome: 'kill', damagedParts: 'engine_dm', damagedHealth: '0' }), { time: 90, event: 'death', ...B, other: 'Alpha' }]);
    expect(killedBy(damageLogOf(d), d, person(d, 'B'), 91)).toMatchObject({ range: null, after: 34, parts: ['engine_dm'] });
  });

  it('the distance is that of the match they died in, of several on one clock', () => {
    const kill = [...base, shot(60, { hitOutcome: 'kill', damagedParts: 'engine_dm', damagedHealth: '0' }), { time: 60.1, event: 'death', ...B, other: 'Alpha' }].map((r) => ({ ...r, match: 'one' }));
    const other = [59.95, 60.02, 60.1].flatMap((time) => [{ time, at: 300, event: 'position', ...A, match: 'two' }, { time, at: 0, event: 'position', ...B, match: 'two' }]);
    const d = placed([...kill, ...other].sort((a, b) => a.time - b.time));
    expect(killedBy(damageLogOf(d), d, person(d, 'B'), 61)).toMatchObject({ range: 1200 });
  });

  it('World of Warships: burned out by the fire the file names, not by the shell of the second before', () => {
    const S = { who: 'S', player: 'Sierra', vehicle: 'PUSC014-Dunedin' };
    const d = placed([
      { time: 1, event: 'position', battleTime: 1, ...S },
      { time: 10, event: 'fire_on', battleTime: 10, ...S, fireId: 'f1', firePart: 'amidships_fore', other: 'Tango' },
      { time: 39.5, event: 'hurt', battleTime: 39.5, ...S, other: 'Zulu', value: 500, health: 100 },
      { time: 40, event: 'fire_off', battleTime: 40, ...S, fireId: 'f1' },
      { time: 40, event: 'death', battleTime: 40, ...S, other: 'Tango', damageKind: 'fire' },
    ]);
    expect(say(d, 'S', 41)).toBe('What killed you: fire set by Tango, 30 s after the first hit');
  });

  it('Tacview: how far the weapon flew, and that it is worked out', () => {
    const d = placed([
      { time: 1, Event: 'launch', who: 'V', Object: 'V', Shooter: 'Kilo', Target: 'V', Weapon: 'AIM_120C', Inferred: 'inferred' },
      { time: 20, Event: 'damage', who: 'V', Object: 'V', Shooter: 'Kilo', Target: 'V', Weapon: 'AIM_120C', WeaponType: 'Weapon+Missile', launchDistance: 15700, Inferred: 'inferred' },
      { time: 20, Event: 'death', who: 'V', Object: 'V', Shooter: 'Kilo', Target: 'V', Weapon: 'AIM_120C', Inferred: 'inferred' },
    ]);
    expect(say(d, 'V', 21)).toBe('What killed you: Kilo, with AIM 120C, launched from 15.7 km (worked out from the flight paths)');
  });

  it('Ready or Not: who shot and the bone from the game\'s own message, never the message as a weapon', () => {
    const d = placed([
      { time: 5, at: 0, event: 'position', who: 'X', player: 'Suspect 1', deathReason: '', fakeSurrender: -1, target: '', detail: '' },
      { time: 5, at: 18, event: 'position', who: 'O', player: 'Officer', target: '', detail: '' },
      { time: 6, event: 'hit', who: 'X', player: 'Suspect 1', target: 'Officer', detail: 'Multicast_TakeDamage {"Damage": 960.0, "DamageCauser": {"guid": 1}}' },
      { time: 6, event: 'killed', who: 'X', player: 'Suspect 1', target: '', detail: 'Multicast_OnKilled {"LastBoneHit": "Head"}' },
    ]);
    const e = damageLogOf(d).events.at(0);
    expect([e.attacker, e.amount, e.weapon]).toEqual(['Officer', 960, '']);
    expect(say(d, 'X', 7)).toBe('What killed you: Head hit by Officer, from 18 m');
  });

  it('names as words', () => {
    expect(['china:Ch67_BZ_79', 'PSSC104-Almirante-Cervera', 'tank_b'].map(vehicleWords)).toEqual(['BZ 79', 'Almirante Cervera', 'tank b']);
    expect(whoText('hero_doom_bringer', '')).toBe('Doom bringer');
    expect(whoText('_a_b_', 'tank_b')).toBe('_a_b_ (tank b)');
    expect(partsInWords(['turret_02_side', 'turret_top', 'superstructure_front', 'part_4539'], 3)).toBe('Turret, Hull');
  });
});

describe('World of Tanks: the own tank', () => {
  const me = { who: 'M', player: 'Mike', own: 1, battleTime: 1 };
  const foe = { who: 'F', player: 'Foxtrot', own: 0, battleTime: 1 };
  const d = dataset([
    { time: 0, event: 'position', ...me },
    { time: 0, event: 'position', ...foe },
    // One shell, told three times: where it struck, the health it left, and at its shooter.
    { time: 10, event: 'struck', ...me, other: 'Foxtrot', value: 390, text: '' },
    { time: 10.05, event: 'hurt', ...me, other: 'Foxtrot', value: 390, health: 1000, text: 'shot' },
    { time: 10.05, event: 'damage', ...foe, other: 'Mike', value: 390, text: '' },
    { time: 10, event: 'module', ...me, other: 'Foxtrot', partName: 'track_l', moduleState: 'out', text: '' },
    { time: 10, event: 'module', ...me, other: 'Foxtrot', partName: 'crew_3', moduleState: 'out', text: '' },
    { time: 10, event: 'module', ...me, other: 'Foxtrot', partName: 'module_25', moduleState: 'damaged', text: '' },
    { time: 18.5, event: 'module', ...me, partName: 'track_l', moduleState: 'repaired', text: '' },
  ]);
  Object.assign(d, { metresPerUnit: 1 });
  const log = damageLogOf(d);

  it('counts a shell once, with the parts it broke', () => {
    expect(log.events.length).toBe(1);
    expect(log.events.at(0)).toMatchObject({ amount: 390, healthAfter: 1000, knockedOut: ['track_l', 'crew_3'], damaged: ['module_25'] });
  });

  it('without any row of a part it is not said that nothing was hit', () => {
    const none = dataset([
      { time: 0, event: 'position', ...me, partName: '', moduleState: '' },
      { time: 10, event: 'struck', ...me, other: 'Foxtrot', value: 390 },
    ]);
    expect(damageLogOf(Object.assign(none, { metresPerUnit: 1 })).followed.size).toBe(0);
  });

  it('says when it could not drive, and what is out now', () => {
    const p = person(d, 'M');
    expect([...log.followed]).toEqual([p]);
    expect(disabledOf(outagesFor(log, p)).map((x) => [x.what, x.t0, x.t1])).toEqual([['drive', 10, 18.5]]);
    expect(partsText(log, p, 12)).toBe('Cannot drive\nOut now: Track (left), Crew member');
    expect(partLabel('module_25')).toBe('Part no. 25');
  });
});

describe('fires and floods', () => {
  it('each with its place, how long, its damage, and who only where the file names them', () => {
    const S = { who: 'S', player: 'Sierra' };
    const d = dataset([
      { time: 1, event: 'position', battleTime: 1, ...S },
      { time: 9, event: 'hurt', battleTime: 9, ...S, other: 'Zulu', value: 100, health: 900 },
      { time: 10, event: 'fire_on', battleTime: 10, ...S, fireId: 'f1', firePart: 'bow', other: '' },
      { time: 12, event: 'flood_on', battleTime: 12, ...S, floodId: 'w1', floodPart: 'aft', other: 'Tango' },
      // Another fire at the same time: a tick does not say of which it is, each fire's end says what it did.
      { time: 11, event: 'fire_on', battleTime: 11, ...S, fireId: 'f2', firePart: 'stern', other: 'Tango' },
      { time: 15, event: 'hurt', battleTime: 15, ...S, other: '', damageKind: 'fire', value: 470, health: 500 },
      { time: 20, event: 'fire_off', battleTime: 20, ...S, fireId: 'f2', value: 50 },
      { time: 30, event: 'fire_off', battleTime: 30, ...S, fireId: 'f1', value: 420 },
      { time: 41, event: 'flood_off', battleTime: 41, ...S, floodId: 'w1', value: 800 },
      { time: 41, event: 'death', battleTime: 41, ...S, other: 'Tango' },
    ]);
    const log = damageLogOf(d);
    expect(burnsOf([...log.events], log.notes).map((b) => [b.kind, partLabel(b.part), b.t0, b.t1, b.died, b.by, b.amount])).toEqual([
      ['fire', 'Bow', 10, 30, false, '', 420],
      ['fire', 'Stern', 11, 20, false, 'Tango', 50],
      ['flooding', 'Rear half', 12, 41, true, 'Tango', 800],
    ]);
  });
});
