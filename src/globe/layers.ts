/**
 * Everything the World map draws over its ground, frame by frame: countries
 * laid on the ground, then columns standing on it. The view
 * (src/ui/globe/GlobeView.tsx) owns the camera and the tiles and calls in
 * here; the settings come from `layerStore.ts`.
 */

import type { CameraFrame, GlobeCamera } from './camera';
import { cellSize } from './cells';
import { blockHeight, shareOf, valueColour, valuesNow } from './choropleth';
import { RaisedTops, type TopGrid } from './raisedTops';
import { areaLines, turnBack, turnTo } from './compare';
import { ColumnsView, finestFor, type Hit } from './columnsView';
import { isFiltered, type SetId, type ValueId } from './data';
import { globeData } from './dataClient';
import type { Vec3d } from './geodesy';
import type { GlobeExtras } from './gl';
import { Uploads, type Gl, type Mat3 } from './glCommon';
import { areaFilter, pathsClock, pickColour, useGlobeLayers, type LayerState } from './layerStore';
import { DensityGl, type DensityScale } from './densityGl';
import { addCorner, needRegions, recountPaths, syncFilter, syncRowsBy } from './layerActions';
import { GridGl } from './gridGl';
import { ShapesGl, type FillDraw } from './shapesGl';
import { useGlobeStore } from './store';
import type { TrackFilter } from './tracks';
import { MoveGl } from './moveGl';
import { LEVEL_STEP, LEVELS } from './tracks';
import { TracksGl } from './tracksGl';
import { UnitsLayer } from './unitsLayer';

/** Bytes these layers may move to the GPU a frame. */
const UPLOAD_BYTES = 5 * 1024 * 1024;
/** Nearer than this the fine shapes are drawn, metres of range. */
const FINE_RANGE = 2_600_000;

interface MeshState {
  ids: string[];
  at: Map<string, number>;
}

export class GlobeLayers {
  private readonly uploads: Uploads;
  readonly columns: ColumnsView;
  readonly shapes: ShapesGl;
  readonly paths: TracksGl;
  readonly grid: GridGl;
  private readonly movers: MoveGl;
  /** The loaded recording's figures and trails. */
  readonly units: UnitsLayer;
  private readonly askedSpans = new Set<number>();
  private mask: Uint8Array | null = null;
  /** The replay's clock, seconds; the store hears of it a few times a second. */
  private get clock(): number {
    return pathsClock.time;
  }
  private set clock(t: number) {
    pathsClock.time = t;
  }
  private toldAt = 0;
  private lastStep = 0;
  private readonly density: DensityGl;
  private scale: DensityScale | null = null;
  private readonly asked = new Set<number>();
  private pathRun = 0;
  private pathLevel = -1;
  private readonly meshes = new Map<string, MeshState>();
  private readonly wanted = new Set<string>();
  private readonly unsub: () => void;
  private runs: number[] = [];
  private filterKey: string;
  private frame: CameraFrame | null = null;
  private hoverRun = 0;
  private gone = false;
  dpr = 1;
  /** Called once after the next drawn frame, while its picture still is. */
  onDrawn: (() => void) | null = null;
  /** The view's width on the page. */
  cssWidth = 1;

  constructor(
    gl: Gl,
    private readonly dirty: () => void,
  ) {
    this.uploads = new Uploads(gl);
    this.columns = new ColumnsView(gl, this.uploads, globeData, dirty);
    this.shapes = new ShapesGl(gl, this.uploads);
    this.paths = new TracksGl(gl, this.uploads);
    this.density = new DensityGl(gl);
    this.movers = new MoveGl(gl, this.uploads);
    this.units = new UnitsLayer(gl, dirty);
    this.grid = new GridGl(gl, (z, x, y) => globeData.ask('gridTile', { z, x, y }), dirty);
    const s = useGlobeLayers.getState();
    this.filterKey = JSON.stringify(areaFilter(s));
    this.unsub = useGlobeLayers.subscribe((now, before) => this.changed(now, before));
    if (s.tracks) this.newPaths();
  }

