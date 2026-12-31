/** The line over a match whose map is on its way (2026-12-31, a walk through the real app). */

import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('window', { setTimeout, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true }));

import { t } from '../../i18n';
import { mapTitle } from '../../data/mapNames';
import { oneMapWords } from '../../plugins/extractWords';
import { useMapGet } from '../../plugins/getMap';
import { useRaceStore } from '../../state/raceStore';
import { GettingMap, noteWantedLevel } from './autoLevel';

const now = { plugin: 'Made Up', program: 'heat3d-made-up', map: 'avg_made_up', step: 'getting' as const, error: null };
const line = (over: object = {}) => renderToStaticMarkup(<GettingMap now={{ ...now, ...over }} name={mapTitle('warthunder', now.map)} again={() => {}} />);

describe('the map of the match', () => {
  beforeEach(() => noteWantedLevel('warthunder', 'avg_made_up'));

  it('goes on coming on another tab, and is let go by another match', () => {
    // A look at the Race tab, and the line said "No map under this match" while the map was being written.
    useMapGet.setState({ now });
    for (const tab of ['race', 'plan', 'heat'] as const) useRaceStore.getState().setTab(tab);
    expect(useMapGet.getState().now).toBe(now);
    noteWantedLevel('warthunder', 'avg_another');
    expect(useMapGet.getState().now).toBe(null);
  });

  it('has the name people use', () => {
    expect(line()).toContain('Made Up');
    expect(line()).not.toContain('avg_');
  });

  it('says how far the map is, where its tool tells', () => {
    expect(line({ far: '45 % · 2–4 min left' })).toContain('45 % · 2–4 min left');
    const step = { id: 'avg_made_up', stage: 'build', fraction: 0.45, runLeft: [120, 240] };
    expect(oneMapWords({ running: true, total: 1, step } as never, 'avg_made_up')).toBe('45 % · 2–4 min left');
    // Another map is under way first: its share is not this one's.
    expect(oneMapWords({ running: true, total: 9, step } as never, 'avg_another')).toBe('');
    expect(oneMapWords({ running: true, total: 1 } as never, 'avg_made_up')).toBe('');
  });

  it('asks for the folder where the game was not found, and tries again where something else went wrong', () => {
    const lost = line({ step: 'failed', error: 'x', where: { id: 'made-up', name: 'Made Up' } });
    expect(lost).toContain(t('games.step.where'));
    expect(lost).not.toContain(t('maps.again'));
    expect(line({ step: 'failed', error: 'x' })).toContain(t('maps.again'));
  });
});
