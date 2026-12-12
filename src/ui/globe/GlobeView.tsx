import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../i18n';
import { cameraFrame, flight, FOV_Y, orbitBy, panBy, pixelRay, project, viewOf, zoomBy, type CameraFrame, type GlobeCamera } from '../../globe/camera';
import { behindHorizon, ecefToGeodetic, rayEllipsoid, WGS84, type Vec3d } from '../../globe/geodesy';
import { GlobeGl, type HeatSettings } from '../../globe/gl';
import { packPoints } from '../../globe/heat';
import { selectTiles } from '../../globe/lod';
import { DETAIL_ERROR, useGlobeStore } from '../../globe/store';
import { GlobeTiles, workerSource, type Entry } from '../../globe/tiles';
import type { WorldLabel } from '../../world/backdrop';
import type { LevelCredit } from '../../render/level';
import { CREDIT } from '../WorldCredits';
import { formatLatLon, toMgrs } from '../../world/mgrs';

/**
 * The globe tab's view (docs/globe.md): the whole earth, streamed in tiles
 * whose detail follows the camera, the heat of any coordinates on it, names
 * and the sources' credit.
 *
 * Drawn only when something changed (the camera, an arrived tile, a setting),
 * so a still globe costs nothing. Its own WebGL2 canvas over the viewer's;
 * the viewer's renderer is idle meanwhile (it draws only on change too).
 */

/** Built tiles kept, bytes: the least recently drawn go first past this. */
const KEEP_BYTES = 500 * 1024 * 1024;
const MAX_ZOOM = 15;
const MIN_ZOOM = 2;

/** Where the camera was when the tab was left: the globe opens there again. */
let lastCamera: GlobeCamera = { lat: 30, lon: 10, height: 0, range: 18_000_000, heading: 0, tilt: 0 };

/** The last draws' own work and the time between them, ms: the probe reads them (tools/probe-globe.mjs). */
const frameLog = { work: [] as number[], gap: [] as number[] };
(globalThis as Record<string, unknown>).__globeFrames = frameLog;

/** Which names show from how high, metres of eye height; and their order when they crowd. */
const LABEL_BAND: Record<WorldLabel['kind'], { min: number; max: number; rank: number; font: string }> = {
  continent: { min: 4_000_000, max: Infinity, rank: 0, font: '600 15px system-ui, sans-serif' },
  country: { min: 250_000, max: 14_000_000, rank: 1, font: '600 13px system-ui, sans-serif' },
  state: { min: 60_000, max: 2_000_000, rank: 3, font: '11px system-ui, sans-serif' },
  city: { min: 0, max: 2_500_000, rank: 2, font: '600 12px system-ui, sans-serif' },
  town: { min: 0, max: 160_000, rank: 4, font: '11px system-ui, sans-serif' },
  village: { min: 0, max: 25_000, rank: 6, font: '10px system-ui, sans-serif' },
  airfield: { min: 0, max: 90_000, rank: 5, font: 'italic 11px system-ui, sans-serif' },
};
const MAX_LABELS = 60;

function drawLabels(ctx: CanvasRenderingContext2D, f: CameraFrame, tiles: Entry[], eyeHeight: number, dpr: number): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, f.width, f.height);
  const cand: Array<{ l: WorldLabel; x: number; y: number; d: number; rank: number }> = [];
  const p: Vec3d = [0, 0, 0];
  const css = { ...f, width: f.width / dpr, height: f.height / dpr, pixelScale: f.pixelScale / dpr };
  for (const e of tiles) {
    for (const l of e.tile.labels) {
      const band = LABEL_BAND[l.kind];
      if (eyeHeight < band.min || eyeHeight > band.max) continue;
      p[0] = l.x;
      p[1] = l.y;
      p[2] = l.z;
      if (behindHorizon(WGS84, f.eye, p)) continue;
      const s = project(css, p);
      if (!s || s.x < -50 || s.y < -20 || s.x > css.width + 50 || s.y > css.height + 20) continue;
      cand.push({ l, x: s.x, y: s.y, d: s.depth, rank: band.rank });
    }
  }
  cand.sort((a, b) => a.rank - b.rank || a.d - b.d);
  const taken: Array<[number, number, number, number]> = [];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.lineJoin = 'round';
  let n = 0;
  for (const c of cand) {
    if (n >= MAX_LABELS) break;
    const band = LABEL_BAND[c.l.kind];
    ctx.font = band.font;
    const text = c.l.kind === 'country' || c.l.kind === 'continent' ? c.l.text.toUpperCase() : c.l.text;
    const w = ctx.measureText(text).width + 6;
    const box: [number, number, number, number] = [c.x - w / 2, c.y - 16, c.x + w / 2, c.y];
    if (taken.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
    taken.push(box);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(10,14,22,0.85)';
    ctx.strokeText(text, c.x, c.y);
    ctx.fillStyle = c.l.kind === 'country' || c.l.kind === 'continent' ? '#f3ead2' : c.l.kind === 'state' ? '#c9c4b5' : '#ffffff';
    ctx.fillText(text, c.x, c.y);
    n++;
  }
}

