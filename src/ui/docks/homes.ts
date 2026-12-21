/**
 * Where the things done once a session live in the docks: one window with four
 * parts - Data, Map, Columns, Memory (DataWindow.tsx) - in place of the panels
 * that load data, load a map, name the columns and count the memory. The panels
 * stay as they are in the code and go on running; each piece of them says its
 * home here (`<Home id="map.look">`, Home.tsx) and is drawn there while its fold
 * is open. In the classic layout a home is nothing at all.
 *
 * `homeOf` says where a control of those panels is, by its section and its
 * label: what the palette and "show me where" open.
 */

import { create } from 'zustand';
import { registerHost } from '../shell/placement';
import { useShell } from '../shell/shellStore';

export const PARTS = ['data', 'map', 'cols', 'mem'] as const;
export type Part = (typeof PARTS)[number];

export type HomeId =
  | 'data.gaps'
  | 'data.loaded'
  | 'data.much'
  | 'data.rows'
  | 'map.shown'
  | 'map.models'
  | 'map.look'
  | 'map.own'
  | 'map.place'
  | 'map.world'
  | 'cols.map'
  | 'cols.cost'
  | 'mem.use'
  /** The foot of the left column: put away what is loaded. Always in sight. */
  | 'sheet.unload';

/** Not in the window: the Open menu has it. */
export type Where = HomeId | 'open.menu';

export interface Fold {
  id: Exclude<HomeId, 'sheet.unload'>;
  part: Part;
  /** Open when the window comes up; the rest say their state in the heading. */
  open: boolean;
}

/** Every part's folds, in their order. */
export const FOLDS: readonly Fold[] = [
  { id: 'data.gaps', part: 'data', open: true },
  { id: 'data.loaded', part: 'data', open: true },
  { id: 'data.much', part: 'data', open: true },
  { id: 'data.rows', part: 'data', open: false },
  { id: 'map.shown', part: 'map', open: true },
  { id: 'map.models', part: 'map', open: true },
  { id: 'map.look', part: 'map', open: false },
  { id: 'map.own', part: 'map', open: false },
  { id: 'map.place', part: 'map', open: false },
  { id: 'map.world', part: 'map', open: false },
  { id: 'cols.map', part: 'cols', open: true },
  { id: 'cols.cost', part: 'cols', open: true },
  { id: 'mem.use', part: 'mem', open: true },
];

/** The panels' sections that live in the window, and the home each leads to when no control is named. */
export const SECTION_HOME: Record<string, HomeId> = {
  'heat.sourcePanel.title': 'data.loaded',
  'heat.loadPlan.filterTitle': 'data.rows',
  'heat.levelPanel.title': 'map.shown',
  'heat.sourcePanel.mapping': 'cols.map',
  'heat.sourcePanel.mappingAdvanced': 'cols.map',
  'heat.loadPlan.columnsTitle': 'cols.cost',
  'heat.memoryPanel.title': 'mem.use',
};

const panel = (names: string) => new RegExp(`^heat\\.levelPanel\\.(${names})$`);

/** For the sections with more than one home: the first rule a control's label meets. */
const RULES: Record<string, ReadonlyArray<readonly [RegExp, Where]>> = {
  'heat.sourcePanel.title': [
    [/^(heat\.sourcePanel\.(openSession|saveSession)|live\.open)$/, 'open.menu'],
    [/^session\.report\./, 'data.gaps'],
    [/^heat\.unload\./, 'sheet.unload'],
    [/^(wholeMatches\.|heat\.sourcePanel\.(fits|memory|load|loadStride|strideAfter|strideAll|strideBefore|tight|tiles|tooLarge|wontFit)$)/, 'data.much'],
  ],
  'heat.levelPanel.title': [
    [/^catalog\.models\./, 'map.models'],
    [/^(catalog|levels)\./, 'map.shown'],
    // What is being fetched, and Cancel: whatever the map comes from, in the fold that is always open.
    [panel('bf|bfTitle|busy|cancel|decoding|dotaLoading|nothingLoaded|r6|r6Title|reading'), 'map.shown'],
    [/^heat\.unload\./, 'sheet.unload'],
    [/^heat\.world\./, 'map.world'],
    [panel('anchor|anchorPx|anchorPxTitle|anchorPy|anchorPyTitle|elevation|fit|flip|placement|worldX|worldZ'), 'map.place'],
    [/^ui\.sort\./, 'map.own'],
    [panel('delete|dota|dotaTitle|encodeFailed|entryEmpty|entryGone|library|load|mapImage|model|remove|saveToLibrary|saved|saving'), 'map.own'],
    [panel('title'), 'map.shown'],
    [/./, 'map.look'],
  ],
};

