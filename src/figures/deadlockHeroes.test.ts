import { describe, expect, it } from 'vitest';
import { CATALOG, ALIASES } from './catalog';
import { extent } from './kit';
import { buildHero, HEROES, heroFigureName, heroSlug } from './deadlockHeroes';
import { HERO_CODES } from './specs/deadlock';
import { pixelDistance, rasterise, REPLAY_VIEWS } from './raster';
import { figureFor } from './match';
import { vehicleClassOf } from '../data/canonical';

/** Replay distance: a standing figure 48 pixels tall, as the operators are judged. */
const METRES_PER_PIXEL = 1.8 / 48;
const TEAM: [number, number, number] = [0.25, 0.5, 0.9];
const APART = 9;
const SHAPES_APART = 0.75;

describe('Deadlock hero figures', () => {
  const names = Object.keys(HEROES);

  it('has a figure for every hero under the name the converter writes, true size', () => {
    expect(names.length).toBeGreaterThanOrEqual(40);
    // The converter's slug: `Mo & Krill` -> `mo-krill`, `The Doorman` -> `the-doorman`.
    expect(heroSlug('Mo & Krill')).toBe('mo-krill');
    expect(heroFigureName('The Doorman')).toBe('deadlock-the-doorman');
    expect(new Set(names.map(heroSlug)).size).toBe(names.length);
    for (const n of names) {
      const entry = CATALOG[heroFigureName(n)];
      expect(entry, n).toBeDefined();
      expect(entry.domain).toBe('person');
      const t = entry.build();
      const x = extent(t);
      expect(x.height, n).toBeGreaterThan(1.2);
      expect(x.height, n).toBeLessThan(2.9);
      expect(t.triangles, n).toBeLessThan(5000);
    }
  });

  it('maps the game code names, never a plain hero name that is also a vehicle', () => {
    for (const [code, name] of Object.entries(HERO_CODES)) {
      expect(HEROES[name], code).toBeDefined();
      expect(ALIASES[code]).toBe(heroFigureName(name));
    }
    expect(ALIASES.abrams).not.toBe('deadlock-abrams');
  });

  it('tells every pair of heroes apart in pixels at replay distance, from above or from three-quarters', () => {
    const r = new Map(names.map((n) => {
      const t = buildHero(HEROES[n], false);
      return [n, [rasterise(t, REPLAY_VIEWS.top, METRES_PER_PIXEL, 64, TEAM), rasterise(t, REPLAY_VIEWS.threeQuarter, METRES_PER_PIXEL, 64, TEAM)]];
    }));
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
  });

  it("a row whose figure column names the hero is that hero, not a vehicle of the hero's name", () => {
    // Round 48: the converter's name column ("Mirage", "Abrams") came first and drew a cruiser and a tank; the class
    // worked out from it ("ship", "tank") then kept the hero's own figure out.
    for (const [name, fig] of [['Mirage', 'deadlock-mirage'], ['Abrams', 'deadlock-abrams']]) {
      expect(CATALOG[fig]).toBeDefined();
      expect(figureFor([name, fig], [])).toBe(fig);
      expect(figureFor([name, fig], ['ship'])).toBe(fig);
      expect(figureFor([name, fig], ['tank'])).toBe(fig);
      expect(vehicleClassOf([name, fig], [])).toBe('infantry');
    }
    // A bare class word is no figure of its own: it still gives way.
    expect(figureFor(['truck', 'T-72B'], [])).toBe('t-72b');
  });
});
