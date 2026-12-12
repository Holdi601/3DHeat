import { describe, expect, it } from 'vitest';
import { canonicalSources } from './canonical';
import { valueNums, valueSetup, victimNameColumn } from './cost';
import { deriveHold, derives, feedsDerived } from './derivePlan';

/** Names each pattern of `canonical.ts` and `cost.ts` picks a column by (one or more per alternative). */
const NAMES = [
  'name', 'hero', 'vehicle', 'vehicleName', 'unit', 'unit_type', 'model', 'aircraft', 'plane', 'tank', 'ship', 'craft', 'loadout', 'kit', 'figure',
  'type', 'class', 'kind', 'category', 'icon', 'role', 'domain', 'vehicleType', 'vehicle_class',
  'event', 'events', 'eventType', 'event_name',
  'otherVehicle', 'targetVehicle', 'victim_vehicle', 'otherName', 'otherType', 'targetType', 'victimType', 'otherKind', 'targetVehicleType', 'victimVehicleClass',
  'ai', 'isAi', 'bot', 'is_bot', 'actor', 'isPlayer', 'human', 'userId', 'steamid', 'pilot', 'group',
  'weaponName', 'weapon', 'ammoName', 'ammo_type', 'munition', 'projectile', 'hitShell', 'grenade', 'ability', 'item',
  'vehicleNameKey', 'vehicleShortName', 'unitName', 'objectType', 'agent',
  'targetName', 'other', 'victim', 'target', 'resource', 'resourceType', 'player', 'playerName',
];

describe('derivePlan', () => {
  it('holds every column the added columns may be worked out from', () => {
    const cats = NAMES.map((name) => ({ name, labels: ['a'] }));
    const s = canonicalSources(cats);
    const used = new Set([...s.types, ...s.names, ...s.actorCols, s.ev, s.type, s.otherName, s.otherType].filter(Boolean).map((c) => c!.name));
    const v = valueSetup(cats, [])!;
    for (const c of [...v.ownCols, ...v.weaponCols, ...v.targetCols, ...v.typeCols, v.rawEvent, v.victimCol, v.resourceCol]) if (c) used.add(c.name);
    used.add(victimNameColumn(cats, v.victimCol!)!.name);
    for (const n of NAMES) expect(feedsDerived(n), n).toBe(true);
    for (const n of used) expect(feedsDerived(n), n).toBe(true);
    const roles = valueNums(['damage', 'fuel', 'throttle', 'afterburner', 'equipment', 'cashSpentTotal', 'amount']);
    for (const n of Object.values(roles)) expect(feedsDerived(n!), n!).toBe(true);
  });

  it('a load derives when a kept column feeds; only category columns are held', () => {
    expect(derives({ extra: ['speed', 'altitude'] })).toBe(false);
    expect(derives({ extra: ['speed', 'event'] })).toBe(true);
    expect(derives({ extra: ['cost_lost_sl'] })).toBe(true);
    expect(deriveHold({ extra: ['event', 'fuel', 'speed', 'other'], extraNumeric: { event: false, fuel: true, speed: true, other: false } })).toEqual(['event', 'other']);
    // A campaign's own columns feed nothing.
    expect(feedsDerived('campaign')).toBe(false);
  });
});
