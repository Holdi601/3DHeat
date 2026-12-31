import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import { DEFAULT_CARD_FIELDS, GROUND_CARD_FIELDS, PERSON_CARD_FIELDS, SEA_CARD_FIELDS } from '../../state/replayStore';
import { domainOf, domainOfWord, isVehicleField, VEHICLE_FIELDS, wrongForDomain } from './kindFields';
import { unitsOf } from './units';

/** One track a person, each with the given columns' words on its row. */
function table(cols: Record<string, string[]>): Dataset {
  const n = Object.values(cols)[0].length;
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels };
  };
  return {
    id: 'k', name: 'k', count: n, px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n),
    time: Float32Array.from({ length: n }, (_, i) => i), personId: Uint32Array.from({ length: n }, (_, i) => i),
    personLabels: Array.from({ length: n }, (_, i) => `p${i}`), personShared: null, sessionId: null,
    attrs: Object.entries(cols).map(([k, v]) => cat(k, v)),
  } as unknown as Dataset;
}

describe('a unit card by what the unit is', () => {
  it("reads the kind words games use", () => {
    expect(['tank', 'spaa', 'apc'].map(domainOfWord)).toEqual(['ground', 'ground', 'ground']);
    expect(['aircraft', 'helicopter', 'typeFighter'].map(domainOfWord)).toEqual(['air', 'air', 'air']);
    expect(['ship', 'destroyer', 'boat'].map(domainOfWord)).toEqual(['sea', 'sea', 'sea']);
    expect(domainOfWord('')).toBeNull();
  });

  it('shows no flight data for a tank or a ship, and no turret for an aircraft', () => {
    for (const f of ['mach', 'aoa', 'g', 'energy', 'tas', 'ias']) {
      expect(wrongForDomain(f, 'ground')).toBe(true);
      expect(wrongForDomain(f, 'sea')).toBe(true);
      expect(wrongForDomain(f, 'air')).toBe(false);
    }
    for (const f of ['gs', 'heading', 'hitsTaken', 'vehicleInfo']) expect(wrongForDomain(f, 'ground')).toBe(false);
    expect(wrongForDomain('turretHeading', 'air')).toBe(true);
    expect(VEHICLE_FIELDS.every(isVehicleField)).toBe(true);
  });

  it("knows a World of Warships ship by its class or its ship index, an aircraft carrier too (2026-12: a battleship's card showed Mach and G)", () => {
    expect(domainOfWord('aircraft carrier')).toBe('sea');
    expect(domainOfWord('armoured personnel carrier')).not.toBe('sea');
    expect(domainOf(table({ type: ['battleship', 'aircraft carrier', 'submarine'] }), 1)).toBe('sea');
    // No class column (not loaded yet, or not written): the ship index says it.
    const d = table({ vehicle: ['PJSB006-Fuso-1943', 'PGSC107-Yorck', 'la-7x'] });
    expect([0, 1].map((p) => domainOf(d, p))).toEqual(['sea', 'sea']);
  });

  it("shows a War Thunder tank's ground values, never an aircraft's (2026-12: a Panther's card showed Mach and G)", () => {
    for (const w of ['tank', 'spaa', 'tank_destroyer', 'assault gun', 'heavy_tank', 'Tank destroyer']) expect(domainOfWord(w), w).toBe('ground');
    expect(domainOf(table({ kind: ['tank', 'aircraft', 'spaa'] }), 0)).toBe('ground');
    expect(domainOf(table({ kind: ['tank', 'aircraft', 'spaa'] }), 2)).toBe('ground');
    for (const f of ['ias', 'mach', 'g', 'energy', 'alt']) expect(wrongForDomain(f, 'ground')).toBe(true);
  });

  it('shows no airspeed or Mach for people on foot (2026-12: an R6 operator had both on the card)', () => {
    expect(domainOf(table({ operator: ['Ash', 'Jager'] }), 0)).toBe('person');
    expect(domainOf(table({ hero: ['Crystal Maiden'] }), 0)).toBe('person');
    expect(domainOf(table({ pawn: ['BP_Soldier'], kind: ['helicopter'] }), 0)).toBe('air');
    expect(domainOf(table({ name: ['Viper 1'] }), 0)).toBe('air');
  });

  it('takes a map marker for a place: no airspeed, no player (Arma, 2026-12: "dot · player" with a Mach number)', () => {
    const d = table({ Type: ['Marker', 'Man', 'Mission'], Player: ['', '1', ''] });
    expect(domainOf(d, 0)).toBe('ground');
    expect(domainOf(d, 2)).toBe('ground');
    expect(unitsOf(d).units.map((u) => u.kind)).toEqual(['ai', 'player', 'ai']);
  });

  it("shows a ship's turn rate and radius, not its airspeed", () => {
    for (const f of ['turnRate', 'turnRadius', 'gs', 'heading', 'course', 'health']) expect(wrongForDomain(f, 'sea')).toBe(false);
    for (const f of ['ias', 'cas', 'tas', 'mach', 'g', 'energy', 'energyRate', 'alt']) expect(wrongForDomain(f, 'sea')).toBe(true);
  });

  /** One track of `n` seconds at `speed` metres a second, `scale` data units a metre. */
  const going = (speed: number, more: Partial<Dataset> = {}, scale = 1): Dataset => {
    const n = 60;
    return {
      ...table({ team: Array.from({ length: n }, () => 'Blue') }),
      px: Float32Array.from({ length: n }, (_, i) => i * speed * scale), personId: new Uint32Array(n), personLabels: ['p'], ...more,
    } as Dataset;
  };

  it('knows a shooter whatever game it is: by its own columns, or by the size of one player (2026-12: a CS2 player had Mach and angle of attack)', () => {
    // The columns of each game's tables, as its converter writes them, and none names a kind.
    const games: Record<string, string[]> = {
      cs2: ['side', 'steamid', 'money', 'equipment', 'weapon', 'buy'], r6: ['operator', 'pawn'], valorant: ['agent'], deadlock: ['hero'], battlefield: ['subject_side'],
    };
    for (const [game, cols] of Object.entries(games)) expect(domainOf(table(Object.fromEntries(cols.map((c) => [c, ['x']]))), 0), game).toBe('person');
    expect(domainOf({ ...table({ team: ['Blue'] }), entitySize: 32 } as Dataset, 0)).toBe('person');
    for (const w of ['soldier', 'Ground+Infantry', 'Man', 'Ground+Light+Human']) expect(domainOfWord(w), w).toBe('person');
    expect(domainOfWord('infantry fighting vehicle')).toBe('ground');
    // A war game's soldiers and its tanks and aircraft in one table, each its own.
    const mixed = table({ kind: ['soldier', 'tank', 'aircraft', 'boat'] });
    expect([0, 1, 2, 3].map((p) => domainOf(mixed, p))).toEqual(['person', 'ground', 'air', 'sea']);
  });

  it('takes a figure the table names outright before any word about its class (a strategy game: "Transport", "Production")', () => {
    const d = { ...table({ figure: ['rts-ship', 'rts-tank', 'rts-boat', 'rts-base', 'no-such-figure'], class: ['Transport', 'Ship killer', 'Hovercraft', 'Production', 'Anything'] }), entitySize: 0.4 } as Dataset;
    expect([0, 1, 2, 3, 4].map((p) => domainOf(d, p))).toEqual(['air', 'ground', 'sea', 'ground', 'person']);
  });

  it('goes by the speed where the data says nothing: a walk, a drive, a flight', () => {
    expect(domainOf(going(5), 0)).toBe('person');
    expect(domainOf(going(20), 0)).toBe('ground');
    expect(domainOf(going(220), 0)).toBe('air');
    // In the data's own units, and one jump back to the start is no flight.
    expect(domainOf(going(5, { metresPerUnit: 0.01 } as Partial<Dataset>, 100), 0)).toBe('person');
    const back = going(5);
    back.px[40] = 90_000;
    expect(domainOf(back, 0)).toBe('person');
    // What stands still is not known, and what the data says goes before its speed.
    expect(domainOf(going(0), 0)).toBe('air');
    expect(domainOf(going(5, { attrs: table({ kind: Array.from({ length: 60 }, () => 'helicopter') }).attrs }), 0)).toBe('air');
  });

  it('gives each kind of unit only fields that fit it', () => {
    for (const f of ['mach', 'aoa', 'tas', 'ias', 'g', 'pitch', 'energy', 'vs', 'turretHeading', 'gunElevation', 'vehicleInfo', 'fuel', 'rpm']) expect(wrongForDomain(f, 'person'), f).toBe(true);
    for (const f of ['gs', 'heading', 'health', 'team', 'range', 'hitsTaken']) expect(wrongForDomain(f, 'person'), f).toBe(false);
    const cards = { air: DEFAULT_CARD_FIELDS, ground: GROUND_CARD_FIELDS, sea: SEA_CARD_FIELDS, person: PERSON_CARD_FIELDS } as const;
    for (const [d, list] of Object.entries(cards)) expect(list.filter((f) => wrongForDomain(f, d as keyof typeof cards)), d).toEqual([]);
  });

  it('is asked wherever a unit is told in numbers: the card, the pointer, the graph, the picture from the seat', () => {
    for (const f of ['UnitCard', 'ReplayOverlay', 'TrackGraph', 'CockpitHud']) expect(readFileSync(`src/ui/replay/${f}.tsx`, 'utf8'), f).toMatch(/domain(Of|At)\(/);
  });
});
