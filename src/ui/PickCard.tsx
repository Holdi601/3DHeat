import { useEffect, useRef, useState } from 'react';
import { num, t, useLang } from '../i18n';
import { formatPoint, worldToData } from '../render/pose';
import { labelsFrom, labelsWanted } from '../session/videoLabels';
import { geoFrame } from '../world/geoFrame';
import { formatLatLon, toMgrs } from '../world/mgrs';
import { useInspectStore, type PickResult } from '../state/inspectStore';
import { useStore } from '../state/store';
import { useAnimationFrame, useEngine } from './EngineContext';
import { coord, copyText, rowFields } from './inspectFormat';
import { formatLength } from '../render/measure';
import { rulerMetresPerUnit, unitsPerMetreOf } from '../data/worldUnits';
import { useUnits } from '../state/unitsStore';
import { DirectionSpot } from './DirectionSpot';
import { BreakdownButton } from './breakdown/BreakdownPanel';
import { HeatHere } from './heatInspect/HeatHere';
import { PickSummary, rowLine } from './heatInspect/PickSummary';
import { NoteBadge } from './notes/NoteBadge';
import { noteHere } from './notes/actions';
import { heatToAnalysis } from './notes/from';
import { dataKey } from '../notes/anchors';
import { nativeLabels } from '../render/native/labels/layer';
import { watchRect } from '../render/native/watchRect';
import { CloseX } from './shell/wayBack';

/**
 * Eye height for "stand here" on a surface, in metres: standing
 * exactly on the ground puts the camera inside it.
 */
const EYE_HEIGHT = 1.7;

/**
 * What a click on the view found: a data point with every column its row
 * carries, or a spot on the level with the part it belongs to.
 *
 * Stays until it is closed, `Esc` is pressed, or another click answers
 * something else - a card that vanished when the camera moved would be gone
 * exactly when you fly closer to look at what it describes. A ring marks the
 * spot on screen, over the cross drawn in the scene.
 */
