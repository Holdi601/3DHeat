/**
 * Marks over any view: world notes (a pin with a few words where something
 * is) and drawings (freehand, highlighter, circle, line, arrow), on the
 * ground or on a unit (they then move and turn with it), in every workspace,
 * with or without a session (docs/marking-tools.md). In a session they are a shared document
 * (`docs.ts`): everyone sees them, a draw-only member adds and erases their
 * own, elevated members anyone's.
 */

import { create } from 'zustand';
import { identityHex } from './identity';

type V3 = { x: number; y: number; z: number };

/**
 * A mark drawn on a unit: the unit (its person id in the data) and the mark's
 * points in the unit's own frame (`marks/frame.ts`), flat [ahead, above,
 * right, ...]. The mark moves and turns with the unit at every moment.
 */
export interface MarkAnchor {
  on: number;
  rel: number[];
  /** In true lengths, not grown with the figure drawn bigger from far away: a circle's edge off the unit (a ring round it). */
  abs?: boolean;
}

export interface MarkPin {
  id: string;
  at: V3;
  text: string;
  /** sRGB 0..1. */
  color: [number, number, number];
  /** Who set it (this viewer's session name, or blank). */
  author: string;
  /** The browser's key it was set from: erasing one's own is offered for these. */
  key: string;
  created: number;
  /** Set on a unit: it stays on the unit (`at` is where it was set). */
  on?: MarkAnchor | null;
  /** The match it belongs to (`markMatchKey`; blank: any) and the replay time it was set at. */
  match?: string;
  t?: number;
}

/** What a drawn mark is: a freehand line, a see-through wide one, a circle (middle, edge), a straight line or an arrow (start, end). */
export type MarkShape = 'pen' | 'highlight' | 'circle' | 'line' | 'arrow';
export const MARK_SHAPES: MarkShape[] = ['pen', 'highlight', 'circle', 'line', 'arrow'];

export interface MarkStroke {
  id: string;
  /** The points where they were drawn, in the world (the middle and the edge for a circle, the ends for a line). */
  points: V3[];
  color: [number, number, number];
  /** Line width, CSS pixels. */
  width: number;
  author: string;
  key: string;
  created: number;
  /** Pen when not given (lines drawn before the shapes). */
  shape?: MarkShape;
  /**
   * On units: a pen or highlighter line one anchor for all its points; a
   * circle, line or arrow one per point (null: that end on the ground), so a
   * line between two units follows both.
   */
  on?: (MarkAnchor | null)[];
  match?: string;
  t?: number;
}

export interface MarksState {
  pins: MarkPin[];
  strokes: MarkStroke[];
}

export const MARK_COLLS = ['pins', 'strokes'] as const;

export const emptyMarks = (): MarksState => ({ pins: [], strokes: [] });

/** Points in one drawn line, at most (a long one is thinned). */
const MAX_POINTS = 400;

/** The tool in hand: off (clicks pick), a pin, drawing, erasing, measuring. */
export type MarkTool = 'off' | 'pin' | 'draw' | 'erase' | 'measure';

/** The widths offered, CSS pixels. */
export const MARK_WIDTHS = [2, 4, 8] as const;
/** The colours offered, sRGB 0..1: yellow, red, blue, green, white, black. */
export const MARK_COLORS: [number, number, number][] = [
  [1, 0.78, 0.2],
  [0.95, 0.25, 0.25],
  [0.3, 0.6, 1],
  [0.3, 0.85, 0.4],
  [1, 1, 1],
  [0.08, 0.08, 0.08],
];

/** One change of this viewer's, for undo and redo. */
type Change = { add: true; pin?: MarkPin; stroke?: MarkStroke } | { add: false; pin?: MarkPin; stroke?: MarkStroke };

/** What a new mark carries besides its points: who, which match and when. */
export interface MarkContext {
  author: string;
  key: string;
  match?: string;
  t?: number;
}

