/** What a look with real matches found unclear on the card and in the damage window (2026-12-31); made-up rows. */
import { beforeAll, describe, expect, it } from 'vitest';
import { setLanguage } from '../../i18n';
import { dataset, person, type Row } from '../../damage/testRows';
import { moduleTracks, summarise, type DamageEvent } from '../../damage/model';
import { damageLogOf, damageLogSteps, healthAfterLast, hitsUpTo } from '../../damage/read';
import { prettyVehicle } from '../replay/units';
import { alike } from './DamagePanel';
import { weaponWords, weaponWordsOf } from '../replay/killedText';
import { fieldText } from '../replay/fields';
import { vehicleFieldText } from '../replay/kindFields';
import { partLabel } from '../../damage/partName';
import { burnsOf } from '../../damage/repairs';
import { DamageEvents } from '../../damage/events';

beforeAll(() => setLanguage('en'));

const event = (more: Partial<DamageEvent>): DamageEvent =>
  ({ time: 1, end: null, kind: 'penetration', victimPerson: 0, victim: 'Ann', victimVehicle: '', attackerPerson: -1, attacker: '', attackerVehicle: '', weapon: '', ammo: '', part: '', damaged: [], destroyed: [], knockedOut: [], amount: 100, healthAfter: null, result: 'unknown', life: '', match: '', row: -1, ...more }) as DamageEvent;

describe('the damage window at first sight', () => {
  it('one enemy is one line, though the file names them only now and then', () => {
    const s = summarise([
      event({ attackerPerson: 7, attackerVehicle: 'PGSA104-Rhein' }),
      event({ attackerPerson: 7, attacker: 'Bob', attackerVehicle: 'PGSA104-Rhein' }),
      // A fire names who lit it, without their track or ship.
      event({ attacker: 'Bob', kind: 'fire', end: 9 }),
      event({ attackerPerson: 8, attackerVehicle: 'PGSA104-Rhein' }),
    ]);
    expect(s.byAttacker.map((a) => [a.key, a.person, a.vehicle, a.count])).toEqual([['Bob', 7, 'PGSA104-Rhein', 3], ['', 8, 'PGSA104-Rhein', 1]]);
  });

  it('a pilot shot twice by the same one in two lives has one enemy, not two with numbers', () => {
    const s = summarise([event({ attacker: 'Viper (F-16C_50) #1903', attackerPerson: 3, attackerVehicle: 'F-16C_50' }), event({ attacker: 'Viper (F-16C_50) #2f06', attackerPerson: 4, attackerVehicle: 'F-16C_50' }), event({ attacker: 'Bot #3' })]);
    expect(s.byAttacker.map((a) => [a.key, a.count])).toEqual([['Viper', 2], ['Bot #3', 1]]);
  });

  it('two vehicles of one player stay two lines, and a hit without the vehicle is guessed to neither', () => {
    const s = summarise([event({ attacker: 'Bob', attackerVehicle: 'tank_a' }), event({ attacker: 'Bob', attackerVehicle: 'plane_b' }), event({ attacker: 'Bob' })]);
    expect(s.byAttacker.map((a) => a.vehicle).sort()).toEqual(['', 'plane_b', 'tank_a']);
  });

  it('ten turrets in the order of their numbers, equal parts in equal state counted', () => {
    const rows = [1, 10, 2].map((n) => ({ id: `secondary_turret ${n}`, time: 5, state: 'damaged' as const, health: null, by: '', row: -1, person: 0, life: '', match: '' }));
    const guns = ['aa_mount 1', 'aa_mount 2', 'aa_mount 3'].map((id, i) => ({ id, time: 5, state: i ? ('damaged' as const) : ('destroyed' as const), health: null, by: '', row: -1, person: 0, life: '', match: '' }));
    const tracks = moduleTracks({ events: DamageEvents.from([]) }, [], [], [...rows, ...guns]);
    expect(alike(tracks, 6).map((m) => `${m.label} ${m.state} ${m.ids.length}`)).toEqual([
      'Anti-air gun destroyed 1', 'Anti-air gun damaged 2', 'Secondary turret 1 damaged 1', 'Secondary turret 2 damaged 1', 'Secondary turret 10 damaged 1',
    ]);
    expect(new Set(tracks.map((m) => m.group))).toEqual(new Set(['weapon']));
  });

  it("ships and tanks without the game's own number before their name", () => {
    expect(['PWSB014-Yavuz-Sultan-Selim', 'PJSB008-Ishizuchi-1921', 'usa:A92_M60', 'germ_pzkpfw_III_ausf_J', 'F-16C_50', 'Yak-9T'].map(prettyVehicle)).toEqual(['Yavuz Sultan Selim', 'Ishizuchi', 'M60', 'pzkpfw III ausf J', 'F-16C 50', 'Yak-9T']);
  });
});

