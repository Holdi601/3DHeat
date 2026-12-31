import { describe, expect, it } from 'vitest';
import { battleMode, buildTimeline, modeFromName, ownerLabelsOf, parseObjectives, toWorld, zoneAt, zoneShown } from './objectives';
import { captureMarks, ObjectiveLayerDraw, objectiveSources } from '../render/objectives';
import { fileStem, isOfMatch } from './matches';
import type { Dataset } from '../state/types';

const zone = {
  type: 'capture_zone',
  team: null,
  name: 'A',
  letter: 'A',
  shape: 'sphere',
  position: [100, 10, 200],
  radius: 140,
  ownerAtStart: 0,
};

describe('a zone on the screen', () => {
  const zones = (...letters: string[]) => parseObjectives(letters.map((letter) => ({ ...zone, letter })));
  // The label over the map read `conq_capture_area_03_hardcore` (2026-12-31).
  it('has a letter, never the name of the game\'s files', () => {
    const all = zones('dom_capture_area_02', 'dom_capture_area_01', 'dom_capture_area_03');
    expect(all.map((o) => zoneShown(o.letter, all))).toEqual(['A', 'B', 'C']);
    expect(zoneShown('conq_capture_area_03_hardcore', zones('conq_capture_area_03_hardcore'))).toBe('A');
    // The key its captures are found by stays.
    expect(all[0].letter).toBe('dom_capture_area_01');
  });
  it('keeps the name the game shows', () => {
    const all = zones('A', 'Old Mill', 'B1');
    expect(all.map((o) => zoneShown(o.letter, all)).sort()).toEqual(['A', 'B1', 'Old Mill']);
  });
});

describe('objectives', () => {
  it('reads what a match document lists, by layer', () => {
    const list = parseObjectives([
      {
        type: 'spawn',
        team: 1,
        name: 't1_spawn_01',
        shape: 'points',
        radius: 20,
        points: [
          [1, 2, 3],
          [5, 2, 3],
        ],
        used: 7,
      },
      zone,
      {
        type: 'helipad',
        team: 2,
        name: 'h',
        shape: 'point',
        position: [0, 0, 0],
      },
      {
        type: 'battle_area',
        team: null,
        name: 'b',
        shape: 'box',
        position: [0, 0, 0],
        size: [100, 10, 50],
        heading: 90,
      },
      { type: 'bombing_target', name: 'x' },
    ]);
    expect(list.map((o) => o.layer)).toEqual(['spawns', 'zones', 'airfields', 'areas']);
    expect(list[0].position).toEqual([3, 2, 3]);
    expect(list[0].used).toBe(7);
    expect(list[1].letter).toBe('A');
  });

  it('follows a zone through a capture, and says who took it', () => {
    const rows = [
      { time: 5, event: 'state', zone: 'A', owner: 0, progress: 0 },
      { time: 72, event: 'progress', zone: 'A', owner: NaN, progress: -6 },
      { time: 80, event: 'progress', zone: 'A', owner: NaN, progress: -54 },
      { time: 85, event: 'captured', zone: 'A', owner: 1, progress: -100 },
      { time: 200, event: 'neutralised', zone: 'A', owner: 0, progress: 0 },
    ];
    const tl = buildTimeline('m', rows);
    const a = tl.zones.get('A');
    expect(zoneAt(a, 0, 2)).toEqual({ owner: 2, progress: 0 });
    expect(zoneAt(a, 81)).toEqual({ owner: 0, progress: -54 });
    expect(zoneAt(a, 90)).toEqual({ owner: 1, progress: -100 });
    expect(tl.events).toEqual([
      { time: 85, zone: 'A', team: 1, kind: 'captured' },
      { time: 200, zone: 'A', team: 1, kind: 'neutralised' },
    ]);
  });

  it('puts a point where the rows are, and knows a battle by its mode', () => {
    expect(
      toWorld([1, 2, 3], {
        up: 'y',
        flipX: false,
        flipY: false,
        flipZ: true,
        scale: 1,
      }),
    ).toEqual([1, 2, -3]);
    expect(
      toWorld([1, 2, 3], {
        up: 'z',
        flipX: false,
        flipY: false,
        flipZ: false,
        scale: 2,
      }),
    ).toEqual([2, 6, 4]);
    expect(modeFromName('avg_rheinland_RB_Conq1_2026-11-08_11-55-10_2b315cb7001df05a_server')).toBe('Conq1');
    expect(modeFromName('avg_rheinland_RB_Dom_2026-11-08_12-11-03_x_server.parquet')).toBe('Dom');
    expect(
      battleMode({
        battle: { missionMode: 'Dom', missionModeName: 'Domination' },
      }),
    ).toEqual({ mode: 'Dom', modeName: 'Domination' });
    expect(battleMode({ mission: 'rheinland_Conq2' }).mode).toBe('Conq2');
  });

  it('draws a zone in its owner colour with the capture ring as far as it has come', () => {
    const objectives = parseObjectives([zone]);
    const timeline = buildTimeline('m', [
      { time: 0, event: 'state', zone: 'A', owner: 0, progress: 0 },
      { time: 10, event: 'progress', zone: 'A', owner: NaN, progress: 50 },
    ]);
    const draw = new ObjectiveLayerDraw();
    const layers = {
      zones: true,
      spawns: true,
      airfields: true,
      areas: true,
      bounds: true,
      targets: true,
    };
    const frame = (t: number) =>
      draw.build(
        {
          sources: [{ match: 'm', objectives, timeline, offset: 0 }],
          axes: null,
          layers,
          t,
          teamColor: (n) => (n === 2 ? [0, 0, 1] : [1, 0, 0]),
          ground: null,
          ready: () => true,
          groundKey: null,
          xray: 0.5,
        },
        null,
        0,
      );
    const before = frame(5);
    const verts = draw.zones!.verts;
    expect(draw.labels[0].progress).toBe(0);
    expect(draw.zones!.state[7]).toBe(0);
    frame(20);
    // The disc at the zone's height, made once; the capture only in its state: half way, by team 2.
    expect(draw.zones!.verts).toBe(verts);
    expect(verts[1]).toBeCloseTo(11.2, 3);
    expect(verts[9]).toBeCloseTo(140, 0);
    expect([...draw.zones!.state.subarray(4, 8)]).toEqual([0, 0, 1, 0.5]);
    expect(draw.labels.map((l) => [l.kind, l.text, l.progress])).toEqual([['zone', 'A', 0.5]]);
    expect(frame(5).count).toBe(before.count);
    expect(draw.zones!.state[7]).toBe(0);
  });
});

