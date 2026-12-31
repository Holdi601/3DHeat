import { describe, expect, it } from 'vitest';
import { readLaps, UnreadableLap } from './adapters';

describe('lap files', () => {
  it('reads a heat3d-lap recording, per-wheel channels and all', () => {
    const doc = {
      format: 'heat3d-lap',
      version: 1,
      game: 'forza-motorsport',
      track: 'Maple Valley',
      car: { carOrdinal: 12, carClass: 4, carPI: 800, drivetrain: 1 },
      lap: { number: 3, seconds: 2.5, complete: true },
      channels: {
        time: [10, 11, 12.5],
        x: [0, 10, 20],
        y: [0, 0, 0],
        z: [0, 0, 0],
        speed: [10, 10, 10],
        'tireTemp.FL': [80, 81, 82],
      },
    };
    const [lap] = readLaps(JSON.stringify(doc), 'lap.json');
    expect(lap.game).toBe('forza-motorsport');
    expect(lap.car.class).toBe('S1');
    expect(lap.car.drivetrain).toBe('RWD');
    expect(lap.seconds).toBe(2.5);
    // Time and distance from the lap's own start.
    expect(Array.from(lap.channels.time)).toEqual([0, 1, 2.5]);
    expect(lap.channels.distance[2]).toBeCloseTo(20);
    expect(lap.channels['tireTemp.FL'][2]).toBe(82);
  });

  it('a lap recorded from its middle on is a part, whatever its file says of it', () => {
    const lap = (from: number) => ({ format: 'heat3d-lap', version: 1, game: 'forza-horizon', lap: { number: 2, seconds: 52, complete: true }, channels: { time: [from, 40, 51.9], x: [0, 10, 20], z: [0, 0, 0] } });
    expect(readLaps(JSON.stringify(lap(0)), 'whole.json')[0].complete).toBe(true);
    expect(readLaps(JSON.stringify(lap(30)), 'part.json')[0].complete).toBe(false);
  });

  it("reads FH Companion's lap files, byte-order mark and all", () => {
    const doc = {
      Class: 'A',
      Lap: {
        lapSeconds: 1.2,
        carOrdinal: 7,
        performanceIndex: 700,
        drivetrain: 2,
        samples: [
          {
            Seconds: 5,
            Metres: 100,
            X: 0,
            Y: 1,
            Z: 0,
            Speed: 20,
            Throttle: 1,
            Brake: 0,
            Steer: 0,
            LatG: 3,
            LongG: 1,
            Gear: 3,
          },
          {
            Seconds: 5.6,
            Metres: 105,
            X: 5,
            Y: 1,
            Z: 0,
            Speed: 21,
            Throttle: 1,
            Brake: 0,
            Steer: 0.1,
            LatG: 3,
            LongG: 1,
            Gear: 3,
          },
          {
            Seconds: 6.2,
            Metres: 110,
            X: 10,
            Y: 1,
            Z: 0,
            Speed: 22,
            Throttle: 0.5,
            Brake: 0.2,
            Steer: 0.2,
            LatG: 4,
            LongG: -2,
            Gear: 3,
          },
        ],
      },
    };
    const [lap] = readLaps('﻿' + JSON.stringify(doc), 'fh.json');
    expect(lap.game).toBe('forza-horizon');
    // Whole unless the recorder says it was aborted: `EndedAtFinish: false` is a lap that went on over the line.
    const whole = (over: object) => readLaps(JSON.stringify({ ...doc, Lap: { ...doc.Lap, ...over } }), 'fh.json')[0].complete;
    expect([whole({}), whole({ EndedAtFinish: true }), whole({ EndedAtFinish: false }), whole({ EndedAtFinish: true, unfinished: true })]).toEqual([true, true, true, false]);
    expect(lap.car.drivetrain).toBe('AWD');
    expect(lap.channels.time[0]).toBe(0);
    expect(lap.channels.distance[2]).toBe(10);
    expect(lap.channels.latAcc[2]).toBe(4);
  });

  it("knows Forza's own gear codes: 11 is neutral at a shift, 0 is reverse", () => {
    const sample = (Seconds: number, Gear: number) => ({ Seconds, Metres: Seconds * 20, X: Seconds * 20, Y: 0, Z: 0, Speed: 20, Throttle: 1, Brake: 0, Gear });
    const doc = { Class: 'A', Lap: { lapSeconds: 0.4, carOrdinal: 7, samples: [sample(0, 0), sample(0.1, 3), sample(0.2, 11), sample(0.3, 4)] } };
    const [lap] = readLaps(JSON.stringify(doc), 'fh.json');
    expect(Array.from(lap.channels.gear)).toEqual([-1, 3, 0, 4]);
    // A lap in the viewer's own format has them right already, but for a neutral copied as it came; other games keep their eleventh gear.
    const own = (game: string) => readLaps(JSON.stringify({ format: 'heat3d-lap', version: 1, game, channels: { time: [0, 1, 2], x: [0, 9, 18], z: [0, 0, 0], gear: [0, 11, 4] } }), 'l.json')[0];
    expect(Array.from(own('forza-horizon').channels.gear)).toEqual([0, 0, 4]);
    expect(Array.from(own('other').channels.gear)).toEqual([0, 11, 4]);
  });

  it('leaves out the gears of a simulated lap that knows none', () => {
    const p = [0, 0, 0];
    const coach = { version: 1, lap: { driver: '#1', seconds: 3 }, best: 2, corners: [{ corner: 1, direction: 'left', start: p, middle: p, end: p, seconds: 3, best: 2, driver: 1, line: 0, unproven: 0, unsure: 0, certainty: 'low' }] };
    const best = (gear: number[], c?: object) => readLaps(JSON.stringify({ format: 'heat3d-lap', version: 1, game: 'x', channels: { time: [0, 1, 2], x: [0, 9, 18], z: [0, 0, 0], gear, rpm: [1, 1, 1] }, ...(c ? { coach: c } : {}) }), 'l.json')[0];
    expect(best([1, 1, 1], coach).coach).toBeDefined();
    expect(best([1, 1, 1], coach).channels.gear).toBeUndefined();
    expect(best([1, 2, 1], coach).channels.gear).toBeDefined();
    expect(best([1, 1, 1]).channels.gear).toBeDefined();
  });

  it('reads a lap CSV with many laps, told apart by the lap column', () => {
    const csv = [
      'course,lap,car,car_class,pi,lap_seconds,speed_kmh,x,y,z,speed_ms,throttle,elapsed',
      'Soni,1,42,A,700,2.000,72,0,0,0,20,1,0',
      'Soni,1,42,A,700,2.000,72,20,0,0,20,1,1',
      'Soni,1,42,A,700,2.000,72,40,0,0,20,1,2',
      'Soni,2,42,A,700,1.900,72,0,0,0,21,1,0',
      'Soni,2,42,A,700,1.900,72,21,0,0,21,1,1',
      'Soni,2,42,A,700,1.900,72,40,0,0,21,1,1.9',
    ].join('\n');
    const laps = readLaps(csv, 'soni.csv');
    expect(laps).toHaveLength(2);
    expect(laps[1].seconds).toBeCloseTo(1.9);
    expect(laps[0].track).toBe('Soni');
    expect(laps[0].channels.speed[0]).toBe(20);
  });

  it('works out the speed when a source leaves it out', () => {
    const csv = ['x,y,z,time', '0,0,0,0', '10,0,0,1', '20,0,0,2'].join('\n');
    const [lap] = readLaps(csv, 'bare.csv');
    expect(lap.channels.speed[1]).toBeCloseTo(10);
  });

  it('refuses what it cannot read', () => {
    expect(() => readLaps('{"hello": 1}', 'x.json')).toThrow(UnreadableLap);
    expect(() => readLaps('{not json', 'x.json')).toThrow(UnreadableLap);
    expect(() => readLaps('a,b\n1,2\n3,4', 'x.csv')).toThrow(UnreadableLap);
  });
});
