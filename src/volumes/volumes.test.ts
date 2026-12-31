import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parquetReadObjects } from 'hyparquet';
import type { Dataset } from '../state/types';
import {
  compileVolume,
  containsPoint,
  containsRows,
  dragCorner,
  dragHeight,
  pointInPolygon,
  regularPolygon,
  rotateShape,
  selection,
  selects,
  volumeFilter,
  volumesFromJson,
  volumesToJson,
  wholeHeight,
  type Volume,
  type VolumeShape,
} from './volume';
import { GL_VOLUMES, GPU_VOLUMES, gpuVolumeFit, packVolumes, VOL_CFG, volumeWgsl } from './gpu';
import { computeStats, FULL_SCOPE, SELECTION_ID } from './stats';
import { BlobSink, exportTest, selectRows, statsCsv, writeRows } from './export';
import { fitHeights } from './fit';
import { VolumeGestures, rayToVertical, type GestureHost } from './gestures';
import { mapOfData } from '../ui/panels/areaMaps';
import { areaMapKey, useVolumeStore } from './store';

const vol = (shape: VolumeShape, op: 'include' | 'exclude' = 'include', id = Math.random().toString(36)): Volume => ({
  id,
  name: id,
  color: '#ff0000',
  visible: true,
  op,
  shape,
});

const box = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, yaw = 0): VolumeShape => ({
  kind: 'box',
  center: [cx, cy, cz],
  size: [sx, sy, sz],
  yaw,
  pitch: 0,
  roll: 0,
});

/** A small dataset: a 10 x 10 grid of rows on y = 0 and y = 5, two persons, times ascending. */
function grid(): Dataset {
  const n = 200;
  const px = new Float32Array(n);
  const py = new Float32Array(n);
  const pz = new Float32Array(n);
  const time = new Float32Array(n);
  const personId = new Uint32Array(n);
  const teamId = new Uint16Array(n);
  const lifetime = new Float32Array(n);
  const weapon = new Uint32Array(n);
  const speed = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const k = i % 100;
    px[i] = k % 10;
    pz[i] = Math.floor(k / 10);
    py[i] = i < 100 ? 0 : 5;
    time[i] = i;
    personId[i] = i % 2;
    teamId[i] = i % 2;
    lifetime[i] = i < n - 2 ? 2 : -1;
    // Rifles in the low corner, pistols elsewhere.
    weapon[i] = px[i] < 3 && pz[i] < 3 ? 0 : 1;
    speed[i] = px[i];
  }
  return {
    id: 't',
    name: 'test',
    count: n,
    px,
    py,
    pz,
    time,
    epochMs: null,
    lifetime,
    maxLifetimeGap: 2,
    personShared: null,
    yaw: null,
    pitch: null,
    personId,
    teamId,
    personLabels: ['a', 'b'],
    teamLabels: ['red', 'blue'],
    sessionId: null,
    sessionLabels: [],
    sessionRows: null,
    sessionStart: null,
    sessionEnd: null,
    personTeam: new Uint16Array([0, 1]),
    personSlot: new Uint16Array([0, 0]),
    teamSizes: new Uint32Array([1, 1]),
    attrs: [
      { name: 'weapon', kind: 'category', data: weapon, min: 0, max: 1, categories: ['rifle', 'pistol'] },
      { name: 'speed', kind: 'number', data: speed, min: 0, max: 9 },
    ],
    warnings: [],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 9, maxY: 5, maxZ: 9 },
    timeRange: [0, n - 1],
    timeSorted: true,
  };
}

