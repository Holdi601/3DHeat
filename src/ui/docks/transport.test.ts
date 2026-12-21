import { describe, expect, it, vi } from 'vitest';
import { FlyCamera, SPACE_TAP_MS } from '../../render/camera';
import type { Engine } from '../../render/engine';
import { setViewElement } from '../viewKeys';
import { leaveEyeLevel, toggleEyeLevel, useEyeLevel, EYE_HEIGHT } from './eyeLevel';
import { patchFor, SHOWING, showingOf } from './Transport';
import { speedStep } from './TimeParts';

describe('"Showing": the time bar\'s mode and history as one choice', () => {
  it('reads back what it set, from any state before', () => {
    for (const s of SHOWING.filter((x) => x !== 'span'))
      for (const mode of ['all', 'play'] as const)
        for (const window of ['cumulative', 'fixed', 'lifetime'] as const) expect(showingOf({ mode, window, ...patchFor(s) })).toBe(s);
  });

  it('keeps the history while the whole is shown, so playing goes on as before', () => {
    expect(patchFor('whole')).toEqual({ mode: 'all' });
  });
});

describe('the speed buttons', () => {
  it('go through the list, from a speed typed by hand too, and stop at its ends', () => {
    expect(speedStep(1, true)).toBe(2);
    expect(speedStep(1, false)).toBe(0.5);
    expect(speedStep(3, true)).toBe(4);
    expect(speedStep(3, false)).toBe(2);
    expect(speedStep(16, true)).toBe(16);
    expect(speedStep(0.25, false)).toBe(0.25);
    // Typed by hand beyond the steps: back among them.
    expect(speedStep(1800, true)).toBe(1800);
    expect(speedStep(1800, false)).toBe(16);
    expect(speedStep(0.01, true)).toBe(0.25);
  });
});

describe('Space: tapped it plays, held it flies up', () => {
  const setup = () => {
    vi.useFakeTimers();
    const on = new Map<string, (e: unknown) => void>();
    const listen = { addEventListener: (k: string, f: (e: unknown) => void) => void on.set(k, f), removeEventListener: () => undefined };
    vi.stubGlobal('window', { ...listen, setTimeout, clearTimeout });
    vi.stubGlobal('document', { ...listen, activeElement: null, pointerLockElement: null });
    const canvas = { ...listen, contains: () => true, requestPointerLock: () => undefined } as unknown as HTMLCanvasElement;
    vi.stubGlobal('document', { ...listen, activeElement: canvas, pointerLockElement: null });
    setViewElement(canvas);
    const cam = new FlyCamera();
    const played = vi.fn();
    cam.attach(canvas);
    const key = (type: string, repeat = false) => on.get(type)!({ type, code: 'Space', key: ' ', repeat, target: canvas, preventDefault: () => undefined });
    const held = () => (cam as unknown as { keys: Set<string> }).keys.has('Space');
    return { cam, played, key, held };
  };

  it('plays on a tap without moving the camera, flies while held without playing', () => {
    const { cam, played, key, held } = setup();
    cam.spaceTap = played;
    key('keydown');
    vi.advanceTimersByTime(SPACE_TAP_MS - 20);
    expect(held()).toBe(false);
    key('keyup');
    expect(played).toHaveBeenCalledTimes(1);
    key('keydown');
    vi.advanceTimersByTime(SPACE_TAP_MS + 20);
    key('keydown', true);
    expect(held()).toBe(true);
    key('keyup');
    expect(held()).toBe(false);
    expect(played).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('flies up at once in the classic layout, as ever', () => {
    const { key, held } = setup();
    key('keydown');
    expect(held()).toBe(true);
    key('keyup');
    expect(held()).toBe(false);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});

describe('eye level', () => {
  const engine = (ground: { x: number; y: number; z: number } | null) => {
    let pose = { position: { x: 0, y: 100, z: 50 }, forward: { x: 0, y: -0.8, z: -0.6 } };
    const e = {
      canvas: { clientWidth: 800, clientHeight: 600 },
      camera: { projection: 'orthographic', orthoHeight: 77 },
      worldAt: vi.fn(() => ground),
      cameraPose: () => pose,
      setCameraPose: (position: typeof pose.position, forward: typeof pose.forward) => void (pose = { position, forward }),
      jumpTo: (position: typeof pose.position, _: string, forward: typeof pose.forward) => void (pose = { position, forward }),
      setProjection: (p: string) => void (e.camera.projection = p),
    };
    return e;
  };

  it('stands at a person\'s height on the ground in the middle, level, and goes back exactly', () => {
    const e = engine({ x: 5, y: 3, z: -20 });
    const before = structuredClone(e.cameraPose());
    expect(toggleEyeLevel(e as unknown as Engine)).toBe(true);
    expect(e.worldAt).toHaveBeenCalledWith(400, 300);
    expect(e.cameraPose()).toEqual({ position: { x: 5, y: 3 + EYE_HEIGHT, z: -20 }, forward: { x: 0, y: 0, z: -1 } });
    expect(e.camera.projection).toBe('perspective');
    expect(toggleEyeLevel(e as unknown as Engine)).toBe(true);
    expect(e.cameraPose()).toEqual(before);
    expect(e.camera).toEqual({ projection: 'orthographic', orthoHeight: 77 });
    expect(leaveEyeLevel(e as unknown as Engine)).toBe(false);
  });

  it('says so where there is no ground to stand on', () => {
    expect(toggleEyeLevel(engine(null) as unknown as Engine)).toBe(false);
    expect(useEyeLevel.getState().from).toBe(null);
  });
});
