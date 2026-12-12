/**
 * The quick wheel on the screen (`radial.ts` says what is on it) and the
 * inputs that open it:
 *
 * - **Middle mouse**: pressed on the view and held still for a moment
 *   (`HOLD_MS`, moving less than `MOVE_PX`), the wheel opens around the
 *   pointer; let go over an action to do it, in the middle to do nothing. A
 *   middle press that moves first stays the camera's drag (a parallel view's
 *   pan), and a short middle click does nothing new.
 * - **`C`** (the shortcut table's `radial`): held, the same with the mouse;
 *   tapped, the wheel stays open for the arrow keys, Tab, a digit 1-8, Enter
 *   and Esc, or a click.
 * - **A gamepad's X**: held, a stick points at an action, letting go does it;
 *   B closes. The camera's sticks rest meanwhile (`FlyCamera.padPaused`).
 *
 * While the wheel is open the mouse moves the pointer on it, not the camera.
 */

import { useEffect } from 'react';
import { t } from '../../i18n';
import { useRaceStore } from '../../state/raceStore';
import type { Engine } from '../../render/engine';
import { isUsablePad, onPadsChange, readPads, usablePadKnown } from '../../render/gamepad';
import { viewElement, viewKey } from '../viewKeys';
import { DEAD_PX, DEAD_STICK, HOLD_MS, chooseAndClose, itemOfKey, noteUse, sliceAt, slicePos, stillHolding, useWheel, type WheelBy } from './radial';
import { digitOf, hit, PLACES, type Place } from './shortcuts';

/** The ring's radius and the room it needs from the window's edges, CSS pixels. */
const RING = 138;
const MARGIN = RING + 64;

const BTN_X = 2;
const BTN_B = 1;

const placeNow = (): Place => {
  const tab = useRaceStore.getState().tab as string;
  return (PLACES as string[]).includes(tab) ? (tab as Place) : 'heat';
};

/** Opens the wheel at a point, kept inside the window; false when the tab has nothing for it. */
function openAt(x: number, y: number, by: WheelBy): boolean {
  const w = typeof innerWidth === 'number' ? innerWidth : 1000;
  const h = typeof innerHeight === 'number' ? innerHeight : 800;
  const cx = Math.max(Math.min(MARGIN, w / 2), Math.min(w - Math.min(MARGIN, w / 2), x));
  const cy = Math.max(Math.min(MARGIN, h / 2), Math.min(h - Math.min(MARGIN, h / 2), y));
  return useWheel.getState().show(placeNow(), cx, cy, by);
}

/** The middle of the view on the screen (where the key and the pad open the wheel). */
function viewMiddle(): { x: number; y: number } {
  const r = viewElement()?.getBoundingClientRect();
  return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: innerWidth / 2, y: innerHeight / 2 };
}

/** Arrow keys and Tab step round the ring. */
const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * Installs the wheel's inputs (App, once the engine runs); returns their
 * removal. Every listener is in the capture phase, so while the wheel is open
 * the view's own handlers (the camera, the keys) do not see what picks on it.
 */