  private changed(s: LayerState, p: LayerState): void {
    if (s.data !== p.data) this.columns.reset();
    if (s.from !== p.from) this.keepUnits();
    if (s.shapes !== p.shapes) this.forgetShapes('file');
    if (s.values?.source === 'rows' && (s.values.source !== p.values?.source || s.data !== p.data || s.height !== p.height || s.countries.set !== p.countries.set)) void syncRowsBy();
    if (s.grid !== p.grid) this.grid.clear();
    if (s.tracks !== p.tracks) this.newPaths();
    else if (s.tracks && (s.trackFilter !== p.trackFilter || s.gap !== p.gap)) {
      if (s.trackFilter !== p.trackFilter) this.maskPaths();
      void recountPaths();
    }
    const key = JSON.stringify(areaFilter(s));
    if (s.data && (key !== this.filterKey || s.data !== p.data || s.height !== p.height)) {
      // New rows without a filter come with the right values; anything else is asked for again.
      const plain = s.data !== p.data && !isFiltered(areaFilter(s));
      void syncFilter(() => {
        if (this.gone) return;
        if (!plain) this.columns.revalue();
        this.keepRows();
      });
    }
    if (s.mode !== p.mode && s.mode === 'spots') this.keepSpots();
    this.filterKey = key;
    if (s.hover !== p.hover || s.scale !== p.scale || s.totals !== p.totals || s.regions !== p.regions || s.busy !== p.busy) {
      // Read-outs changed, nothing in the scene, except when more than that did.
      const { hover: _h, scale: _s, totals: _t, regions: _r, busy: _b, ...now } = s;
      if ((Object.keys(now) as Array<keyof typeof now>).every((k) => now[k] === p[k])) return;
    }
    this.dirty();
  }

  /** The filter the spots, the paths and the figures follow, as words. */
  private spotsKey = '';
  private waysKey = '';

  /** Spots, paths of the rows' own and the recording's units: only what the filter keeps. */
  private keepRows(): void {
    const s = useGlobeLayers.getState();
    this.keepSpots();
    const f = areaFilter(s);
    // The time cuts the ways themselves, everything else says whose are shown.
    const key = isFiltered({ ...f, values: f.values?.filter((v) => v.id !== 'time') }) ? this.filterKey : '';
    const own = s.tracks && !s.tracks.places;
    if (key !== this.waysKey) {
      this.waysKey = key;
      if (own) this.maskPaths();
    }
    this.keepUnits();
  }

  private keepSpots(): void {
    const s = useGlobeLayers.getState();
    if (s.mode !== 'spots' || !s.spots) return;
    const key = isFiltered(areaFilter(s)) ? this.filterKey : '';
    const heat = useGlobeStore.getState().heat;
    if (!heat || (key === this.spotsKey && !!key === !!heat.kept)) return;
    this.spotsKey = key;
    if (!key) {
      if (heat.kept) useGlobeStore.getState().patchHeat({ kept: null });
      return;
    }
    void globeData
      .latest('spots', 'spots', {})
      .then((kept) => {
        const now = useGlobeStore.getState().heat;
        if (!this.gone && kept && now?.points === heat.points && this.spotsKey === key) useGlobeStore.getState().patchHeat({ kept });
      })
      .catch(() => undefined);
  }

  private keepUnits(): void {
    const s = useGlobeLayers.getState();
    const time = this.picked('time');
    const who = s.from ? s.data!.categories.findIndex((c) => c.is === 'who') : -1;
    if (who < 0) return this.units.keep(null, null);
    void globeData
      .latest('who', 'whoKept', { category: who })
      .then((kept) => {
        if (!this.gone && useGlobeLayers.getState().from === s.from) this.units.keep(kept, time);
      })
      .catch(() => undefined);
  }

  /** The range picked in a chart of numbers. */
  private picked(id: ValueId): [number, number] | null {
    const v = areaFilter(useGlobeLayers.getState()).values?.find((x) => x.id === id);
    return v && 'lo' in v ? [v.lo, v.hi] : null;
  }

