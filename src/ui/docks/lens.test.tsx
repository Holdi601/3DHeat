import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../i18n/locales/en/docks.json';
import de from '../../i18n/locales/de/docks.json';
import { CANON, EVENT_KINDS, type EventKind } from '../../data/canonical';
import { useStore } from '../../state/store';
import type { Dataset, FilterSpec } from '../../state/types';
import { SHORTCUTS } from '../shell/shortcuts';
import { onlyShown, setOnly } from '../replay/UnitList';
import { count, COUNTED, countedIn, countedNow, kindsSteps, valuesOf, type Held } from './counted';
import { chipsOf, chipWords, KEPT, offered, rememberFilter, usedHere, useUsedFilters, withFilter, without } from './filterChips';
import { scopeWords } from './Scope';
import { whenWords } from './Caption';
import { Result, shortTeam, TEAM_CHARS } from './Filters';
import { kindsHeld, ROW_KEYS, ROW_KINDS, settingsNow, stateOf, step, weaponsWith, TRAIL_LONG, TRAIL_SHORT, type RowSettings } from './mapRow';
import { APART, endsOf, momentsWithin, moveEnd, settingsFor } from './Scale';

const src = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const at = (k: EventKind) => EVENT_KINDS.indexOf(k);
/** What a column of every kind there could be holds: each kind at its place in the taxonomy. */
const kinds = (...k: EventKind[]): Held => new Map(k.map((x) => [x, at(x)]));
const words = en as Record<string, string>;

/** A small table: `events` a row, a weapon and a round. */
function data(events: EventKind[], more: Partial<Dataset> = {}): Dataset {
  const n = events.length;
  return {
    id: 'd', name: 'd', count: n, px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n),
    time: Float64Array.from({ length: n }, (_, i) => i), personId: Uint32Array.from({ length: n }, (_, i) => i % 2),
    personLabels: ['Ada', 'Ben'], teamLabels: ['Blue', 'Red'], sessionLabels: ['one'], sessionId: null, teamId: new Uint16Array(n), teamSizes: null,
    timeRange: [0, n],
    attrs: [
      { name: CANON.event, kind: 'category', data: Uint32Array.from(events, at), categories: [...EVENT_KINDS], min: 0, max: EVENT_KINDS.length - 1 },
      { name: 'weapon', kind: 'category', data: new Uint32Array(n), categories: ['rifle', 'pistol', 'knife', 'cannon'], min: 0, max: 3 },
      { name: 'speed', kind: 'number', data: new Float32Array(n), min: 0, max: 50 },
    ],
    ...more,
  } as unknown as Dataset;
}

const all = <T,>(g: Generator<unknown, T, void>): T => {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};

