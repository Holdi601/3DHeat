import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDataHandoff } from '../../session/dataRefs';
import { useReopen } from '../../data/fileHandles';
import { useLibrary } from '../../library/store';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { takeFiles } from '../panels/OpenData';
import { filesGoTo, openCommands, runOpen } from './openCommands';
import { registerSection } from './sections';

afterEach(() => {
  useRaceStore.setState({ tab: 'heat' });
  useReopen.setState({ offer: 'none', count: 0 });
  useLibrary.setState({ open: false });
  useStore.setState((s) => ({ load: { ...s.load, active: false } }));
  vi.useRealTimers();
});

describe('the ways to open something', () => {
  it('are one list, the same on every tab, each with words, an icon and something to do', () => {
    for (const tab of ['heat', 'match', 'race', 'plan', 'vehicle', 'globe'] as const) {
      useRaceStore.setState({ tab });
      const list = openCommands(null);
      expect(list.map((c) => c.id)).toEqual(['files', 'folder', 'map', 'session', 'together', 'live', 'library', 'extractors', 'games', 'mass']);
      // Words, not a message key.
      for (const c of list) expect(c.label, c.id).toMatch(/^[^.]+( .*)?[^.]*…?$/);
    }
    expect(openCommands(null).find((c) => c.id === 'library')?.keys).toBe('Ctrl+O');
  });

  it('offers what was open before, marked as such', () => {
    useReopen.setState({ offer: 'ask', count: 2 });
    const re = openCommands(null).find((c) => c.id === 'reopen');
    expect(re).toMatchObject({ recent: true });
    expect(re!.label).toContain('2');
  });

  it('sends files where the tab reads them', () => {
    expect(filesGoTo('heat', false)).toBe('source');
    expect(filesGoTo('match', true)).toBe('source');
    expect(filesGoTo('vehicle', false)).toBe('source');
    expect(filesGoTo('race', true)).toBe('laps');
    expect(filesGoTo('globe', false)).toBe('coordinates');
    expect(filesGoTo('globe', true)).toBe('source');
    expect(filesGoTo('plan', false)).toBe('plan');
  });

  it('runs one by id, and none while it cannot be done', () => {
    expect(runOpen(null, 'library')).toBe(true);
    expect(useLibrary.getState().open).toBe(true);
    useStore.setState((s) => ({ load: { ...s.load, active: true } }));
    expect(runOpen(null, 'files')).toBe(false);
    expect(runOpen(null, 'reopen')).toBe(false);
  });

  it('are in the command palette', () => {
    expect(readFileSync(join(__dirname, 'commands.ts'), 'utf8')).toContain('openCommands(engine)');
  });
});

describe('files taken on a tab without a Source panel', () => {
  // Files picked on the Tactics tab ("Load the replay") or from the Library over Race went nowhere:
  // nobody was there to take them (2026-12-21).
  it('open the Heatmap and wait for its Source panel', async () => {
    const files = [{ file: new File(['x'], 'made-up.csv'), relativePath: 'made-up.csv' }];
    for (const tab of ['race', 'plan', 'globe'] as const) {
      useRaceStore.setState({ tab });
      const before = useDataHandoff.getState().nonce;
      const taken = takeFiles(files);
      // (What the files are is looked at first.)
      await vi.waitFor(() => expect(useRaceStore.getState().tab).toBe('heat'));
      await new Promise((r) => setTimeout(r, 60));
      expect(useDataHandoff.getState().nonce, 'handed over before the panel was there').toBe(before);
      const gone = registerSection('heat.sourcePanel.title', () => {});
      await taken;
      expect(useDataHandoff.getState().nonce).toBe(before + 1);
      gone();
    }
  });

  it('stay on a tab that has one', async () => {
    const gone = registerSection('heat.sourcePanel.title', () => {});
    for (const tab of ['match', 'vehicle'] as const) {
      useRaceStore.setState({ tab });
      await takeFiles([{ file: new File(['x'], 'made-up.csv'), relativePath: 'made-up.csv' }]);
      expect(useRaceStore.getState().tab).toBe(tab);
    }
    gone();
  });
});
