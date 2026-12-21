/**
 * The cuts from the side in the view: the round handle on the side cut's line, the box's handle with its size, and
 * the drag that draws the box. Placed each frame straight on the page, with the map they stand on.
 */

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { mostAt } from '../../cut/heights';
import { bandOf } from '../../cut/moves';
import { quantile, type CutPlace } from '../../cut/place';
import { alongScreen, handleOf } from '../../cut/side';
import { num, t } from '../../i18n';
import type { Engine } from '../../render/engine';
import { useStore } from '../../state/store';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { Icon } from '../shell/Icon';
import { boxBetween, moveBox, pushSide, setBox, useCut } from './cut';

/** The handles keep off the view's edges, px. */
const EDGE = 36;
/** A click with the box tool makes a room of this size, metres. */
const ROOM_M = 8;

/** The height the handles stand at: the band's floor, else where most of the data lies. */
function ground(place: CutPlace): number {
  const b = bandOf(useStore.getState().slice);
  return b ? Math.max(b.lo, place.minY) : place.heights ? quantile(place.heights, 0.5) : place.minY;
}

/** Puts an element at a place of the world, inside the view; hidden when that is behind the camera. */
function stand(engine: Engine, el: HTMLElement | null, p: { x: number; z: number }, y: number): void {
  if (!el) return;
  const q = engine.toScreen(p.x, y, p.z);
  if (el.hidden !== !q) el.hidden = !q;
  if (!q) return;
  const x = Math.max(EDGE, Math.min(engine.canvas.clientWidth - EDGE, q[0]));
  const v = Math.max(EDGE, Math.min(engine.canvas.clientHeight - EDGE, q[1]));
  const at = `translate(${Math.round(x)}px, ${Math.round(v)}px)`;
  if (el.style.transform !== at) el.style.transform = at;
}