describe('what is counted', () => {
  const held = all(kindsSteps(data(['position', 'fire', 'launch', 'hit', 'damage', 'death', 'crash', 'kill'])));

  it('offers only what the rows hold, read from the rows and not from the list of every kind there could be', () => {
    expect([...held.keys()].sort()).toEqual(['crash', 'damage', 'death', 'fire', 'hit', 'kill', 'launch', 'position']);
    expect(countedIn(held)).toEqual([...COUNTED]);
    expect(countedIn(kinds('position', 'kill'))).toEqual(['all', 'went', 'made']);
    expect(countedIn(kinds('position'))).toEqual([]);
    expect(countedIn(new Map())).toEqual([]);
  });

  it('counts the damage taken as "hit", and the hits where the source has no damage', () => {
    expect(valuesOf('hit', held)).toEqual([at('damage')]);
    expect(valuesOf('hit', kinds('hit'))).toEqual([at('hit')]);
    expect(valuesOf('hit', kinds('kill'))).toBeNull();
  });

  it('reads a column that lists only the kinds there are: the value of a kind is its place in that list', () => {
    // As data/canonical.ts adds it: position, fire, kill, death in the taxonomy's order, nothing else.
    const d = data([]);
    const labels = ['position', 'fire', 'kill', 'death'];
    d.count = 4;
    d.attrs = [{ name: CANON.event, kind: 'category', data: Uint32Array.from([0, 1, 2, 3]), categories: labels, min: 0, max: 3 }];
    const own = all(kindsSteps(d));
    expect([...own.entries()]).toEqual([['position', 0], ['fire', 1], ['kill', 2], ['death', 3]]);
    expect(countedIn(own)).toEqual(['all', 'went', 'fired', 'out', 'made']);
    expect(count([], own, 'made')).toEqual([{ kind: 'categories', column: CANON.event, allowed: [2] }]);
    expect(countedNow([{ kind: 'categories', column: CANON.event, allowed: [3] }], own)).toEqual(['out']);
  });

  it('is worked out once: asked again, its first step is the answer (the caption asks on every draw)', () => {
    const d = data(['position', 'kill']);
    all(kindsSteps(d));
    const again = kindsSteps(d).next();
    expect(again.done).toBe(true);
    expect([...(again.value as Held).keys()]).toEqual(['position', 'kill']);
  });

  it('a click counts only this, the lit one again everything, Ctrl adds and takes away', () => {
    const other: FilterSpec = { kind: 'range', column: 'speed', min: 5, max: 50 };
    let f = count([other], held, 'fired');
    expect(f).toEqual([other, { kind: 'categories', column: CANON.event, allowed: [at('fire'), at('launch')].sort((a, b) => a - b) }]);
    expect(countedNow(f, held)).toEqual(['fired']);
    f = count(f, held, 'made', true);
    expect(countedNow(f, held)).toEqual(['fired', 'made']);
    f = count(f, held, 'fired', true);
    expect(countedNow(f, held)).toEqual(['made']);
    expect(count(f, held, 'made')).toEqual([other]);
    expect(count(count(f, held, 'fired'), held, 'all')).toEqual([other]);
  });

  it('says so when the Filter page picked something none of the six stands for', () => {
    expect(countedNow([{ kind: 'categories', column: CANON.event, allowed: [at('fire')] }], held)).toBeNull();
    expect(countedNow([], held)).toEqual(['all']);
  });

  it('has its words in both languages', () => {
    for (const c of COUNTED) for (const l of [en, de] as Record<string, string>[]) expect(l[`docks.counted.${c}`], c).toBeTruthy();
    for (const c of COUNTED.slice(1)) expect(words[`docks.counted.${c}Also`], c).toBeTruthy();
  });
});

describe('the row "On the map"', () => {
  const settings: RowSettings = {
    team: { trailSeconds: TRAIL_SHORT, weapons: true, shots: true, explosions: true, gadgets: true, showLookDirection: false },
    names: true, look: true, ranges: false, objectives: true, heights: false, arrows: false, many: true, allOfThem: false,
  };

  it('has a word, a tip and a state for every kind', () => {
    for (const k of ROW_KINDS) {
      expect(words[`docks.row.${k}`], k).toBeTruthy();
      expect(words[`docks.row.${k}Title`], k).toBeTruthy();
      expect(typeof stateOf(k, settings).on).toBe('boolean');
    }
    expect(stateOf('explosions', settings)).toEqual({ on: true, word: 'one' });
    expect(stateOf('explosions', { ...settings, many: false })).toEqual({ on: true });
    expect(stateOf('trails', { ...settings, team: { ...settings.team, trailSeconds: TRAIL_LONG } }).word).toBe('long');
  });

  it('asks whose explosions only while matches play together, not with one played alone', () => {
    useStore.getState().patchTeam({ session: -1 });
    expect(settingsNow(null, { scope: -2, atOnce: 10 }).many).toBe(true);
    useStore.getState().patchTeam({ session: 0 });
    expect(settingsNow(null, { scope: -1, atOnce: 10 }).many).toBe(false);
    useStore.getState().patchTeam({ session: -1 });
  });

  it('keeps the bar over the view one line: its chips bring no margin of their own', () => {
    expect(src('lens.css').replace(/\r\n/g, '\n')).toMatch(/\.dock-filters \.chips \{[^}]*margin: 0;/);
  });

  it('leaves out what the data cannot show, by the rows and by no list of games', () => {
    expect(kindsHeld(data(['position', 'position']), { objectives: false })).not.toContain('shots');
    expect(kindsHeld(data(['position'], { time: null } as Partial<Dataset>), { objectives: true })).toEqual([]);
    expect(src('mapRow.ts')).not.toMatch(/'(cs2|r6|warthunder|wot|wows|dcs)'/i);
  });

  it('switches the shots and the explosions apart, and keeps the one setting over both in step', () => {
    const on = { weapons: true, shots: true, explosions: true };
    expect(weaponsWith(on, { shots: false })).toEqual({ weapons: true, shots: false, explosions: true });
    expect(weaponsWith({ weapons: true, shots: false, explosions: true }, { explosions: false })).toEqual({ weapons: false, shots: true, explosions: true });
    expect(weaponsWith({ weapons: false, shots: true, explosions: true }, { shots: true })).toEqual({ weapons: true, shots: true, explosions: false });
  });

  it('steps the trails through short, long and off, the explosions through one, all and off', () => {
    const { patchTeam } = useStore.getState();
    const many = { scope: 0, atOnce: 5 };
    const every = { scope: -1, atOnce: 5 };
    patchTeam({ trailSeconds: 0, weapons: true, shots: true, explosions: true, effects: 'one' });
    const seconds = [0, 1, 2].map(() => (step('trails', null, many), useStore.getState().team.trailSeconds));
    expect(seconds).toEqual([TRAIL_SHORT, TRAIL_LONG, 0]);
    step('explosions', null, many);
    expect(useStore.getState().team.effects).toBe('all');
    step('explosions', null, every);
    expect(useStore.getState().team).toMatchObject({ weapons: true, shots: true, explosions: false });
    step('explosions', null, every);
    expect(useStore.getState().team).toMatchObject({ explosions: true, effects: 'one' });
  });

  it('has a key for the five that are switched most, none of them another\'s, and lets go of its listener', () => {
    for (const id of new Set(Object.values(ROW_KEYS))) expect(SHORTCUTS.some((s) => s.id === id), id).toBe(true);
    const c = src('Caption.tsx');
    expect(c.match(/addEventListener/g)).toHaveLength(c.match(/removeEventListener/g)!.length);
  });
});

