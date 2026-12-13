import { describe, expect, it } from 'vitest';
import { figureFor } from '../match';
import { CATALOG } from '../catalog';
import { extent } from '../kit';

/**
 * Round 51: DCS MANPADS gunners drawn as the kneeling emplacement, Dota 2 map objects with no figure (effigy buildings,
 * shops, the hall of fame, the Poogie pet), and Arma 3 rows on the wrong kind of thing (a fishing boat as the patrol
 * boat, a 1928 car as the truck, the Aegis radar as the emplaced gun).
 */
describe('round 51: DCS MANPADS soldiers', () => {
  it.each([
    ['Soldier stinger', 'aa-specialist'],
    ['SA-18 Igla manpad', 'aa-specialist'],
    ['SA-18 Igla-S manpad', 'aa-specialist'],
    ['Igla manpad INS', 'aa-specialist'],
    ['Stinger comm', 'soldier'],
    ['SA-18 Igla-S comm', 'soldier'],
  ])('%s typed Ground+AntiAircraft is a person: %s', (name, figure) => {
    // Before, the soldier figure did not fit the ground type: the gunner was the kneeling MANPADS emplacement and his
    // spotter the generic SPAA vehicle.
    const f = figureFor([name], ['Ground+AntiAircraft', 'spaa']);
    expect(f).toBe(figure);
    expect(CATALOG[f!].domain).toBe('person');
  });

  it('keeps real MANPADS emplacements and AA vehicles', () => {
    expect(figureFor(['Stationary AA'], ['Ground+AntiAircraft'])).toBe('manpads');
    expect(figureFor(['Stationary AA'], ['Static'])).toBe('manpads');
    expect(CATALOG.manpads.domain).toBe('ground');
    expect(figureFor(['ZSU-23-4 Shilka'], ['Ground+AntiAircraft'])).toBe('zsu-23-4-shilka');
    // A bare air-defence type is still the vehicle, never a person.
    expect(CATALOG[figureFor([], ['Ground+AntiAircraft'])!].domain).toBe('ground');
  });

  it('lets a soldier fit only an air-defence ground type, not any ground type', () => {
    // A plain ground vehicle type still turns a soldier's name away.
    expect(figureFor(['Soldier stinger'], ['Ground+Heavy+Armor+Vehicle+Tank'])).not.toBe('aa-specialist');
  });
});

describe('round 51: Dota 2 map objects', () => {
  it.each([
    ['npc_dota_effigy_statue', 'CDOTA_BaseNPC_Effigy_Statue', 'moba-effigy'],
    ['good_filler_3', 'CDOTA_BaseNPC_Effigy_Statue', 'moba-effigy'],
    ['bad_filler_5', 'CDOTA_BaseNPC_Effigy_Statue', 'moba-effigy'],
    ['npc_dota_poogie', 'CDOTA_Unit_Poogie', 'moba-poogie'],
    ['ent_dota_shop', 'CDOTA_BaseNPC_Shop', 'moba-shop'],
    ['ent_dota_halloffame', 'CDOTA_BaseNPC_HallofFame', 'moba-hall-of-fame'],
  ])('%s (%s) is drawn as %s', (name, cls, figure) => {
    // Before, none of them had a figure.
    expect(figureFor([name], [cls, 'other'])).toBe(figure);
    expect(figureFor([name], [])).toBe(name.includes('filler') ? null : figure);
  });

  it.each([
    // Estimates at a person's scale: length, height (metres), each +-15 %.
    ['moba-effigy', 3.2, 5.2],
    ['moba-shop', 3.2, 2.6],
    ['moba-hall-of-fame', 3.4, 4.5],
    ['moba-poogie', 0.8, 0.6],
  ])('builds %s at its size', (name, length, height) => {
    const e = extent(CATALOG[name].build());
    expect(e.length).toBeGreaterThan(length * 0.85);
    expect(e.length).toBeLessThan(length * 1.15);
    expect(e.height).toBeGreaterThan(height * 0.85);
    expect(e.height).toBeLessThan(height * 1.15);
  });
});

