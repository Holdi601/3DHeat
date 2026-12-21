/** Forza's laps the right way round (`data/frames.ts`): as its files hold them, as a new tool writes them, shared, and over their course. */
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { autoMap, parseHints } from '../data/automap';
import { FRAME_MARK, levelFrame, levelGame, mirroredGame } from '../data/frames';
import { gameOfLevel, type CatalogItem } from '../data/catalogIndex';
import { storedNeedsTurn } from '../data/levelLibrary';
import { readForzaTelemetry, readLaps } from './adapters';
import { analyse } from './analysis';
import { deriveChannels } from './derive';
import { drawnMirrored, lapsMirrored } from './handedness';
import type { LapTrace } from './lap';
import { decodeLaps, encodeLaps } from './lapFile';
import { lapMotion } from './replay';
import { DEMO_CARS, syntheticLap, type Faults } from './synthetic';

const [GRIP] = DEMO_CARS;
const FAULTS: Faults = { wheels: true, brakeEarly: { corner: 2, metres: 40 }, offset: 1.5 };

/** The lap with a yaw and a sideways speed as Forza sends them: turning right, growing; the car's own right, positive. */
function driven(faults: Faults = FAULTS, id = 'lap'): LapTrace {
  const lap = syntheticLap(GRIP, faults, id);
  const { x, z } = lap.channels;
  const yaw = new Float32Array(lap.count);
  for (let i = 0; i < lap.count; i++) {
    const a = Math.max(0, i - 3);
    const b = Math.min(lap.count - 1, i + 3);
    yaw[i] = Math.atan2(x[b] - x[a], z[a] - z[b]) + 0.05;
  }
  return { ...lap, channels: { ...lap.channels, yaw, latVel: lap.channels.latAcc.map((v) => v / 40), longVel: lap.channels.speed.slice() } };
}

/** The file of it: the game's own numbers (its z is north), or the right way round with the mark. */
function file(lap: LapTrace, game: string, marked: boolean): string {
  const channels = Object.fromEntries(Object.entries(lap.channels).map(([k, v]) => [k, Array.from(k === 'z' && !marked ? v.map((q) => 0 - q) : v)]));
  return JSON.stringify({ format: 'heat3d-lap', version: 1, game, ...(marked ? { frame: FRAME_MARK } : {}), units: { slipRatio: 'normalised' }, lap: { seconds: lap.seconds }, channels });
}
const read = (text: string) => readLaps(text, 'lap.json')[0];
const numbers = (l: LapTrace) => Object.fromEntries(Object.entries(l.channels).map(([k, v]) => [k, Array.from(v)]));

