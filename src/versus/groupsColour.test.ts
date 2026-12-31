// More than two groups on the map at once, each in its own colour (no. 26 / R3-7).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CANON } from '../data/canonical';
import { modeBlockedReason } from '../data/validate';
import { buildSplitTable, frameSignTables, secondTable, splitSideCounts } from '../render/filterTables';
import { groupCss, groupPaletteId, setTeamPaletteId, teamHueCount, teamPaletteId, TEAM_PALETTES } from '../render/colors';
import { rowSign } from '../render/pick';
import { HEAT_WGSL } from '../render/webgpu/shaders';
import type { Dataset, SplitRule } from '../state/types';
import type { Volume } from '../volumes/volume';
import { groupsRecipe, groupsSplit, isEachSplit, keepPair, MAX_EACH, pairName, pairOf, pairRecipe, readPairRecipe } from './pair';
import { pairSync } from './pairRun';
import type { GroupSetup } from './run';

/** `n` rows on a 100 x 100 map: x walks along, every third row a kill. */
function data(n: number): Dataset {
  const px = Float32Array.from({ length: n }, (_, i) => (i * 37) % 100);
  const pz = Float32Array.from({ length: n }, (_, i) => (i * 53) % 100);
  const e = Uint32Array.from({ length: n }, (_, i) => (i % 3 === 0 ? 0 : 1));
  return {
    id: 'g',
    name: 'groups',
    count: n,
    px,
    py: new Float32Array(n),
    pz,
    time: Float32Array.from({ length: n }, (_, i) => i),
    epochMs: null,
    lifetime: new Float32Array(n).fill(1),
    maxLifetimeGap: 1,
    personShared: null,
    yaw: null,
    pitch: null,
    personId: new Uint32Array(n),
    teamId: new Uint16Array(n),
    personLabels: ['a'],
    teamLabels: [],
    sessionId: new Uint32Array(n),
    sessionLabels: ['m'],
    sessionRows: new Uint32Array([n]),
    sessionStart: new Float32Array([0]),
    sessionEnd: new Float32Array([n - 1]),
    personTeam: null,
    personSlot: null,
    teamSizes: new Uint32Array(0),
    attrs: [{ name: CANON.event, kind: 'category', data: e, min: 0, max: 1, categories: ['kill', 'death'] }],
    warnings: [],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 100, maxY: 1, maxZ: 100 },
    timeRange: [0, n],
    timeSorted: true,
  } as unknown as Dataset;
}

const area = (id: string, x0: number, x1: number): Volume => ({
  id,
  name: id,
  color: '#3987e5',
  visible: true,
  op: 'include',
  shape: {
    kind: 'prism',
    points: [
      [x0, -1],
      [x1, -1],
      [x1, 101],
      [x0, 101],
    ],
    floor: -1,
    ceil: 1,
  },
});
const west = area('west', 0, 30);
const middle = area('middle', 20, 60);
const east = area('east', 70, 101);
const groups: GroupSetup[] = [
  { label: 'West', filter: '', areas: ['west'] },
  { label: 'Middle kills', filter: 'event == "kill"', areas: ['middle'] },
  { label: 'East', filter: '', areas: ['east'] },
  { label: 'Deaths', filter: 'event == "death"' },
];

describe('groups each in their colour: the data', () => {
  const ds = data(9000);
  const recipe = groupsRecipe(groups, [west, middle, east]);

  it('a row is its first group + 1, 0 in none; a row in several counts to the first, and how many is said', () => {
    const tally = { multi: 0 };
    const codes = pairSync(ds, recipe.groups, recipe.areas, 1000, tally, true);
    // Each group alone, the plain way: a pair of the group with itself marks its rows.
    const alone = recipe.groups.map((g) => pairSync(ds, [g, g], recipe.areas));
    let multi = 0;
    for (let i = 0; i < ds.count; i++) {
      const ins = alone.map((c) => c[i] !== 0);
      expect(codes[i]).toBe(ins.indexOf(true) + 1);
      if (ins.filter(Boolean).length > 1) multi++;
    }
    expect(tally.multi).toBe(multi);
    expect(multi).toBeGreaterThan(0);
    // The same in any chunking.
    expect(pairSync(ds, recipe.groups, recipe.areas, 333, undefined, true)).toEqual(codes);
    const kept = keepPair(ds, groupsSplit(recipe).column, codes, { groups: 4, multi });
    expect(kept.rows!.reduce((a, b) => a + b, 0)).toBe(codes.filter((c) => c > 0).length);
    expect(kept.multi).toBe(multi);
    expect(pairOf(ds, groupsSplit(recipe).column)).toBe(kept);
  });

  it('has a column of its own: never the two-group difference of the same groups', () => {
    const two = groupsRecipe(groups.slice(0, 2), [west, middle]);
    expect(pairName(two)).not.toBe(pairName(pairRecipe(groups[0], groups[1], [west, middle])));
    expect(isEachSplit(groupsSplit(two))).toBe(true);
    expect(isEachSplit({ kind: 'categories', pair: pairRecipe(groups[0], groups[1], []) })).toBe(false);
  });

  it('goes through a saved view or a session as it is, and refuses what no map can draw', () => {
    const back = readPairRecipe(JSON.parse(JSON.stringify(recipe)));
    expect(back?.each).toBe(true);
    expect(back && pairName(back)).toBe(pairName(recipe));
    expect(readPairRecipe({ groups: Array.from({ length: MAX_EACH + 1 }, () => ({ label: 'x', filter: '' })), areas: [], each: true })).toBeNull();
    expect(readPairRecipe({ groups: [groups[0], groups[1], groups[2]], areas: [] })).toBeNull();
  });
});