export function installRadial(engine: Engine | null): () => void {
  let press: { x: number; y: number; timer: number } | null = null;
  /** The pointer, for opening by key where it is. */
  let pointer: { x: number; y: number } | null = null;
  /** When the key opened it, to tell a tap (stays open) from a hold. */
  let keyAt = 0;
  /** A middle click that the wheel took: its click is not a paste (Linux) or anything else. */
  let swallowAux = false;
  const wheel = useWheel.getState;

  const onView = (e: Event) => {
    const v = viewElement();
    return !!v && e.target === v;
  };
  const hoverTo = (x: number, y: number) => {
    const st = wheel();
    const i = sliceAt(x - st.x, y - st.y, st.items.length, DEAD_PX);
    if (i !== st.hover) st.setHover(i);
  };
  const cancelPress = () => {
    if (press) clearTimeout(press.timer);
    press = null;
  };

  const onPointerDown = (e: PointerEvent) => {
    const st = wheel();
    if (st.open) {
      // A press outside the ring while it stays open (a tap of the key) closes it; the ring's own buttons pick.
      if (st.sticky && !(e.target as Element | null)?.closest?.('.radial')) st.close();
      return;
    }
    if (e.button !== 1 || e.pointerType !== 'mouse' || !onView(e)) return;
    cancelPress();
    const x = e.clientX;
    const y = e.clientY;
    press = {
      x,
      y,
      timer: window.setTimeout(() => {
        press = null;
        if (openAt(x, y, 'mouse')) swallowAux = true;
      }, HOLD_MS),
    };
  };
  // Middle-button autoscroll would take the pointer away; the camera still gets the press.
  const onMouseDown = (e: MouseEvent) => {
    if (e.button === 1 && onView(e)) e.preventDefault();
  };
  const onPointerMove = (e: PointerEvent) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (press && !stillHolding(press.x, press.y, e.clientX, e.clientY)) cancelPress();
    const st = wheel();
    if (!st.open || st.by === 'pad') return;
    hoverTo(e.clientX, e.clientY);
  };
  // The camera follows `mousemove`: while the wheel is open by the mouse, it does not see the hand.
  const onMouseMove = (e: MouseEvent) => {
    const st = wheel();
    if (st.open && st.by === 'mouse') e.stopPropagation();
  };
  const onPointerUp = (e: PointerEvent) => {
    if (e.button !== 1) return;
    cancelPress();
    const st = wheel();
    if (st.open && st.by === 'mouse') {
      hoverTo(e.clientX, e.clientY);
      chooseAndClose();
    }
  };
  const onAuxClick = (e: MouseEvent) => {
    if (e.button === 1 && swallowAux) {
      swallowAux = false;
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const st = wheel();
    if (st.open) {
      // The wheel has the keys while it is open.
      if (hit('radial', e)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const n = st.items.length;
      const step = e.key === 'Tab' ? (e.shiftKey ? -1 : 1) : STEP[e.key];
      const d = digitOf(e);
      if (step) st.setHover(((st.hover < 0 ? (step > 0 ? -1 : 0) : st.hover) + step + n) % n);
      else if (d >= 1 && d <= n) chooseAndClose(d - 1);
      else if (e.key === 'Enter' || e.key === ' ') chooseAndClose();
      else if (e.key === 'Escape') st.close();
      else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.repeat || !viewKey(e)) return;
    if (!hit('radial', e)) {
      // An action done by its key counts toward what the wheel offers first.
      const id = itemOfKey(placeNow(), e);
      if (id) noteUse(placeNow(), id);
      return;
    }
    const v = viewElement()?.getBoundingClientRect();
    const inView = !!pointer && !!v && pointer.x >= v.left && pointer.x <= v.right && pointer.y >= v.top && pointer.y <= v.bottom;
    const at = inView ? pointer! : viewMiddle();
    if (!openAt(at.x, at.y, 'key')) return;
    keyAt = performance.now();
    e.preventDefault();
    e.stopPropagation();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    const st = wheel();
    // Let go with a modifier down still counts as letting go of the key.
    if (!st.open || st.by !== 'key' || st.sticky || !hit('radial', { code: e.code, key: e.key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false })) return;
    e.stopPropagation();
    // A tap leaves it open for the keys; a hold does what it was let go over.
    if (performance.now() - keyAt < HOLD_MS && st.hover < 0) st.setSticky(true);
    else chooseAndClose();
  };
  const onBlur = () => {
    cancelPress();
    const st = wheel();
    if (st.open && !st.sticky) st.close();
  };

  // The pad: read only while one that can drive the camera is plugged in (render/gamepad.ts: the events say so,
  // and the pads are read once a frame for the camera and the wheel together).
  let raf = 0;
  let xWas = false;
  const device = () => engine?.camera.gamepad.deviceId ?? null;
  const poll = () => {
    raf = 0;
    if (!usablePadKnown(device())) return;
    const pads = readPads();
    const pad = [...pads].find((p): p is Gamepad => !!p?.connected && isUsablePad(p, device()));
    if (!pad) return;
    raf = requestAnimationFrame(poll);
    if (engine && !engine.camera.gamepad.enabled) return;
    const x = !!pad.buttons[BTN_X]?.pressed;
    const st = wheel();
    if (x && !xWas && !st.open) {
      const m = viewMiddle();
      if (openAt(m.x, m.y, 'pad') && engine) engine.camera.padPaused = true;
    } else if (st.open && st.by === 'pad') {
      // Whichever stick is tilted more points.
      const a = [pad.axes[0] ?? 0, pad.axes[1] ?? 0];
      const b = [pad.axes[2] ?? 0, pad.axes[3] ?? 0];
      const s = Math.hypot(b[0], b[1]) > Math.hypot(a[0], a[1]) ? b : a;
      const i = sliceAt(s[0], s[1], st.items.length, DEAD_STICK);
      if (i >= 0 && i !== st.hover) st.setHover(i);
      if (pad.buttons[BTN_B]?.pressed) st.close();
      else if (!x && xWas) chooseAndClose();
    }
    xWas = x;
  };
  const startPoll = () => {
    if (!raf && typeof requestAnimationFrame === 'function' && usablePadKnown(device())) raf = requestAnimationFrame(poll);
  };
  // The camera's sticks fly again once the wheel is closed, however it closed.
  const unsub = useWheel.subscribe((s, prev) => {
    if (prev.open && !s.open && engine) engine.camera.padPaused = false;
  });

  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('mousemove', onMouseMove, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('auxclick', onAuxClick, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onBlur);
  const unwatchPads = onPadsChange(startPoll);
  startPoll();
  return () => {
    cancelPress();
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('mousedown', onMouseDown, true);
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('mousemove', onMouseMove, true);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('auxclick', onAuxClick, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', onBlur);
    unwatchPads();
    if (raf) cancelAnimationFrame(raf);
    unsub();
    useWheel.getState().close();
  };
}

/** The ring itself: the tab's actions round the middle, the one pointed at lit, what it does in the middle. */
export function RadialWheel({ engine }: { engine: Engine | null }) {
  useEffect(() => installRadial(engine), [engine]);
  const st = useWheel();
  if (!st.open) return null;
  const n = st.items.length;
  const hovered = st.hover >= 0 ? st.items[st.hover] : undefined;
  const hint = st.by === 'pad' ? 'radial.hint.pad' : st.sticky ? 'radial.hint.key' : 'radial.hint.mouse';
  return (
    <div className={`radial${st.sticky ? ' sticky' : ''}`} style={{ left: st.x, top: st.y }} role="menu" aria-label={t('radial.title')}>
      <div className="radial-ring" />
      {st.items.map((it, i) => {
        const p = slicePos(i, n, RING);
        return (
          <button
            type="button"
            key={it.id}
            role="menuitem"
            className={`radial-item${i === st.hover ? ' on' : ''}`}
            style={{ transform: `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)` }}
            onPointerEnter={() => st.sticky && st.setHover(i)}
            onClick={() => chooseAndClose(i)}
            tabIndex={-1}
          >
            <span className="radial-icon" aria-hidden="true">
              {it.icon}
            </span>
            <span className="radial-label">{t(it.label)}</span>
            {st.sticky && <kbd className="radial-num">{i + 1}</kbd>}
          </button>
        );
      })}
      <div className="radial-middle" aria-live="polite">
        <strong>{hovered ? t(hovered.label) : t('radial.title')}</strong>
        <span>{hovered ? '' : t(hint)}</span>
      </div>
    </div>
  );
}
