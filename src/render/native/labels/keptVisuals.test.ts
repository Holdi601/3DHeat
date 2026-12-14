/**
 * The labels laid out here and kept by the viewport (`NativeLabels.text`, `LABEL_USES`): a thousand
 * labels shown at once come in over a few frames, never one long frame, and a frame after that sends
 * only where each label goes, not its words again (capacity benchmark 2026-12-13: 340 ms for 3,200
 * new labels in one frame, 95 kB of label items a frame at 100 labels).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LabelAtlas, type AtlasEntry } from './atlas';
import {
  LABEL_BOX,
  LABEL_ITEM,
  LABEL_ITEM_WORDS,
  LABEL_GLYPH_WORDS,
  LABEL_RUN_GLYPHS,
  LABEL_RUN_ITEMS,
  LABEL_RUN_SPRITES,
  LABEL_SPRITE,
  LABEL_SPRITE_WORDS,
  LABEL_USES,
  LABEL_USE_WORDS,
} from './format';
import { NEW_LABEL_MS, NativeLabels, item, packVisual, textVisualOf, WordRun, type BoxPart, type Look, type TextPart } from './layer';
import { PacketWriter, SECTION } from '../framePacket';

/**
 * Simulated milliseconds: each new glyph costs `GLYPH_MS`, as drawing one into the canvas does, and
 * each glyph placed `PLACE_MS` (a thousand labels of 20 letters: 100 ms, about what the app measured).
 */
let clock = 0;
const GLYPH_MS = 0.1;
const PLACE_MS = 0.005;

/** An atlas with no canvas: every glyph 6 x 10 texels, placed in a row; each new one costs time. */
class TestAtlas extends LabelAtlas {
  private made = new Map<string, AtlasEntry>();
  glyphsDrawn = 0;
  override measure() {
    return { font: '', measureText: (t: string) => ({ width: t.length * 6 }) } as unknown as ReturnType<LabelAtlas['measure']>;
  }
  override glyph(font: string, ch: string, phase: number, blur: number): AtlasEntry | null {
    if (!ch.trim()) return null;
    const key = `${font}|${ch}|${phase}|${blur}`;
    clock += PLACE_MS;
    let e = this.made.get(key);
    if (!e) {
      clock += GLYPH_MS;
      this.glyphsDrawn++;
      const n = this.made.size;
      e = { x: (n * 7) % 2000, y: Math.floor((n * 7) / 2000) * 11, w: 6, h: 10, ox: 1, oy: 8 };
      this.made.set(key, e);
    }
    return e;
  }
}

const cs = { fontStyle: 'normal', fontWeight: '400', fontFamily: 'sans-serif', lineHeight: '14px' } as unknown as CSSStyleDeclaration;

/** The look of a replay label: a box (3 px left border) round one line of words. */
function look(): Look {
  const root: BoxPart = { k: 'box', x: 0, y: 0, w: 30, h: 16, r: 3, bg: 0x80000000, bw: [3, 1, 1, 1], bc: [0, 0, 0, 0xffffffff] };
  const text: TextPart = { k: 'text', cs, family: 'sans-serif', size: 11, lines: [{ x: 8, base: 12, text: 'Hg' }], color: 0xffffffff, shadows: [] };
  return { el: null as unknown as HTMLElement, epoch: 0, base: { w: 30, h: 16, parts: [root, text], classOpacity: 1, z: 0 }, root, text, textW: 12, lh: 14 };
}

function labels(atlas: TestAtlas): NativeLabels {
  const l = new NativeLabels(atlas);
  (l as unknown as { lookOf: () => Look }).lookOf = () => look();
  l.attach({
    project: (x, y) => ({ x, y }),
    cameraPose: () => ({ position: { x: 0, y: 0, z: 0 } }),
    canvas: { width: 1000, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 600 }) } as unknown as HTMLCanvasElement,
  });
  return l;
}

