import { describe, expect, it } from 'vitest';
import { datasetOf, type Row } from '../nearmiss/fixture';
import { influenceRowSpans } from './rows';
import { activeAt, influencesOf, shotInfluences } from './store';
import { registerInfluenceSource, type InfluenceSpan } from './types';
import { cs2StateSpans } from './cs2States';
import { changeText, influenceName, spanChanges } from './words';

// Synthetic only: two ships, an upgrade that helps and hinders, a consumable, the target's concealment upgrade.
const rows: Row[] = [
  { time: 1, who: 'A', event: 'position' },
  { time: 1, who: 'B', event: 'position' },
  { time: 5, who: 'A', event: 'influence', inflId: 'PCM013', inflName: 'Main Battery Mod 3', inflKind: 'upgrade', inflEffect: 1, inflWhat: 'reload', inflFactor: 0.88, inflFrom: 0, inflOn: 'own', inflSource: 'recorded', inflSizeSource: 'game-files' },
  { time: 5, who: 'A', event: 'influence', inflId: 'PCM013', inflName: 'Main Battery Mod 3', inflKind: 'upgrade', inflEffect: -1, inflWhat: 'traverse', inflFactor: 0.87, inflFrom: 0, inflOn: 'own', inflSource: 'recorded', inflSizeSource: 'game-files' },
  { time: 100, who: 'A', event: 'influence', inflId: 'consumable:scout', inflName: 'scout', inflKind: 'consumable', inflEffect: 1, inflWhat: 'range', inflFactor: 1.2, inflFrom: 100, inflTo: 200, inflOn: 'own', inflSource: 'recorded', inflSizeSource: 'game-files' },
  { time: 6, who: 'B', event: 'influence', inflId: 'PCM027', inflName: 'Concealment System Mod 1', inflKind: 'upgrade', inflEffect: 1, inflWhat: 'spread', inflFactor: 1.05, inflFrom: 0, inflOn: 'incoming', inflSource: 'recorded', inflSizeSource: 'game-files' },
];

describe('influence rows', () => {
  const d = datasetOf(rows);

  it('joins the rows of one span into one span with a change each', () => {
    const spans = influenceRowSpans(d)!;
    expect(spans).toHaveLength(3);
    const mod = spans.find((s) => s.id === 'PCM013')!;
    expect(mod.changes.map((c) => [c.what, c.factor])).toEqual([['reload', 0.88], ['traverse', 0.87]]);
    expect(mod.to).toBeNull();
    expect(mod.unit).toBe('A');
  });

  it('gives the shot what the shooter had on and what the target had against it', () => {
    const set = influencesOf(d);
    const A = d.personLabels.indexOf('A');
    const B = d.personLabels.indexOf('B');
    const early = shotInfluences(set, 0, A, B, 50);
    expect(early.own.map((s) => s.id)).toEqual(['PCM013']);
    expect(early.incoming.map((s) => s.id)).toEqual(['PCM027']);
    const spotter = shotInfluences(set, 0, A, B, 150);
    expect(spotter.own.map((s) => s.id).sort()).toEqual(['PCM013', 'consumable:scout']);
    expect(shotInfluences(set, 0, A, B, 200).own.map((s) => s.id)).toEqual(['PCM013']);
  });

  it('keeps the same set while no adapter changed, and builds a new one when one did', () => {
    const a = influencesOf(d);
    expect(influencesOf(d)).toBe(a);
    let extra: readonly InfluenceSpan[] | undefined = undefined;
    registerInfluenceSource('test-late', () => extra);
    expect(influencesOf(d).partial).toBe(true);
    extra = [];
    const b = influencesOf(d);
    expect(b.partial).toBe(false);
    registerInfluenceSource('test-late', () => null);
  });

  it('says the sizes as a player would', () => {
    expect(changeText({ what: 'spread', factor: 0.93 })).toBe('Spread 7 % tighter');
    expect(changeText({ what: 'spread', factor: 1.05 })).toBe('Spread 5 % wider');
    expect(changeText({ what: 'reload', factor: 0.88 })).toBe('Reload 12 % faster');
    expect(changeText({ what: 'attackSpeed', add: -40 })).toBe('Attack speed −40');
    expect(changeText({ what: 'noCast' })).toBe("Can't cast");
    expect(spanChanges({ changes: [], sizeSource: '' })).toBe('how much is not known');
    expect(influenceName({ id: 'crouched', name: '' })).toBe('Crouched');
    expect(influenceName({ id: 'PCM027', name: 'Concealment System Mod 1' })).toBe('Concealment System Mod 1');
  });

  it('runs an open span to the end', () => {
    expect(activeAt({ from: 0, to: null } as InfluenceSpan, 1e9)).toBe(true);
    expect(activeAt({ from: 10, to: 20 } as InfluenceSpan, 20)).toBe(false);
  });
});

describe('CS2 states', () => {
  const r = (time: number, who: string, airborne: number, duck: number, flash: number) => ({ time, who, event: 'position', airborne, duck, flash, scoped: 0, walking: 0 });
  const d = datasetOf([r(0, 'P', 0, 0, 0), r(0.125, 'P', 1, 0, 0), r(0.25, 'P', 1, 0.8, 2), r(0.375, 'P', 0, 0.8, 0), r(0.5, 'P', 0, 0.2, 0)], { game: 'cs2' } as never);

  it('makes spans where a state changed, open when still on at the end', () => {
    const spans = cs2StateSpans(d)!;
    const by = Object.fromEntries(spans.map((s) => [s.id, [s.from, s.to, s.effect]]));
    expect(by.airborne).toEqual([0.125, 0.375, -1]);
    expect(by.crouched).toEqual([0.25, 0.5, 0]);
    expect(by.flashed).toEqual([0.25, 0.375, -1]);
  });

  it('says nothing for another game', () => {
    expect(cs2StateSpans(datasetOf([r(0, 'P', 1, 0, 0)], { game: 'wows' } as never))).toBeNull();
  });
});
