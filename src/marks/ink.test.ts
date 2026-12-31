// Pen and finger on the view (no. 40): the router hands one pointer to the tools, a second finger to the map.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { InkPointers, inks, type InkHands } from './ink';

const ev = (pointerType: string, pointerId: number, clientX = 0, clientY = 0) => ({ pointerType, pointerId, clientX, clientY, button: 0 }) as unknown as PointerEvent;

function hands(takes = true): InkHands & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    takes: () => takes,
    down: (e) => log.push(`down ${e.clientX}`),
    move: (e) => log.push(`move ${e.clientX}`),
    up: (e) => log.push(`up ${e.clientX}`),
    cancel: () => log.push('cancel'),
  };
}

describe('InkPointers', () => {
  it('a pen or one finger is a left-button press, drag and release', () => {
    for (const kind of ['pen', 'touch']) {
      const h = hands();
      const ink = new InkPointers(h);
      ink.down(ev(kind, 1, 10));
      expect(ink.owns).toBe(true);
      ink.move(ev(kind, 1, 20));
      ink.up(ev(kind, 1, 30));
      expect(ink.owns).toBe(false);
      expect(h.log).toEqual(['down 10', 'move 20', 'up 30']);
    }
  });

  it('the mouse is left to its own events', () => {
    expect(inks('mouse')).toBe(false);
    const h = hands();
    const ink = new InkPointers(h);
    ink.down(ev('mouse', 1));
    ink.up(ev('mouse', 1));
    expect(h.log).toEqual([]);
  });

  it("a second finger ends the stroke with nothing half-drawn, and the map is the fingers'", () => {
    const h = hands();
    const ink = new InkPointers(h);
    ink.down(ev('touch', 1, 10));
    ink.down(ev('touch', 2, 50));
    expect(h.log).toEqual(['down 10', 'cancel']);
    expect(ink.owns).toBe(false);
    ink.move(ev('touch', 1, 15));
    ink.up(ev('touch', 1));
    ink.up(ev('touch', 2));
    expect(h.log).toEqual(['down 10', 'cancel']);
    // All fingers off: the next one draws again.
    ink.down(ev('touch', 3, 70));
    expect(h.log.at(-1)).toBe('down 70');
  });

  it('where no tool takes the press the pointer still clicks, but the camera keeps its drag', () => {
    const h = hands(false);
    const ink = new InkPointers(h);
    ink.down(ev('touch', 1, 10));
    expect(ink.owns).toBe(false);
    ink.up(ev('touch', 1, 11));
    expect(h.log).toEqual(['down 10', 'up 11']);
  });

  it('a pointer the browser takes away drops the gesture', () => {
    const h = hands();
    const ink = new InkPointers(h);
    ink.down(ev('pen', 1, 10));
    ink.lost(ev('pen', 1));
    expect(h.log).toEqual(['down 10', 'cancel']);
    expect(ink.owns).toBe(false);
  });

  it('a palm beside the pen neither draws, nor ends the pen\'s stroke, nor counts as a second finger', () => {
    const h = hands();
    const ink = new InkPointers(h);
    ink.down(ev('pen', 1, 10));
    ink.down(ev('touch', 2, 500));
    ink.move(ev('touch', 2, 520));
    ink.move(ev('pen', 1, 20));
    ink.up(ev('touch', 2));
    ink.up(ev('pen', 1, 30));
    expect(h.log).toEqual(['down 10', 'move 20', 'up 30']);
  });

  it('a palm put down before the pen: its gesture goes with nothing left, and the pen draws', () => {
    const h = hands();
    const ink = new InkPointers(h);
    ink.down(ev('touch', 2, 500));
    ink.down(ev('pen', 1, 10));
    ink.move(ev('touch', 2, 520));
    ink.move(ev('pen', 1, 20));
    ink.up(ev('pen', 1, 30));
    ink.up(ev('touch', 2));
    expect(h.log).toEqual(['down 500', 'cancel', 'down 10', 'move 20', 'up 30']);
    // The hand lifted: a finger alone draws again.
    ink.down(ev('touch', 3, 70));
    expect(h.log.at(-1)).toBe('down 70');
  });

  it('is wired: the engine routes pen and finger to the board, the marks and the volumes; the camera takes pens', () => {
    const engine = readFileSync(new URL('../render/engine.ts', import.meta.url), 'utf8');
    expect(engine).toMatch(/new InkPointers\(/);
    expect(engine).toMatch(/this\.camera\.inkFilter = \(\) => ink\.owns/);
    expect(engine).toMatch(/this\.volumePress = \{/);
    const camera = readFileSync(new URL('../render/camera.ts', import.meta.url), 'utf8');
    expect(camera).not.toMatch(/pointerType !== 'touch'/);
    expect(camera).toMatch(/this\.inkFilter\?\.\(\)/);
    const overlay = readFileSync(new URL('../ui/marks/MarksOverlay.tsx', import.meta.url), 'utf8');
    expect(overlay).toMatch(/cancel: \(\) => \{\s+cancelDraft\(env\)/);
  });
});
