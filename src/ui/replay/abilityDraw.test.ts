import { describe, expect, it } from 'vitest';
import { workMs } from '../../../tools/work-ms.mjs';
import type { Dataset } from '../../state/types';
import { factsOf } from '../../match/abilityShown';
import { targetPerson } from '../../match/targetPerson';
import { readable } from './abilityDraw';

describe('ability layer', () => {
  it('takes only numbers the catalogue has', () => {
    expect(factsOf({ name: 'Ember Ring', numbers: { radius: [200, 300] } })).toEqual({ name: 'Ember Ring', radius: [200, 300], area: { shape: 'circle', at: 'point', radius: [200, 300] } });
    expect(factsOf({ name: 'Ember Ring', numbers: { radius: 200 }, noTarget: true })!.area!.at).toBe('self');
    expect(factsOf(undefined)).toBeNull();
  });
  it('finds a target by hero, by its display name too, and none when two play it', () => {
    const d = (ids: number[]) => ({ count: 3, personId: Uint32Array.from([0, 1, 2]), attrs: [{ name: 'hero', kind: 'category', categories: ['Bramblewick', 'Clockwork Heron'], data: Uint32Array.from(ids) }] }) as unknown as Dataset;
    const nameOf = (id: string) => (id === 'npc_dota_hero_oskarine' ? 'Clockwork Heron' : '');
    expect(targetPerson(d([0, 1, 0]), 'hero_oskarine', nameOf, 0)).toBe(1);
    expect(targetPerson(d([0, 1, 1]), 'hero_oskarine', nameOf, 0)).toBe(-1);
    expect(targetPerson(d([0, 1, 0]), 'lantern', nameOf, 0)).toBe(-1);
    // Loaded together, two matches with the hero: who played it in the row's own.
    const two = { ...d([0, 1, 1]), sessionId: new Uint32Array([0, 0, 1]), sessionLabels: ['m1', 'm2'] };
    expect(targetPerson(two, 'hero_oskarine', nameOf, 0)).toBe(1);
    expect(targetPerson(two, 'hero_oskarine', nameOf, 2)).toBe(2);
  });
  const at = (key: number, x: number, y: number, far: number) => ({ key, x, y, w: 80, h: 20, far });
  it('writes as many names as there is room for, not forty', () => {
    const many = Array.from({ length: 300 }, (_, i) => at(i, 50 + (i % 20) * 90, 15 + Math.floor(i / 20) * 25, i));
    expect(readable(many, 1920, 1080, new Set())).toHaveLength(300);
  });
  it('in a crowd the nearest can be read, and it says how many it stands before', () => {
    const got = readable([at(1, 100, 100, 50), at(2, 110, 105, 10), at(3, 120, 100, 30), at(4, 600, 100, 90), at(5, -500, 100, 1)], 1920, 1080, new Set());
    expect(got.map((g) => [g.item.key, g.more])).toEqual([[2, 2], [4, 0]]);
    // Nobody in the picture is lost: written or counted.
    expect(got.reduce((n, g) => n + 1 + g.more, 0)).toBe(4);
  });
  it('thousands of words: the same as weighing each against all written, and quick', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const many = Array.from({ length: 6000 }, (_, i) => ({ key: i, x: rnd() * 2100 - 90, y: rnd() * 1200 - 60, w: 20 + rnd() * 200, h: 12 + rnd() * 30, far: rnd() * 1000 }));
    const t0 = workMs();
    const got = readable(many, 1920, 1080, new Set());
    const ms = workMs() - t0;
    // The plain way: each against every one written before.
    const over = (a: (typeof many)[number], b: (typeof many)[number]) => Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h;
    const want: { item: (typeof many)[number]; more: number }[] = [];
    for (const item of many.filter((i) => i.x > -i.w && i.x < 1920 + i.w && i.y > -i.h && i.y < 1080 + i.h).sort((a, b) => a.far - b.far)) {
      const hit = want.find((o) => over(o.item, item));
      if (hit) hit.more++;
      else want.push({ item, more: 0 });
    }
    expect(got.map((g) => [g.item.key, g.more])).toEqual(want.map((g) => [g.item.key, g.more]));
    expect(ms).toBeLessThan(100);
  });
  it('two at almost one distance do not take turns', () => {
    const was = new Set<number>();
    expect(readable([at(1, 100, 100, 50), at(2, 100, 100, 51)], 800, 600, was)[0].item.key).toBe(1);
    for (const near of [50, 49, 45]) expect(readable([at(1, 100, 100, 51), at(2, 100, 100, near)], 800, 600, was)[0].item.key).toBe(1);
    expect(readable([at(1, 100, 100, 51), at(2, 100, 100, 30)], 800, 600, was)[0].item.key).toBe(2);
  });
});
