import { describe, expect, it } from 'vitest';
import { ALIASES, CATALOG } from '../catalog';
import { figureFor, figureForName } from '../match';
import { classOfKind, Domain } from '../symbolClass';
import { RTS_KINDS } from '../rtsKinds';
import { RTS } from './rts';

describe('strategy game figures', () => {
  it('are in the catalogue, each found by its exact name', () => {
    for (const kind of RTS_KINDS) {
      expect(CATALOG[`rts-${kind}`], kind).toBeDefined();
      expect(figureForName(`rts-${kind}`)).toBe(`rts-${kind}`);
    }
  });

  it('are taken for the figure column whatever the class beside it says', () => {
    // A reader's class words are its own ("Heavy vehicle", "Minerals"): the figure it names wins.
    for (const [kind, cls] of [['tank', 'Heavy vehicle'], ['ship-small', 'Aircraft'], ['minerals', 'Minerals'], ['base', 'Town hall'], ['trooper', 'Infantry']])
      expect(figureFor([`rts-${kind}`], [cls])).toBe(`rts-${kind}`);
  });

  it('have no aliases: strategy units are named after real aircraft and missiles', () => {
    expect(RTS.aliases).toBeUndefined();
    expect(Object.values(ALIASES).some((f) => f.startsWith('rts-'))).toBe(false);
    for (const name of ['Viking', 'Raven', 'Tempest', 'Phoenix']) expect(figureForName(name)?.startsWith('rts-') ?? false).toBe(false);
  });

  it('are light enough for hundreds at once, stand on the ground or fly, and show whose they are', () => {
    for (const kind of RTS_KINDS) {
      const t = CATALOG[`rts-${kind}`].build();
      expect(t.triangles, kind).toBeGreaterThan(0);
      expect(t.triangles, kind).toBeLessThan(1500);
      if (t.anchor === 'ground') expect(t.min[1], kind).toBeGreaterThan(-0.05);
      if (!['minerals', 'geyser', 'rocks'].includes(kind)) expect(t.team.length, `${kind} in the team's colour`).toBeGreaterThan(0);
      expect(classOfKind(`rts-${kind}`), kind).not.toBeNull();
    }
    expect(classOfKind('rts-boat')?.domain).toBe(Domain.Sea);
    expect(classOfKind('rts-tank')?.domain).toBe(Domain.Ground);
  });

  it('fill their cells and no more: two metres a cell', () => {
    const size = (kind: string) => {
      const t = CATALOG[`rts-${kind}`].build();
      return Math.max(t.max[0] - t.min[0], t.max[2] - t.min[2]);
    };
    // Cells across: a soldier one, a supply building two, a hall three, a main building five.
    expect(size('trooper')).toBeLessThanOrEqual(2);
    expect(size('supply')).toBeLessThanOrEqual(4);
    expect(size('hall')).toBeLessThanOrEqual(6);
    expect(size('base')).toBeLessThanOrEqual(10);
    expect(size('base')).toBeGreaterThan(size('hall'));
    expect(size('beast-large')).toBeGreaterThan(size('beast'));
  });
});
