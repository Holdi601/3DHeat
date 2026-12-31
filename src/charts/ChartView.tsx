/**
 * A chart as a React element: a canvas drawn when the data, the size or the
 * theme changes (never per frame), a hover tooltip built with `textContent`,
 * a click that hands the mark to the caller, and a table view. For panels and
 * documents; the signs in the world draw their own canvases the same way
 * (`ui/signs/VolumeSigns.tsx`), with `paintChart`.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { drawChart, hitAt, stepAt, tableOf, tooltipOf, type Hit } from './draw';
import { colorChart, readTheme, type ChartTheme } from './palette';
import type { ChartData, ChartEntity } from './types';
import './charts.css';

/** Draw a chart onto a canvas at the device's pixel ratio; returns its hit regions. */
export function paintChart(canvas: HTMLCanvasElement, data: ChartData, theme: ChartTheme, w: number, h: number, hover: { s: number; g: number } | null = null, now: number | null = null, focus: ((s: number, g: number) => boolean) | null = null): Hit[] {
  const dpr = Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
  const W = Math.max(1, Math.round(w * dpr));
  const H = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return drawChart(ctx, data, theme, w, h, { hover, now, focus });
}

/**
 * A chart as a PNG data URL (for an exported document: no script, the same
 * look), drawn in the given theme at twice the size for print; null where
 * there is no canvas (tests, workers).
 */
export function chartPng(data: ChartData, theme: ChartTheme, w = 560, h = 260): string | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  c.width = w * 2;
  c.height = h * 2;
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  drawChart(ctx, data, theme, w, h);
  try {
    return c.toDataURL('image/png');
  } catch {
    return null;
  }
}

/** The entity a click on a hit means: the group, or for a series-only mark the series. */
export function entityOf(d: ChartData, hit: Hit): ChartEntity | null {
  if (d.kind === 'tiles') return null;
  const g = d.groups[hit.g];
  if (d.kind === 'matrix' || d.kind === 'scatter') return g ?? null;
  if (g?.filter) return g;
  return hit.s >= 0 ? (d.series[hit.s] ?? null) : null;
}

/** Fill a tooltip element: a title, then a line key, the value (strong) and the name per row. */
export function fillTooltip(el: HTMLElement, d: ChartData, hit: Hit): void {
  const tip = tooltipOf(d, hit);
  el.replaceChildren();
  const title = document.createElement('div');
  title.className = 'chart-tip-title';
  title.textContent = tip.title;
  el.appendChild(title);
  for (const r of tip.rows) {
    const row = document.createElement('div');
    row.className = 'chart-tip-row';
    const key = document.createElement('i');
    if (r.color) key.style.background = r.color;
    const v = document.createElement('b');
    v.textContent = r.value;
    const l = document.createElement('span');
    l.textContent = r.label;
    row.append(key, v, l);
    el.appendChild(row);
  }
}