  /** The paths' filter: the rows' own paths also keep to the heights picked in the chart. */
  private pathFilter(s: LayerState): TrackFilter {
    const alt = s.tracks?.places ? null : this.picked('alt');
    return alt ? { ...s.trackFilter, alt: [Math.max(-1e6, alt[0]), Math.min(1e6, alt[1])] } : s.trackFilter;
  }

  /** Asks for a set's shapes; drawn once they are on the GPU. */
  private need(set: SetId, fine: boolean): string {
    const id = set === 'countries' && !fine ? 'countries coarse' : set;
    if (!this.meshes.has(id) && !this.wanted.has(id)) {
      this.wanted.add(id);
      globeData
        .ask('mesh', { set, fine })
        .then(({ ids, mesh }) => {
          if (this.gone) return;
          this.shapes.set(id, mesh);
          this.meshes.set(id, { ids, at: new Map(ids.map((x, i) => [x, i])) });
          this.dirty();
        })
        .catch(() => undefined)
        .finally(() => this.wanted.delete(id));
      if (!useGlobeLayers.getState().regions[set]) void needRegions(set);
    }
    return id;
  }

  /** Other shapes were opened: the old ones go. */
  private forgetShapes(set: SetId): void {
    this.shapes.set(set, null);
    this.meshes.delete(set);
  }

  /** Other paths were opened, or none. */
  private newPaths(): void {
    this.pathRun++;
    this.paths.clear();
    this.movers.clear();
    this.askedSpans.clear();
    this.mask = null;
    this.asked.clear();
    this.waysKey = '';
    this.pathLevel = -1;
    if (!useGlobeLayers.getState().tracks) return;
    this.maskPaths();
    // The coarsest is small and shows the whole earth at once; the rest come as they are needed.
    this.needPaths(LEVELS - 1);
  }

  private maskPaths(): void {
    const run = this.pathRun;
    void globeData
      .latest('mask', 'trackMask', { filter: useGlobeLayers.getState().trackFilter })
      .then((m) => {
        if (!m || run !== this.pathRun || this.gone) return;
        this.paths.setMask(m);
        this.mask = m;
        this.dirty();
      })
      .catch(() => undefined);
  }

  private needPaths(level: number): void {
    if (this.asked.has(level)) return;
    this.asked.add(level);
    const run = this.pathRun;
    void globeData
      .ask('trackLevel', { level })
      .then((l) => {
        if (!l || run !== this.pathRun || this.gone) return;
        this.paths.set(l);
        this.dirty();
      })
      .catch(() => undefined);
  }

  /** The level of the paths for this distance: thinned by less than a pixel, or what is there meanwhile. */
  private levelFor(f: CameraFrame, cam: GlobeCamera): number {
    const t = useGlobeLayers.getState().tracks!;
    const metres = (cam.range / f.pixelScale) * 0.6;
    const want = Math.max(0, Math.min(LEVELS - 1, Math.floor(Math.log(Math.max(1e-9, metres / t.info.tolerance)) / Math.log(LEVEL_STEP))));
    if (!this.paths.ready(want)) this.needPaths(want);
    for (let d = 0; d < LEVELS; d++) for (const l of [want + d, want - d]) if (this.paths.ready(l)) return l;
    return -1;
  }

  /** Metres a path is wide on the ground: as chosen, or to suit what the data is. */
  get pathWidth(): number {
    const s = useGlobeLayers.getState();
    return s.traffic.width ?? (s.tracks?.info.air ? 500 : Math.max(2, (s.tracks?.info.tolerance ?? 5) * 6));
  }

  private get gridShown(): boolean {
    const s = useGlobeLayers.getState();
    return s.mode === 'paths' && !s.tracks && !!s.grid;
  }

  private drawGrid(f: CameraFrame, now: number): void {
    const s = useGlobeLayers.getState();
    const { ranks, top } = s.grid!;
    this.density.begin();
    this.grid.draw(f, now, top);
    this.density.end(this.scaleOf(ranks, true), s.traffic.ramp, s.traffic.opacity);
  }