interface MarksStore {
  doc: MarksState;
  tool: MarkTool;
  shape: MarkShape;
  color: [number, number, number];
  width: number;
  /** Marks shown. */
  visible: boolean;
  /** Each mark only around the moment it was drawn (`NEAR_SECONDS`), else all the time. Not shared. */
  nearTime: boolean;
  /** The marking bar is open over the view. */
  bar: boolean;
  /** This viewer's changes, newest last, and those undone. */
  past: Change[];
  future: Change[];
  setTool: (t: MarkTool) => void;
  setShape: (s: MarkShape) => void;
  setColor: (c: [number, number, number]) => void;
  setWidth: (w: number) => void;
  setVisible: (v: boolean) => void;
  setNearTime: (v: boolean) => void;
  setBar: (v: boolean) => void;
  addPin: (at: V3, text: string, author: string, key: string, extra?: Partial<Pick<MarkPin, 'on' | 'match' | 't'>>) => string;
  setPinText: (id: string, text: string) => void;
  addStroke: (points: V3[], author: string, key: string, extra?: Partial<Pick<MarkStroke, 'shape' | 'on' | 'match' | 't'>>) => string | null;
  remove: (id: string) => void;
  /** Removes every mark whose key passes `which`. */
  removeWhere: (which: (key: string) => boolean) => void;
  undo: () => boolean;
  redo: () => boolean;
}

