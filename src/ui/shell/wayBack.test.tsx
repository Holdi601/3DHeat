/**
 * The way back is the same everywhere (wayBack.tsx): every window, panel and
 * pop-up shows an X at its top right and closes with `Esc`, one step at a
 * time. This test walks the sources: whatever says `role="dialog"` or
 * `role="menu"` must be in the list below and have its way back, so a new
 * page cannot forget it.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseAst } from 'rolldown/parseAst';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMarks } from '../../session/marks';
import { installShellKeys, shellKeyDown } from './keys';
import { Dialog } from './kit';
import { SettingsMenu } from './settings';
import { useShell } from './shellStore';
import { addWay, CloseX, lastWay, stepBack } from './wayBack';

/** Every window, panel and pop-up drawn by its own markup, and the name of its way back (`CloseX way=...`). */
const WINDOWS: Record<string, string> = {
  'ui/docks/DataWindow.tsx': 'data-window',
  'ui/docks/Filters.tsx': 'filter-edit',
  'ui/docks/AbilityParts.tsx': 'ability-parts',
  'extractors/ContentNotices.tsx': 'content',
  'library/LibraryView.tsx': 'library-add',
  'library/LibrarySetup.tsx': 'library-setup',
  'ui/UnitsPicker.tsx': 'units',
  'ui/assistant/AskPanel.tsx': 'ask',
  'ui/breakdown/BreakdownPanel.tsx': 'breakdown',
  'ui/compare/ComparePanel.tsx': 'compare',
  'ui/damage/DamagePanel.tsx': 'damage',
  'ui/salvo/SalvoPanel.tsx': 'salvo',
  'ui/dashboards/DashboardWindow.tsx': 'dashboards',
  'ui/docks/RaceTransport.tsx': 'race-more',
  'ui/docks/TimeParts.tsx': 'jump',
  'ui/docks/Transport.tsx': 'time-more',
  'ui/insights/AiSettings.tsx': 'ai',
  'ui/mass/MassPanel.tsx': 'mass',
  'ui/notes/AnalysisWindow.tsx': 'analysis',
  'ui/notes/NotesLayer.tsx': 'note',
  'ui/panels/LoadCard.tsx': 'load',
  'ui/session/SessionPanel.tsx': 'session',
  'ui/shell/CommandPalette.tsx': 'palette',
  'ui/shell/settings.tsx': 'settings',
  'ui/shell/kit.tsx': 'dialog',
  'ui/signs/SignEditor.tsx': 'signs',
  'ui/vehicle/VehicleSheet.tsx': 'vehicle-sheet',
  'ui/versus/VersusPanel.tsx': 'versus',
};

/** Without `role="dialog"`, but closed by hand all the same. */
const CARDS: Record<string, string> = {
  'ui/chartsBar/ChartsBar.tsx': 'charts-bar',
  'ui/PickCard.tsx': 'pick',
  'ui/ProjectionBadge.tsx': 'cut',
  'ui/help/HelpPanel.tsx': 'help',
};

/**
 * Full pages: a button at the top left that says where it leads. In the docks it is one component
 * (ui/docks/FullPage.tsx), which `<FullPage id="...">` brings along; the classic Library has its own in its header.
 */
const PAGES: Record<string, string> = {
  'library/LibraryView.tsx': 'library',
  'plugins/GamesPage.tsx': 'games',
  'ui/docks/SettingsPage.tsx': 'settings',
};

/** Menus: `Esc` closes them, as does a click beside them or a pick; no X on a list that goes with the first click. */
const MENUS: Record<string, string> = {
  'library/LibraryView.tsx': 'library-open',
  'ui/chartsBar/ChartsBar.tsx': 'charts-more',
  'ui/dashboards/Canvas.tsx': 'dash-menu',
  'ui/dashboards/DashboardWindow.tsx': 'dash-more',
  'ui/docks/Filters.tsx': 'filters',
  'ui/docks/FollowChip.tsx': 'follow-camera',
  'ui/docks/OpenMenu.tsx': 'open-menu',
  'ui/docks/RaceLaps.tsx': 'laps-others',
  'ui/globe/GlobeCharts.tsx': 'globe-charts-more',
  'ui/notes/AnalysisWindow.tsx': 'analysis-export',
  'ui/shell/Shell.tsx': 'overflow',
  'ui/usage/UsageUI.tsx': 'usage-menu',
};

/** Questions of a shared session over the view: answered by their own "No", never by an Esc meant for the view. */
const QUESTIONS = new Set(['ui/session/RoomPrompts.tsx']);

