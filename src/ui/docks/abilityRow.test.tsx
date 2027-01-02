import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useStore } from '../../state/store';
import type { AttributeColumn, Dataset } from '../../state/types';
import { effectZonesSoon } from '../../data/effectZones';
import { zoneWords } from '../replay/EffectOverlay';
import { AbilityTicks } from './AbilityParts';
import { jumpSteps } from './jump';
import { groupCounts, ReachTicks } from './ReachParts';
import { abilitiesPatch, abilityGame, kindsHeld, stateOf, settingsNow, step } from './mapRow';

type Row = { p: number; t: number; event: string; text?: string; pawn?: string };

/** A small synthetic table: a hero game's ability rows, or a Rainbow Six round's gadget rows. */
function table(rows: Row[]): Dataset {
  const n = rows.length;
  const cat = (name: string, of: (r: Row) => string): AttributeColumn => {
    const c = [...new Set(rows.map(of))];
    return { name, kind: 'category', data: Uint32Array.from(rows, (r) => c.indexOf(of(r))), min: 0, max: c.length - 1, categories: c };
  };
  return {
    id: `row${Math.random()}`, name: 'row', count: n, px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t), personId: Uint32Array.from(rows, (r) => r.p), personLabels: ['A', 'B'], teamLabels: [], timeSorted: true,
    attrs: [cat('event', (r) => r.event), cat('text', (r) => r.text ?? ''), cat('pawn', (r) => r.pawn ?? '')],
  } as unknown as Dataset;
}

const hero = () =>
  table([
    { p: 0, t: 1, event: 'ability', text: 'ember_ring' },
    { p: 1, t: 4, event: 'explosion' },
    { p: 0, t: 9, event: 'ability', text: 'gear_gust' },
  ]);
const siege = () =>
  table([
    { p: 0, t: 1, event: 'gadget_deploy', text: 'claymore', pawn: 'operator' },
    { p: 1, t: 2, event: 'smoke', pawn: 'operator' },
  ]);

describe('abilities in the row "On the map"', () => {
  it('a hero game: the switch Abilities in the place of Explosions', () => {
    const d = hero();
    expect(abilityGame(d)).toBe('hero');
    const kinds = kindsHeld(d, { objectives: false });
    expect(kinds).toContain('abilities');
    expect(kinds).not.toContain('explosions');
  });

  it('Rainbow Six: one switch in the place of Gadgets, and it switches both', () => {
    const d = siege();
    expect(abilityGame(d)).toBe('siege');
    const kinds = kindsHeld(d, { objectives: false });
    expect(kinds).toContain('abilities');
    expect(kinds).not.toContain('gadgets');
    expect(abilitiesPatch(d, false)).toEqual({ abilities: false, gadgets: false });
    expect(abilitiesPatch(hero(), false)).toEqual({ abilities: false });
  });

  it('no switch without abilities', () => {
    const d = table([{ p: 0, t: 1, event: 'kill' }]);
    expect(abilityGame(d)).toBeNull();
    expect(kindsHeld(d, { objectives: false })).not.toContain('abilities');
  });

  it('on unless the setting is false, as the layer reads it', () => {
    const d = hero();
    useStore.getState().patchTeam({ abilities: undefined });
    expect(stateOf('abilities', settingsNow(d, { scope: 0, atOnce: 1 })).on).toBe(true);
    useStore.getState().patchTeam({ abilities: false });
    expect(stateOf('abilities', settingsNow(d, { scope: 0, atOnce: 1 })).on).toBe(false);
    useStore.getState().patchTeam({ abilities: true });
  });

  it('Effects beside it: a hero game and Rainbow Six, off with the abilities, and on brings them back', () => {
    const shown = { scope: 0, atOnce: 1 };
    const effects = (d: Dataset) => stateOf('effects', settingsNow(d, shown)).on;
    for (const d of [hero(), siege()]) {
      const kinds = kindsHeld(d, { objectives: false });
      expect(kinds.indexOf('effects')).toBe(kinds.indexOf('abilities') + 1);
      useStore.getState().patchTeam({ abilities: true, abilityEffects: undefined });
      expect(effects(d)).toBe(true);
      step('effects', d, shown);
      expect(effects(d)).toBe(false);
      expect(useStore.getState().team.abilities).toBe(true);
      useStore.getState().patchTeam({ abilities: false });
      step('effects', d, shown);
      expect(effects(d)).toBe(true);
      expect(useStore.getState().team.abilities).toBe(true);
    }
    expect(kindsHeld(table([{ p: 0, t: 1, event: 'kill' }]), { objectives: false })).not.toContain('effects');
  });
});

