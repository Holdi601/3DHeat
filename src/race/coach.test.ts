import { describe, expect, it } from 'vitest';
import en from '../i18n/locales/en/race-ui.json';
import { align } from './align';
import { readLaps } from './adapters';
import { certaintySentence, gridIndex, stepSentence, type Coach } from './coach';
import { decodeLaps, encodeLaps } from './lapFile';
import { lapsIn } from './stats';
import { useRaceStore } from '../state/raceStore';

/** A made-up lap round a circle with what a simulation said of it: no game, no car. */
export function coachedLap(over: Record<string, unknown> = {}, coach: Record<string, unknown> = {}): string {
  const n = 200;
  const ang = (i: number) => (2 * Math.PI * i) / (n - 1);
  const at = (i: number) => [100 * Math.cos(ang(i)), 0, 100 * Math.sin(ang(i))];
  const corner = (k: number, i: number, next: unknown) => ({
    corner: k, direction: 'left', start: at(i), middle: at(i + 20), end: at(i + 60),
    seconds: 5.4, best: 5, gap: 0.4, driver: 0.3, line: 0.1, unproven: 0.05, certainty: 'medium', closest: ['Bo', 0.12], next, brakeAt: [1, 2], slowest: [80, 84],
  });
  return JSON.stringify({
    format: 'heat3d-lap', version: 1, game: 'some-game', track: 'circle', car: { name: 'Car', driver: 'Simulation' }, lap: { seconds: 20, complete: true },
    channels: { time: Array.from({ length: n }, (_, i) => (20 * i) / (n - 1)), x: Array.from({ length: n }, (_, i) => at(i)[0]), y: Array(n).fill(0), z: Array.from({ length: n }, (_, i) => at(i)[2]) },
    coach: {
      version: 1, lap: { driver: 'Ann', seconds: 21 }, best: 20, paper: 19.7, laps: [{ name: 'Ann', level: '', seconds: 21, used: 0.9 }, { name: 'Bo', level: 'quick', seconds: 20.4, used: 0.95 }],
      corners: [corner(1, 0, { change: { kind: 'brakeLater', metres: 8 }, gain: 0.15, shownIn: 2, text: 'x' }), corner(2, 60, { change: { kind: 'line', turnIn: 0.2, middle: -1.4, exit: 0.3 }, gain: 0.2 }), corner(3, 120, null)],
      order: [2, 1], beaten: [], setup: { known: false, gain: 0.1, changes: [{ kind: 'wing', item: 'WING_1', unit: 'deg', from: 4, to: 6 }, { kind: 'magic', from: 1, to: 2 }] },
      ...coach,
    },
    ...over,
  });
}

const read = (text: string): Coach | undefined => readLaps(text, 'best.json')[0].coach;

