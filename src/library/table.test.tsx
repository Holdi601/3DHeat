/** The Library's table and tree of the new layout (`table.ts`, `LibraryTable.tsx`, `LibraryTree.tsx`). Every match here is made up. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workMs } from '../../tools/work-ms.mjs';
import de from '../i18n/locales/de/library.json';
import en from '../i18n/locales/en/library.json';
import type { Group } from './api';
import { byMap } from './groups';
import { mixedModes, pickedWords } from './LibraryTable';
import { useLibrary } from './store';
import { eventShort, firstLine, FIRST_ROWS, found, HEIGHT, layOut, listed, mapKey, matchName, ordered, pickedOf, rowsIn, tickOf, typeKey, type Folds, type Line } from './table';
import { tickGroups, useTable } from './tableStore';

const group = (map: string | null, mode: string | null, type: string | null, count: number, extra: Partial<Group> = {}): Group => ({ game: 'cs2', map, mode, type, count, bytes: 0, seconds: 0, ...extra });
const NONE: Folds = { by: {}, whole: {}, current: null };
const kinds = (l: Line[]) => l.map((x) => (x.kind === 'rows' || x.kind === 'more' ? `${x.kind} ${x.count}` : `${x.kind} ${x.kind === 'map' ? x.m.map : x.kind === 'mode' ? x.mode.mode : x.leaf.type}`));

const valley = [group('valley', 'Conquest', 'Arcade', 6), group('valley', 'Conquest', 'Realistic', 4), group('valley', 'Domination', 'Arcade', 6)];
const harbour = group('harbour', 'Conquest', 'Realistic', 4);

describe('the lines of the table', () => {
  it('a small library stands open: map, mode, type, five rows and how many more', () => {
    const { lines, height } = layOut(byMap([...valley, harbour]), NONE);
    expect(kinds(lines)).toEqual(['map valley', 'mode Conquest', 'type Arcade', 'rows 5', 'more 1', 'type Realistic', 'rows 4', 'mode Domination', 'rows 5', 'more 1', 'mode Conquest', 'rows 4']);
    for (let i = 1; i < lines.length; i++) expect(lines[i].y).toBe(lines[i - 1].y + lines[i - 1].h);
    expect(height).toBe(lines[lines.length - 1].y + lines[lines.length - 1].h);
    const all = layOut(byMap(valley), { ...NONE, whole: { [typeKey(valley[0])]: true } });
    expect(kinds(all.lines)).toContain('rows 6');
  });

  it('a big one starts as one line a map, the map in the view unfolded down to its types', () => {
    const many = [group('valley', 'Conquest', 'Arcade', 5212), ...valley.slice(1), harbour];
    expect(kinds(layOut(byMap(many), NONE).lines)).toEqual(['map valley', 'mode Conquest']);
    const here = layOut(byMap(many), { ...NONE, current: mapKey(many[0]) });
    expect(kinds(here.lines)).toEqual(['map valley', 'mode Conquest', 'type Arcade', 'type Realistic', 'mode Domination', 'mode Conquest']);
    // Unfolded it holds every row, in one stretch: the scroll bar is true to its length.
    const open = layOut(byMap(many), { ...NONE, by: { [mapKey(many[0])]: true, [JSON.stringify(['cs2', 'valley', 'Conquest'])]: true, [typeKey(many[0])]: true } });
    const rows = open.lines.find((l) => l.kind === 'rows')!;
    expect([rows.kind === 'rows' && rows.count, rows.h]).toEqual([5212, 5212 * HEIGHT.row]);
  });

  it('30,000 matches on 100 maps: worked out in a moment, and only the rows in sight are named', () => {
    const groups = Array.from({ length: 100 }, (_, m) => ['A', 'B'].flatMap((mode) => ['x', 'y', 'z'].map((type) => group(`map ${m}`, mode, type, 50)))).flat();
    const maps = byMap(groups);
    const at = workMs();
    const { lines, total } = layOut(maps, NONE);
    expect(workMs() - at).toBeLessThan(50);
    expect([total, lines.length]).toEqual([30_000, 100]);
    const one = layOut(byMap([group('m', 'A', 'x', 5000)]), { ...NONE, by: { [typeKey(group('m', 'A', 'x', 0))]: true } }).lines;
    const top = 2000 * HEIGHT.row;
    const l = one[firstLine(one, top)];
    expect(l.kind).toBe('rows');
    const [a, b] = rowsIn(l as Extract<Line, { kind: 'rows' }>, top, top + 900);
    expect(b - a).toBeLessThan(40);
    expect(a).toBeGreaterThan(1990);
  });

  it('the maps stand by count, by when they were last played, or by name', () => {
    const maps = byMap([group('b2', 'M', null, 1, { last: 30 }), group('b10', 'M', null, 9, { last: 10 }), group('a', 'M', null, 4, { last: 20 })]);
    expect(ordered(maps, 'most').map((m) => m.map)).toEqual(['b10', 'a', 'b2']);
    expect(ordered(maps, 'last').map((m) => m.map)).toEqual(['b2', 'a', 'b10']);
    expect(ordered(maps, 'name').map((m) => m.map)).toEqual(['a', 'b2', 'b10']);
  });

  it('the tree\'s search keeps the path to each hit', () => {
    const maps = byMap([...valley, harbour]);
    const names = (q: string) => found(maps, q, () => 'Tank game').map((m) => [m.map, ...m.modes.flatMap((x) => [x.mode, ...x.groups.map((g) => g.type)])]);
    expect(names('realis')).toEqual([['valley', 'Conquest', 'Realistic'], ['harbour', 'Conquest', 'Realistic']]);
    expect(names('domin')).toEqual([['valley', 'Domination', 'Arcade']]);
    expect(names('tank')).toHaveLength(2);
    expect(names('nothing')).toEqual([]);
  });
});

describe('what is picked', () => {
  const of = new Map([[1, typeKey(valley[0])], [2, typeKey(valley[1])], [3, typeKey(valley[2])], [4, typeKey(harbour)]]);

  it('is said in words: how many, where, and what is mixed', () => {
    expect(pickedWords(pickedOf(new Set(), of))).toBe('');
    expect(pickedWords(pickedOf(new Set([1, 2]), of))).toBe('2 picked on valley › Conquest · 2 types');
    expect(pickedWords(pickedOf(new Set([1, 2, 3]), of))).toBe('3 picked on valley · 2 modes, 2 types');
    expect(pickedWords(pickedOf(new Set([1, 4]), of))).toBe('2 picked');
  });

  it('two modes get the line above the table, two types none', () => {
    expect(mixedModes(pickedOf(new Set([1, 2]), of))).toEqual([]);
    expect(mixedModes(pickedOf(new Set([1, 3]), of))).toEqual(['Conquest', 'Domination']);
  });

  it('a heading\'s tick says all, some or none of what is under it', () => {
    const p = pickedOf(new Set([1, 2]), of);
    expect(tickOf(p, valley)).toBe('some');
    expect(tickOf(p, [harbour])).toBe('none');
    expect(tickOf(p, [{ ...valley[0], count: 1 }, { ...valley[1], count: 1 }])).toBe('all');
  });
});

describe('ticking a group', () => {
  let asked: URL[];
  beforeEach(() => {
    asked = [];
    vi.stubGlobal('fetch', (async (input: string) => {
      const url = new URL(input, 'http://127.0.0.1');
      asked.push(url);
      return Response.json({ ids: url.searchParams.get('type') === 'Arcade' ? [1, 2] : [3] });
    }) as typeof fetch);
    useLibrary.setState({ filter: { q: 'x' }, selected: new Set([99]) });
    useTable.setState({ of: new Map() });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('takes every match of it, folded or not, by the filter in force, and gives them back', async () => {
    await tickGroups(valley.slice(0, 2), true);
    expect([...useLibrary.getState().selected].sort((a, b) => a - b)).toEqual([1, 2, 3, 99]);
    for (const u of asked) {
      expect(u.searchParams.get('q')).toBe('x');
      expect(u.searchParams.getAll('kind')).toEqual(['match', 'recording']);
      expect(u.searchParams.get('missing')).toBe('0');
    }
    expect(useTable.getState().of.get(3)).toBe(typeKey(valley[1]));
    await tickGroups(valley.slice(0, 1), false);
    expect([...useLibrary.getState().selected].sort((a, b) => a - b)).toEqual([3, 99]);
  });

  it('lists what the groups count: matches and recordings that are there', () => {
    expect(listed({ kind: ['replay', 'match'] })).toEqual({ kind: ['match'], missing: false });
  });
});

describe('a row', () => {
  it('has the event\'s short name with its year: from the file\'s name, else from its words', () => {
    const e = (event: string | null, name = 'x', started: number | null = null) => eventShort({ event, name, started });
    expect(e('Harbour Cup 2026', 'valley_Conquest_Pro_HC-2026_A-vs-B_2026-05-01-7.3dheat')).toBe('HC 2026');
    expect(e('Harbour Cup 2026')).toBe('HC 2026');
    expect(e('ABC Pro League Season 24', 'x', Date.UTC(2026, 3, 1))).toBe('ABCPLS24 2026');
    expect(e('Open 2025')).toBe('Open 2025');
    expect(e(null)).toBe('');
  });

  it('is named by its two teams', () => {
    const bare = { kind: 'match' as const, game: null, map: null, mode: null };
    expect(matchName({ ...bare, name: 'f', title: 'long title', teams: ['Ilex', 'Varn'] })).toBe('Ilex – Varn');
    // Never the file's name: what is known of the match, else the word for what it is (look.test.ts has the rule).
    expect(matchName({ ...bare, name: 'f.3dheat', title: null, teams: null, map: 'de_alpha', mode: 'Competitive' })).toBe('de_alpha, Competitive');
    expect(matchName({ ...bare, name: 'f.3dheat', title: null, teams: null })).not.toContain('f'.concat('.3dheat'));
  });

  it('five rows a group, and words for all of it in both languages', () => {
    expect(FIRST_ROWS).toBe(5);
    const keys = Object.keys(en).filter((k) => /^library\.(table|tree)\./.test(k));
    expect(keys.length).toBeGreaterThan(25);
    for (const k of keys) expect((de as Record<string, string>)[k], k).toBeTruthy();
  });
});

describe('the column Moments', () => {
  it('says the rows of telemetry, never the file size, and stays empty where nobody knows them', () => {
    const src = readFileSync(join(__dirname, 'LibraryTable.tsx'), 'utf8');
    expect(src).toContain("<span className=\"c-moments\">{it.rows ? int(it.rows) : ''}</span>");
    expect(src).not.toMatch(/it\.size/);
    expect((en as Record<string, string>)['library.table.moments']).toBe('Moments');
    expect((de as Record<string, string>)['library.table.moments']).toBe('Momente');
  });
});

describe('the page', () => {
  it('draws the tree and the table before the catalogue has answered', async () => {
    const { LibraryTree } = await import('./LibraryTree');
    const { LibraryTable } = await import('./LibraryTable');
    expect(renderToStaticMarkup(<LibraryTree />)).toContain('lib-tree');
    expect(renderToStaticMarkup(<LibraryTable />)).toBeTruthy();
  });
});
