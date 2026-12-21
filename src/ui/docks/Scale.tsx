/**
 * The heat's scale in the bar over the view: the ramp, what its bright end
 * stands for, and a handle at each end. The right one dragged left: full
 * brightness from fewer moments. The left one dragged right: single spots are
 * lifted to be seen. Both are the settings the Display page and the keys have
 * (`heat.saturation`, `heat.floor`), applied to the finished picture: a drag
 * sets two numbers and counts nothing again.
 */

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { t, useLang } from '../../i18n';
import { lengthText } from '../../state/unitsStore';
import { useStore } from '../../state/store';
import { useEngine } from '../EngineContext';
import { legendNumber, scaleInBar, useLegendScale } from '../HeatLegend';
import { keyText } from '../shell/shortcuts';
import { openPage } from './pages';

/** The two handles stay this far apart, as a share of the ramp. */
export const APART = 0.25;

/** Where the handles stand, 0..1 along the ramp. */
export interface Ends {
  lo: number;
  hi: number;
}

/** The ends as the settings have them, on a ramp whose end stands for `top`. */
export function endsOf(saturation: number, floor: number, top: number): Ends {
  const hi = Math.max(APART, Math.min(1, saturation / Math.max(1e-9, top)));
  return { lo: Math.max(0, Math.min(hi - APART, floor * hi)), hi };
}

/** One end moved to `at`; the other stays where it is. */
export function moveEnd(ends: Ends, end: 'lo' | 'hi', at: number): Ends {
  return end === 'hi' ? { lo: ends.lo, hi: Math.max(ends.lo + APART, Math.min(1, at)) } : { lo: Math.max(0, Math.min(ends.hi - APART, at)), hi: ends.hi };
}

/** The two settings for handles standing at `ends`. */
export function settingsFor(ends: Ends, top: number): { saturation: number; floor: number } {
  return { saturation: top * ends.hi, floor: Math.round((ends.lo / ends.hi) * 1000) / 1000 };
}

/** How many moments within one spot make the bright end: the density there over the spot's disc. */
export function momentsWithin(value: number, area: number, radius: number): number {
  return (value / area) * Math.PI * radius * radius;
}

export function Scale() {
  useLang();
  const engine = useEngine();
  const { mode, heat, upm, bars, scale, gradient, dataset } = useLegendScale();
  const bar = useRef<HTMLButtonElement>(null);
  /** What the ramp's right end stands for: the scale as it was last set, except by the handles. */
  const [top, setTop] = useState(heat.saturation);
  const own = useRef(NaN);
  useEffect(() => {
    if (heat.saturation !== own.current) setTop(heat.saturation);
  }, [heat.saturation]);
  if (!dataset || !scaleInBar(true, mode, bars)) return null;

  const ends = endsOf(heat.saturation, heat.floor, top);
  const put = (next: Ends) => {
    const s = settingsFor(next, top);
    own.current = s.saturation;
    useStore.getState().patchHeat({ ...s, followExposure: false });
  };
  const grab = (end: 'lo' | 'hi') => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    const at = bar.current!.getBoundingClientRect();
    el.setPointerCapture(e.pointerId);
    let pending = 0;
    let x = e.clientX;
    const to = () => {
      pending = 0;
      const h = useStore.getState().heat;
      put(moveEnd(endsOf(h.saturation, h.floor, top), end, (x - at.left) / at.width));
    };
    const move = (ev: PointerEvent) => {
      x = ev.clientX;
      // Once a frame, however often the mouse reports.
      pending ||= requestAnimationFrame(to);
    };
    const done = () => {
      if (pending) cancelAnimationFrame(pending);
      if (pending) to();
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', done);
      el.removeEventListener('pointercancel', done);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', done);
    el.addEventListener('pointercancel', done);
  };
  const handle = (end: 'lo' | 'hi') => {
    const tip = `${t(`docks.scale.${end}`)} (${keyText(end === 'hi' ? 'maxHeatDown' : 'minHeatUp')}, ${keyText(end === 'hi' ? 'maxHeatUp' : 'minHeatDown')})`;
    return (
      <i
        role="slider"
        tabIndex={0}
        aria-label={t(`docks.scale.${end}`)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(ends[end] * 100)}
        className={end}
        style={{ left: `${ends[end] * 100}%` }}
        title={tip}
        data-usage={`scale:${end}`}
        data-testid={`scale-${end}`}
        onPointerDown={grab(end)}
        onKeyDown={(e) => {
          const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
          if (!d) return;
          e.preventDefault();
          e.stopPropagation();
          put(moveEnd(ends, end, ends[end] + d * 0.05));
        }}
      />
    );
  };
  const last = scale.ticks[scale.ticks.length - 1];
  const radius = heat.radius / upm;
  const within = scale.unit === 'rows' ? legendNumber(momentsWithin(last.value, scale.area, radius)) : null;
  const locked = heat.exposureLocked;
  return (
    <div className="dock-scale" data-testid="dock-scale" role="group" aria-label={t('docks.scale.label')}>
      <span className="dock-ramp">
        <button type="button" ref={bar} aria-label={t('docks.scale.open')} title={t('docks.scale.open')} style={{ background: gradient }} data-usage="scale:open" onClick={() => openPage('display')} />
        <i className="full" style={{ left: `${ends.hi * 100}%` }} />
        {handle('lo')}
        {handle('hi')}
      </span>
      <span className="dock-scale-is" title={t('docks.scale.isTitle')} data-testid="scale-is">
        {within !== null ? (
          <>
            <b>{t('docks.scale.moments', { n: within })}</b> <span>{t('docks.scale.within', { size: lengthText(radius) })}</span>
          </>
        ) : (
          <b>{legendNumber(last.heat)}</b>
        )}
      </span>
      <button type="button" className={`dock-held${locked ? ' on' : ''}`} aria-pressed={locked} title={t(locked ? 'heat.legend.unlockTitle' : 'heat.legend.lockTitle')} data-usage="scale:hold" data-testid="scale-hold" onClick={() => engine?.lockExposure(!locked)}>
        <span className="wide">{t(locked ? 'docks.scale.held' : 'docks.scale.hold')}</span>
        <span className="narrow">{t(locked ? 'docks.scale.heldShort' : 'docks.scale.holdShort')}</span>
      </button>
    </div>
  );
}
