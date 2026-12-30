/**
 * The quick wheel: hold the middle mouse button still over the view (or hold
 * `C`, or a gamepad's X) and a ring of the current tab's most-used actions
 * opens around the pointer; let go over one to do it. Every action is a
 * shortcut of the one table (`shortcuts.ts`), run through the action its
 * handler bound (`bindActions`), so the wheel, the keys and the keyboard
 * overview always do the same thing.
 *
 * "Most used" is counted here, on this machine only: each action done from
 * the wheel or by its key counts once (`noteUse`), and the wheel shows the
 * tab's eight most used, the tab's usual ones filling the rest in a fixed
 * order. Nothing is sent anywhere.
 *
 * The rest is plain geometry and timing, kept pure for the tests: which slice
 * a pointer or a stick points at (`sliceAt`), and when a middle press is a
 * hold rather than the start of a drag (`HOLD_MS`, `MOVE_PX`).
 */

import { create } from 'zustand';
import { digitOf, hasAction, hitIndex, placesOf, runShortcut, shortcut, shortcutAt, type Place } from './shortcuts';

/** One action on the wheel: a shortcut, and for a shortcut that picks one of several (a heat mode, a board tool) which. */
export interface WheelItem {
  /** `<shortcut>` or `<shortcut>:<arg>`; what the counts are kept by. */
  id: string;
  shortcut: string;
  arg?: number;
  /** Short words for the ring: the viewer's own for the action where it has them, else `radial.item.<id>`. */
  label: string;
  /** A small sign drawn above the words. */
  icon: string;
}

/** Words the viewer already has for an action (its button's), so the wheel says it the same way. */
const SAME_WORDS: Record<string, string> = {
  play: 'heat.timeline.play',
  racePlay: 'heat.timeline.play',
  boardPlay: 'heat.timeline.play',
  frame: 'tactics.frame',
  topView: 'tactics.topView',
  isoView: 'heat.viewPanel.camera.isometric',
  tactical: 'replay.aids.title',
  bookmark: 'replay.events.kind.bookmark',
  undo: 'shell.key.undo',
  redo: 'shell.key.redo',
  taskPicker: 'tactics.tasks.title',
  markDraw: 'marks.tool.draw',
  markPin: 'marks.tool.pin',
  markErase: 'marks.tool.erase',
  markMeasure: 'marks.tool.measure',
  raceStart: 'radial.item.toStart',
  'modes:0': 'app.mode.heat.label',
  'modes:1': 'app.mode.difference.label',
  'modes:2': 'app.mode.teamHeat.label',
  'modes:3': 'app.mode.lineHeat.label',
  'display:0': 'heat.display.sprites',
  'display:1': 'heat.display.surface',
  'display:2': 'heat.display.volume',
  'display:3': 'heat.display.bars',
  'tools:0': 'tactics.tool.select',
  'tools:1': 'tactics.tool.place',
  'tools:2': 'tactics.tool.waypoints',
  'tools:3': 'tactics.tool.throw',
  'tools:4': 'tactics.tool.area',
  'tools:5': 'tactics.tool.note',
  'tools:6': 'tactics.tool.draw',
  'tools:7': 'tactics.tool.erase',
  'tools:8': 'tactics.tool.measure',
};

const item = (shortcutId: string, icon: string, arg?: number): WheelItem => {
  const id = arg === undefined ? shortcutId : `${shortcutId}:${arg}`;
  return { id, shortcut: shortcutId, ...(arg !== undefined ? { arg } : {}), label: SAME_WORDS[id] ?? `radial.item.${id}`, icon };
};

/** The marking keys on the board: which of `BOARD_TOOLS` each picks. */
const BOARD_MARK_TOOLS: Record<string, number> = { markPin: 5, markDraw: 6, markErase: 7, markMeasure: 8 };

/** The board's tools, in the order of `BOARD_TOOLS` (planStore.ts): the wheel offers the ones used most. */
const TOOL_ICONS = ['➚', '✚', '⤳', '⤼', '◯', '✎', '✐', '⌫', '⟷'];

/**
 * What the wheel may offer on each tab, the usual ones first: these fill the
 * ring until the counts say which are used more.
 */