export function ChartTable({ data }: { data: ChartData }) {
  const tb = tableOf(data);
  return (
    <table className="chart-table">
      <thead>
        <tr>
          {tb.head.map((h, i) => (
            <th key={i}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {tb.rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j}>{c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The steps being dragged over. */
function ChartRange({ hits, from, to }: { hits: readonly Hit[]; from: number; to: number }) {
  const a = hits.find((h) => h.g === from);
  const b = hits.find((h) => h.g === to);
  return a && b ? <div className="chart-range" style={{ left: a.x, width: b.x + b.w - a.x, top: a.y, height: a.h }} /> : null;
}

export function ChartView({
  data,
  width,
  height,
  onPick,
  table = false,
  now = null,
  colorMemory,
  focus = null,
  onMenu,
  onHover,
  onRange,
}: {
  data: ChartData;
  width: number;
  height: number;
  /**
   * Colour the series here, in the theme the chart is drawn in, keeping each
   * entity's slot in this memory: a theme switch then recolours the chart
   * without its owner drawing it again. Without it the data's own colours.
   */
  colorMemory?: Map<string, number>;
  /** A mark clicked: its group or series, which carries the filter it stands for. */
  onPick?: (e: ChartEntity, hit: Hit, ev: React.MouseEvent) => void;
  table?: boolean;
  now?: number | null;
  /** Marks picked elsewhere: the others dimmed (a dashboard's selection). */
  focus?: ((s: number, g: number) => boolean) | null;
  /** The mark under the pointer: its group or series; null when it leaves. */
  onHover?: (e: ChartEntity | null) => void;
  /** Dragged across a chart along x: the first and the last step (`groups`) of the range. A click stays a click. */
  onRange?: (from: number, to: number) => void;
  /** A mark's context menu (right click). */
  onMenu?: (e: ChartEntity | null, hit: Hit | null, ev: React.MouseEvent) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const hits = useRef<Hit[]>([]);
  /** The data as drawn (coloured here when `colorMemory` is given), for the tooltip and clicks. */
  const shown = useRef(data);
  const [hover, setHover] = useState<Hit | null>(null);
  const drag = useRef<{ x: number; from: number } | null>(null);
  const [range, setRange] = useState<[number, number] | null>(null);
  /** The click that ends a drag is none. */
  const dragged = useRef(false);
  const [themeTick, setThemeTick] = useState(0);
  // A theme switch redraws: the tokens change on the root.
  useEffect(() => {
    const mo = new MutationObserver(() => setThemeTick((n) => n + 1));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    return () => mo.disconnect();
  }, []);
  useLayoutEffect(() => {
    const c = canvas.current;
    if (!c || table) return;
    const theme = readTheme(c);
    let d = data;
    if (colorMemory) {
      d = structuredClone(data);
      colorChart(d, theme, colorMemory);
    }
    shown.current = d;
    hits.current = paintChart(c, d, theme, width, height, hover ? { s: hover.s, g: hover.g } : null, now, focus);
  }, [data, width, height, hover, table, themeTick, now, colorMemory, focus]);
  if (table) return <ChartTable data={data} />;
  return (
    <div className="chart-view" style={{ width, height }}>
      <canvas
        ref={canvas}
        style={{ width, height }}
        role="img"
        aria-label={data.valueLabel}
        onPointerDown={(e) => {
          dragged.current = false;
          if (!onRange || e.button !== 0) return;
          const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
          drag.current = { x, from: stepAt(hits.current, x) };
        }}
        onPointerUp={() => {
          drag.current = null;
          if (range) onRange?.(Math.min(...range), Math.max(...range));
          setRange(null);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setRange(null);
        }}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          // Let go outside the chart, before the pointer was held here: no drag goes on without a button.
          if (!e.buttons) drag.current = null;
          const d = drag.current;
          if (d && d.from >= 0 && (range || Math.abs(e.clientX - r.left - d.x) > 5)) {
            if (!range) {
              // Kept while the pointer leaves the chart on the way.
              e.currentTarget.setPointerCapture(e.pointerId);
              dragged.current = true;
              setHover(null);
              onHover?.(null);
              if (tip.current) tip.current.style.display = 'none';
            }
            setRange([d.from, stepAt(hits.current, e.clientX - r.left)]);
            return;
          }
          const h = hitAt(hits.current, e.clientX - r.left, e.clientY - r.top);
          if (h?.s !== hover?.s || h?.g !== hover?.g) {
            setHover(h);
            onHover?.(h ? entityOf(shown.current, h) : null);
          }
          const el = tip.current;
          if (!el) return;
          if (!h) {
            el.style.display = 'none';
            return;
          }
          fillTooltip(el, shown.current, h);
          el.style.display = '';
          el.style.left = `${Math.min(width - 120, e.clientX - r.left + 12)}px`;
          el.style.top = `${e.clientY - r.top + 12}px`;
        }}
        onPointerLeave={() => {
          setHover(null);
          onHover?.(null);
          if (tip.current) tip.current.style.display = 'none';
        }}
        onClick={(e) => {
          if (dragged.current) return;
          const r = e.currentTarget.getBoundingClientRect();
          const h = hitAt(hits.current, e.clientX - r.left, e.clientY - r.top);
          const ent = h ? entityOf(shown.current, h) : null;
          if (h && ent && onPick) onPick(ent, h, e);
        }}
        onContextMenu={(e) => {
          if (!onMenu) return;
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          const h = hitAt(hits.current, e.clientX - r.left, e.clientY - r.top);
          onMenu(h ? entityOf(shown.current, h) : null, h, e);
        }}
      />
      {range && <ChartRange hits={hits.current} from={Math.min(...range)} to={Math.max(...range)} />}
      <div className="chart-tip" ref={tip} style={{ display: 'none' }} />
    </div>
  );
}