describe('the chips', () => {
  const d = data(['position', 'kill']);
  const speed: FilterSpec = { kind: 'range', column: 'speed', min: 5, max: 50 };
  const weapon: FilterSpec = { kind: 'categories', column: 'weapon', allowed: [0] };
  const kept = new Map<string, string>();
  beforeEach(() => {
    kept.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    useUsedFilters.setState({ used: {} });
  });

  it('are the filters in force: one that lets everything through is none', () => {
    expect(chipsOf(d, [{ kind: 'range', column: 'speed', min: 0, max: 50 }, weapon, { kind: 'teams', allowed: [0, 1] }])).toEqual([weapon]);
    expect(chipsOf(d, [{ kind: 'teams', allowed: [0] }])).toHaveLength(1);
  });

  it('say what they are in short words', () => {
    expect(chipWords(d, weapon)).toBe('Weapon: rifle');
    expect(chipWords(d, speed)).toBe('Speed: from 5');
    expect(chipWords(d, { ...speed, min: 0, max: 20 } as FilterSpec)).toBe('Speed: up to 20');
    expect(chipWords(d, { kind: 'categories', column: 'weapon', allowed: [0, 1, 3] })).toBe('Weapon: without knife');
    expect(chipWords(d, { kind: 'persons', allowed: [0] })).toBe('Only Ada');
    expect(chipWords(d, { kind: 'persons', allowed: [0, 1, 2] }, { shown: ['a', 'b', 'c'], hidden: ['x', 'y'] })).toBe('2 hidden');
    expect(chipWords(d, { kind: 'categories', column: CANON.event, allowed: [at('kill')] })).toMatch(/^Kind: /);
  });

  it('say won and lost for who won, and the menu marks which of them is on', () => {
    const won = data(['position'], { attrs: [{ name: 'won', kind: 'number', data: new Float32Array(1), min: 0, max: 1 }] as Dataset['attrs'] });
    const on: FilterSpec = { kind: 'range', column: 'won', min: 1, max: 1 };
    expect(chipWords(won, on)).toBe('Round result: Won');
    expect(chipWords(won, { ...on, min: 0, max: 0 } as FilterSpec)).toBe('Round result: Lost');
    const html = renderToStaticMarkup(<Result d={won} column="won" filters={[on]} />);
    expect(html).toMatch(/aria-checked="true"[^>]*filter-won/);
    expect(html).toMatch(/aria-checked="false"[^>]*filter-lost/);
    expect(renderToStaticMarkup(<Result d={won} column="won" filters={[]} />)).not.toContain('aria-checked="true"');
  });

  it('go to the top of their game\'s list when they are switched off, and only five stay', () => {
    rememberFilter('g', d, weapon);
    for (let i = 1; i <= KEPT; i++) rememberFilter('g', d, { ...speed, min: i } as FilterSpec);
    rememberFilter('h', d, weapon);
    const { used } = useUsedFilters.getState();
    expect(used.g).toHaveLength(KEPT);
    expect(usedHere(d, used.g, [])[0]).toEqual({ ...speed, min: KEPT });
    expect(used.h).toHaveLength(1);
    expect(JSON.parse(kept.get('3dheat.filtersUsed')!)).toEqual(used);
    // Once more on the list it is moved, not doubled.
    rememberFilter('g', d, { ...speed, min: 3 } as FilterSpec);
    expect(useUsedFilters.getState().used.g).toHaveLength(KEPT);
  });

  it('are offered again by name on other data, and only where they fit', () => {
    rememberFilter('g', d, { kind: 'categories', column: 'weapon', allowed: [3] });
    const other = data(['position']);
    other.attrs[1].categories = ['cannon', 'mortar'];
    const list = useUsedFilters.getState().used.g;
    expect(usedHere(other, list, [])).toEqual([{ kind: 'categories', column: 'weapon', allowed: [0] }]);
    expect(usedHere(other, list, [{ kind: 'categories', column: 'weapon', allowed: [0] }])).toEqual([]);
    expect(usedHere({ ...other, attrs: [] }, list, [])).toEqual([]);
  });

  it('never keep whom one looked at: names of people stay in the match', () => {
    rememberFilter('g', d, { kind: 'persons', allowed: [0] });
    expect(useUsedFilters.getState().used.g ?? []).toEqual([]);
  });

  it('take the place of the filter on the same column, and leave the others', () => {
    const f = withFilter([speed, weapon], { ...speed, min: 9 } as FilterSpec);
    expect(f).toHaveLength(2);
    expect(without(f, weapon)).toEqual([{ ...speed, min: 9 }]);
  });

  it('offer the kind first and no column without a choice', () => {
    const list = offered(data(['position']));
    expect(list[0]).toBe(CANON.event);
    expect(list).toContain('weapon');
  });
});

