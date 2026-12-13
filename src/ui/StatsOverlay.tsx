import { useRef } from 'react';
import { formatCount } from '../data/synth';
import { useAnimationFrame, useEngine } from './EngineContext';
import { num, t } from '../i18n';
import { useDevTools } from './shell/shellStore';
import { MAX_PLAN_SPRITES } from '../render/types';

/**
 * Live perf readout, updated by writing to DOM nodes directly.
 *
 * The convergence line is the honest part of the stochastic design: it says
 * outright what fraction of the candidate rows has been folded into the picture,
 * so a noisy frame is never mistaken for the finished answer.
 *
 * The readout is a developer tool (`useDevTools`): frame times, sprite budgets
 * and cube counts are how the renderer is tuned, not what anyone analysing a
 * match needs in the corner of the view. Without the developer tools only the
 * lines that are about the data stay, and only while they are true: rows that
 * did not fit on the graphics card, and (in a browser) rows a moving frame
 * leaves out.
 */
export function StatsOverlay() {
  const engine = useEngine();
  const dev = useDevTools();
  const box = useRef<HTMLDivElement>(null);
  const fps = useRef<HTMLElement>(null);
  const frame = useRef<HTMLElement>(null);
  const splats = useRef<HTMLElement>(null);
  const cand = useRef<HTMLElement>(null);
  const conv = useRef<HTMLElement>(null);
  const convRow = useRef<HTMLDivElement>(null);
  const cubes = useRef<HTMLElement>(null);
  const budget = useRef<HTMLElement>(null);
  const dropped = useRef<HTMLDivElement>(null);
  const droppedVal = useRef<HTMLElement>(null);
  const capped = useRef<HTMLDivElement>(null);
  const cappedVal = useRef<HTMLElement>(null);
  const heatRes = useRef<HTMLElement>(null);
  const backend = useRef<HTMLElement>(null);

  useAnimationFrame(() => {
    if (!engine) return;
    const l = engine.live;
    setText(backend, l.backend === 'webgpu' ? 'WebGPU' : l.backend === 'webgl2' ? 'WebGL2' : l.backend === 'native' ? 'Native (wgpu)' : '—');
    setText(fps, l.fps > 0 ? num(l.fps, 0) : '—');
    setText(frame, t('heat.statsOverlay.ms', { value: num(l.frameMs, 1) }));
    setText(splats, formatCount(l.splats));
    setText(cand, formatCount(l.candidates));
    setText(budget, formatCount(l.budget));
    setText(heatRes, t('heat.statsOverlay.percent', { value: num(l.heatScale * 100, 0) }));
    setText(cubes, String(l.cubes));

    const pct =
      l.convergeFrames <= 1
        ? 100
        : Math.min(100, (l.accumFrames / l.convergeFrames) * 100);
    setText(conv, l.converged ? t('heat.statsOverlay.exact') : t('heat.statsOverlay.percent', { value: num(pct, 0) }));
    if (convRow.current) {
      convRow.current.className = `line ${l.converged ? 'hi' : 'warn'}`;
    }
    // Only shown when it happens — a truncated dataset that looks complete is
    // the worst failure an analysis tool can have.
    if (dropped.current) {
      dropped.current.style.display = l.droppedRows > 0 ? '' : 'none';
      setText(droppedVal, formatCount(l.droppedRows));
    }
    // The browser's one-frame limit, said while it applies: a moving frame draws an even share of the rows in
    // view and the picture fills in once the camera stops (the desktop app has no such limit).
    if (capped.current) {
      capped.current.style.display = l.planCap > 0 ? '' : 'none';
      if (l.planCap > 0) setText(cappedVal, t('heat.statsOverlay.ofRows', { drawn: formatCount(l.planCap), rows: formatCount(l.candidates) }));
    }
    // Without the developer tools the box is those lines, so it goes with them.
    if (box.current) {
      const show = dev || l.droppedRows > 0 || l.planCap > 0 ? '' : 'none';
      if (box.current.style.display !== show) box.current.style.display = show;
    }
  }, !!engine);

  return (
    <div className="overlay" ref={box} style={dev ? undefined : { display: 'none' }} data-dev-tool={dev ? 'readout' : undefined}>
      {dev && (
        <>
      <div className="line">
        <span>{t('heat.statsOverlay.backend')}</span>
        <b ref={backend} title={engine?.backendFallbackReason ?? undefined}>
          —
        </b>
      </div>
      <div className="line">
        <span>{t('heat.statsOverlay.fps')}</span>
        <b ref={fps}>—</b>
      </div>
      <div className="line">
        <span>{t('heat.statsOverlay.frame')}</span>
        <b ref={frame}>—</b>
      </div>
      <hr />
      <div className="line">
        <span>{t('heat.statsOverlay.rowsInWindow')}</span>
        <b ref={cand}>—</b>
      </div>
      <div className="line">
        <span>{t('heat.statsOverlay.spritesPerFrame')}</span>
        <b ref={splats}>—</b>
      </div>
      <div className="line">
        <span>{t('heat.statsOverlay.budget')}</span>
        <b ref={budget}>—</b>
      </div>
      <div className="line">
        <span>{t('heat.statsOverlay.heatRes')}</span>
        <b ref={heatRes}>—</b>
      </div>
      <div className="line warn" ref={convRow}>
        <span>{t('heat.statsOverlay.coverage')}</span>
        <b ref={conv}>—</b>
      </div>
      <div className="line">
        <span>{t('heat.statsOverlay.cubes')}</span>
        <b ref={cubes}>0</b>
      </div>
        </>
      )}
      <div className="line warn" ref={capped} style={{ display: 'none' }} title={t('heat.statsOverlay.movingCapHint', { max: formatCount(MAX_PLAN_SPRITES) })}>
        <span>{t('heat.statsOverlay.movingCap')}</span>
        <b ref={cappedVal}>—</b>
      </div>
      <div className="line warn" ref={dropped} style={{ display: 'none' }}>
        <span>{t('heat.statsOverlay.notResident')}</span>
        <b ref={droppedVal}>0</b>
      </div>
    </div>
  );
}

function setText(ref: { current: HTMLElement | null }, v: string): void {
  const el = ref.current;
  if (el && el.textContent !== v) el.textContent = v;
}