  private scaleOf(ranks: Float32Array, cells: boolean): DensityScale {
    const kind = useGlobeLayers.getState().traffic.scale;
    if (!this.scale || this.scale.ranks !== ranks || this.scale.kind !== kind) this.scale = { ranks, kind, cells };
    return this.scale;
  }

  private get pathsShown(): boolean {
    const s = useGlobeLayers.getState();
    return s.mode === 'paths' && !!s.tracks;
  }

  private drawPaths(f: CameraFrame): void {
    const s = useGlobeLayers.getState();
    if (this.pathLevel < 0) return;
    this.density.begin();
    const { base } = s.tracks!.info;
    const now = this.clock - base;
    let span: [number, number] | null = s.replay && s.replay.trail > 0 ? [now - s.replay.trail, now] : null;
    const time = s.tracks!.places ? null : this.picked('time');
    if (time) span = [Math.max(-1e9, time[0] - base), Math.min(1e9, time[1] - base)];
    const filter = this.pathFilter(s);
    this.paths.draw(this.pathLevel, f, { width: this.pathWidth, height: s.traffic.height, gap: s.gap }, filter, base, span);
    this.density.end(this.scaleOf(s.tracks!.ranks, false), s.traffic.ramp, s.traffic.opacity);
    if (s.replay) this.movers.draw(f, now, { height: s.traffic.height, gap: s.gap, size: this.moverSize }, filter, this.paths.maskTexture);
  }

  /** Pixels from a mover's middle to its tip. */
  private get moverSize(): number {
    return 7 * this.dpr;
  }

  /** Moves the replay's clock on, and has the pieces of path of the coming minutes ready. True while it runs. */
  private tick(now: number): boolean {
    const s = useGlobeLayers.getState();
    const dt = Math.min(0.25, (now - this.lastStep) / 1000);
    this.lastStep = now;
    const r = s.replay;
    if (!r || !this.pathsShown) return false;
    const { base, from, to } = s.tracks!.info;
    const long = Math.max(20, Math.min(1200, r.speed * 10));
    const span = (t: number) => Math.floor((t - base) / long);
    const have = this.movers.ready(this.clock - base);
    const said = r.playing ? (pathsClock.session?.() ?? null) : null;
    if (r.playing && (have || said !== null) && dt > 0) {
      this.clock = Math.min(to, said ?? this.clock + dt * r.speed);
      const done = this.clock >= to;
      if (done || now - this.toldAt > 200) {
        this.toldAt = now;
        pathsClock.told = this.clock;
        s.set({ replay: { ...r, at: this.clock, playing: !done } });
      }
    }
    for (const k of [span(this.clock), span(this.clock) + 1]) {
      const at = k * long;
      const key = at * 10_000 + long;
      if (at > to - base || at + long < from - base || this.askedSpans.has(key)) continue;
      this.askedSpans.add(key);
      const run = this.pathRun;
      void globeData
        .ask('moving', { from: base + at, to: base + at + long })
        .then((m) => {
          if (!m || run !== this.pathRun || this.gone) return;
          // Kept as long as it is near the clock; asked for again after a jump back.
          for (const x of this.movers.set(at, at + long, m.count, m.pieces)) this.askedSpans.delete(x);
          this.dirty();
        })
        .catch(() => undefined);
    }
    return r.playing && have;
  }

  /** Before drawing: uploads, the cell size, the ground under the columns. True while more frames are needed. */
  step(f: CameraFrame, cam: GlobeCamera, now: number, heightAt: ((lat: number, lon: number) => number | null) | null): boolean {
    this.frame = f;
    const s = useGlobeLayers.getState();
    this.uploads.pump(UPLOAD_BYTES);
    let more = this.uploads.busy;
    this.runs = [];
    if (s.data && s.mode === 'columns') {
      more = this.columns.step(f, cam, { height: s.height, colour: s.colour ?? s.height, order: s.order, finest: finestFor(s.data.order), look: s.look }, now) || more;
      this.runs = this.columns.runs(f, s.look);
      this.mark(this.marked);
      more = this.columns.settleGround(f, cam, this.runs, heightAt, () => performance.now()) || more;
      const l = this.columns.level;
      if (l?.ready) {
        const size = cellSize(l.order);
        const { h, c } = l.values.scale;
        const coarser = s.order !== null && l.order < s.order && this.columns.capped < s.order;
        const o = s.scale;
        if (!o || o.size !== size || o.height !== h || o.colour !== c || o.coarser !== coarser) s.set({ scale: { size, height: h, colour: c, coarser } });
      }
    }
    more = this.tick(now) || more;
    more = this.units.step(f, this.dpr, now, heightAt) || more;
    if (this.pathsShown) this.pathLevel = this.levelFor(f, cam);
    if (this.gridShown) more = this.grid.step(f, cam, this.dpr, s.grid!.maxZoom, now, heightAt) || more;
    return more;
  }

