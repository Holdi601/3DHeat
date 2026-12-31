import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { hitsFromDataset, type VehicleHit } from './hits';
import { boneRegion, regionOf } from './regions';
import { findPlaces, localFromWorld, placeOf } from './places';
import { inArea, countsByVolume, placeless } from './area';
import { figureOfVehicle } from './scene';
import { parseAcmi } from '../data/acmiTable';
import { marksFrom, partOnly, retarget } from '../figures/hitmarks';

type Row = Record<string, string | number> & { time: number; x?: number; y?: number; z?: number; yaw?: number; who?: string };

/**
 * A dataset of rows given as objects, with places (x, y, z in the world, y
 * up), headings (`yaw`, radians, clockwise from -z) and tracks (`who`): text
 * columns become categories, numbers numbers (NaN where a row has none).
 */
function dataset(rows: Row[], opts: { unitsPerMetre?: number } = {}): Dataset {
  const own = new Set(['time', 'x', 'y', 'z', 'yaw', 'who']);
  const names = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((n) => !own.has(n));
  const attrs: AttributeColumn[] = names.map((name) => {
    const isText = rows.some((r) => typeof r[name] === 'string');
    if (isText) {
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
    const data = new Float32Array(rows.map((r) => (typeof r[name] === 'number' ? (r[name] as number) : NaN)));
    return { name, kind: 'number', data, min: 0, max: 0 };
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
    px: new Float32Array(rows.map((r) => r.x ?? NaN)),
    py: new Float32Array(rows.map((r) => r.y ?? 0)),
    pz: new Float32Array(rows.map((r) => r.z ?? NaN)),
    time: new Float32Array(rows.map((r) => r.time)),
    timeSorted: true,
    yaw: rows.some((r) => r.yaw !== undefined) ? new Float32Array(rows.map((r) => r.yaw ?? NaN)) : null,
    pitch: null,
    personId,
    personLabels: labels,
    personTeam: null,
    sessionId: null,
    sessionLabels: [],
    entitySize: opts.unitsPerMetre ? opts.unitsPerMetre * 0.8 : undefined,
  } as unknown as Dataset;
}

const close = (a: number[] | null, b: number[], eps = 1e-3) => {
  expect(a).not.toBeNull();
  a!.forEach((v, i) => expect(v).toBeCloseTo(b[i], -Math.log10(eps)));
};

describe('bones and hit zones as body regions', () => {
  it('reads Unreal, Arma and Reforger names', () => {
    expect(regionOf('head')).toBe('head');
    expect(regionOf('neck_01')).toBe('head');
    expect(regionOf('spine_01')).toBe('stomach');
    expect(regionOf('spine_04')).toBe('chest');
    expect(regionOf('pelvis')).toBe('stomach');
    expect(regionOf('upperarm_l')).toBe('left_arm');
    expect(regionOf('hand_r')).toBe('right_arm');
    expect(regionOf('calf_l')).toBe('left_leg');
    expect(regionOf('rightupleg')).toBe('right_leg');
    expect(regionOf('leftforearm')).toBe('left_arm');
    expect(regionOf('LArm')).toBe('left_arm');
    expect(regionOf('RLeg')).toBe('right_leg');
    expect(regionOf('Abdomen')).toBe('stomach');
    expect(regionOf('spine3')).toBe('chest');
    // CS2's names that are no body part stay none.
    expect(regionOf('generic')).toBeNull();
    expect(regionOf('gear')).toBeNull();
    expect(boneRegion('')).toBeNull();
  });
});

describe('hits of the other replay sources', () => {
  it('reads OCAP hits and kills: victim, killer, weapon, distance, no point', () => {
    const d = dataset([
      { time: 1, who: 'Alpha', x: 0, z: 0, Event: '', Victim: '', Killer: '', Weapon: '', Type: 'Infantry', Vehicle: '' },
      { time: 2, who: 'Bravo', x: 100, z: 0, Event: '', Victim: '', Killer: '', Weapon: '', Type: 'Tank', Vehicle: 'T-72' },
      { time: 10, who: 'Alpha', x: 0, z: 0, Event: 'hit ← Bravo (125mm, 100 m)', Victim: 'Alpha', Killer: 'Bravo', Weapon: '125mm', Type: 'Infantry', Vehicle: '', Distance: 100 },
      { time: 10, who: 'Bravo', x: 100, z: 0, Event: 'hit → Alpha (125mm, 100 m)', Victim: 'Alpha', Killer: 'Bravo', Weapon: '125mm', Type: 'Tank', Vehicle: 'T-72', Distance: 100 },
      { time: 11, who: 'Alpha', x: 0, z: 0, Event: 'killed ← Bravo (125mm, 100 m)', Victim: 'Alpha', Killer: 'Bravo', Weapon: '125mm', Type: 'Infantry', Vehicle: '', Distance: 100 },
      { time: 20, who: 'Bravo', x: 100, z: 0, Event: 'hit ← Alpha (RPG, 90 m)', Victim: 'Bravo', Killer: 'Alpha', Weapon: 'RPG', Type: 'Tank', Vehicle: 'T-72', Distance: 90 },
    ]);
    const set = hitsFromDataset(d);
    expect(set.source).toBe('ocap');
    // The killer's own "hit →" row is not a second hit.
    expect(set.hits).toHaveLength(3);
    const [hit, kill, onTank] = set.hits;
    expect(hit).toMatchObject({ vehicle: 'soldier', victim: 'Alpha', shooter: 'Bravo', weapon: '125mm', distance: 100, local: null, fatal: true });
    expect(kill).toMatchObject({ outcome: 'kill', killingShot: true });
    expect(onTank).toMatchObject({ vehicle: 'T-72', victim: 'Bravo', shooter: 'Alpha', outcome: 'hit' });
    expect(set.vehicles.get('soldier')!.kind).toBe('person');
    expect(set.vehicles.get('T-72')!.kind).toBe('Tank');
  });

  it("reads Dota 2's hurts: the hero, the attacker, the ability, the damage; the killer's last is the killing one", () => {
    const d = dataset([
      { time: 1, who: 'p1', player: 'p1', hero: 'Doom', life: '1', event: 'hurt', other: 'hero_hoodwink', value: 46, text: '', x: 0, z: 0 },
      { time: 2, who: 'p1', player: 'p1', hero: 'Doom', life: '1', event: 'hurt', other: 'hero_hoodwink', value: 120, text: 'hoodwink_bushwhack', x: 0, z: 0 },
      { time: 2.5, who: 'p1', player: 'p1', hero: 'Doom', life: '1', event: 'death', other: 'hero_hoodwink', x: 0, z: 0 },
    ]);
    const set = hitsFromDataset(d);
    expect(set.source).toBe('dota');
    expect(set.hits).toHaveLength(2);
    expect(set.hits[0]).toMatchObject({ vehicle: 'Doom', shooter: 'hero_hoodwink', damage: 46, weapon: '', outcome: 'damage', toDeath: 1.5 });
    expect(set.hits[1]).toMatchObject({ weapon: 'hoodwink_bushwhack', killingShot: true, outcome: 'kill' });
    expect(set.hits[1].share).toBeCloseTo(120 / 166);
    expect(figureOfVehicle(set.vehicles.get('Doom')!)).toBe('soldier');
  });

  it('names the player behind the hero who did it, in each match their own (Deadlock, Dota 2)', () => {
    const row = (match: string, time: number, player: string, hero: string, more: object = {}) => ({ time, who: `${match} ${player}`, match, player, hero, event: 'position', other: '', hitBone: '', x: 0, z: 0, ...more });
    const hit = { event: 'damaged', hitBone: 'left_arm', hitLocalX: 0, hitLocalY: 1.7, hitLocalZ: -0.35, value: 12 };
    const d = dataset([
      row('m1', 0, 'ann', 'Grey Talon'), row('m1', 0, 'bob', 'Ivy'), row('m2', 0, 'cid', 'Ivy'), row('m2', 0, 'dan', 'Grey Talon'), row('m2', 0, 'eve', 'Grey Talon'),
      row('m1', 1, 'bob', 'Ivy', { ...hit, other: 'Grey Talon' }), row('m2', 1, 'dan', 'Grey Talon', { ...hit, other: 'Ivy' }),
      // Two of one hero in a match, and a trooper: the name as the data gives it.
      row('m2', 2, 'cid', 'Ivy', { ...hit, other: 'Grey Talon' }), row('m1', 2, 'bob', 'Ivy', { ...hit, other: '' }),
    ]);
    const set = hitsFromDataset(d);
    expect(set.hits.map((h) => [h.victim, h.shooter, h.shooterVehicle])).toEqual([['bob', 'ann', 'Grey Talon'], ['dan', 'cid', 'Ivy'], ['cid', 'Grey Talon', ''], ['bob', '', '']]);
    expect(set.hits[0]).toMatchObject({ vehicle: 'soldier', region: 'left_arm', damage: 12 });
    expect([...set.hits[0].local!].map((v) => Math.round(v * 100) / 100)).toEqual([0, 1.7, -0.35]);
  });

  it("places Squad's vehicle hits in the vehicle's frame from its own rows, with the damage of the moment", () => {
    // A vehicle facing east (yaw 90 deg), 100 units a metre; struck 2 m ahead and 1 m to its right, 0.5 m up.
    const yaw = Math.PI / 2;
    const d = dataset(
      [
        { time: 0, who: 'BP_Tank', player: 'BP_Tank', pawn: 'BP_Tank', entity: '7', event: 'spawn', health: 1000, x: 1000, y: 0, z: 2000, yaw, detail: '' },
        { time: 5, who: 'BP_Tank', player: 'BP_Tank', pawn: 'BP_Tank', entity: '7', event: 'vehicle', health: NaN, x: 1000, y: 0, z: 2000, yaw, detail: '' },
        { time: 6, who: 'BP_Tank', player: 'BP_Tank', pawn: 'BP_Tank', entity: '7', event: 'hit', x: 1200, y: 50, z: 2100, yaw: 0, detail: 'SQDamageType_AP' },
        { time: 6, who: 'BP_Tank', player: 'BP_Tank', pawn: 'BP_Tank', entity: '7', event: 'damaged', health: 700, x: 1000, y: 0, z: 2000, yaw, detail: '' },
        { time: 7, who: 'BP_Tank', player: 'BP_Tank', pawn: 'BP_Tank', entity: '7', event: 'destroyed', health: 0, x: 1000, y: 0, z: 2000, yaw, detail: '' },
      ],
      { unitsPerMetre: 100 },
    );
    const set = hitsFromDataset(d);
    expect(set.source).toBe('squad');
    // No speed and no damaged parts in the file: said, not left out.
    expect([set.hits[0].speedBasis, set.hits[0].partsBasis]).toEqual(['none', 'none']);
    expect(set.hits).toHaveLength(1);
    const h = set.hits[0];
    close(h.local, [2, 0.5, 1]);
    expect(h).toMatchObject({ vehicle: 'BP_Tank', weapon: 'SQDamageType_AP', damage: 300, healthAfter: 700, outcome: 'kill', killingShot: true, life: '7' });
  });

  it('turns a world point into a unit frame by its heading', () => {
    const d = dataset([{ time: 0, who: 'a', x: 0, y: 0, z: 0, yaw: 0 }]);
    // Heading north (-z): 3 m north is ahead, 1 m east is right.
    close(localFromWorld(d, 0, 1, 2, -3), [3, 2, 1]);
  });

  it("reads IL-2's hits on the player's aircraft, in its frame, with the force", () => {
    const d = dataset([{ time: 3, who: 'me', player: 'me', Vehicle: 'Bf 109 G-6', event: 'hit', local_x: 1.5, local_y: 0.2, local_z: -3, force: 870, force_x: 0, force_y: 0, force_z: 2 }]);
    const set = hitsFromDataset(d);
    expect(set.source).toBe('il2');
    // No speed and no damaged parts in the file: said, not left out.
    expect([set.hits[0].speedBasis, set.hits[0].partsBasis]).toEqual(['none', 'none']);
    expect(set.hits[0]).toMatchObject({ vehicle: 'Bf 109 G-6', local: [1.5, Math.fround(0.2), -3], dir: [0, 0, 1], code: 'hit 870 N' });
  });

  it("reads a victim's row naming a bone: a soldier hit on that body part", () => {
    const d = dataset([{ time: 3, who: 'Joe', player: 'Joe', event: 'impact', other: 'Ann', hitBone: 'upperarm_l', damage: 30, health: 70 }]);
    const set = hitsFromDataset(d);
    expect(set.hits[0]).toMatchObject({ vehicle: 'soldier', victim: 'Joe', shooter: 'Ann', region: 'upperarm_l', damage: 30, outcome: 'damage' });
    expect(regionOf(set.hits[0].region!)).toBe('left_arm');
  });
});

describe('Tacview hits', () => {
  const acmi = [
    'FileType=text/acmi/tacview',
    'FileVersion=2.2',
    '0,ReferenceLongitude=0,ReferenceLatitude=0',
    '#0',
    '101,T=0|0|5000|0|0|0,Type=Air+FixedWing,Name=F-16C_50,Pilot=Viper,Coalition=Allies',
    '201,T=0.02|0|5000|0|0|90,Type=Air+FixedWing,Name=MiG-29A,Pilot=Fulcrum,Coalition=Enemies,Health=1',
    '301,T=0.001|0|5000|0|0|90,Type=Weapon+Missile,Name=AIM-120C,Parent=101',
    '#10',
    '201,T=0.02|0|5000|0|0|90,Health=1',
    '301,T=0.0199|0|5000|0|0|90',
    '#10.5',
    '-301',
    '#11',
    '201,T=0.02|0|5000|0|0|90,Health=0.4',
    '0,Event=Timeout|SourceId:101|AmmoType:AIM-120C|TargetId:201|Outcome:Kill',
    '#12',
    '0,Event=Destroyed|201|',
    '#20',
    '101,T=0|0|5000|0|0|0',
  ].join('\n');

  function load(...texts: string[]): Dataset {
    const rows = texts.length > 1 ? texts.flatMap((x, i) => rowsOf(x).map((r) => ({ ...r, match: `flight ${i}` }))) : rowsOf(texts[0] ?? acmi);
    // Their own rows by track and time, as the viewer keeps them.
    return dataset(rows.sort((a, b) => a.time - b.time));
  }

  function rowsOf(text: string): Row[] {
    const t = parseAcmi(text, 'test');
    // Rows as the viewer loads them: X east, Altitude up, Y north as -z; Heading as the yaw.
    const col = (n: string) => t.data[t.columns.indexOf(n)];
    const rows: Row[] = [];
    for (let i = 0; i < t.rows; i++) {
      const r: Row = { time: (col('Time') as Float64Array)[i], who: (col('Object') as string[])[i] };
      r.x = (col('X') as Float64Array)[i];
      r.y = (col('Altitude') as Float64Array)[i];
      r.z = -(col('Y') as Float64Array)[i];
      r.yaw = ((col('Heading') as Float64Array)[i] * Math.PI) / 180;
      for (const n of ['Type', 'Name', 'Event', 'EventObjects', 'Parent']) if (t.columns.includes(n)) r[n] = (col(n) as string[])[i] ?? '';
      if (t.columns.includes('Health')) r.Health = (col('Health') as Float64Array)[i];
      if (t.columns.includes('Roll')) r.Roll = (col('Roll') as Float64Array)[i];
      rows.push(r);
    }
    return rows;
  }

  it('keeps every field of a Timeout event', () => {
    const t = parseAcmi(acmi, 'test');
    const ev = t.data[t.columns.indexOf('Event')] as string[];
    expect(ev).toContain('Timeout: SourceId:101|AmmoType:AIM-120C|TargetId:201|Outcome:Kill');
  });

  it('places a missile that ended at an aircraft on it, from its launcher, with the outcome and the damage', () => {
    const d = load();
    const set = hitsFromDataset(d);
    expect(set.source).toBe('acmi');
    expect(set.hits).toHaveLength(1);
    const h = set.hits[0];
    expect(h.vehicle).toBe('MiG-29A');
    expect(h.shooter).toMatch(/Viper/);
    expect(h.weapon).toBe('AIM-120C');
    expect(h.killingShot).toBe(true);
    expect(h.outcome).toBe('kill');
    expect(h.damage).toBeCloseTo(60);
    // The file has no speed of its own: measured from where the missile was, and said so.
    expect(h.speedBasis).toBe('measured');
    expect(h.speed!).toBeGreaterThan(0);
    // The missile ended ~11 m short of the MiG along its own way: behind it (the MiG heads east, the missile came from the west).
    expect(h.local).not.toBeNull();
    expect(h.local![0]).toBeLessThan(-5);
    expect(Math.abs(h.local![2])).toBeLessThan(1);
    expect(h.dir![0]).toBeGreaterThan(0.9);
    expect(set.vehicles.get('MiG-29A')!.kind).toBe('Air+FixedWing');
  });

  // The same mission flown again: the same ids and names, on one clock.
  it('keeps the flights apart where several are loaded', () => {
    const missed = acmi.replace('301,T=0.0199|0|5000|0|0|90', '301,T=0.0199|0.02|9000|0|0|90').replace(',Health=0.4', '').replace(/^0,Event=.*$/gm, '#11.9');
    const later = acmi.replace(/^#1(\d)/gm, '#3$1').replace('#20', '#40').replace('Viper', 'Other');
    const said = (d: Dataset) => hitsFromDataset(d).hits.map((h) => [h.time, h.shooter, h.vehicle, h.outcome, h.damage, h.share, h.toDeath, h.distance, h.local?.[0]]);
    const each = [acmi, missed, later].flatMap((x) => said(load(x)));
    expect(each).toHaveLength(2);
    expect(said(load(acmi, missed, later)).sort()).toEqual(each.sort());
    expect(said(load(later, missed, acmi)).sort()).toEqual(each.sort());
  });
});

describe('the area filter of the hit analysis', () => {
  const rows: Row[] = [
    { time: 0, who: 'Red', player: 'Red', x: 0, z: 0, event: 'position' },
    { time: 0, who: 'Blue', player: 'Blue', x: 500, z: 0, event: 'position' },
    // Shooter rows (War Thunder's way): Red fires on Blue, Blue on Red.
    { time: 5, who: 'Red', player: 'Red', Vehicle: 'tank_a', x: 0, z: 0, event: 'shot', other: 'Blue', otherVehicle: 'tank_b', hitLocalX: 1, hitLocalY: 1, hitLocalZ: 1 },
    { time: 5.5, who: 'Blue', player: 'Blue', x: 500, z: 0, event: 'position' },
    { time: 6, who: 'Blue', player: 'Blue', Vehicle: 'tank_b', x: 500, z: 0, event: 'shot', other: 'Red', otherVehicle: 'tank_a', hitLocalX: 1, hitLocalY: 1, hitLocalZ: 1 },
    { time: 6.2, who: 'Red', player: 'Red', x: 0, z: 0, event: 'position' },
  ];

  it("finds both parties' places: the row's own, the other's nearest sample", () => {
    const d = dataset(rows);
    const set = hitsFromDataset(d);
    const p = findPlaces(d, set.hits);
    const onB = set.hits.find((h) => h.vehicle === 'tank_b')!;
    expect(placeOf(p, onB, 'shooter')).toEqual([0, 0, 0]);
    expect(placeOf(p, onB, 'victim')).toEqual([500, 0, 0]);
    expect(onB.distance).toBeCloseTo(500);
    expect(p.victims).toBe(2);
  });

  // A ship's shell is written on the ship that fired it, at the place it struck: it said the ship had stood there, 0 km away.
  it("a shell's end is not where its shooter was", () => {
    const at = (time: number, who: string, x: number, event = 'position', more: Partial<Row> = {}) => ({ time, who, player: who, x, z: 0, event, ...more }) as Row;
    const onB = { other: 'B', otherVehicle: 'ship_b', hitLocalX: 1, hitLocalY: 1, hitLocalZ: 1 };
    const onA = { other: 'A', otherVehicle: 'ship_a', hitLocalX: 1, hitLocalY: 1, hitLocalZ: 1 };
    const d = dataset([at(0, 'A', 0), at(0, 'B', 9000), at(5, 'A', 9010, 'impact', onB), at(5.1, 'B', -20, 'impact', onA), at(5.2, 'A', 9020, 'impact', onB), at(6, 'A', 0), at(6, 'B', 9000)]);
    const set = hitsFromDataset(d);
    const p = findPlaces(d, set.hits);
    expect(set.hits.map((h) => [h.shooter, placeOf(p, h, 'shooter')![0], placeOf(p, h, 'victim')![0], h.distance])).toEqual([
      ['A', 0, 9000, 9000],
      ['B', 9000, 0, 9000],
      ['A', 0, 9000, 9000],
    ]);
  });

  it('keeps the hits whose victim, or shooter, was inside', () => {
    const d = dataset(rows);
    const set = hitsFromDataset(d);
    const nearOrigin = (x: number, _y: number, z: number) => Math.hypot(x, z) < 100;
    expect(inArea(d, set, set.hits, nearOrigin, 'victim').map((h: VehicleHit) => h.vehicle)).toEqual(['tank_a']);
    expect(inArea(d, set, set.hits, nearOrigin, 'shooter').map((h: VehicleHit) => h.vehicle)).toEqual(['tank_b']);
    expect(placeless(d, set, set.hits, 'victim')).toBe(0);
    const box = { id: 'v1', name: 'Box 1', color: '#fff', visible: true, op: 'include' as const, shape: { kind: 'box' as const, center: [0, 0, 0], size: [200, 50, 200], yaw: 0, pitch: 0, roll: 0 } };
    const counts = countsByVolume(d, set, set.hits, [box as never], 'victim');
    expect(counts.get('v1')).toBe(1);
  });
});

describe('World of Warships hits with their kind and damage (heat3d-wows 0.11)', () => {
  const impact = (r: Partial<Row>): Row => ({ time: 10, event: 'impact', who: 'a', player: 'a', otherVehicle: 'PJSB006-Fuso-1943', other: 'b', hitLocalX: 20, hitLocalY: 3, hitLocalZ: 1, reason: '96', ...r }) as Row;
  it("says each shell's hit type, part and damage, 'unknown' never a guess, and a shell that did nothing apart", () => {
    const d = dataset([
      impact({ time: 10, damageKind: 'penetration', damagePart: 'citadel', matchedBy: 'exact', value: 3200 }),
      impact({ time: 11, damageKind: 'overpen', damagePart: 'bow', matchedBy: 'time+attacker', value: 410 }),
      impact({ time: 12, damageKind: 'ricochet', damagePart: 'stern', matchedBy: 'none', reason: '97' }),
      impact({ time: 13, damageKind: 'explosion', damagePart: 'midship', matchedBy: 'group', groupDamage: 1800, groupShells: 3 }),
      impact({ time: 14, damageKind: 'penetration', damagePart: 'midship', matchedBy: 'group' }),
    ]);
    const h = hitsFromDataset(d).hits.sort((x, y) => x.time - y.time);
    expect(h.map((x) => x.damageKind)).toEqual(['penetration', 'overpen', 'ricochet', 'explosion', 'penetration']);
    expect(h.map((x) => x.partName)).toEqual(['citadel', 'bow', 'stern', 'midship', 'midship']);
    expect(h.map((x) => x.damage)).toEqual([3200, 410, null, null, null]);
    expect(h.map((x) => x.damageBasis)).toEqual(['exact', 'matched', 'none', 'group', 'group']);
    expect(h[3].groupDamage).toBe(1800);
    expect(h[3].groupShells).toBe(3);
    expect(h.map((x) => x.outcome)).toEqual(['critical', 'damage', 'nodamage', 'hit', 'hit']);
  });

  it('reads the hit type from the game code where an older table has no kind', () => {
    const d = dataset([impact({ time: 1, reason: '98' }), impact({ time: 2, reason: '97' }), impact({ time: 3, reason: '100' })]);
    const h = hitsFromDataset(d).hits.sort((x, y) => x.time - y.time);
    expect(h.map((x) => x.damageKind)).toEqual(['penetration', 'ricochet', 'overpen']);
    expect(h[0].partName).toBe('citadel');
    expect(h.map((x) => x.outcome)).toEqual(['critical', 'nodamage', 'hit']);
    // No damage basis in the table: the card says nothing of damage rather than "unknown".
    expect(h.every((x) => x.damage === null && x.damageBasis === undefined)).toBe(true);
  });
});

describe('Ready or Not: people struck', () => {
  // The columns its converter writes; units are centimetres (100 to the metre), a person is placed by their rows.
  const own = { entity: '7', pawn: 'Suspect_V2', deathReason: '', fakeSurrender: '', bone: '', target: '', detail: '' };
  const at = (time: number, x: number, event = 'position', more: Partial<Row> = {}): Row => ({ ...own, time, who: 'S', player: 'S', x, y: 50, z: 0, yaw: event === 'position' ? Math.PI / 2 : NaN, event, ...more });
  const took = (n?: number) => `Multicast_TakeDamage {${n === undefined ? '' : `"Damage": ${n}, `}"bIsPointDamage": true}`;
  const d = dataset(
    [
      at(0.9, 0), at(1, 1000),
      // Facing +x: 5 cm before, 3 cm to the right (+z), 40 cm over the row's own place. Said twice, once without who shot.
      at(1.01, 1005, 'impact', { bone: 'upperarm_RI', y: 90, z: 3 }), at(1.01, 1005, 'impact', { bone: 'upperarm_RI', y: 90, z: 3, target: 'Me' }),
      at(1.01, 1000, 'hit', { target: 'Me', detail: took(48) }),
      // Its place in the world is another's: no point, but the part.
      at(2, 5000, 'impact', { bone: 'Head', target: 'Me' }),
      // No impact goes with it: somebody hurt, nobody knows where.
      at(3, 1000, 'hit', { target: 'Me', detail: took(0.05) }),
      at(3.1, 1000),
    ],
    { unitsPerMetre: 100 },
  );

  it('an impact lies on the body where the person stood, by who shot, with the damage of the moment, once', () => {
    const set = hitsFromDataset(d);
    expect(set.source).toBe('ron');
    expect(set.hits.map((h) => [h.time.toFixed(2), h.region, h.shooter, h.damage === null ? null : +h.damage.toFixed(2)])).toEqual([
      ['1.01', 'upperarm_RI', 'Me', 48],
      ['2.00', 'Head', 'Me', null],
      ['3.00', null, 'Me', 0.05],
    ]);
    close(set.hits[0].local, [0.05, 0.4, 0.03]);
    expect(set.hits[0].vehicle).toBe('soldier');
    // Never the person's own place as if it were where they were struck.
    expect(set.hits[1].local).toBeNull();
    expect(set.hits[2].local).toBeNull();
    expect([regionOf('upperarm_RI'), regionOf('hand_LE')]).toEqual(['right_arm', 'left_arm']);
  });
});

describe('a hit of which the recording names the part alone (Counter-Strike)', () => {
  it('has its mark in the middle of that part, on the side the shot came from, marked as no exact point', () => {
    const d = dataset([
      { time: 1, who: 'V', player: 'V', x: 0, z: 0, yaw: Math.PI / 2, event: '', other: '', hitgroup: '', damage: NaN },
      // The shooter stands 10 m to the right of the way the victim faces (+x): their shot goes to the left.
      { time: 1, who: 'A', player: 'A', x: 0, z: 10, yaw: 0, event: '', other: '', hitgroup: '', damage: NaN },
      { time: 1.1, who: 'V', player: 'V', x: 0, z: 0, yaw: Math.PI / 2, event: 'hurt', other: 'A', hitgroup: 'left_leg', damage: 20 },
      { time: 1.2, who: 'V', player: 'V', x: 0, z: 0, yaw: Math.PI / 2, event: 'hurt', other: 'A', hitgroup: 'generic', damage: 5 },
    ]);
    const set = hitsFromDataset(d);
    expect(set.hits).toHaveLength(2);
    const m = marksFrom(d, set);
    // The generic one names no part: no mark.
    expect(m.count).toBe(1);
    expect(partOnly(set.hits[m.hit[0]])).toBe(true);
    expect(m.approx![0]).toBe(2);
    close(Array.from(m.local.subarray(0, 3)), [0, 0.55, -0.12]);
    close(Array.from(m.dir.subarray(0, 3)), [0, 0, -1]);
    // Put onto another figure it is still said to be no exact point.
    retarget(m, 0, 'infantry');
    expect(m.approx![0]).toBe(2);
  });
});

describe('two matches of one player, on one clock', () => {
  const twoRon = (): Dataset => {
    const own = { entity: '7', pawn: 'Suspect_V2', deathReason: '', fakeSurrender: '', bone: '', target: '', detail: '' };
    const at = (match: string, time: number, x: number, event = 'position', more: Partial<Row> = {}): Row => ({ ...own, match, time, who: 'S', player: 'S', x, y: 50, z: 0, yaw: event === 'position' ? Math.PI / 2 : NaN, event, ...more });
    return dataset(
      [
        at('A', 1, 1000), at('B', 1.004, 90000),
        at('A', 1.01, 1005, 'impact', { bone: 'upperarm_RI', y: 90, z: 3, target: 'Me' }), at('A', 1.01, 1000, 'hit', { target: 'Me', detail: 'Multicast_TakeDamage {"Damage": 48}' }),
        at('B', 1.01, 90000, 'hit', { target: 'You', detail: 'Multicast_TakeDamage {"Damage": 7}' }),
      ],
      { unitsPerMetre: 100 },
    );
  };
  it('Ready or Not: the impact is put on the body of its own match, and each match has its own hit', () => {
    const h = hitsFromDataset(twoRon()).hits;
    expect(h.map((x) => [x.shooter, x.damage])).toEqual([['Me', 48], ['You', 7]]);
    close(h[0].local, [0.05, 0.4, 0.03]);
  });
  it('Squad: a vehicle of the same number in the other match gives neither place nor health', () => {
    const yaw = Math.PI / 2;
    const at = (match: string, time: number, x: number, event: string, health: number, more: Partial<Row> = {}): Row => ({ match, time, who: 'BP_Tank', player: 'BP_Tank', pawn: 'BP_Tank', entity: '7', event, health, x, y: 0, z: 0, yaw, detail: '', ...more });
    const d = dataset(
      [at('A', 0, 0, 'spawn', 1000), at('B', 0, 50000, 'spawn', 1000), at('B', 5.9, 50000, 'damaged', 400), at('A', 6, 200, 'hit', NaN, { yaw: 0 }), at('A', 6, 0, 'damaged', 700)],
      { unitsPerMetre: 100 },
    );
    const h = hitsFromDataset(d).hits.filter((x) => x.match === 'A');
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ damage: 300, healthAfter: 700 });
    close(h[0].local, [2, 0, 0]);
  });
});