/** One frame: `n` labels given, the section written; its words (none: nothing changed). */
function frame(l: NativeLabels, n: number, words = (i: number) => `Unit ${i}\nALT ${1000 + i} m`): { words: Uint32Array | null; ms: number } {
  for (let i = 0; i < n; i++) l.text(i, i * 10, 0, 0, -10, -30, words(i), 'replay-label');
  const w = new PacketWriter();
  w.begin(1);
  const t0 = clock;
  const sent = l.write(w);
  const ms = clock - t0;
  if (!sent) return { words: null, ms };
  const all = new Uint32Array(w.view().buffer.slice(0, w.view().byteLength));
  expect(all[4]).toBe(SECTION.labels);
  return { words: all.subarray(6, 6 + all[5]), ms };
}

/** The parts of a section after its items: visuals defined, let go, the uses. */
function tail(s: Uint32Array): { defs: number; drops: number; uses: number; useWords: Uint32Array } {
  let at = 3;
  for (let p = 0; p < s[2]; p++) at += 4 + s[at + 2] * s[at + 3];
  at += 6;
  at += 1 + s[at] * 3;
  at += 1 + s[at] * 4;
  at += 1 + s[at] * LABEL_ITEM_WORDS;
  const defs = s[at++];
  for (let d = 0; d < defs; d++) {
    at++;
    const runs = s[at++];
    for (let r = 0; r < runs; r++) {
      const kind = s[at];
      const n = s[at + 1];
      at += kind === LABEL_RUN_GLYPHS ? 3 + n * LABEL_GLYPH_WORDS : 2 + n * (kind === LABEL_RUN_SPRITES ? LABEL_SPRITE_WORDS : LABEL_ITEM_WORDS);
    }
  }
  const drops = s[at];
  at += 1 + drops;
  const uses = s[at++];
  return { defs, drops, uses, useWords: s.subarray(at, at + uses * LABEL_USE_WORDS) };
}

