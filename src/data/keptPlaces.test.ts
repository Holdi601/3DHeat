import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Dataset } from '../state/types';
import type { ViewState } from '../state/savedViews';
import type { Plan, PlanFigure } from '../tactics/plan';
import type { Sign } from '../volumes/signs/sign';
import type { Volume, VolumeShape } from '../volumes/volume';

const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});

const { FRAME_MARK } = await import('./frames');
const { turnedBookmark, turnedDocs, turnedPath, turnedPlan, turnedShape, turnedSigns, turnedView } = await import('./keptPlaces');
const { containsPoint } = await import('../volumes/volume');
const { signAnchor } = await import('../volumes/signs/sign');
const { datasetKey, mirroredKey, useVolumeStore } = await import('../volumes/store');
const { useSignStore } = await import('../volumes/signs/store');
const { dataKey, dataKeyMirrored } = await import('../notes/anchors');
const { emptyPlan, readPlan } = await import('../tactics/plan');
const { useStore } = await import('../state/store');
const { useMarks } = await import('../session/marks');
const { useNotes } = await import('../notes/store');
const { startSceneFrame, sceneTurned } = await import('../state/sceneFrame');
const { readSessionJson, rightSession } = await import('../session/sessionFile');
const { parseBookmarks } = await import('../ui/replay/bookmarks');

const forward = (yaw: number) => [Math.sin(yaw), -Math.cos(yaw)];
const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));
const volume = (shape: VolumeShape, id = 'v'): Volume => ({ id, name: id, color: '#ffffff', visible: true, op: 'include', shape });
const sign = (volumeId: string, more: Partial<Sign> = {}): Sign =>
  ({ id: `s-${volumeId}`, volumeId, title: '', spec: { type: 'bar' }, mode: 'fixed', px: [0, 0], offset: [1, 2, 0.5], yaw: 0.3, scale: 1, collapsed: false, upToNow: false, table: false, ...more }) as unknown as Sign;

const SHAPES: VolumeShape[] = [
  { kind: 'box', center: [3, 2, 7], size: [2, 1, 5], yaw: 0.4, pitch: 0.3, roll: -0.2 },
  { kind: 'prism', points: [[0, 1], [4, 1], [4, 6], [2, 3]], floor: 0, ceil: 3 },
  { kind: 'sphere', center: [1, 1, -4], radius: 2 },
  { kind: 'cylinder', x: 2, z: 5, radius: 1.5, floor: 0, ceil: 2 },
];

/** Six rows of two players on one map, as a table is loaded: `z` 1 as it is now, -1 as it was drawn in mirror image. */
function data(z: 1 | -1, turned: boolean): Dataset {
  const pz = Float32Array.from([1, 2, 3, 4, 5, 0].map((v) => 0 + v * z));
  return {
    name: 'round',
    count: 6,
    px: Float32Array.from([0, 1, 2, 3, 4, 5]),
    py: new Float32Array(6),
    pz,
    bounds: { minX: 0, minY: 0, minZ: z > 0 ? 0 : -5, maxX: 5, maxY: 0, maxZ: z > 0 ? 5 : 0 },
    time: Float32Array.from([0, 1, 2, 3, 4, 5]),
    timeRange: [0, 5],
    personId: Uint32Array.from([0, 1, 0, 1, 0, 1]),
    personLabels: ['A', 'B'],
    teamLabels: [],
    sessionLabels: ['1'],
    attrs: [],
    axes: { up: 'z', flipX: false, flipY: turned, flipZ: false, scale: 1, ...(turned ? { game: 'r6' } : {}) },
  } as unknown as Dataset;
}

beforeEach(() => {
  useStore.setState({ dataset: null, level: null });
  kept.clear();
});