describe("Forza's laps", () => {
  const lap = driven();

  it('are the same from an old file and a new one, and drawn as they were driven', () => {
    const [a, b] = [read(file(lap, 'forza-horizon', false)), read(file(lap, 'forza-horizon', true))];
    expect(numbers(a)).toEqual(numbers(b));
    expect([drawnMirrored(a), drawnMirrored(b)]).toEqual([false, false]);
  });

  it('are never asked which way round they are: a drift steers against its bends', () => {
    // The wheel held against every bend, as in a drift or in doughnuts.
    const drift = { ...lap, channels: { ...lap.channels, steer: lap.channels.steer.map((v) => 0 - v) } };
    delete (drift.channels as Record<string, unknown>)['suspension.FL'];
    delete (drift.channels as Record<string, unknown>)['suspension.FR'];
    const l = read(file(drift, 'forza-horizon', false));
    expect(drawnMirrored(l)).toBe(true);
    expect(lapsMirrored([l])).toBe(false);
    expect(lapsMirrored([{ ...l, game: 'assetto-corsa' }])).toBe(false);
    // A game nobody has looked at yet: its laps are asked.
    expect(lapsMirrored([{ ...l, game: 'trackmania' }])).toBe(true);
    expect(lapsMirrored([])).toBeNull();
  });

  it('keep every channel with a side: only the line is turned', () => {
    const raw = JSON.parse(file(lap, 'forza-motorsport', false)) as { channels: Record<string, number[]> };
    const back = numbers(read(JSON.stringify(raw)));
    for (const [k, v] of Object.entries(raw.channels)) expect(back[k], k).toEqual(k === 'z' ? v.map((q) => 0 - q) : v);
    // The outside of a right-hander is the car's left, and the wheels are drawn on their own sides.
    const m = lapMotion(read(JSON.stringify(raw)), Float32Array.from(back.distance));
    expect(m.wheelSide).toBe(1);
    // Its heading follows the line through the turned world, whatever the game's own yaw counts.
    for (let i = 50; i < m.lap.count - 50; i += 97) expect(Math.cos(m.heading[i] - m.course[i])).toBeGreaterThan(0.98);
  });

  it('are analysed alike: the same bends to the same side, the same car, the same findings', () => {
    const both = (marked: boolean) => {
      const laps = [driven({ wheels: true }, 'ref'), lap].map((l) => ({ ...deriveChannels(read(file(l, 'forza-horizon', marked))), id: l.id }));
      const r = analyse(laps, 'ref');
      return { mirrored: r.mirrored, corners: r.corners, findings: r.findings, lateral: Array.from(r.alignment.laps[1].channels.lateral) };
    };
    const [a, b] = [both(false), both(true)];
    expect(a).toEqual(b);
    expect(a.mirrored).toBe(false);
    expect(a.corners.length).toBe(4);
    expect(a.corners.every((c) => c.direction === 'right')).toBe(true);
    // 1.5 m left of the line is +1.5.
    expect(a.lateral[100]).toBeCloseTo(1.5, 1);
  });

  it("come right from the tool's other files: a course's CSV, a session, the game's own packets", () => {
    const z = lap.channels.z;
    const rows = (sign: number) => Array.from({ length: 400 }, (_, i) => `ring,L1,7,A,800,60,${lap.channels.x[i]},0,${sign * z[i]},${lap.channels.time[i]}`);
    const csv = ['course,lap,car,car_class,pi,lap_seconds,x,y,z,elapsed', ...rows(-1)].join('\n');
    expect(readLaps(csv, 'ring.csv')[0].channels.z[300]).toBeCloseTo(z[300], 3);
    expect(readLaps(`# {"game":"forza-horizon","frame":"${FRAME_MARK}"}\n${csv}`, 'ring.csv')[0].channels.z[300]).toBeCloseTo(-z[300], 3);
    const session = (frame?: string) => readLaps(JSON.stringify({ format: 'heat3d-session', game: 'forza-motorsport', ...(frame ? { frame } : {}), laps: [{ channels: { time: [0, 1], x: [0, 1], z: [0, 5] } }] }), 's.json')[0];
    expect([session().channels.z[1], session(FRAME_MARK).channels.z[1]]).toEqual([-5, 5]);
    const packets = readForzaTelemetry({ columns: ['t', 'PositionX', 'PositionZ', 'Steer'], data: [[0, 0, 0, 0], [1, 1, 5, 127]] }, 't.json');
    expect([packets.channels.z[1], packets.channels.steer[1]]).toEqual([-5, 1]);
  });

  it('a CSV that names no game is Forza’s unless the car turned the way it is drawn', () => {
    const n = lap.count;
    const csv = (sign: number) => ['x,y,z,time,steer', ...Array.from({ length: n }, (_, i) => `${lap.channels.x[i]},0,${sign * lap.channels.z[i]},${lap.channels.time[i]},${lap.channels.steer[i]}`)].join('\n');
    for (const sign of [1, -1]) expect(readLaps(csv(sign), 'mine.csv')[0].channels.z[300]).toBeCloseTo(lap.channels.z[300], 3);
  });

  it('other games stay as they are', () => {
    for (const game of ['assetto-corsa', 'beamng', 'f1-24']) expect(read(file(lap, game, false)).channels.z[300]).toBe(0 - lap.channels.z[300]);
  });
});

