import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appSlices, filterGaps, SLICE_WORDS } from './viewSlices';
import { useNearMiss } from '../state/nearMissStore';
import { DEFAULT_AIDS, useReplayStore } from '../state/replayStore';
import { useStore } from '../state/store';
import { useRaceStore } from '../state/raceStore';
import { useTeamTint } from '../ui/teamTint';
import { useBar } from '../volumes/signs/bar';
import { useVolumeStore } from '../volumes/store';
import { linkGroups, readGroups, type ComparedGroups } from '../versus/groupsLink';
import { synthRounds } from '../match/roundsSynth';

const slices = appSlices(() => null);
const slice = (k: string) => slices.find((s) => s.key === k)!;
/** Nothing a slice can hold: what a member may send all the same. */
const JUNK: unknown[] = [undefined, null, 5, NaN, 'x', '__proto__', true, [], [[]], {}, { on: 'yes' }, { place: 'nowhere', closer: -3, count: {}, unitRange: [5, 1], groupBy: 'x' }, { closer: Infinity, unitRange: [0, NaN] }, { roofs: 'gone', tint: 'red', moves: 1 }, { groups: 'many' }, { groups: [{ label: 1 }] }, { match: 'x'.repeat(5000), number: 1 }, { match: 'A', number: 1e9 }, { classes: [1], mistake: 'toString', segment: -1 }];

