/**
 * In-world labels drawn by the native viewport (`format.ts`, `labels.rs`).
 *
 * In the app the world is drawn by the native viewport under the page, and the page's label layers
 * (units' names, markers, objectives, measurements, the cockpit's ladder) were the page's own DOM
 * over it: two pictures on two clocks, which slid against each other while the camera moved. Here
 * the layers keep laying their elements out exactly as before - which, where, decluttered, faded -
 * and say what each one is anchored to (`anchor`, `segments`, `ring`, `hud`). After the frame, every
 * element so anchored is read back (its box, its words, its colours) and sent to the viewport with
 * the frame's packet as boxes, glyphs and lines, each group at its anchor in the world; the viewport
 * places them with the camera of the very picture it draws. The page's own copies stay laid out
 * (clicks find them) but are not shown (`data-nd`).
 *
 * Off (the browser, the web engine in the app, `heat3d.nativeLabels` = 'off') every call returns at once.
 */

import { PacketWriter, SECTION } from '../framePacket';
import { LabelAtlas, type AtlasEntry } from './atlas';
import { watchRect } from '../watchRect';
import {
  LABEL_ATLAS_RESET,
  LABEL_BOX,
  LABEL_GROUP_WORDS,
  LABEL_ITEM,
  LABEL_ITEM_WORDS,
  LABEL_KEEP_ITEMS,
  LABEL_LINE,
  LABEL_NONE,
  LABEL_GLYPH_WORDS,
  LABEL_RUN_GLYPHS,
  LABEL_RUN_ITEMS,
  LABEL_RUN_SPRITES,
  LABEL_SNAP,
  LABEL_SPRITE,
  LABEL_SPRITE_WORDS,
  LABEL_TRI,
  LABEL_USES,
  LABEL_USE_WORDS,
} from './format';
import { HudRecorder } from './hud';

/** The attribute that hides a page copy the viewport draws. */
export const HIDDEN_ATTR = 'data-nd';
/** The setting: 'off' keeps the labels on the page (as before, with the presents in step). */
export const NATIVE_LABELS_KEY = 'heat3d.nativeLabels';
/**
 * Milliseconds a frame may spend on labels new to it (their look read from the page, their glyphs
 * drawn into the atlas). The rest wait for the next frames, so thousands of labels shown at once
 * come in over a few frames instead of one frame of a third of a second (capacity benchmark
 * 2026-12-13: 340 ms for 3,200 labels, 95 ms of glyphs for 1,000).
 */
export const NEW_LABEL_MS = 4;
/** Frames a visual the viewport keeps may go unused before it is let go there. */
export const VISUAL_KEEP_FRAMES = 600;
/**
 * Frames a text label not given again (covered by another, off screen) is kept hidden before it is forgotten: back
 * within them with new words, its old look is let go at once; with the same words, its look is used again. Forgotten
 * at once, a label covered every other frame left each of its old looks in the viewport for `VISUAL_KEEP_FRAMES`
 * (7,500 looks kept for 80 labels on show with 2,000 figures, capacity benchmark 2026-12-14). Its look is not let go
 * when it is forgotten (unused that long, the viewport has let it go by then): letting it go after 120 frames made
 * the labels that came back later send their looks again, 17 kB of labels a frame instead of 10.
 */
export const TEXT_KEEP_FRAMES = VISUAL_KEEP_FRAMES;

/** What the layers need of the engine. */
export interface LabelEngine {
  project(x: number, y: number, z: number): { x: number; y: number } | null;
  cameraPose(): { position: { x: number; y: number; z: number } };
  readonly canvas: HTMLCanvasElement;
}

/** A growable run of words, written as u32 or f32. */
export class WordRun {
  u32 = new Uint32Array(1024);
  f32 = new Float32Array(this.u32.buffer);
  n = 0;
  reset(): void {
    this.n = 0;
  }
  room(k: number): number {
    if (this.n + k > this.u32.length) {
      let size = this.u32.length;
      while (this.n + k > size) size *= 2;
      const next = new Uint32Array(size);
      next.set(this.u32.subarray(0, this.n));
      this.u32 = next;
      this.f32 = new Float32Array(next.buffer);
    }
    const at = this.n;
    this.n += k;
    return at;
  }
  view(): Uint32Array {
    return this.u32.subarray(0, this.n);
  }
}

/** Not clipped (the viewport cuts to the canvas). */
const NO_CLIP = [-1e7, -1e7, 1e7, 1e7] as const;

/** One item's words; the caller fills in what it needs. */
export function item(run: WordRun, kind: number, group: number, clip: readonly number[] = NO_CLIP): number {
  const at = run.room(LABEL_ITEM_WORDS);
  const u = run.u32;
  const f = run.f32;
  u.fill(0, at, at + LABEL_ITEM_WORDS);
  u[at + LABEL_ITEM.kind] = kind;
  u[at + LABEL_ITEM.g0] = group;
  u[at + LABEL_ITEM.g1] = LABEL_NONE;
  u[at + LABEL_ITEM.g2] = LABEL_NONE;
  for (let k = 0; k < 4; k++) f[at + LABEL_ITEM.clip + k] = clip[k];
  f[at + LABEL_ITEM.opacity] = 1;
  return at;
}

// ---------------------------------------------------------------- colours and styles

/** A CSS colour as computed (`rgb()`, `rgba()`, `color(srgb ...)`) as RGBA8, red in the low byte; null when none. */
export function packColor(css: string | null | undefined, alpha = 1): number {
  if (!css || css === 'none' || css === 'transparent') return 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 1;
  const m = /^rgba?\(([^)]+)\)/.exec(css);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat);
    [r, g, b] = p;
    if (p.length > 3) a = p[3];
  } else {
    const c = /^color\(srgb\s+([^)]+)\)/.exec(css);
    if (c) {
      const p = c[1].split(/[\s/]+/).filter(Boolean).map(parseFloat);
      r = p[0] * 255;
      g = p[1] * 255;
      b = p[2] * 255;
      if (p.length > 3) a = p[3];
    } else if (/^#[0-9a-f]{3,8}$/i.test(css)) {
      const h = css.slice(1);
      const x = h.length <= 4 ? [...h].map((d) => parseInt(d + d, 16)) : (h.match(/../g) ?? []).map((d) => parseInt(d, 16));
      [r, g, b] = x;
      if (x.length > 3) a = x[3] / 255;
    } else return 0;
  }
  a = Math.max(0, Math.min(1, a * alpha));
  const q = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (q(r) | (q(g) << 8) | (q(b) << 16) | (q(a * 255) << 24)) >>> 0;
}

/** The shadows of a computed `text-shadow` (colour first, as Chromium writes it), topmost first. */
export function textShadows(css: string): { dx: number; dy: number; blur: number; color: number }[] {
  if (!css || css === 'none') return [];
  const out: { dx: number; dy: number; blur: number; color: number }[] = [];
  let depth = 0;
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(css.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(css.slice(start));
  for (const p of parts) {
    const s = p.trim();
    const col = /^(rgba?\([^)]*\)|color\([^)]*\)|#[0-9a-f]+)/i.exec(s) ?? /(rgba?\([^)]*\)|color\([^)]*\)|#[0-9a-f]+)$/i.exec(s);
    const rest = col ? s.replace(col[0], '') : s;
    const n = rest.match(/-?[\d.]+px/g)?.map(parseFloat) ?? [];
    out.push({ dx: n[0] ?? 0, dy: n[1] ?? 0, blur: n[2] ?? 0, color: packColor(col ? col[0] : 'rgb(0,0,0)') });
  }
  return out;
}

/** A canvas font for a computed style at `size` pixels. */
export function fontOf(cs: CSSStyleDeclaration, size: number): string {
  const style = cs.fontStyle && cs.fontStyle !== 'normal' ? `${cs.fontStyle} ` : '';
  const weight = cs.fontWeight && cs.fontWeight !== '400' && cs.fontWeight !== 'normal' ? `${cs.fontWeight} ` : '';
  return `${style}${weight}${Math.round(size * 100) / 100}px ${cs.fontFamily}`;
}

/** A computed `content` as its words, or null for none. */
function contentText(c: string): string | null {
  if (!c || c === 'none' || c === 'normal') return null;
  const m = /^"((?:[^"\\]|\\.)*)"$/.exec(c);
  if (!m) return null;
  return m[1].replace(/\\(.)/g, '$1');
}

// ---------------------------------------------------------------- an element read back

