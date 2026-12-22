import { lineBase } from './lineFade';
import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { TacticalLayer, type TacticalTrack } from './tactical';
import { useReplayStore } from '../state/replayStore';
import { useStore } from '../state/store';
import { deathsSoon } from '../data/deaths';
import { unitsSoon } from '../ui/replay/units';
import { lightCone, viewCone, LIGHT_CONE_METRES } from './lookAids';

/** Two players of a shooter (entitySize: people), each a row a second for 20 s; player 1 dies at 5 s. */
function shooters(radar = false): Dataset {
  const rows: { p: number; t: number; event: string }[] = [];
  for (let t = 0; t <= 20; t++) for (const p of [0, 1]) rows.push({ p, t, event: 'position' });
  rows.push({ p: 1, t: 5, event: 'death' });
  rows.sort((a, b) => a.t - b.t);
  const n = rows.length;
  const labels = ['position', 'death'];
  const attrs: AttributeColumn[] = [{ name: 'event', kind: 'category', data: Uint32Array.from(rows, (r) => labels.indexOf(r.event)), min: 0, max: 1, categories: labels }];
  if (radar) attrs.push({ name: 'RadarRange', kind: 'number', data: new Float32Array(n).fill(5000), min: 5000, max: 5000 }, { name: 'RadarHorizontalBeamwidth', kind: 'number', data: new Float32Array(n).fill(30), min: 30, max: 30 }, { name: 'RadarVerticalBeamwidth', kind: 'number', data: new Float32Array(n).fill(20), min: 20, max: 20 });
  return {
    id: radar ? 'radar' : 'cones',
    name: 'cones',
    count: n,
    px: Float32Array.from(rows, (r) => r.p * 10),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: ['P0', 'P1'],
    personShared: null,
    sessionId: null,
    lifetime: null,
    yaw: null,
    pitch: null,
    timeSorted: true,
    entitySize: 1,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 10, maxY: 1, maxZ: 1 },
    timeRange: [0, 20],
    attrs,
  } as unknown as Dataset;
}

const segments = (d: Dataset, people: number[], t: number) => {
  const tracks: TacticalTrack[] = people.map((p) => ({ person: p, row: p, x: p * 10, y: 0, z: 0, yaw: 0, pitch: 0 }));
  const out = new TacticalLayer().build(d, tracks, t, -1, () => [1, 1, 1], null, 0);
  return (out?.count ?? 0) / 2;
};