export function GlobeView() {
  useLang();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [credits, setCredits] = useState<LevelCredit[]>(['openfreemap']);

  useEffect(() => {
    const canvas = canvasRef.current;
    const labelCanvas = labelRef.current;
    if (!canvas || !labelCanvas) return;
    let gl: GlobeGl;
    try {
      gl = new GlobeGl(canvas);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    const ctx = labelCanvas.getContext('2d');
    gl.makeBase(WGS84);
    const tiles = new GlobeTiles(workerSource());
    let cam: GlobeCamera = { ...lastCamera };
    let dirty = true;
    let frame = 0;
    let raf = 0;
    let lastFrame: CameraFrame | null = null;
    let lastStats: Record<string, number> = {};
    let fly: { from: GlobeCamera; to: GlobeCamera; start: number; ms: number } | null = null;
    let readoutAt = 0;
    let lastDraw = 0;
    tiles.onArrive = () => {
      dirty = true;
    };
    const opts = () => {
      const s = useGlobeStore.getState();
      return { flat: s.look !== 'terrain', buildings: s.look !== 'map', imagery: s.imagery };
    };
    tiles.setOptions(opts());

    // ---- heat: the points packed and handed to the GPU when they change
    let heatPoints: unknown = null;
    const syncHeat = () => {
      const h = useGlobeStore.getState().heat;
      const pts = h?.points ?? null;
      if (pts !== heatPoints) {
        heatPoints = pts;
        gl.setHeat(pts ? packPoints(WGS84, pts) : null);
      }
      dirty = true;
    };
    syncHeat();
    let flySeq = useGlobeStore.getState().fly?.seq ?? 0;
    const unsub = useGlobeStore.subscribe((s, prev) => {
      if (s.heat !== prev.heat) syncHeat();
      if (s.look !== prev.look || s.imagery !== prev.imagery) {
        tiles.setOptions(opts());
        dirty = true;
      }
      if (s.detail !== prev.detail) dirty = true;
      if (s.fly && s.fly.seq !== flySeq) {
        flySeq = s.fly.seq;
        const to = { ...viewOf(s.fly.lat, s.fly.lon, s.fly.range), height: cam.height };
        const d = Math.hypot(to.lat - cam.lat, to.lon - cam.lon);
        fly = { from: { ...cam }, to, start: performance.now(), ms: Math.min(3500, 1200 + d * 25) };
        dirty = true;
      }
    });
    // A pending fly from before the view was there.
    const pendingFly = useGlobeStore.getState().fly;
    if (pendingFly && pendingFly.seq > 0 && lastCamera.range === 18_000_000 && lastCamera.lat === 30) {
      cam = { ...viewOf(pendingFly.lat, pendingFly.lon, pendingFly.range) };
    }

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (fly) {
        const k = Math.min(1, (now - fly.start) / fly.ms);
        cam = flight(WGS84, fly.from, fly.to, k);
        if (k >= 1) fly = null;
        dirty = true;
      }
      // The target sits on the ground: the height there from the tiles, eased so it never jumps.
      const look = useGlobeStore.getState().look;
      const ground = look === 'terrain' ? (tiles.heightAt(cam.lat, cam.lon) ?? cam.height) : 0;
      if (Math.abs(ground - cam.height) > 0.25) {
        cam = { ...cam, height: cam.height + (ground - cam.height) * 0.25 };
        dirty = true;
      }
      if (tiles.arrived.length) dirty = true;
      if (!dirty) return;
      dirty = false;
      const t0 = performance.now();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const ch = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      if (labelCanvas.width !== cw || labelCanvas.height !== ch) {
        labelCanvas.width = cw;
        labelCanvas.height = ch;
      }
      let f = cameraFrame(WGS84, cam, cw, ch, FOV_Y);
      // Never under the ground: the eye is lifted by pulling back.
      const eyeGeo = ecefToGeodetic(WGS84, f.eye[0], f.eye[1], f.eye[2]);
      const under = look === 'terrain' ? (tiles.heightAt(eyeGeo[0], eyeGeo[1]) ?? 0) : 0;
      const clearance = under + 15 - eyeGeo[2];
      if (clearance > 0) {
        cam = { ...cam, range: cam.range + clearance / Math.max(0.2, Math.cos(cam.tilt)) };
        f = cameraFrame(WGS84, cam, cw, ch, FOV_Y, under);
      } else f = cameraFrame(WGS84, cam, cw, ch, FOV_Y, under);
      lastFrame = f;
      const uploads = gl.uploadSome(tiles.arrived, (e) => tiles.adopt(e));
      if (tiles.arrived.length) dirty = true;
      const sel = selectTiles({
        el: WGS84,
        eye: f.eye,
        pixelScale: f.pixelScale / dpr,
        planes: f.planes,
        maxError: DETAIL_ERROR[useGlobeStore.getState().detail],
        maxZoom: MAX_ZOOM,
        minZoom: MIN_ZOOM,
        heights: tiles.heightRange,
      });
      frame++;
      const draw = tiles.update(sel.tiles, frame);
      for (const e of tiles.evictable(KEEP_BYTES, frame)) gl.free(e);
      const hs = useGlobeStore.getState().heat;
      const heat: HeatSettings | null = hs && hs.visible && hs.scale > 0 ? { radius: hs.radius, scale: hs.scale, gain: hs.gain, opacity: hs.opacity } : null;
      const st = gl.draw(f, draw, heat, uploads);
      lastStats = { ...st, selected: sel.tiles.length };
      if (ctx) drawLabels(ctx, f, draw, eyeGeo[2], dpr);
      const spent = performance.now() - t0;
      frameLog.work.push(spent);
      frameLog.gap.push(now - lastDraw);
      if (frameLog.work.length > 4000) {
        frameLog.work.splice(0, 2000);
        frameLog.gap.splice(0, 2000);
      }
      lastDraw = now;
      if (now - readoutAt > 250) {
        readoutAt = now;
        lastCamera = { ...cam };
        useGlobeStore.getState().setReadout({
          lat: cam.lat,
          lon: cam.lon,
          altitude: eyeGeo[2],
          range: cam.range,
          tiles: draw.length,
          pending: tiles.pending,
          downloadedMB: tiles.downloaded / 1048576,
          gpuMB: gl.gpuBytes / 1048576,
        });
        setCredits((c) => (c.join() === tiles.credits.join() || !tiles.credits.length ? c : [...tiles.credits]));
      }
    };
    raf = requestAnimationFrame(loop);

    // ---- input
    const pointers = new Map<number, { x: number; y: number }>();
    let mode: 'pan' | 'orbit' | null = null;
    let pinch = 0;
    const groundAt = (clientX: number, clientY: number) => {
      const f = lastFrame;
      if (!f) return null;
      const r = canvas.getBoundingClientRect();
      const dpr = f.width / Math.max(1, r.width);
      const dir = pixelRay(f, (clientX - r.left) * dpr, (clientY - r.top) * dpr);
      const d = rayEllipsoid(WGS84, f.eye, dir, cam.height);
      if (d === null) return null;
      const g = ecefToGeodetic(WGS84, f.eye[0] + dir[0] * d, f.eye[1] + dir[1] * d, f.eye[2] + dir[2] * d);
      return { lat: g[0], lon: g[1] };
    };
    const pixelScale = () => (lastFrame ? lastFrame.pixelScale / (lastFrame.width / Math.max(1, canvas.clientWidth)) : 800);
    const onDown = (e: PointerEvent) => {
      canvas.focus();
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      fly = null;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = Math.hypot(a.x - b.x, a.y - b.y);
        mode = null;
      } else mode = e.button === 2 || e.button === 1 || e.ctrlKey || e.shiftKey ? 'orbit' : 'pan';
    };
    const onMove = (e: PointerEvent) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch > 0 && d > 0) cam = zoomBy(WGS84, cam, pinch / d);
        pinch = d;
      } else if (mode === 'pan') cam = panBy(WGS84, cam, dx, dy, pixelScale());
      else if (mode === 'orbit') cam = orbitBy(cam, dx * 0.006, -dy * 0.006);
      dirty = true;
    };
    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = 0;
      if (!pointers.size) mode = null;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      fly = null;
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      const factor = Math.exp(Math.max(-1, Math.min(1, dy * 0.0015)));
      cam = zoomBy(WGS84, cam, factor, groundAt(e.clientX, e.clientY));
      dirty = true;
    };
    const onDbl = (e: MouseEvent) => {
      const g = groundAt(e.clientX, e.clientY);
      if (!g) return;
      fly = { from: { ...cam }, to: { ...cam, lat: g.lat, lon: g.lon, range: Math.max(200, cam.range * 0.3) }, start: performance.now(), ms: 900 };
      dirty = true;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      const step = 80;
      let used = true;
      if (k === 'ArrowLeft') cam = panBy(WGS84, cam, step, 0, pixelScale());
      else if (k === 'ArrowRight') cam = panBy(WGS84, cam, -step, 0, pixelScale());
      else if (k === 'ArrowUp') cam = panBy(WGS84, cam, 0, step, pixelScale());
      else if (k === 'ArrowDown') cam = panBy(WGS84, cam, 0, -step, pixelScale());
      else if (k === '+' || k === '=' || k === 'PageUp') cam = zoomBy(WGS84, cam, 0.7);
      else if (k === '-' || k === 'PageDown') cam = zoomBy(WGS84, cam, 1 / 0.7);
      else if (k === 'q' || k === 'Q') cam = orbitBy(cam, -0.15, 0);
      else if (k === 'e' || k === 'E') cam = orbitBy(cam, 0.15, 0);
      else if (k === 'r' || k === 'R') cam = orbitBy(cam, 0, 0.1);
      else if (k === 'f' || k === 'F') cam = orbitBy(cam, 0, -0.1);
      else if (k === 'n' || k === 'N') cam = { ...cam, heading: 0, tilt: 0 };
      else used = false;
      if (used) {
        e.preventDefault();
        e.stopPropagation();
        fly = null;
        dirty = true;
      }
    };
    const noMenu = (e: Event) => e.preventDefault();
    const onResize = () => {
      dirty = true;
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDbl);
    canvas.addEventListener('keydown', onKey);
    canvas.addEventListener('contextmenu', noMenu);
    const ro = new ResizeObserver(onResize);
    ro.observe(canvas);
    (globalThis as Record<string, unknown>).__globeCamera = {
      get: () => ({ ...cam }),
      set: (c: Partial<GlobeCamera>) => {
        cam = { ...cam, ...c };
        fly = null;
        dirty = true;
      },
      idle: () => tiles.pending === 0 && tiles.arrived.length === 0,
      state: () => ({ inFlight: tiles.inFlightKeys(), arrived: tiles.arrived.length, built: tiles.entries.size, errors: tiles.errors, restarts: tiles.restarts, ...lastStats, cam: { ...cam } }),
    };
    return () => {
      lastCamera = { ...cam };
      cancelAnimationFrame(raf);
      unsub();
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDbl);
      canvas.removeEventListener('keydown', onKey);
      canvas.removeEventListener('contextmenu', noMenu);
      for (const e of tiles.entries.values()) gl.free(e);
      tiles.dispose();
      gl.dispose();
      delete (globalThis as Record<string, unknown>).__globeCamera;
    };
  }, []);

  return (
    <div className="globe-view">
      <canvas ref={canvasRef} className="globe-canvas" tabIndex={0} aria-label={t('globe.view.label')} />
      <canvas ref={labelRef} className="globe-labels" aria-hidden="true" />
      {error ? (
        <div className="fatal">
          <strong>{t('globe.view.noWebgl')}</strong>
          <pre>{error}</pre>
        </div>
      ) : (
        <>
          <GlobeReadoutBox />
          <div className="world-credits globe-credits">
            {credits.map((c, i) => (
              <span key={c}>
                {i > 0 && ' · '}
                <a href={CREDIT[c].href} target="_blank" rel="noreferrer">
                  {t(CREDIT[c].key)}
                </a>
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function formatDistance(m: number): string {
  return m >= 10_000 ? `${Math.round(m / 1000).toLocaleString()} km` : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

function GlobeReadoutBox() {
  const r = useGlobeStore((s) => s.readout);
  if (!r) return null;
  const mgrs = toMgrs(r.lat, r.lon, 4);
  return (
    <div className="globe-readout">
      <div>{formatLatLon(r.lat, r.lon)}</div>
      {mgrs && <div>{mgrs}</div>}
      <div>{t('globe.readout.height', { h: formatDistance(Math.max(0, r.altitude)) })}</div>
      {r.pending > 0 && <div className="dim">{t('globe.readout.loading', { n: r.pending })}</div>}
    </div>
  );
}
