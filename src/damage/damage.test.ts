import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { damageLogOf } from './read';
import { kindFill, kindWord, moduleStateAt, moduleTracks, partWords, summarise, moduleGroup, kindOfWeapon } from './model';

type Row = Record<string, string | number> & { time: number; who?: string };

/** Rows as objects: text columns categories, numbers numbers (NaN where a row has none), `who` the track. Synthetic only. */
function dataset(rows: Row[]): Dataset {
  const names = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((n) => n !== 'time' && n !== 'who');
  const attrs: AttributeColumn[] = names.map((name) => {
    if (rows.some((r) => typeof r[name] === 'string')) {
      const cats = [''];
      const data = new Uint32Array(
        rows.map((r) => {
          const v = String(r[name] ?? '');
          let i = cats.indexOf(v);
          if (i < 0) i = cats.push(v) - 1;
          return i;
        }),
      );
      return { name, kind: 'category', data, min: 0, max: cats.length - 1, categories: cats };
    }
    return { name, kind: 'number', data: new Float32Array(rows.map((r) => (typeof r[name] === 'number' ? (r[name] as number) : NaN))), min: 0, max: 0 };
  });
  const labels: string[] = [];
  const personId = new Uint32Array(
    rows.map((r) => {
      const w = r.who ?? '';
      let i = labels.indexOf(w);
      if (i < 0) i = labels.push(w) - 1;
      return i;
    }),
  );
  return {
    id: 't',
    name: 't',
    count: rows.length,
    attrs,
    px: new Float32Array(rows.length),
    py: new Float32Array(rows.length),
    pz: new Float32Array(rows.length),
    time: new Float32Array(rows.map((r) => r.time)),
    personId,
    personLabels: labels,
    personTeam: null,
    sessionId: null,
    sessionLabels: [],
  } as unknown as Dataset;
}

const person = (d: Dataset, label: string) => d.personLabels.indexOf(label);