export interface BoxPart {
  k: 'box';
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  bg: number;
  bw: [number, number, number, number];
  bc: [number, number, number, number];
}
export interface TextPart {
  k: 'text';
  /** Canvas font without its size, and the size (CSS pixels). */
  cs: CSSStyleDeclaration;
  family: string;
  size: number;
  /** Each line: its pen start and baseline (CSS pixels from the element's top left) and words. */
  lines: { x: number; base: number; text: string }[];
  color: number;
  shadows: { dx: number; dy: number; blur: number; color: number }[];
  /** Its letters placed by each one's own width (no pair kerning): a label the page does not lay out (`text`). */
  fast?: boolean;
}
/** A piece the viewport cannot draw from boxes and glyphs (gradients, shadows, SVG shapes, canvases): its picture. */
interface PicturePart {
  k: 'pic';
  x: number;
  y: number;
  w: number;
  h: number;
  key: string;
}
type Part = BoxPart | TextPart | PicturePart;

interface Visual {
  sig: string;
  w: number;
  h: number;
  parts: Part[];
  classOpacity: number;
  z: number;
  /** The items as made for `dpr` and the atlas's generation, relative to the group (g0 0). */
  items: Uint32Array | null;
  /** Its id where the viewport keeps it (`LABEL_USES`); 0 before its items are made. */
  vid: number;
  /** Its items as the viewport keeps them (`packVisual`), made when first sent. */
  packed?: Uint32Array;
  dpr: number;
  gen: number;
  /** A picture of it was still on its way when the items were made (`picturesReady` then). */
  waiting: number;
}

/** Inline style that only places the element: left out of what it looks like. */
const PLACE_STYLE = /(?:^|;)\s*(?:transform|opacity|left|top|right|bottom|display|visibility|will-change|translate)\s*:[^;]*/g;

function signature(el: Element): string {
  const style = (el.getAttribute('style') ?? '').replace(PLACE_STYLE, '');
  const inner = el.childElementCount ? el.innerHTML : (el.textContent ?? '');
  return `${el.getAttribute('class') ?? ''}\u0000${style}\u0000${inner}`;
}

/** The z-index of the nearest ancestor that has one (the layer's), 0 for none. */
function layerZ(el: Element): number {
  for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) {
    const z = getComputedStyle(p).zIndex;
    if (z && z !== 'auto') return parseFloat(z) || 0;
  }
  return 0;
}

const measureCache = new Map<string, Float64Array>();

/** Where each character of `text` starts in `font` (and the end), in the font's pixels: the page's layout, kerning and all. */
function advances(atlas: LabelAtlas, font: string, text: string): Float64Array {
  const key = `${font}\u0000${text}`;
  let a = measureCache.get(key);
  if (a) return a;
  const g = atlas.measure();
  g.font = font;
  a = new Float64Array(text.length + 1);
  for (let i = 1; i <= text.length; i++) a[i] = g.measureText(text.slice(0, i)).width;
  if (measureCache.size > 4000) measureCache.clear();
  measureCache.set(key, a);
  return a;
}

const charWidths = new Map<string, Map<string, number>>();

/**
 * Where each character of `text` starts in `font` (and the end), each character's width measured once:
 * for the labels laid out here rather than by the page (`NativeLabels.text`), whose words change every few
 * frames - a measure of every prefix of every new number cost more than the rest of the label.
 */
export function advancesFast(atlas: LabelAtlas, font: string, text: string): Float64Array {
  let widths = charWidths.get(font);
  if (!widths) {
    if (charWidths.size > 64) charWidths.clear();
    charWidths.set(font, (widths = new Map()));
  }
  const a = new Float64Array(text.length + 1);
  let g: ReturnType<LabelAtlas['measure']> | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    let w = widths.get(ch);
    if (w === undefined) {
      if (!g) {
        g = atlas.measure();
        g.font = font;
      }
      w = g.measureText(ch).width;
      widths.set(ch, w);
    }
    a[i + 1] = a[i] + w;
  }
  return a;
}

function fontMetrics(atlas: LabelAtlas, font: string): { asc: number; desc: number } {
  const g = atlas.measure();
  g.font = font;
  const t = g.measureText('Hg');
  return { asc: t.fontBoundingBoxAscent ?? t.actualBoundingBoxAscent, desc: t.fontBoundingBoxDescent ?? t.actualBoundingBoxDescent };
}

// ---------------------------------------------------------------- pictures

/** Pictures of the pieces drawn as pictures, by key: null while on their way. */
const pictures = new Map<string, { img: HTMLImageElement | null }>();
/** Counts pictures that arrived: items made while one was missing are made again. */
let picturesReady = 0;

const SHAPES = new Set(['path', 'line', 'polyline', 'polygon', 'use', 'image', 'foreignObject']);

/** Whether `e` (with its children) needs a picture: what boxes and glyphs do not draw. */
function complex(e: Element, cs: CSSStyleDeclaration): boolean {
  if (e instanceof SVGElement) {
    if (SHAPES.has(e.tagName)) return true;
    for (const c of e.children) if (c instanceof SVGElement && SHAPES.has(c.tagName)) return true;
    return false;
  }
  if (e instanceof HTMLCanvasElement || e instanceof HTMLImageElement || e instanceof HTMLVideoElement) return true;
  if (cs.backgroundImage !== 'none' || (cs.boxShadow && cs.boxShadow !== 'none') || (cs.filter && cs.filter !== 'none')) return true;
  for (const which of ['::before', '::after'] as const) {
    const p = getComputedStyle(e, which);
    if (p.content === 'none' || p.content === 'normal') continue;
    if (contentText(p.content) === null || p.backgroundImage !== 'none' || packColor(p.backgroundColor) >>> 24 || parseFloat(p.borderTopWidth) > 0) return true;
  }
  return false;
}

/** A copy of `src` with its computed style written on it (and its pseudo-elements' as rules in `rules`). */
function styledCopy(src: Element, rules: string[], root: boolean): Node {
  const copy = src.cloneNode(false) as Element;
  copy.removeAttribute(HIDDEN_ATTR);
  copy.removeAttribute('id');
  const cs = getComputedStyle(src);
  const decl = (s: CSSStyleDeclaration) => {
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const k = s[i];
      out += `${k}:${s.getPropertyValue(k)};`;
    }
    return out;
  };
  let style = decl(cs);
  if (root) style += 'position:static;transform:none;left:0;top:0;margin:0;opacity:1;visibility:visible;';
  copy.setAttribute('style', style);
  if (root && src instanceof SVGElement) copy.removeAttribute('transform');
  for (const which of ['::before', '::after'] as const) {
    const p = getComputedStyle(src, which);
    if (p.content === 'none' || p.content === 'normal') continue;
    const cls = `nl${rules.length}`;
    copy.setAttribute('class', `${copy.getAttribute('class') ?? ''} ${cls}`);
    rules.push(`.${cls}${which}{${decl(p)}}`);
  }
  for (const n of src.childNodes) {
    if (n instanceof HTMLCanvasElement) {
      const img = document.createElementNS('http://www.w3.org/1999/xhtml', 'img');
      try {
        img.setAttribute('src', n.toDataURL());
      } catch {
        continue;
      }
      img.setAttribute('style', decl(getComputedStyle(n)));
      copy.appendChild(img);
    } else if (n instanceof Element) copy.appendChild(styledCopy(n, rules, false));
    else if (n.nodeType === Node.TEXT_NODE) copy.appendChild(n.cloneNode());
  }
  return copy;
}

