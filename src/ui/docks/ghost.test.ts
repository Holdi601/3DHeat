import { beforeEach, describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { clickRound, dropGhost, ghostAt, ghostOf, ghostSteps, useGhost, type GhostTrack } from './ghost';

const run = (g: ReturnType<typeof ghostSteps>): GhostTrack[] => {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};

/** Two people walking along x at 1 a second through two rounds (0 to 10, 20 to 30), a sample a second. */
function data(): Dataset {
  const t: number[] = [];
  const p: number[] = [];
  const s: number[] = [];
  for (let k = 0; k <= 30; k++)
    for (const who of [0, 1]) {
      if (k > 10 && k < 20) continue;
      t.push(k);
      p.push(who);
      s.push(k <= 10 ? 0 : 1);
    }
  const n = t.length;
  return {
    id: 'made up',
    name: 'made up',
    count: n,
    time: Float32Array.from(t),
    personId: Uint32Array.from(p),
    sessionId: Uint32Array.from(s),
    personLabels: ['Juno', 'Nyx'],
    sessionLabels: ['a', 'b'],
    px: Float32Array.from(t),
    py: new Float32Array(n),
    pz: Float32Array.from(p),
    attrs: [],
    timeRange: [0, 30],
  } as unknown as Dataset;
}

beforeEach(() => useGhost.setState({ of: '', round: null, waiting: false }));

describe('picking a second round', () => {
  const d = { id: 'x' } as Dataset;
  const now = () => ghostOf(useGhost.getState(), d);

  it('is a click with Ctrl, and the same again takes it away', () => {
    expect(clickRound(d, 3, 1, false)).toBe(false);
    expect(clickRound(d, 3, 1, true)).toBe(true);
    expect(now()).toBe(3);
    clickRound(d, 4, 1, true);
    expect(now()).toBe(4);
    clickRound(d, 4, 1, true);
    expect(now()).toBeNull();
  });

  it('is the button and then a plain click, once', () => {
    useGhost.setState({ waiting: true });
    expect(clickRound(d, 5, 1, false)).toBe(true);
    expect(now()).toBe(5);
    expect(clickRound(d, 6, 1, false)).toBe(false);
  });

  it('never lies over itself, and is not another recording\'s', () => {
    clickRound(d, 1, 1, true);
    expect(now()).toBeNull();
    clickRound(d, 2, 1, true);
    expect(ghostOf(useGhost.getState(), { id: 'y' })).toBeNull();
    dropGhost();
    expect(now()).toBeNull();
  });
});

describe('where its players were', () => {
  it('is only that round\'s way, and between two samples', () => {
    const [a, b] = run(ghostSteps(data(), { start: 20, end: 30, session: 1 }));
    expect([a.person, b.person]).toEqual([0, 1]);
    expect(a.time[0]).toBe(20);
    expect(a.time.at(-1)).toBe(30);
    const out = { x: 0, y: 0, z: 0 };
    expect(ghostAt(b, 22.5, out)).toBe(true);
    expect(out).toEqual({ x: 22.5, y: 0, z: 1 });
    expect(ghostAt(b, 19, out)).toBe(false);
    expect(ghostAt(b, 31, out)).toBe(false);
  });

  it('is nowhere in a long gap', () => {
    const g: GhostTrack = { person: 0, time: Float64Array.of(0, 1, 9), at: Float32Array.of(0, 0, 0, 1, 0, 0, 9, 0, 0) };
    const out = { x: 0, y: 0, z: 0 };
    expect(ghostAt(g, 5, out)).toBe(false);
    expect(ghostAt(g, 0.5, out)).toBe(true);
  });
});