describe('containment', () => {
  it('tests a box, turned and not', () => {
    const v = vol(box(0, 0, 0, 2, 2, 2));
    expect(containsPoint(v, 0.9, 0.9, 0.9)).toBe(true);
    expect(containsPoint(v, 1.1, 0, 0)).toBe(false);
    // Turned 45 degrees: (1.3, 0, 0) is inside the diamond, (0.9, 0, 0.9) is not.
    const t = vol(box(0, 0, 0, 2, 2, 2, Math.PI / 4));
    expect(containsPoint(t, 1.3, 0, 0)).toBe(true);
    expect(containsPoint(t, 0.9, 0, 0.9)).toBe(false);
  });

  it('tests spheres, cylinders and prisms', () => {
    const s = vol({ kind: 'sphere', center: [1, 1, 1], radius: 1 });
    expect(containsPoint(s, 1.5, 1.5, 1.5)).toBe(true);
    expect(containsPoint(s, 1.7, 1.7, 1.7)).toBe(false);
    const c = vol({ kind: 'cylinder', x: 0, z: 0, radius: 2, floor: 0, ceil: 3 });
    expect(containsPoint(c, 1.4, 2.9, 1.4)).toBe(true);
    expect(containsPoint(c, 1.5, 1, 1.5)).toBe(false);
    expect(containsPoint(c, 0, 3.1, 0)).toBe(false);
    // An L-shaped (non-convex) prism.
    const l = vol({ kind: 'prism', points: [[0, 0], [4, 0], [4, 1], [1, 1], [1, 4], [0, 4]], floor: 0, ceil: 2 });
    expect(containsPoint(l, 3, 1, 0.5)).toBe(true);
    expect(containsPoint(l, 3, 1, 3)).toBe(false);
    expect(containsPoint(l, 0.5, 1, 3)).toBe(true);
  });

  it('a regular octagon holds its centre and not its bounding corners', () => {
    const pts = regularPolygon(0, 0, 10, 10, 8, Math.PI / 8);
    const flat = pts.flat();
    expect(pointInPolygon(flat, 0, 0)).toBe(true);
    expect(pointInPolygon(flat, 9.5, 9.5)).toBe(false);
  });

  it('combines include and exclude volumes', () => {
    const a = vol(box(0, 0, 0, 4, 4, 4));
    const hole = vol(box(0, 0, 0, 1, 1, 1), 'exclude');
    const vs = [a, hole];
    expect(selects(vs, 1.5, 0, 0)).toBe(true);
    expect(selects(vs, 0, 0, 0)).toBe(false);
    expect(selects(vs, 3, 0, 0)).toBe(false);
    // Only excludes: everything else is selected.
    expect(selects([hole], 3, 0, 0)).toBe(true);
    const keep = volumeFilter(vs, 'outside')!;
    expect(keep(0, 0, 0)).toBe(true);
    expect(keep(1.5, 0, 0)).toBe(false);
    expect(volumeFilter(vs, 'off')).toBeNull();
    expect(volumeFilter([{ ...a, visible: false }], 'inside')).toBeNull();
  });

  it('marks rows in bulk the same as point by point', () => {
    const d = grid();
    const v = vol(box(2, 0, 2, 3, 1, 3));
    const mask = containsRows(compileVolume(v), d.px, d.py, d.pz);
    for (let i = 0; i < d.count; i++) expect(mask[i]).toBe(containsPoint(v, d.px[i], d.py[i], d.pz[i]) ? 1 : 0);
    const sel = containsRows(selection([v]), d.px, d.py, d.pz);
    expect(Array.from(sel)).toEqual(Array.from(mask));
  });

  it('edits shapes with handles', () => {
    const b = box(0, 1, 0, 2, 2, 2) as Extract<VolumeShape, { kind: 'box' }>;
    // Corner 2 (+x, +z) dragged out to (3, 3): the opposite corner (-1, -1) stays.
    const d = dragCorner(b, 2, 3, 3) as typeof b;
    expect(d.size[0]).toBeCloseTo(4);
    expect(d.center[0]).toBeCloseTo(1);
    expect(d.center[2]).toBeCloseTo(1);
    const h = dragHeight(b, 'top', 10) as typeof b;
    expect(h.center[1] - h.size[1] / 2).toBeCloseTo(0);
    expect(h.center[1] + h.size[1] / 2).toBeCloseTo(10);
    // Turning a box's outline as a polygon agrees with turning its yaw.
    const r = rotateShape(b, Math.PI / 2) as typeof b;
    expect(r.yaw).toBeCloseTo(Math.PI / 2);
  });

  it('round-trips through JSON with fresh ids and rejects junk', () => {
    const vs = [vol(box(1, 2, 3, 4, 5, 6)), vol({ kind: 'sphere', center: [0, 0, 0], radius: 2 }, 'exclude')];
    const back = volumesFromJson(volumesToJson(vs));
    expect(back.map((v) => v.shape)).toEqual(vs.map((v) => v.shape));
    expect(back[1].op).toBe('exclude');
    expect(back[0].id).not.toBe(vs[0].id);
    expect(volumesFromJson('[{"shape":{"kind":"box"}}]')).toEqual([]);
    expect(() => volumesFromJson('{"x":1}')).toThrow();
  });
});

