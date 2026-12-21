import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { Section } from '../controls';
import { shellKeyDown } from '../shell/keys';
import { TaskGroup } from '../shell/Shell';
import { MOVABLES } from '../shell/placement';
import { panelHidden, useShell } from '../shell/shellStore';
import inventory from '../shell/uiInventory.json';
import { viewActions } from '../viewShortcuts';
import { PageHead } from './Inspector';
import { SECTION_HOME } from './homes';
import { LENS_BARS } from './Lens';
import { openPage, PAGE_BARS, PAGE_MAP, pageOf, PAGES, placeOnPage, pressPage, TASK_PAGE, UNNAMED } from './pages';

// A server render draws a store's first state: the docks from the start.
vi.hoisted(() => vi.stubGlobal('location', { search: '?layout=docks' }));

const sections = Object.keys(inventory.sections);
const key = (code: string, o: Partial<KeyboardEvent> = {}) => ({ code, key: code, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, target: null, ...o }) as KeyboardEvent;

beforeEach(() => {
  // The toast's clock is the window's.
  vi.stubGlobal('window', globalThis);
  useShell.setState({ layout: 'docks', page: {}, pageHidden: false, sidebarHidden: false, clean: false });
  useRaceStore.setState({ tab: 'heat' });
});

describe('the inspector page of every section', () => {
  it('names only sections there are, each once a tab', () => {
    // Titles picked by a condition, which the inventory lists under one of them.
    const picked = ['vhits.filter.titleA', 'vhits.filter.titleB'];
    for (const [tab, { pages }] of Object.entries(PAGE_MAP)) {
      const ids = Object.values(pages).flatMap((p) => [...p.main, ...(p.more ?? [])]);
      expect(ids.filter((id) => !sections.includes(id) && !picked.includes(id)), tab).toEqual([]);
      expect(ids.filter((id, i) => ids.indexOf(id) !== i), tab).toEqual([]);
    }
  });

  it('leaves no section without a page of its own choosing', () => {
    const named = new Set(Object.values(PAGE_MAP).flatMap((m) => Object.values(m.pages).flatMap((p) => [...p.main, ...(p.more ?? [])])));
    // One inside another goes with it; what is needed once a session is in a window of its own (homes.test.tsx).
    expect(sections.filter((id) => !id.includes(' > ') && !named.has(id) && !(id in SECTION_HOME))).toEqual([]);
  });

  it('puts one it does not know on the page of its task group, never away', () => {
    for (const [task, page] of Object.entries(TASK_PAGE)) expect(placeOnPage('heat', 'made.up', task as 'load')).toEqual({ page, order: UNNAMED, more: false });
    expect(PAGES).toContain(placeOnPage('globe', 'made.up', null).page);
    expect(placeOnPage('match', 'match.matches.title', 'load')).toMatchObject({ page: 'list', more: true });
  });

  it('marks a section with its page in the docks, its inner ones not (the classic layout: placement.test.tsx)', () => {
    const html = renderToStaticMarkup(
      <TaskGroup task="explore">
        <Section title="Outer" defaultOpen>
          <Section title="Inner">x</Section>
        </Section>
      </TaskGroup>,
    );
    expect(html).toContain('data-section="Outer" data-page="display" style="order:500"');
    expect(html).toContain('data-section="Inner"><header');
  });
});