describe('groups each in their colour: what the renderers are told', () => {
  const ds = data(3000);
  const recipe = groupsRecipe(groups, [west, middle, east]);
  const split = groupsSplit(recipe, [2]) as SplitRule;
  keepPair(ds, (split as { column: string }).column, pairSync(ds, recipe.groups, recipe.areas, 1000, undefined, true), { groups: 4, multi: 0 });

  it('split mode 3: one entry per group, 0 (in no group) and the hidden ones not drawn', () => {
    const t = buildSplitTable(ds, split);
    expect(t.mode).toBe(3);
    expect(Array.from(t.sign!)).toEqual([0, 1, 1, 0, 1]);
    // Only the team heat draws it; the difference never takes a split of many groups as two sides.
    expect(frameSignTables(ds, 'heat-teams', [], [], {}, [], split, { group: null, split: null }).split.mode).toBe(3);
    expect(frameSignTables(ds, 'heat-simple', [], [], {}, [], split, { group: null, split: null }).split.mode).toBe(0);
  });

  it('the CPU side counts and picks as the shader draws', () => {
    const t = buildSplitTable(ds, split);
    const col = pairOf(ds, (split as { column: string }).column)!.codes;
    const d = { useSign: true, teamSign: null, splitMode: 3, splitSign: t.sign, splitPositive: [0, 0], splitNegative: [0, 0] } as never;
    let drawn = 0;
    for (let i = 0; i < ds.count; i++) {
      const s = rowSign(ds, i, d, col);
      expect(s).toBe(col[i] > 0 && col[i] !== 3 ? 1 : 0);
      if (s) drawn++;
    }
    expect(drawn).toBeGreaterThan(0);
    expect(typeof splitSideCounts).toBe('function');
  });

  it('every heat shader colours by the group in mode 3: WebGPU, WebGL2 and the desktop copies', () => {
    expect(HEAT_WGSL).toMatch(/splitMode == 3u/);
    expect(HEAT_WGSL).toMatch(/hueId = gi - 1u/);
    expect(HEAT_WGSL).not.toMatch(/TEAM_PAL_START\[palette\] \+ team %/);
    const gl = readFileSync(new URL('../render/webgl2/shaders.ts', import.meta.url), 'utf8');
    expect(gl).toMatch(/uSplitMode == 3/);
    expect(gl).toMatch(/hueId = uint\(gi - 1\)/);
    for (const f of ['heat_splat', 'heat_bin', 'heat_list', 'heat_line', 'world_bin', 'world_lines', 'world_stamp']) {
      const w = readFileSync(new URL(`../../native/crates/viewport/wgsl/${f}.wgsl`, import.meta.url), 'utf8');
      expect(w, f).toMatch(/splitMode == 3u/);
    }
    // Each renderer sends the groups' table in mode 3 as in mode 1 (`secondTable`: the teams' slots in mode 0).
    for (const f of ['webgpu/renderer.ts', 'webgl2/renderer.ts', 'native/nativeRenderer.ts']) {
      expect(readFileSync(new URL(`../render/${f}`, import.meta.url), 'utf8'), f).toMatch(/secondTable\((params|p)\)/);
    }
    const table = Int8Array.of(0, 1);
    const sent = (splitMode: number, teamColors = false) => secondTable({ splitMode, splitSign: table, heat: { teamColors } });
    expect([sent(1), sent(3), sent(0, true)]).toEqual([table, table, table]);
    expect([sent(0), sent(2), sent(2, true)]).toEqual([null, null, null]);
  });

  it('the engine draws them in the groups\' palette, from the rows, none of them "unassigned"', () => {
    const eng = readFileSync(new URL('../render/engine.ts', import.meta.url), 'utf8');
    expect(eng).toMatch(/const byGroup = heatMode === 'heat-teams' && split\.mode === 3/);
    expect(eng).toMatch(/teamNeutral: byGroup \? -1/);
    expect(eng).toMatch(/teamPalette: teamPaletteIndex\(groupPaletteId\(\)\)/);
    expect(eng).toMatch(/this\.heatTileSource && !raceTab && !byGroup/);
  });
});

describe('groups each in their colour: colours and words', () => {
  it('colours a colour-blind viewer can tell apart: the strong palettes, never the soft circle', () => {
    const was = teamPaletteId();
    try {
      setTeamPaletteId('soft');
      expect(groupPaletteId()).toBe('strong');
      setTeamPaletteId('strongAlt');
      expect(groupPaletteId()).toBe('strongAlt');
      setTeamPaletteId('soft');
      const n = TEAM_PALETTES.strong.length;
      const css = Array.from({ length: n }, (_, i) => groupCss(i, n));
      expect(new Set(css).size).toBe(n);
      // Past the palette's length the even hue circle, as many hues as can be told apart (`teamHueCount`); the bar names each group.
      expect(new Set(Array.from({ length: 40 }, (_, i) => groupCss(i, 40))).size).toBe(teamHueCount(40));
    } finally {
      setTeamPaletteId(was);
    }
  });

  it('data without teams can still show its groups each in a colour', () => {
    const cap = { canRender: true, canGroup: false, canDifference: false, canTracks: true, canTimeline: true } as never;
    expect(modeBlockedReason('heat-teams', cap)).not.toBeNull();
    expect(modeBlockedReason('heat-teams', cap, true)).toBeNull();
  });
});