  /** The shapes to draw now: the fine ones near the ground once they are there, else the coarse. */
  private setFor(cam: GlobeCamera, set: SetId): string | null {
    if (set !== 'countries') {
      const id = this.need(set, true);
      return this.shapes.ready(id) ? id : null;
    }
    if (cam.range < FINE_RANGE) {
      this.need('countries', true);
      if (this.shapes.ready('countries')) return 'countries';
    }
    const id = this.need('countries', false);
    return this.shapes.ready(id) ? id : null;
  }

  extras(cam: GlobeCamera, now: number): GlobeExtras {
    const s = useGlobeLayers.getState();
    const f = this.frame!;
    const c = s.countries;
    this.shapes.drawn = { segments: 0, fills: 0 };
    const pointed = s.charts.peek?.id === 'region';
    const id = c.show || s.picked.length > 0 || s.values || pointed ? this.setFor(cam, c.set) : null;
    const ghosts = id !== null && s.compare ? this.ghosts(s, cam) : [];
    const area = this.areaShown(s);
    const v = id !== null && s.values ? this.valueDraws(id, s) : null;
    const over = s.data && s.mode === 'columns' ? () => this.columns.draw(f, s.look, now, this.runs) : this.pathsShown ? () => this.drawPaths(f) : this.gridShown ? () => this.drawGrid(f, now) : undefined;
    const scene =
      v && s.values!.raised > 0
        ? () => {
            this.shapes.blocks(f, id!, v);
            over?.();
          }
        : over;
    return {
      dark: s.base === 'dark' ? 1 : 0,
      quiet: s.base === 'quiet',
      atmosphere: s.atmosphere,
      onGround:
        id === null && !area
          ? undefined
          : (low, high) => {
              if (id !== null) this.lay(f, id, s, low, high, v);
              if (area) this.shapes.lines(f, 'area', { regions: null, colour: [1, 0.97, 0.9, 0.9], width: 1.6 * this.dpr }, low, high);
              for (const g of ghosts) {
                const region = this.meshes.get(id!)!.at.get(g.id);
                if (region === undefined) continue;
                this.shapes.fills(f, id!, [{ region, colour: [...g.colour, Math.max(0.35, s.countries.fill)] }], g.model);
                this.shapes.lines(f, id!, { regions: [region], colour: [1, 1, 1, 0.95], width: (s.countries.lineWidth + 1.2) * this.dpr }, low, high, g.model);
              }
            },
      onScene: this.units.shown
        ? () => {
            scene?.();
            this.units.draw(f, this.dpr);
          }
        : scene,
    };
  }

  private areaKey: unknown[] = [];

  /** Has the edges of the counted area on the GPU; whether there are any. */
  private areaShown(s: LayerState): boolean {
    const ring = s.drawing ?? s.ring;
    if (!s.lat && !s.lon && !ring) return false;
    const key = [s.lat, s.lon, ring];
    if (!this.areaKey.length || key.some((x, i) => x !== this.areaKey[i])) {
      this.areaKey = key;
      this.shapes.setLines('area', areaLines(s.lat, s.lon, ring));
    }
    return true;
  }

