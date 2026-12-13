/**
 * The native labels' atlas (`labels.rs`): glyphs and small pictures drawn once on the page, their
 * texels sent to the viewport as patches with the next packet. Glyphs are drawn white, at the
 * device pixel size they are shown at and at a quarter pixel's four offsets across, so a word is
 * as sharp as the page's own and its letters stand where the page's text layout puts them; the
 * viewport tints them. Shelves, filled top to bottom; when the atlas fills up it starts over.
 */

/** Atlas side in texels. */
export const ATLAS_SIDE = 2048;
/** Texels between two entries. */
const GAP = 1;
/** Fill above which the atlas starts over before a frame (a frame that would overflow it otherwise). */
const FULL = 0.8;

export interface AtlasEntry {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Where the pen (a glyph's start on its baseline) is in the entry, texels from its top left. */
  ox: number;
  oy: number;
}

export interface AtlasPatch {
  x: number;
  y: number;
  w: number;
  h: number;
  texels: Uint32Array;
}

interface Shelf {
  y: number;
  h: number;
  x: number;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function scratchCanvas(w: number, h: number): { c: HTMLCanvasElement | OffscreenCanvas; g: Ctx } {
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = c.getContext('2d', { willReadFrequently: true }) as Ctx | null;
  if (!g) throw new Error('no 2D canvas for the label atlas');
  return { c, g };
}

export class LabelAtlas {
  readonly side = ATLAS_SIDE;
  private shelves: Shelf[] = [];
  private top = 0;
  private entries = new Map<string, AtlasEntry | null>();
  private patches: AtlasPatch[] = [];
  /** The next section tells the viewport the atlas starts over. */
  private resetOwed = true;
  /** Texels taken, for the fill check. */
  private used = 0;
  private scratch: { c: HTMLCanvasElement | OffscreenCanvas; g: Ctx } | null = null;
  /** Measuring context (fonts set per call). */
  private measurer: Ctx | null = null;
  /** Counts the starts over: what was made from older entries is made again. */
  generation = 0;
  /** Set when an entry found no room this frame: the frame's items are made again after a start over. */
  overflowed = false;

  /** Before a frame: starts over when nearly full (nothing of this frame refers to it yet). */
  beginFrame(): void {
    this.overflowed = false;
    if (this.used > this.side * this.side * FULL) this.clear();
  }

  /** Forgets every entry; the next section says so. */
  clear(): void {
    this.generation++;
    this.shelves = [];
    this.top = 0;
    this.used = 0;
    this.entries.clear();
    this.patches = [];
    this.resetOwed = true;
  }

  /** The patches drawn since the last call, and whether the atlas started over. */
  take(): { reset: boolean; patches: AtlasPatch[] } {
    const out = { reset: this.resetOwed, patches: this.patches };
    this.patches = [];
    this.resetOwed = false;
    return out;
  }

  /** The share of the atlas taken. */
  get fill(): number {
    return this.used / (this.side * this.side);
  }

  /** Whether patches wait to be sent. */
  get pending(): boolean {
    return this.patches.length > 0 || this.resetOwed;
  }

  measure(): Ctx {
    if (!this.measurer) this.measurer = scratchCanvas(4, 4).g;
    return this.measurer;
  }

  private place(w: number, h: number): { x: number; y: number } | null {
    const hh = Math.ceil(h / 4) * 4;
    for (const s of this.shelves) {
      if (s.h >= hh && s.h <= hh * 1.5 + 4 && s.x + w <= this.side) {
        const at = { x: s.x, y: s.y };
        s.x += w + GAP;
        return at;
      }
    }
    if (this.top + hh > this.side || w > this.side) return null;
    const s: Shelf = { y: this.top, h: hh, x: w + GAP };
    this.top += hh + GAP;
    this.shelves.push(s);
    return { x: 0, y: s.y };
  }

  private canvas(w: number, h: number): Ctx {
    if (!this.scratch || this.scratch.c.width < w || this.scratch.c.height < h) {
      const side = (n: number, was: number) => Math.max(was, Math.ceil(n / 64) * 64);
      this.scratch = scratchCanvas(side(w, this.scratch?.c.width ?? 128), side(h, this.scratch?.c.height ?? 128));
    }
    const g = this.scratch.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    return g;
  }

  /** An entry of `w` x `h` texels drawn by `draw` (into a cleared canvas, from 0,0); null where there is no room. */
  entry(key: string, w: number, h: number, ox: number, oy: number, draw: (g: Ctx) => void): AtlasEntry | null {
    const have = this.entries.get(key);
    if (have !== undefined) return have;
    w = Math.max(1, Math.ceil(w));
    h = Math.max(1, Math.ceil(h));
    const at = this.place(w, h);
    if (!at) {
      this.overflowed = true;
      return null;
    }
    const g = this.canvas(w, h);
    let data: Uint8ClampedArray;
    try {
      g.save();
      draw(g);
      g.restore();
      data = g.getImageData(0, 0, w, h).data;
    } catch {
      // A picture the canvas may not be read back from (it would stay so): a fresh canvas, no entry.
      this.scratch = null;
      this.entries.set(key, null);
      return null;
    }
    const e: AtlasEntry = { x: at.x, y: at.y, w, h, ox, oy };
    this.patches.push({ x: at.x, y: at.y, w, h, texels: new Uint32Array(data.buffer.slice(data.byteOffset, data.byteOffset + w * h * 4)) });
    this.used += w * h;
    this.entries.set(key, e);
    return e;
  }

  /**
   * A glyph of `font` (a CSS font at device pixels), its pen `phase` quarters of a pixel in;
   * with `blur` > 0 its shadow alone (a CSS text-shadow's blur radius, device pixels). Null for
   * blank characters (or no room).
   */
  glyph(font: string, ch: string, phase: number, blur: number): AtlasEntry | null {
    if (!ch.trim()) return null;
    const key = `${font}\u0000${ch}\u0000${phase}\u0000${blur}`;
    const have = this.entries.get(key);
    if (have !== undefined) return have;
    const m = this.measure();
    m.font = font;
    const t = m.measureText(ch);
    const asc = Math.ceil(t.fontBoundingBoxAscent ?? t.actualBoundingBoxAscent);
    const desc = Math.ceil(t.fontBoundingBoxDescent ?? t.actualBoundingBoxDescent);
    const spread = blur > 0 ? Math.ceil(blur * 1.5) + 1 : 1;
    const left = Math.ceil(Math.max(0, t.actualBoundingBoxLeft)) + spread;
    const right = Math.ceil(Math.max(t.actualBoundingBoxRight, t.width)) + spread + 1;
    const top = Math.max(asc, Math.ceil(t.actualBoundingBoxAscent)) + spread;
    const bottom = Math.max(desc, Math.ceil(t.actualBoundingBoxDescent)) + spread;
    return this.entry(key, left + right, top + bottom, left, top, (g) => {
      g.font = font;
      g.textBaseline = 'alphabetic';
      g.textAlign = 'left';
      g.fillStyle = '#fff';
      const x = left + phase / 4;
      if (blur > 0) {
        // The shadow alone: the glyph drawn far off the canvas, its shadow thrown back onto it.
        const far = 8192;
        g.shadowColor = '#fff';
        g.shadowBlur = blur;
        g.shadowOffsetX = far;
        g.fillText(ch, x - far, top);
      } else g.fillText(ch, x, top);
    });
  }
}