describe('view cones', () => {
  it('light by default, full on request, none for the dead (every game)', async () => {
    const d = shooters();
    for (let i = 0; i < 200 && (!unitsSoon(d) || !deathsSoon(d)); i++) await new Promise((r) => setTimeout(r, 5));
    useStore.setState({ team: { ...useStore.getState().team, showLookDirection: true, lookLength: 20, aimLines: false } });
    const aids = useReplayStore.getState().aids;
    useReplayStore.setState({ aids: { ...aids, vectors: 'off', look: 'all', lookFov: 90, aim: 'off', camera: false, lookFull: false } });
    const base = segments(d, [], 2);
    // Alive at 2 s: four short edges each.
    expect(segments(d, [0], 2) - base).toBe(4);
    expect(segments(d, [1], 2) - base).toBe(4);
    // Dead at 8 s: nothing from player 1, player 0 still looks.
    expect(segments(d, [1], 8) - base).toBe(0);
    expect(segments(d, [0], 8) - base).toBe(4);
    useReplayStore.setState({ aids: { ...useReplayStore.getState().aids, lookFull: true } });
    expect(segments(d, [0], 2) - base).toBe(13);
    expect(segments(d, [1], 8) - base).toBe(0);
    useReplayStore.setState({ aids });
  });

  it('a live person\'s lines end 1.5 m from the eye; none start or end at a dead one', async () => {
    const d = shooters();
    for (let i = 0; i < 200 && (!unitsSoon(d) || !deathsSoon(d)); i++) await new Promise((r) => setTimeout(r, 5));
    const team = useStore.getState().team;
    useStore.setState({ team: { ...team, showLookDirection: true, lookLength: 20, aimLines: false } });
    const aids = useReplayStore.getState().aids;
    useReplayStore.setState({ aids: { ...aids, vectors: 'off', look: 'all', lookFov: 106, aim: 'off', camera: false, lookFull: false } });
    const tracks: TacticalTrack[] = [0, 1].map((p) => ({ person: p, row: p, x: p * 10, y: 0, z: 0, yaw: 0, pitch: 0 }));
    const out = new TacticalLayer().build(d, tracks, 8, -1, () => [1, 1, 1], null, 0);
    expect(out).not.toBeNull();
    const stride = 7; // x y z r g b a per vertex (tactical.ts STRIDE)
    const at = (v: number): [number, number, number] => [out!.data[v * stride], out!.data[v * stride + 1], out!.data[v * stride + 2]];
    let fromLive = 0;
    for (let v = 0; v + 1 < out!.count; v += 2) {
      const a = at(v), b = at(v + 1);
      // Player 1 (dead at 5 s) stands at x = 10: no line may start or end there.
      for (const q of [a, b]) expect(Math.hypot(q[0] - 10, q[2])).toBeGreaterThan(2);
      if (Math.hypot(a[0], a[2]) < 1e-6) {
        fromLive++;
        expect(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])).toBeCloseTo(LIGHT_CONE_METRES, 4);
        // Faded out near the camera (lineFade.ts): marked, from 0.5 at the eye to nothing at the end.
        const alpha = (w: number) => out!.data[w * stride + 6];
        expect(alpha(v)).toBeLessThan(0);
        expect(lineBase(alpha(v))).toBeCloseTo(0.5, 4);
        expect(lineBase(alpha(v + 1))).toBeCloseTo(0, 4);
      }
    }
    expect(fromLive).toBe(4);
    useReplayStore.setState({ aids });
    useStore.setState({ team });
  });

  it('radar cones stay full for the living, none for the destroyed', async () => {
    const d = shooters(true);
    for (let i = 0; i < 200 && (!unitsSoon(d) || !deathsSoon(d)); i++) await new Promise((r) => setTimeout(r, 5));
    const team = useStore.getState().team;
    useStore.setState({ team: { ...team, showLookDirection: false, aimLines: false } });
    const aids = useReplayStore.getState().aids;
    useReplayStore.setState({ aids: { ...aids, vectors: 'off', aim: 'off', camera: false, radar: 'all', locks: 'off', engagement: 'off', links: 'off', pilotSight: 'off' } });
    const base = segments(d, [], 2);
    const alive = segments(d, [1], 2) - base;
    // A beam: its far rim and the rim halfway, 32 corners each, and its edges.
    expect(alive).toBeGreaterThanOrEqual(64);
    expect(segments(d, [1], 8) - base).toBe(0);
    expect(segments(d, [0], 8) - base).toBe(alive);
    useReplayStore.setState({ aids });
    useStore.setState({ team });
  });

  it('a light cone reaches only a short way: every edge 1.5 m long, however wide the view', () => {
    const f = { o: [0, 0, 0] as [number, number, number], fwd: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], right: [0, 0, 1] as [number, number, number] };
    expect(LIGHT_CONE_METRES).toBe(1.5);
    for (const fov of [60, 90, 106, 120, 170]) {
      const light = lightCone(f, fov, 16 / 9, LIGHT_CONE_METRES);
      expect(light).toHaveLength(4);
      for (const [a, b] of light) {
        expect(a).toEqual([0, 0, 0]);
        expect(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])).toBeCloseTo(LIGHT_CONE_METRES, 6);
        expect(b[0]).toBeGreaterThan(0);
      }
    }
    // No field of view: the line of sight alone, as long as asked.
    const sight = lightCone(f, 0, 16 / 9, LIGHT_CONE_METRES);
    expect(sight).toHaveLength(1);
    expect(sight[0][1][0]).toBeCloseTo(LIGHT_CONE_METRES, 6);
    expect(viewCone(f, 90, 16 / 9, 20).edges).toHaveLength(9);
  });
});
