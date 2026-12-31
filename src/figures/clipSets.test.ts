import { afterEach, describe, expect, it } from 'vitest';
import { adoptClips, clipsFor, dropClips, holdsByClips, personClipsHere, setClipBuilder, setClipSources } from './clipSets';
import { heldName } from './heldName';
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

  it('a person holding one thing and another has the poses once, let go with the last of them', () => {
    const [gun, saw] = [heldName(NAME, 'item@model:madeup:gun'), heldName(NAME, 'item@model:madeup:saw')];
    setClipSources(source);
    // No joint for their hand: not drawn with clips while they hold a thing.
    expect(holdsByClips(gun)).toBe(false);
    setClipSources(new Map([[NAME, { ...source.get(NAME)!, hand: 'palm' }]]));
    expect(holdsByClips(gun) && holdsByClips(NAME)).toBe(true);
    poseStore.uploader(true);
    const again: PoseSet = { ...set, data: set.data.slice() };
    adoptClips(gun, { set, meshes: new Map([[build, mesh]]) });
    adoptClips(saw, { set: again, meshes: new Map([[build, mesh]]) });
    expect(personClipsHere(saw)).toBe(true);
    clipsFor(gun, build);
    [...poseStore.next()];
    expect(clipsFor(gun, build)).toMatchObject({ set, base: 0 });
    // Drawn at once: its poses are the ones there.
    expect(clipsFor(saw, build)).toMatchObject({ set, base: 0 });
    dropClips(gun);
    expect(clipsFor(saw, build)).toMatchObject({ base: 0 });
    dropClips(saw);
    expect(poseStore.wanted).toBe(false);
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
