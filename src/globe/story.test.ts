import { describe, expect, it } from 'vitest';
import type { StepLook, Story, StoryStep } from './story';
import { lookBetween, lookOf, readStory, startOf, storyAt, storySeconds, whenIs, writeStory } from './story';
import { useGlobeLayers } from './layerStore';
import { useStory } from './storyStore';
import { drawStory, fillWords, wrapText, type StoryWords } from './storyPicture';

const now = lookOf(useGlobeLayers.getState());
const step = (lat: number, look: Partial<StepLook> = {}, travel = 4, stay = 2): StoryStep => ({ title: `at ${lat}`, text: '', camera: { lat, lon: 0, height: 0, range: 1e6, heading: 0, tilt: 0 }, travel, stay, look: { ...now, ...look }, labels: [] });
const story: Story = { steps: [step(0, { lat: [0, 10] }), step(40, { lat: [40, 50] }), step(-20)], source: '', total: true };

describe('a story on the globe', () => {
  it('flies and stays for as long as each step says; the first flight is none', () => {
    expect(storySeconds(story)).toBe(2 + 4 + 2 + 4 + 2);
    expect(whenIs(story, 0)).toEqual({ step: 0, share: 1, into: 0 });
    expect(whenIs(story, 4)).toEqual({ step: 1, share: 0.5, into: 0 });
    expect(whenIs(story, 7)).toEqual({ step: 1, share: 1, into: 1 });
    expect(whenIs(story, 99).step).toBe(2);
    for (let i = 0; i < 3; i++) expect(whenIs(story, startOf(story, i))).toMatchObject({ step: i, share: 1, into: 0 });
  });

  it('moves the camera and the band without a jump', () => {
    let last = storyAt(story, 0)!;
    for (let t = 0; t <= 8; t += 1 / 60) {
      const m = storyAt(story, t)!;
      expect(Math.abs(m.camera.lat - last.camera.lat)).toBeLessThan(0.3);
      expect(Math.abs(m.look.lat![0] - last.look.lat![0])).toBeLessThan(0.3);
      expect(Math.abs(m.words - last.words)).toBeLessThan(0.1);
      last = m;
    }
    expect(storyAt(story, 4)!.look.lat).toEqual([20, 30]);
    expect(storyAt(story, 7)!.look).toBe(story.steps[1].look);
  });

  it('slides a shape the short way over the date line', () => {
    const at = (lon: number) => ({ ...now, compare: { mode: 'free' as const, at: { A: [10, lon] as [number, number] } } });
    expect(lookBetween(at(170), at(-170), 0.5).compare!.at.A[1]).toBeCloseTo(180);
  });

  it('comes back from its file as it was, and other files are refused', () => {
    expect(readStory(writeStory(story), now)).toEqual(story);
    expect(readStory('{"kind":"other"}', now)).toBeNull();
    expect(readStory('nonsense', now)).toBeNull();
    // Written by hand with hardly anything in it: still shows.
    const bare = readStory('{"kind":"heat3d-globe-story","story":{"steps":[{"title":"x","camera":{"lat":5}}]}}', now)!;
    expect(bare.steps[0]).toMatchObject({ title: 'x', camera: { lat: 5, range: 18_000_000 }, look: { lat: null, picked: [] } });
  });

  it('is not lost to a new one or an opened file', () => {
    const s = useStory.getState();
    s.set({ story });
    s.replace({ ...story, steps: [] });
    expect(useStory.getState().story.steps).toEqual([]);
    s.goBack();
    expect(useStory.getState()).toMatchObject({ story, before: null });
    const opened = { ...story, source: 'file' };
    s.replace(opened);
    s.goBack();
    expect(useStory.getState()).toMatchObject({ story, before: opened });
  });

  it('fills in what is counted and breaks long sentences', () => {
    const w = { total: '5', of: 'people', area: 'in A', share: '12 % of all', percent: '12', source: '' };
    expect(fillWords('{total} of {share} % {else}', w)).toBe('5 of 12 % {else}');
    expect(wrapText((s) => s.length, 'one two three\nfour', 8)).toEqual(['one two', 'three', 'four']);
  });

  it('draws nothing for a moment whose step the story no longer has', () => {
    const m = storyAt(story, 0)!;
    // Not a single call reaches the canvas: it would throw.
    const ctx = new Proxy({}, { get: () => { throw new Error('drawn'); } }) as unknown as Parameters<typeof drawStory>[0];
    expect(() => drawStory(ctx, {} as Parameters<typeof drawStory>[1], 100, 100, { ...story, steps: [] }, m, {} as StoryWords)).not.toThrow();
  });
});
