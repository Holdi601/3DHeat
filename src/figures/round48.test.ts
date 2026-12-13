import { describe, expect, it } from 'vitest';
import { CATALOG } from './catalog';
import { extent } from './kit';
import { figureFor, figureForName, figureForType } from './match';

/**
 * Round 48: the local recordings of every game run through the matcher; the names and types that still drew a class
 * figure, nothing or the wrong thing. Synthetic rows spelt as those games write them.
 */
describe('round 48: names and types from the recordings', () => {
  it.each([
    // Arma 3 mod names: the real vehicle, a bracketed variant or colour left off.
    ['Chinook HC2', 'Helicopter', 'ch-47-chinook'],
    ['Hercules C4', 'Plane', 'c-130h-hercules'],
    ['C-17 Globemaster III', 'Plane', 'c-17a'],
    ['Mil Mi-8 (Rockets)', 'Helicopter', 'mi-8mtv2'],
    ['Apache AH1', 'Helicopter', 'ah-64d-apache'],
    ['OH-6A Cayuse (Gunship/ FAC)', 'Helicopter', 'oh-6-cayuse'],
    ['CH-146 Griffin (dynamic loadout)', 'Helicopter', 'uh-1n-twin-huey'],
    ['AR-2i Darter 2', 'Helicopter', 'quadcopter'],
    ['UAZ-3151 (Closed)', 'Car', 'uaz-469'],
    ['Land Rover HardTop FFR (Green/Black)', 'Car', 'land-rover-109'],
    ['PzKpfw VI Ausf.B Kingtiger (camo)', 'Tank', 'tiger-ii'],
    ['2S6M Tunguska', 'APC', '2k22-tunguska'],
    ['GAZ-233114 (Camo)', 'Car', 'gaz-tigr'],
    ['GAZ-233011', 'Car', 'gaz-tigr'],
    ['M1240A1 (O-GPK/M2)', 'Car', 'm-atv'],
    ['M1085A1P2B (CBPS)', 'Truck', 'm1083-fmtv'],
    ['Hilux (DHSKM)', 'Car', 'technical-hmg'],
    ['Hilux (Open)', 'Car', 'pickup'],
    ['Hilux', 'Car', 'pickup'],
    ['Hilux (SPG9)', 'Car', 'technical-hmg'],
    ['PTB_1500_MIG29A', 'Misc+Container', 'ptb-1500'], // its own since round 55
    ['Steerable Parachute', 'Parachute', 'parachutist'],
    ['Bus (Ikarus)', 'Truck', 'ikarus-260'], // round 52: its own figure
    ['KORD (6U16)', 'Static weapon', 'kord-6u16'],
    ['MG 42 (Low)', 'Static weapon', 'mg42-lafette-low'],
    ['M252', 'Mortar', 'm252-mortar'], // round 52: at its own barrel length
    ["2B14-1 'Podnos'", 'Mortar', '2b14-podnos'],
    ['M119A3', 'Mortar', 'l118-light-gun'],
    // Cyrillic letters typed for Latin ones.
    ['\u041cig-21 (CAS)', 'Plane', 'mig-21mf'],
    // Tacview's dropped stores.
    ['fuel_tank_370gal', 'Misc+Container', 'f16-370-gal-tank'], // its own since round 54
    ['PTB-800-MIG21', 'Misc+Container', 'ptb-800'], // its own since round 54
    ['PTB-490C-MIG21', 'Misc+Container', 'drop-tank-small'],
    ['HB_F-4E_EXT_WingTank_R', 'Misc+Container', 'f4-370-gal-tank'], // its own since round 54
    ['AIM-9S (WHITE)', 'Misc+Container', 'aim-9m'],
  ])('%s (%s) is drawn as %s', (name, type, figure) => {
    expect(figureFor([name], [type])).toBe(figure);
  });

  it('an ejected pilot hangs under a canopy; a person without one stays a soldier', () => {
    expect(figureFor(['Pilot'], ['Ground+Light+Human+Air+Parachutist'])).toBe('parachutist');
    expect(figureFor(['PILOT_F16'], ['Ground+Light+Human+Air+Parachutist'])).toBe('parachutist');
    expect(figureFor(['Infantry AK ver2'], ['Ground+Light+Human+Infantry'])).toBe('soldier');
    const t = CATALOG.parachutist.build();
    expect(CATALOG.parachutist.domain).toBe('person');
    // The canopy's top some 7.5 m over the boots, about 6.5 m across.
    expect(t.max[1]).toBeGreaterThan(7);
    expect(extent(t).width).toBeGreaterThan(6);
  });

  it('an unguided rocket is a rocket and a bullseye no figure', () => {
    // Before: the air-to-air missile class (AIM-9M) for War Thunder's and Tacview's unguided rockets.
    expect(CATALOG[figureForType('rocket')!].cls).toBe('rocket');
    expect(CATALOG[figureForType('rocket+arh_shell')!].cls).toBe('rocket');
    expect(CATALOG[figureForType('Weapon+Missile')!].cls).not.toBe('rocket');
    expect(CATALOG[figureForType('rocket_artillery')!].domain).toBe('ground');
    // Before: an emplaced gun on every bullseye.
    expect(figureFor(['Bullseye'], ['Navaid+Static+Bullseye'])).toBeNull();
    expect(figureFor([''], ['Navaid+Static+Bullseye', 'artillery'])).toBeNull();
  });

  it("Arma 3's role column gives a role figure, the plain rifleman stays a soldier", () => {
    expect(figureFor(['', ''], ['Infantry', 'AT', 'infantry'])).toBe('anti-tank');
    expect(figureFor(['', ''], ['Infantry', 'Medic', 'infantry'])).toBe('medic');
    expect(figureFor(['', ''], ['Infantry', 'Man', 'infantry'])).toBe('soldier');
    // A vehicle's own name still comes first.
    expect(figureFor(['T-72B'], ['Tank', 'AT'])).toBe('t-72b');
  });

  it('a bracket never makes a name worse than without it', () => {
    expect(figureForName('T-72B (Obr. 1989)')).toBe(figureForName('T-72B'));
    expect(figureForName('(Green)')).toBeNull();
  });
});