describe('the teams', () => {
  it('have room for a long name', () => {
    expect(shortTeam('Red')).toBe('Red');
    const s = shortTeam('The Wandering Hippopotamus Society');
    expect(s.length).toBeLessThanOrEqual(TEAM_CHARS);
    expect(s.endsWith('…')).toBe(true);
  });
});

describe('what is shown, first in the bar', () => {
  it('says the map once, and the match or how many there are', () => {
    expect(scopeWords('Demo valley', 'Demo valley_2026', 1)).toEqual(['Demo valley', '2026']);
    expect(scopeWords('Demo valley', '', 10)).toEqual(['Demo valley', '10 matches']);
    expect(scopeWords('', 'fox-bear', 1)).toEqual(['fox-bear', '']);
  });
});

describe('only and hide', () => {
  it('"only" shows these alone, the same click again everybody', () => {
    const s = useStore.getState();
    s.setFilters([]);
    setOnly([3, 1]);
    expect(useStore.getState().filters).toEqual([{ kind: 'persons', allowed: [1, 3] }]);
    expect(onlyShown(useStore.getState().filters, [1, 3])).toBe(true);
    setOnly([2]);
    expect(useStore.getState().filters).toEqual([{ kind: 'persons', allowed: [2] }]);
    setOnly([2]);
    expect(useStore.getState().filters).toEqual([]);
  });
});

