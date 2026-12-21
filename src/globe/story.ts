/**
 * A story on the World map: saved views one after another, each with its
 * title, a sentence, the area it counts and how things are shown. Between two
 * of them the camera flies smoothly and the band, the copies of shapes and
 * the heights move along, so the total counts on the way. The same steps play
 * live and are written to a video frame by frame.
 */

import { flight, type GlobeCamera } from './camera';
import { VALUE_LOOK } from './choropleth';
import { NO_FILTER } from './data';
import { WGS84 } from './geodesy';
import type { LayerState } from './layerStore';

/** What a step keeps of how the map looks. */
export const KEPT = ['mode', 'traffic', 'base', 'names', 'look', 'countries', 'height', 'colour', 'order', 'values', 'picked', 'onlyPicked', 'lat', 'lon', 'ring', 'compare', 'trackFilter'] as const;
export type StepLook = Pick<LayerState, (typeof KEPT)[number]>;

export interface StoryStep {
  title: string;
  /** A sentence; {total}, {share} and {all} are filled with what is counted. */
  text: string;
  camera: GlobeCamera;
  /** Seconds of flight to it, and there. */
  travel: number;
  stay: number;
  look: StepLook;
  /** Places named on the globe. */
  labels: Array<{ text: string; lat: number; lon: number }>;
}

export interface Story {
  steps: StoryStep[];
  /** Where the figures come from, shown all along. */
  source: string;
  /** Show the large total. */
  total: boolean;
}

export const EMPTY_STORY: Story = { steps: [], source: '', total: true };

export const lookOf = (s: LayerState): StepLook => structuredClone(Object.fromEntries(KEPT.map((k) => [k, s[k]]))) as StepLook;

export const storySeconds = (s: Story): number => s.steps.reduce((a, x, i) => a + (i ? x.travel : 0) + x.stay, 0);

/** Which step it is at a time, and how far the flight to it has come (1: there). */
export function whenIs(s: Story, t: number): { step: number; share: number; into: number } {
  let at = Math.max(0, t);
  for (let i = 0; i < s.steps.length; i++) {
    const travel = i ? s.steps[i].travel : 0;
    if (at < travel) return { step: i, share: at / travel, into: 0 };
    at -= travel;
    if (at < s.steps[i].stay || i === s.steps.length - 1) return { step: i, share: 1, into: at };
    at -= s.steps[i].stay;
  }
  return { step: 0, share: 1, into: 0 };
}

/** The start of a step, once it is reached. */
export function startOf(s: Story, step: number): number {
  let t = 0;
  for (let i = 0; i < step; i++) t += (i ? s.steps[i].travel : 0) + s.steps[i].stay;
  return t + (step ? s.steps[step].travel : 0);
}

const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/** How things look between two steps: numbers move, everything else is the later step's from the start. */
export function lookBetween(a: StepLook, b: StepLook, k: number): StepLook {
  if (k >= 1) return b;
  const e = k * k * (3 - 2 * k);
  const out: StepLook = { ...b };
  if (a.lat && b.lat) out.lat = [mix(a.lat[0], b.lat[0], e), mix(a.lat[1], b.lat[1], e)];
  if (a.lon && b.lon) out.lon = [mix(a.lon[0], b.lon[0], e), mix(a.lon[1], b.lon[1], e)];
  if (a.look.height !== b.look.height) out.look = { ...b.look, height: mix(a.look.height, b.look.height, e) };
  if (a.traffic.height !== b.traffic.height) out.traffic = { ...b.traffic, height: mix(a.traffic.height, b.traffic.height, e) };
  if (a.values && b.values && a.values.raised !== b.values.raised) out.values = { ...b.values, raised: mix(a.values.raised, b.values.raised, e) };
  if (a.compare && b.compare && a.compare.mode === b.compare.mode && a.compare.mode !== 'view') {
    const at = { ...b.compare.at };
    for (const id of Object.keys(at)) {
      const p = a.compare.at[id];
      if (!p) continue;
      const d = ((((at[id][1] - p[1] + 180) % 360) + 360) % 360) - 180;
      at[id] = [mix(p[0], at[id][0], e), p[1] + d * e];
    }
    out.compare = { ...b.compare, at };
  }
  return out;
}

export interface StoryMoment {
  step: number;
  camera: GlobeCamera;
  look: StepLook;
  /** How clearly the step's words show, 0 to 1. */
  words: number;
}

export function storyAt(s: Story, t: number): StoryMoment | null {
  if (!s.steps.length) return null;
  const { step, share, into } = whenIs(s, t);
  const b = s.steps[step];
  const a = s.steps[Math.max(0, step - 1)];
  const left = step === s.steps.length - 1 ? Infinity : b.stay - into;
  return {
    step,
    camera: share >= 1 ? b.camera : flight(WGS84, a.camera, b.camera, share),
    look: share >= 1 ? b.look : lookBetween(a.look, b.look, share),
    // The words come as the flight ends and go as the next begins.
    words: share < 1 ? Math.max(0, (share - 0.75) / 0.25) : Math.min(1, left / 0.4),
  };
}

/** A story from a file, checked: anything missing gets what it is without one. */
export function readStory(text: string, now: StepLook): Story | null {
  try {
    const v = JSON.parse(text) as { kind?: string; story?: Partial<Story> };
    if (v.kind !== 'heat3d-globe-story' || !Array.isArray(v.story?.steps)) return null;
    const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
    const steps = v.story.steps.map((x): StoryStep => {
      const c = (x.camera ?? {}) as Partial<GlobeCamera>;
      const l = (x.look ?? {}) as Partial<StepLook>;
      return {
        title: String(x.title ?? ''),
        text: String(x.text ?? ''),
        camera: { lat: num(c.lat, 30), lon: num(c.lon, 10), height: num(c.height, 0), range: Math.max(25, num(c.range, 18_000_000)), heading: num(c.heading, 0), tilt: num(c.tilt, 0) },
        travel: Math.max(0.1, num(x.travel, 4)),
        stay: Math.max(0.1, num(x.stay, 4)),
        look: { ...now, ...NO_AREA, ...l, look: { ...now.look, ...l.look }, traffic: { ...now.traffic, ...l.traffic }, countries: { ...now.countries, ...l.countries }, values: l.values ? { ...VALUE_LOOK, ...l.values } : null },
        labels: Array.isArray(x.labels) ? x.labels.filter((q) => typeof q?.text === 'string' && Number.isFinite(q.lat) && Number.isFinite(q.lon)) : [],
      };
    });
    return { steps, source: String(v.story.source ?? ''), total: v.story.total !== false };
  } catch {
    return null;
  }
}
const NO_AREA = { picked: [] as string[], lat: NO_FILTER.lat, lon: NO_FILTER.lon, ring: NO_FILTER.ring, compare: null };

export const writeStory = (s: Story): string => JSON.stringify({ kind: 'heat3d-globe-story', version: 1, story: s }, null, 1);
