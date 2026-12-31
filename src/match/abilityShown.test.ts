import { describe, expect, it } from 'vitest';
import { atLevel, READ_S, shownAt, useTimes, wordsOfId, abilityName, type AbilityFacts } from './abilityShown';
import type { Use } from './abilityUses';

const use = (u: Partial<Use>): Use => ({ person: 0, row: 0, time: 10, start: null, ability: 'ember_ring', kind: 'ability', level: 2, target: '', placeRow: -1, ...u });
const FACTS: Record<string, AbilityFacts> = { ember_ring: { name: 'Ember Ring', radius: [200, 300], duration: 4 }, long_hum: { channelTime: [2, 3] } };
const facts = (a: string) => FACTS[a] ?? null;

describe('abilities on show', () => {
  it("draws the game's radius of that level, at a place the table names", () => {
    expect(shownAt([use({ placeRow: 5 })], 11, facts)[0]).toMatchObject({ name: 'Ember Ring', phase: 'cast', radius: 300, lengthKnown: true, progress: 0.25 });
  });
  it('draws no circle without a place or without a radius', () => {
    expect(shownAt([use({})], 11, facts)[0].radius).toBeNull();
    expect(shownAt([use({ ability: 'lamp_oil', placeRow: 5 })], 11, facts)[0]).toMatchObject({ name: 'Lamp Oil', radius: null, lengthKnown: false });
  });
  it('shows the start only where an order was found, and ends on time', () => {
    expect(shownAt([use({ start: 9 })], 9.5, facts)[0]).toMatchObject({ phase: 'start', progress: 0.5 });
    expect(shownAt([use({})], 9.5, facts)).toEqual([]);
    expect(shownAt([use({})], 14, facts)).toEqual([]);
    expect(shownAt([use({ ability: 'lamp_oil' })], 10 + READ_S, facts)).toEqual([]);
  });
  it('knows a channel from a cast', () => {
    expect(shownAt([use({ ability: 'long_hum' })], 12.5, facts)[0].phase).toBe('channel');
  });
  it('leaves jumps and dashes out unless asked', () => {
    const hop = use({ ability: 'stilt_hop', kind: 'movement' });
    expect(shownAt([hop], 10.5, facts)).toEqual([]);
    expect(shownAt([hop], 10.5, facts, new Set(['movement']))).toHaveLength(1);
  });
  it("marks one hero's abilities on the timeline, without jumps", () => {
    const all = [use({ time: 1, row: 4 }), use({ time: 2, row: 5, person: 1 }), use({ time: 3, row: 6, kind: 'movement' })];
    expect(useTimes(all, (p) => p === 0)).toEqual([{ time: 1, row: 4 }]);
  });
  it('reads an id no catalogue names', () => {
    expect(['ability_capture', 'citadel_ability_melee', 'item_blink', 'Reinforce Wall', 'ability'].map(wordsOfId)).toEqual(['Capture', 'Melee', 'Blink', 'Reinforce Wall', 'Ability']);
  });
  it("names the second part of an ability as the ability, and no id for a name", () => {
    const words: Record<string, AbilityFacts> = { citadel_ability_vine: { name: 'Vine Bond' }, citadel_ability_vine_trigger: { name: 'Citadel Ability Vine Trigger' }, citadel_ability_dash: { name: 'Citadel Ability Dash' } };
    expect(['citadel_ability_vine_trigger', 'citadel_ability_dash', 'citadel_ability_vine'].map((a) => abilityName(a, (x) => words[x] ?? null))).toEqual(['Vine Bond', 'Dash', 'Vine Bond']);
  });
  it('takes the last number for a level past the list', () => {
    expect([atLevel([1, 2], 9), atLevel([1, 2], 0), atLevel(0, 1), atLevel(undefined, 1)]).toEqual([2, 1, null, null]);
  });
});