describe('War Thunder: shots, fires, criticals, deaths', () => {
  const rows: Row[] = [
    { time: 0, event: 'position', who: 'A', player: 'Alpha', life: '1#1', Vehicle: 'tank_a' },
    { time: 0, event: 'position', who: 'B', player: 'Bravo', life: '2#1', Vehicle: 'tank_b' },
    // A's AP shell through B's hull side: driver and engine hurt.
    { time: 10, event: 'shot', who: 'A', player: 'Alpha', life: '1#1', Vehicle: 'tank_a', other: 'Bravo', otherVehicle: 'tank_b', otherLife: '2#1', hitOutcome: 'penetration', hitPartName: 'body_side', damagedParts: 'driver_dm,engine_dm', crewDamaged: 1, ammoName: '75mm_apcbc', ammoType: 'APCBC', hitLocalX: 1, hitLocalY: 1, hitLocalZ: 1 },
    { time: 10.1, event: 'hit_critical', who: 'B', player: 'Bravo', life: '2#1', Vehicle: 'tank_b', weapon: 'tank_a' },
    { time: 10.1, event: 'fire_on', who: 'B', player: 'Bravo', life: '2#1', Vehicle: 'tank_b', fireId: '9:1', firePart: 'engine_dm', fireLocalX: -2, fireLocalY: 1, fireLocalZ: 0 },
    // A bounce off the turret.
    { time: 14, event: 'shot', who: 'A', player: 'Alpha', life: '1#1', Vehicle: 'tank_a', other: 'Bravo', otherVehicle: 'tank_b', otherLife: '2#1', hitOutcome: 'nonpenetration', hitPartName: 'turret_front', ammoName: '75mm_apcbc', ammoType: 'APCBC' },
    { time: 16, event: 'fire_off', who: 'B', player: 'Bravo', life: '2#1', Vehicle: 'tank_b', fireId: '9:1', firePart: 'engine_dm' },
    // An HE round that kills, ammo destroyed.
    { time: 20, event: 'shot', who: 'A', player: 'Alpha', life: '1#1', Vehicle: 'tank_a', other: 'Bravo', otherVehicle: 'tank_b', otherLife: '2#1', hitOutcome: 'kill', hitPartName: 'turret_top', destroyedParts: 'ammo_turret_01_dm', ammoName: '75mm_he', ammoType: 'HE' },
    { time: 20.05, event: 'dead', who: 'B', player: 'Bravo', life: '2#1', Vehicle: 'tank_b' },
    { time: 20.05, event: 'death', who: 'B', player: 'Bravo', life: '2#1', Vehicle: 'tank_b', other: 'Alpha', weapon: '75mm_gun' },
    { time: 21, event: 'bailout', who: 'B', player: 'Bravo', life: '2#1', Vehicle: 'tank_b' },
  ];
  const d = dataset(rows);
  const log = damageLogOf(d);
  const b = person(d, 'B');
  const a = person(d, 'A');
  const taken = (log.byVictim.get(b) ?? []).map((i) => log.events[i]);

  it('reads every hit, the fire as a span, and ties them to the unit hit and the shooter', () => {
    expect(log.game).toBe('warthunder');
    expect(taken.map((e) => e.kind)).toEqual(['penetration', 'fire', 'nopen', 'explosion']);
    expect(taken.every((e) => e.attackerPerson === a)).toBe(true);
    const fire = taken[1];
    expect(fire.end).toBe(16);
    expect(fire.part).toBe('engine_dm');
    expect(fire.local).toEqual([-2, 1, 0]);
    // The fire's attacker comes from the hit that lit it: said so, not recorded on the row.
    expect(fire.attackerRecorded).toBe(false);
    expect((log.byAttacker.get(a) ?? []).length).toBe(4);
  });

  it('marks the critical hit, the modules and the kill', () => {
    expect(taken[0].result).toBe('critical');
    expect(taken[0].damaged).toEqual(['driver_dm', 'engine_dm']);
    expect(taken[0].crew).toBe(1);
    expect(taken[2].result).toBe('none');
    expect(taken[3].result).toBe('kill');
    expect(taken[3].destroyed).toEqual(['ammo_turret_01_dm']);
    // `dead` and `death` of one moment are one death; the bail-out a note.
    const notes = (log.notesBy.get(b) ?? []).map((i) => log.notes[i]);
    expect(notes.map((n) => n.what)).toEqual(['death', 'bailout']);
    expect(notes[0].by).toBe('Alpha');
  });

  it('says what the data does not carry: no hit points in War Thunder', () => {
    expect(log.has.amount).toBe(false);
    expect(log.has.part).toBe(true);
    expect(log.has.modules).toBe(true);
    expect(log.has.overTime).toBe(true);
  });

  it('keeps each module\'s state over time', () => {
    const mods = moduleTracks(log, log.byVictim.get(b) ?? []);
    const engine = mods.find((m) => m.id === 'engine_dm')!;
    expect(engine.group).toBe('engine');
    expect(moduleStateAt(engine, 5)).toBe('ok');
    expect(moduleStateAt(engine, 10.05)).toBe('damaged');
    expect(moduleStateAt(engine, 12)).toBe('burning');
    expect(moduleStateAt(engine, 17)).toBe('damaged');
    const ammo = mods.find((m) => m.id === 'ammo_turret_01_dm')!;
    expect(moduleStateAt(ammo, 25)).toBe('destroyed');
    expect(mods.find((m) => m.id === 'driver_dm')!.group).toBe('crew');
  });

  it('sums by kind, part and attacker; dealt by the unit hit', () => {
    const s = summarise(taken);
    expect(s.count).toBe(4);
    expect(s.total).toBeNull();
    expect(s.byKind.find((k) => k.key === 'fire')!.seconds).toBeCloseTo(5.9, 3);
    expect(s.byPart.map((p) => p.key)).toContain('body_side');
    expect(s.byAttacker).toHaveLength(1);
    expect(s.byAttacker[0].key).toBe('Alpha');
    expect(s.byAttacker[0].weapons.map((w) => w.key)).toEqual(expect.arrayContaining(['75mm_apcbc', '75mm_he']));
    expect(s.modulesDamaged).toBe(2);
    expect(s.modulesDestroyed).toBe(1);
    const dealt = summarise((log.byAttacker.get(a) ?? []).map((i) => log.events[i]), 'dealt');
    expect(dealt.byAttacker[0].key).toBe('Bravo');
  });
});

