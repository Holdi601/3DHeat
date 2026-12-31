/**
 * The viewer's shell: the theme, whether the side panel is shown, the task
 * group picked on each workspace, and which overlays (command palette, key
 * sheet) are open. The choices are kept in this browser; the overlays are not.
 */

import { create } from 'zustand';

export type Theme = 'dark' | 'light' | 'system';
/** Where the bars and panels are: the side panel with everything in it, or the docks around the view (ui/docks). */
export type Layout = 'classic' | 'docks';
/** The task groups of a workspace's side panel; `all` shows every group. */
export type Task = 'all' | 'load' | 'explore' | 'analyse' | 'compare' | 'draw' | 'plan' | 'present';
export const TASKS: Task[] = ['all', 'load', 'explore', 'analyse', 'compare', 'draw', 'plan', 'present'];

/**
 * Each workspace's task groups, in the order of its side panel: the long
 * workspaces by what is done with them - load, look, compare or analyse,
 * present - and the tactics board by drawing and planning first.
 */
export const WORKSPACE_TASKS: Record<string, Task[]> = {
  heat: ['all', 'load', 'explore', 'compare', 'present'],
  match: ['all', 'load', 'explore', 'compare', 'present'],
  race: ['all', 'load', 'analyse', 'present'],
  plan: ['all', 'draw', 'plan', 'load', 'present'],
  vehicle: ['all', 'load', 'explore', 'analyse', 'present'],
};

/** The task group shown on a workspace: one of its own, else all. */
export function taskOf(kept: Record<string, Task>, tab: string): Task {
  const x = kept[tab];
  return x && (WORKSPACE_TASKS[tab] ?? TASKS).includes(x) ? x : 'all';
}

const KEY = 'heat3d.shell';

interface Kept {
  theme: Theme;
  sidebarHidden: boolean;
  /** The task group per workspace tab. */
  task: Record<string, Task>;
  /** "More" disclosures opened, by id. */
  more: Record<string, boolean>;
  /** The developer tools (test data, the frame readout, render internals) shown: off for everyone by default. */
  devTools: boolean;
  /** Classic until the docks have everything; changed in the settings, at any time, with nothing reloaded. */
  layout: Layout;
  /** The docks' inspector page per workspace tab (ui/docks/pages.ts). */
  page: Record<string, string>;
  /** The inspector's page closed: only its strip is there. The classic side panel has its own (`sidebarHidden`). */
  pageHidden: boolean;
}

/** `?layout=docks` (or `classic`) in the address: that layout for this page only, without changing what this browser keeps. */
const LAYOUT_URL = ((): Layout | null => {
  const v = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('layout');
  return v === 'docks' || v === 'classic' ? v : null;
})();

function load(): Kept {
  const base: Kept = { theme: 'dark', sidebarHidden: false, task: {}, more: {}, devTools: false, layout: 'classic', page: {}, pageHidden: false };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Kept> | null;
    if (!raw || typeof raw !== 'object') return base;
    return {
      theme: raw.theme === 'light' || raw.theme === 'system' ? raw.theme : 'dark',
      sidebarHidden: raw.sidebarHidden === true,
      task: raw.task && typeof raw.task === 'object' ? raw.task : {},
      more: raw.more && typeof raw.more === 'object' ? raw.more : {},
      devTools: raw.devTools === true,
      layout: raw.layout === 'docks' ? 'docks' : 'classic',
      page: raw.page && typeof raw.page === 'object' ? raw.page : {},
      pageHidden: raw.pageHidden === true,
    };
  } catch {
    return base;
  }
}

interface ShellState extends Kept {
  palette: boolean;
  sheet: boolean;
  settings: boolean;
  /** A page was asked for by name (a command, "show me where", Ask): it shows on the empty start page too; not kept. */
  pageAsked: boolean;
  /** Every bar away, only the view (F4); not kept. */
  clean: boolean;
  setTheme: (t: Theme) => void;
  setSidebarHidden: (v: boolean) => void;
  setTask: (tab: string, task: Task) => void;
  setMore: (id: string, open: boolean) => void;
  setDevTools: (v: boolean) => void;
  setLayout: (v: Layout) => void;
  setPage: (tab: string, page: string) => void;
  setPageHidden: (v: boolean) => void;
  setClean: (v: boolean) => void;
  setPalette: (v: boolean) => void;
  setSheet: (v: boolean) => void;
  setSettings: (v: boolean) => void;
}

