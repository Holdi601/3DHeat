import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '../../session/store';
import { useStore } from '../../state/store';
import { synthRounds } from '../../match/roundsSynth';
import { OverlayAlone } from './OutAsk';

// Whatever is on screen is such an overlay.
vi.mock('../../overlay/lean/load', () => ({ leanOverlayOf: (d: unknown) => d }));

// (A page rendered to text reads a store's first state.)
const show = (dataset: object | null, state: 'off' | 'joined') => {
  Object.assign(useStore.getInitialState(), { dataset });
  Object.assign(useSessionStore.getInitialState(), { state });
  return renderToStaticMarkup(<OverlayAlone />);
};
afterEach(() => void show(null, 'off'));

it('says that nobody else sees the overlay of many matches, in a session only', () => {
  const dataset = synthRounds('cs2', [{ name: 'a', rounds: [{ won: 0, reason: 'x', kills: [[0, 5]] }] }]);
  expect(show(dataset, 'off')).toBe('');
  expect(show(dataset, 'joined')).toContain('overlay-alone');
  expect(show(null, 'joined')).toBe('');
});
