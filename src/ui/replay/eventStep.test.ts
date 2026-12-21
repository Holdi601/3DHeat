import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import type { Engine } from '../../render/engine';
import { useRaceStore } from '../../state/raceStore';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { hitIndex, placesOf, shortcut } from '../shell/shortcuts';
import { viewActions } from '../viewShortcuts';
import { hasEvents, shownEventTimes, stepEvent } from './eventStep';

/** Two matches, a kill at 10 and 30 in the first, at 20 in the second. */
function data(events = true): Dataset {
  const kinds = [0, 1, 0, 1, 1];
  const attrs: AttributeColumn[] = events ? [{ name: 'event', kind: 'category', data: Uint32Array.from(kinds), categories: ['', 'kill'], min: 0, max: 1 } as unknown as AttributeColumn] : [];
  const n = kinds.length;
  const zero = () => new Float32Array(n);
  return {
    name: 'made up',
    count: n,
    px: Float32Array.of(0, 1, 2, 3, 4),
    py: zero(),
    pz: zero(),
    time: Float32Array.of(0, 10, 15, 20, 30),
    sessionId: Uint32Array.of(0, 0, 0, 1, 0),
    personId: null,
    personLabels: [],
    attrs,
    timeRange: [0, 40],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 4, maxY: 0, maxZ: 0 },
  } as unknown as Dataset;
}

const at = () => useStore.getState().timeline.playhead;
const put = (d: Dataset | null, session = -1) => useStore.setState((s) => ({ dataset: d, team: { ...s.team, session }, timeline: { ...s.timeline, playhead: 0 } }));

// The toasts time themselves with the page's clock.
beforeAll(() => void vi.stubGlobal('window', globalThis));

afterEach(() => {
  put(null);
  useRaceStore.setState({ tab: 'heat' });
});

describe('the next and the previous event', () => {
  it('goes through the events of the match played, both ways, in a heat view as in the replay', async () => {
    put(data(), 0);
    useReplayStore.setState({ eventKinds: ['kill'] });
    for (const mode of ['heat-simple', 'team'] as const) {
      useStore.setState((s) => ({ mode, timeline: { ...s.timeline, playhead: 0 } }));
      expect(await stepEvent(null, true)).toBe(true);
      expect(at()).toBe(10);
      expect(await stepEvent(null, true)).toBe(true);
      // The other match's kill at 20 is not this match's.
      expect(at()).toBe(30);
      expect(await stepEvent(null, true)).toBe(false);
      expect(await stepEvent(null, false)).toBe(true);
      expect(at()).toBe(10);
    }
    expect(shownEventTimes()).toEqual([10, 30]);
    put(data(), -1);
    expect(shownEventTimes()).toEqual([10, 20, 30]);
  });

  it('leaves the camera of a heat view alone', async () => {
    put(data(), 0);
    useStore.setState({ mode: 'heat-simple' });
    // Any use of the engine's camera would throw: only the clock is read.
    const engine = { live: { playhead: 0 } } as unknown as Engine;
    expect(await stepEvent(engine, true)).toBe(true);
    expect(at()).toBe(10);
  });

  it('says there is nothing without events', async () => {
    put(data(false));
    expect(hasEvents(useStore.getState().dataset)).toBe(false);
    expect(await stepEvent(null, true)).toBe(false);
    expect(hasEvents(null)).toBe(false);
  });

  it('is one action with a key and a palette entry on the Heatmap, Match and Race tabs', () => {
    const acts = viewActions(null);
    for (const [id, code] of [['nextEvent', 'PageDown'], ['prevEvent', 'PageUp']] as const) {
      expect(typeof acts[id]).toBe('function');
      expect(placesOf(shortcut(id)!)).toEqual(['heat', 'match', 'race']);
      expect(hitIndex(id, { code, key: code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false })).toBe(0);
      expect(readFileSync(join(__dirname, '../shell/commands.ts'), 'utf8')).toContain(`action('${id}'`);
    }
  });
});