describe('DCS (Tacview): damage rows with shooter and weapon type, crash, eject', () => {
  const rows: Row[] = [
    { time: 0, Event: '', who: 'Truck (M978) #b202', Shooter: '', Target: '' },
    { time: 0, Event: '', who: 'Viper (F-16C_50) #4304', Shooter: '', Target: '' },
    { time: 5, Event: 'damage', who: 'Truck (M978) #b202', Shooter: 'Viper (F-16C_50) #4304', Target: 'Truck (M978) #b202', Weapon: 'GBU_12', WeaponType: 'Weapon+Bomb', ShooterVehicle: 'F-16C_50', hitLocalX: 0.5, hitLocalY: 1, hitLocalZ: 0 },
    { time: 6, Event: 'damage', who: 'Truck (M978) #b202', Shooter: 'Viper (F-16C_50) #4304', Target: 'Truck (M978) #b202', Weapon: 'M61_20_HE', WeaponType: 'Projectile+Shell', ShooterVehicle: 'F-16C_50' },
    // The weapon's own `hit` row: not counted again.
    { time: 5, Event: 'hit', who: '(GBU_12) #d004', Shooter: 'Viper (F-16C_50) #4304', Target: 'Truck (M978) #b202', Weapon: 'GBU_12', WeaponType: 'Weapon+Bomb' },
    { time: 6.5, Event: 'death', who: 'Truck (M978) #b202', Shooter: 'Viper (F-16C_50) #4304', Target: 'Truck (M978) #b202', Weapon: 'M61_20_HE' },
    { time: 30, Event: 'eject', who: 'Viper (F-16C_50) #4304', Shooter: '', Target: '' },
    { time: 40, Event: 'crash', who: 'Viper (F-16C_50) #4304', Shooter: '', Target: 'Viper (F-16C_50) #4304' },
  ];
  const d = dataset(rows);
  const log = damageLogOf(d);
  it('reads the damaged unit\'s rows, kinds from the weapon type, the killing hit', () => {
    expect(log.game).toBe('tacview');
    const truck = (log.byVictim.get(person(d, 'Truck (M978) #b202')) ?? []).map((i) => log.events[i]);
    expect(truck.map((e) => [e.kind, e.weapon])).toEqual([
      ['explosion', 'GBU_12'],
      ['impact', 'M61_20_HE'],
    ]);
    expect(truck[0].attackerPerson).toBe(person(d, 'Viper (F-16C_50) #4304'));
    expect(truck[0].attackerVehicle).toBe('F-16C_50');
    expect(truck[1].result).toBe('kill');
    const viper = (log.byVictim.get(person(d, 'Viper (F-16C_50) #4304')) ?? []).map((i) => log.events[i]);
    expect(viper.map((e) => e.kind)).toEqual(['crash']);
    expect((log.notesBy.get(person(d, 'Viper (F-16C_50) #4304')) ?? []).map((i) => log.notes[i].what)).toEqual(['eject']);
    expect(log.has.amount).toBe(false);
    expect(log.has.part).toBe(false);
    expect(log.has.attacker).toBe(true);
  });
});

