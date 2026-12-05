import { describe, expect, it } from 'vitest';
import { LabelAtlas } from './atlas';
import { LABEL_ITEM, LABEL_ITEM_WORDS, LABEL_LINE, LABEL_TRI } from './format';
import { HudRecorder } from './hud';
import { packColor, textShadows, WordRun } from './layer';

describe('native labels', () => {
  it('packs computed colours red first, alpha in the high byte', () => {
    expect(packColor('rgb(255, 0, 0)')).toBe(0xff0000ff);
    expect(packColor('rgba(0, 0, 255, 0.5)')).toBe(0x80ff0000);
    expect(packColor('color(srgb 0 1 0 / 0.25)')).toBe(0x4000ff00);
    expect(packColor('#fff')).toBe(0xffffffff);
    expect(packColor('rgb(10, 20, 30)', 0.5)).toBe(0x801e140a);
    expect(packColor('none')).toBe(0);
    expect(packColor('transparent')).toBe(0);
  });

  it('reads every shadow of a computed text-shadow', () => {
    const s = textShadows('rgb(0, 0, 0) 0px 1px 2px, rgba(255, 255, 255, 0.5) -1px 0px 0px');
    expect(s).toHaveLength(2);
    expect(s[0]).toEqual({ dx: 0, dy: 1, blur: 2, color: 0xff000000 });
    expect(s[1].dx).toBe(-1);
    expect(s[1].color >>> 24).toBe(128);
    expect(textShadows('none')).toEqual([]);
  });

  it('records a HUD stroke as lines and a fill as a fan, in device pixels', () => {
    const h = new HudRecorder(new LabelAtlas());
    h.begin();
    h.setTransform(2, 0, 0, 2, 0, 0);
    h.strokeStyle = '#0f0';
    h.lineWidth = 1.5;
    h.beginPath();
    h.moveTo(1, 1);
    h.lineTo(11, 1);
    h.lineTo(11, 6);
    h.stroke();
    h.fillStyle = 'rgb(255, 0, 0)';
    h.beginPath();
    h.rect(0, 0, 4, 4);
    h.fill();
    const r = new WordRun();
    h.emit(r, 7, 2);
    const items = r.n / LABEL_ITEM_WORDS;
    // Two strokes, then the square's two triangles.
    expect(items).toBe(4);
    const at = (i: number, k: number) => i * LABEL_ITEM_WORDS + k;
    expect(r.u32[at(0, LABEL_ITEM.kind)]).toBe(LABEL_LINE);
    expect(r.u32[at(0, LABEL_ITEM.g0)]).toBe(7);
    expect([...r.f32.subarray(at(0, LABEL_ITEM.o0), at(0, LABEL_ITEM.o0) + 4)]).toEqual([2, 2, 22, 2]);
    expect(r.f32[at(0, LABEL_ITEM.r)]).toBe(3);
    expect(r.u32[at(0, LABEL_ITEM.color)]).toBe(0xff00ff00);
    expect(r.u32[at(2, LABEL_ITEM.kind)]).toBe(LABEL_TRI);
    expect([...r.f32.subarray(at(3, LABEL_ITEM.o0), at(3, LABEL_ITEM.o0) + 6)]).toEqual([0, 0, 8, 8, 0, 8]);
  });

  it('records nothing for a stroke with no colour', () => {
    const h = new HudRecorder(new LabelAtlas());
    h.begin();
    h.strokeStyle = 'transparent';
    h.beginPath();
    h.moveTo(0, 0);
    h.lineTo(5, 5);
    h.stroke();
    const r = new WordRun();
    h.emit(r, 0, 1);
    expect(r.n).toBe(0);
  });
});
