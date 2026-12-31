import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Engine } from '../render/engine';
import { analyseTeam } from '../teamwork/analyse';
import { useTeamwork, type TeamDone } from '../teamwork/client';
import { useTeamFloor } from '../teamwork/floorNow';
import { useTeamLines } from '../teamwork/lines';
import { roomId } from '../teamwork/roomShow';
import { input, room, type Key } from '../teamwork/synth';
import { useSessionStore } from './store';
import { teamworkSlice } from './teamworkSlice';

const walkIn = (x: number, look: number, late: number): Key[] => [
  { t: 0, at: [0, 4], look: 0 },
  { t: 2 + late, at: [0, 2], look: 0 },
  { t: 3 + late, at: [0, 0], look },
  { t: 4.5 + late, at: [x, -2], look },
  { t: 20, at: [x, -2], look },
];
const inp = input([{ side: 0, keys: walkIn(-3, 0, 0) }, { side: 0, keys: walkIn(3, 0, 1) }]);
const report = analyseTeam(inp, room());
const measured = (): TeamDone => ({ report, people: inp.people, source: inp.people.map((_, i) => i), rounds: inp.rounds, sides: inp.sides, versus: false, of: {} as never, level: null, upm: 1, sessions: [-1], rows: new Int32Array() });
const engine = { subjectCut: null as number | null, invalidate: vi.fn() };
const slice = teamworkSlice(() => engine as unknown as Engine);
const idle = () => {
  useTeamwork.setState({ state: 'idle', done: null, picked: null });
  useTeamLines.getState().set(null);
};

beforeEach(() => {
  useSessionStore.setState({ state: 'joined' });
  slice.apply({ there: false });
  idle();
  engine.subjectCut = null;
  useTeamFloor.setState({ on: true, side: 0 });
});
afterEach(() => useSessionStore.setState({ state: 'off' }));

const finding = report.findings.find((f) => f.kind === 'entry')!;

describe('the team debrief in a session', () => {
  it('says which finding is picked, by its name and its moment', () => {
    useTeamwork.setState({ state: 'done', done: measured(), picked: finding.id });
    expect(slice.capture()).toMatchObject({ there: true, picked: finding.id, above: false, floor: true });
  });

  it('shows the finding someone else picked, with its marks, the level cut open over it, and puts them away again', () => {
    useTeamwork.setState({ state: 'done', done: measured() });
    slice.apply({ there: true, picked: finding.id, at: finding.t, above: true, floor: false, side: 0 });
    expect(useTeamwork.getState().picked).toBe(finding.id);
    expect(useTeamLines.getState().lines).toBeTruthy();
    expect(engine.subjectCut).toBeGreaterThan(1);
    expect(useTeamFloor.getState().on).toBe(false);
    expect(slice.capture()).toMatchObject({ picked: finding.id, above: true, floor: false });
    slice.apply({ there: true, picked: null, at: null, above: false, floor: true, side: 0 });
    expect(useTeamwork.getState().picked).toBeNull();
    expect(engine.subjectCut).toBeNull();
  });

  it('a room of the list too', () => {
    const id = roomId(report.rooms[0]);
    useTeamwork.setState({ state: 'done', done: measured() });
    slice.apply({ there: true, picked: id, at: report.rooms[0].t, above: true, floor: true, side: 0 });
    expect(useTeamwork.getState().picked).toBe(id);
  });

  it('nothing is picked where the same name stands for another moment here, or for nothing', () => {
    useTeamwork.setState({ state: 'done', done: measured() });
    for (const o of [{ picked: finding.id, at: finding.t + 9 }, { picked: 'entry-999', at: 1 }, { picked: '<b>', at: 1 }, { picked: 7, at: 'x' }]) {
      slice.apply({ there: true, above: true, floor: true, side: 0, ...o });
      expect(useTeamwork.getState().picked).toBeNull();
      expect(engine.subjectCut).toBeNull();
    }
    for (const v of [null, 3, [], { there: 'yes' }]) slice.apply(v);
    expect(useTeamwork.getState().state).toBe('done');
  });

  it('what this level does not show is no change of this viewer\'s, a pick of its own is', () => {
    useTeamwork.setState({ state: 'done', done: measured() });
    const word = { there: true, picked: 'entry-999', at: 1, above: true, floor: true, side: 5 };
    slice.apply(word);
    expect(slice.capture()).toEqual(word);
    useTeamwork.setState({ picked: finding.id });
    expect(slice.capture()).toMatchObject({ picked: finding.id, above: false, side: 0 });
  });

  it('is kept as said until it is measured here, and put in then', () => {
    slice.apply({ there: true, picked: finding.id, at: finding.t, above: false, floor: true, side: 0 });
    expect(useTeamwork.getState().picked).toBeNull();
    // Not said back as "nothing picked".
    expect(slice.capture()).toMatchObject({ there: true, picked: finding.id });
    useTeamwork.setState({ state: 'done', done: measured() });
    expect(useTeamwork.getState().picked).toBe(finding.id);
  });

  it('put away by one, put away for all', () => {
    useTeamwork.setState({ state: 'done', done: measured(), picked: finding.id });
    slice.apply({ there: false, picked: null, at: null, above: false, floor: true, side: 0 });
    expect(useTeamwork.getState()).toMatchObject({ state: 'idle', done: null, picked: null });
  });
});