describe('the ticks', () => {
  it('a part the recording cannot fill is grey and says so', () => {
    const html = renderToStaticMarkup(<AbilityTicks d={table([{ p: 0, t: 1, event: 'kill' }])} />);
    for (const p of ['names', 'targets', 'rings', 'effects', 'signs']) expect(html).toContain(`data-testid="ability-${p}"`);
    expect(html.match(/class="tick cannot"/g)?.length).toBe(5);
    expect(html).toContain('not in this recording');
  });
});

describe('the jump arrows', () => {
  it('step through a hero game\'s abilities', () => {
    const g = jumpSteps(hero(), -1, null, null);
    let r = g.next();
    while (!r.done) r = g.next();
    expect(Array.from(r.value.abilities.times)).toEqual([1, 9]);
  });

  it('Rainbow Six keeps them under Gadgets', () => {
    const g = jumpSteps(siege(), -1, null, null);
    let r = g.next();
    while (!r.done) r = g.next();
    expect(r.value.abilities.times.length).toBe(0);
  });
});

describe('Heat map of abilities', () => {
  it('opens the Ability filter with the match shown as heat', async () => {
    const { openAbilityFilter, useFilterOpen, ABILITY_COLUMN } = await import('./Filters');
    useStore.getState().setMode('team');
    openAbilityFilter();
    expect(useStore.getState().mode).toBe('heat-simple');
    expect(useFilterOpen.getState().open).toEqual({ column: ABILITY_COLUMN });
  });
});

describe('the switch Effect radius', () => {
  it('is there where something goes off, on unless the setting is false, and its ticks are what the recording holds', () => {
    const shown = { scope: -1, atOnce: 1 };
    const d = table([{ p: 0, t: 1, event: 'he' }, { p: 0, t: 2, event: 'he' }, { p: 1, t: 4, event: 'molotov' }, { p: 1, t: 5, event: 'position' }]);
    expect(kindsHeld(d, { objectives: false })).toContain('reach');
    expect(kindsHeld(table([{ p: 0, t: 1, event: 'kill' }]), { objectives: false })).not.toContain('reach');
    useStore.getState().patchTeam({ effectRadius: undefined });
    expect(stateOf('reach', settingsNow(d, shown)).on).toBe(true);
    step('reach', d, shown);
    expect(useStore.getState().team.effectRadius).toBe(false);
    step('reach', d, shown);
    const zones = effectZonesSoon(d, -1)!;
    expect([...groupCounts(zones)]).toEqual([['blast', 2], ['fire', 1]]);
    const html = renderToStaticMarkup(<ReachTicks d={d} />);
    for (const g of ['blast', 'fire']) expect(html).toContain(`data-testid="reach-${g}"`);
    expect(html).not.toContain('reach-gas');
  });

  it('its word: what it is, how many, whose, how far; worked out says about, unknown says nothing', () => {
    const words = (radius: number, source: string, count = 1) => zoneWords({ count, caught: [], device: { kind: 'shell', name: '', mm: 122, radius, inner: 0, seconds: 0, times: 1, walls: 0, does: [], source: source as never } }, 'Ann');
    expect(words(6.3, 'estimate', 4)).toBe('Shell 122 mm ×4 · Ann · about 6.3 m');
    expect(words(12, 'game')).toBe('Shell 122 mm · Ann · 12 m');
    expect(words(0, 'unknown')).toBe('Shell 122 mm · Ann');
  });
});
