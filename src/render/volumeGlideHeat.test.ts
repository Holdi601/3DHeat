import { afterEach, describe, expect, it, vi } from 'vitest';
import { GLIDE_MS } from '../volumes/glide';
import { useVolumeStore, volumeGlides } from '../volumes/store';
import type { VolumeDraw } from '../volumes/gpu';
import { Engine } from './engine';

type Seam = { frameVolumes(): VolumeDraw | null };

describe('the heat inside an area someone else in the session moves', () => {
  afterEach(() => vi.restoreAllMocks());

  it('goes there with its outline, a little each frame, and rests at the place', () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const e = Object.assign(Object.create(Engine.prototype), { live: { backend: 'webgl2' }, volumeDraw: null, volumeDrawFrom: null, volumesLive: () => true }) as Seam;
    const s = useVolumeStore.getState();
    s.add({ kind: 'cylinder', x: 0, z: 0, radius: 5, floor: 0, ceil: 10 }, 'Hill');
    s.setFilter('inside');
    const rest = e.frameVolumes();
    // Nothing moves: the same block, nothing drawn anew.
    expect(e.frameVolumes()).toBe(rest);
    const v = useVolumeStore.getState().volumes[0];
    const shape = { ...v.shape, x: 100 } as typeof v.shape;
    volumeGlides.note(v.id, v.shape, shape);
    useVolumeStore.setState({ volumes: [{ ...v, shape }] });
    const at = () => Number(/"x":(-?[\d.]+)/.exec(e.frameVolumes()!.key)![1]);
    const seen = [at()];
    for (let i = 0; i < 20; i++) {
      now += GLIDE_MS / 15;
      seen.push(at());
    }
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(100);
    expect(Math.max(...seen.slice(1).map((x, i) => x - seen[i]))).toBeLessThan(10);
    expect(e.frameVolumes()).toBe(e.frameVolumes());
  });
});