describe('labels kept by the viewport', () => {
  afterEach(() => vi.restoreAllMocks());

  it('a thousand new labels come in over frames, each frame within its time', () => {
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.001));
    const atlas = new TestAtlas();
    const l = labels(atlas);
    let shown = 0;
    let frames = 0;
    for (; frames < 200 && shown < 1000; frames++) {
      const f = frame(l, 1000);
      // Never much past the frame's time for new labels (the last label begun may finish).
      expect(f.ms).toBeLessThan(NEW_LABEL_MS + 3);
      shown = f.words ? tail(f.words).uses : shown;
    }
    expect(shown).toBe(1000);
    expect(frames).toBeGreaterThan(1);
    expect(l.counts.waited).toBe(0);
  });

  it('a label whose number keeps changing holds one look in the viewport, the old ones let go at once', () => {
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.001));
    const l = labels(new TestAtlas());
    let drops = 0;
    for (let f = 0; f < 300; f++) {
      const out = frame(l, 50, (i) => `Unit ${i}\nALT ${1000 + f} m`);
      if (out.words) drops += tail(out.words).drops;
      // Never more than the labels shown and the ones still drawn while their new words wait.
      expect(l.counts.kept).toBeLessThanOrEqual(100);
    }
    expect(drops).toBeGreaterThan(50 * 200);
  });

  it('a label covered every other frame while its number changes keeps no old looks in the viewport', () => {
    // A label covered by another (`ReplayOverlay` gives it no words then) and back the next frame, its number new
    // since: its old look was let go only ten seconds later (capacity benchmark 2026-12-14: 7,500 looks kept for
    // 80 labels on show with 2,000 figures, 10 kB of labels a frame).
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.001));
    const l = labels(new TestAtlas());
    let most = 0;
    for (let f = 0; f < 600; f++) {
      for (let i = 0; i < 50; i++) if ((i + f) % 2 === 0) l.text(i, i * 10, 0, 0, -10, -30, `Unit ${i}\nALT ${1000 + Math.floor((f + i) / 6)} m`, 'replay-label');
      const w = new PacketWriter();
      w.begin(1);
      l.write(w);
      most = Math.max(most, l.counts.kept);
    }
    // The labels and, for a frame or two, their looks just superseded.
    expect(most).toBeLessThanOrEqual(100);
  });

  it('a label covered for seconds comes back with its look kept: none sent again', () => {
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.001));
    const l = labels(new TestAtlas());
    for (let k = 0; k < 50 && l.counts.kept < 20; k++) frame(l, 20);
    expect(l.counts.kept).toBe(20);
    // Ten of them covered for five seconds, the same words when back.
    for (let f = 0; f < 300; f++) frame(l, 10);
    const back = frame(l, 20);
    const t = tail(back.words!);
    expect(t.uses).toBe(20);
    expect(t.defs).toBe(0);
  });

  it("a change of the page's styles makes every label again, none of them blinking out", () => {
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.001));
    const l = labels(new TestAtlas());
    for (let k = 0; k < 100 && l.counts.kept < 50; k++) frame(l, 50);
    expect(l.counts.kept).toBe(50);
    // Unchanged words: nothing new sent.
    expect(frame(l, 50).words).toBeNull();
    l.restyled();
    let defs = 0;
    for (let k = 0; k < 100 && defs < 50; k++) {
      const f = frame(l, 50);
      expect(f.words).not.toBeNull();
      const t = tail(f.words!);
      expect(t.uses).toBe(50);
      defs += t.defs;
    }
    expect(defs).toBe(50);
  });

  it('sends each look once: later frames carry only where the labels go', () => {
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.001));
    const l = labels(new TestAtlas());
    let first: ReturnType<typeof tail> | null = null;
    for (let k = 0; k < 100 && !(first && first.uses === 100); k++) {
      const f = frame(l, 100);
      if (f.words) first = tail(f.words);
    }
    expect(first?.uses).toBe(100);
    // The same words, moved: no visual again, 32 bytes a label (its use and its anchor).
    for (let i = 0; i < 100; i++) l.text(i, i * 10 + 1, 0, 0, -10, -30, `Unit ${i}\nALT ${1000 + i} m`, 'replay-label');
    const w = new PacketWriter();
    w.begin(1);
    expect(l.write(w)).toBe(true);
    const s = new Uint32Array(w.view().buffer.slice(0, w.view().byteLength)).subarray(6);
    const t = tail(s);
    expect(t.defs).toBe(0);
    expect(t.uses).toBe(100);
    expect(s[0] & LABEL_USES).toBeTruthy();
    expect(w.view().byteLength).toBeLessThan(100 * (LABEL_USE_WORDS * 4 + 12) + 200);
    // Nothing changed at all: nothing sent.
    const again = frame(l, 100, (i) => `Unit ${i}\nALT ${1000 + i} m`);
    expect(again.words).not.toBeNull();
    for (let i = 0; i < 100; i++) l.text(i, i * 10, 0, 0, -10, -30, `Unit ${i}\nALT ${1000 + i} m`, 'replay-label');
    const w2 = new PacketWriter();
    w2.begin(1);
    expect(l.write(w2)).toBe(false);
  });

  it('a label not given again is gone; one with new words is a new look', () => {
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.001));
    const l = labels(new TestAtlas());
    for (let k = 0; k < 20; k++) frame(l, 3);
    const f = frame(l, 2, (i) => (i === 0 ? 'Changed' : `Unit ${i}\nALT ${1000 + i} m`));
    const t = tail(f.words!);
    expect(t.uses).toBe(2);
    expect(t.defs).toBe(1);
  });

  it('a label whose words change keeps its old ones until the new are made: it never blinks out', () => {
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.001));
    const l = labels(new TestAtlas());
    for (let k = 0; k < 50; k++) frame(l, 200);
    // Every label's words change at once (with letters new to the atlas): more than a frame makes.
    let waited = 0;
    for (let k = 0; k < 10; k++) {
      const f = frame(l, 200, (i) => `Ünit ${i} ${k}\nALT ${2000 + i * 7 + k} ft`);
      expect(tail(f.words!).uses).toBe(200);
      waited = Math.max(waited, l.counts.waited);
    }
    // Some waited each time: they were drawn with their old words meanwhile.
    expect(waited).toBeGreaterThan(0);
  });

  it('grows the look by the words: width by the longest line, height by the lines', () => {
    const v = textVisualOf(look(), 'Abcd\nAbcdefgh', new TestAtlas());
    // 6 px a character (TestAtlas): the longest line 48 px against the template's 12.
    expect(v!.w).toBe(30 + 36);
    expect(v!.h).toBe(16 + 14);
    const text = v!.parts.find((p) => p.k === 'text') as TextPart;
    expect(text.lines.map((x) => [x.x, x.base, x.text])).toEqual([
      [8, 12, 'Abcd'],
      [8, 26, 'Abcdefgh'],
    ]);
  });

  it('packs a visual: whole boxes, sprites in five words, glyphs at whole pixels in three, in their order', () => {
    const run = new WordRun();
    const box = item(run, LABEL_BOX, 0);
    run.f32[box + LABEL_ITEM.o1] = 40;
    const sprite = (x: number, y: number, tint: number) => {
      const sp = item(run, LABEL_SPRITE, 0);
      run.f32[sp + LABEL_ITEM.o0] = x;
      run.f32[sp + LABEL_ITEM.o0 + 1] = y;
      run.f32[sp + LABEL_ITEM.o1] = 6;
      run.f32[sp + LABEL_ITEM.o1 + 1] = 8;
      run.f32[sp + LABEL_ITEM.uv] = 10;
      run.f32[sp + LABEL_ITEM.uv + 1] = 20;
      run.f32[sp + LABEL_ITEM.uv + 2] = 6;
      run.f32[sp + LABEL_ITEM.uv + 3] = 8;
      run.u32[sp + LABEL_ITEM.color] = tint;
    };
    sprite(3.5, -9, 0xff00ffff);
    sprite(3, -9, 0xff00ffff);
    sprite(4, 2, 0xff00ffff);
    sprite(5, 2, 0x80ffffff);
    const p = packVisual(run.view());
    // A box, a sprite, two glyphs of one tint, a glyph of another.
    expect(p[0]).toBe(4);
    expect([p[1], p[2]]).toEqual([LABEL_RUN_ITEMS, 1]);
    let s = 3 + LABEL_ITEM_WORDS;
    expect([p[s], p[s + 1]]).toEqual([LABEL_RUN_SPRITES, 1]);
    const f = new Float32Array(p.buffer, p.byteOffset, p.length);
    expect([f[s + 2], f[s + 3]]).toEqual([3.5, -9]);
    expect([p[s + 4], p[s + 5], p[s + 6]]).toEqual([10 | (20 << 16), 6 | (8 << 16), 0xff00ffff]);
    s += 2 + LABEL_SPRITE_WORDS;
    expect([p[s], p[s + 1], p[s + 2]]).toEqual([LABEL_RUN_GLYPHS, 2, 0xff00ffff]);
    expect([p[s + 3], p[s + 4], p[s + 5]]).toEqual([(3 | (0xfff7 << 16)) >>> 0, 10 | (20 << 16), 6 | (8 << 16)]);
    expect(p[s + 6]).toBe(4 | (2 << 16));
    s += 3 + 2 * LABEL_GLYPH_WORDS;
    expect([p[s], p[s + 1], p[s + 2]]).toEqual([LABEL_RUN_GLYPHS, 1, 0x80ffffff]);
    expect(p.length).toBe(s + 3 + LABEL_GLYPH_WORDS);
  });
});