/** The quick wheel has every key while it is open, Esc among them (RadialWheel.tsx). */
const OWN_KEYS = new Set(['ui/shell/RadialWheel.tsx']);

const SRC = join(__dirname, '..', '..');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.tsx') && !e.name.includes('.test.') ? [join(dir, e.name)] : [],
  );
}

type Node = { type: string; [k: string]: unknown };

/** The nodes directly under one. */
function below(n: Node): Node[] {
  return Object.values(n)
    .flat()
    .filter((c): c is Node => !!c && typeof (c as Node).type === 'string');
}

interface Found {
  file: string;
  role: string;
  /** The names of the `CloseX` inside it. */
  ways: string[];
  /** The whole file, for the pages' buttons. */
  source: string;
  line: number;
}

/** Every element with a role of `dialog` or `menu`, with the close buttons drawn inside it. */
function walk(): Found[] {
  const out: Found[] = [];
  for (const path of files(SRC)) {
    const source = readFileSync(path, 'utf8');
    if (!/role="(alert)?dialog"|role="menu"/.test(source)) continue;
    const attr = (open: Node, name: string) => {
      const a = (open.attributes as Node[]).find((x) => x.type === 'JSXAttribute' && (x.name as Node).name === name);
      const v = a?.value as Node | null | undefined;
      return typeof v?.value === 'string' ? v.value : undefined;
    };
    const closers = (n: Node): string[] => {
      const own = n.type === 'JSXOpeningElement' && (n.name as Node).name === 'CloseX' ? [attr(n, 'way') ?? '?'] : [];
      return [...own, ...below(n).flatMap(closers)];
    };
    const visit = (n: Node) => {
      if (n.type === 'JSXElement') {
        const role = attr(n.openingElement as Node, 'role');
        if (role === 'dialog' || role === 'alertdialog' || role === 'menu')
          out.push({ file: relative(SRC, path).replace(/\\/g, '/'), role, ways: closers(n), source, line: source.slice(0, n.start as number).split('\n').length });
      }
      below(n).forEach(visit);
    };
    visit(parseAst(source, { lang: 'tsx' }) as unknown as Node);
  }
  return out;
}

const sourceOf = (file: string) => readFileSync(join(SRC, file), 'utf8');

describe('every window has its way back', () => {
  const found = walk();

  it('every dialog in the sources is in the list, with its X inside', () => {
    const wrong = found
      .filter((f) => f.role !== 'menu' && !(f.role === 'alertdialog' && QUESTIONS.has(f.file)))
      .filter((f) => {
        if (WINDOWS[f.file] && f.ways.includes(WINDOWS[f.file])) return false;
        // The page itself: its button and its place in the row of Esc.
        return !(PAGES[f.file] && f.source.includes('<FullSide onBack=') && f.source.includes(`useWayBack('${PAGES[f.file]}'`));
      })
      .map((f) => `${f.file}:${f.line}`);
    expect(wrong, 'no way back: put <CloseX way="..."> into its head and its name into WINDOWS').toEqual([]);
  });

  it('nothing in the list is gone, and every name is used once', () => {
    for (const [file, way] of Object.entries(WINDOWS)) expect(found.some((f) => f.file === file && f.ways.includes(way)), `${file} ${way}`).toBe(true);
    for (const [file, way] of Object.entries(CARDS)) expect(sourceOf(file), file).toContain(`<CloseX way="${way}"`);
    const names = [...Object.values(WINDOWS), ...Object.values(CARDS), ...Object.values(MENUS), ...Object.values(PAGES).map((p) => `full-${p}`)];
    expect(new Set(names).size).toBe(names.length);
  });

  it('every menu closes with Esc', () => {
    const wrong = found.filter((f) => f.role === 'menu' && !OWN_KEYS.has(f.file) && !(MENUS[f.file] && new RegExp(`(useWayBack|usePopover)\\('${MENUS[f.file]}'`).test(f.source))).map((f) => `${f.file}:${f.line}`);
    expect(wrong, 'a menu without useWayBack: add it and its name to MENUS').toEqual([]);
  });

  it('a full page leads back with a button at the top left that says where to', () => {
    for (const [file, id] of Object.entries(PAGES)) {
      if (id !== 'library') expect(sourceOf(file), file).toMatch(new RegExp(`<FullPage\\s+id="${id}"`));
    }
    // The one component: the button first in its column, `Esc` bound, never an X as well.
    const page = sourceOf('ui/docks/FullPage.tsx');
    expect(page).toMatch(/<div className="full-side">\s*<BackButton onBack=\{onBack\} \/>/);
    expect(page).toContain('useWayBack(`full-${id}`, onBack)');
    expect(page).not.toContain('CloseX');
    // The classic Library: first in its header, the same words.
    const lib = sourceOf('library/LibraryView.tsx');
    const at = lib.indexOf('data-testid="library-back"');
    expect(lib.slice(lib.lastIndexOf('<header', at), at).match(/<button/g)).toHaveLength(1);
    expect(lib.slice(at, at + 200)).toContain('<BackWords />');
  });

  it('the X of a box sits in the box that is the dialog, not in the dimmed rest of the window', () => {
    // "Add a folder": the box carries role="dialog", so its X is measured against the box.
    const lib = sourceOf('library/LibraryView.tsx');
    expect(lib).toMatch(/<div className="lib-modal-box" role="dialog"[^>]*>\s*<CloseX way="library-add"/);
    expect(lib).not.toMatch(/<div className="lib-modal" role=/);
  });

  it('the settings, in either layout, and every dialog show the X', () => {
    useShell.getInitialState().settings = true;
    const html = renderToStaticMarkup(<SettingsMenu />);
    useShell.getInitialState().settings = false;
    expect(html).toContain('data-way="settings"');
    expect(renderToStaticMarkup(<Dialog title="A" onClose={() => {}}>x</Dialog>)).toContain('data-way="dialog"');
    const x = renderToStaticMarkup(<CloseX way="a" onClose={() => {}} />);
    expect(x).toContain('(Esc)');
    expect(x).toContain('aria-label');
  });
});