describe('a simulated best lap', () => {
  it('is an ordinary lap with what the simulation says of the recorded one', () => {
    const c = read(coachedLap())!;
    expect(c.driver).toBe('Ann');
    expect(c.corners).toHaveLength(3);
    expect(c.order).toEqual([2, 1]);
    expect(c.setup!.changes.map((x) => x.kind)).toEqual(['wing']);
  });

  it('says one thing to do per corner, whose lap it means, and what it gives', () => {
    const c = read(coachedLap())!;
    const [brake, line, none] = c.corners.map((k) => stepSentence(c, k));
    expect(brake).toMatch(/Corner 1: brake .*8.* later than in Ann's lap, worth 0\.15 s\. In Ann's lap this already worked in corner 2\./);
    // only the place where the line is furthest off
    expect(line).toMatch(/Corner 2: drive .*1\.4.* further in than in Ann's lap in the middle of the corner, worth 0\.20 s\./);
    expect(none).toContain('nothing worth changing');
  });

  it('calls a lap of the same drive by its number', () => {
    const c = read(coachedLap({}, { lap: { driver: '#4', seconds: 21 } }))!;
    expect(stepSentence(c, c.corners[0])).toMatch(/later than in lap 4, worth 0\.15 s\. In lap 4 this already worked/);
    expect(certaintySentence({ ...c.corners[0], closest: { name: '#7', seconds: 0.12 } })).toContain('in lap 7');
  });

  it('keeps what the recording does not say, and nothing it does not know', () => {
    const c = read(coachedLap({}, { unsure: { seconds: 0.5, missing: [{ kind: 'fuel', seconds: 0.3 }, { kind: 'moon', seconds: 1 }, { kind: 'air' }, { kind: 'parts', seconds: 0.4, parts: ['hybrid', 'rocket'] }, { kind: 'parts', seconds: 0.4, parts: ['rocket'] }] }, setup: { known: false, from: 'guessed', gain: 0.1, changes: [] } }))!;
    expect(c.missing).toEqual([{ kind: 'fuel', seconds: 0.3 }, { kind: 'parts', seconds: 0.4, parts: ['hybrid'] }]);
    expect(c.setup!.guessed).toBe(true);
    expect(read(coachedLap())!.missing).toEqual([]);
    // a rally run: damage has no number, the others need one
    expect(read(coachedLap({}, { unsure: { missing: [{ kind: 'crew', seconds: 0.4 }, { kind: 'damage' }, { kind: 'wet', seconds: 9 }, { kind: 'compound' }] } }))!.missing).toEqual([{ kind: 'crew', seconds: 0.4 }, { kind: 'damage', seconds: 0 }, { kind: 'wet', seconds: 9 }]);
    // a hole in the recording: the corners it left out, never one that is there
    expect(read(coachedLap({}, { unsure: { missing: [{ kind: 'gap', seconds: 0, corners: [7, 1, 'x', 9] }, { kind: 'gap', corners: [1] }] } }))!.missing).toEqual([{ kind: 'gap', seconds: 0, corners: [7, 9] }]);
    // what helped or hindered: only what has a size and a time
    const infl = [{ inflId: 'fuel', inflLevel: 40, inflSeconds: 0.8 }, { inflId: 'tyre-temp', inflSeconds: 0.4 }, { inflId: 'track-grip', inflFactor: 0.98, inflSeconds: 0.5, inflChecked: true }, { inflId: 'luck', inflSeconds: 1 }, { inflId: 'fuel', inflLevel: 3, inflSeconds: 0 }];
    expect(read(coachedLap({}, { influences: infl }))!.influences).toEqual([{ id: 'fuel', seconds: 0.8, level: 40 }, { id: 'track-grip', seconds: 0.5, factor: 0.98, checked: true }]);
    // near a recorded lap and still unsure: then it is what is not known
    expect(certaintySentence({ ...c.corners[0], certainty: 'low', closest: { name: 'Bo', seconds: 0.01 } })).toBe(en['race.ui.coach.sure.doubt']);
  });

  it('says how sure it is by the recorded lap that comes closest', () => {
    const c = read(coachedLap())!;
    expect(certaintySentence(c.corners[0])).toContain('Bo');
    expect(certaintySentence({ ...c.corners[0], closest: undefined })).toBe(en['race.ui.coach.sure.alone']);
    expect(certaintySentence({ ...c.corners[0], closest: { name: 'Bo', seconds: -0.1 } })).toContain('really was this fast');
  });

  it('leaves out what it cannot read, and never a lap for it', () => {
    expect(read(coachedLap({ coach: 'nonsense' }))).toBeUndefined();
    expect(read(coachedLap({}, { version: 2 }))).toBeUndefined();
    expect(read(coachedLap({}, { corners: [{ corner: 1 }] }))).toBeUndefined();
    expect(read(coachedLap({}, { order: [3, 9, 1, 1] }))!.order).toEqual([1]);
  });

  it('turns its places with a lap that is in mirror image', () => {
    const c = read(coachedLap({ game: 'forza-horizon-6' }))!;
    expect(c.corners[1].start[2]).toBeLessThan(0);
    expect(read(coachedLap({ game: 'forza-horizon-6', frame: 'right-handed' }))!.corners[1].start[2]).toBeGreaterThan(0);
  });

  it('finds its corners on the reference, and goes to the others of a session', async () => {
    const lap = readLaps(coachedLap(), 'best.json')[0];
    const a = align(lap, [lap]);
    const i = gridIndex(a, lap.coach!.corners[1].start);
    expect(Math.abs(a.grid[i] - (60 / 199) * lap.channels.distance[199])).toBeLessThan(4);
    const [there] = await decodeLaps(await encodeLaps([lap]));
    expect(there.coach).toEqual(lap.coach);
  });

  it('is compared with the lap it was made for, not with the slowest of a session', () => {
    const plain = (seconds: number, i: number) => {
      const o = JSON.parse(coachedLap({ lap: { seconds, complete: true } }));
      delete o.coach;
      o.channels.time = o.channels.time.map((t: number) => (t * seconds) / 20);
      return readLaps(JSON.stringify(o), `lap${i}.json`)[0];
    };
    const session = [27, 21.6, 21, 22, 23, 24, 25, 26, 22.5].map(plain);
    const best = readLaps(coachedLap(), 'best.json')[0];
    for (const steps of [[[...session, best]], [session, [best]], [[best], session]]) {
      useRaceStore.getState().clearLaps();
      for (const laps of steps) useRaceStore.getState().addLaps(laps.map((l) => ({ ...l })));
      const s = useRaceStore.getState();
      const lap = s.laps.find((l) => l.id === s.focusId)!;
      expect(lap.seconds).toBeCloseTo(21, 3);
      expect(s.hidden[lap.id]).toBe(false);
      // Real laps are measured against the quickest real one; the simulated lap drives along and counts as nobody's.
      expect(s.analysis!.alignment.reference.seconds).toBeCloseTo(21, 3);
      const ghost = s.laps.find((l) => l.coach)!;
      expect(s.hidden[ghost.id]).toBe(false);
      expect(lapsIn(s.analysis!, null).has(ghost.id)).toBe(false);
      expect(lapsIn(s.analysis!, null).size).toBe(session.length);
      expect([...s.analysis!.classBest.values()]).not.toContain(ghost.id);
    }
    useRaceStore.getState().clearLaps();
  });
});
