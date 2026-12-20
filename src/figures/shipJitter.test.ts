import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { CUBE_STRIDE } from '../data/tracks';
import { MotionModel, MotionRefiner } from './motion';
import { FigureReplay } from './replay';
import { headingJitter } from './headingJitter';
import { classify, Domain, noseOnFlight } from './symbolClass';
import { gpuTrackStore } from '../render/gpuTracks/store';
import { emptyPose, evaluateTrack } from '../render/gpuTracks/evaluate';

/**
 * Ships in Match replay turn as steadily as their data does (World of Warships, 2026-12: ships shook by hundreds of
 * degrees a second, a 180 degree flip now and then, though the converted file's positions were clean).
 *
 * The cause: a World of Warships unit is 15 m and its ships cover ground at 30-45 of those metres a second, so the
 * motion model took them for aircraft and turned each hull onto its curve's velocity - which, between samples 0.14 to
 * 0.32 s apart a few decimetres off the true path, wobbles by tens of degrees, and points backwards when a ship goes
 * astern. Only fliers turn their nose onto their flight now (`noseOnFlight`), on the CPU curve and the GPU tracks.
 *
 * Synthetic ships as the game writes them: irregular steps, position noise of the size measured in real replays
 * (median 0.02, p99 0.12 units off the line through the neighbours), a gentle turn and a stretch astern.
 */

const UNIT_M = 15;

/** A deterministic noise in [-1, 1]. */
function noise(i: number): number {
  const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return 2 * (s - Math.floor(s)) - 1;
}

interface Row {
  p: number;
  t: number;
  x: number;
  z: number;
  yaw: number;
}

/** One ship: `speed` units/s, turning `turn` deg/s from 20 to 40 s, astern from 50 to 60 s; steps of 0.14-0.32 s. */
function ship(p: number, speed: number, turn: number, seconds: number): Row[] {
  const rows: Row[] = [];
  let t = 0;
  let x = 100 * p;
  let z = 0;
  let h = (p * 40 * Math.PI) / 180;
  let i = p * 10_000;
  const dt = 0.01;
  let next = 0;
  for (let s = 0; s <= seconds; s += dt) {
    if (s >= next) {
      const n = 0.05 * noise(i++);
      const m = 0.05 * noise(i++);
      rows.push({ p, t: s, x: x + n, z: z + m, yaw: h });
      next = s + 0.14 + 0.18 * (0.5 + 0.5 * noise(i++));
    }
    if (s > 20 && s < 40) h += (turn * Math.PI * dt) / 180;
    const v = s > 50 && s < 60 ? -0.3 * speed : speed;
    // Heading in the viewer's convention: forward (sin h, -cos h).
    x += Math.sin(h) * v * dt;
    z -= Math.cos(h) * v * dt;
    t = s;
  }
  void t;
  return rows;
}

function dataset(type: string): Dataset {
  const rows = [ship(0, 2.6, 6, 70), ship(1, 2.0, -8, 70), ship(2, 3.0, 4, 70)].flat().sort((a, b) => a.t - b.t);
  const n = rows.length;
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels };
  };
  return {
    id: `ships-${type}`,
    name: 'ships',
    count: n,
    px: Float32Array.from(rows, (r) => r.x),
    py: new Float32Array(n),
    pz: Float32Array.from(rows, (r) => r.z),
    time: Float64Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: ['a', 'b', 'c'],
    personShared: null,
    personTeam: Uint16Array.from([0, 1, 0]),
    personSlot: null,
    teamSizes: null,
    sessionId: null,
    lifetime: null,
    yaw: Float32Array.from(rows, (r) => r.yaw),
    pitch: new Float32Array(n),
    metresPerUnit: UNIT_M,
    bounds: { minX: -1e4, minY: -1, minZ: -1e4, maxX: 1e4, maxY: 1, maxZ: 1e4 },
    timeRange: [rows[0].t, rows[n - 1].t],
    attrs: [cat('event', rows.map(() => 'position')), cat('player', rows.map((r) => `s${r.p}`)), cat('type', rows.map(() => type))],
  } as unknown as Dataset;
}