describe('gpu packing', () => {
  it('packs the filter and drops what does not fit', () => {
    expect(packVolumes([vol(box(0, 0, 0, 1, 1, 1))], 'off', GL_VOLUMES)).toBeNull();
    const many = Array.from({ length: GL_VOLUMES.volumes + 2 }, () => vol(box(0, 0, 0, 1, 1, 1)));
    const p = packVolumes(many, 'inside', GL_VOLUMES)!;
    expect(p.count).toBe(GL_VOLUMES.volumes);
    expect(p.dropped.length).toBe(2);
    expect(p.block[VOL_CFG]).toBe(1);
    expect(p.block[GL_VOLUMES.info]).toBe(1);
    const q = packVolumes([vol(box(0, 0, 0, 1, 1, 1), 'exclude')], 'outside', GL_VOLUMES)!;
    expect(q.block[VOL_CFG]).toBe(2);
    expect(q.block[VOL_CFG + 2]).toBe(0);
    expect(q.block[GL_VOLUMES.info + 1]).toBe(-1);
  });

  it('WebGPU and the app test hundreds of volumes where WebGL2 tests eight', () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      vol({ kind: 'prism', points: Array.from({ length: 20 }, (_, k) => [i + Math.cos(k), Math.sin(k)] as [number, number]), floor: 0, ceil: 4 }),
    );
    expect(gpuVolumeFit(many, GL_VOLUMES).fit.length).toBeLessThanOrEqual(8);
    const p = packVolumes(many, 'inside', GPU_VOLUMES)!;
    expect(p.count).toBe(200);
    expect(p.dropped).toEqual([]);
    // The last one's outline is where its info says.
    const start = p.block[GPU_VOLUMES.info + 199 * 4 + 2];
    expect(p.block[GPU_VOLUMES.info + 199 * 4 + 3]).toBe(20);
    expect(p.block[GPU_VOLUMES.poly + start * 2]).toBeCloseTo(200, 4);
    // One uniform block: 64 KiB is what every device has.
    expect(GPU_VOLUMES.floats * 4).toBeLessThanOrEqual(65_536);
    // The cost is by the volumes there are.
    expect(volumeWgsl(0)).toContain('i < count');
  });
});