describe('World of Warships: hurt rows, impacts, fire ticks, dealt damage', () => {
  const base = { battleTime: 1 };
  const rows: Row[] = [
    { ...base, time: 0, event: 'position', who: 'S1', player: 'Me', vehicle: 'ship_me' },
    { ...base, time: 0, event: 'position', who: 'S2', player: 'Foe', vehicle: 'ship_foe' },
    // My salvo: two impacts on the foe, its hurt of the moment, my dealt-damage row.
    { ...base, time: 50, event: 'impact', who: 'S1', player: 'Me', vehicle: 'ship_me', otherVehicle: 'ship_foe', reason: '96', damageKind: 'penetration', damagePart: 'citadel', hitLocalX: 1, hitLocalY: 2, hitLocalZ: 3 },
    { ...base, time: 50, event: 'impact', who: 'S1', player: 'Me', vehicle: 'ship_me', otherVehicle: 'ship_foe', reason: '99', damageKind: 'overpen', damagePart: 'bow' },
    { ...base, time: 50.1, event: 'hurt', who: 'S2', player: 'Foe', vehicle: 'ship_foe', value: 3000, health: 20000 },
    { ...base, time: 50.1, event: 'damage', who: 'S1', player: 'Me', vehicle: 'ship_me', own: 1, value: 3000, health: 20000 },
    // A fire on the foe: start, three ticks, end.
    { ...base, time: 51, event: 'fire_on', who: 'S2', player: 'Foe', vehicle: 'ship_foe', fireId: 'f1', firePart: 'mid' },
    { ...base, time: 52, event: 'hurt', who: 'S2', player: 'Foe', vehicle: 'ship_foe', value: 100, health: 19900, damageKind: 'fire' },
    { ...base, time: 53, event: 'hurt', who: 'S2', player: 'Foe', vehicle: 'ship_foe', value: 100, health: 19800, damageKind: 'fire' },
    { ...base, time: 54, event: 'hurt', who: 'S2', player: 'Foe', vehicle: 'ship_foe', value: 100, health: 19700, damageKind: 'fire' },
    { ...base, time: 55, event: 'fire_off', who: 'S2', player: 'Foe', vehicle: 'ship_foe', fireId: 'f1' },
    // Flooding as ticks only, no start row.
    { ...base, time: 70, event: 'hurt', who: 'S1', player: 'Me', vehicle: 'ship_me', value: 50, health: 9950, damageKind: 'flooding' },
    { ...base, time: 71, event: 'hurt', who: 'S1', player: 'Me', vehicle: 'ship_me', value: 50, health: 9900, damageKind: 'flooding' },
    { ...base, time: 80, event: 'hurt', who: 'S1', player: 'Me', vehicle: 'ship_me', value: 1000, health: 8900, damageKind: 'torpedo', other: 'Foe' },
  ];
  const d = dataset(rows);
  const log = damageLogOf(d);
  const foe = (log.byVictim.get(person(d, 'S2')) ?? []).map((i) => log.events[i]);
  const me = (log.byVictim.get(person(d, 'S1')) ?? []).map((i) => log.events[i]);
  it('joins the hurt into the impacts: counts the shells, the damage once', () => {
    expect(log.game).toBe('wows');
    const direct = foe.filter((e) => e.kind !== 'fire');
    expect(direct.map((e) => [e.kind, e.part])).toEqual([
      ['penetration', 'citadel'],
      ['overpen', 'bow'],
    ]);
    expect(direct.reduce((s, e) => s + (e.amount ?? 0), 0)).toBe(3000);
    expect(direct[0].attackerPerson).toBe(person(d, 'S1'));
  });
  it('the fire is one span with its ticks\' damage, its attacker from the hit before', () => {
    const fire = foe.filter((e) => e.kind === 'fire');
    expect(fire).toHaveLength(1);
    expect(fire[0].time).toBe(51);
    expect(fire[0].end).toBe(55);
    expect(fire[0].amount).toBe(300);
    expect(fire[0].attacker).toBe('Me');
    expect(fire[0].attackerRecorded).toBe(false);
  });
  it('ticks without a start make a span; over-time damage summed apart', () => {
    expect(me.map((e) => e.kind)).toEqual(['flooding', 'torpedo']);
    expect(me[0].time).toBe(70);
    expect(me[0].end).toBe(71);
    expect(me[0].amount).toBe(100);
    const s = summarise(me);
    expect(s.total).toBe(1100);
    expect(s.overTimeTotal).toBe(100);
    expect(log.has.amount && log.has.health && log.has.overTime).toBe(true);
  });
});

