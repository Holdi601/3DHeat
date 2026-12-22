import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { useReplayStore } from '../state/replayStore';
import { useShell } from './shell/shellStore';

beforeAll(() => {
  vi.stubGlobal('window', Object.assign(globalThis, { addEventListener: () => {}, removeEventListener: () => {} }));
});

describe('a folded part says its value on its header', () => {
  it('in the new layout only', async () => {
    const { TacticalLookPanel } = await import('./replay/TacticalLookPanel');
    // A server render reads the stores' first state.
    useReplayStore.getInitialState().look = { ...useReplayStore.getInitialState().look, on: false };
    const shell = useShell.getInitialState();
    const was = shell.layout;
    shell.layout = 'docks';
    expect(renderToStaticMarkup(<TacticalLookPanel />)).toMatch(/class="sec-value"[^>]*>Off</);
    shell.layout = 'classic';
    expect(renderToStaticMarkup(<TacticalLookPanel />)).not.toContain('sec-value');
    shell.layout = was;
  });
});