/** Where a control of the panels is, by its section's title and its own label; null for a section that is not in the window. */
export function homeOf(section: string, label?: string): Where | null {
  const home = SECTION_HOME[section];
  if (!home) return null;
  return (label && RULES[section]?.find(([re]) => re.test(label))?.[1]) || home;
}

/** The section a home's fold stands for, for the lookups that go by section. */
export const sectionOfHome = (id: HomeId): string => {
  if (id === 'cols.map') return 'heat.sourcePanel.mapping';
  return Object.entries(SECTION_HOME).find(([, h]) => h === id)?.[0] ?? (id.startsWith('map.') ? 'heat.levelPanel.title' : 'heat.sourcePanel.title');
};

export const partOf = (id: HomeId): Part => FOLDS.find((f) => f.id === id)?.part ?? 'data';

interface HomesState {
  /** The window is up. */
  shown: boolean;
  /** Its part, kept for the next time. */
  part: Part;
  /** The folds opened or closed by hand, for as long as the page. */
  folds: Partial<Record<HomeId, boolean>>;
  /** The elements the open folds have for their pieces. */
  slots: Partial<Record<HomeId, HTMLElement>>;
  /** How many pieces of the panels each home has now. */
  there: Partial<Record<HomeId, number>>;
  /** The whole Columns part for a recording that needs none of it. */
  allColumns: boolean;
  setPart: (part: Part) => void;
  setFold: (id: HomeId, open: boolean) => void;
  close: () => void;
}

export const useHomes = create<HomesState>((set) => ({
  shown: false,
  part: 'data',
  folds: {},
  slots: {},
  there: {},
  allColumns: false,
  setPart: (part) => set({ part }),
  setFold: (id, open) => set((s) => ({ folds: { ...s.folds, [id]: open } })),
  close: () => set({ shown: false }),
}));

export const foldOpen = (s: Pick<HomesState, 'folds'>, f: Fold): boolean => s.folds[f.id] ?? f.open;

/** Brings the window up: on a part, on one fold (opened), or where it was left. */
export function openHomes(at?: Part | HomeId): void {
  useHomes.setState((s) => {
    if (!at) return { shown: true };
    if ((PARTS as readonly string[]).includes(at)) return { shown: true, part: at as Part };
    const id = at as HomeId;
    if (id === 'sheet.unload') return { shown: true };
    return { shown: true, part: partOf(id), folds: { ...s.folds, [id]: true }, ...(id.startsWith('cols.') ? { allColumns: true } : {}) };
  });
}

/** For a fold: its element, given or taken back. */
export function giveSlot(id: HomeId, el: HTMLElement | null): void {
  useHomes.setState((s) => {
    if ((s.slots[id] ?? null) === el) return s;
    const slots = { ...s.slots };
    if (el) slots[id] = el;
    else delete slots[id];
    return { slots };
  });
}

/** A piece of a panel is there for this home; returns its end. */
export function countPiece(id: HomeId): () => void {
  const add = (n: number) => useHomes.setState((s) => ({ there: { ...s.there, [id]: (s.there[id] ?? 0) + n } }));
  add(1);
  return () => add(-1);
}

// ---------------------------------------------------------------- finding

const docks = () => useShell.getState().layout === 'docks';

/** The Open menu's button, for what is in the menu. */
let menu: (() => void) | null = null;
export function onOpenMenu(open: () => void): () => void {
  menu = open;
  return () => {
    if (menu === open) menu = null;
  };
}

registerHost({
  has: (id) => docks() && id in SECTION_HOME,
  show: (id, label) => {
    const at = homeOf(id, label);
    if (at === 'open.menu') menu?.();
    else if (at) openHomes(at);
  },
  find: (id, label) => {
    const at = homeOf(id, label);
    return document.querySelector<HTMLElement>(at === 'open.menu' ? '.dock-menu' : `.dw [data-home="${at}"]`);
  },
});
