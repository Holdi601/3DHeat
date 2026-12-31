/**
 * The marks over the view, on every tab and in every heat mode, with or
 * without a session: pins, freehand and highlighter lines, circles, lines and
 * arrows (docs/marking-tools.md). Drawn as SVG in their own animation frame,
 * redrawn only when the camera, the marks, the time or a line being drawn
 * changed - never through React, never touching the engine's frame - and
 * handed to the native viewport as world segments.
 *
 * A mark on a unit is put back from the unit's frame each time it is drawn
 * (`marks/geometry.ts`, `Engine.unitFrame`): it moves and turns with the
 * unit, forwards, backwards, scrubbed or jumped, on this viewer's own clock -
 * in a session everyone's clock is the one synced clock, so nothing jumps.
 *
 * Input: the engine hands the plain left button to the tool in hand
 * (`Engine.toolInput`); the camera keeps everything else.
 */

import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../i18n';
import { noteLeftOut } from '../../data/notDrawn';
import type { Engine } from '../../render/engine';
import { nativeLabels } from '../../render/native/labels/layer';
import { cancelDraft, currentDraft, draftStroke, hoverMove, pressDown, pressMove, pressUp, toolWantsPress, type Draft, type MarkEnv } from '../../marks/draft';
import { emptyFrame, type UnitFrame, type V3 } from '../../marks/frame';
import { pinPoint, strokeLines, type FrameOf } from '../../marks/geometry';
import { markMatchKey } from '../../marks/match';
import { drawingLine, liveLines, useLiveLines, type LiveLine } from '../../session/markLive';
import { browserKey, isMine, markShown, useMarks, type MarkAnchor, type MarkStroke } from '../../session/marks';
import { cameraSig, pointUnder, sameSig } from '../../session/presence';
import { rankOf, useSessionStore } from '../../session/store';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { useAnimationFrame } from '../EngineContext';

const SVG = 'http://www.w3.org/2000/svg';

/** Marks drawn at most at once in a browser (the nearest on screen; the app draws all), and of them, those with their text. */
const MAX_PINS = '__TAURI_INTERNALS__' in globalThis ? Infinity : 300;
const MAX_LABELS = 40;
/** How near the pointer a mark must be to be erased, px. */
const ERASE_PX = 14;

const css = (c: [number, number, number]) => `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;

/** A unit's frames this frame, asked of the engine once per unit. */
function frameCache(engine: Engine): FrameOf & { clear: () => void } {
  const map = new Map<number, UnitFrame | null>();
  const fn = ((p: number) => {
    if (map.has(p)) return map.get(p)!;
    const fr = emptyFrame();
    const v = engine.unitFrame(p, fr) ? fr : null;
    map.set(p, v);
    return v;
  }) as FrameOf & { clear: () => void };
  fn.clear = () => map.clear();
  return fn;
}

/** The marks' input from the view, for the engine's hold on the left button. */
function viewEnv(engine: Engine, markAt: (x: number, y: number) => string | null, askPin: MarkEnv['askPin']): MarkEnv {
  return {
    ground: (x, y) => pointUnder(engine, x, y),
    surface: (x, y) => engine.pointAt(x, y),
    unitAt: (x, y) => (useStore.getState().dataset?.personId ? engine.figureAt(x, y) : null),
    frame: (p) => {
      const fr = emptyFrame();
      return engine.unitFrame(p, fr) ? fr : null;
    },
    time: () => engine.live.playhead,
    match: markMatchKey,
    author: () => useSessionStore.getState().name || '',
    markAt,
    askPin,
    live: (d, id) => {
      const st = useMarks.getState();
      drawingLine(d ? d.points : null, st.color, id, d ? { shape: d.shape, width: st.width, on: d.on.some((a) => a) ? d.on : undefined } : {});
    },
  };
}

/** The unit's name, for the highlight. */
function unitName(p: number): string {
  return useStore.getState().dataset?.personLabels[p] ?? `#${p}`;
}

