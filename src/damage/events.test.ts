import { describe, expect, it } from 'vitest';
import { DamageEvents } from './events';
import type { DamageEvent } from './model';

const event = (over: Partial<DamageEvent>): DamageEvent => ({
  time: 1.25, end: null, kind: 'penetration', kindRecorded: true, victimPerson: 3, victim: 'Ann', victimVehicle: 'tank_a', life: '3#1', match: 'm1',
  attackerPerson: -1, attacker: '', attackerVehicle: '', attackerRecorded: false, weapon: 'gun', ammo: '', part: 'turret', damaged: [], destroyed: [], knockedOut: [],
  partsKnown: false, crew: null, amount: null, amountShells: 1, healthAfter: null, result: 'damage', local: null, row: 77, ...over,
});

describe('damage events as columns', () => {
  it('gives every event back as it was, what is not known as not known', () => {
    const events = [
      event({}),
      event({ time: 2.1, end: 9.7, kind: 'fire', kindRecorded: false, attackerPerson: 8, attacker: 'Bo', attackerRecorded: true, amount: 0, healthAfter: 0, crew: 2, amountShells: 3, result: 'kill', local: [0, 1.5, -2], row: 4_000_000 }),
      event({ damaged: ['engine', 'track_l'], destroyed: ['gun'], knockedOut: ['crew_1', 'crew_2'], partsKnown: true, victimPerson: -1 }),
    ];
    const log = DamageEvents.from(events);
    expect([...log]).toEqual(events);
    expect(log.of([2, 0])).toEqual([events[2], events[0]]);
    expect(log.of(undefined)).toEqual([]);
    expect([log.timeAt(1), log.kindAt(1), log.healthAt(1), log.healthAt(0), log.textAt('attacker', 1), log.personAt('victimPerson', 2)]).toEqual([2.1, 'fire', 0, NaN, 'Bo', -1]);
  });

  it('holds no object an event: 40 battles were 40 MB every collection walked', () => {
    const log = DamageEvents.from(Array.from({ length: 5000 }, (_, i) => event({ time: i, row: i })));
    // Everything of a list's length is a column of numbers.
    const seen = new Set<unknown>();
    const walk = (v: unknown): void => {
      if (!v || typeof v !== 'object' || seen.has(v) || ArrayBuffer.isView(v)) return;
      seen.add(v);
      if (Array.isArray(v)) expect(v.length).toBeLessThan(100);
      Object.values(v).forEach(walk);
    };
    walk(log);
    expect(seen.size).toBeLessThan(60);
  });
});
