// The way back out of the Library and the app window's X (user 2026-12-20: "I went to the Library, found no way
// back, pressed X and that closed the whole program").
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useLibrary } from '../../library/store';
import { libraryBack } from '../../library/LibraryView';
import { useSessionStore } from '../../session/store';
import { useStore } from '../../state/store';
import { closeStep, onCloseAsked, quitText } from './closeAsk';
import { shellKeyDown } from './keys';
import { useShell } from './shellStore';

// The toasts' timers.
if (typeof window === 'undefined') vi.stubGlobal('window', globalThis);

const key = (code: string, k: string, ctrl = false) =>
  ({ code, key: k, ctrlKey: ctrl, metaKey: false, shiftKey: false, altKey: false, target: { tagName: 'CANVAS', isContentEditable: false } }) as unknown as KeyboardEvent;

function tauriSpy() {
  const calls: string[] = [];
  return { calls, tw: { invoke: (cmd: string) => (calls.push(cmd), Promise.resolve(null)) } };
}

describe('the way back from the Library', () => {
  beforeEach(() => {
    useLibrary.setState({ open: true, standalone: false, view: 'items', addOpen: false, queueOpen: false, selected: new Set() });
    useShell.setState({ palette: false, sheet: false, settings: false });
  });

  it('Esc steps back: the add box, the queue, a selection, then the Library itself', () => {
    useLibrary.setState({ addOpen: true, queueOpen: true, selected: new Set([1]) });
    expect(libraryBack()).toBe('add');
    expect(libraryBack()).toBe('queue');
    expect(libraryBack()).toBe('selection');
    expect(libraryBack()).toBe('closed');
    expect(useLibrary.getState().open).toBe(false);
  });

  it('Esc leaves from every page of the Library, not only the grid', () => {
    for (const view of ['maps', 'dupes', 'settings'] as const) {
      useLibrary.setState({ open: true, view });
      expect(libraryBack()).toBe('closed');
    }
  });

  it("the Library's own window stays open on Esc (its X closes it)", () => {
    useLibrary.setState({ standalone: true });
    expect(libraryBack()).toBe('none');
    expect(useLibrary.getState().open).toBe(true);
  });

  it('Ctrl+O opens and closes the Library over the viewer', () => {
    useLibrary.setState({ open: false });
    expect(shellKeyDown(key('KeyO', 'o', true))).toBe(true);
    expect(useLibrary.getState().open).toBe(true);
    expect(shellKeyDown(key('KeyO', 'o', true))).toBe(true);
    expect(useLibrary.getState().open).toBe(false);
  });

  it('the Back button is the first thing in the bar, in plain words', () => {
    const src = readFileSync(join(__dirname, '../../library/LibraryView.tsx'), 'utf8');
    const bar = src.slice(src.indexOf('<header className="lib-top">'));
    expect(bar.indexOf('data-testid="library-back"')).toBeGreaterThan(0);
    expect(bar.indexOf('data-testid="library-back"')).toBeLessThan(bar.indexOf('lib-brand'));
    const en = JSON.parse(readFileSync(join(__dirname, '../../i18n/locales/en/library.json'), 'utf8')) as Record<string, string>;
    expect(en['library.back']).toBe('Back to the viewer');
  });
});

describe("the app window's X", () => {
  beforeEach(() => {
    useLibrary.setState({ open: false, standalone: false });
    useSessionStore.setState({ state: 'off', role: null, me: null, members: [] });
    useStore.setState({ dataset: null, level: null });
  });

  it('with the Library over the viewer it closes the Library only', async () => {
    useLibrary.setState({ open: true });
    const { calls, tw } = tauriSpy();
    const ask = vi.fn(async () => true);
    expect((await onCloseAsked(tw, ask)).kind).toBe('library');
    expect(useLibrary.getState().open).toBe(false);
    expect(calls).toEqual(['close_seen']);
    expect(ask).not.toHaveBeenCalled();
  });

  it('with nothing loaded and nobody in the session it quits at once', async () => {
    const { calls, tw } = tauriSpy();
    expect((await onCloseAsked(tw, vi.fn())).kind).toBe('quit');
    expect(calls).toEqual(['close_seen', 'close_quit']);
  });

  it('a host with people in the session is asked, and staying keeps the app open', async () => {
    useSessionStore.setState({
      state: 'joined',
      role: 'host',
      me: 1,
      members: [
        { id: 1, name: 'Host', role: 'host', connected: true },
        { id: 2, name: 'A', role: 'draw', connected: true },
        { id: 3, name: 'B', role: 'view', connected: true },
        { id: 4, name: 'gone', role: 'view', connected: false },
      ] as never,
    });
    const { calls, tw } = tauriSpy();
    let asked = '';
    const step = await onCloseAsked(tw, async (text) => ((asked = text), false));
    expect(step).toEqual({ kind: 'ask', members: 2, member: false, data: false });
    expect(asked).toContain('Quit 3DHeat?');
    expect(calls).toEqual(['close_seen']);
    const yes = tauriSpy();
    await onCloseAsked(yes.tw, async () => true);
    expect(yes.calls).toEqual(['close_seen', 'close_quit']);
  });

  it('data loaded asks too; the words say what ends', () => {
    expect(closeStep({ libraryOver: false, host: true, member: false, others: 0, data: true })).toEqual({ kind: 'ask', members: 0, member: false, data: true });
    expect(closeStep({ libraryOver: false, host: false, member: true, others: 3, data: false })).toEqual({ kind: 'ask', members: 0, member: true, data: false });
    expect(closeStep({ libraryOver: false, host: true, member: false, others: 0, data: false })).toEqual({ kind: 'quit' });
    expect(quitText({ kind: 'ask', members: 2, member: false, data: false }, true)).toMatch(/2/);
  });

  it('the app holds the X for the page and lets it through once the page says quit (close_guard.rs)', () => {
    const rs = readFileSync(join(__dirname, '../../../native/crates/app-tauri/src/close_guard.rs'), 'utf8');
    expect(rs).toContain("heat3d:close-asked");
    expect(rs).toContain('api.prevent_close()');
    const main = readFileSync(join(__dirname, '../../../native/crates/app-tauri/src/main.rs'), 'utf8');
    expect(main).toMatch(/if !library_window \{\s*app\.manage\(close_guard::Guard::default\(\)\);\s*close_guard::attach\(&window\);/);
  });
});
