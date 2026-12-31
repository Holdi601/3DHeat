import { describe, expect, it } from 'vitest';
import { workMs } from '../../../tools/work-ms.mjs';
import type { Dataset } from '../../state/types';
import { factsOf } from '../../match/abilityShown';
import { circle } from '../../match/abilityArea';
import { cornersFor, lineEnds, linePath, readable, targetPerson, videoLine } from './abilityDraw';
import { labelsMessage, parseLabels } from '../../session/videoLabels';

const top = (x: number, _y: number, z: number) => ({ x, y: z });

describe('ability layer', () => {
  it("draws the circle at the game's radius", () => {
    const ring = circle([10, 3, 20], 5, 48);
    for (const [x, y, z] of ring) {
      expect(Math.hypot(x - 10, z - 20)).toBeCloseTo(5, 6);
      expect(y).toBe(3);
    }
    expect(ring[48][0]).toBeCloseTo(ring[0][0]);
    expect(circle([0, 0, 0], 5, 48, 0.5)).toHaveLength(25);
  });
  it('gives the page and the native viewport the same line', () => {
    const line = [[1, 2, 3], [4, 5, 6], [7, 8, 9]] as const;
    expect(linePath(top, line)).toBe('M1.0 3.0L4.0 6.0L7.0 9.0');
    expect(lineEnds(line)).toEqual([1, 2, 3, 4, 5, 6, 4, 5, 6, 7, 8, 9]);
  });
  it('reaches the members watching as video with its colours', () => {
    const colour = 'rgb(200 60 40)';
    const name = { p: [1, 2, 3] as [number, number, number], t: 'Ember Ring', g: 'ability-overlay', k: 'ability-name', tf: 'translate(-50%, -260%)', st: { 'border-color': colour } };
    const got = parseLabels(labelsMessage([name, ...videoLine(circle([0, 0, 0], 5, 16), colour), ...videoLine([[0, 0, 0], [1, 1, 1]], colour, '3 4')]))!;
    expect(got).toHaveLength(18);
    expect(got[0]).toMatchObject(name);
    expect(got[1]).toMatchObject({ q: expect.any(Array), st: { stroke: colour, width: '2' } });
    expect(got[17].st).toEqual({ stroke: colour, width: '2', dash: '3 4' });
  });
  it('cuts a line where it goes behind the camera, and leaves out what is all behind it', () => {
    const eye = (x: number, _y: number, z: number) => (z > 0 ? null : { x, y: z });
    // A hero's own area with the camera inside it: the half in view, as one piece from edge to edge.
    const d = linePath(eye, circle([0, 0, 0], 5, 48));
    const at = d.slice(1).split(/[ML]/).map((w) => w.split(' ').map(Number));
    expect(d.match(/M/g)).toHaveLength(1);
    expect(at.length).toBeGreaterThan(20);
    expect([Math.min(at[0][0], at.at(-1)![0]), Math.max(at[0][0], at.at(-1)![0])].map(Math.round)).toEqual([-5, 5]);
    expect(Math.min(...at.map((p) => p[1]))).toBeCloseTo(-5, 1);
    // An open one goes on where it comes back.
    expect(linePath(eye, [[0, 0, -1], [1, 0, 1], [2, 0, -1]]).match(/M/g)).toHaveLength(2);
    expect(linePath(eye, [[0, 0, 1], [1, 0, 2]])).toBe('');
  });
  it('takes only numbers the catalogue has', () => {
    expect(factsOf({ name: 'Ember Ring', numbers: { radius: [200, 300] } })).toEqual({ name: 'Ember Ring', radius: [200, 300], area: { shape: 'circle', at: 'point', radius: [200, 300] } });
    expect(factsOf({ name: 'Ember Ring', numbers: { radius: 200 }, noTarget: true })!.area!.at).toBe('self');
    expect(factsOf(undefined)).toBeNull();
  });
  it('finds a target by hero, by its display name too, and none when two play it', () => {
    const d = (ids: number[]) => ({ count: 3, personId: Uint32Array.from([0, 1, 2]), attrs: [{ name: 'hero', kind: 'category', categories: ['Bramblewick', 'Clockwork Heron'], data: Uint32Array.from(ids) }] }) as unknown as Dataset;
    const nameOf = (id: string) => (id === 'npc_dota_hero_oskarine' ? 'Clockwork Heron' : '');
    expect(targetPerson(d([0, 1, 0]), 'hero_oskarine', nameOf)).toBe(1);
    expect(targetPerson(d([0, 1, 1]), 'hero_oskarine', nameOf)).toBe(-1);
    expect(targetPerson(d([0, 1, 0]), 'lantern', nameOf)).toBe(-1);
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
  it('a circle far off has fewer corners', () => {
    expect(cornersFor(400)).toBe(48);
    expect(cornersFor(10)).toBeLessThan(16);
  });
});