export const WHEEL_CANDIDATES: Record<Place, WheelItem[]> = {
  heat: [
    item('play', '⏯'),
    item('frame', '⛶'),
    item('topView', '⊤'),
    item('resetView', '⟲'),
    item('modes', '♨', 0),
    item('display', '●', 0),
    item('display', '▦', 1),
    item('tactical', '⌖'),
    item('isoView', '◇'),
    item('modes', '±', 1),
    item('modes', '⚑', 2),
    item('modes', '〰', 3),
    item('display', '☁', 2),
    item('display', '▮', 3),
    item('toStart', '⏮'),
    item('noteHere', '✎'),
    item('markDraw', '✐'),
    item('cullToggle', '◐'),
    item('goTo', '➜'),
  ],
  match: [
    item('play', '⏯'),
    item('frame', '⛶'),
    item('topView', '⊤'),
    item('nextEvent', '⏭'),
    item('prevEvent', '⏮'),
    item('bookmark', '★'),
    item('map', '▤'),
    item('followView', '◉'),
    item('tactical', '⌖'),
    item('resetView', '⟲'),
    item('isoView', '◇'),
    item('hud', '◎'),
    item('toStart', '⏪'),
    item('noteHere', '✎'),
    item('markDraw', '✐'),
    item('markPin', '⚲'),
    item('goTo', '➜'),
  ],
  race: [item('racePlay', '⏯'), item('raceStart', '⏮'), item('frame', '⛶'), item('topView', '⊤'), item('resetView', '⟲'), item('isoView', '◇'), item('tactical', '⌖')],
  plan: [
    item('tools', TOOL_ICONS[0], 0),
    item('tools', TOOL_ICONS[1], 1),
    item('tools', TOOL_ICONS[2], 2),
    item('tools', TOOL_ICONS[4], 4),
    item('undo', '↶'),
    item('redo', '↷'),
    item('boardPlay', '⏯'),
    item('frame', '⛶'),
    item('tools', TOOL_ICONS[5], 5),
    item('tools', TOOL_ICONS[6], 6),
    item('tools', TOOL_ICONS[8], 8),
    item('tools', TOOL_ICONS[7], 7),
    item('tools', TOOL_ICONS[3], 3),
    item('taskPicker', '☰'),
    item('frameAll', '⤢'),
  ],
  vehicle: [item('frame', '⛶'), item('frameAll', '⤢'), item('resetView', '⟲'), item('topView', '⊤'), item('isoView', '◇')],
  // The World map has no quick wheel (it opens over the 3D view only).
  globe: [],
  library: [],
  dashboard: [],
};

/** At most this many actions on the ring: few enough to find at a glance. */
export const WHEEL_SLOTS = 8;
/** A middle press held this long without moving opens the wheel. */
export const HOLD_MS = 280;
/** Moving this far (CSS pixels) before then makes the press a drag (the camera's), not the wheel. */
export const MOVE_PX = 6;
/** Nearer the middle than this (pixels; a stick: a fraction of full tilt) points at nothing: let go there to close. */
export const DEAD_PX = 34;
export const DEAD_STICK = 0.45;

// ---------------------------------------------------------------- counts

const STORE_KEY = '3dheat.radial.v1';
type Counts = Partial<Record<Place, Record<string, number>>>;

function loadCounts(): Counts {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORE_KEY) : null;
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === 'object' ? (v as Counts) : {};
  } catch {
    return {};
  }
}

let counts: Counts | null = null;

/** How often each action was used on a tab (the wheel's own counts). */
export function useCounts(place: Place): Record<string, number> {
  counts ??= loadCounts();
  return counts[place] ?? {};
}

/** Counts one use of an action on a tab (from the wheel or by its key). */
export function noteUse(place: Place, id: string): void {
  if (!WHEEL_CANDIDATES[place].some((c) => c.id === id)) return;
  counts ??= loadCounts();
  const m = (counts[place] ??= {});
  m[id] = Math.min(1e6, (m[id] ?? 0) + 1);
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(counts));
  } catch {
    // Private mode or full storage: the counts live as long as the page.
  }
}

/** Forgets the counts (the tests, and a fresh start). */
export function resetCounts(): void {
  counts = {};
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {
    // nothing kept
  }
}

/** The wheel item a key press is on a tab (a digit picks which mode, display or tool), or null. */
export function itemOfKey(place: Place, ev: Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): string | null {
  const s = shortcutAt(place, ev);
  if (!s) return null;
  const d = digitOf(ev);
  if (s.id === 'modes') return `modes:${d - 1}`;
  if (s.id === 'display') return `display:${d - 5}`;
  if (s.id === 'tools') return `tools:${hitIndex('tools', ev)}`;
  // On the board the marking keys are its Draw, Erase and Measure (and the Shift+B pin its Note).
  if (place === 'plan' && BOARD_MARK_TOOLS[s.id] !== undefined) return `tools:${BOARD_MARK_TOOLS[s.id]}`;
  return s.id;
}

/**
 * The ring for a tab: the actions that can run now, the most used first (ties
 * and unused ones in the tab's usual order), at most `WHEEL_SLOTS`. `can`
 * says whether an action can run now (its handler bound it).
 */
