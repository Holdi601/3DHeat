/**
 * A canvas drawing recorded for the native viewport (`layer.ts` `hud`): the part of a 2D canvas
 * context a HUD draws with - paths stroked or filled, dashes, words, transforms, rectangular clips -
 * turned into the viewport's lines, triangles and glyphs, screen-fixed at the canvas's place and
 * drawn with the frame whose camera they were drawn for (a cockpit's pitch ladder turns with the
 * picture under it, not a refresh later).
 */

import type { LabelAtlas } from './atlas';
import { LABEL_ITEM, LABEL_LINE, LABEL_SPRITE, LABEL_TRI } from './format';
import { item, packColor, type WordRun } from './layer';

/** What a HUD draws with: what a canvas's 2D context and this recorder both have. */
export interface Hud2D {
  strokeStyle: string | CanvasGradient | CanvasPattern;
  fillStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  font: string;
  textBaseline: CanvasTextBaseline;
  textAlign: CanvasTextAlign;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  translate(x: number, y: number): void;
  rotate(a: number): void;
  setLineDash(d: number[]): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, a0: number, a1: number): void;
  stroke(): void;
  fill(): void;
  fillText(text: string, x: number, y: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  measureText(text: string): TextMetrics;
}

type M = [number, number, number, number, number, number];

interface State {
  m: M;
  stroke: string;
  fill: string;
  width: number;
  font: string;
  baseline: CanvasTextBaseline;
  align: CanvasTextAlign;
  dash: number[];
  clip: [number, number, number, number];
}

const NO_CLIP: [number, number, number, number] = [-1e7, -1e7, 1e7, 1e7];

export class HudRecorder implements Hud2D {
  /** Recorded this frame and not yet sent. */
  fresh = false;
  private s: State = HudRecorder.fresh();
  private stack: State[] = [];
  /** The current path's subpaths, device pixels (the transform applied as drawn). */
  private path: { pts: number[]; closed: boolean }[] = [];
  /** The drawing so far, as items of group 0 (offsets in device pixels from the canvas's corner). */
  private run: { kind: number; words: (r: WordRun, g: number) => void }[] = [];

  constructor(private readonly atlas: LabelAtlas) {}

  private static fresh(): State {
    return { m: [1, 0, 0, 1, 0, 0], stroke: '#000', fill: '#000', width: 1, font: '10px sans-serif', baseline: 'alphabetic', align: 'start', dash: [], clip: [...NO_CLIP] };
  }

  /** A new frame's drawing. */
  begin(): void {
    this.s = HudRecorder.fresh();
    this.stack = [];
    this.path = [];
    this.run = [];
    this.fresh = true;
  }