const key = (over: Partial<KeyboardEvent> = {}) =>
  ({ key: 'Escape', code: 'Escape', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, target: null, preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn(), ...over }) as unknown as KeyboardEvent;

describe('Esc goes one step back', () => {
  const offs: (() => void)[] = [];
  const open = (id: string, beside = false) => {
    const close = vi.fn();
    offs.push(addWay(id, close, beside));
    return close;
  };
  afterEach(() => {
    offs.splice(0).forEach((f) => f());
    useMarks.getState().setTool('off');
    vi.unstubAllGlobals();
  });

  it('closes what was opened last, and only that', () => {
    const first = open('first');
    const second = open('second');
    const ev = key();
    expect(shellKeyDown(ev)).toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    // Nobody else acts on the same press.
    expect(ev.stopImmediatePropagation).toHaveBeenCalled();
    offs.pop()!();
    expect(lastWay()?.id).toBe('first');
    expect(stepBack()).toBe('first');
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('takes one out of the middle and leaves the rest', () => {
    open('a');
    open('b');
    open('c');
    offs.splice(1, 1)[0]();
    expect(stepBack()).toBe('c');
    offs.pop()!();
    expect(stepBack()).toBe('a');
  });

  it('is nobody\'s with nothing open: the view has it', () => {
    expect(stepBack()).toBeNull();
    expect(shellKeyDown(key())).toBe(false);
  });

  it('leaves a text box to itself', () => {
    const close = open('panel');
    expect(shellKeyDown(key({ target: { tagName: 'TEXTAREA' } as unknown as EventTarget }))).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });

  it('puts a tool in hand down before a window beside the view closes, but not before a dialog', () => {
    const beside = open('compare', true);
    useMarks.getState().setTool('draw');
    expect(shellKeyDown(key())).toBe(false);
    expect(beside).not.toHaveBeenCalled();
    const dialog = open('dialog');
    expect(shellKeyDown(key())).toBe(true);
    expect(dialog).toHaveBeenCalled();
  });

  it('from a text box nobody listens in: the box lets go first', async () => {
    const on: Record<string, ((e: KeyboardEvent) => void)[]> = {};
    const box = { tagName: 'INPUT', type: 'text', isConnected: true, blur: vi.fn() };
    vi.stubGlobal('window', { addEventListener: (k: string, f: (e: KeyboardEvent) => void) => (on[k] ??= []).push(f), removeEventListener: () => {} });
    vi.stubGlobal('document', { activeElement: box });
    const off = installShellKeys();
    const close = open('panel');
    const press = (e: KeyboardEvent) => on.keydown.forEach((f) => f(e));
    press(key({ target: box as unknown as EventTarget }));
    await new Promise((r) => setTimeout(r, 1));
    expect(box.blur).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    // One that took the key itself keeps the focus.
    press(key({ target: box as unknown as EventTarget, defaultPrevented: true }));
    await new Promise((r) => setTimeout(r, 1));
    expect(box.blur).toHaveBeenCalledTimes(1);
    press(key());
    expect(close).toHaveBeenCalledTimes(1);
    off();
  });
});
