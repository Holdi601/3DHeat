import { afterEach, describe, expect, it } from 'vitest';
import { catalogInfluences } from '../figures/packIndexFiles';
import { installUnitCatalogs, type UnitCatalogIndex } from '../figures/unitcatalog';
import type { Dataset } from '../state/types';
import { influencesFromStates } from './influenceFromStates';

type Row = [time: number, person: string, event: string, text: string, more?: { other?: string; value?: number; effectId?: string; effectLevel?: number }];

/** Two made-up heroes, Bramblewick (hero Lantern) and Tock (hero Clockmoth), and what is on them. */
function match(rows: Row[], numbered = false): Dataset {
  const people = ['Bramblewick', 'Tock'];
  const hero = { Bramblewick: 'Lantern', Tock: 'Clockmoth' } as Record<string, string>;
  const category = (name: string, words: string[]) => {
    const categories = [...new Set(words)];
    return { name, kind: 'category', categories, data: Uint32Array.from(words.map((w) => categories.indexOf(w))) };
  };
  const number = (name: string, data: number[]) => ({ name, kind: 'number', categories: null, data: Float32Array.from(data) });
  const n = rows.length;
  return {
    count: n, timeSorted: true, time: Float32Array.from(rows.map((r) => r[0])), personId: Uint32Array.from(rows.map((r) => people.indexOf(r[1]))), personLabels: people,
    px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n),
    attrs: [
      category('event', rows.map((r) => r[2])), category('text', rows.map((r) => r[3])), category('hero', rows.map((r) => hero[r[1]])),
      category('other', rows.map((r) => r[4]?.other ?? '')), number('value', rows.map((r) => r[4]?.value ?? NaN)), number('slot', rows.map((r) => 3 + people.indexOf(r[1]))),
      ...(numbered ? [category('effectId', rows.map((r) => r[4]?.effectId ?? '')), number('effectLevel', rows.map((r) => r[4]?.effectLevel ?? NaN))] : []),
    ],
  } as unknown as Dataset;
}

const install = (influences: unknown) => installUnitCatalogs({ version: 1, games: [{ game: 'made', items: [], influences: catalogInfluences(influences) ?? undefined }] } as UnitCatalogIndex);
const FROST = { modifier_frost: { name: 'Frost', of: 'moth_frost', changes: [{ what: 'attackSpeed', effect: -1, add: [-10, -20] }, { what: 'castRange', effect: -1, factor: 0.7 }] } };

