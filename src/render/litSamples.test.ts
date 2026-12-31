import { afterEach, expect, it } from 'vitest';
import { drawnFilters, useLit } from '../state/litStore';
import type { Dataset, FilterSpec } from '../state/types';
import { Engine } from './engine';
import { SampleBoxes } from './sampleBoxes';

afterEach(() => useLit.setState({ lit: null }));

/** The raw samples are kept from frame to frame: pointing at a bar of a chart, and letting go, are another choice of whom they show. */
it('the raw samples show whom a chart lights while it is pointed at, and everybody again after', () => {
  const dataset = {
    count: 4,
    persons: ['a', 'b'],
    personId: Uint16Array.of(0, 1, 0, 1),
    personTeam: Int16Array.of(0, 1),
    px: Float32Array.of(0, 1, 2, 3),
    py: new Float32Array(4),
    pz: new Float32Array(4),
    yaw: null,
    pitch: null,
  } as unknown as Dataset;
  const sampleBoxes = new SampleBoxes();
  const cursor = { colourRev: 0, personColours: new Float32Array(6) };
  const engine = Object.assign(Object.create(Engine.prototype), { dataset, cursor, sampleBoxes, volumesLive: () => false, cutNow: null, underNow: null }) as any;
  const s = { teamVisibility: {}, filters: [] as FilterSpec[], team: { unitsHidden: [] } };
  const renderer = { gpuBudgetBytes: 1e9, gpuBytesUsed: 0 };
  const drawn = () => {
    const shown = engine.personVisibility(s.teamVisibility, drawnFilters(s.filters));
    engine.frameSamples(s, renderer, { list: null, lo: 0, hi: 4 }, shown);
    return sampleBoxes.draws.reduce((n, d) => n + d.count, 0);
  };
  expect(drawn()).toBe(4);
  useLit.setState({ lit: { filter: { kind: 'teams', allowed: [0] }, label: '', from: '' } });
  expect(drawn()).toBe(2);
  useLit.setState({ lit: null });
  expect(drawn()).toBe(4);
});