/** The picture of `e` (CSS pixels `r`), drawn by the browser from an SVG of it; its key, null where none can be made. */
function pictureOf(e: Element, r: DOMRect): { key: string; margin: number } | null {
  if (r.width < 0.5 || r.height < 0.5) return null;
  const svg = e instanceof SVGGraphicsElement;
  // SVG shapes' strokes reach past their box.
  const margin = svg ? 4 : (e instanceof HTMLElement && getComputedStyle(e).boxShadow !== 'none' ? 4 : 0);
  const key = `${signature(e)}\u0000${e instanceof SVGElement ? (e.getAttribute('d') ?? '') : ''}\u0000${Math.round(r.width * 4)}x${Math.round(r.height * 4)}`;
  if (pictures.has(key)) return { key, margin };
  if (pictures.size > 2000) pictures.clear();
  const slot: { img: HTMLImageElement | null } = { img: null };
  pictures.set(key, slot);
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const W = r.width + margin * 2;
  const H = r.height + margin * 2;
  const rules: string[] = [];
  let body: string;
  const ser = new XMLSerializer();
  if (svg) {
    let box: DOMRect | SVGRect;
    try {
      box = (e as SVGGraphicsElement).getBBox();
    } catch {
      return null;
    }
    const copy = styledCopy(e, rules, true);
    body = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(W * dpr)}" height="${Math.ceil(H * dpr)}" viewBox="${box.x - margin} ${box.y - margin} ${box.width + margin * 2} ${box.height + margin * 2}">${rules.length ? `<style>${rules.join('')}</style>` : ''}${ser.serializeToString(copy)}</svg>`;
  } else {
    const copy = styledCopy(e, rules, true);
    body = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(W * dpr)}" height="${Math.ceil(H * dpr)}" viewBox="${-margin} ${-margin} ${W} ${H}"><foreignObject x="0" y="0" width="${r.width}" height="${r.height}"><div xmlns="http://www.w3.org/1999/xhtml">${rules.length ? `<style>${rules.join('')}</style>` : ''}${ser.serializeToString(copy)}</div></foreignObject></svg>`;
  }
  const img = new Image();
  img.decoding = 'async';
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(body)}`;
  img
    .decode()
    .then(() => {
      slot.img = img;
      picturesReady++;
    })
    .catch(() => {
      // Left out: the piece is not drawn (its key stays, so it is not tried every frame).
    });
  return { key, margin };
}

/** The element's look, read back from the page's own layout and styles (CSS pixels from its top left). */
function readVisual(el: Element, rect: DOMRect, atlas: LabelAtlas): Omit<Visual, 'sig' | 'items' | 'vid' | 'dpr' | 'gen' | 'waiting'> {
  const parts: Part[] = [];
  const text = (node: Text, cs: CSSStyleDeclaration, before: { text: string; cs: CSSStyleDeclaration } | null, after: { text: string; cs: CSSStyleDeclaration } | null) => {
    const raw = node.data;
    if (!raw.trim() && !before && !after) return;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0);
    const size = parseFloat(cs.fontSize) || 11;
    const font = fontOf(cs, size);
    const m = fontMetrics(atlas, font);
    const pre = cs.whiteSpace.startsWith('pre') || cs.whiteSpace === 'break-spaces';
    let lines = pre ? raw.split('\n') : [raw.replace(/\s+/g, ' ').trim()];
    if (!pre && lines[0] === '') lines = [];
    const color = packColor(el instanceof SVGElement ? cs.fill : cs.color);
    const shadows = textShadows(cs.textShadow);
    const out: TextPart = { k: 'text', cs, family: cs.fontFamily, size, lines: [], color, shadows };
    // Line boxes: the rects by their top.
    const tops: DOMRect[] = [];
    for (const r of rects) if (!tops.some((t) => Math.abs(t.top - r.top) < 1)) tops.push(r);
    const nonEmpty = lines.filter((l) => l.length > 0);
    if (tops.length === nonEmpty.length || (tops.length === 1 && nonEmpty.length === 1)) {
      let k = 0;
      for (const l of lines) {
        if (!l.length) continue;
        const r = tops[k++];
        if (!r) break;
        out.lines.push({ x: r.left - rect.left, base: r.top - rect.top + m.asc, text: l });
      }
    } else if (raw.length < 400) {
      // Wrapped or otherwise unknown lines: each character where the layout put it.
      for (let i = 0; i < raw.length; i++) {
        if (!raw[i].trim()) continue;
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        if (!r.width && !r.height) continue;
        out.lines.push({ x: r.left - rect.left, base: r.top - rect.top + m.asc, text: raw[i] });
      }
    }
    // A sign before or after the words (`::before`, `::after`): beside the first or last line.
    if (before && out.lines[0]) {
      const bs = parseFloat(before.cs.fontSize) || size;
      const bfont = fontOf(before.cs, bs);
      const w = advances(atlas, bfont, before.text);
      const gap = parseFloat(before.cs.marginRight) || 0;
      const first = out.lines[0];
      parts.push({ k: 'text', cs: before.cs, family: before.cs.fontFamily, size: bs, lines: [{ x: first.x - gap - w[w.length - 1], base: first.base, text: before.text }], color: packColor(before.cs.color), shadows: textShadows(before.cs.textShadow) });
    }
    if (out.lines.length) parts.push(out);
    if (after && out.lines.length) {
      const as = parseFloat(after.cs.fontSize) || size;
      const last = out.lines[out.lines.length - 1];
      const w = advances(atlas, font, last.text);
      parts.push({ k: 'text', cs: after.cs, family: after.cs.fontFamily, size: as, lines: [{ x: last.x + w[w.length - 1] + (parseFloat(after.cs.marginLeft) || 0), base: last.base, text: after.text }], color: packColor(after.cs.color), shadows: textShadows(after.cs.textShadow) });
    }
  };
  const walk = (e: Element) => {
    const cs = getComputedStyle(e);
    if (cs.display === 'none') return;
    const r = e === el ? rect : e.getBoundingClientRect();
    const x = r.left - rect.left;
    const y = r.top - rect.top;
    if (complex(e, cs)) {
      const pic = pictureOf(e, r);
      if (pic) parts.push({ k: 'pic', x: x - pic.margin, y: y - pic.margin, w: r.width + pic.margin * 2, h: r.height + pic.margin * 2, key: pic.key });
      return;
    }
    if (e instanceof SVGCircleElement || e instanceof SVGRectElement || e instanceof SVGEllipseElement) {
      const sw = parseFloat(cs.strokeWidth) || 0;
      const stroke = cs.stroke !== 'none' ? packColor(cs.stroke, parseFloat(cs.strokeOpacity) || 1) : 0;
      const fill = cs.fill !== 'none' ? packColor(cs.fill, parseFloat(cs.fillOpacity) || 1) : 0;
      const round = !(e instanceof SVGRectElement);
      parts.push({ k: 'box', x: x - sw / 2, y: y - sw / 2, w: r.width + sw, h: r.height + sw, r: round ? (Math.min(r.width, r.height) + sw) / 2 : 0, bg: fill, bw: [sw, sw, sw, sw], bc: [stroke, stroke, stroke, stroke] });
      return;
    }
    if (!(e instanceof SVGElement)) {
      const bw: [number, number, number, number] = [parseFloat(cs.borderLeftWidth) || 0, parseFloat(cs.borderTopWidth) || 0, parseFloat(cs.borderRightWidth) || 0, parseFloat(cs.borderBottomWidth) || 0];
      const bc: [number, number, number, number] = [packColor(cs.borderTopColor), packColor(cs.borderRightColor), packColor(cs.borderBottomColor), packColor(cs.borderLeftColor)];
      const bg = packColor(cs.backgroundColor);
      const rr = cs.borderTopLeftRadius;
      const radius = rr.endsWith('%') ? (parseFloat(rr) / 100) * Math.min(r.width, r.height) : parseFloat(rr) || 0;
      if (bg >>> 24 || bw.some((w, i) => w > 0 && bc[i] >>> 24)) parts.push({ k: 'box', x, y, w: r.width, h: r.height, r: radius, bg, bw, bc });
    }
    const pseudo = (which: '::before' | '::after') => {
      const p = getComputedStyle(e, which);
      const t = contentText(p.content);
      return t ? { text: t, cs: p } : null;
    };
    const before = pseudo('::before');
    const after = pseudo('::after');
    let wroteSigns = false;
    for (const n of e.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) {
        text(n as Text, cs, wroteSigns ? null : before, null);
        wroteSigns = wroteSigns || !!before;
      } else if (n instanceof Element) walk(n);
    }
    if (after) {
      // After the last text node's words.
      const last = [...e.childNodes].reverse().find((n) => n.nodeType === Node.TEXT_NODE && (n as Text).data.trim()) as Text | undefined;
      if (last) text(last, cs, null, after);
    }
    if (before && !wroteSigns) {
      // Only the sign: at the content box's start, on the first line.
      const m = fontMetrics(atlas, fontOf(before.cs, parseFloat(before.cs.fontSize) || 11));
      const px = x + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0);
      const lh = parseFloat(cs.lineHeight) || (m.asc + m.desc);
      const py = y + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.paddingTop) || 0) + (lh - (m.asc + m.desc)) / 2 + m.asc;
      parts.push({ k: 'text', cs: before.cs, family: before.cs.fontFamily, size: parseFloat(before.cs.fontSize) || 11, lines: [{ x: px, base: py, text: before.text }], color: packColor(before.cs.color), shadows: textShadows(before.cs.textShadow) });
    }
  };
  walk(el);
  // The element's own opacity by its classes (the hiding attribute set aside).
  const had = el.hasAttribute(HIDDEN_ATTR);
  if (had) el.removeAttribute(HIDDEN_ATTR);
  const own = parseFloat(getComputedStyle(el).opacity);
  if (had) el.setAttribute(HIDDEN_ATTR, '');
  return { w: rect.width, h: rect.height, parts, classOpacity: Number.isFinite(own) ? own : 1, z: layerZ(el) };
}

/** A visual's items for `dpr`: group 0, offsets in device pixels from the group's (whole-pixel) place. */
/** The words `makeItems` writes into, kept between calls (a visual's items are copied out of it). */
const scratchRun = new WordRun();

function makeItems(v: Visual, dpr: number, atlas: LabelAtlas): Uint32Array {
  const run = scratchRun;
  run.reset();
  const shadows: (() => void)[] = [];
  for (const p of v.parts) {
    if (p.k === 'pic') {
      const img = pictures.get(p.key)?.img;
      if (!img) {
        v.waiting = picturesReady;
        continue;
      }
      const w = Math.max(1, Math.round(p.w * dpr));
      const h = Math.max(1, Math.round(p.h * dpr));
      const e = atlas.entry(`pic\u0000${p.key}\u0000${w}x${h}`, w, h, 0, 0, (g) => g.drawImage(img, 0, 0, w, h));
      if (!e) continue;
      const at = item(run, LABEL_SPRITE, 0);
      const f = run.f32;
      f[at + LABEL_ITEM.o0] = Math.round(p.x * dpr);
      f[at + LABEL_ITEM.o0 + 1] = Math.round(p.y * dpr);
      f[at + LABEL_ITEM.o1] = e.w;
      f[at + LABEL_ITEM.o1 + 1] = e.h;
      f[at + LABEL_ITEM.uv] = e.x;
      f[at + LABEL_ITEM.uv + 1] = e.y;
      f[at + LABEL_ITEM.uv + 2] = e.w;
      f[at + LABEL_ITEM.uv + 3] = e.h;
      run.u32[at + LABEL_ITEM.color] = 0xffffffff;
      continue;
    }
    if (p.k === 'box') {
      const at = item(run, LABEL_BOX, 0);
      const f = run.f32;
      f[at + LABEL_ITEM.o0] = p.x * dpr;
      f[at + LABEL_ITEM.o0 + 1] = p.y * dpr;
      f[at + LABEL_ITEM.o1] = p.w * dpr;
      f[at + LABEL_ITEM.o1 + 1] = p.h * dpr;
      for (let k = 0; k < 4; k++) f[at + LABEL_ITEM.uv + k] = p.bw[k] * dpr;
      f[at + LABEL_ITEM.r] = p.r * dpr;
      run.u32[at + LABEL_ITEM.color] = p.bg;
      for (let k = 0; k < 4; k++) run.u32[at + LABEL_ITEM.borders + k] = p.bc[k];
      continue;
    }
    glyphRun(run, atlas, p, dpr, shadows);
  }
  // Shadows under every word of the element, then the words (a later word's shadow must not cover an earlier word).
  if (shadows.length) {
    const words = run.view().slice();
    run.reset();
    for (const s of shadows) s();
    const at = run.room(words.length);
    run.u32.set(words, at);
  }
  return run.view().slice();
}

/** A text part's glyphs (and, through `shadows`, their shadows' glyphs) as sprites. */
function glyphRun(run: WordRun, atlas: LabelAtlas, p: TextPart, dpr: number, shadows: (() => void)[]): void {
  const font = fontOf(p.cs, p.size * dpr);
  const put = (r: WordRun, e: AtlasEntry, x: number, y: number, color: number) => {
    const at = item(r, LABEL_SPRITE, 0);
    const f = r.f32;
    f[at + LABEL_ITEM.o0] = x - e.ox;
    f[at + LABEL_ITEM.o0 + 1] = y - e.oy;
    f[at + LABEL_ITEM.o1] = e.w;
    f[at + LABEL_ITEM.o1 + 1] = e.h;
    f[at + LABEL_ITEM.uv] = e.x;
    f[at + LABEL_ITEM.uv + 1] = e.y;
    f[at + LABEL_ITEM.uv + 2] = e.w;
    f[at + LABEL_ITEM.uv + 3] = e.h;
    r.u32[at + LABEL_ITEM.color] = color;
  };
  for (const l of p.lines) {
    const adv = p.fast ? advancesFast(atlas, font, l.text) : advances(atlas, font, l.text);
    const base = Math.round(l.base * dpr);
    const x0 = l.x * dpr;
    for (let i = 0; i < l.text.length; i++) {
      const ch = l.text[i];
      // A surrogate pair is one glyph.
      const code = ch.charCodeAt(0);
      const glyph = code >= 0xd800 && code < 0xdc00 && i + 1 < l.text.length ? l.text.slice(i, i + 2) : ch;
      const pen = x0 + adv[i];
      let whole = Math.floor(pen);
      let phase = Math.round((pen - whole) * 4);
      if (phase === 4) {
        whole++;
        phase = 0;
      }
      if (glyph.trim()) {
        for (let s = p.shadows.length - 1; s >= 0; s--) {
          const sh = p.shadows[s];
          if (!(sh.color >>> 24)) continue;
          const blur = Math.round(sh.blur * dpr * 2) / 2;
          shadows.push(() => {
            const e = atlas.glyph(font, glyph, phase, blur);
            if (e) put(run, e, whole + Math.round(sh.dx * dpr), base + Math.round(sh.dy * dpr), sh.color);
          });
          // Made now, so the atlas has it before the frame is written.
          atlas.glyph(font, glyph, phase, blur);
        }
        const e = atlas.glyph(font, glyph, phase, 0);
        if (e) put(run, e, whole, base, p.color);
      }
      if (glyph.length === 2) i++;
    }
  }
}

// ---------------------------------------------------------------- the layer

interface Anchored {
  x: number;
  y: number;
  z: number;
  /** Where the anchor was on the canvas (CSS pixels) when the element was placed by it. */
  px: number;
  py: number;
  visual: Visual | null;
  /** The visual it was last drawn with: drawn on while a changed one waits for a later frame. */
  shown?: Visual;
}

interface Segments {
  pts: number[];
  sig: string;
  look: { color: number; width: number; on: number; off: number } | null;
}

/** A label given by `NativeLabels.text` this frame: no element of the page behind it. */
/** A text label's words made in a look (`textVisuals`), by its key; `dead` once let go. */
interface TextVisual {
  v: Visual;
  used: number;
  key: string;
  dead?: boolean;
}

interface TextLabel {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  words: string;
  look: string;
  style: string;
  /** The `write` it was given for (older ones are no longer shown). */
  stamp: number;
  /** The visual it was last drawn with: drawn on while its new words wait for a later frame. */
  shown?: Visual;
  /** Its words' visual and what it was found for: the same words, look and scale find it again without a key made and looked up. */
  found?: { tv: TextVisual; words: string; look: string; style: string; dpr: number; gen: number };
}

/**
 * A look of the page's labels (a class and an inline style), read once from an element of the page
 * that has it with a word in it: what any words in that look are drawn as.
 */
export interface Look {
  el: HTMLElement;
  epoch: number;
  /** Its read-back look, null where it has no text in it (nothing drawn). */
  base: Omit<Visual, 'sig' | 'items' | 'vid' | 'dpr' | 'gen' | 'waiting'> | null;
  /** The box round the words (grows with them), and the words' part. */
  root: BoxPart | null;
  text: TextPart | null;
  /** The template's words' width and a line's height (CSS pixels). */
  textW: number;
  lh: number;
}

/** The words the looks are read with. */
const LOOK_SAMPLE = 'Hg';

/**
 * The look of `words` in `look`: its parts as the page would lay them out, the box grown by the
 * words' width and lines (each line where the template's first is, a line's height further down).
 */
export function textVisualOf(look: Look, words: string, atlas: LabelAtlas): Omit<Visual, 'sig' | 'items' | 'vid' | 'dpr' | 'gen' | 'waiting'> | null {
  const base = look.base;
  const tp = look.text;
  if (!base || !tp || !tp.lines.length) return null;
  const lines = words.split('\n');
  const font = fontOf(tp.cs, tp.size);
  let longest = 0;
  for (const l of lines) {
    const a = advancesFast(atlas, font, l);
    longest = Math.max(longest, a[a.length - 1]);
  }
  const dw = longest - look.textW;
  const dh = (lines.length - 1) * look.lh;
  const first = tp.lines[0];
  const parts: Part[] = base.parts.map((p) => {
    if (p === look.root) return { ...p, w: p.w + dw, h: p.h + dh };
    if (p === tp) return { ...tp, fast: true, lines: lines.map((text, i) => ({ x: first.x, base: first.base + i * look.lh, text })) };
    return p;
  });
  return { w: base.w + dw, h: base.h + dh, parts, classOpacity: base.classOpacity, z: base.z };
}

/**
 * A visual's items as the viewport keeps them (`LABEL_USES`): runs of whole items and of sprites,
 * a sprite in `LABEL_SPRITE_WORDS` rather than a whole item's 28 words.
 */
export function packVisual(items: Uint32Array): Uint32Array {
  const f = new Float32Array(items.buffer, items.byteOffset, items.length);
  const n = items.length / LABEL_ITEM_WORDS;
  // At most: a run head (with a tint) per item and every item whole.
  const out = new Uint32Array(1 + n * (3 + LABEL_ITEM_WORDS));
  const of = new Float32Array(out.buffer);
  let o = 1;
  let runs = 0;
  let run = -1;
  let countAt = -1;
  let runTint = 0;
  for (let at = 0; at < items.length; at += LABEL_ITEM_WORDS) {
    const ux = f[at + LABEL_ITEM.uv];
    const uy = f[at + LABEL_ITEM.uv + 1];
    const uw = f[at + LABEL_ITEM.uv + 2];
    const uh = f[at + LABEL_ITEM.uv + 3];
    const plain =
      items[at + LABEL_ITEM.kind] === LABEL_SPRITE &&
      f[at + LABEL_ITEM.r] === 0 &&
      f[at + LABEL_ITEM.opacity] === 1 &&
      f[at + LABEL_ITEM.clip] === NO_CLIP[0] &&
      f[at + LABEL_ITEM.clip + 1] === NO_CLIP[1] &&
      f[at + LABEL_ITEM.clip + 2] === NO_CLIP[2] &&
      f[at + LABEL_ITEM.clip + 3] === NO_CLIP[3] &&
      f[at + LABEL_ITEM.o1] === uw &&
      f[at + LABEL_ITEM.o1 + 1] === uh &&
      texel(ux) &&
      texel(uy) &&
      texel(uw) &&
      texel(uh);
    const ox = f[at + LABEL_ITEM.o0];
    const oy = f[at + LABEL_ITEM.o0 + 1];
    const tint = items[at + LABEL_ITEM.color];
    // A glyph at a whole pixel (as text's are): three words, its tint the run's.
    const glyph = plain && whole16(ox) && whole16(oy);
    const kind = glyph ? LABEL_RUN_GLYPHS : plain ? LABEL_RUN_SPRITES : LABEL_RUN_ITEMS;
    if (kind !== run || (glyph && tint !== runTint)) {
      out[o++] = kind;
      countAt = o++;
      out[countAt] = 0;
      if (glyph) out[o++] = runTint = tint;
      run = kind;
      runs++;
    }
    out[countAt]++;
    if (glyph) {
      out[o] = ((ox & 0xffff) | (oy << 16)) >>> 0;
      out[o + 1] = (ux | (uy << 16)) >>> 0;
      out[o + 2] = (uw | (uh << 16)) >>> 0;
      o += LABEL_GLYPH_WORDS;
    } else if (plain) {
      of[o] = f[at + LABEL_ITEM.o0];
      of[o + 1] = f[at + LABEL_ITEM.o0 + 1];
      out[o + 2] = (ux | (uy << 16)) >>> 0;
      out[o + 3] = (uw | (uh << 16)) >>> 0;
      out[o + 4] = items[at + LABEL_ITEM.color];
      o += LABEL_SPRITE_WORDS;
    } else {
      out.set(items.subarray(at, at + LABEL_ITEM_WORDS), o);
      o += LABEL_ITEM_WORDS;
    }
  }
  out[0] = runs;
  return out.slice(0, o);
}

/** A whole pixel offset that fits 16 bits, signed. */
function whole16(v: number): boolean {
  return v >= -32768 && v < 32768 && Math.floor(v) === v;
}

/** A whole texel coordinate that fits 16 bits. */
function texel(v: number): boolean {
  return v >= 0 && v < 65536 && Math.floor(v) === v;
}

export class NativeLabels {
  private engine: LabelEngine | null = null;
  /** `atlas`: the glyphs' atlas (a test's own stands in for the canvas). */
  constructor(private readonly atlas = new LabelAtlas()) {}
  private readonly anchored = new Map<Element, Anchored>();
  private readonly segs = new Map<Element, Segments>();
  private readonly huds = new Map<Element, HudRecorder>();
  private readonly polys = new Map<Element, { world: number[]; offsets: number[] | null; color: number; sig: string }>();
  private readonly hidden = new Set<Element>();
  private readonly anchors: number[] = [];
  private readonly groups = new WordRun();
  private readonly items = new WordRun();
  private lastItems = new Uint32Array(0);
  private lastGroups = new Uint32Array(0);
  private lastAnchors = new Float64Array(0);
  /** Labels the viewport has (none sent yet, or the last section's). */
  private sentAny = false;
  /** The labels given by `text`, by their caller's key. */
  private readonly texts = new Map<unknown, TextLabel>();
  /** Counts the sections written: a text label not given again since the last one is no longer shown. */
  private stamp = 0;
  /** The text labels given for the last section (the rest are kept hidden a while, `TEXT_KEEP_FRAMES`). */
  private givenTexts = 0;
  /** The looks read so far, by class and style; read again when the page's styles change (`epoch`). */
  private readonly looks = new Map<string, Look>();
  private epoch = 0;
  private lookHost: HTMLElement | null = null;
  private styleWatch: MutationObserver | null = null;
  /** The visuals of words in a look, by look, words and pixel ratio; with the section they were last used in. */
  private readonly textVisuals = new Map<string, TextVisual>();
  /** Looks a label has moved on from (its words, or an element's look): let go once nothing shows them (`letGoSuperseded`). */
  private superseded: (TextVisual | Visual)[] = [];
  /** Counts the times visuals were let go from `textVisuals`: a label's `found` holds only while it is unchanged. */
  private textGen = 0;
  /** This section's uses of kept visuals (`LABEL_USE_WORDS` each), and the last ones sent. */
  private readonly uses = new WordRun();
  private lastUses = new Uint32Array(0);
  /** The visuals the viewport keeps, by id: the section each was last used in. */
  private readonly kept = new Map<number, number>();
  /** The atlas generation `kept` belongs to: a start over forgets them all, there too. */
  private keptGen = -1;
  private nextVid = 1;
  /** Visuals new to the viewport this section, and those it may let go. */
  private defs: Visual[] = [];
  private drops: number[] = [];
  /** Labels that waited for a later frame this section (over `NEW_LABEL_MS`); counted for the probes. */
  waited = 0;
  /** Glyphs to draw into the atlas ahead of their labels, in idle time (`warm`). */
  private warmQueue: { look: string; style: string; chars: string[] }[] = [];
  private warmTimer = 0;
  /** Whether the labels are drawn by the viewport (in the app, with the native viewport, unless turned off). */
  get on(): boolean {
    return this.engine !== null;
  }

  /**
   * The canvas's place on the page, kept by `watchRect` (read when it may have changed, not in the frame): its
   * `getBoundingClientRect` in each frame made the page lay out whatever React had just changed, about 0.5 ms a
   * frame with 2,000 figures' labels (capacity benchmark 2026-12-14).
   */
  private canvasRect: { left: number; top: number; width: number } | null = null;
  private rectWatch: (() => void) | null = null;
  private canvasPlace(e: LabelEngine): { left: number; top: number; width: number } {
    return (this.canvasRect ??= e.canvas.getBoundingClientRect());
  }

  /** Starts drawing through the viewport for `engine`; null stops (the page's own layers shown again). */
  attach(engine: LabelEngine | null): void {
    this.rectWatch?.();
    this.rectWatch = null;
    this.canvasRect = null;
    this.engine = engine;
    if (engine) this.rectWatch = watchRect(engine.canvas, (r) => (this.canvasRect = r));
    if (!engine) {
      for (const el of this.hidden) el.removeAttribute(HIDDEN_ATTR);
      this.hidden.clear();
      this.anchored.clear();
      this.segs.clear();
      this.huds.clear();
      this.polys.clear();
      this.texts.clear();
      this.textVisuals.clear();
      this.superseded = [];
      this.textGen++;
      this.warmQueue = [];
    }
    this.startOver();
  }

  /** The viewport may not hold what was sent (a packet lost on its way): the next section carries every label and picture. */
  startOver(): void {
    this.atlas.clear();
    this.sentAny = false;
  }

  /**
   * A label the caller places itself, with no element of the page behind it: `words` (lines split
   * by newlines) in the look of the class `look` with the inline `style`, its top left `dx, dy`
   * CSS pixels from where the world point `x, y, z` lands. Give it again every frame it is shown;
   * one not given since the last section is gone. Nothing of the page's layout is read for it each
   * frame: its look is read once a class (`lookOf`), its words measured from the atlas's widths.
   * Returns false where it is not drawn by the viewport (then lay it out on the page as before).
   */
  text(key: unknown, x: number, y: number, z: number, dx: number, dy: number, words: string, look: string, style = ''): boolean {
    if (!this.engine) return false;
    let t = this.texts.get(key);
    if (!t) {
      t = { x, y, z, dx, dy, words, look, style, stamp: this.stamp };
      this.texts.set(key, t);
    }
    t.x = x;
    t.y = y;
    t.z = z;
    t.dx = dx;
    t.dy = dy;
    t.words = words;
    t.look = look;
    t.style = style;
    t.stamp = this.stamp;
    return true;
  }

  /**
   * Draws the glyphs of `chars` in the look `look` (and `style`) into the atlas in idle time, before
   * any label needs them: the first frame that shows a thousand labels then only places them.
   */
  warm(look: string, chars: string, style = ''): void {
    if (!this.engine || typeof window === 'undefined') return;
    const set = [...new Set([...chars].filter((c) => c.trim()))];
    if (!set.length) return;
    this.warmQueue.push({ look, style, chars: set });
    this.scheduleWarm();
  }

  private scheduleWarm(): void {
    if (this.warmTimer || !this.warmQueue.length) return;
    const run = (deadline?: IdleDeadline) => {
      this.warmTimer = 0;
      const until = performance.now() + Math.min(NEW_LABEL_MS, deadline ? deadline.timeRemaining() : NEW_LABEL_MS);
      this.warmSome(until);
      this.scheduleWarm();
    };
    const ric = (globalThis as { requestIdleCallback?: (cb: (d: IdleDeadline) => void, o?: { timeout: number }) => number }).requestIdleCallback;
    this.warmTimer = ric ? ric(run, { timeout: 200 }) : (setTimeout(run, 16) as unknown as number);
  }

  /** Glyphs from the warm queue until `until` (performance.now()). */
  private warmSome(until: number): void {
    const e = this.engine;
    if (!e) {
      this.warmQueue = [];
      return;
    }
    // Never so many that the atlas would start over (what is already drawn is worth more).
    if (this.atlas.fill > 0.5) {
      this.warmQueue = [];
      return;
    }
    const canvas = this.canvasPlace(e);
    const dpr = e.canvas.width / Math.max(1, canvas.width);
    while (this.warmQueue.length && performance.now() < until) {
      const job = this.warmQueue[0];
      const look = this.lookOf(job.look, job.style);
      const tp = look?.text;
      if (!tp) {
        this.warmQueue.shift();
        continue;
      }
      const font = fontOf(tp.cs, tp.size * dpr);
      const ch = job.chars.pop();
      if (ch === undefined) {
        this.warmQueue.shift();
        continue;
      }
      for (let phase = 0; phase < 4; phase++) {
        for (const sh of tp.shadows) if (sh.color >>> 24) this.atlas.glyph(font, ch, phase, Math.round(sh.blur * dpr * 2) / 2);
        this.atlas.glyph(font, ch, phase, 0);
      }
    }
  }

  /** The look of class `cls` with inline `style`, read from a hidden element of the page once (again when the styles change). */
  /** The page's styles changed: every look read again, every label's words made again in it (a few milliseconds a frame, each drawn as it was meanwhile). */
  restyled(): void {
    this.epoch++;
    this.textVisuals.clear();
    this.textGen++;
  }

  private lookOf(cls: string, style: string): Look | null {
    if (typeof document === 'undefined') return null;
    const key = `${cls}\u0000${style}`;
    let look = this.looks.get(key);
    if (look && look.epoch === this.epoch) return look;
    if (!this.lookHost || !this.lookHost.isConnected) {
      const host = document.createElement('div');
      host.setAttribute('aria-hidden', 'true');
      host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:visible;visibility:hidden;pointer-events:none;';
      document.body.appendChild(host);
      this.lookHost = host;
      for (const l of this.looks.values()) l.el.remove();
      this.looks.clear();
      look = undefined;
    }
    if (!this.styleWatch && typeof MutationObserver !== 'undefined') {
      // A theme, a label size, a stylesheet: every look is read again (only when something did change).
      const sig = () => `${document.documentElement.getAttribute('class')}\u0000${document.documentElement.getAttribute('style')}\u0000${document.documentElement.dataset.theme}\u0000${document.head?.childElementCount}`;
      let was = sig();
      this.styleWatch = new MutationObserver(() => {
        const now = sig();
        if (now !== was) {
          was = now;
          this.restyled();
        }
      });
      this.styleWatch.observe(document.documentElement, { attributes: true });
      if (document.head) this.styleWatch.observe(document.head, { childList: true });
    }
    let el = look?.el;
    if (!el) {
      el = document.createElement('div');
      this.lookHost.appendChild(el);
    }
    el.className = cls;
    el.setAttribute('style', `${style};transform:none;left:0;top:0`);
    el.textContent = LOOK_SAMPLE;
    const rect = el.getBoundingClientRect();
    const base = readVisual(el, rect, this.atlas);
    const text = (base.parts.find((p) => p.k === 'text') as TextPart | undefined) ?? null;
    const root = (base.parts.find((p) => p.k === 'box' && Math.abs(p.x) < 0.5 && Math.abs(p.y) < 0.5 && Math.abs(p.w - rect.width) < 0.5) as BoxPart | undefined) ?? null;
    const sample = text ? advancesFast(this.atlas, fontOf(text.cs, text.size), LOOK_SAMPLE) : null;
    const lh = text ? parseFloat(text.cs.lineHeight) || text.size * 1.3 : 0;
    look = { el, epoch: this.epoch, base: text ? base : null, root, text, textW: sample ? sample[sample.length - 1] : 0, lh };
    this.looks.set(key, look);
    // Words already made in the old look are made again.
    for (const k of this.textVisuals.keys()) if (k.startsWith(`${key}\u0001`)) this.textVisuals.delete(k);
    this.textGen++;
    return look;
  }

  private hide(el: Element): void {
    if (this.hidden.has(el)) return;
    el.setAttribute(HIDDEN_ATTR, '');
    this.hidden.add(el);
  }

  /** `el` is placed on the canvas by the world point `x, y, z` this frame (call it where the element's place is set). */
  anchor(el: Element, x: number, y: number, z: number): void {
    const e = this.engine;
    if (!e) return;
    const p = e.project(x, y, z);
    let a = this.anchored.get(el);
    if (!a) {
      a = { x, y, z, px: 0, py: 0, visual: null };
      this.anchored.set(el, a);
      this.hide(el);
    }
    a.x = x;
    a.y = y;
    a.z = z;
    if (p) {
      a.px = p.x;
      a.py = p.y;
    } else a.px = NaN;
  }

  /**
   * A filled SVG polygon (or path) by its corners: each at a world point, `offsets` (CSS pixels, two a
   * corner) from where that lands; drawn as a fan of triangles in its fill colour.
   */
  polygon(el: Element, world: number[], offsets?: number[]): void {
    if (!this.engine) return;
    let s = this.polys.get(el);
    if (!s) {
      s = { world, offsets: offsets ?? null, color: -1, sig: '' };
      this.polys.set(el, s);
      this.hide(el);
    }
    s.world = world;
    s.offsets = offsets ?? null;
  }

  /** An SVG line or path drawn as straight segments between world points (six numbers a segment: from, to). */
  segments(el: Element, pts: number[]): void {
    if (!this.engine) return;
    let s = this.segs.get(el);
    if (!s) {
      s = { pts, sig: '', look: null };
      this.segs.set(el, s);
      this.hide(el);
    }
    s.pts = pts;
  }

  /**
   * A canvas whose picture moves with the camera (a cockpit HUD): its drawing is recorded this frame
   * instead (screen-fixed, in the canvas's pixels) and drawn by the viewport with the frame. Null when
   * off: draw into the canvas as before.
   */
  hud(canvas: HTMLCanvasElement): HudRecorder | null {
    if (!this.engine) return null;
    let h = this.huds.get(canvas);
    if (!h) {
      h = new HudRecorder(this.atlas);
      this.huds.set(canvas, h);
      this.hide(canvas);
    }
    h.begin();
    return h;
  }

  /**
   * After the frame's layers: the section for the packet (`SECTION.labels`). Writes nothing when
   * nothing changed since the last one sent; false then.
   */
  write(w: PacketWriter): boolean {
    const e = this.engine;
    if (!e) return false;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        this.build(e);
        if (!this.atlas.overflowed) break;
        this.atlas.clear();
      }
    } catch (err) {
      // A label that cannot be read never holds up the view: the frame goes without new labels.
      const errors = ((globalThis as { __nlErrors?: string[] }).__nlErrors ??= []);
      if (errors.length < 20) errors.push(String(err instanceof Error ? (err.stack ?? err.message) : err).slice(0, 400));
      // What this section took as kept by the viewport never got there: everything again, from a fresh atlas.
      this.atlas.clear();
      this.stamp++;
      return false;
    }
    this.stamp++;
    const groups = this.groups.view();
    const items = this.items.view();
    const uses = this.uses.view();
    const sameItems = this.sentAny && equal(items, this.lastItems);
    const same =
      sameItems &&
      !this.defs.length &&
      !this.drops.length &&
      equal(uses, this.lastUses) &&
      equal(groups, this.lastGroups) &&
      equalF(this.anchors, this.lastAnchors) &&
      !this.atlas.pending;
    if (same) return false;
    const { reset, patches } = this.atlas.take();
    const base = e.cameraPose().position;
    w.open(SECTION.labels);
    w.word((reset ? LABEL_ATLAS_RESET : 0) | (sameItems && !reset ? LABEL_KEEP_ITEMS : 0) | LABEL_USES);
    w.word(this.atlas.side);
    w.word(patches.length);
    for (const p of patches) {
      w.words([p.x, p.y, p.w, p.h]);
      w.words(p.texels);
    }
    const b = new Float64Array([base.x, base.y, base.z]);
    w.words(new Uint32Array(b.buffer));
    w.word(this.anchors.length / 3);
    const rel = new Float32Array(this.anchors.length);
    for (let i = 0; i < this.anchors.length; i += 3) {
      rel[i] = this.anchors[i] - base.x;
      rel[i + 1] = this.anchors[i + 1] - base.y;
      rel[i + 2] = this.anchors[i + 2] - base.z;
    }
    w.floats(rel);
    w.word(groups.length / LABEL_GROUP_WORDS);
    w.words(groups);
    if (sameItems && !reset) w.word(0);
    else {
      w.word(items.length / LABEL_ITEM_WORDS);
      w.words(items);
    }
    // The visuals new to the viewport (once each), those it may let go, and where each one goes.
    w.word(this.defs.length);
    for (const v of this.defs) {
      w.word(v.vid);
      w.words((v.packed ??= packVisual(v.items!)));
    }
    w.word(this.drops.length);
    w.words(this.drops);
    w.word(uses.length / LABEL_USE_WORDS);
    w.words(uses);
    w.close();
    this.lastItems = items.slice();
    this.lastGroups = groups.slice();
    this.lastUses = uses.slice();
    this.lastAnchors = Float64Array.from(this.anchors);
    this.defs = [];
    this.drops = [];
    this.sentAny = true;
    return true;
  }

  /** Counts for the probes: groups and items of the last section built, the labels placed as kept visuals, those kept, and those that waited. */
  get counts(): { groups: number; items: number; elements: number; uses: number; kept: number; texts: number; waited: number } {
    return {
      groups: this.groups.n / LABEL_GROUP_WORDS,
      items: this.items.n / LABEL_ITEM_WORDS,
      elements: this.anchored.size,
      uses: this.uses.n / LABEL_USE_WORDS,
      kept: this.kept.size,
      texts: this.givenTexts,
      waited: this.waited,
    };
  }

  private group(anchor: number, ox: number, oy: number, snap: boolean): number {
    const at = this.groups.room(LABEL_GROUP_WORDS);
    this.groups.u32[at] = anchor;
    this.groups.f32[at + 1] = ox;
    this.groups.f32[at + 2] = oy;
    this.groups.u32[at + 3] = snap ? LABEL_SNAP : 0;
    return at / LABEL_GROUP_WORDS;
  }

  private anchorOf(x: number, y: number, z: number): number {
    this.anchors.push(x, y, z);
    return this.anchors.length / 3 - 1;
  }

  /** A use of `v` (its items made) at `anchor`, `ox, oy` device pixels from it: defined for the viewport the first time. */
  private use(v: Visual, anchor: number, ox: number, oy: number, opacity: number): void {
    if (!v.vid) v.vid = this.nextVid++;
    if (!this.kept.has(v.vid)) this.defs.push(v);
    this.kept.set(v.vid, this.stamp);
    const at = this.uses.room(LABEL_USE_WORDS);
    this.uses.u32[at] = v.vid;
    this.uses.u32[at + 1] = anchor;
    this.uses.f32[at + 2] = ox;
    this.uses.f32[at + 3] = oy;
    this.uses.f32[at + 4] = opacity;
  }

  /**
   * Lets go of the looks labels moved on from (a value that changed, an element restyled) that nothing showed this
   * frame, here and in the viewport: kept for the ten seconds of `VISUAL_KEEP_FRAMES`, a thousand labels whose
   * numbers change held a hundred thousand looks. A look still drawn (a label whose new look waits for a later
   * frame) is kept until it is not.
   */
  private letGoSuperseded(): void {
    if (!this.superseded.length) return;
    const still: (TextVisual | Visual)[] = [];
    for (const old of this.superseded) {
      const tv = 'key' in old ? old : null;
      if (tv && (tv.dead || tv.used === this.stamp)) continue;
      const vid = tv ? tv.v.vid : (old as Visual).vid;
      if (vid && this.kept.get(vid) === this.stamp) {
        still.push(old);
        continue;
      }
      if (tv) {
        if (this.textVisuals.get(tv.key) === tv) this.textVisuals.delete(tv.key);
        tv.dead = true;
      }
      if (vid && this.kept.delete(vid)) this.drops.push(vid);
    }
    this.superseded = still;
  }

  /** Whether `v`'s items may be drawn as made (for this pixel ratio, from this atlas, no picture since arrived). */
  private ready(v: Visual, dpr: number): boolean {
    return !!v.items && v.dpr === dpr && v.gen === this.atlas.generation && !(v.waiting >= 0 && v.waiting !== picturesReady);
  }

  /** Makes `v`'s items (a new id: the viewport keeps each look as made). */
  private make(v: Visual, dpr: number): void {
    v.waiting = -1;
    v.items = makeItems(v, dpr, this.atlas);
    v.packed = undefined;
    v.vid = 0;
    v.dpr = dpr;
    v.gen = this.atlas.generation;
  }

  private build(e: LabelEngine): void {
    const t0 = performance.now();
    this.atlas.beginFrame();
    this.anchors.length = 0;
    this.groups.reset();
    this.items.reset();
    this.uses.reset();
    this.defs = [];
    this.waited = 0;
    // A start over of the atlas forgets every kept visual (there as well: the section says so).
    if (this.keptGen !== this.atlas.generation) {
      this.kept.clear();
      this.drops = [];
      this.keptGen = this.atlas.generation;
    }
    const canvas = this.canvasPlace(e);
    const dpr = e.canvas.width / Math.max(1, canvas.width);
    // Labels new to this frame (their look read, their glyphs drawn) while there is time; the rest wait.
    const until = t0 + NEW_LABEL_MS;
    const time = () => performance.now() < until;
    const opacities = new Map<Element, number>();
    const chain = (el: Element): number => {
      let o = 1;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        let v = opacities.get(p);
        if (v === undefined) {
          v = this.hidden.has(p) ? 1 : parseFloat(getComputedStyle(p).opacity);
          if (!Number.isFinite(v)) v = 1;
          opacities.set(p, v);
        }
        o *= v;
        if (o <= 0) break;
      }
      return o;
    };
    // ---- elements and text labels, the lower layers first
    const list: { v: Visual; x: number; y: number; z: number; ox: number; oy: number; opacity: number; own: { shown?: Visual } }[] = [];
    for (const [el, a] of this.anchored) {
      if (!el.isConnected) {
        this.anchored.delete(el);
        this.hidden.delete(el);
        continue;
      }
      if (!Number.isFinite(a.px)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) continue;
      const sig = signature(el);
      let v = a.visual;
      if (!v || v.sig !== sig || Math.abs(v.w - rect.width) > 0.25 || Math.abs(v.h - rect.height) > 0.25) {
        // Changed: read again while there is time, else drawn as it was (or not yet) until a later frame.
        if (time()) {
          if (v?.vid) this.superseded.push(v);
          a.visual = v = { ...readVisual(el, rect, this.atlas), sig, items: null, vid: 0, dpr: 0, gen: 0, waiting: -1 };
        }
        else this.waited++;
      }
      if (!v) continue;
      const inline = (el as HTMLElement).style?.opacity;
      const own = inline !== undefined && inline !== '' ? parseFloat(inline) : v.classOpacity;
      const opacity = own * chain(el);
      if (!(opacity > 0.002)) continue;
      list.push({ v, x: a.x, y: a.y, z: a.z, ox: (rect.left - canvas.left - a.px) * dpr, oy: (rect.top - canvas.top - a.py) * dpr, opacity, own: a });
    }
    this.givenTexts = 0;
    for (const [key, t] of this.texts) {
      if (t.stamp !== this.stamp) {
        if (this.stamp - t.stamp > TEXT_KEEP_FRAMES) this.texts.delete(key);
        continue;
      }
      this.givenTexts++;
      const f = t.found;
      // Found again as it was last frame (the words change every few frames at most): no key made, none looked up.
      let tv = f && f.gen === this.textGen && !f.tv.dead && f.words === t.words && f.look === t.look && f.style === t.style && f.dpr === dpr ? f.tv : undefined;
      if (!tv) {
        const vk = `${t.look}\u0000${t.style}\u0001${t.words}\u0001${dpr}`;
        tv = this.textVisuals.get(vk);
        if (!tv && time()) {
          const look = this.lookOf(t.look, t.style);
          const made = look ? textVisualOf(look, t.words, this.atlas) : null;
          if (made) {
            tv = { v: { ...made, sig: '', items: null, vid: 0, dpr: 0, gen: 0, waiting: -1 }, used: this.stamp, key: vk };
            this.textVisuals.set(vk, tv);
          }
        }
        if (tv) {
          // Its old words (a number that changed): let go once nothing shows them, not ten seconds later.
          if (f && f.tv !== tv) this.superseded.push(f.tv);
          t.found = { tv, words: t.words, look: t.look, style: t.style, dpr, gen: this.textGen };
        }
      }
      if (tv) tv.used = this.stamp;
      // Words not made yet (no time left this frame): the label as it was until they are.
      const v = tv?.v ?? t.shown;
      if (!tv) this.waited++;
      if (!v) continue;
      list.push({ v, x: t.x, y: t.y, z: t.z, ox: t.dx * dpr, oy: t.dy * dpr, opacity: v.classOpacity, own: t });
    }
    list.sort((p, q) => p.v.z - q.v.z);
    for (const it of list) {
      let v = it.v;
      if (!this.ready(v, dpr)) {
        if (time()) this.make(v, dpr);
        else {
          // No time left this frame: drawn as it last was, where that still holds, else from a later frame.
          this.waited++;
          const was = it.own.shown;
          if (!was || !this.ready(was, dpr)) continue;
          v = was;
        }
      }
      it.own.shown = v;
      if (!v.items!.length) continue;
      this.use(v, this.anchorOf(it.x, it.y, it.z), it.ox, it.oy, it.opacity);
    }
    this.letGoSuperseded();
    // Words not shown a while are let go here, their visuals there.
    if (this.stamp % 60 === 0) {
      for (const [k, tv] of this.textVisuals) {
        if (this.stamp - tv.used <= VISUAL_KEEP_FRAMES) continue;
        this.textVisuals.delete(k);
        tv.dead = true;
      }
      for (const [id, last] of this.kept) {
        if (this.stamp - last > VISUAL_KEEP_FRAMES) {
          this.kept.delete(id);
          this.drops.push(id);
        }
      }
    }
    // ---- lines between world points
    for (const [el, s] of this.segs) {
      if (!el.isConnected) {
        this.segs.delete(el);
        this.hidden.delete(el);
        continue;
      }
      if (!s.pts.length) continue;
      const sig = `${el.getAttribute('class') ?? ''}\u0000${el.getAttribute('stroke') ?? ''}\u0000${el.getAttribute('stroke-width') ?? ''}\u0000${el.getAttribute('stroke-dasharray') ?? ''}\u0000${(el.getAttribute('style') ?? '').replace(PLACE_STYLE, '')}`;
      if (s.sig !== sig || !s.look) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none') continue;
        const dash = cs.strokeDasharray && cs.strokeDasharray !== 'none' ? cs.strokeDasharray.split(/[\s,]+/).map(parseFloat).filter(Number.isFinite) : [];
        s.look = { color: packColor(cs.stroke, parseFloat(cs.strokeOpacity) || 1), width: parseFloat(cs.strokeWidth) || 1, on: dash[0] ?? 0, off: dash[1] ?? dash[0] ?? 0 };
        s.sig = sig;
      }
      if ((el as SVGElement).style?.display === 'none' || getComputedStyle(el).display === 'none') continue;
      const look = s.look;
      const opacity = chain(el);
      if (!(opacity > 0.002) || !(look.color >>> 24)) continue;
      for (let i = 0; i + 5 < s.pts.length; i += 6) {
        const ga = this.group(this.anchorOf(s.pts[i], s.pts[i + 1], s.pts[i + 2]), 0, 0, false);
        const gb = this.group(this.anchorOf(s.pts[i + 3], s.pts[i + 4], s.pts[i + 5]), 0, 0, false);
        const at = item(this.items, LABEL_LINE, ga);
        this.items.u32[at + LABEL_ITEM.g1] = gb;
        const f = this.items.f32;
        f[at + LABEL_ITEM.r] = look.width * dpr;
        f[at + LABEL_ITEM.dash] = look.on * dpr;
        f[at + LABEL_ITEM.dash + 1] = look.off * dpr;
        this.items.u32[at + LABEL_ITEM.color] = look.color;
        f[at + LABEL_ITEM.opacity] = opacity;
      }
    }
    // ---- filled shapes by their corners
    for (const [el, s] of this.polys) {
      if (!el.isConnected) {
        this.polys.delete(el);
        this.hidden.delete(el);
        continue;
      }
      if (s.world.length < 9) continue;
      const sig = `${el.getAttribute('class') ?? ''}\u0000${el.getAttribute('fill') ?? ''}\u0000${el.getAttribute('style') ?? ''}\u0000${el.matches(':hover')}`;
      if (s.sig !== sig) {
        const cs = getComputedStyle(el);
        s.color = cs.display === 'none' || cs.fill === 'none' ? 0 : packColor(cs.fill, parseFloat(cs.fillOpacity) || 1);
        s.sig = sig;
      }
      const opacity = chain(el);
      if (!(opacity > 0.002) || !(s.color >>> 24)) continue;
      const n = s.world.length / 3;
      const gs: number[] = [];
      for (let k = 0; k < n; k++) {
        const ox = (s.offsets?.[k * 2] ?? 0) * dpr;
        const oy = (s.offsets?.[k * 2 + 1] ?? 0) * dpr;
        gs.push(this.group(this.anchorOf(s.world[k * 3], s.world[k * 3 + 1], s.world[k * 3 + 2]), ox, oy, false));
      }
      for (let k = 1; k + 1 < n; k++) {
        const at = item(this.items, LABEL_TRI, gs[0]);
        this.items.u32[at + LABEL_ITEM.g1] = gs[k];
        this.items.u32[at + LABEL_ITEM.g2] = gs[k + 1];
        this.items.u32[at + LABEL_ITEM.color] = s.color;
        this.items.f32[at + LABEL_ITEM.opacity] = opacity;
      }
    }
    // ---- HUDs recorded this frame, over the rest
    for (const [canvasEl, h] of this.huds) {
      if (!canvasEl.isConnected || !h.fresh) {
        if (!canvasEl.isConnected) {
          this.huds.delete(canvasEl);
          this.hidden.delete(canvasEl);
        }
        continue;
      }
      const r = canvasEl.getBoundingClientRect();
      const g = this.group(LABEL_NONE, (r.left - canvas.left) * dpr, (r.top - canvas.top) * dpr, true);
      h.emit(this.items, g, dpr);
      h.fresh = false;
    }
  }
}

function equal(a: Uint32Array, b: Uint32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function equalF(a: number[], b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The one layer the page's label layers talk to. */
export const nativeLabels = new NativeLabels();
// For the probes (tools/, the desync measurement): a page marker drawn as a label is.
(globalThis as { __3dheat_labels?: NativeLabels }).__3dheat_labels = nativeLabels;

/** Whether labels should be drawn by the viewport where it draws the world (`heat3d.nativeLabels`; default on). */
export function nativeLabelsWanted(): boolean {
  try {
    if (new URLSearchParams(globalThis.location?.search ?? '').get('nativeLabels') === 'off') return false;
    return globalThis.localStorage?.getItem(NATIVE_LABELS_KEY) !== 'off';
  } catch {
    return true;
  }
}