describe('round 51: Arma 3', () => {
  it.each([
    ['Fishing Vessel', 'fishing-boat'],
    ['Fishing Boat', 'fishing-boat'],
    ['Fishing Boat (Smuggler)', 'fishing-boat'],
  ])('%s is the fishing boat, not the patrol boat', (name, figure) => {
    expect(figureFor(['', name], ['Boat', '', 'ship'])).toBe(figure);
  });

  it.each([
    ['[CIV] Citroen C4 - IFL / Close', 'citroen-c4-1928'],
    ['[CIV] Citroen C4 - IFL / Open', 'citroen-c4-1928-open'],
  ])('%s is the 1928 car, not the truck', (name, figure) => {
    expect(figureFor(['', name], ['Truck', '', 'truck'])).toBe(figure);
  });

  it.each([
    ['Aegis Radar', 'Static weapon', 'patriot-mpq-53'],
    ['Husky Logistics GPMG (Green)', 'Car', 'husky-tsv'],
    ['AL-6 Pelican', 'Helicopter', 'hexacopter'],
    ['Wildcat HMA2 8 Transport', 'Helicopter', 'aw159-wildcat'],
  ])('%s (%s) is drawn as %s', (name, type, figure) => {
    expect(figureFor(['', name], [type, '', 'other'])).toBe(figure);
  });

  it.each([
    // Before, all of these were the plain truck, the generic emplaced gun or patrol boat, or a class figure.
    ['[GER] Kubelwagen  - Grey Hood', 'Car', 'kubelwagen'],
    ['[GER] Medical Kubelwagen - Beige Hood', 'Car', 'kubelwagen'],
    ['R71 Dark', 'Car', 'motorcycle-sidecar'],
    ['Jawa 353', 'Car', 'jawa-353'], // its own since round 54
    ['Sedan', 'Car', 'car-sedan'],
    ['SUV 4x4 Armoured (UK)', 'Car', 'car-sedan'],
    ['Z-157 Transport Covered', 'Truck', 'zil-131-covered'],
    ['M54 Ammo Truck', 'Truck', 'm939'],
    ['KamAZ Transport', 'Truck', 'kamaz-43101'],
    ['Typhoon Repair', 'Truck', 'ural-typhoon-u'],
    ['M1025A2 (Unarmed)', 'Car', 'm1025-humvee'],
    ['M1025A2 (M2)', 'Car', 'm1043-hmmwv-mg'],
    ['M1167 M220A2 TOW 2', 'Car', 'm1045-hmmwv-tow'],
    ['ZSU-23-4V', 'APC', 'zsu-23-4-shilka'],
    ['PBR MkII (M60, Black, Dirty)', 'Boat', 'pbr'],
    ['LCU-1600', 'Boat', 'lct'],
    ['F-4C Phantom II (CBU)', 'Plane', 'f-4b'],
    ['ИЛ-76ТД', 'Plane', 'il-76md'],
    ['M2 HMG .50 (Raised)', 'Static weapon', 'm2-hmg-raised'],
    ['L7A2 GPMG (Sustained Fire - Mid)', 'Static weapon', 'l7a2-sf-mid'],
    ['M41A4 TOW', 'Static weapon', 'm220-tow-tripod'], // its own since round 54
    ["9K133-1 'Kornet-M'", 'Static weapon', 'kornet-tripod'],
    ['S-750 Rhea', 'Static weapon', '5p85s-s-300-tel'],
  ])('%s (%s) gets its nearest figure %s', (name, type, figure) => {
    expect(figureFor(['', name], [type, '', 'other'])).toBe(figure);
  });

  it.each([
    // Published (car) or estimated (boat) length, width, height in metres.
    ['citroen-c4-1928', 4.18, 1.58, 1.74],
    ['citroen-c4-1928-open', 4.18, 1.58, 1.6],
    ['fishing-boat', 15, 5, 6.5],
  ])('%s is built at its size', (name, length, width, height) => {
    const e = extent(CATALOG[name].build());
    expect(e.length).toBeGreaterThan(length * 0.95);
    expect(e.length).toBeLessThan(length * 1.06);
    expect(e.width).toBeGreaterThan(width * 0.9);
    expect(e.width).toBeLessThan(width * 1.12);
    expect(e.height).toBeGreaterThan(height * 0.85);
    expect(e.height).toBeLessThan(height * 1.2);
  });
});
