import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { synthRounds } from '../match/roundsSynth';
import { useStore } from '../state/store';
import { noteDataFiles } from './dataRefs';
import * as goesOut from './goesOut';
import { answerOut, forgetGoesOut, outHeld, outWaiting, shownKey, useGoesOut } from './goesOut';
import { useSessionStore } from './store';
import { viewMayGo } from './videoGate';

const load = (name: string) => noteDataFiles([new File([name], name)]);

beforeEach(() => {
  forgetGoesOut();
  const m = (id: number, role: 'host' | 'viewer') => ({ id, name: `m${id}`, role, muted: false, mutedUntil: 0, connected: true });
  useSessionStore.setState({ state: 'joined', role: 'host', me: 1, info: null, members: [m(1, 'host'), m(2, 'viewer')] });
});
afterEach(() => {
  useSessionStore.setState({ state: 'off', role: null, me: null, members: [] });
  useStore.setState({ dataset: null });
  noteDataFiles([]);
});

describe("the host's view as video", () => {
  it('goes out with nothing loaded, and with a match only once the host said yes; another match is another question', () => {
    expect(viewMayGo()).toBe(true);
    useStore.setState({ dataset: synthRounds('cs2', [{ name: 'A', rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]) });
    load('a.parquet');
    expect(viewMayGo()).toBe(false);
    // Nobody wants to watch: no question.
    expect(outWaiting(useGoesOut.getState())).toBeNull();
    expect(viewMayGo(true)).toBe(false);
    expect(outWaiting(useGoesOut.getState())?.kind).toBe('video');
    answerOut(shownKey(), false);
    expect(viewMayGo(true)).toBe(false);
    expect(outHeld(useGoesOut.getState())).toHaveLength(1);
    answerOut(shownKey(), true);
    expect(viewMayGo()).toBe(true);
    load('b.parquet');
    expect(viewMayGo()).toBe(false);
    expect(outWaiting(useGoesOut.getState())).toBeNull();
  });

  it('is a question of its own, also for matches the host shared', () => {
    useStore.setState({ dataset: synthRounds('cs2', [{ name: 'A', rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]) });
    load('a.parquet');
    const spy = vi.spyOn(goesOut, 'dataShared').mockReturnValue(true);
    expect(viewMayGo(true)).toBe(false);
    expect(outWaiting(useGoesOut.getState())?.kind).toBe('video');
    spy.mockRestore();
  });
});