describe('the bars of the tabs', () => {
  it('have each one place in the docks', () => {
    // The classic layout's choice of players or heat: one bar with the kinds of heat in the docks.
    const other = ['bar.missionFlow', 'bar.matchView'];
    expect([...LENS_BARS, ...PAGE_BARS.map(([id]) => id), ...other].sort()).toEqual([...MOVABLES].sort());
  });

  it('are at the top of their page, on the others out of sight but still there', () => {
    const slots = (html: string) => [...html.matchAll(/class="[^"]*dock-page-bar([^"]*)"/g)].map((m) => m[1].includes('elsewhere'));
    expect(slots(renderToStaticMarkup(<PageHead />))).toEqual(PAGE_BARS.map(([, page]) => page !== 'display'));
  });

  it('never let a panel fold its own rarely used sections away: the page has "More settings" for them', () => {
    const classes = (selector: string) => (selector.match(/\.[a-z]/g) ?? []).length;
    const rule = (file: string) => /^(.*\.more:not\(\.expanded\).*> \.more-body) \{\s*display: (\w+);/m.exec(readFileSync(file, 'utf8'))!;
    const [, folds, none] = rule('src/ui/shell/shell.css');
    const [, open, contents] = rule('src/ui/docks/docks.css');
    expect([none, contents]).toEqual(['none', 'contents']);
    expect(classes(open)).toBeGreaterThan(classes(folds));
  });
});

describe('the race charts', () => {
  it('get a height of their own: they fill what they are given, so a bar as high as its content would grow without end', () => {
    const css = readFileSync('src/ui/docks/docks.css', 'utf8');
    expect(css).toMatch(/\.app\.docks > \.timeline-bar:has\(\.race-charts\) \{\s*height: clamp\(\d+px, \d+vh, \d+px\);/);
  });
});

describe('only the view (F4)', () => {
  it('leaves a notice about a crash its row under the view: without a place it took a column, and the view shrank to what was left', () => {
    const css = readFileSync('src/ui/shell/shell.css', 'utf8');
    // Over the docks' own `grid-area: crash`, which this grid does not have.
    expect(css).toMatch(/\.app\.clean\.clean > \.crash-notice \{\s*grid-area: 2 \/ 1;/);
    expect(readFileSync('src/ui/docks/docks.css', 'utf8')).toMatch(/\n\.app\.docks > \.crash-notice \{/);
  });
});

describe('turning pages', () => {
  it('opens each tab on its own page and keeps the one left open', () => {
    expect(pageOf({}, 'heat')).toBe('display');
    expect(pageOf({}, 'match')).toBe('list');
    expect(pageOf({ heat: 'nonsense' }, 'heat')).toBe('display');
    openPage('analyse');
    useRaceStore.setState({ tab: 'match' });
    expect(pageOf(useShell.getState().page, 'match')).toBe('list');
    expect(pageOf(useShell.getState().page, 'heat')).toBe('analyse');
  });

  it('closes the open page by its own button or key, and opens it again', () => {
    const digit = (n: number) => viewActions(null).sections(key(`Digit${n}`, { shiftKey: true }), 0);
    digit(2);
    expect(useShell.getState()).toMatchObject({ page: { heat: 'filter' }, pageHidden: false });
    digit(2);
    expect(useShell.getState().pageHidden).toBe(true);
    pressPage('filter');
    expect(useShell.getState().pageHidden).toBe(false);
    digit(9);
    expect(useShell.getState()).toMatchObject({ page: { heat: 'filter' }, pageHidden: false });
  });

  it('hides the page with Ctrl+B without touching the classic side panel', () => {
    shellKeyDown(key('KeyB', { ctrlKey: true, key: 'b' }));
    expect(useShell.getState()).toMatchObject({ pageHidden: true, sidebarHidden: false });
    useShell.setState({ layout: 'classic' });
    expect(panelHidden()).toBe(false);
    shellKeyDown(key('KeyB', { ctrlKey: true, key: 'b' }));
    expect(useShell.getState()).toMatchObject({ pageHidden: true, sidebarHidden: true });
  });

  it('leaves only the view with F4 in either layout; F4 or Esc bring the bars back', () => {
    for (const layout of ['classic', 'docks'] as const) {
      useShell.setState({ layout });
      expect(shellKeyDown(key('F4'))).toBe(true);
      expect(useShell.getState().clean).toBe(true);
      expect(shellKeyDown(key('Escape'))).toBe(true);
      expect(useShell.getState().clean).toBe(false);
      // Then Esc is the view's again.
      expect(shellKeyDown(key('Escape'))).toBe(false);
    }
  });

  it('has the map\'s brightness on the Display page of every tab that draws the map, and nowhere without one', () => {
    const store = useStore.getInitialState();
    const was = store.level;
    const page = () => renderToStaticMarkup(<PageHead />).includes('data-testid="map-brightness"');
    const race = useRaceStore.getInitialState();
    const tab = race.tab;
    try {
      expect(page()).toBe(false);
      store.level = { kind: 'model', name: 'x', brightness: 1 } as never;
      for (const [name, has] of [['heat', true], ['race', true], ['match', true], ['plan', true], ['vehicle', false], ['globe', false]] as const) {
        race.tab = name;
        useShell.getInitialState().page = { [name]: 'display' };
        expect(page(), name).toBe(has);
        useShell.getInitialState().page = { [name]: 'filter' };
        expect(page(), name).toBe(false);
      }
    } finally {
      store.level = was;
      race.tab = tab;
      useShell.getInitialState().page = {};
    }
  });
});