describe('words of the game in the reader\'s language', () => {
  it('plates, rounds and guns in German', async () => {
    await setLanguage('de');
    try {
      expect(['turret_front', 'turret_03_side', 'body_top', 'superstructure_back_dm'].map(partLabel)).toEqual(['Turm vorn', 'Turm 3, Seite', 'Wanne oben', 'Aufbau hinten']);
      expect(['torpedo', 'main_gun', 'Armor-piercing incendiary shell', 'High-explosive fragmentation tracer shell', 'ap_i', 'HE'].map(weaponWords)).toEqual([
        'Torpedo', 'Hauptgeschütz', 'panzerbrechendes Brandgeschoss', 'Sprenggeschoss', 'AP-I', 'HE',
      ]);
    } finally {
      await setLanguage('en');
    }
  });

  it('a gun on a vehicle, as Arma 3 writes it, names the vehicle once', async () => {
    const id = 'Truck (Open/M2) [M2 [M2 Ball]]';
    expect(weaponWords(id)).toBe('M2 [M2 Ball] on Truck (Open/M2)');
    expect(weaponWordsOf(id, 'Truck (Open/M2)')).toBe('M2 [M2 Ball]');
    expect(weaponWordsOf(id, 'Player One')).toBe('M2 [M2 Ball] on Truck (Open/M2)');
    // A rifle with its round and a mod's mark before a name stay; brackets with nothing in them go.
    expect(['L85A3 [M855A1 EPR]', '[CUP] Mk16 STD [Woodland]', 'AH-64D []', ' []'].map(weaponWords)).toEqual(['L85A3 [M855A1 EPR]', '[CUP] Mk16 STD [Woodland]', 'AH-64D', '']);
    await setLanguage('de');
    expect(weaponWords(id)).toBe('M2 [M2 Ball] auf Truck (Open/M2)');
    await setLanguage('en');
  });

  it('a helicopter that still burns at the end was not destroyed because its last pilot died in a tank', () => {
    const fire = (life: string, victimVehicle: string) => event({ kind: 'fire', time: 5, end: 30, life, victimVehicle });
    const death = { time: 20, what: 'death', person: 0, by: '', weapon: '', life: '71' } as never;
    expect(burnsOf([fire('70', 'BP_Loach'), fire('71', 'BP_M60T')], [death]).map((b) => [b.vehicle, b.died])).toEqual([['BP_Loach', false], ['BP_M60T', true]]);
    expect(burnsOf([fire('71', 'BP_M60T')], [death])[0].vehicle).toBe('');
    // Two lives of a War Thunder player, each its own track: named as the card names them, not `a25_mk_8`.
    const life = (p: number, v: string) => event({ kind: 'fire', time: p, end: p + 2, victimPerson: p, victimVehicle: v });
    expect(burnsOf([life(1, 'uk_a25_mk_8'), life(2, 'yak-9t')], []).map((b) => b.person)).toEqual([1, 2]);
    expect(burnsOf([fire('70', 'BP_Loach'), fire('71', 'BP_M60T')], [death]).map((b) => b.person)).toEqual([-1, -1]);
  });
});

