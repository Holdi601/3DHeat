/** The World map's story as it is being made, played or written to a video. */

import { create } from 'zustand';
import type { GlobeCamera } from './camera';
import { useGlobeLayers } from './layerStore';
import { EMPTY_STORY, lookOf, readStory, startOf, storySeconds, type Story, type StoryStep } from './story';

const KEY = 'heat3d.globe.story';

/** What the view (`GlobeView.tsx`) offers the recorder. */
export interface Stage {
  camera(): GlobeCamera;
  /** Shows a moment at a size of its own and answers with the finished picture, everything loaded; `late` when not all came in time. */
  picture(t: number, width: number, height: number): Promise<{ canvas: OffscreenCanvas; late: boolean }>;
  /** Back to the window's size. */
  done(): void;
}

interface StoryState {
  story: Story;
  /** The story a new or opened one took the place of, to go back to; this visit only. */
  before: Story | null;
  /** Seconds into it; null: not shown. */
  at: number | null;
  playing: boolean;
  recording: { frame: number; total: number; late: number } | null;
  error: string | null;
  stage: Stage | null;
  set: (p: Partial<Omit<StoryState, 'set'>>) => void;
  patch: (p: Partial<Story>) => void;
  patchStep: (i: number, p: Partial<StoryStep>) => void;
  /** Another story in place of this one. */
  replace: (story: Story) => void;
  /** The one before it again. */
  goBack: () => void;
}

function load(): Story {
  try {
    return readStory(localStorage.getItem(KEY) ?? '', lookOf(useGlobeLayers.getState())) ?? EMPTY_STORY;
  } catch {
    return EMPTY_STORY;
  }
}

export const useStory = create<StoryState>((set, get) => ({
  story: load(),
  before: null,
  at: null,
  playing: false,
  recording: null,
  error: null,
  stage: null,
  set: (p) => set(p),
  patch: (p) => set({ story: { ...get().story, ...p } }),
  patchStep: (i, p) => set({ story: { ...get().story, steps: get().story.steps.map((s, k) => (k === i ? { ...s, ...p } : s)) } }),
  replace: (story) => set({ story, before: get().story.steps.length ? get().story : get().before, at: null, playing: false, error: null }),
  goBack: () => {
    const { story, before } = get();
    if (before) set({ story: before, before: story.steps.length ? story : null, at: null, playing: false, error: null });
  },
}));

useStory.subscribe((s, p) => {
  if (s.story === p.story) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ kind: 'heat3d-globe-story', version: 1, story: s.story }));
  } catch {
    // Private mode: the story lasts this visit.
  }
});

export function playStory(from?: number): void {
  const { story, at } = useStory.getState();
  if (!story.steps.length) return;
  const end = storySeconds(story);
  const start = from ?? (at !== null && at < end - 0.05 ? at : 0);
  useStory.getState().set({ at: start, playing: true, error: null });
}

export const showStep = (i: number): void => useStory.getState().set({ at: startOf(useStory.getState().story, i), playing: false });