describe('statistics', () => {
  it('counts rows, shares, people, dwell and columns inside', () => {
    const d = grid();
    // x and z in [0, 2], low layer only: 9 cells of the 100, once (y = 0).
    const v = vol(box(1, 0, 1, 2.2, 1, 2.2), 'include', 'corner');
    const r = computeStats(d, [v]);
    const s = r.volumes[0];
    expect(s.rowsAll).toBe(9);
    expect(s.rows).toBe(9);
    expect(s.shareAll).toBeCloseTo(9 / 200);
    expect(s.persons).toBe(2);
    expect(s.teams).toBe(2);
    expect(s.dwell).toBeCloseTo(18);
    const weapon = s.columns.find((c) => c.name === 'weapon')!;
    expect(weapon.kind).toBe('category');
    if (weapon.kind === 'category') {
      expect(weapon.top[0].label).toBe('rifle');
      expect(weapon.top[0].share).toBe(1);
      // Rifles are 9 of 100 of all rows: inside they are all, an 11x lift.
      expect(weapon.top[0].lift).toBeCloseTo(100 / 9);
    }
    const speed = s.columns.find((c) => c.name === 'speed')!;
    if (speed.kind === 'number') {
      expect(speed.min).toBe(0);
      expect(speed.max).toBe(2);
      expect(speed.mean).toBeCloseTo(1);
      expect(speed.overallMean).toBeCloseTo(4.5);
    }
    expect(s.peakDensity).toBeGreaterThan(0);
  });

  it('respects the scope and adds the combination', () => {
    const d = grid();
    const a = vol(box(4.5, 2.5, 4.5, 10, 6, 10), 'include', 'all');
    const hole = vol(box(1, 2.5, 1, 2.2, 6, 2.2), 'exclude', 'hole');
    const r = computeStats(d, [a, hole], { ...FULL_SCOPE, timeLo: 0, timeHi: 99 });
    expect(r.shownRows).toBe(100);
    const all = r.volumes.find((s) => s.id === 'all')!;
    expect(all.rowsAll).toBe(200);
    expect(all.rows).toBe(100);
    expect(all.shareShown).toBe(1);
    const combo = r.volumes.find((s) => s.id === SELECTION_ID)!;
    expect(combo.rows).toBe(91);
  });

  it('counts entries and exits along each track', () => {
    const d = grid();
    // A strip x <= 4.5 at y = 0: each person's samples cross in and out of it along each row of the grid.
    const v = vol(box(2, 0, 4.5, 5, 1, 10));
    const s = computeStats(d, [v]).volumes[0];
    expect(s.entries).toBeGreaterThan(0);
    expect(s.exits).toBeGreaterThan(0);
  });

  it('says how often the side of the players inside won, a round each, pulled toward the overall rate', () => {
    const d = grid();
    // Ten rounds, a row of the grid each, at both heights.
    const n = d.count;
    const won = new Float32Array(n);
    const round = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      round[i] = 1 + Math.floor((i % 100) / 10);
      // Round r is won by person 0's side where r is odd, by person 1's where even.
      won[i] = d.personId![i] === (round[i] % 2 === 1 ? 0 : 1) ? 1 : 0;
    }
    d.attrs.push({ name: 'won', kind: 'number', data: won, min: 0, max: 1 }, { name: 'round', kind: 'number', data: round, min: 1, max: 10 });
    // The rows of rounds 1 to 3 (z 0 to 2), both heights.
    const s = computeStats(d, [vol(box(4.5, 2.5, 1, 10, 6, 2.9))]).volumes[0];
    // Two persons in three rounds: six round instances, three of them won.
    expect(s.win).not.toBeNull();
    expect([s.win!.played, s.win!.won]).toEqual([6, 3]);
    expect(s.win!.overall).toBeCloseTo(0.5);
    expect(s.win!.overallPlayed).toBe(20);
    expect(s.win!.shrunk).toBeCloseTo(0.5);
    // Only person a: the rounds a's side won are 1 and 3.
    const a = computeStats(d, [vol(box(4.5, 2.5, 1, 10, 6, 2.9))], { ...FULL_SCOPE, filters: [{ column: 'won', kind: 'range', min: 1, max: 1, mask: null, key: 'w' }] }).volumes[0];
    expect(a.win!.rate).toBe(1);
    expect(grid().attrs.length).toBe(2);
    expect(computeStats(grid(), [vol(box(4.5, 2.5, 1, 10, 6, 2.9))]).volumes[0].win).toBeNull();
  });

  it('writes the statistics as CSV', () => {
    const d = grid();
    const csv = statsCsv(computeStats(d, [vol(box(1, 0, 1, 2.2, 1, 2.2), 'include', 'c')]));
    expect(csv).toContain('c,summary,rows_all,9');
    expect(csv).toContain('c,weapon,rifle,9,1');
  });
});