describe('a match file named otherwise than its match', () => {
  // `<Map>_<Mode>_<Type>_<date>-<id>` since 2026-12-21, while the rows and the match document keep the game's own id.
  const FILE = 'Testmap_Domination_Random-T9_2026-01-02-77001';
  const rows = [
    { time: 0, event: 'progress', zone: 'A', owner: 0, progress: 0 },
    { time: 20, event: 'captured', zone: 'A', owner: 2, progress: 0 },
  ];
  const dataset = (sources: string[]) =>
    ({
      count: 2,
      px: new Float32Array(2),
      py: new Float32Array(2),
      pz: new Float32Array(2),
      time: Float32Array.of(0, 30),
      timeRange: [0, 30],
      epochMs: null,
      timeOrigin: 0,
      sessionId: Uint32Array.of(0, sources.length - 1),
      sessionLabels: sources.length > 1 ? ['77001', '77002'] : ['77001'],
      roleColumns: { session: 'match' },
      axes: null,
      bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 },
      attrs: sources.length > 1 ? [{ name: 'Source file', kind: 'category', data: Uint32Array.of(0, 1), categories: sources }] : [],
    }) as unknown as Dataset;
  const objectives = parseObjectives([zone]);

  it('finds its capture zones over time by the file, and names the side', () => {
    const src = objectiveSources(dataset(['x']), [{ match: '77001', file: FILE, objectives, ownerLabels: { 1: 'ally', 2: 'enemy' } }], { [FILE]: buildTimeline(FILE, rows) }, [], -1);
    expect(src).toHaveLength(1);
    expect(src[0].id).toBe('77001');
    expect(src[0].timeline?.zones.get('A')?.owner[1]).toBe(2);
    expect(captureMarks(dataset(['x']), src).map((c) => [c.t, c.zone, c.side])).toEqual([[20, 'A', 'enemy']]);
  });

  it('of many files, each match is found by the file its rows came from', () => {
    const d = dataset([`${FILE}.3dheat`, 'Other_Domination_Random-T9_2026-01-02-77002.3dheat']);
    // Read on its own (`objectivesLazy.ts`), a battle is known by its file alone.
    const lite = [{ match: FILE, objectives }];
    expect(objectiveSources(d, lite, {}, [], 0).map((x) => [x.match, x.id])).toEqual([[FILE, '77001']]);
    expect(objectiveSources(d, lite, {}, [], 1)).toEqual([]);
  });

  it('knows the names apart', () => {
    expect(fileStem(`C:\\x\\${FILE}.match.json`)).toBe(FILE);
    expect(fileStem(`${FILE}.objectives.parquet`)).toBe(FILE);
    expect(isOfMatch({ id: '77001', file: FILE }, 'abc', FILE)).toBe(true);
    expect(isOfMatch({ id: '77001' }, 'abc', FILE)).toBe(false);
    expect(modeFromName(FILE)).toBe('Domination');
    expect(modeFromName(`${FILE}.3dheat`)).toBe('Domination');
    expect(ownerLabelsOf({ ownerLabels: { 1: 'ally', 2: 'enemy', x: 'no' } })).toEqual({ 1: 'ally', 2: 'enemy' });
    expect(ownerLabelsOf({})).toBeUndefined();
  });
});
