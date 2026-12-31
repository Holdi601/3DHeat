import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../i18n';
import { useSizeText } from './GlobeData';
import { cameraFrame, effectiveTilt, flight, FOV_Y, maxTilt, MIN_RANGE, orbitBy, panBy, pixelRay, project, viewOf, withTilt, zoomBy, type CameraFrame, type GlobeCamera } from '../../globe/camera';
import { flyToPoints } from '../../globe/heatActions';
import { storyAt, storySeconds, type StoryMoment } from '../../globe/story';
import { FollowView, isRig } from '../../globe/followView';
import { MapPointers } from '../../globe/mapPointers';
import { useGlobePins, type GlobePin } from '../../globe/pins';
import { globeView, type GlobePointer } from '../../globe/viewShare';
import { useReplayStore, type FollowMode } from '../../state/replayStore';
import { drawStory } from '../../globe/storyPicture';
import { useStory } from '../../globe/storyStore';
import { storyWords } from './storyWords';
import { endDrawing, flyToBox, loadGlobeFiles, setBand } from '../../globe/layerActions';
import { GlobeLayers } from '../../globe/layers';
import { useGlobeLayers, type LayerState } from '../../globe/layerStore';
import { heldStep, HELD_CODES, keyAction, LIFT_KEYS, tiltForLook, viewKey } from '../../globe/input';
import { behindHorizon, ecefToGeodetic, geodeticToEcef, rayEllipsoid, WGS84, type Vec3d } from '../../globe/geodesy';
import type { RaisedTops } from '../../globe/raisedTops';
import { GlobeGl, type HeatSettings } from '../../globe/gl';
import { packPoints } from '../../globe/heat';
import { isGlobeFile } from '../../globe/recordingDrop';
import { firstLook, playUnits, unitsShown, useGlobeUnits } from '../../globe/unitsStore';
import type { UnitLabel } from '../../globe/unitsLayer';
import { selectTiles } from '../../globe/lod';
import { DETAIL_ERROR, useGlobeStore } from '../../globe/store';
import { GlobeTiles, workerSource, type Entry } from '../../globe/tiles';
import type { WorldLabel } from '../../world/backdrop';
import type { LevelCredit } from '../../render/level';
import { CREDIT } from '../WorldCredits';
import { formatLatLon, toMgrs } from '../../world/mgrs';
import { useBar } from '../../volumes/signs/bar';
import { GlobeOverlay } from './GlobeOverlay';
import { GlobeTiltControl } from './GlobeTiltControl';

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
const START_CAMERA: GlobeCamera = { lat: 30, lon: 10, height: 0, range: 18_000_000, heading: 0, tilt: 0 };
let lastCamera: GlobeCamera = START_CAMERA;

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

/** How wide a text is, px; measured once: the same names are asked for every frame. Sets the context's font. */
const widths = new Map<string, Map<string, number>>();
function widthOf(ctx: CanvasRenderingContext2D, font: string, text: string): number {
  ctx.font = font;
  let of = widths.get(font);
  if (!of) widths.set(font, (of = new Map()));
  let w = of.get(text);
  if (w === undefined) {
    if (of.size > 5000) of.clear();
    of.set(text, (w = ctx.measureText(text).width));
  }
  return w;
}

function drawLabels(ctx: CanvasRenderingContext2D, f: CameraFrame, tiles: Entry[], eyeHeight: number, dpr: number, boxes: ReadonlyArray<[number, number, number, number]>, tops: RaisedTops | null): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, f.width, f.height);
  const cand: Array<{ l: WorldLabel; x: number; y: number; d: number; rank: number; at: Vec3d | null }> = [];
  const p: Vec3d = [0, 0, 0];
  const css = { ...f, width: f.width / dpr, height: f.height / dpr, pixelScale: f.pixelScale / dpr };
  for (const e of tiles) {
    for (const l of e.tile.labels) {
      const band = LABEL_BAND[l.kind];
      if (eyeHeight < band.min || eyeHeight > band.max) continue;
      p[0] = l.x;
      p[1] = l.y;
      p[2] = l.z;
      // On a raised country the name stands on top of it.
      if (tops) {
        const g = ecefToGeodetic(WGS84, l.x, l.y, l.z);
        const h = l.kind === 'continent' ? 0 : tops.under(g[0], g[1]);
        if (h > g[2]) geodeticToEcef(WGS84, g[0], g[1], h, p);
      }
      if (behindHorizon(WGS84, f.eye, p)) continue;
      const s = project(css, p);
      if (!s || s.x < -50 || s.y < -20 || s.x > css.width + 50 || s.y > css.height + 20) continue;
      cand.push({ l, x: s.x, y: s.y, d: s.depth, rank: band.rank, at: tops ? [p[0], p[1], p[2]] : null });
    }
  }
  cand.sort((a, b) => a.rank - b.rank || a.d - b.d);
  // What stands over the map (total, legend, bars) is taken from the start: no name half under a box.
  const taken: Array<[number, number, number, number]> = [...boxes];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.lineJoin = 'round';
  let n = 0;
  for (const c of cand) {
    if (n >= MAX_LABELS) break;
    const band = LABEL_BAND[c.l.kind];
    const text = c.l.kind === 'country' || c.l.kind === 'continent' ? c.l.text.toUpperCase() : c.l.text;
    const w = widthOf(ctx, band.font, text) + 6;
    const box: [number, number, number, number] = [c.x - w / 2, c.y - 16, c.x + w / 2, c.y];
    if (taken.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
    if (c.at && c.l.kind !== 'continent' && tops!.hides(f.eye, c.at)) continue;
    taken.push(box);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(10,14,22,0.85)';
    ctx.strokeText(text, c.x, c.y);
    ctx.fillStyle = c.l.kind === 'country' || c.l.kind === 'continent' ? '#f3ead2' : c.l.kind === 'state' ? '#c9c4b5' : '#ffffff';
    ctx.fillText(text, c.x, c.y);
    n++;
  }
}

