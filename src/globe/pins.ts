/**
 * Places marked on the World map: a pin with a few words at a latitude and longitude, set by hand. With or without a
 * session; in one they are a shared document (`session/docs.ts`): everyone sees them, a draw-only member adds and
 * removes its own, elevated members anyone's - as the marks of the other tabs (`session/marks.ts`).
 */

import { create } from 'zustand';

export interface GlobePin {
  id: string;
  lat: number;
  lon: number;
  text: string;
  /** sRGB 0..1. */
  color: [number, number, number];
  /** Who set it (its session name, or blank), and the browser's key it was set from. */
  author: string;
  key: string;
  created: number;
}

export interface GlobePinsDoc {
  pins: GlobePin[];
}
export const NO_PINS: GlobePinsDoc = { pins: [] };
export const PIN_TEXT = 200;
/** On one map, at most: a list by hand, no table of places (those are opened as a file). */
export const MAX_PINS = 1000;

interface PinsStore {
  doc: GlobePinsDoc;
  /** The next click on the map marks a place. */
  placing: boolean;
  /** The place clicked, waiting for its words; `x`, `y`: where on the view, CSS pixels. */
  ask: { lat: number; lon: number; x: number; y: number } | null;
  add: (pin: Omit<GlobePin, 'id' | 'created'>) => string | null;
  setText: (id: string, text: string) => void;
  remove: (id: string) => void;
}

let n = 0;
const newId = () => `g${Date.now().toString(36)}${(n = (n + 1) % 1e6).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const r7 = (v: number) => Math.round(v * 1e7) / 1e7;

export const useGlobePins = create<PinsStore>((set, get) => ({
  doc: NO_PINS,
  placing: false,
  ask: null,
  add: (p) => {
    if (get().doc.pins.length >= MAX_PINS) return null;
    const pin: GlobePin = { ...p, id: newId(), lat: r7(p.lat), lon: r7(p.lon), text: p.text.trim().slice(0, PIN_TEXT), created: Date.now() };
    set((s) => ({ doc: { pins: [...s.doc.pins, pin] } }));
    return pin.id;
  },
  setText: (id, text) => set((s) => ({ doc: { pins: s.doc.pins.map((p) => (p.id === id && p.text !== text ? { ...p, text: text.slice(0, PIN_TEXT) } : p)) } })),
  remove: (id) => set((s) => ({ doc: { pins: s.doc.pins.filter((p) => p.id !== id) } })),
}));

const num = (v: unknown, most: number): v is number => typeof v === 'number' && Math.abs(v) <= most;
const text = (v: unknown, most: number): string => (typeof v === 'string' ? v.slice(0, most) : '');

/** Someone else's list, or a file's: what is no pin is left out. */
export function parsePins(v: unknown): GlobePinsDoc {
  const list = (v as { pins?: unknown } | null)?.pins;
  if (!Array.isArray(list)) return NO_PINS;
  const seen = new Set<string>();
  const pins = list.slice(0, MAX_PINS).flatMap((x: unknown): GlobePin[] => {
    const p = (x ?? {}) as Record<string, unknown>;
    if (typeof p.id !== 'string' || !p.id || p.id.length > 64 || seen.has(p.id) || !num(p.lat, 90) || !num(p.lon, 180)) return [];
    seen.add(p.id);
    const c = Array.isArray(p.color) && p.color.length === 3 && p.color.every((k) => num(k, 1) && k >= 0) ? (p.color as GlobePin['color']) : ([1, 0.78, 0.2] as GlobePin['color']);
    return [{ id: p.id, lat: p.lat, lon: p.lon, text: text(p.text, PIN_TEXT), color: c, author: text(p.author, 64), key: text(p.key, 128), created: num(p.created, 1e15) ? p.created : 0 }];
  });
  return pins.length ? { pins } : NO_PINS;
}
