import { afterEach, describe, expect, it } from 'vitest';
import { adoptClips, clipsFor, dropClips, setClipBuilder, setClipSources } from './clipSets';
import type { FigureMesh } from './instances';
import type { Template } from './kit';
import { poseStore } from './poseStore';
import { POSE_ROW, POSE_WORDS, type PoseSet } from './clipFigure';

const NAME = 'hero@model:madeup:bramblewick';
const source = new Map([[NAME, { model: '/m', tag: '1', clips: '/c', names: {} }]]);
const build = {} as Template;
const mesh = { id: 1 } as FigureMesh;
const set: PoseSet = { joints: 4, clips: {}, rows: 1, data: new Uint16Array(POSE_ROW * POSE_WORDS) };

afterEach(() => {
  dropClips(NAME);
  setClipSources(new Map());
  setClipBuilder(null);
  poseStore.uploader(false);
});

describe('figures with their own clips', () => {
  it('asks once, and is drawn with them only when everything is there', () => {
    const asks: string[] = [];
    setClipBuilder((n) => asks.push(n));
    expect(clipsFor(NAME, build)).toBeNull();
    expect(asks).toEqual([]);
    setClipSources(source);
    clipsFor(NAME, build);
    clipsFor(NAME, build);
    expect(asks).toEqual([NAME]);
    adoptClips(NAME, { set, meshes: new Map([[build, mesh]]) });
    poseStore.uploader(true);
    // Its poses are not in the texture yet: the built movement.
    expect(clipsFor(NAME, build)).toBeNull();
    [...poseStore.next()];
    expect(clipsFor(NAME, build)).toMatchObject({ mesh, base: 0 });
    // A build with no mesh of its own (the tiny one) moves as built.
    expect(clipsFor(NAME, {} as Template)).toBeNull();
    // The finest build, close to the camera, has none of its own: moved as the full one, not by the built walk.
    expect(clipsFor(NAME, {} as Template, build)).toMatchObject({ mesh, base: 0 });
  });

  it('is asked for again after it was let go', () => {
    const asks: string[] = [];
    setClipBuilder((n) => asks.push(n));
    setClipSources(source);
    clipsFor(NAME, build);
    dropClips(NAME);
    clipsFor(NAME, build);
    expect(asks).toHaveLength(2);
  });
});