  /** The copies of picked countries, each with the turn that lays it where it is. */
  private ghosts(s: LayerState, cam: Pick<GlobeCamera, 'lat' | 'lon' | 'heading'>): Array<{ id: string; model: Mat3; colour: [number, number, number] }> {
    const list = s.regions[s.countries.set];
    const c = s.compare;
    if (!list || !c) return [];
    return s.picked.flatMap((id, i) => {
      const home = list.find((r) => r.id === id)?.at;
      if (!home) return [];
      const from: [number, number] = [home[1], home[0]];
      const model = c.mode === 'view' ? turnTo(from, [cam.lat, cam.lon], cam.heading) : turnTo(from, c.at[id] ?? from);
      return [{ id, model, colour: pickColour(i) }];
    });
  }

  private held: { id: string; lat: number; lon: number } | null = null;

  /** Takes hold of the copy under a place, if there is one: the next `drag` moves it. */
  async grab(g: { lat: number; lon: number }): Promise<boolean> {
    const s = useGlobeLayers.getState();
    this.held = null;
    if (!s.compare || s.compare.mode === 'view') return false;
    for (const x of this.ghosts(s, { lat: 0, lon: 0, heading: 0 }).reverse()) {
      const [lat, lon] = turnBack(x.model, g.lat, g.lon);
      const id = await globeData.ask('pick', { set: s.countries.set, lat, lon, reach: 0.2 }).catch(() => null);
      if (id === x.id) {
        this.held = { id, ...g };
        return true;
      }
    }
    return false;
  }

  /** Moves the held copy along with the pointer. */
  drag(g: { lat: number; lon: number }): void {
    const s = useGlobeLayers.getState();
    const h = this.held;
    if (!h || !s.compare) return;
    const home = s.regions[s.countries.set]?.find((r) => r.id === h.id)?.at;
    if (!home) return;
    const at = s.compare.at[h.id] ?? [home[1], home[0]];
    const lon = ((((at[1] + g.lon - h.lon + 180) % 360) + 360) % 360) - 180;
    const lat = s.compare.mode === 'lat' ? home[1] : Math.max(-89, Math.min(89, at[0] + g.lat - h.lat));
    this.held = { id: h.id, ...g };
    s.set({ compare: { ...s.compare, at: { ...s.compare.at, [h.id]: [lat, lon] } } });
  }

  /** The edge of the counted band near a place (`reach`: degrees), to drag it: 0 the south, 1 the north; -1 none. */
  edgeAt(g: { lat: number; lon: number }, reach: number): -1 | 0 | 1 {
    const { lat } = useGlobeLayers.getState();
    if (!lat) return -1;
    const a = Math.abs(g.lat - lat[0]);
    const b = Math.abs(g.lat - lat[1]);
    return Math.min(a, b) > reach ? -1 : a < b ? 0 : 1;
  }

  private topGrid: { set: SetId; of: unknown; ids: string[]; grid: TopGrid } | null = null;
  private raised: { of: unknown[]; tops: RaisedTops } | null = null;

  /** How high the raised countries stand, for the names; null while none are raised (or not known yet). */
  tops(): RaisedTops | null {
    const s = useGlobeLayers.getState();
    if (!s.values || s.values.raised <= 0) return null;
    const v = valuesNow(s);
    if (!v || v.set !== s.countries.set) return null;
    const { set } = v;
    // Other shapes under the same name (a file of one's own) make it again.
    if (this.topGrid?.set !== set || this.topGrid.of !== s.regions[set]) {
      if (!this.wanted.has('tops') && s.regions[set]) {
        this.wanted.add('tops');
        const of = s.regions[set];
        globeData
          .ask('tops', { set })
          .then((a) => {
            if (a) this.topGrid = { set, of, ...a };
            this.dirty();
          })
          .catch(() => undefined)
          .finally(() => this.wanted.delete('tops'));
      }
      return null;
    }
    const key = [v, s.values, this.topGrid];
    if (!this.raised?.of.every((x, i) => x === key[i])) {
      const height = Float32Array.from(this.topGrid.ids, (id) => {
        const n = v.of.get(id);
        return n === undefined ? 0 : blockHeight(n, v.sorted, s.values!.raised);
      });
      this.raised = { of: key, tops: new RaisedTops(this.topGrid.grid, height) };
    }
    return this.raised!.tops;
  }

  private coloured: { of: unknown[]; list: FillDraw[] } | null = null;

