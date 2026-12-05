import { useRef, useState } from 'react';
import { useStore } from '../state/store';
import { useRaceStore } from '../state/raceStore';
import { lengthText } from '../state/unitsStore';
import { unitsPerMetre } from './replay/replayData';
import { useAnimationFrame, useEngine } from './EngineContext';
import type { Engine } from '../render/engine';
import { cutOutline } from './cutOutline';
import { Rich } from './controls';
import { t, useLang } from '../i18n';
import { nativeLabels } from '../render/native/labels/layer';

/**
 * Says so while the view is a parallel projection, with the way back.
 *
 * "Look straight down", the isometric and the elevation presets all switch to
 * a parallel projection, as those views mean nothing in perspective. The switch
 * was silent: the wheel turned into a zoom, distances stopped shrinking, the
 * fly-speed readout vanished, and the projection stayed on across tabs with
 * nothing on screen to say why. The badge sits where that readout was, bottom
 * right, and its button returns to the 3D view (and the perspective pose the
 * view left).
 *
 * It also holds the cut (`FlyCamera.cut`): a parallel view shows no depth, so
 * what stands in front hides what is behind it for good, however far the
 * camera flies. The cut takes the front of the scene away down to a depth, and
 * with a slice only that much behind it is left. While a cut is on the badge
 * says how deep, and an outline on the view shows where the cut passes
 * through the scene's box.
 */
export function ProjectionBadge() {
  useLang();
  const engine = useEngine();
  const parallel = useStore((s) => s.camera.projection === 'orthographic');
  // The turntable has a scene of its own; the race analysis is cut on its laps' track.
  const vehicle = useRaceStore((s) => s.tab === 'vehicle');
  const [open, setOpen] = useState(false);
  const cut = useLiveCut(engine, parallel && !vehicle);
  if (!parallel || vehicle) return null;
  const on = cut.on;
  return (
    <>
      {on && engine && <CutOutline engine={engine} />}
      {open && engine && <CutPanel cut={cut} onClose={() => setOpen(false)} />}
      <div className="projection-badge" role="status" data-testid="projection-badge">
        <span title={t('shell.projection.parallelTitle')}>{t('shell.projection.parallel')}</span>
        <button
          type="button"
          className={on ? 'cut-on' : undefined}
          aria-expanded={open}
          title={t('shell.cut.buttonTitle')}
          data-testid="cut-button"
          onClick={() => setOpen((o) => !o)}
        >
          {on ? t('shell.cut.onShort', { depth: lengthOf(cut.depth) }) : t('shell.cut.button')}
        </button>
        <button type="button" onClick={() => engine?.setProjection('perspective')}>
          {t('shell.projection.back')}
        </button>
      </div>
    </>
  );
}

interface LiveCut {
  on: boolean;
  depth: number;
  slab: number;
  viewDepth: number;
}

const NO_CUT: LiveCut = { on: false, depth: 0, slab: 0, viewDepth: 0 };

/**
 * The cut as the camera has it, read each frame: its depth is counted from
 * the front of what is in view, which moves as the view pans and zooms
 * while the cut stays where it is in the world. Re-rendered only when it
 * changes by more than a little.
 */
function useLiveCut(engine: Engine | null, enabled: boolean): LiveCut {
  const [cut, setCut] = useState<LiveCut>(NO_CUT);
  const last = useRef<LiveCut>(NO_CUT);
  useAnimationFrame(() => {
    const c = engine?.cutState() ?? NO_CUT;
    const was = last.current;
    const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.05, Math.abs(b) * 0.005);
    if (c.on === was.on && near(c.depth, was.depth) && near(c.slab, was.slab) && near(c.viewDepth, was.viewDepth)) return;
    last.current = c;
    setCut(c);
  }, enabled);
  return enabled ? cut : NO_CUT;
}

/** World units as a length in the viewer's units. */
function lengthOf(units: number): string {
  const d = useStore.getState().dataset;
  const per = d ? unitsPerMetre(d) : 1;
  return lengthText(units / (per > 0 ? per : 1));
}

/** The cut's two sliders: how deep, and how thick a slice is left. */
function CutPanel({ cut, onClose }: { cut: LiveCut; onClose: () => void }) {
  useLang();
  const set = (p: Partial<{ depth: number; slab: number }>) => {
    const next = { depth: cut.on ? Math.max(cut.depth, 1e-6) : 0, slab: cut.slab, ...p };
    useStore.getState().patchCamera({ cut: next });
  };
  const max = cut.viewDepth > 0 ? cut.viewDepth : 1;
  const step = max / 500;
  return (
    <div className="cut-panel" role="group" aria-label={t('shell.cut.title')} data-testid="cut-panel">
      <div className="cut-head">
        <strong>{t('shell.cut.title')}</strong>
        <button type="button" className="ghost" onClick={onClose} aria-label={t('shell.close')}>
          ×
        </button>
      </div>
      <label className="cut-row">
        <span>{t('shell.cut.depth')}</span>
        <input
          type="range"
          min={0}
          max={max}
          step={step}
          value={Math.min(cut.depth, max)}
          data-testid="cut-depth"
          onChange={(e) => set({ depth: Number(e.target.value) })}
        />
        <output>{cut.on && cut.depth > 0 ? lengthOf(cut.depth) : t('shell.cut.none')}</output>
      </label>
      <label className="cut-row">
        <span>{t('shell.cut.slab')}</span>
        <input
          type="range"
          min={0}
          max={max}
          step={step}
          value={Math.min(cut.slab, max)}
          data-testid="cut-slab"
          onChange={(e) => set({ slab: Number(e.target.value) })}
        />
        <output>{cut.slab > 0 ? lengthOf(cut.slab) : t('shell.cut.allBehind')}</output>
      </label>
      <div className="hint">
        <Rich text={t('shell.cut.hint')} />
      </div>
      <div className="cut-actions">
        <button type="button" disabled={!cut.on} onClick={() => useStore.getState().patchCamera({ cut: { depth: 0, slab: 0 } })}>
          {t('shell.cut.reset')}
        </button>
      </div>
    </div>
  );
}

/**
 * Where the cut passes through the scene: the outline of the cut plane
 * inside the scene's box, a thin dashed line over the view (and the slice's
 * back plane, fainter). A parallel view looks square onto the plane, so the
 * plane itself cannot be drawn; its edge on the box shows where it is.
 */
function CutOutline({ engine }: { engine: Engine }) {
  const near = useRef<SVGPolygonElement>(null);
  const far = useRef<SVGPolygonElement>(null);
  useAnimationFrame(() => {
    const o = cutOutline(engine);
    const put = (el: SVGPolygonElement | null, pts: [number, number][] | null) => {
      if (!el) return;
      const text = pts ? pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ') : '';
      if (el.getAttribute('points') !== text) el.setAttribute('points', text);
    };
    put(near.current, o?.near ?? null);
    put(far.current, o?.far ?? null);
    // Drawn by the native viewport where it draws the world (`labels/layer.ts`): the polygon's edges.
    const ring = (pts: readonly (readonly number[])[] | undefined) => (pts && pts.length > 2 ? pts.flatMap((q, i) => [...q, ...pts[(i + 1) % pts.length]]) : []);
    if (near.current) nativeLabels.segments(near.current, o?.near ? ring(o.nearWorld) : []);
    if (far.current) nativeLabels.segments(far.current, o?.far ? ring(o.farWorld) : []);
  });
  return (
    <svg className="cut-outline" aria-hidden="true" data-testid="cut-outline">
      <polygon ref={near} className="cut-near" />
      <polygon ref={far} className="cut-far" />
    </svg>
  );
}