  get strokeStyle(): string {
    return this.s.stroke;
  }
  set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
    if (typeof v === 'string') this.s.stroke = v;
  }
  get fillStyle(): string {
    return this.s.fill;
  }
  set fillStyle(v: string | CanvasGradient | CanvasPattern) {
    if (typeof v === 'string') this.s.fill = v;
  }
  get lineWidth(): number {
    return this.s.width;
  }
  set lineWidth(v: number) {
    this.s.width = v;
  }
  get font(): string {
    return this.s.font;
  }
  set font(v: string) {
    this.s.font = v;
  }
  get textBaseline(): CanvasTextBaseline {
    return this.s.baseline;
  }
  set textBaseline(v: CanvasTextBaseline) {
    this.s.baseline = v;
  }
  get textAlign(): CanvasTextAlign {
    return this.s.align;
  }
  set textAlign(v: CanvasTextAlign) {
    this.s.align = v;
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.s.m = [a, b, c, d, e, f];
  }
  clearRect(): void {}
  save(): void {
    this.stack.push({ ...this.s, m: [...this.s.m] as M, dash: [...this.s.dash], clip: [...this.s.clip] as State['clip'] });
  }
  restore(): void {
    const s = this.stack.pop();
    if (s) this.s = s;
  }
  translate(x: number, y: number): void {
    const m = this.s.m;
    m[4] += m[0] * x + m[2] * y;
    m[5] += m[1] * x + m[3] * y;
  }
  rotate(a: number): void {
    const m = this.s.m;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const [a0, b0, c0, d0] = m;
    m[0] = a0 * c + c0 * s;
    m[1] = b0 * c + d0 * s;
    m[2] = -a0 * s + c0 * c;
    m[3] = -b0 * s + d0 * c;
  }
  setLineDash(d: number[]): void {
    this.s.dash = [...d];
  }
  private at(x: number, y: number): [number, number] {
    const m = this.s.m;
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }
  private get scale(): number {
    const m = this.s.m;
    return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  }
  beginPath(): void {
    this.path = [];
  }
  moveTo(x: number, y: number): void {
    this.path.push({ pts: [...this.at(x, y)], closed: false });
  }
  lineTo(x: number, y: number): void {
    if (!this.path.length) return this.moveTo(x, y);
    this.path[this.path.length - 1].pts.push(...this.at(x, y));
  }
  closePath(): void {
    const p = this.path[this.path.length - 1];
    if (p) p.closed = true;
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }
  arc(x: number, y: number, r: number, a0: number, a1: number): void {
    const n = Math.max(8, Math.ceil((Math.abs(a1 - a0) * r * this.scale) / 3));
    const first = this.at(x + Math.cos(a0) * r, y + Math.sin(a0) * r);
    // An arc starts a line from the current point; a new subpath when there is none.
    if (!this.path.length) this.path.push({ pts: [], closed: false });
    this.path[this.path.length - 1].pts.push(...first);
    for (let i = 1; i <= n; i++) {
      const a = a0 + ((a1 - a0) * i) / n;
      this.path[this.path.length - 1].pts.push(...this.at(x + Math.cos(a) * r, y + Math.sin(a) * r));
    }
  }
  clip(): void {
    // Rectangular clips (what the HUDs use): the path's bounds, in device pixels.
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const p of this.path)
      for (let i = 0; i < p.pts.length; i += 2) {
        x0 = Math.min(x0, p.pts[i]);
        x1 = Math.max(x1, p.pts[i]);
        y0 = Math.min(y0, p.pts[i + 1]);
        y1 = Math.max(y1, p.pts[i + 1]);
      }
    if (!Number.isFinite(x0)) return;
    const c = this.s.clip;
    this.s.clip = [Math.max(c[0], x0), Math.max(c[1], y0), Math.min(c[2], x1), Math.min(c[3], y1)];
  }
  stroke(): void {
    const color = packColor(this.s.stroke);
    if (!(color >>> 24)) return;
    const width = this.s.width * this.scale;
    const k = this.scale;
    const dash = this.s.dash.length ? [this.s.dash[0] * k, (this.s.dash[1] ?? this.s.dash[0]) * k] : null;
    const clip = [...this.s.clip];
    for (const p of this.path) {
      const pts = p.closed ? [...p.pts, p.pts[0], p.pts[1]] : p.pts;
      let along = 0;
      for (let i = 0; i + 3 < pts.length; i += 2) {
        const [ax, ay, bx, by] = [pts[i], pts[i + 1], pts[i + 2], pts[i + 3]];
        const phase = along;
        along += Math.hypot(bx - ax, by - ay);
        this.run.push({
          kind: LABEL_LINE,
          words: (r, g) => {
            const at = item(r, LABEL_LINE, g, clip);
            r.u32[at + LABEL_ITEM.g1] = g;
            const f = r.f32;
            f[at + LABEL_ITEM.o0] = ax;
            f[at + LABEL_ITEM.o0 + 1] = ay;
            f[at + LABEL_ITEM.o1] = bx;
            f[at + LABEL_ITEM.o1 + 1] = by;
            f[at + LABEL_ITEM.r] = width;
            if (dash) {
              f[at + LABEL_ITEM.dash] = dash[0];
              f[at + LABEL_ITEM.dash + 1] = dash[1];
              f[at + LABEL_ITEM.dash + 2] = phase;
            }
            r.u32[at + LABEL_ITEM.color] = color;
          },
        });
      }
    }
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    const keep = this.path;
    this.path = [];
    this.rect(x, y, w, h);
    this.stroke();
    this.path = keep;
  }
  fill(): void {
    const color = packColor(this.s.fill);
    if (!(color >>> 24)) return;
    const clip = [...this.s.clip];
    for (const p of this.path) {
      // A fan from the first point (the HUDs fill small convex marks).
      for (let i = 2; i + 3 < p.pts.length; i += 2) {
        const t = [p.pts[0], p.pts[1], p.pts[i], p.pts[i + 1], p.pts[i + 2], p.pts[i + 3]];
        this.run.push({
          kind: LABEL_TRI,
          words: (r, g) => {
            const at = item(r, LABEL_TRI, g, clip);
            r.u32[at + LABEL_ITEM.g1] = g;
            r.u32[at + LABEL_ITEM.g2] = g;
            for (let k = 0; k < 6; k++) r.f32[at + LABEL_ITEM.o0 + k] = t[k];
            r.u32[at + LABEL_ITEM.color] = color;
          },
        });
      }
    }
  }
  measureText(text: string): TextMetrics {
    const g = this.atlas.measure();
    g.font = this.s.font;
    return g.measureText(text);
  }
  fillText(text: string, x: number, y: number): void {
    const color = packColor(this.s.fill);
    if (!(color >>> 24) || !text) return;
    const m = this.s.m;
    const k = this.scale;
    // The font at the device's pixels, the words laid out there.
    const font = this.s.font.replace(/([\d.]+)px/, (_, v: string) => `${Math.round(parseFloat(v) * k * 100) / 100}px`);
    const g = this.atlas.measure();
    g.font = font;
    const t = g.measureText(text);
    let dx = 0;
    const align = this.s.align;
    if (align === 'center') dx = -t.width / 2;
    else if (align === 'right' || align === 'end') dx = -t.width;
    let dy = 0;
    const b = this.s.baseline;
    const asc = t.fontBoundingBoxAscent ?? t.actualBoundingBoxAscent;
    const desc = t.fontBoundingBoxDescent ?? t.actualBoundingBoxDescent;
    const emA = (t as TextMetrics & { emHeightAscent?: number }).emHeightAscent ?? asc;
    const emD = (t as TextMetrics & { emHeightDescent?: number }).emHeightDescent ?? desc;
    if (b === 'middle') dy = (emA - emD) / 2;
    else if (b === 'top' || b === 'hanging') dy = emA;
    else if (b === 'bottom' || b === 'ideographic') dy = -emD;
    const turn = Math.atan2(m[1], m[0]);
    const [ox, oy] = this.at(x, y);
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    const straight = Math.abs(turn) < 1e-4;
    const clip = [...this.s.clip];
    const adv: number[] = [0];
    for (let i = 1; i <= text.length; i++) adv.push(g.measureText(text.slice(0, i)).width);
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (!ch.trim()) continue;
      // The pen in the text's own (turned) frame, device pixels, then on the canvas.
      const ux = dx + adv[i];
      const uy = dy;
      const px = ox + ux * cos - uy * sin;
      const py = oy + ux * sin + uy * cos;
      let whole = Math.floor(px);
      let phase = straight ? Math.round((px - whole) * 4) : 0;
      if (phase === 4) {
        whole++;
        phase = 0;
      }
      this.run.push({
        kind: LABEL_SPRITE,
        words: (r, gr) => {
          // Taken from the atlas as the frame is written (it may have started over since the drawing).
          const e = this.atlas.glyph(font, ch, phase, 0);
          if (!e) return;
          const at = item(r, LABEL_SPRITE, gr, clip);
          const f = r.f32;
          if (straight) {
            f[at + LABEL_ITEM.o0] = whole - e.ox;
            f[at + LABEL_ITEM.o0 + 1] = Math.round(py) - e.oy;
          } else {
            // The entry's corner, turned about the pen.
            f[at + LABEL_ITEM.o0] = px - e.ox * cos + e.oy * sin;
            f[at + LABEL_ITEM.o0 + 1] = py - e.ox * sin - e.oy * cos;
            f[at + LABEL_ITEM.r] = turn;
          }
          f[at + LABEL_ITEM.o1] = e.w;
          f[at + LABEL_ITEM.o1 + 1] = e.h;
          f[at + LABEL_ITEM.uv] = e.x;
          f[at + LABEL_ITEM.uv + 1] = e.y;
          f[at + LABEL_ITEM.uv + 2] = e.w;
          f[at + LABEL_ITEM.uv + 3] = e.h;
          r.u32[at + LABEL_ITEM.color] = color;
        },
      });
    }
  }

  /** The recording as items of group `g` (the canvas's corner on the view). */
  emit(r: WordRun, g: number, _dpr: number): void {
    for (const x of this.run) x.words(r, g);
  }
}