describe('export', () => {
  it('selects the rows inside, with and without the scope', async () => {
    const d = grid();
    const v = vol(box(1, 2.5, 1, 2.2, 6, 2.2));
    expect((await selectRows(d, exportTest([v], null), null)).length).toBe(18);
    expect((await selectRows(d, exportTest([v], v.id), { ...FULL_SCOPE, timeLo: 100, timeHi: 300 })).length).toBe(9);
  });

  it('writes CSV with every column and the volume', async () => {
    const d = grid();
    const v = { ...vol(box(1, 0, 1, 2.2, 1, 2.2)), name: 'spawn' };
    const rows = await selectRows(d, exportTest([v], null), null);
    const sink = new BlobSink();
    await writeRows(d, rows, [v], 'csv', sink);
    const text = await sink.blob('text/csv').text();
    const lines = text.trim().split('\n');
    expect(lines[0]).toBe('time,x,y,z,person,team,weapon,speed,volume');
    expect(lines.length).toBe(10);
    expect(lines[1]).toBe('0,0,0,0,a,red,rifle,0,spawn');
  });

  it('writes Parquet that reads back', async () => {
    const d = grid();
    const v = vol(box(1, 0, 1, 2.2, 1, 2.2));
    const rows = await selectRows(d, exportTest([v], null), null);
    const sink = new BlobSink();
    await writeRows(d, rows, [v], 'parquet', sink);
    const buf = await sink.blob('application/octet-stream').arrayBuffer();
    const objs = (await parquetReadObjects({ file: buf })) as Record<string, unknown>[];
    expect(objs.length).toBe(9);
    expect(objs[0].weapon).toBe('rifle');
    expect(objs[3].z).toBe(1);
  });
});