  /** The regions with a value, in their colours, those of a colour together. */
  private valueDraws(id: string, s: LayerState): FillDraw[] | null {
    const v = valuesNow(s);
    if (!v || v.set !== s.countries.set) return null;
    const look = s.values!;
    const at = this.meshes.get(id)!.at;
    const key = [v, look, at];
    if (this.coloured?.of.every((x, i) => x === key[i])) return this.coloured.list;
    const list: FillDraw[] = [];
    for (const [r, n] of v.of) {
      const region = at.get(r);
      if (region !== undefined) list.push({ region, colour: [...valueColour(shareOf(n, v, look.scale), look.ramp), look.opacity], height: blockHeight(n, v.sorted, look.raised) });
    }
    list.sort((a, b) => a.colour[0] - b.colour[0] || a.colour[1] - b.colour[1]);
    this.coloured = { of: key, list };
    return list;
  }

  private lay(f: CameraFrame, id: string, s: LayerState, low: number, high: number, values: FillDraw[] | null): void {
    const at = this.meshes.get(id)!.at;
    const c = s.countries;
    const peek = s.charts.peek?.id === 'region' ? at.get((s.charts.peek as { region: string }).region) : undefined;
    const picked = s.picked.map((x, i) => ({ region: at.get(x), k: pickColour(i) })).filter((x): x is { region: number; k: [number, number, number] } => x.region !== undefined);
    const fills: FillDraw[] = picked.map(({ region, k }) => ({ region, colour: [...k, c.fill] }));
    if (values && !(s.values!.raised > 0)) this.shapes.fills(f, id, values);
    // Coloured by value, a picked country keeps its colour; its outline says it is picked.
    if (!values) this.shapes.fills(f, id, fills);
    if (c.show) this.shapes.lines(f, id, { regions: null, colour: s.base === 'normal' ? [0.97, 0.94, 0.84, 0.75] : [0.62, 0.67, 0.76, 0.55], width: c.lineWidth * this.dpr }, low, high);
    for (const { region, k } of picked) this.shapes.lines(f, id, { regions: [region], colour: [k[0] * 0.4 + 0.6, k[1] * 0.4 + 0.57, k[2] * 0.4 + 0.57, 0.95], width: (c.lineWidth + 0.8) * this.dpr }, low, high);
    if (peek !== undefined) this.shapes.lines(f, id, { regions: [peek], colour: [1, 1, 1, 0.95], width: (c.lineWidth + 1.2) * this.dpr }, low, high);
  }

  /** The pointer's ray: the column or the country under it, for the read-out. */
  hover(eye: Vec3d, dir: Vec3d, ground: { lat: number; lon: number } | null, x: number, y: number): void {
    const s = useGlobeLayers.getState();
    const run = ++this.hoverRun;
    if (this.frame && this.units.hover(this.frame, x, y, this.frame.width / this.cssWidth)) {
      this.mark(-1);
      if (s.hover) s.set({ hover: null });
      return;
    }
    if (this.pathsShown && s.replay && this.frame) {
      const { base } = s.tracks!.info;
      const f = this.frame;
      const leg = this.movers.hit(f, this.clock - base, (x * f.width) / this.cssWidth, (y * f.width) / this.cssWidth, 12 * this.dpr, { height: s.traffic.height, gap: s.gap }, this.pathFilter(s), this.mask);
      if (leg >= 0) {
        const same = s.hover?.mover?.leg === leg;
        s.set({ hover: { x, y, mover: same ? s.hover!.mover : { leg, label: '', name: '', type: '' } } });
        if (!same) {
          void globeData
            .latest('mover', 'leg', { leg })
            .then((a) => {
              const h = useGlobeLayers.getState().hover;
              if (a && h?.mover?.leg === leg) useGlobeLayers.getState().set({ hover: { ...h, mover: { leg, label: a.label || a.craft.id, name: a.airline, type: [a.craft.type, a.craft.registration].filter(Boolean).join(' · ') } } });
            })
            .catch(() => undefined);
        }
        return;
      }
    }
    const hit: Hit | null = s.data && s.mode === 'columns' ? this.columns.hit(eye, dir, s.look) : null;
    this.mark(hit ? hit.index : -1);
    if (hit) {
      const cell = { value: hit.value, colour: s.colour ? hit.colour : null, rows: hit.rows, size: cellSize(hit.level.order), key: hit.key };
      const old = s.hover;
      const same = old?.cell && old.cell.key === cell.key && old.cell.size === cell.size;
      s.set({ hover: { x, y, cell, country: same ? old.country : undefined, near: same ? old.near : undefined } });
      if (!same || old.country === undefined) {
        void globeData
          .latest('cell', 'cell', { order: hit.level.order, key: hit.key })
          .then((a) => {
            const h = useGlobeLayers.getState().hover;
            if (a && h?.cell && h.cell.key === cell.key && h.cell.size === cell.size) useGlobeLayers.getState().set({ hover: { ...h, country: a.country, near: a.near } });
          })
          .catch(() => undefined);
      }
      return;
    }
    if (!(s.countries.show || s.values) || !ground) {
      if (s.hover) s.set({ hover: null });
      return;
    }
    s.set({ hover: s.hover?.region ? { x, y, region: s.hover.region } : null });
    void globeData
      .latest('over', 'pick', { set: s.countries.set, lat: ground.lat, lon: ground.lon, reach: 0 })
      .then((id) => {
        if (run === this.hoverRun) useGlobeLayers.getState().set({ hover: id ? { x, y, region: id } : null });
      })
      .catch(() => undefined);
  }