export function wheelItems(place: Place, used: Record<string, number> = useCounts(place), can: (id: string) => boolean = hasAction): WheelItem[] {
  const list = WHEEL_CANDIDATES[place].filter((c) => {
    const s = shortcut(c.shortcut);
    return !!s && placesOf(s).includes(place) && can(c.shortcut);
  });
  const ranked = list
    .map((c, i) => ({ c, i, n: used[c.id] ?? 0 }))
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((x) => x.c);
  const fixed = FIXED_RING[place];
  // A full ring keeps its fixed places (back and forward opposite each other); a slot whose action cannot run now
  // takes the most used of the rest. Fewer than eight actions: no ring to keep, the most used in order.
  if (!fixed || ranked.length < WHEEL_SLOTS) return ranked.slice(0, WHEEL_SLOTS);
  const ring: (WheelItem | null)[] = fixed.map((id) => ranked.find((c) => c.id === id) ?? null);
  const rest = ranked.filter((c) => !ring.includes(c));
  return ring.map((c) => c ?? rest.shift()!);
}

/**
 * The places of a ring that are always the same (DESIGN.md R3-12), clockwise from north, as keys 1 to 8: Reset view,
 * Next camera, Next event (east), Go to a point, Note here (south), Small map, Previous event (west), To the start.
 */
export const FIXED_RING: Partial<Record<Place, string[]>> = {
  match: ['resetView', 'followView', 'nextEvent', 'goTo', 'noteHere', 'map', 'prevEvent', 'toStart'],
};

/** Runs an item; false when nothing is bound for it now. */
export function runItem(place: Place, it: WheelItem): boolean {
  const ok = runShortcut(it.shortcut, it.arg);
  if (ok) noteUse(place, it.id);
  return ok;
}

// ---------------------------------------------------------------- geometry

/**
 * The slice of a ring of `n` a direction points at (`dx` right, `dy` down,
 * slice 0 straight up, then clockwise), or -1 inside the dead middle.
 */
export function sliceAt(dx: number, dy: number, n: number, dead: number): number {
  if (n <= 0 || Math.hypot(dx, dy) < dead) return -1;
  const a = Math.atan2(dx, -dy);
  const turn = (a < 0 ? a + 2 * Math.PI : a) / (2 * Math.PI);
  return Math.round(turn * n) % n;
}

/** Where slice `i` of `n` sits, as an offset from the middle at radius `r` (slice 0 straight up). */
export function slicePos(i: number, n: number, r: number): { x: number; y: number } {
  const a = (i / n) * 2 * Math.PI;
  return { x: Math.sin(a) * r, y: -Math.cos(a) * r };
}

/**
 * A middle press: still a hold (the wheel) while it has moved less than
 * `MOVE_PX`; a drag (the camera's) once it has.
 */
export function stillHolding(x0: number, y0: number, x: number, y: number): boolean {
  return Math.hypot(x - x0, y - y0) < MOVE_PX;
}

// ---------------------------------------------------------------- state

export type WheelBy = 'mouse' | 'key' | 'pad';

export interface WheelState {
  open: boolean;
  /** Where its middle is, CSS pixels from the window's corner. */
  x: number;
  y: number;
  place: Place;
  items: WheelItem[];
  /** The item pointed at, or -1. */
  hover: number;
  /** What opened it: a held mouse button or key, or a pad. */
  by: WheelBy;
  /** Opened by a short tap of the key: stays open for the arrows, a digit, Enter or a click. */
  sticky: boolean;
  show: (place: Place, x: number, y: number, by: WheelBy) => boolean;
  setHover: (i: number) => void;
  setSticky: (v: boolean) => void;
  close: () => void;
}

export const useWheel = create<WheelState>((set) => ({
  open: false,
  x: 0,
  y: 0,
  place: 'heat',
  items: [],
  hover: -1,
  by: 'mouse',
  sticky: false,
  show: (place, x, y, by) => {
    const items = wheelItems(place);
    if (!items.length) return false;
    set({ open: true, place, x, y, items, hover: -1, by, sticky: false });
    return true;
  },
  setHover: (hover) => set({ hover }),
  setSticky: (sticky) => set({ sticky }),
  close: () => set({ open: false, hover: -1, sticky: false }),
}));

/** Does the pointed-at item (if any) and closes the wheel; true when something ran. */
export function chooseAndClose(i = useWheel.getState().hover): boolean {
  const st = useWheel.getState();
  const it = st.open && i >= 0 ? st.items[i] : undefined;
  st.close();
  return it ? runItem(st.place, it) : false;
}