describe("the card beside the window", () => {
  it('counts the hits the window counts, and says the health left after the last one', () => {
    const at = (time: number, who: string, more: Record<string, string | number> = {}) => ({ time, who, event: 'position', ...more }) as Row;
    const d = dataset([
      at(0, 'Ann'), at(0, 'Bob'),
      { time: 5, who: 'Ann', event: 'damaged', other: 'Bob', weapon: 'gun', damage: 300, health: 700 } as Row,
      { time: 8, who: 'Ann', event: 'damaged', other: 'Bob', weapon: 'gun', damage: 700, health: 0 } as Row,
      at(9, 'Ann'), at(9, 'Bob'),
    ]);
    const log = damageLogOf(d);
    const ann = person(d, 'Ann');
    expect([4, 6, 9].map((t) => hitsUpTo(log, ann, t, 'taken'))).toEqual([0, 1, 2]);
    expect(hitsUpTo(log, person(d, 'Bob'), 9, 'dealt')).toBe(2);
    expect([4, 6, 9].map((t) => healthAfterLast(log, ann, t))).toEqual([NaN, 700, 0]);
  });

  it('knows no health of somebody back after they died, until they are hurt again', () => {
    const d = dataset([
      { time: 5, who: 'Ann', event: 'damaged', other: 'Bob', weapon: 'gun', damage: 100, health: 0 } as Row,
      { time: 5, who: 'Ann', event: 'death' } as Row,
      { time: 20, who: 'Ann', event: 'spawn' } as Row,
      { time: 30, who: 'Ann', event: 'damaged', other: 'Bob', weapon: 'gun', damage: 40, health: 60 } as Row,
    ]);
    const log = damageLogOf(d);
    expect([5.2, 25, 31].map((t) => healthAfterLast(log, person(d, 'Ann'), t))).toEqual([0, NaN, 60]);
  });

  it('says both of the match on show, of several on one clock', () => {
    const hit = (time: number, match: string, health: number): Row => ({ time, who: 'Ann', match, event: 'damaged', other: 'Bob', weapon: 'gun', damage: 100, health });
    const rows: Row[] = [{ time: 0, who: 'Ann', match: 'one', event: 'position' }, { time: 0, who: 'Ann', match: 'two', event: 'position' }, hit(2, 'two', 400), hit(3, 'one', 900), hit(4, 'two', 300), ...[4.4, 4.6].flatMap((time) => ['one', 'two'].map((match) => ({ time, who: 'Ann', match, event: 'position' }))), hit(5, 'one', 800)];
    const d = Object.assign(dataset(rows), { sessionId: Uint32Array.from(rows, (r) => (r.match === 'one' ? 0 : 1)), sessionLabels: ['one', 'two'] });
    d.attrs.find((a) => a.name === 'health')!.max = 900;
    for (const g = damageLogSteps(d); !g.next().done; );
    const ann = person(d, 'Ann');
    const card = (session: number, id: string) =>
      fieldText({ d, unit: { name: 'Ann', persons: [ann] } as never, person: ann, time: 4.5, session, units: 'metric' as never, pos: { x: 0, y: 0, z: 0 }, k: 1, ref: null }, id, () => '');
    expect([0, 1].map((s) => card(s, 'health').replace(/\D/g, ''))).toEqual(['900', '300']);
    expect([0, 1].map((s) => vehicleFieldText({ d, person: ann, time: 4.5, match: s + 1, units: 'metric' } as never, 'hitsTaken'))).toEqual(['1', '2']);
  });
});

describe('Squad: every loss told twice', () => {
  it('a burning vehicle is one fire with its points, not a hit a second; the tank taken next has its own', () => {
    const v = { who: 'Ann', pawn: '', seat: '' };
    const heli = { ...v, type: 'Helicopter', vehicle: 'BP_Loach', entity: 70 };
    const tank = { ...v, type: 'Tank', vehicle: 'BP_M60T', entity: 71 };
    const rows: Row[] = [];
    for (let t = 10; t < 20; t++) {
      rows.push({ time: t, event: 'damaged', ...heli, health: 500 - (t - 10) * 2 } as unknown as Row);
      rows.push({ time: t, event: 'hit', ...heli, detail: 'SQBurningDamage' } as unknown as Row);
    }
    rows.push(
      { time: 12.5, event: 'damaged', ...tank, health: 1400 } as unknown as Row, { time: 12.5, event: 'hit', ...tank, detail: 'BP_Kinetic_DamageType' } as unknown as Row,
      { time: 14.5, event: 'damaged', ...tank, health: 600 } as unknown as Row, { time: 14.5, event: 'hit', ...tank, detail: 'BP_Kinetic_DamageType' } as unknown as Row,
    );
    const log = damageLogOf(dataset(rows.sort((a, b) => a.time - b.time)));
    expect([...log.events].map((e) => [e.kind, e.life, e.amount])).toEqual([['fire', '70', 18], ['impact', '71', null], ['impact', '71', 800]]);
    expect(weaponWords(log.events.at(2).weapon)).toBe('armour-piercing round');
  });
});