export function MarksOverlay({ engine }: { engine: Engine }) {
  useLang();
  const svg = useRef<SVGSVGElement>(null);
  const visible = useMarks((s) => s.visible);
  const tool = useMarks((s) => s.tool);
  const count = useMarks((s) => (s.doc.pins?.length ?? 0) + (s.doc.strokes?.length ?? 0));
  const tab = useRaceStore((s) => s.tab);
  // The lines the others are drawing right now (`markLive.ts`).
  const liveCount = useLiveLines((s) => s.lines.size);
  const last = useRef<{ sig: number[] | null; doc: unknown; draft: number; live: number; t: number; key: string }>({ sig: null, doc: null, draft: -1, live: -1, t: NaN, key: '' });
  const draftRev = useRef(0);
  const els = useRef(new Map<string, SVGElement>());
  /** Each mark's points on screen as last drawn, for the eraser. */
  const screen = useRef(new Map<string, { x: number; y: number }[]>());
  const hover = useRef<{ unit: number | null; x: number; y: number }>({ unit: null, x: 0, y: 0 });
  const [ask, setAsk] = useState<{ x: number; y: number; at: V3; on: MarkAnchor | null } | null>(null);
  const [text, setText] = useState('');
  const role = useSessionStore((s) => s.role);
  const state = useSessionStore((s) => s.state);
  const frames = useRef<ReturnType<typeof frameCache> | null>(null);
  if (!frames.current) frames.current = frameCache(engine);
  const boardTab = tab === 'plan';
  const active = tool !== 'off' && !boardTab;
  const drawing = visible && (count > 0 || active || liveCount > 0);

  const mayErase = (key: string) => state !== 'joined' || isMine(key) || rankOf(role) >= rankOf('elevated');
  const mayEraseRef = useRef(mayErase);
  mayEraseRef.current = mayErase;

  // The ruler is the Measure tool (the engine's own, `render/measure.ts`), on every tab but the board's.
  useEffect(() => {
    engine.measureEnabled = tool === 'measure' && !boardTab;
    engine.invalidate(2);
  }, [engine, tool, boardTab]);

  // Put down: a shape waiting for its second click goes too.
  useEffect(() => {
    if (tool !== 'draw') cancelDraft();
    setAsk(null);
  }, [tool]);

  // The engine's hold on the plain left button, while a tool is in hand.
  useEffect(() => {
    const markAt = (x: number, y: number): string | null => {
      let best: string | null = null;
      let bestD = ERASE_PX;
      const doc = useMarks.getState().doc;
      const mine = new Map<string, string>();
      for (const p of doc.pins) mine.set(p.id, p.key);
      for (const s of doc.strokes) mine.set(s.id, s.key);
      for (const [id, pts] of screen.current) {
        const key = mine.get(id);
        if (key === undefined || !mayEraseRef.current(key)) continue;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          // To the segment, not only its points: a long straight line is erased anywhere along it.
          const b = pts[i + 1] ?? a;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const l2 = dx * dx + dy * dy;
          const k = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
          const d = Math.hypot(a.x + dx * k - x, a.y + dy * k - y);
          if (d < bestD) {
            bestD = d;
            best = id;
          }
        }
      }
      return best;
    };
    const env = viewEnv(engine, markAt, (x, y, at, on) => {
      setAsk({ x, y, at, on });
      setText('');
    });
    const bump = () => {
      draftRev.current++;
      engine.invalidate(1);
    };
    engine.toolInput = {
      wants: () => useRaceStore.getState().tab !== 'plan' && toolWantsPress(),
      down: (x, y) => {
        pressDown(env, x, y);
        bump();
      },
      move: (x, y) => {
        pressMove(env, x, y);
        bump();
      },
      up: (x, y) => {
        pressUp(env, x, y);
        bump();
      },
      cancel: () => {
        cancelDraft(env);
        bump();
      },
    };
    const canvas = engine.canvas;
    const onHover = (e: PointerEvent) => {
      if (!toolWantsPress() || useRaceStore.getState().tab === 'plan' || e.buttons) return;
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      hoverMove(env, x, y);
      const st = useMarks.getState();
      // Which it will be: a unit under the pointer lights up (the mark then goes with it), else nothing does.
      hover.current = { unit: st.tool === 'draw' || st.tool === 'pin' ? env.unitAt(x, y) : null, x, y };
      bump();
    };
    canvas.addEventListener('pointermove', onHover);
    return () => {
      if (engine.toolInput) engine.toolInput = null;
      canvas.removeEventListener('pointermove', onHover);
      cancelDraft(env);
    };
  }, [engine]);

  useAnimationFrame(() => {
    const root = svg.current;
    if (!root) return;
    const st = useMarks.getState();
    const doc = st.doc;
    const sig = cameraSig(engine);
    const live = useLiveLines.getState().n;
    const now = engine.live.playhead;
    const match = markMatchKey();
    const key = `${match}|${st.nearTime}|${st.tool}|${hover.current.unit}`;
    const L = last.current;
    if (sameSig(L.sig, sig) && L.doc === doc && L.draft === draftRev.current && L.live === live && L.t === now && L.key === key) return;
    last.current = { sig, doc, draft: draftRev.current, live, t: now, key };
    const fo = frames.current!;
    fo.clear();
    // Lines on the page, and their segments in the world for the native viewport (`labels/layer.ts`).
    const pathOf = (lines: V3[][], el: SVGElement, id: string | null) => {
      let d = '';
      const world: number[] = [];
      const pts: { x: number; y: number }[] = [];
      for (const line of lines) {
        let pen = false;
        let prev: V3 | null = null;
        for (const q of line) {
          const s = engine.project(q.x, q.y, q.z);
          if (!s) {
            pen = false;
            continue;
          }
          d += `${pen ? 'L' : 'M'}${s.x.toFixed(1)} ${s.y.toFixed(1)}`;
          if (pen && prev) world.push(prev.x, prev.y, prev.z, q.x, q.y, q.z);
          pts.push(s);
          prev = q;
          pen = true;
        }
      }
      nativeLabels.segments(el, world);
      if (id) screen.current.set(id, pts);
      return d;
    };
    const pool = els.current;
    // Drawn into a new layer (hidden and shown again): start over.
    if (pool.size && pool.values().next().value?.parentNode !== root) pool.clear();
    const seen = new Set<string>();
    const el = (id: string, make: () => SVGElement) => {
      let e = pool.get(id);
      if (!e) {
        e = make();
        pool.set(id, e);
        root.appendChild(e);
      }
      seen.add(id);
      return e;
    };
    const strokeEl = (id: string, s: { color: [number, number, number]; width: number; shape?: string }, extra = '') => {
      const p = el(id, () => document.createElementNS(SVG, 'path'));
      const hl = s.shape === 'highlight';
      const cls = `mark-stroke${hl ? ' highlight' : ''}${extra}`;
      if (p.getAttribute('class') !== cls) p.setAttribute('class', cls);
      p.style.stroke = css(s.color);
      // A highlighter is three times as wide and see-through.
      p.style.strokeWidth = String(hl ? s.width * 3 : s.width);
      return p;
    };
    screen.current.clear();
    for (const s of doc.strokes) {
      if (!markShown(s, match, now, st.nearTime)) continue;
      const p = strokeEl(s.id, s);
      p.setAttribute('d', pathOf(strokeLines(s, fo), p, s.id));
    }
    const d = currentDraft();
    if (d) {
      const ds = draftStroke(d, st.color, st.width);
      const p = strokeEl('~draft', ds, ' draft');
      p.setAttribute('d', pathOf(strokeLines(ds, fo), p, null));
    }
    // The others' lines while they draw them, until the finished line is in the document.
    const lines = liveLines((id) => doc.strokes.some((x) => x.id === id));
    lines.forEach((l: LiveLine, i) => {
      const s: MarkStroke = { id: `~live${i}`, points: l.points, color: l.color, width: l.width ?? 3, author: '', key: '', created: 0, shape: l.shape, on: l.on };
      const p = strokeEl(s.id, s, ' draft live');
      p.setAttribute('d', pathOf(strokeLines(s, fo), p, null));
    });
    // Which unit the mark goes with: the one it was started on, else the one under the pointer.
    const lit = d ? d.unit : hover.current.unit;
    if (lit !== null && (st.tool === 'draw' || st.tool === 'pin')) {
      const fr = fo(lit);
      const at = fr ? engine.project(fr.x, fr.y, fr.z) : null;
      if (at) {
        const g = el('~unit', () => {
          const g = document.createElementNS(SVG, 'g');
          g.setAttribute('class', 'mark-unit');
          const c = document.createElementNS(SVG, 'circle');
          c.setAttribute('r', '22');
          const label = document.createElementNS(SVG, 'text');
          label.setAttribute('x', '26');
          label.setAttribute('y', '-18');
          g.append(c, label);
          return g;
        });
        const words = t('marks.onUnit', { name: unitName(lit) });
        const label = g.lastChild as SVGTextElement;
        if (label.textContent !== words) label.textContent = words;
        g.setAttribute('transform', `translate(${at.x.toFixed(1)} ${at.y.toFixed(1)})`);
      }
    }
    // A big room's marks (hundreds): only those on screen are drawn, the nearest MAX_PINS of them, and only the
    // nearest MAX_LABELS carry their text; the rest are the glyph alone. Text is what costs a frame, and a
    // hundred members marking would otherwise cost the host its frame rate.
    const [w, h] = engine.viewSize();
    const cam = engine.cameraPose().position;
    const placed: { pin: (typeof doc.pins)[number]; at: V3; x: number; y: number; d: number }[] = [];
    for (const pin of doc.pins) {
      if (!markShown(pin, match, now, st.nearTime)) continue;
      const wp = pinPoint(pin, fo);
      const at = engine.project(wp.x, wp.y, wp.z);
      if (!at || at.x < -40 || at.y < -40 || at.x > w + 240 || at.y > h + 40) continue;
      placed.push({ pin, at: wp, x: at.x, y: at.y, d: (wp.x - cam.x) ** 2 + (wp.y - cam.y) ** 2 + (wp.z - cam.z) ** 2 });
    }
    if (placed.length > MAX_LABELS) placed.sort((a, b) => a.d - b.d);
    noteLeftOut('marks', Math.max(0, placed.length - MAX_PINS));
    for (const [k, { pin, at, x, y }] of placed.entries()) {
      if (k >= MAX_PINS) break;
      const g = el(pin.id, () => {
        const g = document.createElementNS(SVG, 'g');
        g.setAttribute('class', 'mark-pin');
        g.style.setProperty('--c', css(pin.color));
        const c = document.createElementNS(SVG, 'path');
        c.setAttribute('d', 'M0 0l-6 -12a7 7 0 1 1 12 0z');
        const label = document.createElementNS(SVG, 'text');
        label.setAttribute('x', '10');
        label.setAttribute('y', '-10');
        g.append(c, label);
        return g;
      });
      // As text, never markup: a note is someone else's words.
      const words = k < MAX_LABELS ? pin.text + (pin.author ? ` — ${pin.author}` : '') : '';
      const label = g.lastChild as SVGTextElement;
      if (label.textContent !== words) label.textContent = words;
      g.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
      nativeLabels.anchor(g, at.x, at.y, at.z);
      screen.current.set(pin.id, [{ x, y: y - 6 }]);
    }
    for (const [id, e] of pool) {
      if (!seen.has(id)) {
        e.remove();
        pool.delete(id);
      }
    }
  }, drawing);

  // Nothing left to draw (the last marks erased, here or by someone else) and no tool on: the frame loop stops,
  // so the picture it left is taken down here - else erased marks stay on the screen of everyone not drawing.
  useEffect(() => {
    if (drawing) return;
    for (const e of els.current.values()) e.remove();
    els.current.clear();
    screen.current.clear();
    last.current = { sig: null, doc: null, draft: -1, live: -1, t: NaN, key: '' };
    noteLeftOut('marks', 0);
  }, [drawing]);

  return (
    <>
      {visible && <svg ref={svg} className={`session-marks${active ? ` tool-${tool}` : ''}`} aria-hidden="true" />}
      {ask && (
        <form
          className="session-pin-ask"
          style={{ left: ask.x, top: ask.y }}
          onSubmit={(e) => {
            e.preventDefault();
            const t0 = engine.live.playhead;
            useMarks.getState().addPin(ask.at, text, useSessionStore.getState().name || '', browserKey(), { on: ask.on, match: markMatchKey() || undefined, t: t0 });
            setAsk(null);
            engine.canvas.focus({ preventScroll: true });
          }}
        >
          <input
            autoFocus
            value={text}
            maxLength={200}
            placeholder={t('session.marks.pinText')}
            aria-label={t('session.marks.pinText')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              setAsk(null);
              engine.canvas.focus({ preventScroll: true });
            }}
          />
          <button type="submit" className="primary small">
            {t('session.marks.setPin')}
          </button>
        </form>
      )}
    </>
  );
}

/** The draft, for the keys (Esc drops a shape waiting for its second click). */
export function dropDraft(): boolean {
  return cancelDraft({ live: (d: Draft | null, id: string | null) => drawingLine(d ? d.points : null, useMarks.getState().color, id) });
}