  /** The column under the pointer. */
  private marked = -1;

  /** Brightens the column under the pointer, else the one picked for the charts. */
  private mark(index: number): void {
    this.marked = index;
    const cell = useGlobeLayers.getState().charts.cell;
    const at = index < 0 && cell ? this.columns.indexOf(cell.order, cell.key) : index;
    if (this.columns.mark === at) return;
    this.columns.mark = at;
    this.dirty();
  }

  leave(): void {
    this.hoverRun++;
    this.mark(-1);
    this.units.leave();
    if (useGlobeLayers.getState().hover) useGlobeLayers.getState().set({ hover: null });
  }

  /** A click on the ground: takes the country there, or lets it go. With the charts open (`ray`: the pointer's), a column for them first. */
  async click(ground: { lat: number; lon: number }, ray: { eye: Vec3d; dir: Vec3d } | null = null): Promise<void> {
    const s = useGlobeLayers.getState();
    if (s.drawing) {
      addCorner(ground.lat, ground.lon);
      return;
    }
    const hit = ray && s.data && s.mode === 'columns' ? this.columns.hit(ray.eye, ray.dir, s.look) : null;
    if (hit) {
      const { cell } = s.charts;
      const same = cell && cell.order === hit.level.order && cell.key === hit.key;
      s.patchCharts({ cell: same ? null : { order: hit.level.order, key: hit.key } });
      return;
    }
    if (!s.countries.show && !s.values) return;
    const id = await globeData.ask('pick', { set: s.countries.set, lat: ground.lat, lon: ground.lon, reach: 0 }).catch(() => null);
    if (id) useGlobeLayers.getState().togglePick(id);
  }

  /** The totals are those of the area set now. */
  get counted(): boolean {
    const s = useGlobeLayers.getState();
    return !s.data || (!!s.totals && JSON.stringify(s.totals.filter) === JSON.stringify(areaFilter(s)));
  }

  get idle(): boolean {
    const s = useGlobeLayers.getState();
    return this.units.idle && !this.uploads.busy && !this.wanted.size && (!s.data || s.mode !== 'columns' || this.columns.settled) && (!this.pathsShown || (this.pathLevel >= 0 && [...this.asked].every((l) => this.paths.ready(l)))) && (!this.gridShown || this.grid.idle);
  }

  dispose(): void {
    this.gone = true;
    this.unsub();
    this.columns.dispose();
    this.shapes.dispose();
    this.paths.dispose();
    this.movers.dispose();
    this.units.dispose();
    this.grid.dispose();
    this.density.dispose();
  }
}