export const useShell = create<ShellState>((set, get) => {
  const kept = load();
  /** The layout of the setting; the page's own may be the address's. */
  let layoutKept = kept.layout;
  const keep = () => {
    const { theme, sidebarHidden, task, more, devTools, page, pageHidden } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ theme, sidebarHidden, task, more, devTools, layout: layoutKept, page, pageHidden }));
    } catch {
      // Blocked storage: the choices last as long as the page.
    }
  };
  return {
    ...kept,
    layout: LAYOUT_URL ?? kept.layout,
    palette: false,
    sheet: false,
    settings: false,
    pageAsked: false,
    clean: false,
    setTheme: (theme) => (set({ theme }), keep()),
    setSidebarHidden: (sidebarHidden) => (set({ sidebarHidden }), keep()),
    setTask: (tab, t) => (set({ task: { ...get().task, [tab]: t } }), keep()),
    setMore: (id, open) => (set({ more: { ...get().more, [id]: open } }), keep()),
    setDevTools: (devTools) => (set({ devTools }), keep()),
    setLayout: (layout) => ((layoutKept = layout), set({ layout }), keep()),
    setPage: (tab, page) => (set({ page: { ...get().page, [tab]: page }, pageAsked: true }), keep()),
    setPageHidden: (pageHidden) => (set({ pageHidden }), keep()),
    setClean: (clean) => set({ clean }),
    // One overlay at a time: the palette, the key sheet and the settings close each other.
    setPalette: (palette) => set(palette ? { palette, sheet: false, settings: false } : { palette }),
    setSheet: (sheet) => set(sheet ? { sheet, palette: false, settings: false } : { sheet }),
    setSettings: (settings) => set(settings ? { settings, palette: false, sheet: false } : { settings }),
  };
});

/** Whether the panels are out of sight: the classic side panel, or the docks' page. */
export function panelHidden(s: { layout: Layout; sidebarHidden: boolean; pageHidden: boolean } = useShell.getState()): boolean {
  return s.layout === 'docks' ? s.pageHidden : s.sidebarHidden;
}

/** Hides or shows them, in the layout on the page: each layout keeps its own. */
export function setPanelHidden(v: boolean): void {
  const s = useShell.getState();
  if (s.layout === 'docks') s.setPageHidden(v);
  else s.setSidebarHidden(v);
}

/**
 * `?dev` in the address: the developer tools for this page only, whatever the
 * setting says - for a test run or a quick look, without changing what this
 * browser keeps.
 */
const DEV_URL = typeof location !== 'undefined' && new URLSearchParams(location.search).has('dev');

/** Whether the developer tools show: the setting, or `?dev` in the address. */
export function devToolsOn(s: { devTools: boolean } = useShell.getState()): boolean {
  return DEV_URL || s.devTools;
}

/**
 * Sections and controls that are on the page only with the developer tools,
 * by their title or label key: the command palette leaves them out without
 * (its index is read from the source, which has them on every branch).
 */
export const DEV_ONLY_KEYS = new Set([
  'shell.dev.title',
  'shell.dev.perfData',
  'heat.heatPanel.clamps',
  'heat.viewPanel.perf.sprites',
  'heat.viewPanel.perf.startingSprites',
  'heat.viewPanel.perf.progressive',
  'heat.memoryPanel.measure',
  'heat.memoryPanel.fewer',
]);

/** The same, for a component: it renders again when the setting changes. */
export function useDevTools(): boolean {
  return useShell((s) => devToolsOn(s));
}

/** The theme as drawn: the system's when asked to follow it. */
export function resolvedTheme(theme: Theme, systemDark: boolean): 'dark' | 'light' {
  return theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;
}

/** Keeps `data-theme` and `data-layout` on the root in step with the settings and, for `system`, the system's. */
export function applyTheme(): () => void {
  if (typeof document === 'undefined') return () => {};
  let mq: MediaQueryList | null = null;
  try {
    mq = matchMedia('(prefers-color-scheme: dark)');
  } catch {
    mq = null;
  }
  const apply = () => {
    document.documentElement.dataset.theme = resolvedTheme(useShell.getState().theme, mq ? mq.matches : true);
    document.documentElement.dataset.layout = useShell.getState().layout;
  };
  apply();
  const unsub = useShell.subscribe((s, prev) => {
    if (s.theme !== prev.theme || s.layout !== prev.layout) apply();
  });
  mq?.addEventListener('change', apply);
  return () => {
    unsub();
    mq?.removeEventListener('change', apply);
  };
}
