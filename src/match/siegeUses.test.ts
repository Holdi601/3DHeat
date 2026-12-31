import { describe, expect, it } from 'vitest';
import type { AxisMapping, Dataset } from '../state/types';
import { actionAt, actionsOf } from '../figures/personActions';
import { castsOf } from './abilityHeat';
import { shownAt } from './abilityShown';
import { abilityUses, placeOf } from './abilityUses';
import { hasSiegeUses } from './siegeUses';

/** A made-up round: Tilda, a paper crane, and Bramblewick, a walking lantern. */
interface Row {
  time: number;
  person?: number;
  event: string;
  item?: string;
  pawn?: string;
  placed?: [number, number, number];
  inferred?: number;
  detail?: string;
}

function table(rows: Row[], axes?: AxisMapping): Dataset {
  const words = (name: string, of: (r: Row) => string) => {
    const categories = [...new Set(rows.map(of))];
    return { name, kind: 'category', categories, data: Uint32Array.from(rows.map((r) => categories.indexOf(of(r)))) };
  };
  const numbers = (name: string, of: (r: Row) => number) => ({ name, kind: 'number', data: Float32Array.from(rows.map(of)) });
  return {
    id: 's', name: 's', count: rows.length, timeSorted: true, axes,
    px: new Float32Array(rows.length), py: new Float32Array(rows.length), pz: new Float32Array(rows.length),
    time: Float32Array.from(rows.map((r) => r.time)), personId: Uint32Array.from(rows.map((r) => r.person ?? 0)),
    personLabels: ['Tilda', 'Bramblewick'],
    attrs: [
      words('event', (r) => r.event), words('item', (r) => r.item ?? ''), words('pawn', (r) => r.pawn ?? 'operator'), words('detail', (r) => r.detail ?? ''),
      numbers('placedX', (r) => r.placed?.[0] ?? NaN), numbers('placedY', (r) => r.placed?.[1] ?? NaN), numbers('placedZ', (r) => r.placed?.[2] ?? NaN),
      numbers('inferred', (r) => r.inferred ?? 0),
    ],
  } as unknown as Dataset;
}

describe('what operators do', () => {
  it('names a gadget over its operator, with a place only where the row gives one', () => {
    const d = table([{ time: 5, event: 'gadget_deploy', item: 'Paper Snare', placed: [1, 2, 3] }, { time: 9, person: 1, event: 'ability_use', item: 'Lamp Oil' }]);
    const u = abilityUses(d);
    expect(u.map((x) => [x.person, x.ability, placeOf(d, x)])).toEqual([[0, 'Paper Snare', [1, 2, 3]], [1, 'Lamp Oil', null]]);
    // No radius is known, so none is claimed.
    expect(shownAt(u, 5.5, () => null)[0]).toMatchObject({ name: 'Paper Snare', radius: null, lengthKnown: false });
    expect(castsOf(d).map((c) => c.at)).toEqual([[1, 2, 3], null]);
  });

  it("takes the place through the table's own axes, as every other recorded point", () => {
    const d = table([{ time: 5, event: 'gadget_deploy', item: 'Paper Snare', placed: [1, 2, 3] }], { up: 'z', scale: 2, flipX: false, flipY: true, flipZ: false } as AxisMapping);
    expect(placeOf(d, abilityUses(d)[0])).toEqual([2, 6, -4]);
  });

  it('shows a panel from when its work began, where the row says so', () => {
    const u = abilityUses(table([{ time: 20, event: 'reinforce', detail: '{"from": 14.5}' }, { time: 40, event: 'barricade' }, { time: 60, event: 'reinforce', detail: '{"from": "?"}' }]));
    expect(u.map((x) => [x.ability, x.start])).toEqual([['Reinforce Wall', 14.5], ['Barricade', null], ['Reinforce Wall', null]]);
    expect(shownAt(u, 15, () => null)[0]).toMatchObject({ phase: 'start' });
  });

  it('keeps the doubt: worked out rows and joined names', () => {
    const u = abilityUses(table([{ time: 1, event: 'reinforce', inferred: 1 }, { time: 2, event: 'ability_use', item: 'Lamp Oil / Wick' }, { time: 2.2, event: 'ability_use', item: 'Wick' }]));
    expect(shownAt(u, 2.3, () => null).map((s) => s.name)).toEqual(['Reinforce Wall ?', 'Lamp Oil / Wick ?', 'Wick']);
  });

  it('kneels to put things up: a panel from its recorded beginning, a gadget about its moment, nothing where it is not said', () => {
    const a = actionsOf(table([
      { time: 0, event: 'position' }, { time: 5, event: 'gadget_deploy', item: 'Paper Snare' }, { time: 20, event: 'reinforce', detail: '{"from": 14.5}' },
      { time: 40, event: 'reinforce' }, { time: 50, person: 1, event: 'ability_use', item: 'Lamp Oil' },
    ]));
    expect([4, 5, 6, 14, 17, 19.9, 21, 40].map((t) => actionAt(a, 0, t)[0])).toEqual([0, 3, 0, 0, 3, 3, 0, 0]);
    expect(actionAt(a, 0, 17)[1]).toBe(1);
    expect(actionAt(a, 1, 50)[0]).toBe(0);
  });

  it("leaves an object's own rows and other tables alone", () => {
    expect(abilityUses(table([{ time: 1, event: 'gadget_deploy', item: 'Paper Snare', pawn: 'gadget' }, { time: 2, event: 'effect_start', item: 'smoke' }]))).toEqual([]);
    expect(hasSiegeUses(table([{ time: 1, event: 'ability', item: 'x', pawn: 'hero' }]))).toBe(false);
  });
});