describe('what was kept in a world in mirror image', () => {
  it('volumes hold the same places, and their boards hang where they hung', () => {
    for (const s of SHAPES) {
      const t = turnedShape(s);
      let held = 0;
      for (let x = -3; x < 7; x += 0.7)
        for (let y = -1; y < 4; y += 0.6)
          for (let z = -8; z < 12; z += 0.7) {
            const was = containsPoint(volume(s), x, y, z);
            if (was) held++;
            expect(containsPoint(volume(t), x, y, 0 - z)).toBe(was);
          }
      expect(held).toBeGreaterThan(5);
      const [v, w] = [volume(s), volume(t)];
      const [a, b] = [sign('v'), turnedSigns([sign('v')], [w])[0]];
      const at = (vol: Volume, g: Sign) => signAnchor(vol).map((c, i) => c + g.offset[i]);
      const [p, q] = [at(v, a), at(w, b)];
      near(q, [p[0], p[1], 0 - p[2]]);
      near([Math.sin(b.yaw), Math.cos(b.yaw)], [Math.sin(a.yaw), -Math.cos(a.yaw)]);
      // Turned twice is as it was.
      const back = turnedShape(t);
      for (let i = 0; i < 50; i++) {
        const [x, y, z] = [((i * 7) % 11) - 3, (i * 3) % 4, ((i * 5) % 17) - 7];
        expect(containsPoint(volume(back), x, y, z)).toBe(containsPoint(volume(s), x, y, z));
      }
    }
  });

  it('views, camera paths and bookmarks look at the same thing from the same side', () => {
    const view = { mode: 'points', camera: { position: { x: 1, y: 2, z: 3 }, forward: { x: 0.6, y: 0, z: 0.8 } }, slice: { axis: 'z', center: 4, side: { x: 0, z: 1 }, box: { minX: 0, maxX: 1, minZ: 2, maxZ: 5 } }, volumes: { list: [volume(SHAPES[2])], filter: 'off', selected: null } } as unknown as ViewState;
    const v = turnedView(view);
    expect([v.frame, v.camera.position.z, v.camera.forward.z]).toEqual([FRAME_MARK, -3, -0.8]);
    expect(v.slice).toMatchObject({ center: -4, side: { x: 0, z: -1 }, box: { minZ: -5, maxZ: -2 } });
    expect(v.volumes.list[0].shape).toMatchObject({ center: [1, 1, 4] });
    const deg = Math.PI / 180;
    const p = turnedPath({ id: 'p', name: 'p', keys: [{ u: 0, x: 0, y: 1, z: 2, yaw: 350, pitch: 5, fov: 60 }, { u: 1, x: 0, y: 1, z: 4, yaw: 370, pitch: 5, fov: 60 }], easing: 'smooth', timing: 'keys', seconds: 1, fps: 30, savedAt: 0 });
    near(forward(p.keys[0].yaw * deg), [forward(350 * deg)[0], -forward(350 * deg)[1]]);
    // The short way round stays the short way round.
    expect(p.keys[1].yaw - p.keys[0].yaw).toBe(-20);
    expect(p.keys.map((k) => k.z)).toEqual([-2, -4]);
    const b = { id: 'b', name: 'b', time: 1, camera: { p: [1, 2, 3], f: [0, 0, 1] }, follow: null, target: null, made: 1 };
    expect(parseBookmarks(JSON.stringify([b]), true)[0].camera).toEqual({ p: [1, 2, -3], f: [0, 0, -1] });
    expect(parseBookmarks(JSON.stringify([turnedBookmark(b as never)]), true)[0].camera).toEqual({ p: [1, 2, -3], f: [0, 0, -1] });
    expect(parseBookmarks(JSON.stringify([b]))[0].camera.p).toEqual([1, 2, 3]);
  });

  it('plans: figures stand and look where they did, a turret to the right of the hull is to its left; only once, and only such games', () => {
    const figure = { id: 'f', kind: 'soldier', team: 'attack', label: 'A', keys: { 0: { x: 1, y: 0, z: 2, yaw: 0.5, roll: 0.1 } }, tracks: { turret: [{ t: 0, v: 0.4 }], gun: [{ t: 0, v: 0.2 }] }, aims: [{ t: 0, at: { x: 1, y: 1, z: 9 } }] } as unknown as PlanFigure;
    const teams = [{ id: 'attack', name: 'Attack', color: [1, 0, 0] as [number, number, number] }];
    const old: Plan = { ...emptyPlan('r6', teams), figures: [figure], notes: [{ id: 'n', at: { x: 1, y: 0, z: 3 }, text: 'here' }] as never };
    delete old.frame;
    const text = JSON.stringify(old);
    const p = readPlan(text);
    const k = p.figures[0].keys[0];
    expect([k.z, k.roll, p.figures[0].tracks!.turret![0].v, p.figures[0].tracks!.gun![0].v, p.notes[0].at.z]).toEqual([-2, -0.1, -0.4, 0.2, -3]);
    near(forward(k.yaw), [forward(0.5)[0], -forward(0.5)[1]]);
    // Its turret's way in the world is the mirrored one of before.
    near(forward(k.yaw + p.figures[0].tracks!.turret![0].v), [forward(0.9)[0], -forward(0.9)[1]]);
    expect(p.frame).toBe(FRAME_MARK);
    expect(readPlan(JSON.stringify(p))).toEqual(p);
    expect(readPlan(JSON.stringify({ ...old, game: 'cs2' })).figures[0].keys[0].z).toBe(2);
    expect(turnedPlan(p).figures[0].keys[0].z).toBe(2);
  });
});

