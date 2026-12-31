import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { datasetOf } from '../nearmiss/fixture';
import { globeInSession } from '../session/viewSlicesGlobe';
import { useStore } from '../state/store';
import type { Dataset, GeoReference } from '../state/types';
import type { Gl } from './glCommon';
import { UnitsLayer } from './unitsLayer';
import { useGlobeUnits } from './unitsStore';

vi.mock('./unitsGl', () => ({ UnitsGl: class { setTrails() {} dispose() {} } }));
vi.mock('../render/webgl2/figures', () => ({ GlFigures: class { release() {} dispose() {} } }));

const GEO = { lat0: 47.5, lon0: 8.5, projection: 'tangent-plane', east: 'x', north: 'z', up: 'y' } as GeoReference;
const match = (): Dataset => {
  const d = datasetOf([{ time: 0, who: 'a' }, { time: 100, who: 'a', x: 500 }], {}) as Dataset;
  return Object.assign(d, { geo: GEO, teamId: null, teamLabels: [], timeRange: [0, 100], bounds: { minX: 0, maxX: 500, minY: 0, maxY: 0, minZ: 0, maxZ: 0 } });
};

beforeEach(() => {
  useStore.setState({ dataset: match() });
  useStore.getState().seek(20);
  useStore.getState().setPlaying(true);
});
afterEach(() => {
  useStore.setState({ dataset: null });
  useStore.getState().setPlaying(false);
  globeInSession(() => false, () => false);
});

/** The World map opened, played on to 60 s, closed. */
function visit(): boolean {
  const layer = new UnitsLayer({} as Gl, () => {});
  expect(useGlobeUnits.getState()).toMatchObject({ at: 20, playing: true });
  const rests = !useStore.getState().timeline.playing;
  // As its first frame does.
  Object.assign(layer, { d: useStore.getState().dataset });
  useGlobeUnits.getState().set({ at: 60 });
  layer.dispose();
  return rests;
}

it('alone, the match rests while the globe plays it, and goes on from there', () => {
  expect(visit()).toBe(true);
  expect(useStore.getState().timeline).toMatchObject({ playing: true, playhead: 60 });
});

// Who goes along with the others is on the globe with them (`globeTogether.test.ts`); this one goes their own way.
it('in a session the match everybody watches neither stops nor jumps for one who looks at the globe alone', () => {
  globeInSession(() => false, () => true);
  const seeks = useStore.getState().timeline.seekNonce;
  expect(visit()).toBe(false);
  expect(useStore.getState().timeline).toMatchObject({ playing: true, playhead: 20, seekNonce: seeks });
});