const labelFont = (strong: boolean) => `${strong ? 700 : 600} ${strong ? 13 : 11}px system-ui, sans-serif`;

/** The units' names, over the places' names (which kept clear of them). */
function drawUnitLabels(ctx: CanvasRenderingContext2D, labels: UnitLabel[]): void {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.lineJoin = 'round';
  for (const l of labels) {
    ctx.font = labelFont(l.strong);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(6,9,15,0.9)';
    ctx.strokeText(l.text, l.x, l.y);
    ctx.fillStyle = l.colour;
    ctx.fillText(l.text, l.x, l.y);
  }
}

/** The others' pointers: a dot where each points, and whose it is. */
function drawPointers(ctx: CanvasRenderingContext2D, f: CameraFrame, dpr: number, others: GlobePointer[]): void {
  const p: Vec3d = [0, 0, 0];
  for (const o of others) {
    geodeticToEcef(WGS84, o.lat, o.lon, o.height, p);
    const s = behindHorizon(WGS84, f.eye, p) ? null : project(f, p);
    if (!s) continue;
    const x = s.x / dpr;
    const y = s.y / dpr;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, 2 * Math.PI);
    ctx.fillStyle = o.colour;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = labelFont(false);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(6,9,15,0.9)';
    ctx.strokeText(o.name, x + 9, y);
    ctx.fillStyle = o.colour;
    ctx.fillText(o.name, x + 9, y);
  }
}

/** The places marked: a pin whose tip stands on the ground, and its words. */
function drawPins(ctx: CanvasRenderingContext2D, f: CameraFrame, dpr: number, pins: GlobePin[], ground: (lat: number, lon: number) => number): void {
  const p: Vec3d = [0, 0, 0];
  for (const o of pins) {
    geodeticToEcef(WGS84, o.lat, o.lon, ground(o.lat, o.lon), p);
    const s = behindHorizon(WGS84, f.eye, p) ? null : project(f, p);
    if (!s) continue;
    const x = s.x / dpr;
    const y = s.y / dpr;
    if (x < -300 || y < -20 || x > f.width / dpr + 20 || y > f.height / dpr + 40) continue;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - 5, y - 11);
    ctx.arc(x, y - 14, 6, Math.PI * 0.85, Math.PI * 0.15);
    ctx.closePath();
    ctx.fillStyle = `rgb(${o.color.map((c) => Math.round(c * 255)).join()})`;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(6,9,15,0.9)';
    ctx.stroke();
    if (!o.text) continue;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = labelFont(true);
    ctx.lineWidth = 3;
    ctx.strokeText(o.text, x + 10, y - 14);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(o.text, x + 10, y - 14);
  }
}

/** How long the view takes to come to a unit it goes along with, ms. */
const FOLLOW_MS = 1100;
/** From how far a unit is watched first, metres. */
const FOLLOW_RANGE = 220;

/** Every source of what is on the map, in words, for a picture that leaves the app. */
function creditTexts(of: LevelCredit[], s: LayerState): string[] {
  const out = of.map((c) => t(CREDIT[c].key));
  if ((s.countries.show || s.picked.length || s.values) && s.countries.set !== 'file') out.push(t('globe.countries.credit'));
  if (s.data?.credit) out.push(s.data.credit.text);
  return out;
}

