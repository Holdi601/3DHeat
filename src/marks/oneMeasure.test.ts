/** One Measure and one Draw, however they are asked for: the key, the quick bar, the palette, the panel's switch, on every tab. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useMarks } from '../session/marks';
import { usePlanStore } from '../state/planStore';
import { useRaceStore } from '../state/raceStore';
import { viewActions } from '../ui/viewShortcuts';

const source = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

// The toasts time themselves with the page's clock.
beforeAll(() => void vi.stubGlobal('window', globalThis));

afterEach(() => {
  useRaceStore.setState({ tab: 'heat' });
  useMarks.getState().setTool('off');
  usePlanStore.getState().setTool('select');
});

describe('one measuring tool', () => {
  it('is taken in hand and put down by the same action on every tab but the board', () => {
    const acts = viewActions(null);
    for (const tab of ['heat', 'match', 'race', 'vehicle'] as const) {
      useRaceStore.setState({ tab });
      acts.markMeasure(null, -1);
      expect(useMarks.getState().tool, tab).toBe('measure');
      acts.markMeasure(null, -1);
      expect(useMarks.getState().tool, tab).toBe('off');
    }
  });

  it('is the board’s own on the Tactics tab, from a click as from the key', () => {
    const acts = viewActions(null);
    useRaceStore.setState({ tab: 'plan' });
    for (const [id, tool] of [['markMeasure', 'measure'], ['markPin', 'note'], ['markErase', 'erase'], ['markDraw', 'draw']] as const) {
      acts[id](null, -1);
      expect(usePlanStore.getState().tool, id).toBe(tool);
    }
    expect(useMarks.getState().tool).toBe('off');
  });

  it('is worked by nothing else: the quick bar, the palette and the panel go through the tool, the engine follows it', () => {
    expect(source('ui/shell/QuickBar.tsx')).toContain("runShortcut('markMeasure')");
    expect(source('ui/shell/commands.ts')).toContain("markTool('markMeasure')");
    for (const f of ['ui/panels/MeasurePanel.tsx', 'ui/shell/QuickBar.tsx', 'ui/shell/commands.ts']) expect(source(f)).not.toMatch(/measureEnabled/);
    expect(source('ui/marks/MarksOverlay.tsx')).toMatch(/engine\.measureEnabled = tool === 'measure'/);
  });
});
