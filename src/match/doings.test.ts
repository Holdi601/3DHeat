import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { abilityUses } from './abilityUses';
import { clipActionsSteps } from './clipActions';
import { doingsSteps, endOf, objectAt, objectsAt, type Doings } from './doings';
import { statusAt, statusSteps } from './statusSigns';

/** A made-up match: Bramblewick, a walking lantern, and Oskarine, a clockwork heron. */
interface Row { t: number; p?: number; e: string; text?: string; other?: string; value?: number; x?: number; to?: [number, number]; target?: string; ordered?: number }

function table(rows: Row[]): Dataset {
  const words = (name: string, of: (r: Row) => string) => {
    const categories = [...new Set(rows.map(of))];
    return { name, kind: 'category', categories, data: Uint32Array.from(rows, (r) => categories.indexOf(of(r))) };
  };
  const numbers = (name: string, of: (r: Row) => number | undefined) => ({ name, kind: 'number', data: Float32Array.from(rows, (r) => of(r) ?? NaN) });
  return {
    id: 't', name: 't', count: rows.length, timeSorted: true, axes: { up: 'z', scale: 1 },
    px: Float32Array.from(rows, (r) => r.x ?? 0), py: new Float32Array(rows.length), pz: new Float32Array(rows.length),
    time: Float32Array.from(rows, (r) => r.t), personId: Uint32Array.from(rows, (r) => r.p ?? 0), personLabels: ['Bramblewick', 'Oskarine'],
    attrs: [words('event', (r) => r.e), words('text', (r) => r.text ?? ''), words('other', (r) => r.other ?? ''), words('target', (r) => r.target ?? ''),
      numbers('value', (r) => r.value), numbers('toX', (r) => r.to?.[0]), numbers('toY', (r) => r.to?.[1]), numbers('orderTime', (r) => r.ordered)],
  } as unknown as Dataset;
}

function all<T>(g: Generator<unknown, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}
const doings = (d: Dataset): Doings => all(doingsSteps(d));

describe('what the heroes do, as recorded', () => {
  it('a cast has its recorded beginning, its aimed point, its target and how long it was held', () => {
    const [u] = abilityUses(table([
      { t: 1, e: 'cast_start', text: 'ember_ring', value: 0.5 },
      { t: 1.5, e: 'ability', text: 'ember_ring', value: 3, to: [40, 50], target: 'hero_oskarine', ordered: 0.4 },
      { t: 3.5, e: 'channel_end', text: 'ember_ring', value: 2 },
    ]));
    expect(u).toMatchObject({ start: 1, begun: true, until: 3.5, at: [40, 0, 50], target: 'hero_oskarine', level: 3 });
  });

  it('the order is the start where no cast was recorded, and never called the cast', () => {
    const [u] = abilityUses(table([{ t: 1.5, e: 'ability', text: 'lamp_oil', ordered: 1.25 }]));
    expect(u.start).toBe(1.25);
    expect(u.begun).toBeUndefined();
  });

  it('a cast broken off is no use of the ability, and its figure stops where it did', () => {
    const d = table([{ t: 1, e: 'cast_start', text: 'ember_ring', value: 0.5 }, { t: 1.2, e: 'cast_stop', text: 'ember_ring' }, { t: 4, e: 'ability', text: 'ember_ring' }]);
    const uses = abilityUses(d);
    expect(uses.map((u) => [u.time, u.start])).toEqual([[4, null]]);
    const a = all(clipActionsSteps(d, () => null)).get(0)!;
    expect(a[0]).toMatchObject({ kind: 'cast', from: 1, time: 1.5 });
    expect(a[0].stopped).toBeCloseTo(1.2);
  });

  it('an item is a use of its own kind, beside the abilities', () => {
    expect(abilityUses(table([{ t: 1, e: 'ability', text: 'ember_ring' }, { t: 2, e: 'item', text: 'item_oil_can', value: 7 }, { t: 3, e: 'item', text: 'picked' }])).map((u) => [u.ability, u.kind, u.level])).toEqual([['ember_ring', 'ability', 0], ['item_oil_can', 'item', 0]]);
  });

  it('a recorded swing is one strike, its hit no second one', () => {
    const d = table([{ t: 0, e: 'ability', text: 'x' }, { t: 1, e: 'attack', value: 0.4 }, { t: 1.4, e: 'damage' }, { t: 3, e: 'attack', value: 0.4 }, { t: 3.1, e: 'attack_stop' }]);
    const a = all(clipActionsSteps(d, () => null)).get(0)!.filter((x) => x.kind === 'attack');
    expect(a.map((x) => [+x.time.toFixed(2), x.from, x.stopped === undefined ? null : +x.stopped.toFixed(2)])).toEqual([[1.4, 1, null], [3.4, 3, 3.1]]);
  });

  it('things in the world are where their rows say, between them on the way, and gone at their end', () => {
    const d = table([
      { t: 1, e: 'ability', text: 'gust' }, { t: 1, e: 'ability_object', text: 'gust', value: 9, other: 'projectile', x: 10 },
      { t: 1.5, e: 'ability_object', text: 'gust', value: 4, other: 'effect', x: 5 },
      { t: 3, e: 'ability_object_end', text: 'gust', value: 9, x: 30 },
    ]);
    const g = doings(d);
    expect(objectAt(g.objects[0], 2)[0]).toBeCloseTo(20);
    expect(objectsAt(g, 0.9)).toHaveLength(0);
    expect(objectsAt(g, 1.6)).toHaveLength(2);
    // One with no recorded end is not kept on.
    expect(endOf(g.objects[1])).toBeCloseTo(2);
    expect(objectsAt(g, 2.5)).toHaveLength(1);
    expect(objectsAt(g, 3)).toHaveLength(0);
  });

  it('states are the game\'s own where the table has them; a name only adds what they do not say', () => {
    const spans = all(statusSteps(table([
      { t: 1, e: 'status', text: 'hexed' }, { t: 1, e: 'modifier', text: 'modifier_wick_stun' }, { t: 1, e: 'modifier', text: 'modifier_oil_slow' },
      { t: 2, e: 'status_end', text: 'hexed' }, { t: 2, e: 'modifier_end', text: 'modifier_wick_stun' }, { t: 2, e: 'modifier_end', text: 'modifier_oil_slow' },
      { t: 3, e: 'transform', text: 'moth' }, { t: 5, e: 'transform_end', text: 'moth' },
    ])));
    expect(statusAt(spans.get(0), 1.5).sort()).toEqual(['hexed', 'slowed']);
    expect(statusAt(spans.get(0), 4)).toEqual(['transformed']);
  });
});