describe('shooters and MOBAs: hurt rows with body parts, fire grenades, abilities', () => {
  it('Deadlock: a hit is on the victim alone, by the player of the hero it names', () => {
    const rows: Row[] = [
      { time: 1, event: 'damage', who: 'A', player: 'ann', hero: 'Silver', other: 'Paradox', value: 40 },
      { time: 1, event: 'damaged', who: 'B', player: 'bob', hero: 'Paradox', other: 'Silver', value: 40 },
      { time: 2, event: 'damaged', who: 'B', player: 'bob', hero: 'Paradox', other: '', value: 5 },
    ];
    const d = dataset(rows);
    const log = damageLogOf(d);
    expect(log.events.map((e) => [e.victim, e.attacker, e.attackerVehicle, e.amount])).toEqual([
      ['bob', 'ann', 'Silver', 40],
      ['bob', '', '', 5],
    ]);
    expect(log.events[0].attackerPerson).toBe(person(d, 'A'));
    // The player's name is the tracks' own column, not an attribute, in a file loaded by the guess.
    const bare = damageLogOf(dataset(rows.map(({ player: _player, ...r }) => r as Row)));
    expect([bare.events[0].attacker, bare.events[0].attackerVehicle]).toEqual(['A', 'Silver']);
  });

  it('CS2: body parts, a molotov\'s ticks as one fire, the fatal hurt', () => {
    const rows: Row[] = [
      { time: 1, event: 'hurt', who: 'V', player: 'Vic', other: 'Att', weapon: 'ak47', hitgroup: 'head', damage: 40, health: 60 },
      { time: 2, event: 'hurt', who: 'V', player: 'Vic', other: 'Att', weapon: 'inferno', hitgroup: 'generic', damage: 8, health: 52 },
      { time: 2.5, event: 'hurt', who: 'V', player: 'Vic', other: 'Att', weapon: 'inferno', hitgroup: 'generic', damage: 8, health: 44 },
      { time: 3, event: 'hurt', who: 'V', player: 'Vic', other: 'Att', weapon: 'hegrenade', hitgroup: 'generic', damage: 44, health: 0 },
      { time: 3, event: 'player_death', who: 'V', player: 'Vic', other: 'Att', weapon: 'hegrenade' },
      { time: 0, event: 'position', who: 'A', player: 'Att' },
    ];
    const d = dataset(rows);
    const log = damageLogOf(d);
    const ev = (log.byVictim.get(person(d, 'V')) ?? []).map((i) => log.events[i]);
    expect(ev.map((e) => e.kind)).toEqual(['impact', 'fire', 'explosion']);
    expect(ev[0].part).toBe('head');
    expect(ev[1].amount).toBe(16);
    expect(ev[1].end).toBe(2.5);
    expect(ev[2].result).toBe('kill');
    expect(ev[0].attackerPerson).toBe(person(d, 'A'));
  });
  it('Dota 2: abilities as their own kind', () => {
    const rows: Row[] = [{ time: 1, event: 'hurt', who: 'H', player: 'P1', hero: 'npc_dota_hero_axe', other: 'P2', inflictor: 'lina_laguna_blade', value: 600, health: 100 }];
    const log = damageLogOf(dataset(rows));
    expect(log.events[0].kind).toBe('ability');
    expect(log.events[0].weapon).toBe('lina_laguna_blade');
  });
});

describe('model helpers', () => {
  it('reads kind words and their spellings', () => {
    expect(kindWord('Penetration')).toBe('penetration');
    expect(kindWord('citadel')).toBe('penetration');
    expect(kindWord('over-penetration')).toBe('overpen');
    expect(kindWord('flood')).toBe('flooding');
    expect(kindWord('nonsense')).toBeNull();
  });
  it('kinds from weapons', () => {
    expect(kindOfWeapon('molotov')).toBe('fire');
    expect(kindOfWeapon('world')).toBe('fall');
    expect(kindOfWeapon('Mk 15 torpedo')).toBe('torpedo');
    expect(kindOfWeapon('AGM_65D')).toBe('explosion');
    expect(kindOfWeapon('m4a1')).toBe('impact');
  });
  it('over-time kinds are striped, impacts flat', () => {
    expect(kindFill('fire')).toMatch(/repeating-linear-gradient/);
    expect(kindFill('flooding')).toMatch(/repeating-linear-gradient/);
    expect(kindFill('penetration')).not.toMatch(/gradient/);
  });
  it('module words and groups', () => {
    expect(partWords('radiator_l_dm')).toBe('radiator l');
    expect(partWords('turret_01_front')).toBe('turret 1 front');
    expect(moduleGroup('commander_dm')).toBe('crew');
    expect(moduleGroup('transmission_dm')).toBe('engine');
    expect(moduleGroup('gun_barrel_dm')).toBe('weapon');
    expect(moduleGroup('track_l_dm')).toBe('mobility');
  });
});

