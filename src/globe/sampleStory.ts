/** The example story: how many people live as far from the equator as Germany does, north and south, and nearer to it. */

import { t } from '../i18n';
import type { GlobeCamera } from './camera';
import { loadPeople, needRegions } from './layerActions';
import { useGlobeLayers } from './layerStore';
import { lookOf, type StepLook, type StoryStep } from './story';
import { playStory, useStory } from './storyStore';

const R = Math.PI / 180;

export async function sampleStory(): Promise<void> {
  await loadPeople();
  await needRegions('countries');
  const s = useGlobeLayers.getState();
  if (!s.data) return;
  const home = s.regions.countries?.find((r) => r.a3 === 'DEU');
  if (!home) return;
  const [south, north] = home.lats;
  const wide = north - south;
  const base: StepLook = { ...lookOf(s), mode: 'columns', base: 'dark', names: false, height: { kind: 'sum', column: 0 }, colour: null, order: null, values: null, lat: null, lon: null, ring: null, picked: [], onlyPicked: false, compare: null, countries: { ...s.countries, show: false, set: 'countries' } };
  const view = (lat: number, lon: number, range: number, tilt = 0): GlobeCamera => ({ lat, lon, height: 0, range, heading: 0, tilt: tilt * R });
  const step = (key: string, camera: GlobeCamera, look: Partial<StepLook>, travel = 4, stay = 5): StoryStep => ({ title: t(`globe.sample.${key}.title`), text: t(`globe.sample.${key}.text`), camera, travel, stay, look: { ...base, ...look }, labels: [] });
  const id = home.id;
  const steps = [
    step('all', view(25, 60, 15_000_000), {}),
    step('home', view(50, 12, 4_200_000, 38), { lat: [south, north], picked: [id] }),
    step('round', view(47, -100, 7_000_000, 8), { lat: [south, north], picked: [id], compare: { mode: 'lat', at: { [id]: [home.at[1], -100] } } }, 6),
    step('warm', view(24, 88, 6_000_000, 18), { lat: [27 - wide, 27], picked: [id], compare: { mode: 'free', at: { [id]: [27 - wide / 2, 84] } } }, 7),
    step('south', view(-46, -70, 7_000_000, 5), { lat: [-north, -south], picked: [id], compare: { mode: 'free', at: { [id]: [-home.at[1], -70] } } }, 7),
  ];
  steps[1].labels = [{ text: home.name, lat: home.at[1], lon: home.at[0] }];
  useStory.getState().set({ story: { steps, source: '', total: true } });
  playStory(0);
}
