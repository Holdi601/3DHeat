/**
 * The Library at a glance (look.ts): whose picture a card shows, which filter groups stand in the column, and the
 * status line. Design review RA-30, RA-31, RA-33. Every value here is made up.
 */
import { describe, expect, it } from 'vitest';
import { filterQuery, folded } from './api';
import { anyFilter, facetPlan, hasChoice, moreIsSet, pictureOf, scoreOf, secondWords, mapShown, shownTitle, statusParts, teamsOf } from './look';

describe('the picture of a card', () => {
  it('is its own, else the one the catalogue names, else none', () => {
    expect(pictureOf({ id: 4, thumb: true, thumbOf: 9 })).toBe(4);
    expect(pictureOf({ id: 4, thumb: false, thumbOf: 9 })).toBe(9);
    expect(pictureOf({ id: 4, thumb: false, thumbOf: null })).toBeNull();
    expect(pictureOf({ id: 4, thumb: false })).toBeNull();
  });
});

describe('the filter column', () => {
  const facets = {
    game: [{ v: 'warthunder', n: 5 }],
    map: [{ v: 'made_up_field', n: 5 }],
    mode: [{ v: '', n: 5 }],
    type: [{ v: '', n: 5 }],
    kind: [{ v: 'match', n: 5 }],
    conv: [{ v: 'na', n: 5 }],
    outcome: [],
    year: [{ v: '2026', n: 5 }],
    format: [{ v: '3dheat', n: 5 }],
  };

  it('leaves out a group whose only entry is "nobody told", and a group with one thing to pick between', () => {
    expect(facetPlan(facets, {})).toEqual({ main: ['map', 'year'], more: [] });
    expect(hasChoice('mode', [{ v: '', n: 5 }], undefined)).toBe(false);
    expect(
      hasChoice(
        'mode',
        [
          { v: '', n: 2 },
          { v: 'Conquest', n: 3 },
        ],
        undefined,
      ),
    ).toBe(true);
    expect(
      hasChoice(
        'game',
        [
          { v: 'cs2', n: 1 },
          { v: 'dcs', n: 1 },
        ],
        undefined,
      ),
    ).toBe(true);
  });

  it('keeps a picked group in sight, so it can be taken back', () => {
    expect(facetPlan(facets, { mode: [''] }).main).toContain('mode');
    expect(hasChoice('format', [], ['3dheat'])).toBe(true);
  });

  it('puts the rare groups under "More filters" and opens it while one of them is set', () => {
    const many = {
      ...facets,
      kind: [
        { v: 'match', n: 5 },
        { v: 'replay', n: 2 },
      ],
      event: [{ v: 'Made Up Cup', n: 1 }],
      player: [{ v: 'Alice', n: 5 }],
    };
    expect(facetPlan(many, {}).more).toEqual(['event', 'player', 'kind']);
    expect(moreIsSet({})).toBe(false);
    expect(moreIsSet({ map: ['x'] })).toBe(false);
    expect(moreIsSet({ player: ['Alice'] })).toBe(true);
    expect(moreIsSet({ from: 1 })).toBe(true);
    expect(moreIsSet({ fold: false })).toBe(true);
  });

  it('offers to save a filter only once there is one', () => {
    expect(anyFilter({})).toBe(false);
    expect(anyFilter({ collection: 3, root: 1, map: [] })).toBe(false);
    expect(anyFilter({ map: ['x'] })).toBe(true);
  });
});

describe('one entry per match', () => {
  it('is what a listing asks for unless the filter says every file', () => {
    expect(filterQuery(folded({ map: ['x'] })).get('fold')).toBe('1');
    expect(filterQuery(folded({ fold: false })).get('fold')).toBe('0');
  });
});

describe('the status line', () => {
  it('says no size and no hours where there are none', () => {
    expect(statusParts(0, 0, 0)).toEqual({ size: false, hours: null });
    expect(statusParts(5, 40_000, 0)).toEqual({ size: true, hours: null });
    expect(statusParts(5, 40_000, 7200)).toEqual({ size: true, hours: 2 });
    expect(statusParts(5, 40_000, 100)).toEqual({ size: true, hours: null });
  });
});