describe('the slices a match has besides its settings', () => {
  beforeEach(() => useStore.getState().setDataset(synthRounds('cs2', [{ name: 'A', rounds: [{ won: 0 }, { won: 1 }] }])));

  afterEach(() => vi.unstubAllGlobals());

  it('every slice has a word people know it by', () => {
    for (const s of slices) expect(SLICE_WORDS[s.key], s.key).toBeTruthy();
  });

  it('read back what they say', () => {
    for (const s of slices) {
      if (s.clock) continue;
      const v = JSON.parse(JSON.stringify(s.capture() ?? null));
      s.apply(v);
      expect(JSON.parse(JSON.stringify(s.capture() ?? null)), s.key).toEqual(v);
    }
  });

  it('take nothing they do not know from anyone', () => {
    let held: ComparedGroups | null = { region: 'all', volMode: 'union', volOff: [], groups: [{ label: 'a', filter: '' }], split: null, dim: null, ref: 0 };
    linkGroups({ deps: () => [held], get: () => held, put: (v) => void (held = v) });
    for (const key of ['misses', 'areas', 'people', 'racemass', 'debrief', 'bar']) {
      const before = JSON.stringify(slice(key).capture());
      for (const j of JUNK) if (!(key === 'racemass' && j === null) && !(key === 'debrief' && typeof j === 'boolean')) slice(key).apply(j);
      expect(JSON.stringify(slice(key).capture()), key).toBe(before);
    }
    for (const j of JUNK) slice('second').apply(j);
    expect(slice('second').capture() ?? null).toBeNull();
    for (const j of JUNK) if (j !== null) slice('groups').apply(j);
    expect(held?.groups).toEqual([{ label: 'a', filter: '' }]);
    expect([useNearMiss.getState().place, useTeamTint.getState().setting, useVolumeStore.getState().filter, useRaceStore.getState().mass.mistake]).toEqual(['target', 'subtle', 'off', null]);
  });

  it('what of the session’s filters and colours cannot show on this data is named', () => {
    const f = slice('filters').capture() as object;
    slice('filters').apply({ ...f, filters: [{ by: 'range', column: 'Armour', min: 0, max: 5 }, { by: 'person', values: ['nobody here'] }], split: { kind: 'range', column: 'Speed over ground', positive: [0, 5], negative: [5, 9] } });
    expect(filterGaps()).toEqual([{ what: 'column', column: 'Armour' }, { what: 'person' }, { what: 'split', column: 'Speed over ground' }]);
    // Still the session's: said on as they came.
    expect(slice('filters').capture()).toMatchObject({ filters: [{ column: 'Armour' }, { by: 'person' }] });
    slice('filters').apply({ ...f, filters: [], split: { kind: 'teams' } });
    expect(filterGaps()).toEqual([]);
  });

  it('a starting chart others took out is away here, and back on the next visit', () => {
    const disk = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => disk.set(k, v), removeItem: (k: string) => disk.delete(k) });
    const kept = () => (JSON.parse(localStorage.getItem('3dheat.chartsBar') ?? '{"off":[]}') as { off: string[] }).off;
    slice('bar').apply({ byClass: false, evil: false });
    expect(useBar.getState().off).toEqual(['bar:byClass']);
    useBar.setState((s) => ({ off: [...s.off, 'bar:overTime'] }));
    expect(kept()).toEqual(['bar:overTime']);
    slice('bar').apply({ byClass: true, overTime: true });
    expect(useBar.getState().off).toEqual([]);
    expect(kept()).toEqual(['bar:overTime']);
  });

  it('groups: sizes held, choices among those there are', () => {
    const g = { label: 'a', filter: 'team == "T"' };
    expect(readGroups({ groups: Array.from({ length: 1000 }, () => g) })).toBeUndefined();
    expect(readGroups({ groups: [{ ...g, filter: 'x'.repeat(5000) }] })).toBeUndefined();
    const r = readGroups({ groups: [{ ...g, evil: 1, source: { column: 'File', values: ['m1', 5] }, areas: ['v', 3] }], region: 'moon', volMode: 'x', split: { column: 'Weapon', top: 1e12 }, dim: { kind: 'column', column: 5 }, ref: 99 })!;
    expect(r).toEqual({ groups: [{ ...g, source: { column: 'File', values: ['m1'] }, areas: ['v'], outside: false }], region: 'all', volMode: 'union', volOff: [], split: { column: 'Weapon', top: 2000 }, dim: null, ref: 0 });
  });

  it('the replay’s display: a choice nobody has here keeps this viewer’s, or the usual one', () => {
    const r = useReplayStore.getState();
    slice('replay').apply({ map: 'moon', buildings: 'gone', labelScale: 900, mapTrail: 1e12, aids: { ...DEFAULT_AIDS, salvos: 'everything', salvoKeep: 5000, engagementRange: 1e15 }, labelRules: { ...r.labelRules, ai: { show: true, fields: Array.from({ length: 5000 }, () => 'a'), priority: 77 } }, labelFields: [1, 2], overlay: { ...r.overlay, colour: 'x' }, geo: { grid: 'x', magnetic: true, glideslope: false } });
    const n = useReplayStore.getState();
    expect([n.map, n.buildings, n.labelScale, n.mapTrail, n.overlay.colour, n.geo.grid]).toEqual([r.map, r.buildings, 3, 3600, r.overlay.colour, 'off']);
    expect(n.aids).toMatchObject({ salvos: DEFAULT_AIDS.salvos, salvoKeep: 10, engagementRange: 500_000 });
    expect([n.labelRules.ai.fields, n.labelRules.ai.priority, n.labelFields]).toEqual([null, r.labelRules.ai.priority, null]);
  });

  it('a filter on people this viewer’s data does not all have keeps their names for the others', () => {
    const f = { by: 'person', values: [useStore.getState().dataset!.personLabels[0], 'someone else'] };
    slice('filters').apply({ filters: [f], hidden: [], positive: [], negative: [], split: { kind: 'teams' } });
    expect(useStore.getState().filters).toEqual([{ kind: 'persons', allowed: [0] }]);
    expect((slice('filters').capture() as { filters: unknown }).filters).toEqual([f]);
    // Nobody of them here: nothing filtered, and still said on.
    slice('filters').apply({ filters: [{ by: 'person', values: ['nobody'] }], hidden: [], positive: [], negative: [], split: { kind: 'teams' } });
    expect(useStore.getState().filters).toEqual([]);
    useStore.getState().setFilters([{ kind: 'teams', allowed: [1] }]);
    expect((slice('filters').capture() as { filters: unknown[] }).filters).toHaveLength(2);
  });
});