export function GlobeView() {
  useLang();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);
  const inStory = useStory((x) => x.at !== null);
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
    const layers = new GlobeLayers(gl.gl, () => {
      dirty = true;
    });
    gl.makeBase(WGS84);
    const tiles = new GlobeTiles(workerSource());
    // The first time, the view starts tilted as the look asks: straight down from space, tipping into 3D on the way down.
    let cam: GlobeCamera = lastCamera === START_CAMERA ? withTilt({ ...lastCamera }, tiltForLook(useGlobeStore.getState().look)) : { ...lastCamera };
    let dirty = true;
    let frame = 0;
    let raf = 0;
    let lastFrame: CameraFrame | null = null;
    let lastStats: Record<string, number> = {};
    /** The pointer over the view with no button held, client pixels: what is under it is read out. */
    let point: { x: number; y: number } | null = null;
    let pointed = false;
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
    let heatKept: Float32Array | null = null;
    const syncHeat = () => {
      const h = useGlobeStore.getState().heat;
      const pts = h?.points ?? null;
      if (pts !== heatPoints) {
        heatPoints = pts;
        gl.setHeat(pts ? packPoints(WGS84, pts) : null);
        heatKept = null;
      }
      if ((h?.kept ?? null) !== heatKept) {
        heatKept = h?.kept ?? null;
        gl.setHeatWeights(heatKept);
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
      if (s.viewRequest && s.viewRequest !== prev.viewRequest) {
        const r = s.viewRequest;
        byHand();
        if (r.tilt !== undefined) cam = withTilt(cam, (r.tilt * Math.PI) / 180);
        if (r.heading !== undefined) cam = { ...cam, heading: ((((r.heading * Math.PI) / 180) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) };
        if (fly) fly = { ...fly, to: { ...fly.to, tilt: cam.tilt, heading: cam.heading } };
        dirty = true;
      }
      if (s.fly && s.fly.seq !== flySeq) {
        flySeq = s.fly.seq;
        byHand();
        // The way the view is tilted stays: a place gone to is seen as the view was, straight down only if it was.
        const to = { ...viewOf(s.fly.lat, s.fly.lon, s.fly.range, cam.tilt), height: cam.height };
        const d = Math.hypot(to.lat - cam.lat, to.lon - cam.lon);
        letGo();
        to.height = cam.height;
        fly = { from: { ...cam }, to, start: performance.now(), ms: Math.min(3500, 1200 + d * 25) };
        dirty = true;
      }
    });
    // A pending fly from before the view was there.
    const pendingFly = useGlobeStore.getState().fly;
    if (pendingFly && pendingFly.seq > 0 && lastCamera.range === 18_000_000 && lastCamera.lat === 30) {
      cam = { ...viewOf(pendingFly.lat, pendingFly.lon, pendingFly.range, cam.tilt) };
    }

    const view = new FollowView();
    /** The frame of a view that places the eye itself, made for this drawing. */
    let rigged: ((w: number, h: number) => CameraFrame) | null = null;
    /** The view as it was when it began to go along with a unit, and since when; null: it does not. */
    let along: { from: GlobeCamera; start: number } | null = null;
    /** The ground at the view's middle, metres. */
    const groundHere = () => (useGlobeStore.getState().look === 'terrain' ? (tiles.heightAt(cam.lat, cam.lon) ?? 0) : 0);
    /** Stops going along with a unit: the view stays as it is, and looks at the ground behind the unit again. */
    const letGo = () => {
      if (!along) return;
      along = null;
      view.release();
      if (useGlobeUnits.getState().follow) useGlobeUnits.getState().set({ follow: false });
      const f = cameraFrame(WGS84, cam, 100, 100, FOV_Y);
      const ground = groundHere();
      const d = rayEllipsoid(WGS84, f.eye, f.forward, ground);
      if (d === null || d > cam.range + 60_000) {
        cam = { ...cam, height: ground, range: cam.range + Math.max(0, cam.height - ground) };
        return;
      }
      const g = ecefToGeodetic(WGS84, f.eye[0] + f.forward[0] * d, f.eye[1] + f.forward[1] * d, f.eye[2] + f.forward[2] * d);
      cam = { ...cam, lat: g[0], lon: g[1], height: ground, range: Math.max(MIN_RANGE, d) };
    };

    let viewMode: FollowMode = useReplayStore.getState().followMode;
    let viewTarget: number | null = null;
    let swingUntil = 0;
    let lastFollow = 0;
    /** The other members' pointers, and where the last picture had them. */
    let others: GlobePointer[] = [];
    let othersAt = '';
    const byHand = () => {
      globeView.handAt = performance.now();
    };
    /** The camera of the last frame drawn. */
    let drawnCam: GlobeCamera | null = null;
    let heldAt = 0;
    /** The story's moment shown, and the picture's size while it is written to a video. */
    let shown: StoryMoment | null = null;
    let shownLook: unknown = null;
    let storyAtTime = -1;
    let filming: { width: number; height: number } | null = null;
    let lastNow = 0;
    /** Moves the story's clock on and puts the map as the story has it. */
    const follow = (now: number) => {
      const st = useStory.getState();
      if (st.at === null) {
        if (shown) dirty = true;
        shown = null;
        shownLook = null;
        storyAtTime = -1;
        return;
      }
      let at = st.at;
      if (st.playing && !filming && storyAtTime >= 0) {
        const end = storySeconds(st.story);
        at = Math.min(end, at + Math.min(0.1, (now - lastNow) / 1000));
        st.set({ at, playing: at < end });
      }
      if (at === storyAtTime && !st.playing) return;
      storyAtTime = at;
      shown = storyAt(st.story, at);
      if (!shown) return;
      cam = { ...shown.camera, height: cam.height };
      fly = null;
      dirty = true;
      if (shown.look !== shownLook) {
        shownLook = shown.look;
        const { mode } = shown.look;
        useGlobeLayers.getState().set(shown.look);
        if (useGlobeStore.getState().heat && useGlobeStore.getState().heat!.visible !== (mode === 'spots')) useGlobeStore.getState().patchHeat({ visible: mode === 'spots' });
      }
    };
    /** The boxes over the map, CSS pixels of the view; looked at four times a second, not in every frame. */
    let boxes: Array<[number, number, number, number]> = [];
    let boxesAt = 0;
    const lookAtBoxes = () => {
      const at = canvas.getBoundingClientRect();
      const now = [...(canvas.parentElement?.querySelectorAll('.globe-total, .globe-legend, .globe-bar, .globe-readout, .globe-tilt, .globe-play, .globe-credits') ?? [])].map((e): [number, number, number, number] => {
        const r = e.getBoundingClientRect();
        return [r.left - at.left, r.top - at.top, r.right - at.left, r.bottom - at.top];
      });
      if (now.length === boxes.length && now.every((b, i) => b.every((x, k) => Math.abs(x - boxes[i][k]) < 1))) return;
      boxes = now;
      dirty = true;
    };
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - boxesAt > 250) {
        boxesAt = now;
        lookAtBoxes();
      }
      follow(now);
      lastNow = now;
      // Held keys move the camera every frame by the time passed (input.ts), not by the key repeat.
      if (held.size) {
        const dt = heldAt ? Math.min(0.1, (now - heldAt) / 1000) : 1 / 60;
        heldAt = now;
        // Moving the map away leaves the unit; turning, tilting and zooming stay with it.
        if (along && !shiftHeld && [...held].some((k) => !LIFT_KEYS.has(k))) letGo();
        const before = cam;
        cam = heldStep(WGS84, cam, held, shiftHeld, dt, canvas.clientHeight || 600, pixelScale());
        if (cam !== before) {
          fly = null;
          dirty = true;
          byHand();
        }
      } else heldAt = 0;
      if (fly) {
        const k = Math.min(1, (now - fly.start) / fly.ms);
        cam = flight(WGS84, fly.from, fly.to, k);
        if (k >= 1) fly = null;
        dirty = true;
      }
      // The target sits on the ground: the height there from the tiles, eased so it never jumps.
      const look = useGlobeStore.getState().look;
      const ground = look === 'terrain' ? (tiles.heightAt(cam.lat, cam.lon) ?? cam.height) : 0;
      const with_ = shown ? null : layers.units.followed(now);
      const lead = shown || filming || globeView.handAt > globeView.leadSince ? null : (globeView.lead?.(now) ?? null);
      if (lead) fly = null;
      const wasRigged = rigged !== null;
      rigged = null;
      if (with_) {
        const p = with_.unit.at;
        const unit = ecefToGeodetic(WGS84, p[0], p[1], p[2]);
        const { followMode, viewReset } = useReplayStore.getState();
        const { target } = useGlobeUnits.getState();
        if (followMode !== viewMode || target !== viewTarget) {
          if (followMode !== viewMode) view.release();
          viewMode = followMode;
          viewTarget = target;
          // It swings over for a moment, also while nothing plays.
          swingUntil = now + 1500;
        }
        const step = Math.min(0.1, Math.max(0, (now - lastFollow) / 1000));
        lastFollow = now;
        if (!along) {
          along = { from: { ...cam }, start: now };
          fly = null;
        }
        if (lead) along.start = -Infinity;
        const k = Math.min(1, (now - along.start) / FOLLOW_MS);
        const at = { lat: unit[0], lon: unit[1], height: unit[2] };
        const near = Math.min(along.from.range, FOLLOW_RANGE);
        const chase = followMode === 'chase';
        if (isRig(followMode)) {
          if (lead?.look) cam = view.take(followMode, cam, lead.look);
          else if (!wasRigged) cam = { ...cam, range: Math.min(cam.range, followMode === 'satellite' ? 3000 : FOLLOW_RANGE) };
          rigged = (w, h) => {
            const r = view.frame(followMode, with_.unit, with_.other, cam, step, viewReset, w, h, FOV_Y, (la, lo) => (look === 'terrain' ? (tiles.heightAt(la, lo) ?? 0) : 0));
            cam = r.cam;
            return r.frame;
          };
          if (useGlobeUnits.getState().playing || drawnCam !== cam || now < swingUntil) dirty = true;
        } else {
          const before = cam;
          if (chase && k >= 1) cam = view.chase(with_.unit, cam, step);
          if (lead?.look) cam = view.take(followMode, cam, lead.look);
          if (before.heading !== cam.heading || before.tilt !== cam.tilt || before.range !== cam.range) dirty = true;
        }
        const next = rigged ? cam : k < 1 ? { ...flight(WGS84, along.from, { ...along.from, ...at, range: near, ...(chase ? view.behind(with_.unit, along.from) : { tilt: Math.max(along.from.tilt, 1) }) }, k) } : { ...cam, ...at };
        if (next.lat !== cam.lat || next.lon !== cam.lon || next.height !== cam.height || next.range !== cam.range) {
          cam = next;
          dirty = true;
        }
      } else if (lead) {
        if (along) {
          along = null;
          view.release();
        }
        const c = lead.cam;
        if (c.lat !== cam.lat || c.lon !== cam.lon || c.height !== cam.height || c.range !== cam.range || c.heading !== cam.heading || c.tilt !== cam.tilt) {
          cam = { ...c };
          dirty = true;
        }
      } else if (along) {
        letGo();
        dirty = true;
      } else if (Math.abs(ground - cam.height) > 0.25) {
        cam = { ...cam, height: cam.height + (ground - cam.height) * 0.25 };
        dirty = true;
      }
      if (tiles.arrived.length) dirty = true;
      // What is under the pointer, once a frame at most and not while the view itself moves.
      if (pointed && point && lastFrame && !fly && !held.size) {
        pointed = false;
        const r = canvas.getBoundingClientRect();
        const k = lastFrame.width / Math.max(1, r.width);
        const g = groundAt(point.x, point.y);
        globeView.pointer = g && [g.lat, g.lon, groundHere()];
        layers.hover(lastFrame.eye, pixelRay(lastFrame, (point.x - r.left) * k, (point.y - r.top) * k), g, point.x - r.left, point.y - r.top);
      }
      others = globeView.pointers?.(now) ?? [];
      const places = others.map((o) => `${o.lat},${o.lon},${o.name}`).join();
      if (places !== othersAt) {
        othersAt = places;
        dirty = true;
      }
      globeView.cam = cam;
      globeView.at = now;
      globeView.to = fly?.to ?? null;
      globeView.state = with_ ? { mode: viewMode, numbers: view.state(viewMode, cam) } : null;
      if (!dirty) return;
      dirty = false;
      const t0 = performance.now();
      const dpr = filming ? Math.max(1, filming.height / 900) : Math.min(2, window.devicePixelRatio || 1);
      const cw = filming?.width ?? Math.max(1, Math.round(canvas.clientWidth * dpr));
      const ch = filming?.height ?? Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      if (labelCanvas.width !== cw || labelCanvas.height !== ch) {
        labelCanvas.width = cw;
        labelCanvas.height = ch;
      }
      let f = rigged ? rigged(cw, ch) : cameraFrame(WGS84, cam, cw, ch, FOV_Y);
      drawnCam = cam;
      // Never under the ground: the eye is lifted by pulling back.
      const eyeGeo = ecefToGeodetic(WGS84, f.eye[0], f.eye[1], f.eye[2]);
      const under = look === 'terrain' ? (tiles.heightAt(eyeGeo[0], eyeGeo[1]) ?? 0) : 0;
      const clearance = under + 15 - eyeGeo[2];
      if (rigged) {
        // It keeps over the ground itself, much closer.
      } else if (clearance > 0) {
        cam = { ...cam, range: cam.range + clearance / Math.max(0.2, Math.cos(effectiveTilt(cam))) };
        f = cameraFrame(WGS84, cam, cw, ch, FOV_Y, under);
      } else f = cameraFrame(WGS84, cam, cw, ch, FOV_Y, under);
      lastFrame = f;
      layers.dpr = dpr;
      layers.cssWidth = canvas.clientWidth || 1;
      if (layers.step(f, cam, now, look === 'terrain' ? (la, lo) => tiles.heightAt(la, lo) : null)) dirty = true;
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
      if (gl.pumpHeat()) dirty = true;
      const hs = useGlobeStore.getState().heat;
      const heat: HeatSettings | null = hs && hs.visible && hs.scale > 0 ? { radius: hs.radius, scale: hs.scale, gain: hs.gain, opacity: hs.opacity } : null;
      const st = gl.draw(f, draw, heat, uploads, layers.extras(cam, now));
      lastStats = { ...st, selected: sel.tiles.length };
      if (ctx) {
        const over = filming ? [] : boxes;
        const units = layers.units.labels(
          f,
          dpr,
          (text, strong) => widthOf(ctx, labelFont(strong), text),
          over,
        );
        drawLabels(ctx, f, useGlobeLayers.getState().names ? draw : [], eyeGeo[2], dpr, units.length ? [...over, ...units.map((l) => l.box)] : over, layers.tops());
        drawUnitLabels(ctx, units);
      }
      if (ctx) drawPins(ctx, f, dpr, useGlobePins.getState().doc.pins, (la, lo) => (look === 'terrain' ? (tiles.heightAt(la, lo) ?? 0) : 0));
      if (ctx && !filming) drawPointers(ctx, f, dpr, others);
      if (ctx && shown) {
        const s = useGlobeLayers.getState();
        drawStory(ctx, f, cw, ch, useStory.getState().story, shown, storyWords(s, useStory.getState().story.source, filming ? creditTexts(tiles.credits, s) : []));
      }
      const spent = performance.now() - t0;
      layers.onDrawn?.();
      frameLog.work.push(spent);
      frameLog.gap.push(now - lastDraw);
      if (frameLog.work.length > 4000) {
        frameLog.work.splice(0, 2000);
        frameLog.gap.splice(0, 2000);
      }
      lastDraw = now;
      // The tilt control follows the view, rounded, and only when that changes (no re-render per frame).
      const ang = useGlobeStore.getState().angles;
      const deg = (r: number) => Math.round((r * 180) / Math.PI);
      const tiltDeg = deg(cam.tilt);
      const maxDeg = deg(maxTilt(cam.range));
      const headDeg = deg(cam.heading) % 360;
      if (ang.tilt !== tiltDeg || ang.maxTilt !== maxDeg || ang.heading !== headDeg) useGlobeStore.getState().setAngles({ tilt: tiltDeg, maxTilt: maxDeg, heading: headDeg });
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

    // ---- a story's pictures for a video: drawn at a size of their own, each when all of it is there
    const settled = () => tiles.pending === 0 && tiles.arrived.length === 0 && layers.idle && layers.counted;
    const tick = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
    let film: OffscreenCanvas | null = null;
    useStory.getState().set({
      stage: {
        camera: () => ({ ...cam }),
        async picture(at, width, height) {
          filming = { width, height };
          useStory.getState().set({ at, playing: false });
          const t0 = performance.now();
          let late = false;
          // Two frames for what the new moment asks for to be asked, then until it is there.
          await tick();
          await tick();
          while (!settled()) {
            if (performance.now() - t0 > 8000) {
              late = true;
              break;
            }
            await tick();
          }
          // Once more with everything there, and taken in the same frame: the canvas keeps nothing longer.
          return await new Promise((done) => {
            layers.onDrawn = () => {
              if (!film || film.width !== width || film.height !== height) film = new OffscreenCanvas(width, height);
              const c = film.getContext('2d')!;
              c.drawImage(canvas, 0, 0);
              c.drawImage(labelCanvas, 0, 0);
              layers.onDrawn = null;
              done({ canvas: film, late });
            };
            dirty = true;
          });
        },
        done() {
          filming = null;
          film = null;
          layers.onDrawn = null;
          useStory.getState().set({ at: null, playing: false });
          dirty = true;
        },
      },
    });

    // ---- input
    const pointers = new MapPointers();
    const held = new Set<string>();
    let shiftHeld = false;
    let mode: 'pan' | 'orbit' | 'shape' | 'edge' | null = null;
    /** Which edge of the counted band is dragged: 0 south, 1 north. */
    let edge: 0 | 1 = 0;
    let pinch = 0;
    /** Where the left button went down, while it has not moved from there: a click. */
    let press: { x: number; y: number } | null = null;
    const groundAt = (clientX: number, clientY: number) => {
      const f = lastFrame;
      if (!f) return null;
      const r = canvas.getBoundingClientRect();
      const dpr = f.width / Math.max(1, r.width);
      const dir = pixelRay(f, (clientX - r.left) * dpr, (clientY - r.top) * dpr);
      const d = rayEllipsoid(WGS84, f.eye, dir, along ? groundHere() : cam.height);
      if (d === null) return null;
      const g = ecefToGeodetic(WGS84, f.eye[0] + dir[0] * d, f.eye[1] + dir[1] * d, f.eye[2] + dir[2] * d);
      return { lat: g[0], lon: g[1] };
    };
    const pixelScale = () => (lastFrame ? lastFrame.pixelScale / (lastFrame.width / Math.max(1, canvas.clientWidth)) : 800);
    /** Degrees of latitude about seven pixels are. */
    const edgeReach = () => ((cam.range / pixelScale()) * 7) / 111_000;
    const onDown = (e: PointerEvent) => {
      canvas.focus();
      if (!pointers.press(e)) return;
      canvas.setPointerCapture(e.pointerId);
      fly = null;
      globeView.pointer = null;
      press = pointers.size === 1 && e.button === 0 && !e.ctrlKey && !e.shiftKey ? { x: e.clientX, y: e.clientY } : null;
      point = null;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = Math.hypot(a.x - b.x, a.y - b.y);
        mode = null;
      } else mode = e.button === 2 || e.ctrlKey || e.shiftKey ? 'orbit' : 'pan';
      const g = press ? groundAt(e.clientX, e.clientY) : null;
      if (g) {
        const at = layers.edgeAt(g, edgeReach());
        if (at >= 0) {
          edge = at as 0 | 1;
          mode = 'edge';
        } else {
          const from = press;
          // Known within a moment, before the hand has moved far enough for a drag.
          void layers.grab(g).then((ok) => {
            if (ok && press === from && mode === 'pan') mode = 'shape';
          });
        }
      }
      // The middle button drags the map, as in the other tabs' map views; no autoscroll.
      if (e.button === 1) e.preventDefault();
    };
    const onMove = (e: PointerEvent) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) {
        if (e.pointerType !== 'touch') {
          point = { x: e.clientX, y: e.clientY };
          pointed = true;
          const s = useGlobeLayers.getState();
          const g = s.lat ? groundAt(e.clientX, e.clientY) : null;
          canvas.style.cursor = s.drawing || useGlobePins.getState().placing ? 'crosshair' : g && layers.edgeAt(g, edgeReach()) >= 0 ? 'ns-resize' : '';
        }
        return;
      }
      if (press) {
        // A hand is never quite still: only past a few pixels is it a drag.
        if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < 4) return;
        press = null;
        layers.leave();
      }
      if (mode !== 'shape' && mode !== 'edge') byHand();
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (along) along.start = -Infinity;
        if (pinch > 0 && d > 0) cam = zoomBy(WGS84, cam, pinch / d);
        pinch = d;
      } else if (mode === 'pan') {
        // A view that places the eye itself has nothing to drag along: it turns, as in the Match tab.
        if (along && isRig(useReplayStore.getState().followMode)) {
          cam = orbitBy(cam, dx * 0.006, -dy * 0.006);
          dirty = true;
          return;
        }
        letGo();
        cam = panBy(WGS84, cam, dx, dy, pixelScale());
      } else if (mode === 'orbit') cam = orbitBy(cam, dx * 0.006, -dy * 0.006);
      else if (mode === 'shape' || mode === 'edge') {
        const g = groundAt(e.clientX, e.clientY);
        if (g && mode === 'shape') layers.drag(g);
        else if (g) {
          const { lat } = useGlobeLayers.getState();
          if (lat) {
            const next: [number, number] = edge === 0 ? [g.lat, lat[1]] : [lat[0], g.lat];
            if (next[0] > next[1]) edge = edge === 0 ? 1 : 0;
            setBand(next);
          }
        }
      }
      dirty = true;
    };
    const onUp = (e: PointerEvent) => {
      if (!pointers.lift(e.pointerId)) return;
      if (pointers.size < 2) pinch = 0;
      if (!pointers.size) mode = null;
      if (press && e.type === 'pointerup') {
        const r = canvas.getBoundingClientRect();
        const g = groundAt(e.clientX, e.clientY);
        const drawing = useGlobeLayers.getState().drawing !== null;
        if (!drawing && useGlobePins.getState().placing) {
          if (g) useGlobePins.setState({ placing: false, ask: { lat: g.lat, lon: g.lon, x: e.clientX - r.left, y: e.clientY - r.top } });
        } else if (!drawing && lastFrame && layers.units.click(lastFrame, e.clientX - r.left, e.clientY - r.top, lastFrame.width / Math.max(1, r.width))) dirty = true;
        else if (g) void layers.click(g, lastFrame && useBar.getState().open ? { eye: lastFrame.eye, dir: pixelRay(lastFrame, ((e.clientX - r.left) * lastFrame.width) / Math.max(1, r.width), ((e.clientY - r.top) * lastFrame.width) / Math.max(1, r.width)) } : null);
      }
      press = null;
    };
    const onLeave = () => {
      point = null;
      globeView.pointer = null;
      layers.leave();
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      byHand();
      fly = null;
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      const factor = Math.exp(Math.max(-1, Math.min(1, dy * 0.0015)));
      if (along) along.start = -Infinity;
      cam = zoomBy(WGS84, cam, factor, along ? null : groundAt(e.clientX, e.clientY));
      dirty = true;
    };
    const onDbl = (e: MouseEvent) => {
      if (useGlobeLayers.getState().drawing) return endDrawing(true);
      const g = groundAt(e.clientX, e.clientY);
      if (!g) return;
      letGo();
      byHand();
      fly = { from: { ...cam }, to: { ...cam, lat: g.lat, lon: g.lon, range: Math.max(200, cam.range * 0.3) }, start: performance.now(), ms: 900 };
      dirty = true;
    };
    // Keys as on the other tabs (src/globe/input.ts, shortcuts.ts scope `globe`).
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Shift') shiftHeld = true;
      if (useGlobeLayers.getState().drawing && (e.key === 'Enter' || e.key === 'Escape')) {
        e.preventDefault();
        e.stopPropagation();
        return endDrawing(e.key === 'Enter');
      }
      if (e.key === 'Escape' && useGlobePins.getState().placing) {
        e.preventDefault();
        e.stopPropagation();
        return useGlobePins.setState({ placing: false });
      }
      if (e.key === 'Escape' && useGlobeUnits.getState().picked !== null) {
        // One step back: first the camera stops going along, then the unit is let go.
        e.preventDefault();
        e.stopPropagation();
        const u = useGlobeUnits.getState();
        return u.set(u.follow ? { follow: false } : { picked: null });
      }
      if (HELD_CODES.has(e.code)) {
        shiftHeld = e.shiftKey;
        held.add(e.code);
        e.preventDefault();
        e.stopPropagation();
        fly = null;
        dirty = true;
        return;
      }
      const a = keyAction(e);
      if (!a) return;
      if (a !== 'play') byHand();
      const look = useGlobeStore.getState().look;
      if (a === 'play') {
        if (!unitsShown(useGlobeUnits.getState())) return;
        playUnits();
      } else if (a === 'zoomIn') cam = zoomBy(WGS84, cam, 0.7);
      else if (a === 'zoomOut') cam = zoomBy(WGS84, cam, 1 / 0.7);
      else if (a === 'frameHeat') {
        const pts = useGlobeStore.getState().heat?.points;
        const box = useGlobeLayers.getState().data?.box;
        const recording = unitsShown(useGlobeUnits.getState()) ? useGlobeUnits.getState().recording : null;
        if (recording) flyToBox(recording.box);
        else if (box) flyToBox(box);
        else if (pts?.count) flyToPoints(pts);
      } else if (a === 'earth') useGlobeStore.getState().flyTo(30, 10, 18_000_000);
      else {
        cam = viewKey(cam, a, look);
        fly = null;
      }
      e.preventDefault();
      e.stopPropagation();
      dirty = true;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') shiftHeld = false;
      held.delete(e.code);
    };
    const onBlur = () => {
      held.clear();
      shiftHeld = false;
    };
    const noMenu = (e: Event) => e.preventDefault();
    const onResize = () => {
      dirty = true;
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDbl);
    canvas.addEventListener('keydown', onKey);
    canvas.addEventListener('keyup', onKeyUp);
    canvas.addEventListener('blur', onBlur);
    canvas.addEventListener('contextmenu', noMenu);
    // The keys work at once: the view takes the keyboard when the tab opens, unless something that types has it.
    const a = document.activeElement;
    if (!a || a === document.body || a.closest?.('[role="tablist"]')) canvas.focus({ preventScroll: true });
    const ro = new ResizeObserver(onResize);
    ro.observe(canvas);
    // A recording not seen on the earth before: the view goes there, unless it was just sent somewhere else.
    // Only now that the view is whole: it is moved at once, by functions made above.
    const { recording } = useGlobeUnits.getState();
    if (recording && firstLook() && !globeView.lead && !(lastCamera === START_CAMERA && useGlobeStore.getState().fly)) flyToBox(recording.box);
    const unsubPins = useGlobePins.subscribe((s, p) => {
      if (s.doc !== p.doc) dirty = true;
    });
    const unsubUnits = useGlobeUnits.subscribe((s, p) => {
      // Another recording was opened while the globe is open.
      if (s.recording && s.recording !== p.recording && firstLook(s) && !globeView.lead) flyToBox(s.recording.box);
    });
    (globalThis as Record<string, unknown>).__globeCamera = {
      get: () => ({ ...cam }),
      /** The tilt the view shows (the asked tilt as far as the height allows), degrees. */
      shownTilt: () => (effectiveTilt(cam) * 180) / Math.PI,
      set: (c: Partial<GlobeCamera>) => {
        letGo();
        cam = { ...cam, ...c };
        fly = null;
        dirty = true;
      },
      units: () => layers.units.stats,
      unitAt: (person: number) => layers.units.whereIs(person),
      unitNamed: (label: string) => layers.units.named(label),
      unitOnScreen: (person: number) => (lastFrame ? layers.units.onScreen(lastFrame, person) : null),
      unitOverGround: (person: number) => {
        const p = layers.units.whereIs(person);
        return p && p[2] - (useGlobeStore.getState().look === 'terrain' ? (tiles.heightAt(p[0], p[1]) ?? 0) : 0);
      },
      /** Every unit as drawn, with its height over the ground there. */
      unitsNow: () =>
        layers.units.every().map((u) => {
          const g = useGlobeStore.getState().look === 'terrain' ? tiles.heightAt(u.at[0], u.at[1]) : 0;
          return { ...u, over: g === null ? null : u.at[2] - g };
        }),
      followUnit: (person: number) => useGlobeUnits.getState().set({ picked: person, follow: true }),
      /** The second unit of the views that look at one. */
      lookAt: (person: number | null) => useGlobeUnits.getState().set({ target: person }),
      following: () => along !== null,
      /** When the frame `get()` is of was made, ms: two frames after a long one come one right after the other. */
      frameAt: () => globeView.at,
      /** The eye over the ground under it, metres. */
      eyeOverGround: () => {
        const e = lastFrame && ecefToGeodetic(WGS84, lastFrame.eye[0], lastFrame.eye[1], lastFrame.eye[2]);
        return e ? e[2] - (useGlobeStore.getState().look === 'terrain' ? (tiles.heightAt(e[0], e[1]) ?? 0) : 0) : NaN;
      },
      zoomTo: (range: number) => {
        cam = { ...cam, range };
        dirty = true;
      },
      idle: () => tiles.pending === 0 && tiles.arrived.length === 0 && layers.idle,
      /** What the columns and countries drew last, for the probes. */
      layers: () => ({ ...layers.columns.gpu.drawn, ...layers.shapes.drawn, order: layers.columns.order, paths: { ...layers.paths.drawn }, idle: layers.idle }),
      state: () => ({ inFlight: tiles.inFlightKeys(), arrived: tiles.arrived.length, built: tiles.entries.size, keptMB: Math.round(tiles.bytes / 1048576), errors: tiles.errors, restarts: tiles.restarts, ...lastStats, cam: { ...cam } }),
    };
    return () => {
      lastCamera = { ...cam };
      globeView.cam = globeView.to = globeView.state = globeView.pointer = null;
      cancelAnimationFrame(raf);
      unsub();
      unsubUnits();
      unsubPins();
      useGlobePins.setState({ placing: false, ask: null });
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDbl);
      canvas.removeEventListener('keydown', onKey);
      canvas.removeEventListener('keyup', onKeyUp);
      canvas.removeEventListener('blur', onBlur);
      canvas.removeEventListener('contextmenu', noMenu);
      for (const e of tiles.entries.values()) gl.free(e);
      useStory.getState().set({ stage: null, playing: false });
      tiles.dispose();
      layers.dispose();
      gl.dispose();
      delete (globalThis as Record<string, unknown>).__globeCamera;
    };
  }, []);

  return (
    <div
      className="globe-view"
      onDrop={(e) => {
        // A day of flights comes in several parts: all of them are taken, not only the first.
        const files = [...e.dataTransfer.files];
        if (files.length < 2 || !files.every((f) => isGlobeFile(f.name))) return;
        e.preventDefault();
        e.stopPropagation();
        void loadGlobeFiles(files);
      }}
    >
      <canvas ref={canvasRef} className="globe-canvas" tabIndex={0} aria-label={t('globe.view.label')} />
      <canvas ref={labelRef} className="globe-labels" aria-hidden="true" />
      {error ? (
        <div className="fatal">
          <strong>{t('globe.view.noWebgl')}</strong>
          <pre>{error}</pre>
        </div>
      ) : (
        <>
          {!inStory && <GlobeReadoutBox />}
          {!inStory && <GlobeTiltControl />}
          <GlobeOverlay />
          <div className="world-credits globe-credits">
            {credits.map((c, i) => (
              <span key={c}>
                {i > 0 && ' · '}
                <a href={CREDIT[c].href} target="_blank" rel="noreferrer">
                  {t(CREDIT[c].key)}
                </a>
              </span>
            ))}
            <DataCredits />
          </div>
        </>
      )}
    </div>
  );
}