describe('influences from recorded states', () => {
  afterEach(() => void installUnitCatalogs(null));

  it('says what an effect changes, how much at the level it was cast with, whose it is and how long', () => {
    install(FROST);
    const [s, ...rest] = influencesFromStates(match([
      [1, 'Bramblewick', 'position', ''], [4, 'Tock', 'ability', 'moth_frost', { value: 2 }],
      [5, 'Bramblewick', 'modifier', 'modifier_frost', { other: 'hero_clockmoth' }], [8, 'Bramblewick', 'modifier_end', 'modifier_frost', { other: 'hero_clockmoth' }],
    ]))!;
    expect(rest).toEqual([]);
    expect(s).toMatchObject({ person: 0, unit: 'Bramblewick', id: 'modifier_frost', name: 'Frost', effect: -1, from: 5, to: 8, by: 'hero_clockmoth', bySlot: '4', on: 'own', source: 'worked', sizeSource: 'game-files' });
    expect(s.changes).toEqual([{ what: 'attackSpeed', add: -20 }, { what: 'castRange', factor: 0.7 }]);
  });

  it('gives no size that hangs on a level nobody told', () => {
    install(FROST);
    const [s] = influencesFromStates(match([[5, 'Bramblewick', 'modifier', 'modifier_frost', { other: 'hero_clockmoth' }], [6, 'Tock', 'position', '']]))!;
    expect(s.to).toBeNull();
    expect(s.changes).toEqual([{ what: 'attackSpeed' }, { what: 'castRange', factor: 0.7 }]);
  });

  it('leaves out what the catalogue does not list, and starts again when one is installed', () => {
    const d = match([[5, 'Bramblewick', 'modifier', 'modifier_frost'], [6, 'Bramblewick', 'modifier_end', 'modifier_frost']]);
    const none = influencesFromStates(d);
    expect(none).toEqual([]);
    expect(influencesFromStates(d)).toBe(none);
    install(FROST);
    expect(influencesFromStates(d)).toHaveLength(1);
  });

  it('knows an effect by its number, not by an ability that has several', () => {
    install({ '77': { name: 'Rust', of: 'rusty', changes: [{ what: 'attackSpeed', effect: -1, factor: [0.8, 0.6] }] }, '78': { name: 'Oil', of: 'oily', only: true, changes: [{ what: 'reload', effect: 1, factor: 0.9 }] } });
    const d = (numbered: boolean) => match([
      [1, 'Bramblewick', 'modifier', 'rusty', { effectId: '77', effectLevel: 2 }], [2, 'Bramblewick', 'modifier', 'rusty', { effectId: '99', effectLevel: 2 }], [3, 'Bramblewick', 'modifier', 'oily', { effectId: '78' }],
    ], numbered);
    expect(influencesFromStates(d(true))!.map((s) => [s.name, s.changes])).toEqual([['Rust', [{ what: 'attackSpeed', factor: 0.6 }]], ['Oil', [{ what: 'reload', factor: 0.9 }]]]);
    // Without its number only the ability with one effect is known.
    expect(influencesFromStates(d(false))!.map((s) => s.name)).toEqual(['Oil']);
  });

  it('leaves out what changes nothing at its level yet', () => {
    install({ '5': { name: 'Later', of: 'later', changes: [{ what: 'speed', effect: 1, add: [0, 2], unit: 'm/s' }] } });
    const at = (effectLevel: number) => influencesFromStates(match([[1, 'Tock', 'modifier', 'later', { effectId: '5', effectLevel }]], true))!;
    expect(at(1)).toEqual([]);
    expect(at(2)[0].changes).toEqual([{ what: 'speed', add: 2, unit: 'm/s' }]);
  });

  it('a state stops casts or shots, its cause only where one alone did something to the hero then', () => {
    const spans = influencesFromStates(match([
      [1, 'Bramblewick', 'modifier', 'x', { other: 'hero_clockmoth' }], [1, 'Bramblewick', 'status', 'silenced'], [2, 'Bramblewick', 'status_end', 'silenced'],
      [5, 'Bramblewick', 'modifier', 'x', { other: 'hero_clockmoth' }], [5, 'Bramblewick', 'modifier', 'y', { other: 'neutral_owl' }], [5, 'Bramblewick', 'status', 'disarmed'],
      [6, 'Bramblewick', 'status', 'invisible'], [7, 'Tock', 'position', ''],
    ]))!;
    expect(spans.map((s) => [s.id, s.effect, s.from, s.to, s.by, s.bySlot, s.changes.map((c) => c.what).join()])).toEqual([
      ['silenced', -1, 1, 2, 'hero_clockmoth', '4', 'noCast'], ['disarmed', -1, 5, null, '', '', 'noAttack']]);
  });

  it('keeps two matches loaded together apart: when it ended, whose it was, its level, their slot', () => {
    install({ ...FROST, modifier_glow: { name: 'Glow', of: 'lamp_glow', changes: [{ what: 'castRange', effect: 1, factor: 1.2 }] } });
    // The second match has the heroes the other way round. Its rows are marked by the third entry.
    const rows: [Row, number][] = [
      [[1, 'Tock', 'ability', 'moth_frost', { value: 2 }], 0], [[1, 'Bramblewick', 'ability', 'moth_frost', { value: 1 }], 1],
      [[5, 'Bramblewick', 'modifier', 'modifier_frost', { other: 'hero_clockmoth' }], 0], [[6, 'Bramblewick', 'modifier', 'modifier_frost', { other: 'hero_clockmoth' }], 1],
      [[7, 'Bramblewick', 'modifier_end', 'modifier_frost', { other: 'hero_clockmoth' }], 1], [[8, 'Bramblewick', 'modifier_end', 'modifier_frost', { other: 'hero_clockmoth' }], 0],
      [[9, 'Bramblewick', 'modifier', 'modifier_glow', { other: 'hero_lantern' }], 0], [[9, 'Tock', 'modifier', 'modifier_glow', { other: 'hero_lantern' }], 1],
      [[9.03125, 'Bramblewick', 'status', 'silenced'], 1],
    ];
    const d = match(rows.map((r) => r[0]));
    const hero = d.attrs.find((a) => a.name === 'hero')!;
    const slot = d.attrs.find((a) => a.name === 'slot')!;
    const other = (r: number) => rows[r][1] === 1;
    Object.assign(hero, { categories: ['Lantern', 'Clockmoth'], data: Uint32Array.from(rows, ([r], i) => ((r[1] === 'Tock') !== other(i) ? 1 : 0)) });
    Object.assign(slot, { data: Float32Array.from(rows, ([r], i) => (r[1] === 'Tock' ? 4 : 3) + (other(i) ? 5 : 0)) });
    Object.assign(d, { sessionId: Uint32Array.from(rows, (r) => r[1]), sessionLabels: ['one', 'two'] });
    const spans = influencesFromStates(d)!.sort((a, b) => a.from - b.from || a.session - b.session);
    expect(spans.map((s) => [s.session, s.unit, s.name, s.from, s.to, s.by, s.bySlot, s.changes[0].add ?? s.changes[0].factor ?? ''])).toEqual([
      [0, 'Bramblewick', 'Frost', 5, 8, 'hero_clockmoth', '4', -20],
      [1, 'Bramblewick', 'Frost', 6, 7, '', '', -10],
      [0, 'Bramblewick', 'Glow', 9, null, '', '', 1.2],
      [1, 'Tock', 'Glow', 9, null, '', '', 1.2],
      [1, 'Bramblewick', '', 9.03125, null, '', '', ''],
    ]);
  });

  it('is nothing for a table without such rows', () => {
    expect(influencesFromStates(match([[1, 'Tock', 'position', ''], [2, 'Tock', 'ability', 'x']]))).toBeNull();
  });
});

describe('the catalogue’s influence table', () => {
  it('keeps what reads', () => {
    expect(catalogInfluences({ a: { name: 'A', of: 'x', path: 'x/a', only: true, changes: [{ what: 'speed', effect: 1, add: 2, unit: 'm/s', odd: 1 }, { what: '', effect: 1 }, { what: 'x', effect: 5 }, null] }, b: { changes: [] }, c: null })).toEqual({
      a: { name: 'A', of: 'x', only: true, changes: [{ what: 'speed', effect: 1, add: 2, unit: 'm/s' }] } });
    expect(catalogInfluences([])).toBeNull();
    expect(catalogInfluences({ b: { changes: [] } })).toBeNull();
  });
});
