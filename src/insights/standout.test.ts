import { describe, expect, it } from 'vitest';
import { FULL_SCOPE } from '../volumes/stats';
import { insightsSync } from './run';
import { widestGap } from './story';
import { ALL_PLANTS, AT, synthMatches, type Plant } from './standout.synth';
import type { Insight, InsightReport } from './types';

const search = (matches: number, seed: number, plant: Plant = {}): InsightReport => insightsSync(synthMatches({ matches, seed, plant }), FULL_SCOPE, null, { filters: [], session: -1 });
/** The result of a single match is told, not found. */
const FACTS = /^story\.(result|score)$/;
const found = (r: InsightReport) => r.insights.filter((i) => !FACTS.test(i.kind));
const near = (i: Insight, at: readonly [number, number], d = 45) => !!i.place && Math.hypot(i.place.x - at[0], i.place.z - at[1]) < d;

describe('what is planted is found', () => {
  const r = search(60, 5, ALL_PLANTS);
  const kinds = (k: string) => r.insights.filter((i) => i.kind === `contrast.${k}`);

  it('a weapon that owns a place', () => {
    const w = kinds('weaponPlace');
    expect(w.some((i) => near(i, AT.weapon) && i.sentence.params.weapon === 'bow')).toBe(true);
    expect(w.every((i) => near(i, AT.weapon))).toBe(true);
  });
  it('a side that wins its duels from a place', () => {
    expect(kinds('sidePlace').some((i) => near(i, AT.side) && i.subject.team === 'red' && i.effect.value > 1.8)).toBe(true);
  });
  it('a vehicle that wins too often, and no other called strong', () => {
    expect(kinds('vehicle').filter((i) => i.effect.value > 1).map((i) => i.sentence.params.vehicle)).toEqual(['falcon']);
  });
  it('a side that owns two minutes of the match', () => {
    const t = kinds('sideTime').filter((i) => i.subject.team === 'blue');
    expect(t.some((i) => i.time!.from >= 480 && i.time!.to <= 600)).toBe(true);
  });
  it('a place fought over early', () => {
    expect(kinds('placeTime').some((i) => near(i, AT.early) && i.time!.from === 0)).toBe(true);
  });
  it("not one player's evening at one window", () => {
    expect(found(r).filter((i) => near(i, AT.camp))).toEqual([]);
  });
  it('puts what was tested above the match story once there are many matches', () => {
    const order = r.insights.map((i) => i.detector);
    expect(order.lastIndexOf('contrast')).toBeLessThan(order.indexOf('story') < 0 ? Infinity : order.indexOf('story'));
    expect(order[0]).toBe('contrast');
  });
  it('says count, effect, certainty and the way there, each number counted again', () => {
    for (const i of r.insights.filter((x) => x.detector === 'contrast')) {
      expect(i.confidence.q).toBeLessThan(0.05);
      expect(i.confidence.q).toBeGreaterThanOrEqual(i.confidence.p);
      expect(i.confidence.tests).toBeGreaterThan(100);
      expect(Number(i.evidence.events)).toBeGreaterThanOrEqual(12);
      expect(i.effect.lo! < i.effect.raw! && i.effect.raw! < (i.effect.hi ?? Infinity)).toBe(true);
      expect(i.filters.length).toBeGreaterThan(0);
      expect(!!i.place || !!i.time || i.kind === 'contrast.vehicle').toBe(true);
      expect(i.spread!.holding).toBeGreaterThan(1);
    }
    expect(r.rejected).toEqual([]);
  });
});

describe('noise stays silent', () => {
  // Bunched noise (favourite spots, favourite weapons), a run each: at a 5% false discovery rate about one in twenty may speak.
  // Traffic between the busy places is there, match after match: those ways are no noise, so they are judged on flat ground.
  const quiet = (matches: number, seeds: number, flat = false) => {
    const said: string[] = [];
    for (let s = 1; s <= seeds; s++) for (const i of found(insightsSync(synthMatches({ matches, seed: 100 + s, flat }), FULL_SCOPE, null, { filters: [], session: -1 }))) if (flat || i.kind !== 'flow.choke') said.push(`${matches}/${s} ${i.id} q=${i.confidence.q}`);
    return said;
  };
  it('in single matches', () => {
    const said = quiet(1, 40);
    expect(said.length, said.join('\n')).toBeLessThanOrEqual(3);
  }, 60_000);
  it('in a handful of matches', () => {
    const said = quiet(5, 20);
    expect(said.length, said.join('\n')).toBeLessThanOrEqual(2);
  }, 60_000);
  it('in many matches', () => {
    const said = quiet(60, 12);
    expect(said.length, said.join('\n')).toBeLessThanOrEqual(1);
  }, 120_000);
  it('on ground where no place is special', () => {
    const said = [...quiet(1, 20, true), ...quiet(5, 10, true), ...quiet(40, 8, true)];
    expect(said.length, said.join('\n')).toBeLessThanOrEqual(3);
  }, 120_000);
});

describe('the widest gap', () => {
  it('is the best stretch of the window length', () => {
    expect(widestGap([0, 10, 20, 100, 110, 120, 130], [1, -1, 1, 1, 1, 1, -1], 30)).toEqual({ i: 3, j: 6, net: 2 });
    expect(widestGap([0, 10, 20, 100, 110, 120], [1, -1, 1, 1, 1, 1], 20)).toEqual({ i: 3, j: 5, net: 3 });
    expect(widestGap([], [], 10)).toBeNull();
  });
});
