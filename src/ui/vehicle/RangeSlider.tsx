import { useEffect, useRef, useState } from 'react';
import type { FieldSpan, Range } from '../../vehicle/mass/analyze';
import { t } from '../../i18n';
import { Check } from '../controls';
import { endsOf, moveGrip, rangeFrom, stepOf, type Grip } from './rangeMath';

/** The least time between two filters handed on while dragging, ms. */
const SEND_MS = 60;

/**
 * A number filter as one slider with two handles over a small histogram of the vehicle's hits. Either handle moves
 * its end, the bar between them moves both together; both ends can be typed. `onChange` is called while a handle is
 * dragged (`onHold` says when that begins and ends).
 */
export function RangeSlider({ label, title, unit, scale = 1, digits = 0, span, value, onChange, onHold, unknownToo, onUnknown, name }: {
  label: string;
  title?: string;
  unit: string;
  /** How many of the filter's units are one shown (1000: metres shown as km). */
  scale?: number;
  digits?: number;
  span: FieldSpan;
  value: Range | undefined;
  onChange: (r: Range | null) => void;
  onHold?: (on: boolean) => void;
  unknownToo: boolean;
  onUnknown: (on: boolean) => void;
  name: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ grip: Grip; x: number; from: [number, number] } | null>(null);
  const [typed, setTyped] = useState<{ end: 0 | 1; text: string } | null>(null);
  const { lo, hi } = span;
  /** The ends under the hand: shown at once, handed on a few times a second (each hand-on draws the whole panel). */
  const [held, setHeld] = useState<[number, number] | null>(null);
  const sent = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [a, b] = held ?? endsOf(value, lo, hi);
  // Taken away while held (another vehicle): the hold ends with it.
  const hold = useRef(onHold);
  hold.current = onHold;
  useEffect(() => () => {
    if (later.current) clearTimeout(later.current);
    if (drag.current) hold.current?.(false);
  }, []);
  const step = stepOf(lo, hi);
  const at = (v: number) => (hi > lo ? ((v - lo) / (hi - lo)) * 100 : 0);
  const most = Math.max(1, ...span.bins);
  const w = (hi - lo) / span.bins.length;
  const active = !!value && (value[0] !== null || value[1] !== null);

  const down = (grip: Grip) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { grip, x: e.clientX, from: [a, b] };
    onHold?.(true);
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current, width = track.current?.clientWidth ?? 0;
    if (!d || !width) return;
    const [x, y] = moveGrip(d.grip, d.from, ((e.clientX - d.x) / width) * (hi - lo), lo, hi, step);
    if (x === a && y === b) return;
    setHeld([x, y]);
    if (later.current) clearTimeout(later.current);
    const send = () => {
      later.current = null;
      sent.current = performance.now();
      onChange(rangeFrom(x, y, lo, hi));
    };
    const wait = SEND_MS - (performance.now() - sent.current);
    if (wait <= 0) send();
    else later.current = setTimeout(send, wait);
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    if (later.current) clearTimeout(later.current);
    later.current = null;
    if (held) onChange(rangeFrom(held[0], held[1], lo, hi));
    setHeld(null);
    onHold?.(false);
  };
  const key = (grip: Grip) => (e: React.KeyboardEvent) => {
    const n = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[e.key];
    if (!n) return;
    e.preventDefault();
    e.stopPropagation();
    const [x, y] = moveGrip(grip, [a, b], n * step, lo, hi, step);
    onChange(rangeFrom(x, y, lo, hi));
  };
  const type = (end: 0 | 1) => {
    const v = Number(typed?.text.replace(',', '.')) * scale;
    const text = typed;
    setTyped(null);
    if (!text) return;
    const open = text.text.trim() === '' || !Number.isFinite(v);
    onChange(end === 0 ? rangeFrom(open ? lo : v, b, lo, hi) : rangeFrom(a, open ? hi : v, lo, hi));
  };
  const box = (end: 0 | 1) => (
    <input
      type="text"
      inputMode="decimal"
      aria-label={`${label}: ${t(end ? 'vhits.range.to' : 'vhits.range.from')}`}
      value={typed?.end === end ? typed.text : ((end ? b : a) / scale).toFixed(digits)}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setTyped({ end, text: e.target.value })}
      onBlur={() => typed?.end === end && type(end)}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      data-range={end ? 'to' : 'from'}
    />
  );
  const handle = (grip: 'lo' | 'hi') => (
    <div
      className="vhits-slider-grip"
      role="slider"
      tabIndex={0}
      aria-label={`${label}: ${t(grip === 'hi' ? 'vhits.range.to' : 'vhits.range.from')}`}
      aria-valuemin={lo / scale}
      aria-valuemax={hi / scale}
      aria-valuenow={(grip === 'hi' ? b : a) / scale}
      style={{ left: `${at(grip === 'hi' ? b : a)}%` }}
      onPointerDown={down(grip)}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onKeyDown={key(grip)}
      data-grip={grip}
    />
  );
  return (
    <div className="vhits-slider" title={title} data-vhits-range={name}>
      <div className="vhits-chips-head">
        <span>{label}</span>
        {active && (
          <button className="link" onClick={() => onChange(null)}>
            {t('vhits.range.all')}
          </button>
        )}
      </div>
      {hi > lo && (
        <>
          <svg className="vhits-slider-bars" viewBox={`0 0 ${span.bins.length} 20`} preserveAspectRatio="none" aria-hidden>
            {span.bins.map((n, k) => {
              // A bar with any hits stays visible beside a tall one.
              const h = n ? Math.max(1.5, (20 * n) / most) : 0;
              const mid = lo + (k + 0.5) * w;
              return <rect key={k} x={k + 0.08} width={0.84} y={20 - h} height={h} className={mid >= a && mid <= b ? 'in' : ''} />;
            })}
          </svg>
          <div className="vhits-slider-track" ref={track}>
            <div className="vhits-slider-window" title={t('vhits.range.window')} style={{ left: `${at(a)}%`, width: `${at(b) - at(a)}%` }} onPointerDown={down('window')} onPointerMove={move} onPointerUp={up} onPointerCancel={up} data-grip="window" />
            {handle('lo')}
            {handle('hi')}
          </div>
        </>
      )}
      <div className="vhits-slider-ends">
        {box(0)}
        <span>-</span>
        {box(1)}
        <span>{unit}</span>
      </div>
      {span.unknown > 0 && active && (
        <Check label={t('vhits.range.unknown', { n: span.unknown })} title={t('vhits.range.unknownTitle')} checked={unknownToo} onChange={onUnknown} />
      )}
      {span.unknown > 0 && !active && <div className="hint">{t('vhits.range.unknownHint', { n: span.unknown })}</div>}
    </div>
  );
}