let n = 0;
const markId = (p: string) => `${p}${Date.now().toString(36)}${(n = (n + 1) % 1e6).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function thinIdx(len: number): number[] {
  if (len <= MAX_POINTS) return Array.from({ length: len }, (_, i) => i);
  const step = len / MAX_POINTS;
  const out: number[] = [];
  for (let i = 0; i < MAX_POINTS - 1; i++) out.push(Math.floor(i * step));
  out.push(len - 1);
  return out;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const round = (v: V3): V3 => ({ x: r3(v.x), y: r3(v.y), z: r3(v.z) });
const roundAnchor = (a: MarkAnchor | null | undefined): MarkAnchor | null => (a ? { on: a.on, rel: a.rel.map(r3), ...(a.abs ? { abs: true } : {}) } : null);

/** Seconds before and after its moment a mark shows with "only around their time". */
export const NEAR_SECONDS = 20;

/** The undo history kept, changes. */
const HISTORY = 100;

const withHistory = (s: { past: Change[] }, c: Change) => ({ past: [...s.past.slice(-(HISTORY - 1)), c], future: [] as Change[] });

export const useMarks = create<MarksStore>((set, get) => ({
  doc: emptyMarks(),
  tool: 'off',
  shape: 'pen',
  color: MARK_COLORS[0],
  width: MARK_WIDTHS[1],
  visible: true,
  nearTime: false,
  bar: false,
  past: [],
  future: [],
  setTool: (tool) => set(tool !== 'off' ? { tool, bar: true } : { tool }),
  setShape: (shape) => set({ shape }),
  setColor: (color) => set({ color }),
  setWidth: (width) => set({ width: Math.max(1, Math.min(24, width)) }),
  setVisible: (visible) => set({ visible }),
  setNearTime: (nearTime) => set({ nearTime }),
  setBar: (bar) => set(bar ? { bar } : { bar, tool: 'off' }),
  addPin: (at, text, author, key, extra = {}) => {
    const id = markId('p');
    const pin: MarkPin = { id, at: round(at), text: text.slice(0, 200), color: get().color, author, key, created: Date.now() };
    if (extra.on) pin.on = roundAnchor(extra.on);
    if (extra.match) pin.match = extra.match;
    if (extra.t !== undefined && Number.isFinite(extra.t)) pin.t = r3(extra.t);
    set((s) => ({ doc: { ...s.doc, pins: [...s.doc.pins, pin] }, ...withHistory(s, { add: true, pin }) }));
    return id;
  },
  setPinText: (id, text) =>
    set((s) => ({ doc: { ...s.doc, pins: s.doc.pins.map((p) => (p.id === id ? { ...p, text: text.slice(0, 200) } : p)) } })),
  addStroke: (points, author, key, extra = {}) => {
    if (points.length < 2) return null;
    const id = markId('s');
    const shape = extra.shape ?? 'pen';
    const free = shape === 'pen' || shape === 'highlight';
    // A freehand line is thinned; its anchor's points with it.
    const idx = free ? thinIdx(points.length) : [0, points.length - 1];
    const stroke: MarkStroke = { id, points: idx.map((i) => round(points[i])), color: get().color, width: get().width, author, key, created: Date.now() };
    if (shape !== 'pen') stroke.shape = shape;
    if (extra.on?.some((a) => a)) {
      stroke.on = free
        ? [extra.on[0] ? roundAnchor({ on: extra.on[0].on, rel: idx.flatMap((i) => extra.on![0]!.rel.slice(i * 3, i * 3 + 3)) }) : null]
        : extra.on.slice(0, 2).map(roundAnchor);
    }
    if (extra.match) stroke.match = extra.match;
    if (extra.t !== undefined && Number.isFinite(extra.t)) stroke.t = r3(extra.t);
    set((s) => ({ doc: { ...s.doc, strokes: [...s.doc.strokes, stroke] }, ...withHistory(s, { add: true, stroke }) }));
    return id;
  },
  remove: (id) =>
    set((s) => {
      const pin = s.doc.pins.find((p) => p.id === id);
      const stroke = s.doc.strokes.find((x) => x.id === id);
      if (!pin && !stroke) return {};
      return { doc: { pins: s.doc.pins.filter((p) => p.id !== id), strokes: s.doc.strokes.filter((x) => x.id !== id) }, ...withHistory(s, { add: false, pin, stroke }) };
    }),
  removeWhere: (which) => set((s) => ({ doc: { pins: s.doc.pins.filter((p) => !which(p.key)), strokes: s.doc.strokes.filter((x) => !which(x.key)) } })),
  undo: () => {
    const s = get();
    const c = s.past[s.past.length - 1];
    if (!c) return false;
    set({ doc: apply(s.doc, c, true), past: s.past.slice(0, -1), future: [...s.future, c] });
    return true;
  },
  redo: () => {
    const s = get();
    const c = s.future[s.future.length - 1];
    if (!c) return false;
    set({ doc: apply(s.doc, c, false), future: s.future.slice(0, -1), past: [...s.past, c] });
    return true;
  },
}));

/** A change done (`back` false) or undone: an add removes on undo, a removal puts the mark back. */
function apply(doc: MarksState, c: Change, back: boolean): MarksState {
  const adding = c.add !== back;
  const id = c.pin?.id ?? c.stroke?.id;
  if (adding) {
    // Not twice: someone else's erase and an undo of one's own on the same mark.
    if (c.pin && !doc.pins.some((p) => p.id === id)) return { ...doc, pins: [...doc.pins, c.pin] };
    if (c.stroke && !doc.strokes.some((x) => x.id === id)) return { ...doc, strokes: [...doc.strokes, c.stroke] };
    return doc;
  }
  return { pins: doc.pins.filter((p) => p.id !== id), strokes: doc.strokes.filter((x) => x.id !== id) };
}

/** Whether a mark shows at replay time `t` in match `match`: its own match (or none), and near its time when asked. */
export function markShown(m: { match?: string; t?: number }, match: string, t: number, nearTime: boolean): boolean {
  if (m.match && match && m.match !== match) {
    // The same data with one match shown and all of them shown: the same units, shown.
    const [md, ms] = m.match.split('#');
    const [d, s] = match.split('#');
    if (md !== d || (ms !== undefined && s !== undefined)) return false;
  }
  if (nearTime && m.t !== undefined && Number.isFinite(t) && Math.abs(t - m.t) > NEAR_SECONDS) return false;
  return true;
}

/**
 * Whether a mark's key is this browser's: its proven key, or the named one
 * it had before the proven key was loaded (marks set before joining carry
 * that one). "Erase mine" and the erase tool go by it; the server decides
 * by its own record of who made each mark.
 */
export function isMine(key: string): boolean {
  if (!key) return false;
  if (key === identityHex()) return true;
  try {
    return key === localStorage.getItem('heat3d.session.key');
  } catch {
    return key === 'u:local';
  }
}

/** Erases this browser's own marks. */
export function eraseMine(): void {
  useMarks.getState().removeWhere(isMine);
}

/** Erases every mark (in a session: elevated members and up; the server refuses the rest). */
export function eraseAll(): void {
  useMarks.getState().removeWhere(() => true);
}

/**
 * This browser's key: the marks set here carry it, and the session server
 * knows a member's own entities by it across reconnects. The Ed25519 key's
 * hex once it is loaded (`identity.ts`; the server sees it proven), else a
 * random one kept here, which the server keeps apart as only named (`u:`).
 */
export function browserKey(): string {
  const proven = identityHex();
  if (proven) return proven;
  try {
    let k = localStorage.getItem('heat3d.session.key');
    if (!k || !/^u:[A-Za-z0-9_-]{16,62}$/.test(k)) {
      const b = new Uint8Array(16);
      crypto.getRandomValues(b);
      k = `u:${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
      localStorage.setItem('heat3d.session.key', k);
    }
    return k;
  } catch {
    return 'u:local';
  }
}
