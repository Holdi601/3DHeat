import { describe, expect, it } from 'vitest';
import { HitStore, hitWith } from './hitStore';
import { shiftHits } from './fit';
import type { VehicleHit } from './hits';

const FULL: VehicleHit = {
  id: 0, side: 'shooter', victimPerson: 7, shooterPerson: -1, distance: 812.25, vehicle: 'tank_a', victim: 'Ann', life: 'l1', shooter: 'Bob', shooterVehicle: 'tank_b', weapon: 'gun', match: 'm1', time: 12.125,
  row: 40_000_000, local: [1.5, 0, -3], exit: [1, 2, 3], box: { component: 2, entry: [0, 0.5, 1], exit: null, turret: 0.25 }, dir: [0, 0, 1], region: 'head', part: 0, code: '96', damage: 0, armorDamage: 3, healthAfter: 41.5,
  outcome: 'critical', fatal: true, killingShot: false, toDeath: 0, share: 0.25, calibre: 122, ammoType: 'APHE', ammoName: 'br-471', ammoSlot: '1', ammoBelt: 'default', modules: 2, kind: 'hit', damageKind: 'penetration',
  partName: 'bow', damageBasis: 'group', groupDamage: 900, groupShells: 3, speed: 742.5, speedBasis: 'measured',
  parts: [{ name: 'driver_dm', left: 0.4, out: false, crew: true }, { name: 'main gun breech', left: null, out: true, crew: false }], partsBasis: 'none',
};
const BARE: VehicleHit = {
  id: 1, side: 'victim', victimPerson: -1, shooterPerson: 3, distance: null, vehicle: 'soldier', victim: '', life: '', shooter: '', shooterVehicle: '', weapon: '', match: '', time: 0, row: 0, local: null, exit: null, box: null, dir: null,
  region: null, part: null, code: '', damage: null, armorDamage: null, healthAfter: null, outcome: 'hit', fatal: false, killingShot: false, toDeath: null, share: null, calibre: null, ammoType: null, ammoName: null, ammoSlot: null, ammoBelt: null,
  modules: 0, kind: 'module',
};

describe('hits kept as columns', () => {
  it('say what was put in, field by field, over blocks', () => {
    const s = new HitStore();
    for (let i = 0; i < 5000; i++) {
      s.add(FULL);
      s.add(BARE);
    }
    const hits = s.done();
    for (const at of [0, 4094, 9998]) {
      expect(hitWith(hits[at], {})).toEqual({ ...FULL, id: at });
      expect(hitWith(hits[at + 1], {})).toEqual({ ...BARE, id: at + 1 });
    }
  });

  it('take what the passes after find out, for the one hit only', () => {
    const s = new HitStore();
    for (let i = 0; i < 3; i++) s.add(BARE);
    const [a, b, c] = s.done();
    Object.assign(b, { outcome: 'kill', fatal: true, killingShot: true, toDeath: 1.5, share: 0.5, modules: 4, distance: 20 });
    expect(hitWith(b, {})).toEqual({ ...BARE, id: 1, outcome: 'kill', fatal: true, killingShot: true, toDeath: 1.5, share: 0.5, modules: 4, distance: 20 });
    b.fatal = false;
    b.toDeath = null;
    expect([b.fatal, b.killingShot, b.toDeath, b.side]).toEqual([false, true, null, 'victim']);
    b.parts = [];
    b.partsBasis = 'out';
    expect([b.parts, b.partsBasis, b.speedBasis]).toEqual([[], 'out', undefined]);
    for (const x of [a, c]) expect(hitWith(x, {})).toEqual({ ...BARE, id: x.id });
  });

  it('are copied whole with other values, as the figure offset does', () => {
    const s = new HitStore();
    s.add(FULL);
    s.add(BARE);
    const moved = shiftHits(s.done(), [1, 0, 0]);
    expect(moved[0]).toEqual({ ...FULL, local: [2.5, 0, -3], exit: [2, 2, 3] });
    expect(moved[1]).toBe(s.hits[1]);
  });

  it('hold two fields each, whatever they say', () => {
    // As objects of their own they were the largest holder of live objects after a load, and every collection of the
    // page's memory went through them: a second time once the figure overlay was built.
    const s = new HitStore();
    expect(Object.keys(s.add(FULL))).toEqual(['s', 'id']);
  });
});