export function PickCard() {
  const engine = useEngine();
  const pick = useInspectStore((s) => s.pick);
  const convention = useInspectStore((s) => s.yawConvention);
  const axes = useStore((s) => s.dataset?.axes ?? null);
  const dataset = useStore((s) => s.dataset);
  const mode = useStore((s) => s.mode);
  useLang();
  useUnits();
  const ring = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);

  const marked = !!engine && !!pick?.point;
  /** Where the column the ring sits in starts on the canvas: read as it may change, never in the frame. */
  const column = useRef({ x: 0, y: 0 });
  useEffect(() => {
    const hud = marked ? ring.current?.parentElement : null;
    if (!hud) return;
    const read = () => {
      column.current = { x: hud.offsetLeft, y: hud.offsetTop };
    };
    read();
    return watchRect(hud, read);
  }, [marked, pick?.kind]);

  // The ring follows the point as the camera moves, without React.
  useAnimationFrame(() => {
    const el = ring.current;
    if (!el || !engine) return;
    const p = useInspectStore.getState().pick?.point;
    const at = p ? engine.project(p.x, p.y, p.z) : null;
    if (labelsWanted()) labelsFrom('pick', p ? [{ p: [p.x, p.y, p.z], t: '', g: 'video-pick', k: 'pick-ring', dx: -9, dy: -9 }] : []);
    if (!at) {
      if (el.style.display !== 'none') el.style.display = 'none';
      return;
    }
    el.style.display = '';
    // Canvas pixels, less where the column it sits in starts on the canvas.
    el.style.transform = `translate(${at.x - column.current.x - 9}px, ${at.y - column.current.y - 9}px)`;
    if (p) nativeLabels.anchor(el, p.x, p.y, p.z);
  }, marked);

  if (!pick) return null;
  const close = () => engine?.inspector.clear();

  if (pick.kind === 'pending') {
    return (
      <div className="pick-card">
        <div className="pick-head">
          <b>{t('heat.inspect.working')}</b>
          <CloseX way="pick" beside title={t('heat.inspect.closeTitle')} onClose={close} />
        </div>
        <div className="hint">
          {pick.progress === null || pick.progress === undefined
            ? t('heat.inspect.scanning')
            : t('heat.inspect.indexing', { percent: num((pick.progress ?? 0) * 100, 0) })}
        </div>
      </div>
    );
  }

  const point = pick.point;
  const fields = pick.kind === 'data' && pick.dataset && pick.row !== undefined ? rowFields(pick.dataset, pick.row, convention) : [];
  const local = point ? worldToData(point, axes) : null;
  // On a recording placed on the earth: where the point is in latitude and longitude, and in MGRS.
  const frame = dataset ? geoFrame(dataset) : null;
  const place = frame && point ? frame.latLon(point.x, point.y, point.z) : null;

  const copy = () => {
    const lines: string[] = [];
    if (pick.kind === 'data') for (const f of fields) lines.push(`${f.label}: ${f.copy}`);
    else if (pick.surface?.part) lines.push(`part: ${pick.surface.part}`);
    if (local) lines.push(formatPoint(local, 3));
    if (place) lines.push(formatLatLon(place[0], place[1]), toMgrs(place[0], place[1]));
    void copyText(lines.join('\n')).then((ok) => {
      setCopied(ok);
      if (ok) setTimeout(() => setCopied(false), 1200);
    });
  };

  const lookAt = () => {
    if (engine && point) engine.jumpTo(point, 'look');
  };
  const standHere = () => {
    if (!engine || !point) return;
    if (pick.kind === 'data') engine.jumpTo(point, 'stand', pick.look ?? null);
    else engine.jumpTo({ ...point, y: point.y + EYE_HEIGHT * (dataset ? unitsPerMetreOf(dataset) : 1) }, 'stand');
  };

  return (
    <>
      <div className="pick-ring" ref={ring} />
      <div className="pick-card">
        <div className="pick-head">
          <b>{pick.kind === 'data' ? t('heat.inspect.dataPoint') : t('heat.inspect.surface')}</b>
          <CloseX way="pick" beside title={t('heat.inspect.closeTitle')} onClose={close} />
        </div>
        <div className="pick-fields">
          {/* The summary first: how hot, what the place is made of, the row in a line; every column after. */}
          <HeatHere pick={pick} />
          {pick.kind === 'data' && <PickSummary pick={pick} />}
          {pick.kind === 'data' && pick.dataset && pick.row !== undefined && (
            <div className="line pick-row-line" data-testid="pick-row-line">
              <span>{t('heat.inspect.summary.row')}</span>
              <b>{rowLine(pick.dataset, pick.row) || '—'}</b>
            </div>
          )}
          {pick.kind === 'surface' && pick.surface && <SurfaceLines pick={pick} />}
          {pick.kind === 'data' && (
            <details className="pick-all" data-testid="pick-all-columns">
              <summary>{t('heat.inspect.summary.allColumns', { n: fields.length })}</summary>
              {fields.map((f, i) => (
                <div className="line" key={`${f.label}-${i}`}>
                  <span>{f.label}</span>
                  <b title={f.value}>{f.value}</b>
                </div>
              ))}
            </details>
          )}
          {pick.kind === 'surface' && local && (
            <>
              <div className="line">
                <span>x</span>
                <b>{coord(local.x)}</b>
              </div>
              <div className="line">
                <span>y</span>
                <b>{coord(local.y)}</b>
              </div>
              <div className="line">
                <span>z</span>
                <b>{coord(local.z)}</b>
              </div>
            </>
          )}
          {place && (
            <>
              <div className="line">
                <span>{t('heat.inspect.latLon')}</span>
                <b>{formatLatLon(place[0], place[1])}</b>
              </div>
              <div className="line">
                <span>MGRS</span>
                <b>{toMgrs(place[0], place[1]) || '—'}</b>
              </div>
            </>
          )}
          <div className="line">
            <span>{t('heat.inspect.distance')}</span>
            <b>{formatLength(pick.distance * rulerMetresPerUnit(dataset))}</b>
          </div>
        </div>
        <DirectionSpot />
        <div className="pick-actions">
          <button onClick={copy} title={t('heat.inspect.copyPickTitle')}>
            {copied ? t('heat.inspect.copied') : t('heat.inspect.copy')}
          </button>
          <button onClick={lookAt} title={t('heat.inspect.lookAtTitle')}>
            {t('heat.inspect.lookAt')}
          </button>
          <button
            onClick={standHere}
            title={
              pick.kind === 'data'
                ? pick.look
                  ? t('heat.inspect.standRowLookTitle')
                  : t('heat.inspect.standRowTitle')
                : t('heat.inspect.standSurfaceTitle', { height: num(EYE_HEIGHT, 1) })
            }
          >
            {t('heat.inspect.standHere')}
          </button>
          {pick.point && <BreakdownButton region="pick" label={t('breakdown.here')} />}
          {engine && pick.point && (
            <button onClick={() => void noteHere(engine)} title={t('notes.noteOnPickTitle')}>
              {t('notes.noteShort')}
            </button>
          )}
          {engine && pick.point && dataset && mode !== 'team' && (
            <button onClick={() => void heatToAnalysis(engine)} title={t('notes.toAnalysisTitle')}>
              {t('notes.toAnalysis')}
            </button>
          )}
          {pick.kind === 'data' && pick.dataset && pick.row !== undefined && <NoteBadge anchor={`row:${dataKey(pick.dataset)}:${pick.row}`} />}
        </div>
      </div>
    </>
  );
}

function SurfaceLines({ pick }: { pick: PickResult }) {
  const s = pick.surface!;
  const cls =
    s.cls === 'ground'
      ? t('heat.inspect.class.ground')
      : s.cls === 'structure'
        ? t('heat.inspect.class.structure')
        : s.cls === 'water'
          ? t('heat.inspect.class.water')
          : t('heat.inspect.class.map');
  return (
    <>
      <div className="line">
        <span>{t('heat.inspect.part')}</span>
        <b title={s.approximate ? t('heat.inspect.approximateTitle') : (s.part ?? undefined)}>
          {s.part ? (s.approximate ? t('heat.inspect.approximate', { part: s.part }) : s.part) : t('heat.inspect.unnamed')}
        </b>
      </div>
      <div className="line">
        <span>{t('heat.inspect.kind')}</span>
        <b>{cls}</b>
      </div>
      {s.nav && (
        // The nav part's own name as the label: it says what is being answered.
        <div className="line">
          <span>{s.nav.part}</span>
          <b>{s.nav.walkable ? '✓' : '—'}</b>
        </div>
      )}
    </>
  );
}
