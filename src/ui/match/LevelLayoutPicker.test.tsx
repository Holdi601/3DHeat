/** Battles of several modes loaded: no mode's areas lie on the ground, and the picker still offers each of them. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseLevelLayouts } from '../../match/levelLayouts';
import { NO_LAYOUT, shownLayout, useLevelLayouts } from '../../state/levelLayoutsStore';

vi.mock('../../render/levelLayoutSource', () => ({ levelIdOfLevel: () => ({ game: 'testgame', level: 'testmap' }) }));
vi.mock('../../state/levelLayoutsStore', async (orig) => {
  const real = (await orig()) as typeof import('../../state/levelLayoutsStore');
  return { ...real, useLevelLayouts: Object.assign((f: (s: ReturnType<typeof real.useLevelLayouts.getState>) => unknown) => f(real.useLevelLayouts.getState()), real.useLevelLayouts) };
});
const { LevelLayoutPicker } = await import('./LevelLayoutPicker');

const doc = parseLevelLayouts({
  format: '3dheat-layouts',
  version: 1,
  game: 'testgame',
  level: 'testmap',
  layouts: [
    { id: 'Dom', name: 'Domination', mode: 'Dom', objectives: [] },
    { id: 'Bttl', name: 'Battle', mode: 'Bttl', objectives: [] },
  ],
})!;
const html = () => renderToStaticMarkup(createElement(LevelLayoutPicker));
const id = () => shownLayout('testgame', 'testmap')?.id ?? null;

describe('the layout picker', () => {
  beforeEach(() => {
    expect(doc).toBeTruthy();
    useLevelLayouts.setState({ docs: {}, chosen: {}, modes: [], rev: 0 });
    useLevelLayouts.getState().add(doc);
  });

  it('shows none for several modes, says why, and a picked one is drawn', () => {
    useLevelLayouts.getState().setModes(['Dom', 'Bttl']);
    expect(id()).toBeNull();
    expect(html()).toMatch(/<option value="-" selected="">None<\/option>.*Domination.*Battle/);
    expect(html()).toContain('several modes');
    useLevelLayouts.getState().choose(Object.keys(useLevelLayouts.getState().docs)[0], 'Dom');
    expect(id()).toBe('Dom');
    expect(html()).not.toContain('several modes');
  });

  it('shows the mode of battles of one mode, and none when picked', () => {
    useLevelLayouts.getState().setModes(['Bttl']);
    expect(id()).toBe('Bttl');
    useLevelLayouts.getState().choose(Object.keys(useLevelLayouts.getState().docs)[0], NO_LAYOUT);
    expect(id()).toBeNull();
    expect(html()).not.toContain('several modes');
  });
});