describe('what a card calls a match', () => {
  const words = { game: (g: string | null) => (g === 'warthunder' ? 'War Thunder' : String(g)), kind: (k: string) => (k === 'match' ? 'Match' : k) };
  const it0 = { kind: 'match' as const, game: 'warthunder', name: 'Field_Battle_Ranked_2026-01-01-abc.3dheat', title: 'Field_Battle_Ranked_2026-01-01-abc', teams: null, map: 'Field', mode: 'Battle', type: 'Ranked', named: false };

  it('names the map by the file name of the converters\' rule, not by the game\'s short word inside', () => {
    const wt = { ...it0, name: 'Abandoned-Factory_Battle_Realistic-Ground_2026-11-05-abc-client.3dheat', title: null, map: 'avg_abandoned_factory', mode: 'Battle', type: 'Realistic-Ground', named: false };
    expect(mapShown(wt)).toBe('Abandoned Factory');
    expect(shownTitle(wt, words)).toBe('Abandoned Factory, Battle');
    expect(secondWords(wt, 'Abandoned Factory, Battle')).toEqual(['Realistic-Ground']);
    // Any other file name: the map the file names. Never "unknown".
    expect(mapShown({ name: 'de_alpha_match_031.3dheat', map: 'de_alpha', type: 'Premier' })).toBe('de_alpha');
    expect(mapShown({ name: 'unknown_Battle_Ranked_x.3dheat', map: 'Field', type: 'Ranked' })).toBe('Field');
  });

  it('is the two teams, with the score only where the file gives it by team', () => {
    const pro = { ...it0, teams: ['Alpha', 'Bravo'], score: { Alpha: 13, Bravo: 9 } };
    expect(shownTitle(pro, words)).toBe('Alpha – Bravo 13:9');
    expect(shownTitle({ ...pro, score: { CT: 13, T: 9 } }, words)).toBe('Alpha – Bravo');
    expect(shownTitle({ ...pro, score: [13, 9] }, words)).toBe('Alpha – Bravo');
    expect(scoreOf({ teams: ['Alpha', 'Bravo'], score: { Alpha: 13 } })).toBeNull();
    // The second line adds the map, mode and type the title does not say.
    expect(secondWords(pro, 'Alpha – Bravo 13:9')).toEqual(['Field', 'Battle', 'Ranked']);
  });

  it('does not take a game\'s words for its sides as teams', () => {
    expect(teamsOf({ teams: ['Red', 'Blue'] })).toBeNull();
    expect(teamsOf({ teams: ['CT', 'T'] })).toBeNull();
    expect(teamsOf({ teams: ['Alpha'] })).toBeNull();
    expect(shownTitle({ ...it0, teams: ['Red', 'Blue'] }, words)).toBe('Field, Battle');
  });

  it('is the title a source gave, else map and mode, never the file\'s name and never "unknown"', () => {
    expect(shownTitle({ ...it0, title: 'Test mission', named: true }, words)).toBe('Test mission');
    expect(shownTitle(it0, words)).toBe('Field, Battle');
    expect(secondWords(it0, 'Field, Battle')).toEqual(['Ranked']);
    expect(shownTitle({ ...it0, name: 'Caucasus_Made-Up-War_unknown_7.3dheat', title: 'Caucasus_Made-Up-War_unknown_7', map: 'Caucasus', mode: 'Made-Up-War', type: 'unknown' }, words)).toBe('Caucasus, Made-Up-War');
    expect(secondWords({ ...it0, map: 'Caucasus', mode: 'Made-Up-War', type: 'unknown' }, 'Caucasus, Made-Up-War')).toEqual([]);
    expect(shownTitle({ ...it0, mode: null }, words)).toBe('Field');
    expect(shownTitle({ ...it0, map: null, mode: 'unknown' }, words)).toBe('War Thunder, Match');
    expect(shownTitle({ ...it0, map: null, mode: null, game: null }, words)).toBe('Match');
    // Where the catalogue does not say whether the title is the file's name (the details), the names are compared.
    expect(shownTitle({ ...it0, named: undefined }, words)).toBe('Field, Battle');
    expect(shownTitle({ ...it0, named: undefined, title: 'Friday night' }, words)).toBe('Friday night');
    // A level, a model pack or a session is called by its own name.
    expect(shownTitle({ ...it0, kind: 'level', name: 'field.glb', title: null }, words)).toBe('field');
  });

  it('puts the own result among the first filters, shown only when an entry has one', () => {
    expect(facetPlan({ own: [{ v: '', n: 5 }] }, {}).main).not.toContain('own');
    expect(facetPlan({ own: [{ v: '', n: 5 }, { v: 'won', n: 1 }] }, {}).main).toContain('own');
  });
});