describe('World of Warships contract (heat3d-wows 0.11): per-shell damage, shared bookings, module rows', () => {
  const base = { battleTime: 1 };
  const rows: Row[] = [
    { ...base, time: 0, event: 'position', who: 'S1', player: 'Me', vehicle: 'ship_me' },
    { ...base, time: 0, event: 'position', who: 'S2', player: 'Foe', vehicle: 'ship_foe' },
    // The recording player's own shell, its damage on the impact (exact), and the foe's hurt of the same booking.
    { ...base, time: 10, event: 'impact', who: 'S1', player: 'Me', vehicle: 'ship_me', otherVehicle: 'ship_foe', other: 'Foe', reason: '98', damageKind: 'penetration', damagePart: 'citadel', value: 4000, matchedBy: 'exact' },
    { ...base, time: 10.05, event: 'hurt', who: 'S2', player: 'Foe', vehicle: 'ship_foe', other: 'Me', value: 4000, health: 16000, damageKind: 'penetration', matchedBy: 'exact' },
    // Three shells booked as one number.
    { ...base, time: 20, event: 'impact', who: 'S1', player: 'Me', vehicle: 'ship_me', otherVehicle: 'ship_foe', other: 'Foe', reason: '96', damageKind: 'penetration', damagePart: 'bow', matchedBy: 'group' },
    { ...base, time: 20, event: 'impact', who: 'S1', player: 'Me', vehicle: 'ship_me', otherVehicle: 'ship_foe', other: 'Foe', reason: '96', damageKind: 'penetration', damagePart: 'midship', matchedBy: 'group' },
    { ...base, time: 20, event: 'impact', who: 'S1', player: 'Me', vehicle: 'ship_me', otherVehicle: 'ship_foe', other: 'Foe', reason: '100', damageKind: 'overpen', damagePart: 'stern', matchedBy: 'group' },
    { ...base, time: 20.1, event: 'hurt', who: 'S2', player: 'Foe', vehicle: 'ship_foe', other: 'Me', value: 2400, health: 13600, matchedBy: 'group' },
    // A module knocked out and repaired; a flood with its place.
    { ...base, time: 21, event: 'module', who: 'S2', player: 'Foe', vehicle: 'ship_foe', damagePart: 'main_turret', gunId: 1, moduleState: 'out', value: 0 },
    { ...base, time: 50, event: 'module', who: 'S2', player: 'Foe', vehicle: 'ship_foe', damagePart: 'main_turret', gunId: 1, moduleState: 'repaired', value: 0.4 },
    { ...base, time: 22, event: 'flood_on', who: 'S2', player: 'Foe', vehicle: 'ship_foe', floodId: 'w1', floodPart: 'flood zone 1', other: 'Me', floodLocalX: 50, floodLocalY: 0, floodLocalZ: 5 },
    { ...base, time: 25, event: 'flood_off', who: 'S2', player: 'Foe', vehicle: 'ship_foe', floodId: 'w1' },
  ];
  const d = dataset(rows);
  const log = damageLogOf(d);
  const foe = (log.byVictim.get(person(d, 'S2')) ?? []).map((i) => log.events[i]);
  it('the exact shell keeps its own damage, the hurt of the same booking is not counted again', () => {
    const cit = foe.find((e) => e.part === 'citadel')!;
    expect(cit.amount).toBe(4000);
    expect(cit.healthAfter).toBe(16000);
    expect(cit.amountShells).toBe(1);
    expect(summarise(foe).total).toBe(6400);
  });
  it('a booking for several shells sits on the first, said as theirs together', () => {
    const group = foe.filter((e) => e.time === 20);
    expect(group).toHaveLength(3);
    expect(group.filter((e) => e.amount !== null)).toHaveLength(1);
    expect(group.find((e) => e.amount !== null)!.amountShells).toBe(3);
  });
  it('module rows give the module\'s state over time; the flood a span with its place and attacker', () => {
    const tracks = moduleTracks(log, log.byVictim.get(person(d, 'S2')) ?? [], [], log.moduleRows);
    const turret = tracks.find((m) => m.id === 'main_turret 2')!;
    expect(moduleStateAt(turret, 30)).toBe('out');
    expect(moduleStateAt(turret, 55)).toBe('repaired');
    const flood = foe.find((e) => e.kind === 'flooding')!;
    expect(flood.end).toBe(25);
    expect(flood.local).toEqual([50, 0, 5]);
    expect(flood.attacker).toBe('Me');
    expect(flood.attackerRecorded).toBe(true);
    expect(log.has.modules).toBe(true);
  });
});
