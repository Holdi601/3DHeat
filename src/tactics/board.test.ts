import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keyAt } from './plan';
import { unitsPerMetre } from './timing';
import { usePlanStore } from '../state/planStore';
import { boardKeyDown } from '../ui/tactics/boardKeys';
import { answerConfirm } from '../ui/shell/kit';
import { BoardScene, figureHeading } from './scene';
import { useMoveMap } from './movemap/store';

const at = (x: number, z: number) => ({ x, y: 0, z });
const st = () => usePlanStore.getState();

/** A key as the browser hands it to the board. */
function key(code: string, mods: { ctrl?: boolean; shift?: boolean } = {}) {
  const ev = { code, ctrlKey: !!mods.ctrl, metaKey: false, shiftKey: !!mods.shift, altKey: false, defaultPrevented: false, preventDefault() {
    ev.defaultPrevented = true;
  } };
  return { handled: boardKeyDown(ev as unknown as KeyboardEvent), prevented: ev.defaultPrevented };
}

function place(kind: string, x: number, z: number): string {
  st().setKind(kind);
  st().click(at(x, z), null);
  return st().selected!;
}

describe('the board tools', () => {
  beforeEach(() => {
    st().clear();
    usePlanStore.setState({ past: [], future: [], step: 0, tool: 'select', selected: null, selection: [], draft: null, measure: null, formation: 'keep', spacing: 0 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('leaves W, A, S, D, E and Q to the camera with something selected; R steps the gizmo (FB12-I1, FB12-I2)', () => {
    place('soldier', 0, 0);
    expect(st().selection.length).toBe(1);
    for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'KeyQ', 'KeyG']) expect(key(code).handled, code).toBe(false);
    expect(st().gizmo).toBe('move');
    key('KeyR');
    expect(st().gizmo).toBe('rotate');
    key('KeyR');
    expect(st().gizmo).toBe('scale');
    key('KeyR');
    expect(st().gizmo).toBe('move');
  });

  it('turns left with the comma key as the turn-left button does: counter-clockwise seen from above', () => {
    const id = place('soldier', 0, 0);
    const heading = () => figureHeading(keyAt(st().plan.figures.find((f) => f.id === id)!, st().step)!.yaw);
    const before = heading();
    key('Comma');
    // A heading counts from +z toward +x: seen from above (+y) that is counter-clockwise, a turn to the left.
    expect(heading()).toBeCloseTo(before + Math.PI / 12, 6);
    key('Period');
    key('Period');
    expect(heading()).toBeCloseTo(before - Math.PI / 12, 6);
  });

  it('ends a route by Enter, and Enter is not also a click on the focused tool button', () => {
    const id = place('soldier', 0, 0);
    st().setTool('waypoints');
    st().click(at(0, 0), id);
    st().click(at(10, 0), null);
    const k = key('Enter');
    expect(k.handled && k.prevented).toBe(true);
    expect(st().draft).toBeNull();
    expect(st().plan.arrows).toHaveLength(1);
    expect(st().plan.arrows[0].figure).toBe(id);
    // Enter with nothing drawn is not the board's.
    expect(key('Enter').handled).toBe(false);
  });

  it('ends a route by Esc when it has a way to go, and drops one with only its start', () => {
    const id = place('soldier', 0, 0);
    st().setTool('waypoints');
    st().click(at(0, 0), id);
    key('Escape');
    expect(st().draft).toBeNull();
    expect(st().plan.arrows).toHaveLength(0);
    st().click(at(0, 0), id);
    st().click(at(5, 5), null);
    key('Escape');
    expect(st().plan.arrows).toHaveLength(1);
  });

  it('stops "Fastest way" asking for a spot with Esc, and keeps the selection then (smoke-fastest-way 2026-12-12)', () => {
    const id = place('soldier', 0, 0);
    st().select(id);
    useMoveMap.getState().setPicking(true);
    expect(key('Escape').handled).toBe(true);
    expect(useMoveMap.getState().picking).toBe(false);
    expect(st().selected).toBe(id);
    useMoveMap.getState().pickFrom();
    key('Escape');
    expect(useMoveMap.getState().picking).toBe(false);
    expect(useMoveMap.getState().pickingFrom).toBe(false);
  });

  it('takes the last point back with Backspace, and keeps a half-drawn route when the tool changes', () => {
    const id = place('soldier', 0, 0);
    st().setTool('waypoints');
    st().click(at(0, 0), id);
    st().click(at(5, 0), null);
    st().click(at(9, 0), null);
    key('Backspace');
    expect(st().draft!.points).toHaveLength(2);
    // Picking another tool finishes what was drawn instead of losing it.
    key('KeyV');
    expect(st().tool).toBe('select');
    expect(st().plan.arrows[0].points).toHaveLength(2);
  });

  it('gives a group of selected figures one route each, keeping the group shape or not', () => {
    const a = place('soldier', 0, 0);
    const b = place('soldier', 4, 0);
    st().selectRefs([a, b], false);
    st().setTool('waypoints');
    st().click(at(20, 20), null);
    expect(st().draft!.group).toEqual([a, b]);
    st().click(at(2, 10), null);
    st().finish();
    let routes = st().plan.arrows;
    expect(routes.map((r) => r.figure).sort()).toEqual([a, b].sort());
    const ra = routes.find((r) => r.figure === a)!;
    const rb = routes.find((r) => r.figure === b)!;
    // Each from where it stands, to the clicked point offset by its place in the group (the middle was x 2).
    expect(ra.points[0]).toEqual({ x: 0, y: 0, z: 0 });
    expect(ra.points[1].x).toBeCloseTo(0);
    expect(rb.points[1].x).toBeCloseTo(4);
    // In a line across the way they go, the set spacing apart round the point; the new routes replace the old, as one move.
    st().setFormation('line');
    st().setSpacing(3);
    st().selectRefs([a, b], false);
    st().setTool('waypoints');
    st().click(at(2, 0), a);
    st().click(at(2, 10), null);
    st().finish();
    routes = st().plan.arrows;
    expect(routes).toHaveLength(2);
    const upm = unitsPerMetre(st().plan);
    const xa = routes.find((r) => r.figure === a)!.points[1].x;
    const xb = routes.find((r) => r.figure === b)!.points[1].x;
    expect(xb - xa).toBeCloseTo(3 * upm);
    expect((xa + xb) / 2).toBeCloseTo(2);
    expect(new Set(routes.map((r) => r.group)).size).toBe(1);
    expect(routes[0].formation).toBe('line');
  });

  it("removes the selection after asking (in the viewer's dialog), in one undo step", async () => {
    const a = place('soldier', 0, 0);
    const b = place('mbt', 10, 0);
    st().selectRefs([a, b], false);
    key('Delete');
    expect(answerConfirm(false)).toBe(true);
    await Promise.resolve();
    expect(st().plan.figures).toHaveLength(2);
    key('Delete');
    expect(answerConfirm(true)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(st().plan.figures).toHaveLength(0);
    st().undo();
    expect(st().plan.figures).toHaveLength(2);
  });

  it('selects everything of the step with Ctrl+A', () => {
    place('soldier', 0, 0);
    place('soldier', 3, 0);
    key('KeyA', { ctrl: true });
    expect(st().selection).toHaveLength(2);
    expect(st().tool).toBe('select');
  });

  it('picks every tool by its letter; the digits pick none (they are the heat keys on every tab)', () => {
    const want: [string, string][] = [
      ['KeyP', 'place'],
      ['KeyL', 'waypoints'],
      ['KeyH', 'throw'],
      ['KeyO', 'area'],
      ['KeyN', 'note'],
      ['KeyB', 'draw'],
      ['KeyX', 'erase'],
      ['KeyU', 'measure'],
      ['KeyV', 'select'],
    ];
    for (const [letter, tool] of want) {
      key('KeyV');
      key(letter);
      expect(st().tool).toBe(tool);
    }
    // The marking keys, as on every tab: Shift+B the note, B again the next Draw shape.
    key('KeyB', { shift: true });
    expect(st().tool).toBe('note');
    key('KeyB');
    const kind = st().drawStyle.kind;
    key('KeyB');
    expect(st().tool).toBe('draw');
    expect(st().drawStyle.kind).not.toBe(kind);
    for (const d of ['Digit1', 'Digit2', 'Digit7', 'Digit9']) {
      key('KeyV');
      expect(key(d).handled).toBe(false);
      expect(st().tool).toBe('select');
    }
    // Not with Ctrl: Ctrl+V and the like stay the browser's.
    expect(key('KeyP', { ctrl: true }).handled).toBe(false);
    expect(st().tool).toBe('select');
  });

  it('measures a way through clicked points, finished like a route', () => {
    st().setTool('measure');
    st().click(at(0, 0), null);
    st().click(at(3, 4), null);
    key('Enter');
    expect(st().measure).toEqual({ points: [at(0, 0), at(3, 4)], done: true });
    // The next click starts a new ruler.
    st().click(at(1, 1), null);
    expect(st().measure!.points).toHaveLength(1);
    key('Escape');
    expect(st().measure).toBeNull();
  });

  it('draws an end mark on a route and the group draft', () => {
    const a = place('soldier', 0, 0);
    const b = place('soldier', 4, 0);
    st().setTool('waypoints');
    st().click(at(0, 0), a);
    st().click(at(8, 0), null);
    const scene = new BoardScene();
    const before = scene.build(st().plan, { step: 0, u: 0, selected: null, draft: null, cursor: null, placing: null }).lines.count;
    st().finish();
    const after = scene.build(st().plan, { step: 0, u: 0, selected: null, draft: null, cursor: null, placing: null }).lines.count;
    // Rings and a cross at the end, as lines.
    expect(after - before).toBeGreaterThan(60);
    st().selectRefs([a, b], false);
    st().setTool('waypoints');
    st().click(at(2, 0), null);
    const g = scene.build(st().plan, { step: 0, u: 0, selected: null, draft: st().draft, cursor: at(2, 9), placing: null });
    expect(g.tris.count).toBeGreaterThan(0);
    expect(keyAt(st().plan.figures[0], 0)).toBeTruthy();
  });
});
