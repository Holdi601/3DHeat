import { describe, expect, it } from 'vitest';
import { CATALOG, ALIASES } from './catalog';
import { extent } from './kit';
import { buildDotaHero, DOTA_HEROES, DOTA_BY_CODE, dotaFigureName } from './dotaHeroes';
import { figureFor, figureForName, heroColumnName } from './match';
import { pixelDistance, rasterise, REPLAY_VIEWS } from './raster';
import { FigureReplay } from './replay';
import { vehicleClassOf } from '../data/canonical';
import type { Dataset } from '../state/types';

/** Replay distance: a standing figure 48 pixels tall, as the operators and Deadlock's heroes are judged. */
const METRES_PER_PIXEL = 1.8 / 48;
const TEAM: [number, number, number] = [0.25, 0.5, 0.9];
const APART = 9;
const SHAPES_APART = 0.75;

describe('Dota 2 hero figures', () => {
  it('has a figure for every hero, true size, one code and one name each', () => {
    expect(DOTA_HEROES.length).toBeGreaterThanOrEqual(126);
    expect(new Set(DOTA_HEROES.map((h) => h.code)).size).toBe(DOTA_HEROES.length);
    expect(new Set(DOTA_HEROES.map((h) => h.name.toLowerCase())).size).toBe(DOTA_HEROES.length);
    for (const h of DOTA_HEROES) {
      const entry = CATALOG[dotaFigureName(h.code)];
      expect(entry, h.name).toBeDefined();
      expect(entry.domain).toBe('person');
      const t = entry.build();
      const x = extent(t);
      // A goblin in a cart or a hero 1.2 m tall up to a rock giant or a walking tree; a flyer's top as high as a head.
      expect(t.max[1], h.name).toBeGreaterThan(1.0);
      expect(t.max[1], h.name).toBeLessThan(4.5);
      expect(Math.max(x.length, x.width), h.name).toBeLessThan(5.5);
      expect(t.triangles, h.name).toBeLessThan(6000);
    }
    // Sizes as they stand beside each other: Tiny and Treant tower over Meepo and Hoodwink.
    const tall = (c: string) => extent(buildDotaHero(DOTA_BY_CODE[c], false)).height;
    expect(tall('tiny')).toBeGreaterThan(tall('axe'));
    expect(tall('treant')).toBeGreaterThan(tall('tiny'));
    expect(tall('meepo')).toBeLessThan(tall('juggernaut'));
    expect(tall('hoodwink')).toBeLessThan(tall('meepo'));
  });

  it('finds a hero by the units table name and by the hero column, and only there by the plain name', () => {
    for (const h of DOTA_HEROES) {
      const name = dotaFigureName(h.code);
      expect(ALIASES[`npc_dota_hero_${h.code}`], h.code).toBe(name);
      expect(figureForName(`npc_dota_hero_${h.code}`), h.code).toBe(name);
      expect(heroColumnName(h.name), h.name).toBe(name);
      expect(figureFor([heroColumnName(h.name)], []), h.name).toBe(name);
    }
    // The converter's spelling when its table lacks a hero ("Nevermore", "Zuus"), and names the game had before.
    expect(heroColumnName('Nevermore')).toBe('dota-nevermore');
    expect(heroColumnName('zuus')).toBe('dota-zuus');
    expect(heroColumnName('Outworld Devourer')).toBe('dota-obsidian-destroyer');
    expect(heroColumnName("Nature's Prophet")).toBe('dota-furion');
    // Outside a hero column a plain name is not a Dota hero: the F-16 is still the Viper, the AIM-54 the Phoenix.
    expect(figureForName('Viper')).not.toBe('dota-viper');
    expect(figureForName('Phoenix')).not.toBe('dota-phoenix');
    expect(figureForName('Tiny')).not.toBe('dota-tiny');
    expect(heroColumnName('Abrams')).toBe('Abrams');
    // Other Dota units keep their own figures.
    expect(figureForName('npc_dota_creep_goodguys_melee')).toBe('moba-creep-melee');
    expect(figureForName('npc_dota_hero_not_a_hero')).toBeNull();
  });

  it('draws a hero table row as its hero, and a "vehicle" column of the same name as the vehicle', () => {
    const cat = (name: string, labels: string[]) => ({ name, kind: 'category', data: Uint32Array.from([0, 1]), min: 0, max: labels.length - 1, categories: labels });
    const table = (col: string) => ({ count: 2, attrs: [cat(col, ['Viper', 'Crystal Maiden'])] }) as unknown as Dataset;
    const r = new FigureReplay();
    const heroes = table('hero');
    expect(r.kindOf(heroes, 0)).toBe('dota-viper');
    expect(r.kindOf(heroes, 1)).toBe('dota-crystal-maiden');
    const r2 = new FigureReplay();
    expect(r2.kindOf(table('vehicle'), 0)).not.toBe('dota-viper');
    // The class the tables and filters show: a hero is a person, never the F-16 of the same name.
    expect(vehicleClassOf([heroColumnName('Viper')], [])).not.toBe(vehicleClassOf(['Viper'], []));
  });

  it('tells every pair of heroes apart in pixels at replay distance, from above or from three-quarters', () => {
    const r = new Map(
      DOTA_HEROES.map((h) => {
        const t = buildDotaHero(h, false);
        return [h.name, [rasterise(t, REPLAY_VIEWS.top, METRES_PER_PIXEL, 96, TEAM), rasterise(t, REPLAY_VIEWS.threeQuarter, METRES_PER_PIXEL, 96, TEAM)]];
      }),
    );
    const names = DOTA_HEROES.map((h) => h.name);
    const alike: string[] = [];
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const A = r.get(names[i])!;
        const B = r.get(names[j])!;
        const d = A.map((p, v) => pixelDistance(p, B[v]));
        const deltaE = Math.max(...d.map((x) => x.deltaE));
        const iou = Math.min(...d.map((x) => x.iou));
        if (deltaE < APART && iou >= SHAPES_APART) alike.push(`${names[i]} / ${names[j]} (${deltaE.toFixed(1)}, ${iou.toFixed(2)})`);
      }
    }
    expect(alike).toEqual([]);
  }, 120_000);
});
