/**
 * The words over the view for members who watch it as video (Stage 8): the
 * host page's label layers (objectives, heat, race, replay, tactical, the
 * pick) say what they show anchored in the world (`labelsFrom`), the host
 * page sends them to its native viewport a few times a second
 * (`startLabelSender`, `video_labels`), every stream passes them to its
 * members on its data channel, and the member's page draws them over the
 * picture (`VideoLabels.tsx`), placed by the camera each frame was drawn
 * with. The classes and styles are the layers' own, so they look the same.
 *
 * Only the host page with the native viewport collects them (`labelsWanted`);
 * elsewhere the layers' calls cost a flag check.
 */

import { create } from 'zustand';

/** One label (or, with `q`, a line) anchored in the world. */
export interface WorldLabel {
  /** Where, in world units. */
  p: [number, number, number];
  /** The words (none for a line or a ring). */
  t: string;
  /** The layer's container class (`objective-labels`, `heat-labels`, ...). */
  g: string;
  /** The element's classes. */
  k: string;
  /** CSS pixels from the projected point, before `tf`. */
  dx?: number;
  dy?: number;
  /** The rest of the element's transform (`translate(-50%, -50%)`). */
  tf?: string;
  /** Inline style (CSS property or custom property: value). */
  st?: Record<string, string>;
  /** A line's other end: drawn from `p` to `q` (its colour and dashes in `st`: stroke, dash). */
  q?: [number, number, number];
  /**
   * Held on the screen, not in the world (a HUD, a caption): its place as a share of the host's
   * view (0..1 across, 0..1 down), kept at that share of the picture; `p` is then unused.
   */
  s?: [number, number];
  /** Placed for the host's camera (a sign's leader, a grid's figure): shown only to those who watch the host's view. */
  hc?: boolean;
  /** A picture instead of words (a HUD or a chart drawn on a canvas): a data URL, and its size as shares of the view. */
  img?: string;
  sz?: [number, number];
}

/** A canvas's picture at most this wide, and its data URL at most this long. */
const IMG_W = 480;
const IMG_MAX = 24 * 1024;
const IMG_RE = /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/;

/** Labels sent at most, and the message's size at most (one data-channel message, `LABELS_MAX`). */
const MAX_LABELS = 500;
const MAX_BYTES = 60 * 1024;
const MAX_TEXT = 120;

const frames = new Map<string, { at: number; list: WorldLabel[] }>();
let wanted = false;

/** Whether the label layers should say what they show (the host page sends it to video members). */
export function labelsWanted(): boolean {
  return wanted;
}

/** A layer's labels this frame (replacing its last); an empty list when it shows none. */
export function labelsFrom(layer: string, list: WorldLabel[]): void {
  if (!wanted) return;
  frames.set(layer, { at: performance.now(), list });
}

/** Words read off a layer's elements at most, a time. */
const MAX_SCREEN = 80;
const lastScreen = new Map<string, number>();

/**
 * A layer held on the screen (HUDs, captions, overlays drawn for the host's camera): the words of
 * its innermost elements where they stand, as shares of the host's view, a few times a second.
 */
/** A canvas's picture, scaled down and compressed, or null when it is too big to send. */
function canvasPicture(c: HTMLCanvasElement): string | null {
  if (!c.width || !c.height) return null;
  const k = Math.min(1, IMG_W / c.width);
  const o = document.createElement('canvas');
  o.width = Math.max(1, Math.round(c.width * k));
  o.height = Math.max(1, Math.round(c.height * k));
  o.getContext('2d')?.drawImage(c, 0, 0, o.width, o.height);
  for (const q of [0.6, 0.4]) {
    const url = o.toDataURL('image/webp', q);
    if (url.length <= IMG_MAX && IMG_RE.test(url)) return url;
  }
  return null;
}

export function labelsFromScreen(layer: string, root: Element | null, view: Element | null, hostCamera = true): void {
  if (!wanted) return;
  const now = performance.now();
  if (now - (lastScreen.get(layer) ?? 0) < 300) return;
  lastScreen.set(layer, now);
  if (!root || !view) return labelsFrom(layer, []);
  const box = view.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return labelsFrom(layer, []);
  const g = root.getAttribute('class') ?? '';
  const out: WorldLabel[] = [];
  // The canvases among them (a HUD, a sign's chart): as pictures, at most a few, a few times a second.
  const canvases = (root instanceof HTMLCanvasElement ? [root] : [...root.querySelectorAll('canvas')]).slice(0, 4);
  for (const c of canvases) {
    const r = c.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const img = canvasPicture(c);
    if (!img) continue;
    const s: [number, number] = [(r.left + r.width / 2 - box.left) / box.width, (r.top + r.height / 2 - box.top) / box.height];
    out.push({ p: [0, 0, 0], s, t: '', g, k: c.getAttribute('class') ?? '', tf: 'translate(-50%, -50%)', hc: hostCamera || undefined, img, sz: [r.width / box.width, r.height / box.height] });
  }
  for (const el of root.querySelectorAll('*')) {
    if (out.length >= MAX_SCREEN) break;
    // Its own words only (the leaves): a box of boxes is said by its parts.
    let words = '';
    for (const n of el.childNodes) if (n.nodeType === 3) words += n.textContent ?? '';
    words = words.trim();
    if (!words) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const s: [number, number] = [(r.left + r.width / 2 - box.left) / box.width, (r.top + r.height / 2 - box.top) / box.height];
    if (s[0] < -0.1 || s[0] > 1.1 || s[1] < -0.1 || s[1] > 1.1) continue;
    out.push({ p: [0, 0, 0], s, t: words, g, k: el.getAttribute('class') ?? '', tf: 'translate(-50%, -50%)', hc: hostCamera || undefined });
  }
  labelsFrom(layer, out);
}