/** The credits of what is laid over the map: the countries' shapes and the rows shown. */
function DataCredits() {
  const shapes = useGlobeLayers((s) => (s.countries.show || s.picked.length > 0) && s.countries.set !== 'file');
  const credit = useGlobeLayers((s) => s.data?.credit ?? null);
  return (
    <>
      {shapes && (
        <span>
          {' · '}
          <a href="https://www.naturalearthdata.com/" target="_blank" rel="noreferrer">
            {t('globe.countries.credit')}
          </a>
        </span>
      )}
      {credit && (
        <span>
          {' · '}
          <a href={credit.href} target="_blank" rel="noreferrer">
            {credit.text}
          </a>
        </span>
      )}
    </>
  );
}

function GlobeReadoutBox() {
  const r = useGlobeStore((s) => s.readout);
  const size = useSizeText();
  if (!r) return null;
  const mgrs = toMgrs(r.lat, r.lon, 4);
  return (
    <div className="globe-readout">
      <div>{formatLatLon(r.lat, r.lon)}</div>
      {mgrs && <div>{mgrs}</div>}
      <div>{t('globe.readout.height', { h: size(Math.max(0, r.altitude)) })}</div>
      {r.pending > 0 && <div className="dim">{t('globe.readout.loading', { n: r.pending })}</div>}
    </div>
  );
}
