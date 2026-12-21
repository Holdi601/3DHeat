import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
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
    expect(domainOf(table({ operator: ['Ash', 'Jager'] }), 0)).toBe('ground');
    expect(domainOf(table({ hero: ['Crystal Maiden'] }), 0)).toBe('ground');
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
});