/** Every layer's labels said in the last second, the message's size kept. */
export function collectLabels(now = performance.now()): WorldLabel[] {
  const out: WorldLabel[] = [];
  for (const [layer, f] of frames) {
    if (now - f.at > 1000) {
      frames.delete(layer);
      continue;
    }
    for (const l of f.list) {
      if (out.length >= MAX_LABELS) break;
      if (!l.p.every(Number.isFinite) || (l.q && !l.q.every(Number.isFinite))) continue;
      out.push(l.t.length > MAX_TEXT ? { ...l, t: `${l.t.slice(0, MAX_TEXT - 1)}…` } : l);
    }
  }
  return out;
}

/** The labels as one message, cut to its size (the later ones left out). */
export function labelsMessage(list: WorldLabel[]): string {
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const slim = [...list.filter((l) => !l.img), ...list.filter((l) => l.img)].map((l) => ({ ...l, p: l.p.map(round), q: l.q?.map(round) }));
  let msg = JSON.stringify({ labels: slim });
  let n = slim.length;
  while (msg.length > MAX_BYTES && n > 0) {
    n = Math.floor(n * 0.8);
    msg = JSON.stringify({ labels: slim.slice(0, n) });
  }
  return msg;
}

interface Tauri {
  invoke(cmd: string, args?: unknown): Promise<unknown>;
}

/**
 * On the host page with the native viewport: the labels to the viewport's streams, when they
 * changed, at most five times a second. Returns its stop.
 */
export function startLabelSender(): () => void {
  const tauri = (globalThis as unknown as { __TAURI_INTERNALS__?: Tauri }).__TAURI_INTERNALS__;
  if (!tauri) return () => {};
  wanted = true;
  let last = '';
  let busy = false;
  const id = window.setInterval(() => {
    if (busy) return;
    const msg = labelsMessage(collectLabels());
    if (msg === last) return;
    last = msg;
    busy = true;
    void tauri
      .invoke('video_labels', { json: msg })
      .catch(() => undefined)
      .finally(() => (busy = false));
  }, 200);
  return () => {
    window.clearInterval(id);
    wanted = false;
    frames.clear();
  };
}

// For the probes (`native/tools/probe-video-overlays.mjs`): what the host page would send now.
if (typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__heat3dVideoLabels = { collect: collectLabels };

/** What a member watching as video received: the host's labels. */
export const useVideoLabels = create<{ labels: WorldLabel[]; set: (l: WorldLabel[]) => void }>((set) => ({
  labels: [],
  set: (labels) => set({ labels }),
}));

/** A labels message from the stream, checked: the labels kept, or null when it is not one. */
export function parseLabels(data: string): WorldLabel[] | null {
  if (data.length > MAX_BYTES + 1024 || !data.startsWith('{"labels"')) return null;
  try {
    const j = JSON.parse(data) as { labels?: unknown };
    if (!Array.isArray(j.labels)) return null;
    const ok = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
    const str = (v: unknown, n = 200) => (typeof v === 'string' ? v.slice(0, n) : undefined);
    const out: WorldLabel[] = [];
    for (const l of j.labels.slice(0, MAX_LABELS) as Record<string, unknown>[]) {
      if (!l || !ok(l.p)) continue;
      const sc = Array.isArray(l.s) && l.s.length === 2 && l.s.every((x) => typeof x === 'number' && Number.isFinite(x)) ? ([l.s[0], l.s[1]] as [number, number]) : undefined;
      const st: Record<string, string> = {};
      if (l.st && typeof l.st === 'object') {
        for (const [k, v] of Object.entries(l.st as Record<string, unknown>).slice(0, 12)) {
          // Colours, widths and the like only: no url(), no expressions.
          if (typeof v === 'string' && /^[-\w]+$/.test(k) && /^[#\w\s.,%()-]{0,64}$/.test(v) && !/url\s*\(/i.test(v)) st[k] = v;
        }
      }
      out.push({
        p: l.p,
        t: str(l.t, MAX_TEXT) ?? '',
        g: (str(l.g, 60) ?? '').replace(/[^\w -]/g, ''),
        k: (str(l.k, 120) ?? '').replace(/[^\w -]/g, ''),
        dx: typeof l.dx === 'number' && Number.isFinite(l.dx) ? l.dx : undefined,
        dy: typeof l.dy === 'number' && Number.isFinite(l.dy) ? l.dy : undefined,
        tf: str(l.tf, 60)?.replace(/[^\w ().,%-]/g, ''),
        st,
        q: ok(l.q) ? l.q : undefined,
        s: sc,
        hc: l.hc === true || undefined,
        img: typeof l.img === 'string' && l.img.length <= IMG_MAX && IMG_RE.test(l.img) ? l.img : undefined,
        sz: Array.isArray(l.sz) && l.sz.length === 2 && l.sz.every((x) => typeof x === 'number' && x > 0 && x <= 2) ? ([l.sz[0], l.sz[1]] as [number, number]) : undefined,
      });
    }
    return out;
  } catch {
    return null;
  }
}