describe('laps shared in a session', () => {
  it('from an older host are turned, from a new one not again', async () => {
    const laps = [{ ...driven({}, 'a'), game: 'forza-horizon' }, { ...driven({}, 'b'), game: 'assetto-corsa' }];
    const shared = await encodeLaps(laps);
    expect((await decodeLaps(shared)).map((l) => l.channels.z[300])).toEqual(laps.map((l) => l.channels.z[300]));
    const raw = gunzipSync(shared);
    const size = raw.readUInt32LE(8);
    const { frame, ...old } = JSON.parse(raw.subarray(12, 12 + size).toString('utf8')) as { frame: string };
    expect(frame).toBe(FRAME_MARK);
    const head = Buffer.from(JSON.stringify(old));
    const len = Buffer.alloc(4);
    len.writeUInt32LE(head.length);
    const was = new Uint8Array(gzipSync(Buffer.concat([raw.subarray(0, 8), len, head, raw.subarray(12 + size)])));
    expect((await decodeLaps(was)).map((l) => l.channels.z[300])).toEqual([0 - laps[0].channels.z[300], laps[1].channels.z[300]]);
  });
});

describe("Forza's courses and tables", () => {
  it('a course file is known by what it says, old and new', () => {
    expect(levelFrame({ course_format: 3 }, ['ground:road x0 z0'])).toEqual({ game: 'forza', turn: true });
    expect(levelFrame({ course_format: 4, frame: FRAME_MARK }, [])).toEqual({ game: 'forza', turn: false });
    expect(levelFrame({ course_format: 3, game: 'beamng' }, [])).toEqual({ game: null, turn: false });
    expect(levelFrame({}, ['ground:road x0 z0'])).toEqual({ game: null, turn: false });
    expect(['forza', 'forza-horizon-6', 'Forza Motorsport', 'forza:ring'].map(mirroredGame)).toEqual(['forza', 'forza', 'forza', 'forza']);
  });

  it('a course kept in the browser before is turned once: its game is asked of the levels folder by its name', () => {
    const items = [{ kind: 'level', game: 'forza', name: 'ring_road' }, { kind: 'level', game: 'cs2', name: 'de_test' }, { kind: 'level', game: 'forza', name: 'twice' }, { kind: 'level', game: 'beamng', name: 'twice' }] as CatalogItem[];
    expect(['ring_road.glb', 'Ring Road', 'de_test', 'twice', 'none'].map((n) => gameOfLevel(items, n))).toEqual(['forza', 'forza', 'cs2', null, null]);
    expect([storedNeedsTurn({ name: 'ring_road', game: 'forza' }), storedNeedsTurn({ name: 'ring_road', game: 'forza', frame: FRAME_MARK }), storedNeedsTurn({ name: 'ring_road' })]).toEqual([true, false, false]);
    expect(levelGame('ring_road')).toBeNull();
  });

  it('a table of positions is turned with it: by its hints, and the course CSV by its columns', () => {
    expect(parseHints(JSON.stringify({ kind: 'heat3d-locate', game: 'forza-horizon-6', axes: { up: 'y', flipZ: false } }))!.axes).toMatchObject({ up: 'y', flipZ: true });
    const columns = ['course', 'lap', 'car', 'car_class', 'pi', 'lap_seconds', 'speed_kmh', 'x', 'y', 'z', 'elapsed'];
    const rows = [['ring', 'L1', '7', 'A', '800', '60', '100', '1', '2', '3', '0'], ['ring', 'L2', '8', 'A', '800', '61', '100', '4', '2', '9', '1']];
    const map = (cols: string[]) => autoMap({ columns: cols, rows, numeric: cols.map((c) => !['course', 'lap', 'car_class'].includes(c)) }).axes;
    expect(map(columns)).toMatchObject({ up: 'y', flipZ: true, game: 'forza' });
    expect(map(columns.map((c) => (c === 'car_class' ? 'class' : c)))).toMatchObject({ flipZ: false });
  });
});