/** A drag from pointer step to pointer step. */
function dragging(ev: ReactPointerEvent<HTMLElement>, step: (dx: number, dy: number, e: PointerEvent) => void): void {
  if (ev.button !== 0) return;
  ev.preventDefault();
  ev.stopPropagation();
  const el = ev.currentTarget;
  let [x, y] = [ev.clientX, ev.clientY];
  el.setPointerCapture(ev.pointerId);
  const move = (e: PointerEvent) => {
    step(e.clientX - x, e.clientY - y, e);
    [x, y] = [e.clientX, e.clientY];
  };
  const end = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', end);
    el.removeEventListener('pointercancel', end);
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

export function CutAside({ place }: { place: CutPlace }) {
  const side = useStore((s) => !!s.slice.side);
  const box = useStore((s) => !!s.slice.box);
  const boxing = useCut((s) => s.boxing);
  return (
    <>
      {side && <SideHandle place={place} />}
      {box && <BoxHandle place={place} />}
      {boxing && <BoxTool place={place} />}
    </>
  );
}

function SideHandle({ place }: { place: CutPlace }) {
  const engine = useEngine();
  const el = useRef<HTMLButtonElement>(null);
  const at = useRef({ x: 0, y: 0, z: 0 });
  useAnimationFrame(() => {
    const { side } = useStore.getState().slice;
    if (!engine || !side) return;
    const y = ground(place);
    const mid = engine.planeAt(engine.canvas.clientWidth / 2, engine.canvas.clientHeight / 2, y) ?? engine.cameraPose().position;
    const p = handleOf(side, mid);
    at.current = { x: p.x, y, z: p.z };
    stand(engine, el.current, p, y);
  });
  const down = (ev: ReactPointerEvent<HTMLButtonElement>) =>
    dragging(ev, (dx, dy) => {
      const { side } = useStore.getState().slice;
      if (!engine || !side) return;
      const p = at.current;
      const u = place.unitsPerMetre;
      const a = engine.toScreen(p.x, p.y, p.z);
      if (!a) return;
      const across = engine.toScreen(p.x - side.z * u, p.y, p.z + side.x * u);
      const metres = across ? 1 / Math.max(1e-6, Math.hypot(across[0] - a[0], across[1] - a[1])) : 0.05;
      pushSide(alongScreen(dx, dy, a, engine.toScreen(p.x + side.x * u, p.y, p.z + side.z * u), metres) * u);
    });
  return (
    <button ref={el} type="button" hidden className="cut-handle" aria-label={t('docks.cut.sideDrag')} title={t('docks.cut.sideDrag')} data-usage="cut:sideDrag" data-testid="cut-side-handle" onPointerDown={down}>
      <Icon name="push" size={15} />
    </button>
  );
}

function BoxHandle({ place }: { place: CutPlace }) {
  const engine = useEngine();
  const el = useRef<HTMLButtonElement>(null);
  const box = useStore((s) => s.slice.box);
  useAnimationFrame(() => {
    const b = useStore.getState().slice.box;
    if (engine && b) stand(engine, el.current, { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 }, ground(place));
  });
  const down = (ev: ReactPointerEvent<HTMLButtonElement>) => {
    const r = engine?.canvas.getBoundingClientRect();
    if (!engine || !r) return;
    const y = ground(place);
    let was = engine.planeAt(ev.clientX - r.left, ev.clientY - r.top, y);
    dragging(ev, (_dx, _dy, e) => {
      const now = engine.planeAt(e.clientX - r.left, e.clientY - r.top, y);
      if (was && now) moveBox(now.x - was.x, now.z - was.z);
      was = now ?? was;
    });
  };
  const m = place.unitsPerMetre;
  return (
    <button ref={el} type="button" hidden className="cut-handle box" title={t('docks.cut.boxDrag')} data-usage="cut:boxDrag" data-testid="cut-box-handle" onPointerDown={down}>
      <Icon name="move" size={13} />
      {box && <span>{t('docks.cut.boxSize', { a: num((box.maxX - box.minX) / m, 1), b: num((box.maxZ - box.minZ) / m, 1) })}</span>}
    </button>
  );
}

/** Over the whole view while the box is drawn: a drag from corner to corner, or a click for a room's worth. */
function BoxTool({ place }: { place: CutPlace }) {
  const engine = useEngine();
  const line: RefObject<SVGPolygonElement | null> = useRef(null);
  const [drawing, setDrawing] = useState(false);
  useEffect(() => {
    const stop = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      useCut.setState({ boxing: false });
    };
    window.addEventListener('keydown', stop, true);
    return () => {
      window.removeEventListener('keydown', stop, true);
      useCut.setState({ boxing: false });
    };
  }, []);
  const down = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    if (!engine || ev.button !== 0) return;
    const [x0, y0] = [ev.clientX - r.left, ev.clientY - r.top];
    const band = bandOf(useStore.getState().slice);
    const hit = band ? engine.planeAt(x0, y0, (place.heights && mostAt(place.heights, band.lo, band.hi)) ?? Math.max(band.lo, place.minY)) : engine.worldAt(x0, y0);
    if (!hit) return;
    setDrawing(true);
    let to = hit;
    const el: HTMLDivElement = ev.currentTarget;
    const over = (p: PointerEvent) => {
      to = engine.planeAt(p.clientX - r.left, p.clientY - r.top, hit.y) ?? to;
      const b = boxBetween(hit, to);
      const corners = [[b.minX, b.minZ], [b.maxX, b.minZ], [b.maxX, b.maxZ], [b.minX, b.maxZ]].map(([x, z]) => engine.toScreen(x, hit.y, z));
      line.current?.setAttribute('points', corners.every(Boolean) ? corners.map((c) => c!.map((v) => v.toFixed(1)).join(',')).join(' ') : '');
    };
    el.addEventListener('pointermove', over);
    el.addEventListener(
      'pointerup',
      (e) => {
        el.removeEventListener('pointermove', over);
        const h = (ROOM_M / 2) * place.unitsPerMetre;
        const click = Math.hypot(e.clientX - ev.clientX, e.clientY - ev.clientY) < 4;
        setBox(click ? boxBetween({ x: hit.x - h, z: hit.z - h }, { x: hit.x + h, z: hit.z + h }) : boxBetween(hit, to));
      },
      { once: true },
    );
    dragging(ev, () => {});
  };
  return (
    <div className="cut-draw" data-testid="cut-draw" onPointerDown={down}>
      <svg aria-hidden="true">
        <polygon ref={line} />
      </svg>
      {!drawing && <p>{t('docks.cut.boxHint')}</p>}
    </div>
  );
}