/** The CPU path as the engine runs it: the cursor's box for the person, put on the curve by the refiner. */
function cpuHeadings(d: Dataset, p: number, withNose: boolean): (t: number) => number | null {
  const ref = new MotionRefiner();
  const fr = new FigureReplay();
  const cubes = new Float32Array(CUBE_STRIDE);
  const rows = new Int32Array(1);
  const first = d.personId!.indexOf(p);
  return (t) => {
    rows[0] = first;
    cubes.fill(0);
    ref.refine(d, cubes, CUBE_STRIDE, 1, rows, t, -1, withNose ? (row) => fr.noseOn(d, row) : undefined);
    return ref.count === 1 && ref.posed[0] ? cubes[6] : null;
  };
}

/** Thresholds: a ship turns at most ~12 deg/s; the fixture's fastest is 8. */
const LIMIT = 20;

describe('ship heading in Match replay', () => {
  it('says a ship by its class is a ship, and ships keep their hull heading while fliers follow their flight', () => {
    for (const t of ['battleship', 'cruiser', 'destroyer', 'Destroyer', 'ship']) expect(classify(null, t).domain).toBe(Domain.Sea);
    expect(classify(null, 'aircraft carrier')).toEqual({ domain: Domain.Sea, cls: 'carrier' });
    expect(classify(null, 'submarine').domain).toBe(Domain.Sub);
    expect(classify(null, 'armoured personnel carrier').domain).toBe(Domain.Unknown);
    for (const dm of [Domain.Sea, Domain.Sub, Domain.Ground, Domain.Person, Domain.Static]) expect(noseOnFlight(dm)).toBe(false);
    for (const dm of [Domain.Air, Domain.Heli, Domain.Missile, Domain.Rocket, Domain.Bomb, Domain.Unknown]) expect(noseOnFlight(dm)).toBe(true);
  });

  it('turns no faster than the data on the CPU curve (and the check catches the old nose-on-velocity shake)', () => {
    const d = dataset('cruiser');
    const m = new MotionModel(d);
    for (let p = 0; p < 3; p++) {
      const t0 = m.times[m.start[p]];
      const t1 = m.times[m.start[p + 1] - 1];
      const now = headingJitter(cpuHeadings(d, p, true), t0, t1, { limit: LIMIT });
      expect(now.frames).toBeGreaterThan(3000);
      expect(now.fast, `ship ${p}: ${JSON.stringify(now)}`).toBe(0);
      expect(now.worst).toBeLessThan(LIMIT);
      expect(now.flips).toBeLessThan(10);
      // Before: every fast hull turned onto its curve's velocity.
      const was = headingJitter(cpuHeadings(d, p, false), t0, t1, { limit: LIMIT });
      expect(was.fast, `ship ${p} without the rule: ${JSON.stringify(was)}`).toBeGreaterThan(50);
    }
  });

  it('turns no faster than the data on the GPU tracks (web and native share the shader)', () => {
    const d = dataset('battleship');
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const pose = emptyPose();
    for (let i = 0; i < s.tracks; i++) {
      const p = s.personOf[i];
      const m = MotionModel.of(d)!;
      const t0 = m.times[m.start[p]];
      const t1 = m.times[m.start[p + 1] - 1];
      const j = headingJitter((t) => (evaluateTrack(s, i, t, 10, pose) ? Math.atan2(pose.f[0], -pose.f[2]) : null), t0, t1, { limit: LIMIT });
      expect(j.frames).toBeGreaterThan(3000);
      expect(j.fast, `track ${i}: ${JSON.stringify(j)}`).toBe(0);
    }
  });

  it('still points an aircraft along its flight', () => {
    const d = dataset('aircraft');
    const fr = new FigureReplay();
    expect(fr.noseOn(d, 0)).toBe(true);
  });
});