describe('kept with data that is loaded again', () => {
  const [was, now] = [data(1, false), data(-1, true)];

  it('is found by the key and the fingerprint the data had then', () => {
    expect(mirroredKey(now)).toBe(datasetKey(was));
    expect(dataKeyMirrored(now)).toBe(dataKey(was));
    expect(dataKey(now)).not.toBe(dataKey(was));
    expect(mirroredKey(was)).toBeUndefined();
  });

  it('volumes and signs come back turned, once, and move to the new key', () => {
    kept.set(`3dheat.volumes.${datasetKey(was)}`, JSON.stringify({ volumes: [volume(SHAPES[2])], filter: 'inside' }));
    kept.set(`3dheat.signs.${datasetKey(was)}`, JSON.stringify([sign('v')]));
    for (let i = 0; i < 2; i++) {
      useStore.setState({ dataset: null });
      useStore.setState({ dataset: now });
      expect(useVolumeStore.getState().volumes.map((v) => (v.shape as { center: number[] }).center)).toEqual([[1, 1, 4]]);
      expect(useVolumeStore.getState().filter).toBe('inside');
      expect(useSignStore.getState().signs[0].offset).toEqual([1, 2, 3.5]);
    }
    expect([...kept.keys()].sort()).toEqual([`3dheat.signs.${datasetKey(now)}`, `3dheat.volumes.${datasetKey(now)}`]);
  });

  it('marks and notes on it are turned and tied to it as it is now; those of other data stay', () => {
    startSceneFrame();
    const pin = (id: string, match?: string) => ({ id, at: { x: 1, y: 0, z: 2 }, text: id, color: [1, 1, 1] as [number, number, number], author: '', key: '', created: 0, on: { unit: 'A', rel: [1, 2, 3] } as never, ...(match ? { match } : {}) });
    useMarks.setState({ doc: { pins: [pin('own', `${dataKey(was)}#0`), pin('other', 'dother')], strokes: [{ id: 's', points: [{ x: 0, y: 0, z: 1 }], color: [1, 1, 1], width: 2, author: '', key: '', created: 0, match: dataKey(was) }] } });
    const note = (id: string, key: string) => ({ id, title: id, text: '', tags: [], color: '#ffffff', author: '', created: 1, updated: 1, anchor: { kind: 'place' as const, data: { key, name: 'round' }, point: { x: 1, y: 0, z: 2 } } });
    useNotes.setState({ loaded: true, book: { ...useNotes.getState().book, notes: [note('own', dataKey(was)), note('other', 'dother')] } });
    for (let i = 0; i < 2; i++) {
      useStore.setState({ dataset: null });
      useStore.setState({ dataset: now });
      const m = useMarks.getState().doc;
      expect(m.pins.map((p) => [p.at.z, p.match])).toEqual([[-2, `${dataKey(now)}#0`], [2, 'dother']]);
      expect((m.pins[0].on as unknown as { rel: number[] }).rel).toEqual([1, 2, -3]);
      expect([m.strokes[0].points[0].z, m.strokes[0].match]).toEqual([-1, dataKey(now)]);
      expect(useNotes.getState().book.notes.map((n) => (n.anchor as { point: { z: number } }).point.z)).toEqual([-2, 2]);
    }
    expect(sceneTurned()).toBe(true);
    useStore.setState({ dataset: was });
    expect(sceneTurned()).toBe(false);
  });
});

describe('a session file from before the mark', () => {
  const docs = {
    volumes: { meta: {}, colls: { volumes: [volume(SHAPES[2]) as never] } },
    signs: { meta: {}, colls: { signs: [sign('v') as never] } },
    marks: { meta: {}, colls: { pins: [{ id: 'p', at: { x: 0, y: 0, z: 2 } }, { id: 'q', at: { x: 0, y: 0, z: 2 }, match: 'd1' }], strokes: [] } },
    bookmarks: { meta: {}, colls: { bookmarks: [{ id: 'b', camera: { p: [0, 0, 2], f: [0, 0, 1] } }] } },
    tactics: { meta: { game: 'r6', title: 'x' }, colls: { notes: [{ id: 'n', at: { x: 0, y: 0, z: 2 } }], layers: [{ id: 'base' }] } },
  };
  const file = (level: string, more: object = {}) => readSessionJson({ schema: 'heat3d.session/1', docs, views: [], level: { name: level }, ...more });

  it('on such a level is turned as it is opened: volumes, boards, marks on the level, bookmarks and the plan', () => {
    const f = rightSession(file('r6_Testhouse'));
    expect(f.docs.volumes.colls.volumes[0].shape).toMatchObject({ center: [1, 1, 4] });
    expect(f.docs.signs.colls.signs[0].offset).toEqual([1, 2, 3.5]);
    // A mark on data waits for the data, by its fingerprint.
    expect(f.docs.marks.colls.pins.map((p) => (p.at as { z: number }).z)).toEqual([-2, 2]);
    expect(f.docs.bookmarks.colls.bookmarks[0].camera).toEqual({ p: [0, 0, -2], f: [0, 0, -1] });
    expect([f.docs.tactics.meta.frame, (f.docs.tactics.colls.notes[0].at as { z: number }).z]).toEqual([FRAME_MARK, -2]);
    expect(Object.keys(f.docs.tactics.colls)).toEqual(['notes', 'layers']);
    expect(rightSession(f)).toBe(f);
  });

  it('with the mark, or on another game, stays as it is; the plan goes by its own game', () => {
    expect(rightSession(file('r6_Testhouse', { frame: FRAME_MARK })).docs).toEqual(docs);
    const f = rightSession(file('de_test'));
    expect(f.docs.volumes).toEqual(docs.volumes);
    expect((f.docs.tactics.colls.notes[0].at as { z: number }).z).toBe(-2);
    expect(turnedDocs({}, true)).toEqual({});
  });
});