describe('drawing', () => {
  beforeEach(() => {
    useVolumeStore.setState({ volumes: [], selected: null, drawing: null, past: [], future: [] });
  });

  /** A top-down host: one pixel is one world unit, the ground at y = 0. */
  const host = (d: Dataset | null): GestureHost => ({
    ground: (sx, sy) => [sx, 0, sy],
    plane: (sx, sy, y) => [sx, y, sy],
    toScreen: (p) => [p[0], p[2]],
    dataset: () => d,
  });

  it('draws a box with one drag and fits its height to the data', () => {
    const d = grid();
    const g = new VolumeGestures(host(d));
    useVolumeStore.getState().startDraw('box');
    expect(g.down(0, 0, { shift: false, alt: false })).toBe(true);
    g.move(4, 3, { shift: false, alt: false });
    g.up(4, 3, { shift: false, alt: false });
    const st = useVolumeStore.getState();
    expect(st.volumes.length).toBe(1);
    expect(st.drawing).toBeNull();
    const s = st.volumes[0].shape;
    expect(s.kind).toBe('box');
    if (s.kind === 'box') {
      expect(s.size[0]).toBeCloseTo(4);
      expect(s.size[2]).toBeCloseTo(3);
      // The data over it reaches y = 5: the box covers it.
      expect(s.center[1] + s.size[1] / 2).toBeGreaterThan(5);
    }
  });

  it('moves the selected volume by its body, undoes and deletes', () => {
    const g = new VolumeGestures(host(null));
    const v = useVolumeStore.getState().add(box(5, 1, 5, 4, 2, 4));
    expect(useVolumeStore.getState().selected).toBe(v.id);
    expect(g.down(5, 5, { shift: false, alt: false })).toBe(true);
    g.move(15, 5, { shift: false, alt: false });
    g.up(15, 5, { shift: false, alt: false });
    const moved = useVolumeStore.getState().volumes[0].shape;
    expect(moved.kind === 'box' && moved.center[0]).toBeCloseTo(15);
    g.key({ code: 'KeyZ', key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false });
    const back = useVolumeStore.getState().volumes[0].shape;
    expect(back.kind === 'box' && back.center[0]).toBeCloseTo(5);
    g.key({ code: 'Delete', key: 'Delete', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false });
    expect(useVolumeStore.getState().volumes.length).toBe(0);
  });

  it('alt-drag moves a copy; a press off the volume is the camera', () => {
    const g = new VolumeGestures(host(null));
    useVolumeStore.getState().add(box(5, 1, 5, 4, 2, 4));
    expect(g.down(50, 50, { shift: false, alt: false })).toBe(false);
    g.down(5, 5, { shift: false, alt: true });
    g.move(20, 5, { shift: false, alt: true });
    g.up(20, 5, { shift: false, alt: true });
    expect(useVolumeStore.getState().volumes.length).toBe(2);
  });

  it('Alt without a drag leaves no unseen copy, and one undo takes a dragged copy away', () => {
    const g = new VolumeGestures(host(null));
    const v = useVolumeStore.getState().add(box(5, 1, 5, 4, 2, 4));
    g.down(5, 5, { shift: false, alt: true });
    g.up(5, 5, { shift: false, alt: true });
    expect(useVolumeStore.getState().volumes.map((x) => x.id)).toEqual([v.id]);
    expect(useVolumeStore.getState().selected).toBe(v.id);
    g.down(5, 5, { shift: false, alt: true });
    g.move(20, 5, { shift: false, alt: true });
    g.up(20, 5, { shift: false, alt: true });
    useVolumeStore.getState().undo();
    expect(useVolumeStore.getState().volumes.map((x) => x.id)).toEqual([v.id]);
  });

  it('Esc in a drag leaves everything as it was: the shape, no new corner, the undo and redo steps', () => {
    const esc = { code: 'Escape', key: 'Escape', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
    const g = new VolumeGestures(host(null));
    square();
    const steps = useVolumeStore.getState().past.length;
    g.down(50, 1, mods);
    g.move(50, -30, mods);
    expect(g.key(esc)).toBe(true);
    expect(corners().length).toBe(4);
    expect(useVolumeStore.getState().past.length).toBe(steps);
    // A mere press on it keeps what could be done again.
    g.down(50, 50, mods);
    g.move(60, 50, mods);
    g.up(60, 50, mods);
    useVolumeStore.getState().undo();
    g.down(50, 50, mods);
    g.up(50, 50, mods);
    useVolumeStore.getState().redo();
    expect(corners()[0]).toEqual([10, 0]);
  });

  it('clicks out a polygon and closes it on the first point', () => {
    const g = new VolumeGestures(host(null));
    useVolumeStore.getState().startDraw('polygon');
    for (const [x, y] of [[0, 0], [100, 0], [100, 100], [0, 100]]) g.down(x, y, { shift: false, alt: false });
    g.down(1, 1, { shift: false, alt: false });
    const v = useVolumeStore.getState().volumes;
    expect(v.length).toBe(1);
    expect(v[0].shape.kind === 'prism' && v[0].shape.points.length).toBe(4);
  });

  const mods = { shift: false, alt: false };
  const square = () => useVolumeStore.getState().add({ kind: 'prism', points: [[0, 0], [100, 0], [100, 100], [0, 100]], floor: 0, ceil: 5 });
  const corners = () => {
    const s = useVolumeStore.getState().volumes[0].shape;
    return s.kind === 'prism' ? s.points : [];
  };

  it('a press on an edge puts a corner there, dragged where it is wanted; one undo takes it back', () => {
    const g = new VolumeGestures(host(null));
    square();
    expect(g.down(50, 1, mods)).toBe(true);
    g.move(50, -30, mods);
    g.up(50, -30, mods);
    expect(corners()).toEqual([[0, 0], [50, -30], [100, 0], [100, 100], [0, 100]]);
    useVolumeStore.getState().undo();
    expect(corners().length).toBe(4);
    // Pressed without a drag it stays on the edge, and is one step of the history too.
    g.down(99, 40, mods);
    g.up(99, 40, mods);
    expect(corners()[2]).toEqual([100, 40]);
    useVolumeStore.getState().undo();
    expect(corners().length).toBe(4);
    // Inside is still the body, a corner still the corner.
    g.down(50, 50, mods);
    g.move(60, 50, mods);
    g.up(60, 50, mods);
    expect(corners()[0]).toEqual([10, 0]);
    expect(corners().length).toBe(4);
  });

  it('Delete over a corner takes that corner, never below three; elsewhere the whole area', () => {
    const g = new VolumeGestures(host(null));
    const del = { code: 'Delete', key: 'Delete', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
    square();
    g.move(100, 100, mods);
    g.key(del);
    expect(corners()).toEqual([[0, 0], [100, 0], [0, 100]]);
    g.move(300, 300, mods);
    g.key(del);
    expect(useVolumeStore.getState().volumes.length).toBe(0);
  });

  it('the bar closes a shape and takes a corner back', () => {
    const g = new VolumeGestures(host(null));
    useVolumeStore.getState().startDraw('polygon');
    for (const [x, y] of [[0, 0], [100, 0], [100, 100], [30, 200]]) g.down(x, y, mods);
    g.backOne();
    g.close();
    expect(corners()).toEqual([[0, 0], [100, 0], [100, 100]]);
  });

  it('whole height reaches past everything in the data', () => {
    const [lo, hi] = wholeHeight({ minY: -3, maxY: 40 }, 0, 5);
    expect(lo).toBeLessThan(-3);
    expect(hi).toBeGreaterThan(40);
    expect(wholeHeight(null, 0, 5)[1]).toBeGreaterThan(5);
  });

  it('areas belong to the map: the next match there has them, another map has not', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    vi.useFakeTimers();
    try {
      const st = () => useVolumeStore.getState();
      const ridge = areaMapKey('some game', 'Ridge');
      st().loadFor('match 1');
      const before = square();
      vi.runAllTimers();
      // The map is known a moment after the data: what is there already becomes the map's.
      st().forMap(ridge);
      // Undone over that moment: the map's stay.
      kept.set('3dheat.areas.map.some game|dell', JSON.stringify({ volumes: [{ ...before, id: 'dell' }] }));
      st().loadFor('match 0');
      square();
      st().forMap(areaMapKey('some game', 'Dell'));
      st().undo();
      expect(st().volumes.map((v) => v.id)).toEqual(['dell']);
      vi.runAllTimers();
      st().loadFor('match 1');
      st().forMap(ridge);
      const second = st().add(box(5, 1, 5, 4, 2, 4));
      vi.runAllTimers();
      st().loadFor('match 2');
      expect(st().volumes).toEqual([]);
      st().forMap(areaMapKey('Some Game', ' ridge '));
      expect(st().volumes.map((v) => v.id)).toEqual([before.id, second.id]);
      st().remove(before.id);
      vi.runAllTimers();
      st().loadFor('match 3');
      st().forMap(areaMapKey('some game', 'Ford'));
      expect(st().volumes).toEqual([]);
      // Back on the first data: what was taken away on the second is gone here too.
      st().loadFor('match 1');
      st().forMap(ridge);
      expect(st().volumes.map((v) => v.id)).toEqual([second.id]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      useVolumeStore.setState({ datasetKey: null, mapKey: null, volumes: [], selected: null, past: [], future: [] });
    }
  });

  it('data that says no map never takes the map of the data before it', () => {
    const wanted = { game: 'g', map: 'Ridge' };
    const first = mapOfData(wanted, false, 'a', null);
    expect(first).toEqual({ wanted, data: 'a' });
    expect(mapOfData(wanted, true, 'a', null)).toBeNull();
    expect(mapOfData(wanted, false, 'a', first)).not.toBeNull();
    expect(mapOfData(wanted, false, 'b', first)).toBeNull();
    expect(mapOfData({ ...wanted }, false, 'b', first)).not.toBeNull();
    expect(mapOfData({ game: 'g', map: null }, false, 'b', first)).toBeNull();
  });

  it('finds the height under a ray on a vertical line', () => {
    // From (0, 10, -10) looking along +z: the line through (0, 0) is met at height 10.
    expect(rayToVertical([0, 10, -10], [0, 0, 1], 0, 0)).toBeCloseTo(10);
  });

  it('stands a volume over empty ground on the ground', () => {
    const s = fitHeights(null, box(0, 0, 0, 4, 1, 4), 2);
    expect(s.kind === 'box' && s.center[1] - s.size[1] / 2).toBeCloseTo(2);
  });
});