describe('the scale\'s two ends', () => {
  it('stand at the ends of the ramp as long as nobody dragged them', () => {
    expect(endsOf(240, 0, 240)).toEqual({ lo: 0, hi: 1 });
  });

  it('dragged give back the settings they came from', () => {
    for (const ends of [{ lo: 0, hi: 0.6 }, { lo: 0.2, hi: 1 }, { lo: 0.1, hi: 0.5 }]) {
      const s = settingsFor(ends, 240);
      const back = endsOf(s.saturation, s.floor, 240);
      expect(back.hi).toBeCloseTo(ends.hi, 3);
      expect(back.lo).toBeCloseTo(ends.lo, 3);
    }
    // Dragged left the right one makes the picture brighter: full from less.
    expect(settingsFor({ lo: 0, hi: 0.6 }, 240).saturation).toBeCloseTo(144);
  });

  it('never come closer than a quarter and stay on the ramp', () => {
    let e = moveEnd({ lo: 0.3, hi: 1 }, 'hi', 0.1);
    expect(e.hi - e.lo).toBeCloseTo(APART);
    e = moveEnd({ lo: 0, hi: 0.6 }, 'lo', 5);
    expect(e.hi - e.lo).toBeCloseTo(APART);
    expect(moveEnd({ lo: 0, hi: 0.6 }, 'hi', 7).hi).toBe(1);
    expect(moveEnd({ lo: 0.1, hi: 0.6 }, 'lo', -7).lo).toBe(0);
  });

  it('are two uniforms: a drag sets nothing else and asks for no count', () => {
    const s = src('Scale.tsx');
    expect(s.match(/patchHeat\(/g)).toHaveLength(1);
    expect(s).toContain('patchHeat({ ...s, followExposure: false })');
    expect(s).toContain('requestAnimationFrame(to)');
  });

  it('say how many moments make a spot bright', () => {
    // 100 a 100 m² within 10 m: 314.
    expect(momentsWithin(100, 100, 10)).toBeCloseTo(314.16, 1);
  });
});

describe('the counts over the view say what they are', () => {
  const tl = { mode: 'play', window: 'cumulative', windowSeconds: 5, span: null } as const;

  it('say the part of the time a count is of: "0 up to now" is no riddle before the first kill', () => {
    expect(whenWords({ ...tl, mode: 'all' })).toBe('');
    expect(whenWords(tl)).toBe('up to now');
    expect(whenWords({ ...tl, window: 'fixed' })).toBe('in the last 5.0 s');
    expect(whenWords({ ...tl, window: 'lifetime' })).toBe('at this instant');
    expect(whenWords({ ...tl, window: 'fixed', span: [10, 20] })).toBe('in the span');
    expect(src('Caption.tsx')).toContain("useStore((s) => whenWords(s.timeline))");
  });

  it('the scale says its number is where the colour is full, not a count of what is drawn', () => {
    expect(words['docks.scale.moments']).toBe('full from {n}');
    expect((de as Record<string, string>)['docks.scale.moments']).toBe('voll ab {n}');
  });

  it('the six counting buttons carry a word, so they do not read as tools', () => {
    expect(src('Caption.tsx')).toMatch(/className="counted-head"[^]*?docks\.counted\.head/);
    expect(words['docks.counted.head']).toBe('Count');
  });
});

describe('the lens bar of the real app (DESIGN.md RA-8)', () => {
  it('never names the file in the scope: without a map or match, how many matches', () => {
    expect(scopeWords('', '', 1)).toEqual(['1 match', '']);
    expect(scopeWords('', '', 3)).toEqual(['3 matches', '']);
    const src = readFileSync(new URL('./Scope.tsx', import.meta.url), 'utf8');
    expect(src).not.toContain('d.name');
    expect(src).toContain('<Icon name="chevron" size={12} />');
  });
  it('gives the "Filter" chip its plus', () => {
    const src = readFileSync(new URL('./Filters.tsx', import.meta.url), 'utf8');
    expect(src).toContain(`<Icon name="plus" size={13} /> <span>{t('docks.filter.add')}</span>`);
  });
  it('says bare colour teams in the reader\'s language', async () => {
    const { teamName } = await import('../replay/replayView');
    const d = { teamLabels: ['Blue', 'red', 'Wolves', '2'] } as unknown as Dataset;
    expect(teamName(d, 0)).toBe('Blue');
    expect(teamName(d, 1)).toBe('Red');
    expect(teamName(d, 2)).toBe('Wolves');
  });
});
