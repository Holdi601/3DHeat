/** Two rounds against each other in the heat: the split, its bar, and the step there from a second round in Match. */

import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('location', { search: '?layout=docks' }));

import { buildSplitTable, splitSideCounts } from '../render/filterTables';
import { useStore } from '../state/store';
import type { Dataset } from '../state/types';
import { clickRound, dropGhost, useGhost } from '../ui/docks/ghost';
import { enterReplay } from './enterReplay';
import { compareRounds, roundsOfSplit, roundsToCompare, splitByRounds, takeWatched } from './roundSplit';

/** Two matches of three rounds; round 2 has twice the rows. */
function data(): Dataset {
  const match: number[] = [];
  const round: number[] = [];
  const time: number[] = [];
  for (const m of [0, 1])
    for (const r of [1, 2, 2, 3])
      for (let i = 0; i < 5; i++) {
        match.push(m);
        round.push(r);
        time.push(time.length);
      }
  const n = time.length;
  return {
    id: 'made up', name: 'made up', count: n, time: Float64Array.from(time), timeRange: [0, n],
    px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n), bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 },
    teamId: null, teamLabels: [], teamSizes: null, personId: null, personLabels: [], sessionId: null, sessionLabels: [],
    attrs: [
      { name: 'match', kind: 'category', data: Uint32Array.from(match), categories: ['m1', 'm2'], min: 0, max: 1 },
      { name: 'round', kind: 'number', data: Float32Array.from(round), min: 1, max: 3 },
    ],
  } as unknown as Dataset;
}

beforeEach(() => {
  useStore.setState(useStore.getInitialState(), true);
  dropGhost();
});

describe('two rounds against each other', () => {
  it('are offered only where there are two', () => {
    const d = data();
    expect(roundsToCompare(d)).toEqual({ column: 'round', first: 1, last: 3 });
    expect(roundsToCompare({ attrs: [{ ...d.attrs[1], max: 1 }] })).toBeNull();
    expect(roundsToCompare({ attrs: [] })).toBeNull();
    expect(roundsToCompare(null)).toBeNull();
  });

  it('put one on + and one on −, and leave the others out', () => {
    const d = data();
    expect(splitByRounds(d, 2, 3)).toBe(true);
    const { split, heat } = useStore.getState();
    expect(roundsOfSplit(split, d)).toEqual([2, 3]);
    expect([heat.splitRate, heat.splitShares, heat.splitPer]).toEqual([false, true, 'rows']);
    const c = splitSideCounts(d, 0, d.count, [], null, buildSplitTable(d, split, null));
    expect([c.positive, c.negative]).toEqual([20, 10]);
    expect(roundsOfSplit({ kind: 'range', column: 'round', positive: [1, 2], negative: [3, 3] }, d)).toBeNull();
    expect(roundsOfSplit({ kind: 'teams' }, d)).toBeNull();
  });

  it('come from the second round in Match: that match alone, its whole length, in the heat', () => {
    const d = data();
    useStore.setState({ dataset: d, mode: 'team' });
    useStore.getState().patchTeam({ session: 1 });
    useStore.getState().patchTimeline({ mode: 'play' });
    expect(compareRounds(d, 'm2', 1, 3)).toBe(true);
    const s = useStore.getState();
    expect([s.mode, s.timeline.mode, s.team.session, s.timeline.playing]).toEqual(['heat-difference', 'all', -1, false]);
    expect(s.filters).toEqual([{ kind: 'categories', column: 'match', allowed: [1] }]);
    expect(roundsOfSplit(s.split, d)).toEqual([1, 3]);
  });

  it('lead back with "Players" to the match watched before, not every match at once', () => {
    const d = data();
    // Each round its own match played alone: the heat counts them all, the way back is the one watched.
    useStore.setState({ dataset: d, mode: 'team' });
    useStore.getState().patchTeam({ session: 0 });
    useStore.setState({ dataset: { ...d, attrs: [d.attrs[1]] } as Dataset });
    const one = useStore.getState().dataset!;
    expect(compareRounds(one, 'r1', 1, 3)).toBe(true);
    expect(useStore.getState().team.session).toBe(-1);
    enterReplay();
    expect([useStore.getState().mode, useStore.getState().team.session]).toEqual(['team', 0]);
    // Once: a later visit to the heat and back keeps what is picked then.
    expect(takeWatched(one)).toBeNull();
  });

  it('keep a match picked in the heat meanwhile', () => {
    const d = { ...data(), attrs: [data().attrs[1]] } as Dataset;
    useStore.setState({ dataset: d, mode: 'team' });
    useStore.getState().patchTeam({ session: 0 });
    compareRounds(d, 'r1', 1, 3);
    useStore.getState().patchTeam({ session: 1 });
    enterReplay();
    expect(useStore.getState().team.session).toBe(1);
  });

  it('are named in the bar, and the pair laid over each other is what it starts with', async () => {
    const { DifferenceBar } = await import('../ui/panels/DifferenceBar');
    const d = data();
    useStore.setState({ dataset: d, mode: 'heat-difference' });
    splitByRounds(d, 1, 3);
    // The server's render reads the store as it began.
    const first = useStore.getInitialState();
    const was = { ...first };
    Object.assign(first, useStore.getState());
    const html = renderToStaticMarkup(<DifferenceBar />);
    Object.assign(first, was);
    expect(html).toMatch(/diff-round-plus[\s\S]*<option value="1" selected="">Round 1/);
    expect(html).toMatch(/diff-round-minus[\s\S]*<option value="3" selected="">Round 3/);
    clickRound(d, 4, 2, true);
    useGhost.setState({ pair: [2, 4] });
    dropGhost();
    expect(useGhost.getState().pair).toBeNull();
  });
});
