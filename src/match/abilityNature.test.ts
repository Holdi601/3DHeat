import { describe, expect, it } from 'vitest';
import { natureOf } from './abilityNature';

describe('what an ability is made of', () => {
  it("goes by the ability's words, not its hero's", () => {
    expect(natureOf('lantern_witch_ember_ring', 'Ember Ring', 'npc_dota_hero_lantern_witch')).toBe('fire');
    expect(natureOf('ember_smith_gear_gust', 'Gear Gust', 'npc_dota_hero_ember_smith')).toBe('plain');
    expect(natureOf('ember_smith_gear_gust', 'Gear Gust')).toBe('fire');
  });

  it('tells smoke, lightning and flashes', () => {
    expect(natureOf('a_1', 'Smoke Veil')).toBe('smoke');
    expect(natureOf('a_2', 'Static Arc')).toBe('electric');
    expect(natureOf('a_3', 'Thunder Step')).toBe('electric');
    expect(natureOf('a_4', 'Flash Bloom')).toBe('flash');
  });

  it('is not misled by parts of words and by shots called fire', () => {
    expect(natureOf('a_5', 'Rapid Fire')).toBe('plain');
    expect(natureOf('a_6', 'Shockwave')).toBe('plain');
    expect(natureOf('a_7', 'Nothing Sparkles')).toBe('plain');
    expect(natureOf('a_8', 'Firearm Drill')).toBe('plain');
  });

  it('what the catalogue says of its area comes first', () => {
    expect(natureOf('gadget', 'Brass Canister', '', 'smoke')).toBe('smoke');
    expect(natureOf('gadget', 'Brass Canister', '', 'emp')).toBe('electric');
    expect(natureOf('gadget', 'Brass Canister', '', 'damage')).toBe('fire');
    expect(natureOf('gadget', 'Brass Canister')).toBe('plain');
  });
});
