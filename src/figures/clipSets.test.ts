import { afterEach, describe, expect, it } from 'vitest';
import { adoptClips, clipsComing, clipsComingCount, clipsFor, dropClips, holdsByClips, noClips, personClipsHere, setClipBuilder, setClipSources } from './clipSets';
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

  it('a hero waits for its own movements, and only while they can still come (dark sheet, 2026-12-31)', () => {
    const asks: string[] = [];
    // No worker makes any: it moves as built.
    setClipSources(source);
    expect(clipsComing(NAME)).toBe(false);
    setClipBuilder((n) => asks.push(n));
    poseStore.uploader(true);
    expect(clipsComing('tank')).toBe(false);
    expect(clipsComing(NAME) && clipsComing(NAME)).toBe(true);
    expect(asks).toEqual([NAME]);
    expect([clipsComingCount(new Set()), clipsComingCount(new Set([NAME]))]).toEqual([1, 0]);
    adoptClips(NAME, { set, meshes: new Map([[build, mesh]]) });
    // Here, but its poses are not written yet.
    expect(clipsComing(NAME)).toBe(true);
    [...poseStore.next()];
    expect(clipsComing(NAME)).toBe(false);
    expect(clipsComingCount(new Set())).toBe(0);
    // Its poses made room for another's while nobody saw it: it does not vanish for that.
    poseStore.drop(set);
    expect(clipsComing(NAME)).toBe(false);
    // Let go, asked for again, and not to be had: shown as built.
    dropClips(NAME);
    expect(clipsComing(NAME)).toBe(true);
    noClips(NAME);
    expect(clipsComing(NAME)).toBe(false);
    // Those moved by clips all people of a pack share are shown at once.
    setClipSources(new Map([[NAME, { ...source.get(NAME)!, skin: '/s', shared: '/c' }]]));
    expect(clipsComing(NAME)).toBe(false);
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
